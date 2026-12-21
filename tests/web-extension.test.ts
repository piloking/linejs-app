// Web extensions installed from a URL: validateWebManifest,
// parseWebExtensionUrl, approval comparison, and
// ExtensionHost.installWeb lifecycle (persisted record, resident
// guest via the transport factory, buttons/customTabs, enable /
// disable / uninstall / restart like a normal extension).
import { describe, expect, it, vi } from "vitest";
import type { BackendEvent, LineBackend, MessageDto } from "../src/backend/types";
import { ExtensionHost, type HostUi } from "../src/extensions/host";
import { validateWebManifest } from "../src/extensions/manifest";
import { MemoryExtensionStore } from "../src/extensions/store";
import type {
  ExtManifest, GuestMessage, GuestTransport, HostMessage, InstalledExtension,
} from "../src/extensions/types";
import { parseWebExtensionUrl, webManifestApprovalError } from "../src/extensions/web";

const URL_ = "https://example.com/ext.html";

function webManifest(overrides: Record<string, unknown> = {}): ExtManifest {
  return validateWebManifest({
    manifestVersion: 1, id: "web-ext", name: "Web拡張", version: "1.0.0",
    scopes: ["talk.read", "talk.events", "storage"],
    ...overrides,
  });
}

function fakeBackend() {
  const handlers = new Set<(e: BackendEvent) => void>();
  const message: MessageDto = {
    id: "100", chatMid: "c-group", fromMid: "u-ken", kind: "text",
    text: "hello", createdAt: 1700000000000, e2eeState: "plain",
  };
  const backend = {
    kind: "mock",
    message,
    emit: (e: BackendEvent) => handlers.forEach((h) => h(e)),
    subscribe: (h: (e: BackendEvent) => void) => {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    getProfile: async () => ({ mid: "u-me", displayName: "自分" }),
    listChats: async () => [
      { mid: "c-group", type: "group", name: "開発チーム", memberCount: 5, unreadCount: 0 },
    ],
    listMessages: async () => ({ messages: [message] }),
    sendText: async (chatMid: string, text: string) => ({ ...message, id: "101", chatMid, text }),
    markRead: async () => {},
  };
  return backend as unknown as LineBackend & typeof backend;
}

function fakeUi(): HostUi {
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
  };
}

interface FakeGuest {
  transport: GuestTransport;
  received: HostMessage[];
  send(msg: GuestMessage): void;
  terminated: boolean;
}

function fakeGuest(): FakeGuest {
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
      if (msg.kind === "init") {
        queueMicrotask(() => handler?.({ kind: "guest-ready" }));
      }
    },
    onMessage: (h) => { handler = h; },
    terminate: () => { guest.terminated = true; },
  };
  return guest;
}

