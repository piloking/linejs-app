// Unit tests for the NoteDto adapter (note.ts) over a fake linejs
// Timeline service. Wire-form assertions live in linejs itself
// (base/timeline/mod.test.ts); here only text mapping, scope
// routing and validation are covered. Notes have no title concept.
import { describe, expect, it, vi } from "vitest";
import type { NoteComment, NotePost, Timeline } from "@evex-dev/linejs/base";
import type { NoteScope } from "../types";
import { NoteAdapter } from "./note";

const groupScope: NoteScope = { kind: "group", chatMid: "c-group1" };
const squareScope: NoteScope = { kind: "square", chatMid: "m-squarechat1" };

function post(overrides: Partial<NotePost> = {}): NotePost {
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
    raw: {},
    ...overrides,
  };
}

function makeAdapter() {
  const timeline = {
    listGroupNotes: vi.fn(async () => [post()]),
    getGroupNote: vi.fn(async () => post()),
    createGroupNote: vi.fn(async (options: { homeId: string; text: string }) =>
      post({ homeId: options.homeId, text: options.text, authorMid: "u-self", authorName: undefined }),
    ),
    updateGroupNote: vi.fn(async (options: { text: string }) => post({ text: options.text })),
    deleteGroupNote: vi.fn(async () => {}),
    listGroupNoteComments: vi.fn(async (): Promise<NoteComment[]> => [
      {
        commentId: "comment-1",
        postId: "post-1",
        text: "コメント",
        authorMid: "u-other",
        authorName: "相手",
        createdTime: 1700000002000,
        raw: {},
      },
    ]),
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
      post({ homeId: "m-squarechat1", title: "Square題", body: "Square本文", text: "Square題\n\nSquare本文" }),
    ]),
    getSquareNote: vi.fn(async () => post({ homeId: "m-squarechat1", title: "Square題", body: "Square本文" })),
    createSquareNote: vi.fn(async (options: { squareChatMid: string; title: string; body: string }) =>
      post({ homeId: options.squareChatMid, title: options.title, body: options.body, text: `${options.title}\n\n${options.body}` }),
    ),
    updateSquareNote: vi.fn(async (options: { title: string; body: string }) =>
      post({ title: options.title, body: options.body }),
    ),
    deleteSquareNote: vi.fn(async () => {}),
    listSquareNoteComments: vi.fn(async (): Promise<NoteComment[]> => []),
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
  });
  return { adapter, timeline };
}

describe("NoteAdapter group scope", () => {
  it("lists via listGroupNotes and maps text as-is", async () => {
    const { adapter, timeline } = makeAdapter();
    const notes = await adapter.listNotes(groupScope);
    expect(timeline.listGroupNotes).toHaveBeenCalledWith({ homeId: "c-group1" });
    expect(notes[0]).toMatchObject({
      postId: "post-1",
      chatMid: "c-group1",
      text: "1行目\n\n本文",
      authorName: "相手",
      likeCount: 2,
    });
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

  it("delete/like/unlike/comments route to group methods", async () => {
    const { adapter, timeline } = makeAdapter();
    await adapter.deleteNote(groupScope, "post-1");
    expect(timeline.deleteGroupNote).toHaveBeenCalledWith({ homeId: "c-group1", postId: "post-1" });
    const liked = await adapter.likeNote(groupScope, "post-1");
    expect(liked.likedByMe).toBe(true);
    await adapter.unlikeNote(groupScope, "post-1");
    const comments = await adapter.listNoteComments(groupScope, "post-1");
    expect(comments[0].text).toBe("コメント");
    const comment = await adapter.createNoteComment(groupScope, "post-1", " 新規 ");
    expect(timeline.createGroupNoteComment).toHaveBeenCalledWith({
      homeId: "c-group1",
      postId: "post-1",
      text: "新規",
    });
    expect(comment.authorName).toBe("自分");
  });

  it("rejects empty text and empty comment", async () => {
    const { adapter } = makeAdapter();
    await expect(adapter.createNote(groupScope, { text: " " })).rejects.toThrow(/本文/);
    await expect(adapter.createNoteComment(groupScope, "post-1", " ")).rejects.toThrow(/コメント/);
  });
});

describe("NoteAdapter square scope", () => {
  it("routes to Square methods; wire title/body joined into text, creation sends title \"\"", async () => {
    const { adapter, timeline } = makeAdapter();
    const notes = await adapter.listNotes(squareScope);
    expect(timeline.listSquareNotes).toHaveBeenCalledWith({ squareChatMid: "m-squarechat1" });
    expect(notes[0].text).toBe("Square題\n\nSquare本文");
    await adapter.createNote(squareScope, { text: "本文" });
    expect(timeline.createSquareNote).toHaveBeenCalledWith({
      squareChatMid: "m-squarechat1",
      title: "",
      body: "本文",
    });
    await adapter.deleteNote(squareScope, "post-1");
    expect(timeline.deleteSquareNote).toHaveBeenCalled();
    await adapter.likeNote(squareScope, "post-1");
    expect(timeline.likeSquareNote).toHaveBeenCalled();
  });
});
