// Unit tests for the NoteDto adapter (note.ts) over a fake linejs
// Timeline service. Wire-form assertions live in linejs itself
// (base/timeline/mod.test.ts); here only text mapping, embedded
// comments / hasMedia mapping, scope routing and validation are
// covered. Notes have no title concept, media is never displayed,
// and there is no comment-list call (the fake has no such method).
import { describe, expect, it, vi } from "vitest";
import type { NoteComment, NotePost, Timeline } from "@evex-dev/linejs/base";
import { noteHomeId, parseNoteScope, type NoteScope } from "../types";
import { NoteAdapter } from "./note";

const groupScope: NoteScope = { kind: "group", chatMid: "c-group1" };
const squareScope: NoteScope = { kind: "square", chatMid: "m-squarechat1", squareMid: "s-square1" };

type EmbeddedPost = NotePost & {
  comments: NoteComment[];
  hasMedia: boolean;
  linkPreview?: { url: string; title?: string; description?: string; siteName?: string };
};

function post(overrides: Partial<EmbeddedPost> = {}): EmbeddedPost {
  return {
    postId: "post-1",
    homeId: "c-group1",
    text: "1行目\n\n本文",
    authorMid: "u-other",
    authorName: "相手",
    createdTime: 1700000000000,
    updatedTime: 1700000001000,
    likeCount: 2,
    likedByMe: false,
    commentCount: 1,
    comments: [
      {
        commentId: "comment-1",
        postId: "post-1",
        text: "コメント",
        authorMid: "u-other",
        authorName: "相手",
        createdTime: 1700000002000,
        raw: {},
      },
    ],
    hasMedia: false,
    raw: {},
    ...overrides,
  };
}

function makeAdapter(selfSquareMemberMid?: (squareMid: string) => string | undefined) {
  const timeline = {
    listGroupNotes: vi.fn(async () => [post()]),
    getGroupNote: vi.fn(async () => post()),
    createGroupNote: vi.fn(async (options: { homeId: string; text: string }) =>
      post({ homeId: options.homeId, text: options.text, authorMid: "u-self", authorName: undefined }),
    ),
    updateGroupNote: vi.fn(async (options: { text: string }) => post({ text: options.text })),
    deleteGroupNote: vi.fn(async () => {}),
    createGroupNoteComment: vi.fn(async (options: { postId: string; text: string }): Promise<NoteComment> => ({
      commentId: "comment-2",
      postId: options.postId,
      text: options.text,
      authorMid: "u-self",
      createdTime: 1700000003000,
      raw: {},
    })),
    likeGroupNote: vi.fn(async () => post({ likeCount: 3, likedByMe: true })),
    unlikeGroupNote: vi.fn(async () => post()),
    listSquareNotes: vi.fn(async () => [
      post({ homeId: "s-square1", text: "Square本文" }),
    ]),
    getSquareNote: vi.fn(async () => post({ homeId: "s-square1", text: "Square本文" })),
    createSquareNote: vi.fn(async (options: { homeId: string; text: string }) =>
      post({ homeId: options.homeId, text: options.text }),
    ),
    updateSquareNote: vi.fn(async (options: { homeId: string; text: string }) =>
      post({ homeId: options.homeId, text: options.text }),
    ),
    deleteSquareNote: vi.fn(async () => {}),
    createSquareNoteComment: vi.fn(async (options: { postId: string; text: string }): Promise<NoteComment> => ({
      commentId: "comment-3",
      postId: options.postId,
      text: options.text,
      authorMid: "u-self",
      createdTime: 1700000003000,
      raw: {},
    })),
    likeSquareNote: vi.fn(async () => post({ likeCount: 3, likedByMe: true })),
    unlikeSquareNote: vi.fn(async () => post()),
    clearNoteTokens: vi.fn(() => {}),
  };
  const adapter = new NoteAdapter({
    timeline: () => timeline as unknown as Timeline,
    profileMid: () => "u-self",
    profileName: () => "自分",
    selfSquareMemberMid,
  });
  return { adapter, timeline };
}

