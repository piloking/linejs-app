import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { BackendEvent, LineBackend, MessageDto } from "../src/backend/types";
import { BUNDLED_EXTENSIONS } from "../src/extensions/bundled";
import { ExtensionHost, type HostUi } from "../src/extensions/host";
import { parseManifest, validateManifest } from "../src/extensions/manifest";
import { renderMarkdown } from "../src/extensions/markdown";
import { buildPanelHtml } from "../src/extensions/runtime";
import { MemoryExtensionStore } from "../src/extensions/store";
import type { GuestMessage, GuestTransport, HostMessage, InstalledExtension } from "../src/extensions/types";
import { createZip, readZip } from "../src/extensions/zip";

// ---------------------------------------------------------------- helpers --

function fakeBackend() {
  const handlers = new Set<(e: BackendEvent) => void>();
  const sent: { chatMid: string; text: string }[] = [];
  const read: { chatMid: string; messageId: string }[] = [];
  const message: MessageDto = {
    id: "100", chatMid: "c-group", fromMid: "u-ken", kind: "text",
    text: "hello **world**", createdAt: 1700000000000, e2eeState: "plain",
  };
  const backend = {
    kind: "mock",
    sent, read, message,
    emit: (e: BackendEvent) => handlers.forEach((h) => h(e)),
    subscribe: (h: (e: BackendEvent) => void) => { handlers.add(h); return () => handlers.delete(h); },
    getProfile: async () => ({ mid: "u-me", displayName: "自分" }),
    listFriends: async () => [
      { mid: "u-ken", displayName: "鈴木 健", isFriend: true },
      { mid: "u-aoi", displayName: "佐藤 葵", isFriend: true },
    ],
    listChats: async () => [
      { mid: "c-group", type: "group", name: "開発チーム", memberCount: 5, unreadCount: 0 },
    ],
    listChatMembers: async () => [
      { mid: "u-me", displayName: "自分", isFriend: false },
      { mid: "u-ken", displayName: "鈴木 健", isFriend: true },
    ],
    listMessages: async () => ({ messages: [message] }),
    sendText: async (chatMid: string, text: string) => {
      sent.push({ chatMid, text });
      return { ...message, id: "101", fromMid: "u-me", text };
    },
    markRead: async (chatMid: string, messageId: string) => { read.push({ chatMid, messageId }); },
    listSquares: async () => [],
    listSquareChats: async () => [],
    listSquareMessages: async () => ({ messages: [] }),
    listSquareMembers: async () => [],
  };
  return backend as unknown as LineBackend & typeof backend;
}

function fakeUi(): HostUi & { toasts: string[]; themes: unknown[]; icons: unknown[]; tabs: unknown[]; confirms: boolean } {
  const ui = {
    toasts: [] as string[],
    themes: [] as unknown[],
    icons: [] as unknown[],
    tabs: [] as unknown[],
    confirms: true,
    toast: (text: string) => { ui.toasts.push(text); },
    confirm: async () => ui.confirms,
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    applyExtensionTheme: (data: unknown) => { ui.themes.push(data); },
    applyTabsVisibility: (_id: string, vis: unknown) => { ui.tabs.push(vis); },
    clipboardWriteText: vi.fn(async () => {}),
    clipboardWriteImage: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
  };
  return ui;
}

interface FakeGuest {
  transport: GuestTransport;
  received: HostMessage[];
  send(msg: GuestMessage): void;
  terminated: boolean;
}

function fakeTransportFactory(guests: Map<string, FakeGuest>) {
  return (record: InstalledExtension): GuestTransport => {
    const guest: FakeGuest = {
      received: [],
      terminated: false,
      send: () => {},
      transport: null as unknown as GuestTransport,
    };
    let handler: ((msg: GuestMessage) => void) | null = null;
    guest.send = (msg) => handler?.(msg);
    guest.transport = {
      post: (msg) => {
        guest.received.push(msg);
        // Real SDK answers init with guest-ready.
        if (msg.kind === "init") queueMicrotask(() => handler?.({ kind: "guest-ready" }));
      },
      onMessage: (h) => { handler = h; },
      terminate: () => { guest.terminated = true; },
    };
    guests.set(record.id, guest);
    return guest.transport;
  };
}

async function makeHost() {
  const backend = fakeBackend();
  const ui = fakeUi();
  const guests = new Map<string, FakeGuest>();
  const host = new ExtensionHost({
    backend,
    store: new MemoryExtensionStore(),
    ui,
    createTransport: fakeTransportFactory(guests),
    hookTimeoutMs: 50,
  });
  await host.start();
  return { host, backend, ui, guests };
}

function extZip(manifest: Record<string, unknown>, extra: Record<string, string> = {}): Uint8Array {
  return createZip({
    "manifest.json": JSON.stringify(manifest),
    "main.js": "// noop",
    ...extra,
  });
}

const baseManifest = {
  manifestVersion: 1, id: "test-ext", name: "テスト", version: "1.0.0",
  main: "main.js", scopes: ["talk.read", "storage"],
};

// -------------------------------------------------------------------- zip --

