import { describe, expect, it, vi } from "vitest";
import { formatLogText, logStore, maskText, maskValue } from "../src/debug/log";
import { ExtensionHost, type HostUi } from "../src/extensions/host";
import { buildLiffContext } from "../src/extensions/liff";
import { validateManifest } from "../src/extensions/manifest";
import { sanitizeRaw } from "../src/extensions/raw";
import { MemoryExtensionStore } from "../src/extensions/store";
import type { GuestTransport, InstalledExtension } from "../src/extensions/types";
import { createZip } from "../src/extensions/zip";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, LiffConsentRequiredError } from "../src/backend/types";
import type { LineBackend } from "../src/backend/types";

describe("debug log masking", () => {
  it("masks tokens, auth headers, JWTs and sensitive keys", () => {
    expect(maskText("accessToken=abc123 Bearer xyz789")).not.toContain("abc123");
    expect(maskText("accessToken=abc123 Bearer xyz789")).not.toContain("xyz789");
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart";
    expect(maskText(jwt)).not.toContain("eyJ");
    const masked = maskValue({
      authToken: "secret-value",
      "x-line-access": "secret2",
      chunks: ["cipher"],
      nested: { displayName: "名前", mid: "u-1" },
    }) as Record<string, unknown>;
    expect(JSON.stringify(masked)).not.toContain("secret-value");
    expect(JSON.stringify(masked)).not.toContain("cipher");
    expect(JSON.stringify(masked)).toContain("u-1");
  });

  it("caps entries and formats text", () => {
    logStore.clear();
    logStore.setCap(100);
    for (let i = 0; i < 120; i++) logStore.add("info", "test", `entry ${i}`);
    expect(logStore.entries()).toHaveLength(100);
    expect(formatLogText(logStore.entries())).toContain("entry 119");
    logStore.setCap(1000);
    logStore.clear();
  });
});

describe("raw sanitize", () => {
  it("reduces chunks to lengths, masks tokens, encodes binary/int64", () => {
    const out = sanitizeRaw({
      id: "1",
      createdTime: 1700000000000n,
      accessToken: "nope",
      chunks: [new Uint8Array([1, 2, 3])],
      blob: new Uint8Array([0xde, 0xad]),
    }) as Record<string, unknown>;
    expect(out.createdTime).toEqual({ $int64: "1700000000000" });
    expect(out.accessToken).toBe("***");
    expect(out.chunks).toEqual([{ $chunk: { length: 3 } }]);
    const blob = out.blob as { $binary: { hex: string; base64: string } };
    expect(blob.$binary.hex).toBe("dead");
    expect(blob.$binary.base64).toBe("3q0=");
  });
});

function fakeUi(overrides: Partial<HostUi> = {}): HostUi {
  return {
    toast: vi.fn(),
    confirm: async () => true,
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    applyTheme: vi.fn(),
    applyIcons: vi.fn(),
    applyTabsVisibility: vi.fn(),
    clipboardWriteText: vi.fn(async () => {}),
    clipboardWriteImage: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
    ...overrides,
  };
}

async function makeHost(backend: LineBackend, ui: HostUi) {
  const host = new ExtensionHost({
    backend,
    store: new MemoryExtensionStore(),
    ui,
    runtimeLabel: "ブックマークレット版",
    createTransport: (record: InstalledExtension): GuestTransport => ({
      post: () => {},
      onMessage: () => {},
      terminate: () => {},
    }),
  });
  await host.start();
  return host;
}

const liffManifest = {
  manifestVersion: 1,
  id: "liff-test",
  name: "LIFFテスト",
  version: "1.0.0",
  main: "main.js",
  scopes: ["liff.token", "ui.customTab", "debug.raw", "ui.button"],
  liff: { apps: [{ liffId: "mock-liff-1", scopes: ["profile", "openid"] }] },
  ui: {
    customTabs: [{ id: "tab1", label: "タブ", iconUrl: "https://example.com/icon.png" }],
    buttons: [
      { id: "b1", location: "chatListItem", label: "生" },
      { id: "b2", location: "squareChatMenu", label: "生" },
      { id: "b3", location: "userMenu", label: "生" },
      { id: "b4", location: "groupMenu", label: "生" },
    ],
  },
};