describe("NoteAdapter group scope", () => {
  it("lists via listGroupNotes and maps text, embedded comments, hasMedia", async () => {
    const { adapter, timeline } = makeAdapter();
    const notes = await adapter.listNotes(groupScope);
    expect(timeline.listGroupNotes).toHaveBeenCalledWith({ homeId: "c-group1", postLimit: 20 });
    expect(notes[0]).toMatchObject({
      postId: "post-1",
      chatMid: "c-group1",
      text: "1行目\n\n本文",
      authorName: "相手",
      likeCount: 2,
      hasMedia: false,
    });
    expect(notes[0].comments).toEqual([
      {
        commentId: "comment-1",
        postId: "post-1",
        authorMid: "u-other",
        authorName: "相手",
        text: "コメント",
        createdAt: 1700000002000,
      },
    ]);
    const detail = await adapter.getNote(groupScope, "post-1");
    expect(detail.comments.map((c) => c.text)).toEqual(["コメント"]);
  });

  it("media-only post maps to empty text with hasMedia, no media body", async () => {
    const { adapter, timeline } = makeAdapter();
    timeline.getGroupNote.mockResolvedValueOnce(
      post({ text: "", commentCount: 0, comments: [], hasMedia: true }),
    );
    const note = await adapter.getNote(groupScope, "post-1");
    expect(note.text).toBe("");
    expect(note.hasMedia).toBe(true);
    expect(note.comments).toEqual([]);
    expect(note).not.toHaveProperty("media");
  });

  it("linkPreview maps through; absent when the post has none", async () => {
    const { adapter, timeline } = makeAdapter();
    const preview = {
      url: "https://example.com/article",
      title: "Example Page Title",
      description: "Example description.",
      siteName: "example.com",
    };
    timeline.getGroupNote.mockResolvedValueOnce(post({ linkPreview: preview }));
    const note = await adapter.getNote(groupScope, "post-1");
    expect(note.linkPreview).toEqual(preview);
    const plain = await adapter.getNote(groupScope, "post-1");
    expect(plain.linkPreview).toBeUndefined();
  });

  it("create/update pass text as-is; own author name filled from profile", async () => {
    const { adapter, timeline } = makeAdapter();
    const created = await adapter.createNote(groupScope, { text: "題\n\n本文" });
    expect(timeline.createGroupNote).toHaveBeenCalledWith({
      homeId: "c-group1",
      text: "題\n\n本文",
    });
    expect(created.text).toBe("題\n\n本文");
    expect(created.authorName).toBe("自分");
    await adapter.updateNote(groupScope, "post-1", { text: "本文のみ" });
    expect(timeline.updateGroupNote).toHaveBeenCalledWith({
      homeId: "c-group1",
      postId: "post-1",
      text: "本文のみ",
    });
  });

  it("delete/like/unlike/comment-create route to group methods", async () => {
    const { adapter, timeline } = makeAdapter();
    await adapter.deleteNote(groupScope, "post-1");
    expect(timeline.deleteGroupNote).toHaveBeenCalledWith({ homeId: "c-group1", postId: "post-1" });
    const liked = await adapter.likeNote(groupScope, "post-1");
    expect(liked.likedByMe).toBe(true);
    await adapter.unlikeNote(groupScope, "post-1");
    const comment = await adapter.createNoteComment(groupScope, "post-1", " 新規 ");
    expect(timeline.createGroupNoteComment).toHaveBeenCalledWith({
      homeId: "c-group1",
      postId: "post-1",
      text: "新規",
    });
    expect(comment.authorName).toBe("自分");
  });

  it("forwards the paging cursor as {postId, updatedTime} with postLimit", async () => {
    const { adapter, timeline } = makeAdapter();
    await adapter.listNotes(groupScope, { postId: "post-20", updatedAt: 1700000001000 });
    expect(timeline.listGroupNotes).toHaveBeenCalledWith({
      homeId: "c-group1",
      postLimit: 20,
      postId: "post-20",
      updatedTime: 1700000001000,
    });
    await adapter.listNotes(squareScope, { postId: "post-20", updatedAt: 1700000001000 });
    expect(timeline.listSquareNotes).toHaveBeenCalledWith({
      homeId: "s-square1",
      postLimit: 20,
      postId: "post-20",
      updatedTime: 1700000001000,
    });
  });

  it("rejects empty text and empty comment", async () => {
    const { adapter } = makeAdapter();
    await expect(adapter.createNote(groupScope, { text: " " })).rejects.toThrow(/本文/);
    await expect(adapter.createNoteComment(groupScope, "post-1", " ")).rejects.toThrow(/コメント/);
  });
});