function makeHost() {
  const backend = fakeBackend();
  const store = new MemoryExtensionStore();
  const ui = fakeUi();
  const guests: FakeGuest[] = [];
  const host = new ExtensionHost({
    backend,
    store,
    ui,
    createTransport: (record: InstalledExtension) => {
      if (!record.web) throw new Error("only web guests in this test");
      const guest = fakeGuest();
      guests.push(guest);
      return guest.transport;
    },
    hookTimeoutMs: 50,
  });
  return { host, backend, store, ui, guests };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("validateWebManifest", () => {
  it("accepts panel/buttons/customTabs and host-UI scopes", () => {
    const manifest = webManifest({
      scopes: [
        "talk.read", "ui.panel", "ui.button", "ui.customTab",
        "ui.theme", "ui.tabs", "ui.render", "network", "liff.token",
      ],
      ui: {
        panel: { title: "パネル", width: 360, height: 480 },
        buttons: [{
          id: "open", location: "chatMenu", label: "開く",
          icon: "https://example.com/icon.png",
        }],
        customTabs: [{ id: "tab", label: "タブ", iconUrl: "https://example.com/t.png" }],
      },
      icon: "https://example.com/icon.png",
      networkHosts: ["api.example.com"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile"] }] },
      options: { flag: { type: "boolean", label: "フラグ", default: true } },
    });
    expect(manifest.ui?.panel?.title).toBe("パネル");
  });

  it("rejects package-only fields", () => {
    expect(() => webManifest({ main: "main.js" })).toThrow(/main/);
    expect(() => webManifest({ icon: "icon.png" })).toThrow(/icon/);
    expect(() => webManifest({
      scopes: ["ui.panel"],
      ui: { panel: { entry: "p.html", title: "P" } },
    })).toThrow(/ui\.panel\.entry/);
    expect(() => webManifest({
      scopes: ["ui.button"],
      ui: { buttons: [{ id: "b", location: "chatMenu", label: "B", icon: "b.png" }] },
    })).toThrow(/icon/);
  });

  it("requires the matching scope for panel/buttons/customTabs", () => {
    expect(() => webManifest({ ui: { panel: { title: "P" } } })).toThrow(/ui\.panel スコープ/);
    expect(() => webManifest({
      ui: { buttons: [{ id: "b", location: "chatMenu", label: "B" }] },
    })).toThrow(/ui\.button スコープ/);
    expect(() => webManifest({
      ui: { customTabs: [{ id: "t", label: "T" }] },
    })).toThrow(/ui\.customTab スコープ/);
  });

  it("still applies the base validation", () => {
    expect(() => webManifest({ scopes: ["root"] })).toThrow(/未知のスコープ/);
    expect(() => webManifest({ id: "Bad Id!" })).toThrow(/id/);
    expect(() => validateWebManifest(null)).toThrow(/オブジェクト/);
    expect(() => webManifest({ scopes: ["liff.token"] })).toThrow(/liff\.apps/);
    expect(() => webManifest({ scopes: ["network"] })).toThrow(/networkHosts/);
  });
});

describe("parseWebExtensionUrl", () => {
  it("accepts https and http localhost", () => {
    expect(parseWebExtensionUrl(" https://example.com/ext.html "))
      .toEqual({ url: "https://example.com/ext.html", origin: "https://example.com" });
    expect(parseWebExtensionUrl("http://localhost:8080/ext.html").origin)
      .toBe("http://localhost:8080");
    expect(parseWebExtensionUrl("http://127.0.0.1/ext.html").origin)
      .toBe("http://127.0.0.1");
  });

  it("rejects http elsewhere, credentials, and garbage", () => {
    expect(() => parseWebExtensionUrl("http://example.com/ext.html")).toThrow(/https/);
    expect(() => parseWebExtensionUrl("https://user:pass@example.com/")).toThrow(/認証情報/);
    expect(() => parseWebExtensionUrl("not a url")).toThrow(/不正/);
    expect(() => parseWebExtensionUrl("file:///tmp/ext.html")).toThrow(/https/);
  });
});

describe("webManifestApprovalError", () => {
  const approved = () => webManifest({
    scopes: ["talk.read", "storage", "ui.panel", "ui.button", "network", "liff.token"],
    ui: {
      panel: { title: "P" },
      buttons: [{ id: "b", location: "chatMenu", label: "B" }],
    },
    networkHosts: ["api.example.com", "*.example.org"],
    liff: { apps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }] },
  });

  it("allows the same manifest, subsets, and version bumps", () => {
    expect(webManifestApprovalError(approved(), approved())).toBeNull();
    const subset = webManifest({
      version: "2.0.0",
      scopes: ["talk.read", "ui.panel", "ui.button", "network", "liff.token"],
      ui: {
        panel: { title: "P" },
        buttons: [{ id: "b", location: "chatMenu", label: "B" }],
      },
      networkHosts: ["*.example.org", "api.example.com"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["openid", "profile"] }] },
    });
    expect(webManifestApprovalError(approved(), subset)).toBeNull();
  });

  it("rejects widened scopes and changed declarations", () => {
    const base = {
      scopes: ["talk.read", "storage", "ui.panel", "ui.button", "network", "liff.token"],
      ui: {
        panel: { title: "P" },
        buttons: [{ id: "b", location: "chatMenu", label: "B" }],
      },
      networkHosts: ["api.example.com", "*.example.org"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }] },
    };
    expect(webManifestApprovalError(approved(), webManifest({
      ...base, scopes: [...base.scopes, "talk.write"],
    }))).toMatch(/スコープ/);
    expect(webManifestApprovalError(approved(), webManifest({
      ...base, networkHosts: ["api.example.com"],
    }))).toMatch(/networkHosts/);
    expect(webManifestApprovalError(approved(), webManifest({
      ...base, liff: { apps: [{ liffId: "123-abc", scopes: ["profile"] }] },
    }))).toMatch(/liff/);
    expect(webManifestApprovalError(approved(), webManifest({
      ...base,
      ui: {
        panel: { title: "P" },
        buttons: [
          { id: "b", location: "chatMenu", label: "B" },
          { id: "c", location: "chatHeader", label: "C" },
        ],
      },
    }))).toMatch(/ui 宣言/);
    expect(webManifestApprovalError(approved(), webManifest({
      ...base, id: "other-ext",
    }))).toMatch(/id/);
  });
});

