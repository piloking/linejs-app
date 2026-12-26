import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, NOTE_PAGE_SIZE, type BackendEvent, type ConnectionSettings, type NoteScope } from "../src/backend/types";

const FAST = {
  qrPinDelayMs: 5,
  qrReadyDelayMs: 15,
  passwordPinDelayMs: 5,
  passwordReadyDelayMs: 15,
  tokenReadyDelayMs: 5,
  replyDelayMs: 10,
};

let backend: MockBackend | undefined;
afterEach(() => {
  backend?.dispose();
  backend = undefined;
});

function make(settings: Partial<ConnectionSettings> = {}, options = {}) {
  backend = new MockBackend({ ...DEFAULT_SETTINGS, backendKind: "mock", ...settings }, { ...FAST, ...options });
  return backend;
}

async function loginQr(b: MockBackend) {
  const qrUrls: string[] = [];
  const pins: string[] = [];
  const state = await b.loginWithQr({
    onQrUrl: (url) => qrUrls.push(url),
    onPin: (pin) => pins.push(pin),
  });
  return { state, qrUrls, pins };
}

const waitForEvent = (b: MockBackend, pred: (e: BackendEvent) => boolean) =>
  new Promise<BackendEvent>((resolve) => {
    const off = b.subscribe((e) => {
      if (pred(e)) {
        off();
        resolve(e);
      }
    });
  });