describe("NoteAdapter square scope", () => {
  it("routes every op with homeId = squareMid and text only (no title/body)", async () => {
    const { adapter, timeline } = makeAdapter();
    const notes = await adapter.listNotes(squareScope);
    expect(timeline.listSquareNotes).toHaveBeenCalledWith({ homeId: "s-square1", postLimit: 20 });
    expect(notes[0]).toMatchObject({ chatMid: "s-square1", text: "Square本文" });
    await adapter.getNote(squareScope, "post-1");
    expect(timeline.getSquareNote).toHaveBeenCalledWith({ homeId: "s-square1", postId: "post-1" });
    const created = await adapter.createNote(squareScope, { text: "本文" });
    expect(timeline.createSquareNote).toHaveBeenCalledWith({ homeId: "s-square1", text: "本文" });
    expect(created.chatMid).toBe("s-square1");
    await adapter.updateNote(squareScope, "post-1", { text: "更新" });
    expect(timeline.updateSquareNote).toHaveBeenCalledWith({
      homeId: "s-square1", postId: "post-1", text: "更新",
    });
    await adapter.deleteNote(squareScope, "post-1");
    expect(timeline.deleteSquareNote).toHaveBeenCalledWith({ homeId: "s-square1", postId: "post-1" });
    await adapter.unlikeNote(squareScope, "post-1");
    expect(timeline.unlikeSquareNote).toHaveBeenCalledWith({ homeId: "s-square1", postId: "post-1" });
  });

  it("omits actorId when the own squareMemberMid is unknown", async () => {
    const { adapter, timeline } = makeAdapter();
    await adapter.createNoteComment(squareScope, "post-1", "コメント");
    expect(timeline.createSquareNoteComment).toHaveBeenCalledWith({
      homeId: "s-square1", postId: "post-1", text: "コメント",
    });
    await adapter.likeNote(squareScope, "post-1");
    expect(timeline.likeSquareNote).toHaveBeenCalledWith({ homeId: "s-square1", postId: "post-1" });
  });

  it("sends actorId = own squareMemberMid when known", async () => {
    const { adapter, timeline } = makeAdapter(
      (squareMid) => (squareMid === "s-square1" ? "p-selfmember" : undefined),
    );
    await adapter.createNoteComment(squareScope, "post-1", "コメント");
    expect(timeline.createSquareNoteComment).toHaveBeenCalledWith({
      homeId: "s-square1", postId: "post-1", text: "コメント", actorId: "p-selfmember",
    });
    await adapter.likeNote(squareScope, "post-1");
    expect(timeline.likeSquareNote).toHaveBeenCalledWith({
      homeId: "s-square1", postId: "post-1", actorId: "p-selfmember",
    });
  });

  it("rejects a square scope without squareMid instead of using the chatMid", async () => {
    const { adapter, timeline } = makeAdapter();
    const bad = { kind: "square", chatMid: "m-squarechat1", squareMid: "" } as NoteScope;
    await expect(adapter.listNotes(bad)).rejects.toThrow(/squareMid/);
    await expect(adapter.createNote(bad, { text: "本文" })).rejects.toThrow(/squareMid/);
    expect(timeline.listSquareNotes).not.toHaveBeenCalled();
    expect(timeline.createSquareNote).not.toHaveBeenCalled();
  });
});

describe("parseNoteScope / noteHomeId", () => {
  it("accepts group and square scopes; home is chatMid / squareMid", () => {
    expect(parseNoteScope({ kind: "group", chatMid: "c-group1" })).toEqual(groupScope);
    expect(noteHomeId(groupScope)).toBe("c-group1");
    expect(parseNoteScope({ kind: "square", chatMid: "m-squarechat1", squareMid: "s-square1" }))
      .toEqual(squareScope);
    expect(noteHomeId(squareScope)).toBe("s-square1");
  });

  it("rejects a square scope without squareMid (extension RPC)", () => {
    expect(() => parseNoteScope({ kind: "square", chatMid: "m-squarechat1" }))
      .toThrow(/squareMid/);
    expect(() => parseNoteScope({ kind: "square", chatMid: "m-squarechat1", squareMid: "m-squarechat1" }))
      .toThrow(/squareMid/);
    expect(() => parseNoteScope({ kind: "user", chatMid: "u-self" })).toThrow(/note scope/);
    expect(() => parseNoteScope(null)).toThrow(/note scope/);
  });
});
