// @vitest-environment jsdom
// ui-cache unit tests. jsdom has no IndexedDB, so these cover the
// localStorage path (the fallback when the core cache stores do not
// exist yet); the IndexedDB path shares the same load/save logic and
// is verified against the mock app instead.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteDto, NoteScope } from "../backend/types";
import {
  NOTES_CACHE_TTL_MS,
  notesScopeKey,
  clearDraft,
  draftStorageKey,
  invalidateNotesCache,
  isCacheFresh,
  loadDraft,
  loadNotesCache,
  notesStorageKey,
  saveDraft,
  saveNotesCache,
} from "./ui-cache";

const groupScope: NoteScope = { kind: "group", chatMid: "c-group1" };
const squareScope: NoteScope = { kind: "square", chatMid: "m-squarechat1", squareMid: "s-square1" };

function note(postId: string): NoteDto {
  return {
    postId,
    chatMid: "c-group1",
    text: `本文 ${postId}`,
    authorMid: "u-other",
    authorName: "相手",
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
    likeCount: 2,
    likedByMe: false,
    commentCount: 1,
    comments: [
      {
        commentId: "comment-1",
        postId,
        authorMid: "u-other",
        authorName: "相手",
        text: "コメント",
        createdAt: 1700000002000,
      },
    ],
    hasMedia: false,
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isCacheFresh", () => {
  it("is fresh inside the TTL and stale at the boundary", () => {
    const savedAt = 1_000_000;
    expect(isCacheFresh(savedAt, NOTES_CACHE_TTL_MS, savedAt)).toBe(true);
    expect(isCacheFresh(savedAt, NOTES_CACHE_TTL_MS, savedAt + NOTES_CACHE_TTL_MS - 1)).toBe(true);
    expect(isCacheFresh(savedAt, NOTES_CACHE_TTL_MS, savedAt + NOTES_CACHE_TTL_MS)).toBe(false);
    expect(isCacheFresh(savedAt, NOTES_CACHE_TTL_MS, savedAt + NOTES_CACHE_TTL_MS + 1)).toBe(false);
  });

  it("rejects future and invalid timestamps", () => {
    expect(isCacheFresh(2000, NOTES_CACHE_TTL_MS, 1000)).toBe(false);
    expect(isCacheFresh(Number.NaN, NOTES_CACHE_TTL_MS, 1000)).toBe(false);
  });
});

describe("drafts (localStorage path)", () => {
  it("saves, restores and clears per chat", async () => {
    expect(await loadDraft("c-group1")).toBe("");
    await saveDraft("c-group1", "書きかけ");
    await saveDraft("u-friend", "別の下書き");
    expect(localStorage.getItem(draftStorageKey("c-group1"))).toBe("書きかけ");
    expect(await loadDraft("c-group1")).toBe("書きかけ");
    expect(await loadDraft("u-friend")).toBe("別の下書き");

    await clearDraft("c-group1");
    expect(await loadDraft("c-group1")).toBe("");
    expect(await loadDraft("u-friend")).toBe("別の下書き");
  });

  it("overwrites on re-save and clears on empty save", async () => {
    await saveDraft("c-group1", "一稿");
    await saveDraft("c-group1", "二稿");
    expect(await loadDraft("c-group1")).toBe("二稿");
    await saveDraft("c-group1", "");
    expect(await loadDraft("c-group1")).toBe("");
  });

  it("keeps call order when saves and clears race", async () => {
    const pending = [
      saveDraft("c-group1", "途中"),
      clearDraft("c-group1"),
      saveDraft("c-group1", "最後"),
    ];
    await Promise.all(pending);
    expect(await loadDraft("c-group1")).toBe("最後");
  });
});

describe("notes cache (localStorage path)", () => {
  it("serves the list within the TTL and misses after it", async () => {
    const start = 1_700_000_000_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(start);
    await saveNotesCache("u-self", groupScope, [note("post-1"), note("post-2")]);
    expect(localStorage.getItem(notesStorageKey("u-self", groupScope))).toContain("post-1");

    now.mockReturnValue(start + NOTES_CACHE_TTL_MS - 1);
    expect((await loadNotesCache("u-self", groupScope))?.map((n) => n.postId))
      .toEqual(["post-1", "post-2"]);

    now.mockReturnValue(start + NOTES_CACHE_TTL_MS);
    expect(await loadNotesCache("u-self", groupScope)).toBeNull();
  });

  it("caches an empty list as a hit, not a miss", async () => {
    await saveNotesCache("u-self", groupScope, []);
    expect(await loadNotesCache("u-self", groupScope)).toEqual([]);
  });

  it("separates scopes and accounts", async () => {
    await saveNotesCache("u-self", groupScope, [note("post-1")]);
    expect(await loadNotesCache("u-self", squareScope)).toBeNull();
    expect(await loadNotesCache("u-other-account", groupScope)).toBeNull();
    expect((await loadNotesCache("u-self", groupScope))?.length).toBe(1);
  });

  it("invalidation drops only the target scope", async () => {
    await saveNotesCache("u-self", groupScope, [note("post-1")]);
    await saveNotesCache("u-self", squareScope, [note("post-2")]);

    await invalidateNotesCache("u-self", groupScope);
    expect(await loadNotesCache("u-self", groupScope)).toBeNull();
    expect((await loadNotesCache("u-self", squareScope))?.map((n) => n.postId))
      .toEqual(["post-2"]);

    // A fresh save after invalidation is served again.
    await saveNotesCache("u-self", groupScope, [note("post-3")]);
    expect((await loadNotesCache("u-self", groupScope))?.map((n) => n.postId))
      .toEqual(["post-3"]);
  });

  it("ignores a corrupted entry", async () => {
    localStorage.setItem(notesStorageKey("u-self", groupScope), "{broken");
    expect(await loadNotesCache("u-self", groupScope)).toBeNull();
    localStorage.setItem(
      notesStorageKey("u-self", groupScope),
      JSON.stringify({ savedAt: Date.now(), notes: [{ postId: 1 }] }),
    );
    expect(await loadNotesCache("u-self", groupScope)).toBeNull();
    // Entries cached before embedded comments/hasMedia are rejected.
    const legacy = { ...note("post-legacy") } as Record<string, unknown>;
    delete legacy.comments;
    delete legacy.hasMedia;
    localStorage.setItem(
      notesStorageKey("u-self", groupScope),
      JSON.stringify({ savedAt: Date.now(), notes: [legacy] }),
    );
    expect(await loadNotesCache("u-self", groupScope)).toBeNull();
  });

  it("square notes cache is shared across chats of one Square, split by Square", async () => {
    const otherChatSameSquare: NoteScope = {
      kind: "square", chatMid: "m-squarechat2", squareMid: "s-square1",
    };
    const otherSquare: NoteScope = {
      kind: "square", chatMid: "m-squarechat1", squareMid: "s-square2",
    };
    expect(notesScopeKey("u-self", otherChatSameSquare))
      .toBe(notesScopeKey("u-self", squareScope));
    expect(notesScopeKey("u-self", otherSquare))
      .not.toBe(notesScopeKey("u-self", squareScope));
    await saveNotesCache("u-self", squareScope, [note("post-9")]);
    expect((await loadNotesCache("u-self", otherChatSameSquare))?.map((n) => n.postId))
      .toEqual(["post-9"]);
    expect(await loadNotesCache("u-self", otherSquare)).toBeNull();
  });
});