describe("MockBackend login", () => {
  it("QR login: dummy QR URL, PIN, then ready", async () => {
    const b = make();
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
    const events: BackendEvent[] = [];
    b.subscribe((e) => events.push(e));

    const { state, qrUrls, pins } = await loginQr(b);
    expect(qrUrls).toHaveLength(1);
    expect(qrUrls[0]).toContain("mock");
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatch(/^\d{6}$/);
    expect(state.status).toBe("ready");
    if (state.status === "ready") expect(state.profile.mid).toBeTruthy();
    expect(await b.restoreSession()).toEqual(state);
    expect(events.some((e) => e.type === "session" && e.state.status === "logging-in")).toBe(true);
    expect(events.some((e) => e.type === "connection" && e.connected)).toBe(true);
  });

  it("password login shows PIN and becomes ready; empty credentials reject", async () => {
    const b = make();
    await expect(b.loginWithPassword("", "", {})).rejects.toThrow();
    await expect(b.loginWithPassword("not-an-email", "pw", {})).rejects.toThrow();
    const pins: string[] = [];
    const state = await b.loginWithPassword("user@example.com", "secret", {
      onPin: (pin) => pins.push(pin),
    });
    expect(state.status).toBe("ready");
    expect(pins[0]).toMatch(/^\d{6}$/);
  });

  it("token login becomes ready; empty token rejects", async () => {
    const b = make();
    await expect(b.loginWithToken("  ")).rejects.toThrow();
    expect((await b.loginWithToken("dummy-token")).status).toBe("ready");
  });

  it("data methods reject before login, logout returns to logged-out", async () => {
    const b = make();
    await expect(b.listFriends()).rejects.toThrow(/not logged in/);
    await expect(b.listChats()).rejects.toThrow(/not logged in/);
    await loginQr(b);
    await b.logout();
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
    await expect(b.listChats()).rejects.toThrow(/not logged in/);
  });

  it("dispose during QR login rejects the pending login", async () => {
    const b = make({}, { qrReadyDelayMs: 60_000 });
    const pending = b.loginWithQr({});
    const assertion = expect(pending).rejects.toThrow(/cancelled/);
    b.dispose();
    await assertion;
  });

  it("QR login abort: AbortError, session back to logged-out, no late ready", async () => {
    const b = make({}, { qrPinDelayMs: 5, qrReadyDelayMs: 30 });
    const pins: string[] = [];
    const controller = new AbortController();
    const pending = b.loginWithQr({ onPin: (pin) => pins.push(pin) }, controller.signal);
    const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await assertion;
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
    // Timers were cleared: PIN/ready never arrive after the abort.
    await new Promise((r) => setTimeout(r, 60));
    expect(pins).toEqual([]);
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
  });

  it("QR login with an already-aborted signal issues no QR code", async () => {
    const b = make();
    const qrUrls: string[] = [];
    const controller = new AbortController();
    controller.abort();
    await expect(
      b.loginWithQr({ onQrUrl: (url) => qrUrls.push(url) }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(qrUrls).toEqual([]);
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
  });

  it("aborted QR attempt does not clobber the next attempt", async () => {
    const b = make({}, { qrReadyDelayMs: 20 });
    const controller = new AbortController();
    const first = b.loginWithQr({}, controller.signal);
    const firstAssertion = expect(first).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    const second = b.loginWithQr({});
    await firstAssertion;
    expect((await second).status).toBe("ready");
    expect((await b.restoreSession()).status).toBe("ready");
  });

  it("QR expiry simulation: TimeoutError + logged-out, next attempt succeeds", async () => {
    const b = make({}, { qrExpireDelayMs: 5, qrExpireTimes: 1, qrReadyDelayMs: 15 });
    const qrUrls: string[] = [];
    await expect(
      b.loginWithQr({ onQrUrl: (url) => qrUrls.push(url) }),
    ).rejects.toMatchObject({
      name: "TimeoutError",
      message: "checkQrCodeVerified timed out",
    });
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
    const state = await b.loginWithQr({ onQrUrl: (url) => qrUrls.push(url) });
    expect(state.status).toBe("ready");
    expect(qrUrls).toHaveLength(2);
    expect(qrUrls[0]).not.toBe(qrUrls[1]);
  });
});

describe("MockBackend data", () => {
  it("friends 8, chats 7 (user/group/room + Keepメモ), messages incl. sticker/image/e2ee states", async () => {
    const b = make();
    await loginQr(b);

    const friends = await b.listFriends();
    expect(friends).toHaveLength(8);
    expect(friends.every((f) => f.isFriend && f.displayName)).toBe(true);

    const chats = await b.listChats();
    expect(chats).toHaveLength(8);
    expect(chats.some((c) => c.name === "Keepメモ")).toBe(true);
    expect(new Set(chats.map((c) => c.type))).toEqual(new Set(["user", "group", "room"]));
    for (const chat of chats) {
      expect(chat.lastMessageText).toBeTruthy();
      expect(chat.lastMessageAt).toBeGreaterThan(0);
      const page = await b.listMessages(chat.mid);
      expect(page.messages.length).toBeGreaterThanOrEqual(chat.name === "Keepメモ" ? 1 : 3);
      const times = page.messages.map((m) => m.createdAt);
      expect(times).toEqual([...times].sort((a, z) => a - z)); // oldest -> newest
      expect(page.messages.every((m) => m.chatMid === chat.mid)).toBe(true);
    }

    const all = (
      await Promise.all(chats.map((c) => b.listMessages(c.mid)))
    ).flatMap((p) => p.messages);
    expect(all.some((m) => m.kind === "text")).toBe(true);
    const sticker = all.find((m) => m.kind === "sticker");
    expect(sticker?.sticker?.imageUrl).toContain("stickershop.line-scdn.net");
    const image = all.find((m) => m.kind === "image");
    expect(image?.media?.previewUrl).toBeTruthy();
    expect(all.some((m) => m.e2eeState === "decrypted")).toBe(true);
    expect(all.some((m) => m.e2eeState === "failed")).toBe(true);
  });

  it("listMessages paginates with cursor", async () => {
    const b = make({}, { messagePageSize: 2 });
    await loginQr(b);
    const first = await b.listMessages("c-group-dev");
    expect(first.messages).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await b.listMessages("c-group-dev", first.nextCursor);
    expect(second.messages.length).toBeGreaterThan(0);
    expect(second.messages.at(-1)!.createdAt).toBeLessThan(first.messages[0].createdAt);
    await expect(b.listMessages("no-such-chat")).rejects.toThrow(/not found/);
  });

  it("returned DTOs are copies (mutation does not leak)", async () => {
    const b = make();
    await loginQr(b);
    const chats = await b.listChats();
    chats[0].unreadCount = 999;
    expect((await b.listChats())[0].unreadCount).not.toBe(999);
  });
});

describe("MockBackend sending / events", () => {
  it("sendText appends own message, emits events, peer auto-replies with read receipt", async () => {
    const b = make();
    await loginQr(b);
    const events: BackendEvent[] = [];
    b.subscribe((e) => events.push(e));

    const replyPromise = waitForEvent(
      b,
      (e) => e.type === "message" && e.message.fromMid !== "u-self",
    );
    const sent = await b.sendText("c-aoi", "こんにちは");
    expect(sent.fromMid).toBe("u-self");
    expect(sent.text).toBe("こんにちは");
    expect(events.some((e) => e.type === "message" && e.message.id === sent.id)).toBe(true);
    expect(events.some((e) => e.type === "chat-updated" && e.chatMid === "c-aoi")).toBe(true);
    const page = await b.listMessages("c-aoi");
    expect(page.messages.at(-1)?.id).toBe(sent.id);

    const reply = await replyPromise;
    if (reply.type === "message") {
      expect(reply.message.chatMid).toBe("c-aoi");
      expect(reply.message.text).toBeTruthy();
    }
    // Read receipt for the sent message arrived before/with the reply.
    expect(
      events.some(
        (e) =>
          e.type === "message-updated" &&
          e.message.id === sent.id &&
          (e.message.readByCount ?? 0) >= 1,
      ),
    ).toBe(true);
    await expect(b.sendText("c-aoi", "   ")).rejects.toThrow();
    await expect(b.sendText("no-such-chat", "hi")).rejects.toThrow(/not found/);
  });

  it("sendSticker, markRead, react (toggle), unsend", async () => {
    const b = make();
    await loginQr(b);

    const sticker = await b.sendSticker("c-ken", "1", "42");
    expect(sticker.kind).toBe("sticker");
    expect(sticker.sticker?.imageUrl).toContain("/42/");

    const chats = await b.listChats();
    const aoi = chats.find((c) => c.mid === "c-aoi")!;
    expect(aoi.unreadCount).toBeGreaterThan(0);
    const last = (await b.listMessages("c-aoi")).messages.at(-1)!;
    await b.markRead("c-aoi", last.id);
    expect((await b.listChats()).find((c) => c.mid === "c-aoi")?.unreadCount).toBe(0);

    await b.react("c-aoi", last.id, "❤️");
    let msg = (await b.listMessages("c-aoi")).messages.find((m) => m.id === last.id)!;
    expect(msg.reactions).toEqual(expect.arrayContaining([expect.objectContaining({ mid: "u-self", reaction: "❤️", atMillis: expect.any(Number) })]));
    await b.react("c-aoi", last.id, "❤️"); // toggle off
    msg = (await b.listMessages("c-aoi")).messages.find((m) => m.id === last.id)!;
    expect(msg.reactions?.some((r) => r.mid === "u-self")).toBe(false);

    const mine = await b.sendText("c-aoi", "取り消すメッセージ");
    await b.unsend("c-aoi", mine.id);
    const unsent = (await b.listMessages("c-aoi")).messages.find((m) => m.id === mine.id)!;
    expect(unsent.unsent).toBe(true);
    // Body is retained in the DTO/DB; only rendering hides it.
    expect(unsent.text).toBe("取り消すメッセージ");
    await expect(b.unsend("c-aoi", last.id)).rejects.toThrow(); // peer's message
  });

  it("unsubscribe stops event delivery", async () => {
    const b = make();
    await loginQr(b);
    const handler = vi.fn();
    const off = b.subscribe(handler);
    off();
    await b.sendText("c-aoi", "hi");
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("MockBackend Square", () => {
  it("squares, square chats, members, messages, send + auto-reply", async () => {
    const b = make();
    await loginQr(b);
    expect((await b.listSquares()).length).toBeGreaterThanOrEqual(1);
    const squareChats = await b.listSquareChats();
    expect(squareChats.length).toBeGreaterThanOrEqual(1);
    const target = squareChats[0];
    expect((await b.listSquareMembers(target.mid)).length).toBeGreaterThan(0);
    expect((await b.listSquareMessages(target.mid)).messages.length).toBeGreaterThan(0);

    const replyPromise = waitForEvent(
      b,
      (e) => e.type === "message" && e.message.chatMid === target.mid && e.message.fromMid !== "u-self",
    );
    const sent = await b.sendSquareText(target.mid, "こんにちは、Square");
    expect(sent.chatMid).toBe(target.mid);
    await replyPromise;
    await expect(b.listSquareMessages("no-such")).rejects.toThrow(/not found/);
  });

  it("square send emits message-read receipts from every other member", async () => {
    const b = make();
    await loginQr(b);
    const target = (await b.listSquareChats())[0];
    const members = (await b.listSquareMembers(target.mid)).filter((m) => m.mid !== "u-self");
    const reads: Extract<BackendEvent, { type: "message-read" }>[] = [];
    b.subscribe((e) => { if (e.type === "message-read") reads.push(e); });
    const sent = await b.sendSquareText(target.mid, "既読確認");
    await vi.waitFor(() => expect(reads.length).toBe(members.length));
    expect(reads.every((e) => e.chatMid === target.mid && e.messageId === sent.id)).toBe(true);
    expect(reads.map((e) => e.readerMid).sort()).toEqual(members.map((m) => m.mid).sort());
    const page = await b.listSquareMessages(target.mid);
    expect(page.messages.find((m) => m.id === sent.id)?.readByCount).toBe(members.length);
  });

  it("seed: m/t squareChat mids, members incl. self, unread/last-message summaries", async () => {
    const b = make();
    await loginQr(b);
    const squares = await b.listSquares();
    const squareChats = await b.listSquareChats();
    expect(squares.every((sq) => sq.mid.startsWith("s"))).toBe(true);
    expect(squareChats.every((c) => c.mid.startsWith("m") || c.mid.startsWith("t"))).toBe(true);
    for (const chat of squareChats) {
      expect(squares.some((sq) => sq.mid === chat.squareMid)).toBe(true);
      expect(chat.lastMessageText).toBeTruthy();
      expect(chat.lastMessageAt).toBeGreaterThan(0);
      const members = await b.listSquareMembers(chat.mid);
      expect(members.some((m) => m.mid === "u-self")).toBe(true);
      // Every seeded sender resolves to a member name.
      const page = await b.listSquareMessages(chat.mid);
      for (const m of page.messages) {
        expect(members.some((member) => member.mid === m.fromMid)).toBe(true);
      }
      expect(chat.lastMessageText).toBe(page.messages.at(-1)?.text ?? chat.lastMessageText);
    }
    expect(squareChats.find((c) => c.name === "雑談")?.unreadCount).toBe(2);
  });

  it("generic TalkRoom methods branch to Square (list/send/markRead/react/unsend/sticker)", async () => {
    const b = make();
    await loginQr(b);
    const target = (await b.listSquareChats()).find((c) => c.name === "雑談")!;

    const page = await b.listMessages(target.mid);
    expect(page.messages.length).toBeGreaterThan(0);
    expect(page.messages.every((m) => m.chatMid === target.mid)).toBe(true);

    const sent = await b.sendText(target.mid, "汎用sendTextから");
    expect(sent.chatMid).toBe(target.mid);
    expect((await b.listSquareMessages(target.mid)).messages.some((m) => m.id === sent.id)).toBe(true);

    const sticker = await b.sendSticker(target.mid, "1", "7");
    expect(sticker.kind).toBe("sticker");

    await b.react(target.mid, page.messages[0].id, "❤️");
    const reacted = (await b.listSquareMessages(target.mid)).messages.find(
      (m) => m.id === page.messages[0].id,
    )!;
    expect(reacted.reactions).toEqual(expect.arrayContaining([expect.objectContaining({ mid: "u-self", reaction: "❤️", atMillis: expect.any(Number) })]));

    await b.unsend(target.mid, sent.id);
    const unsent = (await b.listSquareMessages(target.mid)).messages.find((m) => m.id === sent.id)!;
    expect(unsent.unsent).toBe(true);

    expect((await b.listSquareChats()).find((c) => c.mid === target.mid)?.unreadCount).toBeGreaterThan(0);
    await b.markRead(target.mid, sticker.id);
    expect((await b.listSquareChats()).find((c) => c.mid === target.mid)?.unreadCount).toBe(0);
  });
});

describe("MockBackend notes", () => {
  const groupScope: NoteScope = { kind: "group", chatMid: "c-group-dev" };

  it("seed notes exist for a group and a Square, with comments/likes", async () => {
    const b = make();
    await loginQr(b);
    const groupNotes = await b.listNotes(groupScope);
    expect(groupNotes.length).toBeGreaterThanOrEqual(2);
    expect(
      groupNotes.every(
        (n) => n.chatMid === "c-group-dev" && n.authorName && (n.text || n.hasMedia),
      ),
    ).toBe(true);
    // Comments are embedded in the note; there is no comment-list call.
    const withComments = groupNotes.find((n) => n.commentCount > 0)!;
    expect(withComments.comments).toHaveLength(withComments.commentCount);
    expect(withComments.comments[0].authorName).toBeTruthy();
    expect((await b.getNote(groupScope, withComments.postId)).comments)
      .toEqual(withComments.comments);
    // Media-only seed: empty text, hasMedia, no media body in the DTO.
    const mediaOnly = groupNotes.find((n) => n.hasMedia)!;
    expect(mediaOnly.text).toBe("");
    expect(mediaOnly).not.toHaveProperty("media");

    const squareChat = (await b.listSquareChats()).find((c) => c.name === "雑談")!;
    const squareScope: NoteScope = {
      kind: "square", chatMid: squareChat.mid, squareMid: squareChat.squareMid,
    };
    const squareNotes = await b.listNotes(squareScope);
    expect(squareNotes.length).toBeGreaterThanOrEqual(1);
    // NoteDto.chatMid is the note home: the squareMid, not the chat.
    expect(squareNotes[0].chatMid).toBe(squareChat.squareMid);
    // Same list from another chat in the same Square.
    const sibling = (await b.listSquareChats())
      .find((c) => c.squareMid === squareChat.squareMid && c.mid !== squareChat.mid)!;
    const viaSibling = await b.listNotes({
      kind: "square", chatMid: sibling.mid, squareMid: sibling.squareMid,
    });
    expect(viaSibling.map((n) => n.postId)).toEqual(squareNotes.map((n) => n.postId));
    expect(squareNotes[0].likeCount).toBeGreaterThan(0);
    expect(squareNotes[0].comments).toHaveLength(squareNotes[0].commentCount);
    // Scopes are isolated: a group postId is not visible from the Square scope.
    await expect(b.getNote(squareScope, groupNotes[0].postId)).rejects.toThrow(/not found/);
    await expect(b.listNotes({ kind: "group", chatMid: "c-aoi" })).rejects.toThrow(/not found/);
    await expect(b.listNotes({ kind: "square", chatMid: "m-nope", squareMid: "s-nope" }))
      .rejects.toThrow(/not found/);
    // A chat paired with a different Square is rejected, not guessed.
    const otherSquareChat = (await b.listSquareChats())
      .find((c) => c.squareMid !== squareChat.squareMid)!;
    await expect(b.listNotes({
      kind: "square", chatMid: squareChat.mid, squareMid: otherSquareChat.squareMid,
    })).rejects.toThrow(/not found/);
  });

  it("note CRUD + comment + like/unlike (group)", async () => {
    const b = make();
    await loginQr(b);
    // Text only; notes have no title concept.
    await expect(b.createNote(groupScope, { text: " " })).rejects.toThrow();
    const created = await b.createNote(groupScope, { text: "新しいノート\n\n本文です" });
    expect(created.authorMid).toBe("u-self");
    expect(created.likeCount).toBe(0);
    expect(created.likedByMe).toBe(false);
    expect(created.comments).toEqual([]);
    expect(created.hasMedia).toBe(false);
    expect((await b.listNotes(groupScope)).some((n) => n.postId === created.postId)).toBe(true);
    expect(await b.getNote(groupScope, created.postId)).toEqual(created);

    const updated = await b.updateNote(groupScope, created.postId, {
      text: "更新したノート\n\n更新した本文",
    });
    expect(updated.text).toBe("更新したノート\n\n更新した本文");
    expect(updated.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);

    const comment = await b.createNoteComment(groupScope, created.postId, "コメントです");
    expect(comment.authorMid).toBe("u-self");
    // The created comment is reflected in getNote/listNotes comments.
    const afterComment = await b.getNote(groupScope, created.postId);
    expect(afterComment.comments).toEqual([comment]);
    expect(afterComment.commentCount).toBe(1);
    expect(
      (await b.listNotes(groupScope)).find((n) => n.postId === created.postId)?.comments,
    ).toEqual([comment]);
    await expect(b.createNoteComment(groupScope, created.postId, "  ")).rejects.toThrow();

    const liked = await b.likeNote(groupScope, created.postId);
    expect(liked).toMatchObject({ likedByMe: true, likeCount: 1 });
    // Idempotent: liking again does not double-count.
    expect((await b.likeNote(groupScope, created.postId)).likeCount).toBe(1);
    const unliked = await b.unlikeNote(groupScope, created.postId);
    expect(unliked).toMatchObject({ likedByMe: false, likeCount: 0 });
    expect((await b.unlikeNote(groupScope, created.postId)).likeCount).toBe(0);

    await b.deleteNote(groupScope, created.postId);
    await expect(b.getNote(groupScope, created.postId)).rejects.toThrow(/not found/);
    expect((await b.listNotes(groupScope)).some((n) => n.postId === created.postId)).toBe(false);
  });

  it("note CRUD in a Square scope; other authors' notes are read-only", async () => {
    const b = make();
    await loginQr(b);
    const squareChat = (await b.listSquareChats()).find((c) => c.name === "雑談")!;
    const scope: NoteScope = {
      kind: "square", chatMid: squareChat.mid, squareMid: squareChat.squareMid,
    };

    const created = await b.createNote(scope, { text: "Squareのノート\n\n本文" });
    expect(created.chatMid).toBe(squareChat.squareMid);
    await b.createNoteComment(scope, created.postId, "いいね");
    expect((await b.likeNote(scope, created.postId)).likeCount).toBe(1);
    await b.deleteNote(scope, created.postId);
    await expect(b.getNote(scope, created.postId)).rejects.toThrow(/not found/);

    const others = (await b.listNotes(scope)).find((n) => n.authorMid !== "u-self")!;
    await expect(
      b.updateNote(scope, others.postId, { text: "書き換え" }),
    ).rejects.toThrow();
    await expect(b.deleteNote(scope, others.postId)).rejects.toThrow();
    // But commenting / liking someone else's note works.
    await b.createNoteComment(scope, others.postId, "参加します");
    const liked = await b.likeNote(scope, others.postId);
    expect(liked.likedByMe).toBe(true);
    expect(liked.likeCount).toBe(others.likeCount + 1);
  });
});

describe("MockBackend notes paging", () => {
  const groupScope: NoteScope = { kind: "group", chatMid: "c-group-dev" };

  it("pages the seeded group list: full first page, older second page, then empty", async () => {
    const b = make();
    await loginQr(b);
    const first = await b.listNotes(groupScope);
    expect(first).toHaveLength(NOTE_PAGE_SIZE);
    // Newest first.
    expect(first.every((n, i) => i === 0 || first[i - 1].updatedAt >= n.updatedAt)).toBe(true);
    const last = first[first.length - 1];
    const second = await b.listNotes(groupScope, {
      postId: last.postId,
      updatedAt: last.updatedAt,
    });
    expect(second.length).toBeGreaterThan(0);
    expect(second.length).toBeLessThan(NOTE_PAGE_SIZE);
    expect(second.every((n) => n.updatedAt < last.updatedAt)).toBe(true);
    const ids = new Set(first.map((n) => n.postId));
    expect(second.some((n) => ids.has(n.postId))).toBe(false);
    const tail = second[second.length - 1];
    expect(
      await b.listNotes(groupScope, { postId: tail.postId, updatedAt: tail.updatedAt }),
    ).toEqual([]);
  });

  it("pages a Square scope; equal timestamps neither skip nor repeat", async () => {
    const b = make();
    await loginQr(b);
    const squareChat = (await b.listSquareChats()).find((c) => c.name === "雑談")!;
    const scope: NoteScope = {
      kind: "square", chatMid: squareChat.mid, squareMid: squareChat.squareMid,
    };
    // Created back-to-back, so updatedAt ties are likely; paging
    // must still walk every note exactly once.
    for (let i = 0; i < NOTE_PAGE_SIZE + 3; i++) {
      await b.createNote(scope, { text: `ページング ${i}` });
    }
    const seen: string[] = [];
    let cursor: { postId: string; updatedAt: number } | undefined;
    for (let page = 0; page < 5; page++) {
      const notes = await b.listNotes(scope, cursor);
      seen.push(...notes.map((n) => n.postId));
      if (notes.length < NOTE_PAGE_SIZE) break;
      const last = notes[notes.length - 1];
      cursor = { postId: last.postId, updatedAt: last.updatedAt };
    }
    expect(seen.length).toBeGreaterThan(NOTE_PAGE_SIZE);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("a cursor whose note is gone falls back to strictly older", async () => {
    const b = make();
    await loginQr(b);
    const first = await b.listNotes(groupScope);
    const last = first[first.length - 1];
    const page = await b.listNotes(groupScope, {
      postId: "note-gone",
      updatedAt: last.updatedAt,
    });
    expect(page.length).toBeGreaterThan(0);
    expect(page.every((n) => n.updatedAt < last.updatedAt)).toBe(true);
  });
});

describe("MockBackend OBS / settings", () => {
  it("applySettings is retained", async () => {
    const b = make();
    const next = { ...DEFAULT_SETTINGS, backendKind: "mock" as const, device: "DESKTOPWIN" as const };
    await b.applySettings(next);
    expect(b.getSettings()).toEqual(next);
  });

  it("OBS disabled: download/upload reject with OBS error", async () => {
    const b = make({ obsMode: "disabled" });
    await loginQr(b);
    const image = (await b.listMessages("c-misaki")).messages.find((m) => m.kind === "image")!;
    await expect(b.downloadMedia(image)).rejects.toThrow(/OBS/);
    const file = new File(["x"], "a.txt", { type: "text/plain" });
    await expect(b.uploadMedia("c-aoi", file)).rejects.toThrow(/OBS/);
  });

  it("OBS proxy: download/upload fetch the configured proxy URL", async () => {
    const fetchFn = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("media-bytes", { status: 200 }),
    );
    const b = make(
      { obsMode: "proxy", obsProxyUrl: "https://obs-proxy.example.com/" },
      { fetchFn: fetchFn as unknown as typeof fetch },
    );
    await loginQr(b);
    const image = (await b.listMessages("c-misaki")).messages.find((m) => m.kind === "image")!;
    const blob = await b.downloadMedia(image);
    expect(await blob.text()).toBe("media-bytes");
    expect(fetchFn.mock.calls[0][0]).toBe(
      `https://obs-proxy.example.com/download?chatMid=c-misaki&messageId=${image.id}`,
    );

    const file = new File(["hello"], "hello.txt", { type: "text/plain" });
    const uploaded = await b.uploadMedia("c-aoi", file);
    expect(uploaded.kind).toBe("file");
    expect(uploaded.media?.fileName).toBe("hello.txt");
    const [uploadUrl, uploadInit] = fetchFn.mock.calls[1];
    expect(uploadUrl).toBe("https://obs-proxy.example.com/upload");
    expect(uploadInit?.method).toBe("POST");
    expect(uploadInit?.body).toBeInstanceOf(FormData);
  });

  it("OBS proxy without URL / proxy HTTP error reject", async () => {
    const noUrl = make({ obsMode: "proxy", obsProxyUrl: "" });
    await loginQr(noUrl);
    const image = (await noUrl.listMessages("c-misaki")).messages.find((m) => m.kind === "image")!;
    await expect(noUrl.downloadMedia(image)).rejects.toThrow(/proxy URL/);
    noUrl.dispose();

    const fetchFn = vi.fn(async () => new Response("nope", { status: 502 }));
    const failing = make(
      { obsMode: "proxy", obsProxyUrl: "https://obs-proxy.example.com" },
      { fetchFn },
    );
    backend = failing;
    await loginQr(failing);
    await expect(failing.downloadMedia(image)).rejects.toThrow(/HTTP 502/);
  });

  it("OBS direct: download returns placeholder blob, upload appends message", async () => {
    const b = make({ obsMode: "direct" });
    await loginQr(b);
    const image = (await b.listMessages("c-misaki")).messages.find((m) => m.kind === "image")!;
    const blob = await b.downloadMedia(image);
    expect(blob.size).toBeGreaterThan(0);
    const file = new File(["png"], "pic.png", { type: "image/png" });
    const uploaded = await b.uploadMedia("c-aoi", file);
    expect(uploaded.kind).toBe("image");
  });
});

describe("MockBackend getProfileByMid (profile popup seeds)", () => {
  it("friend / self / official resolve with seed isFriend/isSelf", async () => {
    const b = make();
    await loginQr(b);
    const friend = await b.getProfileByMid("u-aoi");
    expect(friend.displayName).toBe("佐藤 葵");
    expect(friend.isFriend).toBe(true);
    const self = await b.getProfileByMid("u-self");
    expect(self.isSelf).toBe(true);
    expect(self.displayName).toBe("自分（モック）");
    const official = await b.getProfileByMid("u-official");
    expect(official.isOfficial).toBe(true);
    expect(official.isFriend).toBe(false);
  });

  it("non-friend u-stranger: lookup only, absent from friends/chats, has cover", async () => {
    const b = make();
    await loginQr(b);
    expect((await b.listFriends()).map((f) => f.mid)).not.toContain("u-stranger");
    expect((await b.listChats()).map((c) => c.mid)).not.toContain("u-stranger");
    const stranger = await b.getProfileByMid("u-stranger");
    expect(stranger.displayName).toBe("非友達ユーザー（モック）");
    expect(stranger.statusMessage).toBeTruthy();
    expect(stranger.isFriend).toBe(false);
    expect(await b.getUserCover("u-stranger")).toContain("mock-stranger-cover");
    // Profile -> トーク: not-yet-created 1:1 members resolve the name.
    const members = await b.listChatMembers("u-stranger");
    expect(members.map((m) => m.displayName)).toContain("非友達ユーザー（モック）");
  });

  it("normal p member / own p member / registry p seeds resolve", async () => {
    const b = make();
    await loginQr(b);
    const member = await b.getProfileByMid("p-mock-member");
    expect(member.displayName).toBe("オープンチャットメンバー（モック）");
    expect(member.membershipState).toBe("JOINED");
    expect(member.isSelf).toBeUndefined();
    const selfMember = await b.getProfileByMid("p-mock-self");
    expect(selfMember.isSelf).toBe(true);
    expect(selfMember.membershipState).toBe("JOINED");
    // Existing registry seeds (approval queue etc.) still resolve.
    expect((await b.getProfileByMid("p-pending-1")).membershipState).toBe("JOIN_REQUESTED");
    expect((await b.getProfileByMid("p-banned-1")).membershipState).toBe("BANNED");
    expect((await b.getProfileByMid("p-left-1")).membershipState).toBe("LEFT");
  });

  it("bot v-mock-bot resolves as isBot", async () => {
    const b = make();
    await loginQr(b);
    const bot = await b.getProfileByMid("v-mock-bot");
    expect(bot.displayName).toBe("お知らせBot（モック）");
    expect(bot.isBot).toBe(true);
    expect(bot.isFriend).toBe(false);
  });

  it("unknown u/p/v and unsupported prefixes reject with spec wording", async () => {
    const b = make();
    await loginQr(b);
    await expect(b.getProfileByMid("u-unknown")).rejects.toThrow(/プロフィールを取得できませんでした/);
    await expect(b.getProfileByMid("p-unknown")).rejects.toThrow(/メンバーを取得できませんでした/);
    await expect(b.getProfileByMid("v-unknown")).rejects.toThrow(/Botを取得できませんでした/);
    await expect(b.getProfileByMid("c-group-dev")).rejects.toThrow(/mid の形式が不正です/);
    await expect(b.getProfileByMid("x-unknown")).rejects.toThrow(/mid の形式が不正です/);
  });

  it("returned DTOs are copies (mutation does not leak into seeds)", async () => {
    const b = make();
    await loginQr(b);
    (await b.getProfileByMid("u-stranger")).displayName = "書き換え";
    (await b.getProfileByMid("p-mock-member")).displayName = "書き換え";
    (await b.getProfileByMid("v-mock-bot")).displayName = "書き換え";
    expect((await b.getProfileByMid("u-stranger")).displayName).toBe("非友達ユーザー（モック）");
    expect((await b.getProfileByMid("p-mock-member")).displayName)
      .toBe("オープンチャットメンバー（モック）");
    expect((await b.getProfileByMid("v-mock-bot")).displayName).toBe("お知らせBot（モック）");
  });
});

describe("MockBackend friend add (searchId / ticket)", () => {
  it("resolves mock_stranger by LINE ID and mock-user-ticket-1 by ticket", async () => {
    const b = make();
    await loginQr(b);
    const byId = await b.findUserBySearchIdOrTicket({ searchId: "mock_stranger" });
    expect(byId.mid).toBe("u-stranger");
    expect(byId.isFriend).toBe(false);
    const byTicket = await b.findUserBySearchIdOrTicket({ ticket: "mock-user-ticket-1" });
    expect(byTicket.mid).toBe("u-stranger");
    const self = await b.findUserBySearchIdOrTicket({ searchId: "mock_self" });
    expect(self.isSelf).toBe(true);
    await expect(b.findUserBySearchIdOrTicket({ searchId: "nobody" }))
      .rejects.toThrow(/見つかりませんでした/);
    await expect(b.findUserBySearchIdOrTicket({ ticket: "expired" }))
      .rejects.toThrow(/見つかりませんでした/);
  });

  it("addFriend moves the user into listFriends (instance state, idempotent)", async () => {
    const b = make();
    await loginQr(b);
    expect((await b.listFriends()).map((f) => f.mid)).not.toContain("u-stranger");
    const added = await b.addFriend("u-stranger", { kind: "ticket", hint: "mock-user-ticket-1" });
    expect(added.isFriend).toBe(true);
    expect((await b.listFriends()).map((f) => f.mid)).toContain("u-stranger");
    expect((await b.getProfileByMid("u-stranger")).isFriend).toBe(true);
    expect((await b.findUserBySearchIdOrTicket({ searchId: "mock_stranger" })).isFriend)
      .toBe(true);
    await b.addFriend("u-stranger");
    expect((await b.listFriends()).filter((f) => f.mid === "u-stranger")).toHaveLength(1);
    await expect(b.addFriend("u-self")).rejects.toThrow(/自分自身/);
    await expect(b.addFriend("p-mock-member")).rejects.toThrow(/通常ユーザー/);
    await expect(b.addFriend("u-unknown")).rejects.toThrow(/見つかりませんでした/);
    // A fresh instance does not inherit the added friend.
    const b2 = make();
    await loginQr(b2);
    expect((await b2.listFriends()).map((f) => f.mid)).not.toContain("u-stranger");
  });
});