describe("installWeb", () => {
  const manifest = () => webManifest({
    scopes: ["talk.read", "talk.events", "ui.panel", "ui.button", "ui.customTab"],
    ui: {
      panel: { title: "パネル" },
      buttons: [{ id: "open", location: "chatMenu", label: "開く" }],
      customTabs: [{ id: "tab", label: "タブ" }],
    },
    options: { flag: { type: "boolean", label: "フラグ", default: false } },
  });

  it("persists the record and behaves like a normal extension", async () => {
    const { host, store, guests } = makeHost();
    await host.start();
    const record = await host.installWeb({ url: URL_, manifest: manifest() });
    expect(record.id).toBe("web-ext");
    expect(record.web).toEqual({ url: URL_, origin: "https://example.com" });
    expect(record.files).toEqual({});
    await flush();
    expect(host.isRunning("web-ext")).toBe(true);
    expect(host.records().map((r) => r.id)).toEqual(["web-ext"]);
    expect((await store.list()).map((r) => r.id)).toEqual(["web-ext"]);
    expect(host.buttonsFor("chatMenu")).toMatchObject([
      { extId: "web-ext", buttonId: "open", label: "開く" },
    ]);
    expect(host.customTabs()).toMatchObject([
      { extId: "web-ext", tabId: "tab", label: "タブ" },
    ]);
    expect(guests[0].received[0]).toMatchObject({ kind: "init" });

    guests[0].send({ kind: "call", id: 1, method: "talk.listChats" });
    await flush();
    expect(guests[0].received.find((m) => m.kind === "result"))
      .toMatchObject({ id: 1, ok: true });
    await expect(host.callApi("web-ext", "talk.sendText", { chatMid: "c", text: "x" }))
      .rejects.toThrow(/scope not granted/);
    host.dispose();
  });

  it("starts resident guests from the store on start()", async () => {
    const { host, store } = makeHost();
    await host.installWeb({ url: URL_, manifest: manifest() });
    host.dispose();

    const guests: FakeGuest[] = [];
    const host2 = new ExtensionHost({
      backend: fakeBackend(), store, ui: fakeUi(),
      createTransport: () => {
        const guest = fakeGuest();
        guests.push(guest);
        return guest.transport;
      },
    });
    await host2.start();
    await flush();
    expect(host2.isRunning("web-ext")).toBe(true);
    expect(guests).toHaveLength(1);
    host2.dispose();
  });

  it("update keeps options/enabled; disable/uninstall/restart work", async () => {
    const { host, guests } = makeHost();
    await host.start();
    await host.installWeb({ url: URL_, manifest: manifest() });
    await host.setOption("web-ext", "flag", true);
    const updated = await host.installWeb({
      url: "https://example.com/ext2.html",
      manifest: { ...manifest(), version: "1.1.0" },
    });
    expect(updated.web?.url).toBe("https://example.com/ext2.html");
    expect(updated.options.flag).toBe(true);
    expect(guests[0].terminated).toBe(true);

    host.restart("web-ext");
    expect(guests.at(-1)).not.toBe(guests[1]);

    await host.setEnabled("web-ext", false);
    expect(host.isRunning("web-ext")).toBe(false);
    expect(host.buttonsFor("chatMenu")).toEqual([]);
    await host.setEnabled("web-ext", true);
    await flush();
    expect(host.isRunning("web-ext")).toBe(true);

    await host.uninstall("web-ext");
    expect(host.records()).toEqual([]);
    expect(host.isRunning("web-ext")).toBe(false);
    host.dispose();
  });

  it("guest-failed stops the guest and toasts (no restart)", async () => {
    const { host, ui, guests } = makeHost();
    await host.start();
    await host.installWeb({ url: URL_, manifest: manifest() });
    await flush();
    guests[0].send(
      { kind: "guest-failed", reason: "承認されていないスコープ" } as unknown as GuestMessage,
    );
    await flush();
    expect(host.isRunning("web-ext")).toBe(false);
    expect(guests[0].terminated).toBe(true);
    expect(guests).toHaveLength(1);
    expect(ui.toast).toHaveBeenCalledWith(
      expect.stringContaining("再インストール"), "Web拡張",
    );
    host.dispose();
  });

  it("rejects invalid URL and manifest", async () => {
    const { host } = makeHost();
    await expect(host.installWeb({ url: "http://example.com/x.html", manifest: manifest() }))
      .rejects.toThrow(/https/);
    await expect(host.installWeb({ url: URL_, manifest: { id: "x" } }))
      .rejects.toThrow(/manifest/);
    host.dispose();
  });
});