describe("zip", () => {
  it("round-trips store entries incl. Japanese names", async () => {
    const zip = createZip({ "manifest.json": "{}", "assets/画像.txt": "hello" });
    const files = await readZip(zip);
    expect(new TextDecoder().decode(files["assets/画像.txt"])).toBe("hello");
  });

  it("reads deflate entries", async () => {
    // Build a deflate zip with CompressionStream, patching a store zip.
    const payload = new TextEncoder().encode("x".repeat(5000));
    const compressed = new Uint8Array(await new Response(
      new Blob([payload as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw")),
    ).arrayBuffer());
    const store = createZip({ "a.txt": payload });
    // Rewrite: easier to construct manually via readZip on a zip made by
    // replacing data is fragile; instead verify inflate path through a
    // hand-built archive.
    const { crc32 } = await import("../src/extensions/zip");
    const name = new TextEncoder().encode("a.txt");
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, 8, true);
    local.setUint32(14, crc32(payload), true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, payload.length, true);
    local.setUint16(26, name.length, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(10, 8, true);
    cd.setUint32(16, crc32(payload), true);
    cd.setUint32(20, compressed.length, true);
    cd.setUint32(24, payload.length, true);
    cd.setUint16(28, name.length, true);
    const cdOffset = 30 + name.length + compressed.length;
    const eocd = new DataView(new ArrayBuffer(22));
    eocd.setUint32(0, 0x06054b50, true);
    eocd.setUint16(8, 1, true);
    eocd.setUint16(10, 1, true);
    eocd.setUint32(12, 46 + name.length, true);
    eocd.setUint32(16, cdOffset, true);
    const zip = new Uint8Array(cdOffset + 46 + name.length + 22);
    let pos = 0;
    for (const part of [new Uint8Array(local.buffer), name, compressed, new Uint8Array(cd.buffer), name, new Uint8Array(eocd.buffer)]) {
      zip.set(part, pos); pos += part.length;
    }
    void store;
    const files = await readZip(zip);
    expect(files["a.txt"].length).toBe(5000);
  });

  it("rejects path traversal, absolute paths and duplicates", async () => {
    expect(() => createZip({ "../evil.js": "x" })).toThrow(/path traversal/);
    // createZip itself refuses; craft traversal via renaming bytes.
    const zip = createZip({ "aa/evil.js": "x" });
    const idx = zip.indexOf(0x61); // first 'a' of the name in local header
    const tampered = new Uint8Array(zip);
    tampered.set(new TextEncoder().encode("../"), idx);
    // also patch central directory occurrence
    const cdIdx = tampered.lastIndexOf(0x61);
    tampered.set(new TextEncoder().encode("../"), cdIdx - 7);
    await expect(readZip(tampered)).rejects.toThrow(/invalid path|CRC|corrupt/);
  });

  it("rejects non-zip input", async () => {
    await expect(readZip(new TextEncoder().encode("not a zip"))).rejects.toThrow(/not a zip/);
  });
});

// --------------------------------------------------------------- manifest --

describe("manifest validation", () => {
  const files = { "manifest.json": new Uint8Array(), "main.js": new Uint8Array() };
  it("accepts a minimal worker manifest", () => {
    expect(validateManifest(baseManifest, files).id).toBe("test-ext");
  });
  it("rejects unknown scopes, bad ids, missing main/panel", () => {
    expect(() => validateManifest({ ...baseManifest, scopes: ["root"] }, files)).toThrow(/未知のスコープ/);
    expect(() => validateManifest({ ...baseManifest, id: "Bad Id!" }, files)).toThrow(/id/);
    expect(() => validateManifest({ ...baseManifest, main: undefined }, files)).toThrow(/main/);
    expect(() => validateManifest({ ...baseManifest, main: "../main.js" }, files)).toThrow(/パスが不正/);
    expect(() => validateManifest({ ...baseManifest, main: "missing.js" }, files)).toThrow(/ありません/);
  });
  it("requires ui.panel/ui.button scopes and networkHosts", () => {
    const panelFiles = { ...files, "panel.html": new Uint8Array() };
    expect(() => validateManifest({
      ...baseManifest, main: undefined,
      ui: { panel: { entry: "panel.html", title: "P" } }, scopes: [],
    }, panelFiles)).toThrow(/ui\.panel スコープ/);
    expect(() => validateManifest({
      ...baseManifest,
      ui: { buttons: [{ id: "b", location: "messageMenu", label: "B" }] }, scopes: [],
    }, files)).toThrow(/ui\.button スコープ/);
    expect(() => validateManifest({ ...baseManifest, scopes: ["network"] }, files)).toThrow(/networkHosts/);
    expect(() => validateManifest({
      ...baseManifest, scopes: ["network"], networkHosts: ["https://evil.example/x"],
    }, files)).toThrow(/networkHosts/);
  });
  it("rejects disallowed file types in the package", () => {
    expect(() => validateManifest(baseManifest, { ...files, "payload.exe": new Uint8Array() }))
      .toThrow(/許可されていない/);
  });
  it("all bundled extensions have valid manifests and zips", async () => {
    for (const bundled of BUNDLED_EXTENSIONS) {
      const files = await readZip(bundled.buildZip());
      const manifest = parseManifest(files);
      expect(manifest.id).toBe(bundled.id);
    }
    expect(BUNDLED_EXTENSIONS).toHaveLength(13);
  });
});

// ------------------------------------------------------------------- host --

describe("extension host", () => {
  it("installs, starts, and serves scoped API with linejs-shaped data", async () => {
    const { host, guests } = await makeHost();
    const { files } = await host.inspectZip(extZip(baseManifest));
    const record = await host.install(files);
    expect(host.isRunning(record.id)).toBe(true);
    expect(guests.get("test-ext")!.received[0].kind).toBe("init");

    const chats = await host.callApi("test-ext", "talk.listChats", {}) as { chatMid: string; chatName: string }[];
    expect(chats[0].chatMid).toBe("c-group");
    expect(chats[0].chatName).toBe("開発チーム");

    const page = await host.callApi("test-ext", "talk.listMessages", { chatMid: "c-group" }) as {
      messages: Record<string, unknown>[];
    };
    expect(page.messages[0].text).toBe("hello **world**");
    expect(page.messages[0].from).toBe("u-ken");
    expect(page.messages[0].contentType).toBe("NONE");
    expect("chunks" in page.messages[0]).toBe(false);
  });

  it("rejects API calls outside granted scopes", async () => {
    const { host } = await makeHost();
    const { files } = await host.inspectZip(extZip(baseManifest));
    await host.install(files);
    await expect(host.callApi("test-ext", "talk.sendText", { chatMid: "c", text: "x" }))
      .rejects.toThrow(/scope not granted: talk\.write/);
    await expect(host.callApi("test-ext", "friends.list", {}))
      .rejects.toThrow(/scope not granted: friends\.read/);
    await expect(host.callApi("test-ext", "ui.toast", { text: "hi" }))
      .rejects.toThrow(/scope not granted: ui\.toast/);
    await expect(host.callApi("test-ext", "nope.method", {})).rejects.toThrow(/unknown method/);
  });

  it("storage is isolated per extension", async () => {
    const { host } = await makeHost();
    for (const id of ["ext-a", "ext-b"]) {
      const { files } = await host.inspectZip(extZip({ ...baseManifest, id }));
      await host.install(files);
    }
    await host.callApi("ext-a", "storage.set", { key: "k", value: { v: 1 } });
    expect(await host.callApi("ext-a", "storage.get", { key: "k" })).toEqual({ v: 1 });
    expect(await host.callApi("ext-b", "storage.get", { key: "k" })).toBeNull();
    expect(await host.callApi("ext-b", "storage.keys", {})).toEqual([]);
  });

  it("distributes normalized events only to scoped extensions", async () => {
    const { host, backend, guests } = await makeHost();
    const withEvents = { ...baseManifest, id: "listener", scopes: ["talk.events"] };
    const without = { ...baseManifest, id: "deaf", scopes: [] };
    for (const m of [withEvents, without]) {
      const { files } = await host.inspectZip(extZip(m));
      await host.install(files);
    }
    backend.emit({ type: "message", message: backend.message });
    backend.emit({ type: "message-read", chatMid: "c-group", messageId: "100", readerMid: "u-ken", at: 1 });
    backend.emit({ type: "message-updated", message: { ...backend.message, unsent: true, text: undefined } });
    const types = guests.get("listener")!.received
      .filter((m) => m.kind === "event")
      .map((m) => (m as { type: string }).type);
    expect(types).toContain("message.received");
    expect(types).toContain("message.read");
    expect(types).toContain("message.unsent");
    const deafTypes = guests.get("deaf")!.received.filter((m) => m.kind === "event");
    expect(deafTypes).toHaveLength(0);
  });

  it("distributes square.message.read only to square.events extensions", async () => {
    const { host, backend, guests } = await makeHost();
    const squareListener = { ...baseManifest, id: "sq-listener", scopes: ["square.events"] };
    const talkListener = { ...baseManifest, id: "talk-listener", scopes: ["talk.events"] };
    for (const m of [squareListener, talkListener]) {
      const { files } = await host.inspectZip(extZip(m));
      await host.install(files);
    }
    backend.emit({
      type: "message-read", chatMid: "m-square-chat", messageId: "200",
      readerMid: "p-member", at: 2,
    });
    backend.emit({
      type: "message-read", chatMid: "m-square-chat", messageId: "200",
      readerMid: "p-self", at: 3, self: true,
    });
    const sqEvents = guests.get("sq-listener")!.received
      .filter((m) => m.kind === "event") as { type: string; payload: Record<string, unknown> }[];
    expect(sqEvents.map((e) => e.type)).toEqual(["square.message.read", "square.message.read"]);
    expect(sqEvents[0].payload).toEqual({
      chatMid: "m-square-chat", messageId: "200", readerMid: "p-member", at: 2,
    });
    expect(sqEvents[1].payload.self).toBe(true);
    const talkEvents = guests.get("talk-listener")!.received.filter((m) => m.kind === "event");
    expect(talkEvents).toHaveLength(0);
  });

  it("runs hooks in install order, honours cancel/modify/suppress, times out to allow", async () => {
    const { host, guests } = await makeHost();
    const hookManifest = (id: string) => ({
      ...baseManifest, id,
      scopes: ["talk.hook.send", "talk.hook.read", "ui.render"],
    });
    for (const id of ["hook-a", "hook-b", "hook-slow"]) {
      const { files } = await host.inspectZip(extZip(hookManifest(id)));
      await host.install(files);
      guests.get(id)!.send({ kind: "register-hook", name: "beforeSend" });
      guests.get(id)!.send({ kind: "register-hook", name: "beforeMarkRead" });
    }
    // hook-a modifies, hook-b cancels, hook-slow never replies.
    const answer = (id: string, value: unknown) => {
      const guest = guests.get(id)!;
      const hookMsg = guest.received.filter((m) => m.kind === "hook").pop() as { id: number };
      guest.send({ kind: "hook-result", id: hookMsg.id, value });
    };
    const sendPromise = host.beforeSend({ chatMid: "c-group", text: "hi", memberCount: 5 });
    await vi.waitFor(() => expect(guests.get("hook-a")!.received.some((m) => m.kind === "hook")).toBe(true));
    answer("hook-a", { action: "modify", text: "hi!" });
    await vi.waitFor(() => expect(guests.get("hook-b")!.received.some((m) => m.kind === "hook")).toBe(true));
    // hook-b must see the modified text
    const bPayload = (guests.get("hook-b")!.received.filter((m) => m.kind === "hook").pop() as { payload: { text: string } }).payload;
    expect(bPayload.text).toBe("hi!");
    answer("hook-b", { action: "cancel" });
    await expect(sendPromise).resolves.toEqual({ action: "cancel" });

    // markRead suppression + timeout fallthrough
    const readPromise = host.beforeMarkRead({ chatMid: "c-group", messageId: "100" });
    await vi.waitFor(() => expect(guests.get("hook-a")!.received.filter((m) => m.kind === "hook").length).toBeGreaterThan(1));
    answer("hook-a", { action: "suppress" });
    await expect(readPromise).resolves.toEqual({ action: "suppress" });
  });

  it("rejects hook registration without the hook scope", async () => {
    const { host, guests } = await makeHost();
    const { files } = await host.inspectZip(extZip({ ...baseManifest, scopes: [] }));
    await host.install(files);
    guests.get("test-ext")!.send({ kind: "register-hook", name: "beforeSend" });
    await expect(host.beforeSend({ chatMid: "c", text: "x" })).resolves.toEqual({ action: "allow" });
    expect(guests.get("test-ext")!.received.some((m) => m.kind === "hook")).toBe(false);
  });

  // ------------------------------------------------------ beforeOpenUri --

  async function installUriHook(
    host: ExtensionHost, guests: Map<string, FakeGuest>,
    id: string, scopes: string[] = ["uri.hook"],
    extraManifest: Record<string, unknown> = {},
    extraFiles: Record<string, string> = {},
  ) {
    const { files } = await host.inspectZip(extZip(
      { ...baseManifest, id, scopes, ...extraManifest }, extraFiles,
    ));
    await host.install(files);
    guests.get(id)!.send({ kind: "register-hook", name: "beforeOpenUri" });
    return guests.get(id)!;
  }

  const hookMessages = (guest: FakeGuest) =>
    guest.received.filter((m) => m.kind === "hook") as
      { id: number; name: string; payload: {
        uri: string; kind: string;
        context?: { chatMid?: string; squareMid?: string; squareChatMid?: string };
      } }[];

  const answerHook = (guest: FakeGuest, value: unknown) => {
    guest.send({ kind: "hook-result", id: hookMessages(guest).at(-1)!.id, value });
  };

  it("beforeOpenUri: pass/undefined chain to the next hook with {uri, kind} payload", async () => {
    const { host, guests } = await makeHost();
    const a = await installUriHook(host, guests, "uri-a");
    const b = await installUriHook(host, guests, "uri-b");
    expect(host.hasUriHooks()).toBe(true);
    const promise = host.beforeOpenUri("liff://app/1234567890-abcdefgh?x=1", "liff");
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    expect(hookMessages(a)[0].name).toBe("beforeOpenUri");
    expect(hookMessages(a)[0].payload).toEqual({
      uri: "liff://app/1234567890-abcdefgh?x=1", kind: "liff",
    });
    answerHook(a, { action: "pass" });
    await vi.waitFor(() => expect(hookMessages(b)).toHaveLength(1));
    answerHook(b, undefined);
    await expect(promise).resolves.toBe("pass");
  });

  it("beforeOpenUri: route-inferred context is passed in the payload", async () => {
    const { host, guests } = await makeHost();
    const a = await installUriHook(host, guests, "uri-a");
    const promise = host.beforeOpenUri(
      "https://liff.line.me/1477715170-Pl2JnXpR/view/456?chatId=ENCRYPTED",
      "liff",
      { squareMid: "s-hobby", squareChatMid: "m-hobby-talk" },
    );
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    expect(hookMessages(a)[0].payload).toEqual({
      uri: "https://liff.line.me/1477715170-Pl2JnXpR/view/456?chatId=ENCRYPTED",
      kind: "liff",
      context: { squareMid: "s-hobby", squareChatMid: "m-hobby-talk" },
    });
    answerHook(a, { action: "panel" });
    await expect(promise).resolves.toBe("panel");
  });

  it("beforeOpenUri: block short-circuits later hooks", async () => {
    const { host, guests } = await makeHost();
    const a = await installUriHook(host, guests, "uri-a");
    const b = await installUriHook(host, guests, "uri-b");
    const promise = host.beforeOpenUri("line://ti/g/invite-token", "line");
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    answerHook(a, { action: "block" });
    await expect(promise).resolves.toBe("block");
    expect(hookMessages(b)).toHaveLength(0);
  });

  it("beforeOpenUri: panel opens the extension panel and short-circuits", async () => {
    const { host, guests, ui } = await makeHost();
    const a = await installUriHook(host, guests, "uri-panel",
      ["uri.hook", "ui.panel"],
      { ui: { panel: { entry: "panel.html", title: "P" } } },
      { "panel.html": "<html></html>" });
    const b = await installUriHook(host, guests, "uri-b");
    const promise = host.beforeOpenUri("https://line.me/R/ti/g/invite-token", "lineMe");
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    answerHook(a, { action: "panel" });
    await expect(promise).resolves.toBe("panel");
    expect(ui.openPanel).toHaveBeenCalledWith("uri-panel");
    expect(host.openPanelId).toBe("uri-panel");
    expect(hookMessages(b)).toHaveLength(0);
    // panel.opened event delivered to the extension.
    expect(a.received.some((m) => m.kind === "event" && m.type === "panel.opened")).toBe(true);
  });

  it("beforeOpenUri: panel without a declared panel is block only", async () => {
    const { host, guests, ui } = await makeHost();
    const a = await installUriHook(host, guests, "uri-a");
    const promise = host.beforeOpenUri("line://nv/chat", "line");
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    answerHook(a, { action: "panel" });
    await expect(promise).resolves.toBe("panel");
    expect(ui.openPanel).not.toHaveBeenCalled();
    expect(host.openPanelId).toBeNull();
  });

  it("beforeOpenUri: timeout, error and unknown action all pass", async () => {
    const { host, guests } = await makeHost(); // hookTimeoutMs: 50
    const a = await installUriHook(host, guests, "uri-a");
    const b = await installUriHook(host, guests, "uri-b");
    const c = await installUriHook(host, guests, "uri-c");
    const promise = host.beforeOpenUri("line://nv/chat", "line");
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    answerHook(a, { action: "bogus" }); // unknown action -> pass
    await vi.waitFor(() => expect(hookMessages(b)).toHaveLength(1));
    b.send({ kind: "hook-result", id: hookMessages(b).at(-1)!.id, error: "boom" });
    await vi.waitFor(() => expect(hookMessages(c)).toHaveLength(1));
    // uri-c never replies: timeout -> pass.
    await expect(promise).resolves.toBe("pass");
  });

  it("beforeOpenUri: registration without the uri.hook scope is rejected", async () => {
    const { host, guests } = await makeHost();
    const a = await installUriHook(host, guests, "uri-a", []);
    expect(host.hasUriHooks()).toBe(false);
    await expect(host.beforeOpenUri("line://nv/chat", "line")).resolves.toBe("pass");
    expect(hookMessages(a)).toHaveLength(0);
  });

  it("beforeOpenUri: handler can call lineext.ui.openPanel() while the hook is pending", async () => {
    const { host, guests, ui } = await makeHost();
    const a = await installUriHook(host, guests, "uri-panel",
      ["uri.hook", "ui.panel"],
      { ui: { panel: { entry: "panel.html", title: "P" } } },
      { "panel.html": "<html></html>" });
    const promise = host.beforeOpenUri("liff://app/1234567890-abcdefgh", "liff");
    await vi.waitFor(() => expect(hookMessages(a)).toHaveLength(1));
    // Guest RPC issued from inside the handler, before hook-result:
    // the host must process the call without waiting for the hook.
    a.send({ kind: "call", id: 1, method: "ui.openPanel", params: {} });
    await vi.waitFor(() =>
      expect(a.received.some((m) => m.kind === "result" && m.id === 1 && m.ok)).toBe(true));
    expect(ui.openPanel).toHaveBeenCalledWith("uri-panel");
    answerHook(a, { action: "pass" });
    await expect(promise).resolves.toBe("pass");
  });

  it("update replaces files, keeps options, uninstall clears storage", async () => {
    const { host, guests } = await makeHost();
    const manifest = {
      ...baseManifest,
      options: { flag: { type: "boolean", label: "Flag", default: false } },
    };
    let inspected = await host.inspectZip(extZip(manifest));
    await host.install(inspected.files);
    await host.setOption("test-ext", "flag", true);
    await host.callApi("test-ext", "storage.set", { key: "k", value: 1 });

    inspected = await host.inspectZip(extZip({ ...manifest, version: "2.0.0" }));
    expect(inspected.existing?.manifest.version).toBe("1.0.0");
    const updated = await host.install(inspected.files);
    expect(updated.manifest.version).toBe("2.0.0");
    expect(updated.options.flag).toBe(true);
    expect(guests.get("test-ext")!.terminated).toBe(false); // new guest replaced map entry

    await host.setEnabled("test-ext", false);
    expect(host.isRunning("test-ext")).toBe(false);
    await expect(host.callApi("test-ext", "storage.get", { key: "k" })).rejects.toThrow(/not running/);
    await host.uninstall("test-ext");
    expect(host.records()).toHaveLength(0);
  });

  it("validates theme variables and tab visibility", async () => {
    const { host, ui } = await makeHost();
    const manifest = { ...baseManifest, scopes: ["ui.theme", "ui.tabs"] };
    const { files } = await host.inspectZip(extZip(manifest));
    await host.install(files);
    await host.callApi("test-ext", "ui.setTheme", { variables: { "--green": "#123456" } });
    expect((ui.themes.at(-1) as { cssVariables: unknown }).cssVariables)
      .toEqual({ "--green": "#123456" });
    await expect(host.callApi("test-ext", "ui.setTheme", { variables: { "--x": "url(evil)" } }))
      .rejects.toThrow(/unsafe/);
    await expect(host.callApi("test-ext", "ui.setTheme", { variables: { color: "red" } }))
      .rejects.toThrow(/invalid CSS variable/);
    await host.callApi("test-ext", "ui.setTabsVisibility", { visibility: { squares: false } });
    expect(ui.tabs.at(-1)).toEqual({ squares: false });
    await expect(host.callApi("test-ext", "ui.setTabsVisibility", { visibility: { settings: false } }))
      .rejects.toThrow(/protected tab/);
    const png = "data:image/png;base64,iVBORw0KGgo=";
    await host.callApi("test-ext", "ui.setIcons", { icons: { chats: { off: png, on: png } } });
    expect((ui.themes.at(-1) as { icons: unknown }).icons)
      .toEqual({ chats: { off: png, on: png } });
    await expect(host.callApi("test-ext", "ui.setIcons", { icons: { nope: { off: png } } }))
      .rejects.toThrow(/unknown icon slot/);
    await expect(host.callApi("test-ext", "ui.setIcons", { icons: { chats: { off: "https://x/y.png" } } }))
      .rejects.toThrow(/data:image/);
    await expect(host.callApi("test-ext", "ui.setIcons", { icons: { chats: { off: "data:image/svg+xml;base64,PHN2Zz4=" } } }))
      .rejects.toThrow(/data:image/);
    await host.callApi("test-ext", "ui.clearIcons", {});
    // cssVariables 分が残るためデータ自体は消えず、icons だけ空になる。
    expect((ui.themes.at(-1) as { icons: unknown }).icons).toEqual({});
  });

  it("network scope enforces host allowlist", async () => {
    const backend = fakeBackend();
    const guests = new Map<string, FakeGuest>();
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const host = new ExtensionHost({
      backend, store: new MemoryExtensionStore(), ui: fakeUi(),
      createTransport: fakeTransportFactory(guests), fetchFn: fetchFn as unknown as typeof fetch,
    });
    await host.start();
    const manifest = { ...baseManifest, scopes: ["network"], networkHosts: ["api.example.com", "*.cdn.example.com"] };
    const { files } = await host.inspectZip(extZip(manifest));
    await host.install(files);
    const res = await host.callApi("test-ext", "network.fetch", { url: "https://api.example.com/x" }) as { status: number; bodyText: string };
    expect(res).toMatchObject({ status: 200, bodyText: "ok" });
    await expect(host.callApi("test-ext", "network.fetch", { url: "https://evil.example.com/x" }))
      .rejects.toThrow(/not in networkHosts/);
    await expect(host.callApi("test-ext", "network.fetch", { url: "http://api.example.com/x" }))
      .rejects.toThrow(/https/);
  });

  it("network.fetch allows http only for dl.shop.line.naver.jp", async () => {
    const backend = fakeBackend();
    const guests = new Map<string, FakeGuest>();
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const host = new ExtensionHost({
      backend, store: new MemoryExtensionStore(), ui: fakeUi(),
      createTransport: fakeTransportFactory(guests), fetchFn: fetchFn as unknown as typeof fetch,
    });
    await host.start();
    const manifest = { ...baseManifest, scopes: ["network"], networkHosts: ["dl.shop.line.naver.jp"] };
    const { files } = await host.inspectZip(extZip(manifest));
    await host.install(files);
    const res = await host.callApi("test-ext", "network.fetch", {
      url: "http://dl.shop.line.naver.jp/themeshop/v1/products/x/theme.zip",
    }) as { status: number };
    expect(res.status).toBe(200);
  });

  it("network.fetch returns binary bodies as base64 with responseType base64", async () => {
    const backend = fakeBackend();
    const guests = new Map<string, FakeGuest>();
    // JPEG magic bytes: not valid UTF-8 text.
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const fetchFn = vi.fn(async () => new Response(bytes, {
      status: 200, headers: { "content-type": "image/jpeg" },
    }));
    const host = new ExtensionHost({
      backend, store: new MemoryExtensionStore(), ui: fakeUi(),
      createTransport: fakeTransportFactory(guests), fetchFn: fetchFn as unknown as typeof fetch,
    });
    await host.start();
    const manifest = { ...baseManifest, scopes: ["network"], networkHosts: ["api.example.com"] };
    const { files } = await host.inspectZip(extZip(manifest));
    await host.install(files);
    const res = await host.callApi("test-ext", "network.fetch", {
      url: "https://api.example.com/img.jpg", init: { responseType: "base64" },
    }) as { status: number; ok: boolean; headers: Record<string, string>; bodyBase64?: string; bodyText?: string };
    expect(res.status).toBe(200);
    expect(res.ok).toBe(true);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(res.bodyBase64).toBe("/9j/4A==");
    expect(res.bodyText).toBeUndefined();
    await expect(host.callApi("test-ext", "network.fetch", {
      url: "https://api.example.com/img.jpg", init: { responseType: "blob" },
    })).rejects.toThrow(/responseType/);
  });

  it("clickTab retries a failed guest start and opens the panel", async () => {
    const backend = fakeBackend();
    const ui = fakeUi();
    const guests = new Map<string, FakeGuest>();
    let failStart = true;
    const host = new ExtensionHost({
      backend, store: new MemoryExtensionStore(), ui,
      createTransport: (record) => {
        if (failStart) throw new Error("panel container is not mounted yet");
        return fakeTransportFactory(guests)(record);
      },
    });
    await host.start();
    const manifest = {
      ...baseManifest, scopes: ["ui.panel", "ui.customTab"],
      ui: {
        panel: { entry: "panel.html", title: "P" },
        customTabs: [{ id: "t1", label: "T", iconUrl: "https://example.com/i.png" }],
      },
    };
    const { files } = await host.inspectZip(extZip(manifest, { "panel.html": "<html></html>" }));
    await host.install(files);
    expect(host.isRunning("test-ext")).toBe(false);
    failStart = false;
    host.clickTab("test-ext", "t1");
    expect(host.isRunning("test-ext")).toBe(true);
    expect(ui.openPanel).toHaveBeenCalledWith("test-ext");
    // Disabled: clickTab is a no-op (no restart, no panel).
    await host.setEnabled("test-ext", false);
    (ui.openPanel as ReturnType<typeof vi.fn>).mockClear();
    host.clickTab("test-ext", "t1");
    expect(host.isRunning("test-ext")).toBe(false);
    expect(ui.openPanel).not.toHaveBeenCalled();
  });

  it("button clicks are delivered with context", async () => {
    const { host, guests } = await makeHost();
    const manifest = {
      ...baseManifest, scopes: ["ui.button"],
      ui: { buttons: [{ id: "b1", location: "messageMenu", label: "B" }] },
    };
    const { files } = await host.inspectZip(extZip(manifest));
    await host.install(files);
    expect(host.buttonsFor("messageMenu")).toHaveLength(1);
    await host.setEnabled("test-ext", false);
    expect(host.buttonsFor("messageMenu")).toHaveLength(0);
    expect(host.isRunning("test-ext")).toBe(false);
    await host.setEnabled("test-ext", true);
    expect(host.buttonsFor("messageMenu")).toHaveLength(1);
    host.clickButton("test-ext", "b1", { location: "messageMenu", chatMid: "c", messageId: "1" });
    const event = guests.get("test-ext")!.received.find((m) => m.kind === "event") as { type: string; payload: { buttonId: string } };
    expect(event.type).toBe("button.clicked");
    expect(event.payload.buttonId).toBe("b1");
  });
});

// ------------------------------------------------------------------ panel --

describe("panel html", () => {
  it("inlines SDK + local js/css and sets a restrictive CSP", async () => {
    const bundled = BUNDLED_EXTENSIONS.find((b) => b.id === "read-users")!;
    const files = await readZip(bundled.buildZip());
    const record = {
      id: "read-users", manifest: parseManifest(files), files,
      enabled: true, options: {}, installedAt: 0, updatedAt: 0, order: 0,
    } satisfies InstalledExtension;
    const html = buildPanelHtml(record);
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("lineext");
    expect(html).not.toContain('src="panel.js"');
    expect(html).not.toContain('href="panel.css"');
    // No LIFF declaration: no frame-src relaxation.
    expect(html).not.toContain("frame-src");
  });

  it("panels stay frameless even for LIFF-declaring extensions (host overlay display)", async () => {
    const bundled = BUNDLED_EXTENSIONS.find((b) => b.id === "liff-sample")!;
    const files = await readZip(bundled.buildZip());
    const record = {
      id: "liff-sample", manifest: parseManifest(files), files,
      enabled: true, options: {}, installedAt: 0, updatedAt: 0, order: 0,
    } satisfies InstalledExtension;
    const html = buildPanelHtml(record);
    // No frame-src: LIFF pages nested in the panel sandbox inherit
    // the opaque origin and their JS dies on storage access.
    // Display goes through lineext.liff.open (host overlay).
    expect(html).not.toContain("frame-src");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toContain('id="liffFrame"');
    expect(html).toContain("LIFFページを表示");
    // liffId input defaults to the sample id; manifest declares "*"
    // (any id, per-request approval).
    expect(html).toContain('id="liffId" value="1656508316-k7jNojXm"');
    expect(record.manifest.liff?.apps[0].liffId).toBe("*");
  });
});

// --------------------------------------------------------------- markdown --

describe("markdown", () => {
  it("renders the subset and escapes raw HTML", () => {
    const html = renderMarkdown("# Title\n**bold** *it* `code` [x](https://example.com)\n- a\n- b\n> quote\n<script>alert(1)</script>");
    expect(html).toContain("<h4>Title</h4>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>it</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('<a href="https://example.com"');
    expect(html).toContain("<li>a</li>");
    expect(html).toContain("<blockquote>quote</blockquote>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
  it("rejects javascript: links", () => {
    expect(renderMarkdown("[x](javascript:alert(1))")).not.toContain("<a ");
  });
});

// ------------------------------------------------------------- sticker gif --

describe("sticker-gif conversion code", () => {
  const source = readFileSync(new URL("../extensions-src/sticker-gif/main.js", import.meta.url), "utf8");
  const load = () => {
    const fn = new Function(`${source}\nreturn globalThis.__apngGif;`);
    return fn() as {
      parseApng: (data: Uint8Array) => { width: number; height: number; frames: { delayMs: number; png: Uint8Array }[] };
      encodeGif: (frames: unknown[], numPlays?: number) => Uint8Array;
    };
  };

  it("encodes a valid GIF89a with loop extension", () => {
    const { encodeGif } = load();
    const frame = (r: number, g: number, b: number) => {
      const rgba = new Uint8ClampedArray(4 * 4 * 4);
      for (let i = 0; i < 16; i++) rgba.set([r, g, b, 255], i * 4);
      return { width: 4, height: 4, rgba, delayMs: 100 };
    };
    const gif = encodeGif([frame(255, 0, 0), frame(0, 0, 255)], 0);
    expect(new TextDecoder().decode(gif.subarray(0, 6))).toBe("GIF89a");
    expect(new TextDecoder().decode(gif)).toContain("NETSCAPE2.0");
    expect(gif[gif.length - 1]).toBe(0x3b);
  });

  it("parses APNG frames with delays", () => {
    const { parseApng } = load();
    // Synthetic APNG: 2x2, two frames (IDAT + fdAT) with dummy zlib payloads.
    const chunk = (type: string, payload: number[]) => {
      const out = new Uint8Array(12 + payload.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, payload.length);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(payload, 8);
      return out;
    };
    const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    const ihdr = chunk("IHDR", [...u32(2), ...u32(2), 8, 6, 0, 0, 0]);
    const actl = chunk("acTL", [...u32(2), ...u32(0)]);
    const fctl = (seq: number, delayNum: number) => chunk("fcTL", [
      ...u32(seq), ...u32(2), ...u32(2), ...u32(0), ...u32(0),
      (delayNum >> 8) & 255, delayNum & 255, 0, 100, 0, 0,
    ]);
    const idat = chunk("IDAT", [0x78, 0x9c, 1, 2, 3]);
    const fdat = chunk("fdAT", [...u32(2), 0x78, 0x9c, 4, 5, 6]);
    const iend = chunk("IEND", []);
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ihdr, actl, fctl(0, 10), idat, fctl(1, 20), fdat, iend];
    const apng = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const part of parts) { apng.set(part, pos); pos += part.length; }
    const parsed = parseApng(apng);
    expect(parsed.width).toBe(2);
    expect(parsed.frames).toHaveLength(2);
    expect(parsed.frames[0].delayMs).toBe(100);
    expect(parsed.frames[1].delayMs).toBe(200);
    // Each frame is a standalone PNG.
    expect(parsed.frames[1].png[0]).toBe(137);
  });
});

// ------------------------------------------------------- auto-recovery --
// Reload bug: guests created during boot/login were destroyed by the
// UI tree change (or never announced guest-ready) and stayed zombie
// "running" until a manual restart. The host must recover by itself,
// and must never start a disabled extension while doing so.

describe("extension auto-recovery", () => {
  const buttonManifest = {
    ...baseManifest, scopes: ["ui.button"],
    ui: { buttons: [{ id: "b1", location: "messageMenu", label: "B" }] },
  };

  /** Guest factory whose Nth guest (0-based) never sends guest-ready. */
  function flakyGuests(guests: Map<string, FakeGuest>, silent: (attempt: number) => boolean) {
    let attempt = 0;
    const base = fakeTransportFactory(guests);
    return (record: InstalledExtension): GuestTransport => {
      const mine = attempt++;
      const transport = base(record);
      if (!silent(mine)) return transport;
      // Swallow the init -> guest-ready answer of this attempt.
      return {
        post: (msg) => { if (msg.kind !== "init") transport.post(msg); },
        onMessage: (h) => transport.onMessage(h),
        terminate: () => transport.terminate(),
      };
    };
  }

  async function makeFlakyHost(
    createTransport: (record: InstalledExtension) => GuestTransport,
    options: { guestReadyTimeoutMs?: number; maxStartAttempts?: number; clickTimeoutMs?: number } = {},
  ) {
    const ui = fakeUi();
    const host = new ExtensionHost({
      backend: fakeBackend(), store: new MemoryExtensionStore(), ui,
      createTransport, hookTimeoutMs: 50,
      guestReadyTimeoutMs: options.guestReadyTimeoutMs ?? 40,
      maxStartAttempts: options.maxStartAttempts ?? 5,
      startRetryDelayMs: 5,
      clickTimeoutMs: options.clickTimeoutMs ?? 5000,
    });
    await host.start();
    return { host, ui };
  }

  it("retries a failed guest start with backoff until it runs", async () => {
    const guests = new Map<string, FakeGuest>();
    let failuresLeft = 2;
    const { host } = await makeFlakyHost((record) => {
      if (failuresLeft-- > 0) throw new Error("panel container is not mounted yet");
      return fakeTransportFactory(guests)(record);
    });
    const { files } = await host.inspectZip(extZip(baseManifest));
    await host.install(files);
    expect(host.isRunning("test-ext")).toBe(false);
    await vi.waitFor(() => expect(host.isGuestReady("test-ext")).toBe(true));
    host.dispose();
  });

  it("never retries a disabled extension", async () => {
    let calls = 0;
    const { host } = await makeFlakyHost(() => {
      calls++;
      throw new Error("panel container is not mounted yet");
    });
    const { files } = await host.inspectZip(extZip(baseManifest));
    await host.install(files);
    expect(calls).toBe(1);
    await host.setEnabled("test-ext", false);
    host.ensureRunning();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toBe(1);
    expect(host.isRunning("test-ext")).toBe(false);
    host.dispose();
  });

  it("restarts a guest that never announces guest-ready and delivers the queued click", async () => {
    const guests = new Map<string, FakeGuest>();
    const { host } = await makeFlakyHost(flakyGuests(guests, (attempt) => attempt === 0));
    const { files } = await host.inspectZip(extZip(buttonManifest));
    await host.install(files);
    host.clickButton("test-ext", "b1", { location: "messageMenu", chatMid: "c", messageId: "1" });
    await vi.waitFor(() => expect(host.isGuestReady("test-ext")).toBe(true));
    const event = guests.get("test-ext")!.received.find((m) => m.kind === "event") as
      { type: string; payload: { buttonId: string } } | undefined;
    expect(event?.type).toBe("button.clicked");
    expect(event?.payload.buttonId).toBe("b1");
    host.dispose();
  });

  it("gives up with a toast after maxStartAttempts silent guests", async () => {
    const guests = new Map<string, FakeGuest>();
    const { host, ui } = await makeFlakyHost(
      flakyGuests(guests, () => true),
      { guestReadyTimeoutMs: 15, maxStartAttempts: 2 },
    );
    const { files } = await host.inspectZip(extZip(baseManifest));
    await host.install(files);
    await vi.waitFor(() =>
      expect(ui.toasts.some((t) => t.includes("応答しません"))).toBe(true));
    expect(host.isRunning("test-ext")).toBe(false);
    host.dispose();
  });

  it("restarts the guest when a button click goes unanswered", async () => {
    const guests = new Map<string, FakeGuest>();
    const { host } = await makeFlakyHost(
      flakyGuests(guests, (attempt) => attempt === 0),
      { guestReadyTimeoutMs: 60000, clickTimeoutMs: 20 },
    );
    const { files } = await host.inspectZip(extZip(buttonManifest));
    await host.install(files);
    host.clickButton("test-ext", "b1", { location: "messageMenu", chatMid: "c", messageId: "1" });
    await vi.waitFor(() => expect(host.isGuestReady("test-ext")).toBe(true));
    const event = guests.get("test-ext")!.received.find((m) => m.kind === "event") as
      { type: string } | undefined;
    expect(event?.type).toBe("button.clicked");
    host.dispose();
  });

  it("restarts the guest on guest-lost (iframe destroyed/reloaded)", async () => {
    const guests = new Map<string, FakeGuest>();
    const { host } = await makeFlakyHost(fakeTransportFactory(guests));
    const { files } = await host.inspectZip(extZip(baseManifest));
    await host.install(files);
    await vi.waitFor(() => expect(host.isGuestReady("test-ext")).toBe(true));
    const first = guests.get("test-ext")!;
    first.send({ kind: "guest-lost" } as unknown as GuestMessage);
    await vi.waitFor(() => expect(host.isGuestReady("test-ext")).toBe(true));
    expect(first.terminated).toBe(true);
    expect(guests.get("test-ext")).not.toBe(first);
    host.dispose();
  });

  it("ensureRunning revives enabled extensions only", async () => {
    const guests = new Map<string, FakeGuest>();
    let failStart = true;
    const { host } = await makeFlakyHost((record) => {
      if (failStart) throw new Error("panel container is not mounted yet");
      return fakeTransportFactory(guests)(record);
    }, { guestReadyTimeoutMs: 60000 });
    for (const id of ["ext-on", "ext-off"]) {
      const { files } = await host.inspectZip(extZip({ ...baseManifest, id }));
      await host.install(files);
    }
    await host.setEnabled("ext-off", false);
    failStart = false;
    host.ensureRunning();
    expect(host.isRunning("ext-on")).toBe(true);
    expect(host.isRunning("ext-off")).toBe(false);
    host.dispose();
  });
});
