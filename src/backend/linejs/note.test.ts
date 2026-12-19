// Unit tests for the note REST client (note.ts). Fake channel-token issuer
// + fake fetch; no network, no real account. The wire contract asserted
// here is the one shared with legy-mock-proxy; the real server is
// unverified (see note.ts header / README).

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type ConnectionSettings, type NoteScope } from "../types";
import { createLineFetch } from "./fetch";
import {
  buildNoteUrl,
  NOTE_CHANNEL_ID,
  NoteApi,
  SQUARE_NOTE_CHANNEL_ID,
} from "./note";

const groupScope: NoteScope = { kind: "group", chatMid: "c-group1" };
const squareScope: NoteScope = { kind: "square", chatMid: "m-squarechat1" };

interface SeenRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function makeApi(
  settings: ConnectionSettings,
  respond: (req: SeenRequest) => unknown,
) {
  const seen: SeenRequest[] = [];
  const issued: string[] = [];
  const api = new NoteApi({
    settings: () => settings,
    issueChannelToken: async (channelId) => {
      issued.push(channelId);
      return `channel-token-${channelId}`;
    },
    fetchFn: async (url, init) => {
      const req: SeenRequest = {
        url,
        method: init.method ?? "GET",
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(init.body as string) : undefined,
      };
      seen.push(req);
      const payload = respond(req);
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    profileMid: () => "u-self",
    profileName: () => "自分",
    systemType: () => "IOSIPAD\t1.0\tiOS\t17",
    userAgent: () => "Line/1.0",
  });
  return { api, seen, issued };
}

const samplePost = {
  postId: "post-1",
  chatMid: "c-group1",
  title: "タイトル",
  body: "本文",
  authorMid: "u-other",
  authorName: "相手",
  createdAt: 1700000000000,
  updatedAt: 1700000001000,
  likeCount: 2,
  likedByMe: false,
  commentCount: 1,
};

describe("buildNoteUrl", () => {
  it("follows the configured endpoint host and scope prefix", () => {
    expect(buildNoteUrl(DEFAULT_SETTINGS, groupScope, "/api/v57/post/list.json?chatMid=c-group1")).toBe(
      "https://legy-jp.line-apps.com/ext/note/nt/api/v57/post/list.json?chatMid=c-group1",
    );
    expect(
      buildNoteUrl(
        { ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" },
        squareScope,
        "/api/v57/post/list.json?chatMid=m-squarechat1",
      ),
    ).toBe("https://127.0.0.1:8917/sn/api/v57/post/list.json?chatMid=m-squarechat1");
  });

  it("mock endpoint is rewritten to plain http by createLineFetch", async () => {
    const settings = { ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" };
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push(request.url);
      return new Response(JSON.stringify({ code: 0, result: { posts: [] } }));
    });
    try {
      const lineFetch = createLineFetch(settings);
      const api = new NoteApi({
        settings: () => settings,
        issueChannelToken: async () => "tok",
        fetchFn: (url, init) => lineFetch(new Request(url, init)),
        profileMid: () => "u-self",
        profileName: () => "自分",
        systemType: () => "sys",
        userAgent: () => "ua",
      });
      await api.listNotes(squareScope);
      await api.listNotes(groupScope);
      expect(seen).toEqual([
        "http://127.0.0.1:8917/sn/api/v57/post/list.json?chatMid=m-squarechat1",
        "http://127.0.0.1:8917/ext/note/nt/api/v57/post/list.json?chatMid=c-group1",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("NoteApi", () => {
  it("list/get use channel token header, correct channel ids, and cache tokens", async () => {
    const { api, seen, issued } = makeApi(DEFAULT_SETTINGS, (req) =>
      req.url.includes("/post/list.json")
        ? { code: 0, result: { posts: [samplePost] } }
        : { code: 0, result: { post: samplePost } },
    );
    const notes = await api.listNotes(groupScope);
    expect(notes).toEqual([samplePost]);
    expect(seen[0].url).toBe(
      "https://legy-jp.line-apps.com/ext/note/nt/api/v57/post/list.json?chatMid=c-group1",
    );
    expect(seen[0].headers["X-Line-ChannelToken"]).toBe(`channel-token-${NOTE_CHANNEL_ID}`);
    expect(seen[0].headers["X-Line-Mid"]).toBe("u-self");

    await api.getNote(groupScope, "post-1");
    expect(seen[1].url).toContain("/ext/note/nt/api/v57/post/get.json?postId=post-1");
    // Same channel: token issued once.
    expect(issued).toEqual([NOTE_CHANNEL_ID]);

    await api.listNotes(squareScope);
    expect(seen[2].url).toContain("/sn/api/v57/post/list.json?chatMid=m-squarechat1");
    expect(seen[2].headers["X-Line-ChannelToken"]).toBe(
      `channel-token-${SQUARE_NOTE_CHANNEL_ID}`,
    );
    expect(issued).toEqual([NOTE_CHANNEL_ID, SQUARE_NOTE_CHANNEL_ID]);
  });

  it("create/update/delete/comment/like hit the contracted endpoints and bodies", async () => {
    const { api, seen } = makeApi(DEFAULT_SETTINGS, (req) => {
      if (req.url.includes("/comment/create.json")) {
        return {
          code: 0,
          result: {
            comment: {
              commentId: "comment-1",
              postId: "post-1",
              authorMid: "u-self",
              authorName: "自分",
              text: "コメント",
              createdAt: 1700000002000,
            },
          },
        };
      }
      if (req.url.includes("/comment/getList.json")) {
        return { code: 0, result: { comments: [] } };
      }
      return { code: 0, result: { post: { ...samplePost, likedByMe: true, likeCount: 3 } } };
    });

    const created = await api.createNote(groupScope, { title: "題", body: "本文" });
    expect(created.postId).toBe("post-1");
    await api.updateNote(groupScope, "post-1", { title: "題2", body: "本文2" });
    await api.deleteNote(groupScope, "post-1");
    await api.listNoteComments(groupScope, "post-1");
    const comment = await api.createNoteComment(groupScope, "post-1", "コメント");
    expect(comment.commentId).toBe("comment-1");
    const liked = await api.likeNote(squareScope, "post-1");
    expect(liked.likedByMe).toBe(true);
    await api.unlikeNote(squareScope, "post-1");

    const paths = seen.map((r) => `${r.method} ${new URL(r.url).pathname}${new URL(r.url).search}`);
    expect(paths).toEqual([
      "POST /ext/note/nt/api/v57/post/create.json",
      "POST /ext/note/nt/api/v57/post/update.json",
      "POST /ext/note/nt/api/v57/post/delete.json",
      "GET /ext/note/nt/api/v57/comment/getList.json?postId=post-1",
      "POST /ext/note/nt/api/v57/comment/create.json",
      "POST /sn/api/v57/like/create.json",
      "POST /sn/api/v57/like/cancel.json",
    ]);
    expect(seen[0].body).toEqual({ chatMid: "c-group1", title: "題", body: "本文" });
    expect(seen[1].body).toEqual({ postId: "post-1", title: "題2", body: "本文2" });
    expect(seen[2].body).toEqual({ postId: "post-1" });
    expect(seen[4].body).toEqual({ postId: "post-1", text: "コメント" });
    expect(seen[5].body).toEqual({ postId: "post-1" });
    expect(seen[0].headers["content-type"]).toBe("application/json");
  });

  it("validates input and surfaces envelope errors", async () => {
    const { api } = makeApi(DEFAULT_SETTINGS, () => ({
      code: 500,
      message: "boom",
      result: null,
    }));
    await expect(api.createNote(groupScope, { title: " ", body: "x" })).rejects.toThrow(/タイトル/);
    await expect(api.createNoteComment(groupScope, "post-1", " ")).rejects.toThrow(/コメント/);
    await expect(api.listNotes(groupScope)).rejects.toThrow(/code 500.*boom/);
  });

  it("retries once with a fresh channel token on 401", async () => {
    let calls = 0;
    const issued: string[] = [];
    const api = new NoteApi({
      settings: () => DEFAULT_SETTINGS,
      issueChannelToken: async (channelId) => {
        issued.push(channelId);
        return `tok-${issued.length}`;
      },
      fetchFn: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ code: 401, message: "expired", result: null }), {
            status: 401,
          });
        }
        return new Response(JSON.stringify({ code: 0, result: { posts: [] } }), { status: 200 });
      },
      profileMid: () => "u-self",
      profileName: () => "自分",
      systemType: () => "sys",
      userAgent: () => "ua",
    });
    await expect(api.listNotes(groupScope)).resolves.toEqual([]);
    expect(calls).toBe(2);
    expect(issued).toEqual([NOTE_CHANNEL_ID, NOTE_CHANNEL_ID]);
  });
});