async function installLiffExt(host: ExtensionHost) {
  const zip = createZip({
    "manifest.json": JSON.stringify(liffManifest),
    "main.js": "// noop",
  });
  const { files } = await host.inspectZip(zip);
  await host.install(files);
}

describe("extension LIFF token + custom tab + raw", () => {
  it("validates manifest declarations", () => {
    const files = { "main.js": new Uint8Array() };
    expect(() => validateManifest(liffManifest, files)).not.toThrow();
    expect(() => validateManifest(
      { ...liffManifest, liff: undefined }, files,
    )).toThrow(/liff\.apps/);
    expect(() => validateManifest(
      { ...liffManifest, ui: { customTabs: [{ id: "t", label: "x", iconUrl: "http://example.com/i.png" }] } },
      files,
    )).toThrow(/https/);
  });

  it("issues token + context JSON after approval; rejects out-of-scope", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS);
    await backend.loginWithToken("mock");
    const host = await makeHost(backend, fakeUi({
      confirmLiff: async () => ({ approved: true, remember: false }),
    }));
    await installLiffExt(host);
    const result = await host.callApi("liff-test", "liff.requestToken", {
      liffId: "mock-liff-1",
      scopes: ["profile", "openid"],
      context: { chatMid: "c-group-dev" },
      includeContextToken: true,
    }) as Record<string, unknown>;
    expect(result.accessToken).toContain("mock-liff-access-");
    expect(result.idToken).toBeTruthy();
    expect(result.contextToken).toBeTruthy();
    expect(result.context).toMatchObject({
      type: "group", viewType: "full", groupId: "c-group-dev",
      chatMid: "c-group-dev", userId: "u-self", liffId: "mock-liff-1",
    });
    await expect(host.callApi("liff-test", "liff.requestToken", {
      liffId: "mock-liff-1", scopes: ["email"],
    })).rejects.toThrow(/not declared/);
    await expect(host.callApi("liff-test", "liff.requestToken", {
      liffId: "other-liff", scopes: ["profile"],
    })).rejects.toThrow(/not declared/);
    host.dispose();
  });

  it("denial and square context; custom tab badge/disable", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS);
    await backend.loginWithToken("mock");
    let approve = false;
    const host = await makeHost(backend, fakeUi({
      confirmLiff: async () => ({ approved: approve, remember: false }),
    }));
    await installLiffExt(host);
    await expect(host.callApi("liff-test", "liff.requestToken", {}))
      .rejects.toThrow(/denied/);
    approve = true;
    const result = await host.callApi("liff-test", "liff.requestToken", {
      context: { squareChatMid: "m-hobby-talk" },
    }) as { context: Record<string, unknown> };
    expect(result.context).toMatchObject({
      type: "squareChat", squareChatId: "m-hobby-talk", squareChatMid: "m-hobby-talk",
    });
    expect(host.customTabs()).toHaveLength(1);
    await host.callApi("liff-test", "ui.setTabBadge", { tabId: "tab1", count: 3 });
    expect(host.customTabs()[0].badge).toBe(3);
    await host.callApi("liff-test", "ui.addTab", {
      tab: { id: "dyn", label: "動的", iconUrl: "https://example.com/d.png" },
    });
    expect(host.customTabs()).toHaveLength(2);
    await expect(host.callApi("liff-test", "ui.addTab", {
      tab: { id: "bad", label: "x", iconUrl: "http://example.com/d.png" },
    })).rejects.toThrow(/https/);
    await host.setEnabled("liff-test", false);
    expect(host.customTabs()).toHaveLength(0);
    host.dispose();
  });

  it("debug.getRaw returns sanitized struct; buttonsFor new locations", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS);
    await backend.loginWithToken("mock");
    const host = await makeHost(backend, fakeUi());
    await installLiffExt(host);
    expect(host.buttonsFor("chatListItem")).toHaveLength(1);
    expect(host.buttonsFor("squareChatMenu")).toHaveLength(1);
    const chats = await backend.listChats();
    const page = await backend.listMessages(chats[0].mid);
    const raw = await host.callApi("liff-test", "debug.getRaw", {
      target: { kind: "message", chatMid: chats[0].mid, messageId: page.messages[0].id },
    }) as Record<string, unknown>;
    expect(raw.id).toBe(page.messages[0].id);
    expect(JSON.stringify(raw)).not.toContain("mock-liff");
    // Own profile (userMenu) resolves even though self is not a friend.
    const self = await host.callApi("liff-test", "debug.getRaw", {
      target: { kind: "user", mid: "u-self" },
    }) as Record<string, unknown>;
    expect(self.mid).toBe("u-self");
    // Thrift Chat carries chatMid (not mid); SquareChat squareChatMid.
    const chat = await host.callApi("liff-test", "debug.getRaw", {
      target: { kind: "chat", chatMid: "c-group-dev" },
    }) as Record<string, unknown>;
    expect(chat.chatMid).toBe("c-group-dev");
    const squareChat = await host.callApi("liff-test", "debug.getRaw", {
      target: { kind: "squareChat", squareChatMid: "m-hobby-talk", squareMid: "s-hobby" },
    }) as Record<string, unknown>;
    expect(squareChat.squareChatMid).toBe("m-hobby-talk");
    host.dispose();
  });

  it("CONSENT_REQUIRED surfaces with consent url", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS);
    await backend.loginWithToken("mock");
    backend.issueLiffView = async () => {
      throw new LiffConsentRequiredError("https://access.line.me/consent", "chan-1");
    };
    const opened: string[] = [];
    const host = await makeHost(backend, fakeUi({
      confirmLiff: async () => ({ approved: true, remember: false }),
      openExternal: (url) => opened.push(url),
    }));
    await installLiffExt(host);
    await expect(host.callApi("liff-test", "liff.requestToken", {}))
      .rejects.toThrow(/CONSENT_REQUIRED/);
    expect(opened).toEqual(["https://access.line.me/consent"]);
    host.dispose();
  });
});

