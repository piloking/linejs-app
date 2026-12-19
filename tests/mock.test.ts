import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, type BackendEvent, type ConnectionSettings } from "../src/backend/types";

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
});

describe("MockBackend data", () => {
  it("friends 8, chats 6 (user/group/room), messages incl. sticker/image/e2ee states", async () => {
    const b = make();
    await loginQr(b);

    const friends = await b.listFriends();
    expect(friends).toHaveLength(8);
    expect(friends.every((f) => f.isFriend && f.displayName)).toBe(true);

    const chats = await b.listChats();
    expect(chats).toHaveLength(6);
    expect(new Set(chats.map((c) => c.type))).toEqual(new Set(["user", "group", "room"]));
    for (const chat of chats) {
      expect(chat.lastMessageText).toBeTruthy();
      expect(chat.lastMessageAt).toBeGreaterThan(0);
      const page = await b.listMessages(chat.mid);
      expect(page.messages.length).toBeGreaterThanOrEqual(3);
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
    expect(msg.reactions).toContainEqual({ mid: "u-self", reaction: "❤️" });
    await b.react("c-aoi", last.id, "❤️"); // toggle off
    msg = (await b.listMessages("c-aoi")).messages.find((m) => m.id === last.id)!;
    expect(msg.reactions?.some((r) => r.mid === "u-self")).toBe(false);

    const mine = await b.sendText("c-aoi", "取り消すメッセージ");
    await b.unsend("c-aoi", mine.id);
    const unsent = (await b.listMessages("c-aoi")).messages.find((m) => m.id === mine.id)!;
    expect(unsent.unsent).toBe(true);
    expect(unsent.text).toBeUndefined();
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