describe("buildLiffContext", () => {
  it("synthesizes utou/room/none contexts", () => {
    const view = {
      liffId: "x", url: "https://example.com", accessToken: "a",
      scopes: [], features: [],
    };
    expect(buildLiffContext({ view, requested: { chatMid: "u-aoi" }, ownMid: "u-self" }))
      .toMatchObject({ type: "utou", utouId: "u-aoi", userId: "u-self" });
    expect(buildLiffContext({ view, requested: { chatMid: "r-room" } }))
      .toMatchObject({ type: "room", roomId: "r-room" });
    expect(buildLiffContext({ view })).toMatchObject({ type: "none" });
  });
});

describe("mock paid reaction + combination sticker", () => {
  it("paid reaction toggle/cancel, square rejection, combination create", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS);
    await backend.loginWithToken("mock");
    const chats = await backend.listChats();
    const page = await backend.listMessages(chats[0].mid);
    const msg = page.messages[0];
    await backend.react(chats[0].mid, msg.id, {
      paid: { productId: "mock-emoji-1", emojiId: "2" },
    });
    let after = (await backend.listMessages(chats[0].mid)).messages
      .find((m) => m.id === msg.id);
    expect(after?.reactions?.some((r) => r.paid?.emojiId === "2")).toBe(true);
    await backend.react(chats[0].mid, msg.id, { cancel: true });
    after = (await backend.listMessages(chats[0].mid)).messages
      .find((m) => m.id === msg.id);
    expect(after?.reactions?.some((r) => r.mid === "u-self")).toBe(false);

    const squareChats = await backend.listSquareChats();
    const sqPage = await backend.listSquareMessages(squareChats[0].mid);
    await expect(backend.react(squareChats[0].mid, sqPage.messages[0].id, {
      paid: { productId: "mock-emoji-1", emojiId: "2" },
    })).rejects.toThrow(/オープンチャット/);

    const created = await backend.createCombinationSticker!([
      { packageId: "1", stickerId: "1", imageUrl: "https://example.com/1.png", x: 0, y: 0, width: 140, height: 140, rotation: 0 },
      { packageId: "1", stickerId: "2", imageUrl: "https://example.com/2.png", x: 100, y: 80, width: 120, height: 120, rotation: 15 },
    ]);
    expect(created.id).toContain("combination-");
    const sent = await backend.sendSticker(chats[0].mid, "1", created.id);
    expect(sent.sticker?.stickerId).toBe(created.id);
    const can = await backend.canCreateCombinationSticker!(["1", "999"]);
    expect(can).toEqual({ canCreate: true, usablePackageIds: ["1"] });
  });
});
