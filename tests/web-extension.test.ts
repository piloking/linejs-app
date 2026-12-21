// Web extension host core: validateWebManifest, grant memory
// (extensions/web.ts), and ExtensionHost.attachWebGuest/detachWebGuest.
// Node environment has no localStorage, so it is stubbed per test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendEvent, LineBackend, MessageDto } from "../src/backend/types";
import { ExtensionHost, type HostUi } from "../src/extensions/host";
import { validateWebManifest } from "../src/extensions/manifest";
import { MemoryExtensionStore } from "../src/extensions/store";
import type {
  ExtManifest, GuestMessage, GuestTransport, HostMessage,
} from "../src/extensions/types";
import {
  hasWebGrant, loadWebGrants, rememberWebGrant, revokeAllWebGrants,
  revokeWebGrant, webGrantKey,
} from "../src/extensions/web";

// ---------------------------------------------------------------- helpers --

const ORIGIN = "https://example.com";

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

function fakeGuest(opts: { ready?: boolean; onHook?: (msg: HostMessage) => unknown } = {}): FakeGuest {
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
      if (msg.kind === "init" && opts.ready !== false) {
        queueMicrotask(() => handler?.({ kind: "guest-ready" }));
      }
      if (msg.kind === "hook" && opts.onHook) {
        const value = opts.onHook(msg);
        queueMicrotask(() => handler?.({ kind: "hook-result", id: msg.id, value }));
      }
    },
    onMessage: (h) => { handler = h; },
    terminate: () => { guest.terminated = true; },
  };
  return guest;
}

function makeHost(opts: { guestReadyTimeoutMs?: number } = {}) {
  const backend = fakeBackend();
  const store = new MemoryExtensionStore();
  const host = new ExtensionHost({
    backend,
    store,
    ui: fakeUi(),
    // Web guests bring their own transport; the packaged-guest factory
    // must never be used for them.
    createTransport: () => { throw new Error("createTransport must not be called"); },
    hookTimeoutMs: 50,
    guestReadyTimeoutMs: opts.guestReadyTimeoutMs ?? 10000,
  });
  return { host, backend, store };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

let storageData: Map<string, string>;
beforeEach(() => {
  storageData = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storageData.get(k) ?? null,
    setItem: (k: string, v: string) => { storageData.set(k, v); },
    removeItem: (k: string) => { storageData.delete(k); },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// --------------------------------------------------------------- manifest --

describe("validateWebManifest", () => {
  it("accepts a normal web manifest (options/network/liff declarations)", () => {
    const manifest = webManifest({
      scopes: ["talk.read", "ui.toast", "ui.confirm", "network", "liff.token"],
      networkHosts: ["api.example.com"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile"] }] },
      options: { flag: { type: "boolean", label: "フラグ", default: true } },
    });
    expect(manifest.id).toBe("web-ext");
  });

  it("rejects host-UI scopes", () => {
    for (const scope of ["ui.panel", "ui.button", "ui.customTab", "ui.theme", "ui.tabs", "ui.render"]) {
      expect(() => webManifest({ scopes: [scope] }), scope).toThrow(/web版では/);
    }
  });

  it("rejects main/icon/ui.panel/ui.buttons/ui.customTabs", () => {
    expect(() => webManifest({ main: "main.js" })).toThrow(/main/);
    expect(() => webManifest({ icon: "icon.png" })).toThrow(/icon/);
    expect(() => webManifest({ ui: { panel: { entry: "p.html", title: "P" } } })).toThrow(/ui\.panel/);
    expect(() => webManifest({
      ui: { buttons: [{ id: "b", location: "chatHeader", label: "B" }] },
    })).toThrow(/ui\.buttons/);
    expect(() => webManifest({
      ui: { customTabs: [{ id: "t", label: "T" }] },
    })).toThrow(/ui\.customTabs/);
  });

  it("requires liff.apps for liff.token and networkHosts for network", () => {
    expect(() => webManifest({ scopes: ["liff.token"] })).toThrow(/liff\.apps/);
    expect(() => webManifest({ scopes: ["network"] })).toThrow(/networkHosts/);
  });

  it("still applies the base validation", () => {
    expect(() => webManifest({ scopes: ["root"] })).toThrow(/未知のスコープ/);
    expect(() => webManifest({ id: "Bad Id!" })).toThrow(/id/);
    expect(() => validateWebManifest(null)).toThrow(/オブジェクト/);
  });
});

// ----------------------------------------------------------------- grants --

describe("web grant memory", () => {
  const manifest = () => webManifest({
    scopes: ["talk.read", "storage", "network", "liff.token"],
    networkHosts: ["api.example.com", "*.example.org"],
    liff: { apps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }] },
  });

  it("remembers and matches the same request, persisted under the grant key", () => {
    expect(hasWebGrant(ORIGIN, manifest())).toBe(false);
    rememberWebGrant(ORIGIN, manifest());
    expect(hasWebGrant(ORIGIN, manifest())).toBe(true);
    expect(storageData.has("linejs-app:webGrants")).toBe(true);
    const grants = loadWebGrants();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      origin: ORIGIN, extId: "web-ext", name: "Web拡張",
      networkHosts: ["api.example.com", "*.example.org"],
      liffApps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }],
    });
    expect(grants[0].grantedAt).toBeGreaterThan(0);
  });

  it("covers scope subsets but not supersets or other origin/id", () => {
    rememberWebGrant(ORIGIN, manifest());
    const subset = webManifest({
      scopes: ["talk.read", "network", "liff.token"],
      networkHosts: ["*.example.org", "api.example.com"], // reordered = same
      liff: { apps: [{ liffId: "123-abc", scopes: ["openid", "profile"] }] },
    });
    expect(hasWebGrant(ORIGIN, subset)).toBe(true);
    const superset = webManifest({
      scopes: ["talk.read", "storage", "network", "liff.token", "talk.write"],
      networkHosts: ["api.example.com", "*.example.org"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }] },
    });
    expect(hasWebGrant(ORIGIN, superset)).toBe(false);
    expect(hasWebGrant("https://other.example.com", manifest())).toBe(false);
    expect(hasWebGrant(ORIGIN, webManifest({
      id: "other-ext",
      scopes: ["talk.read", "storage", "network", "liff.token"],
      networkHosts: ["api.example.com", "*.example.org"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }] },
    }))).toBe(false);
  });

  it("rejects networkHosts / liff declaration changes", () => {
    rememberWebGrant(ORIGIN, manifest());
    const base = {
      scopes: ["talk.read", "storage", "network", "liff.token"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile", "openid"] }] },
    };
    expect(hasWebGrant(ORIGIN, webManifest({
      ...base, networkHosts: ["api.example.com"],
    }))).toBe(false);
    expect(hasWebGrant(ORIGIN, webManifest({
      ...base, networkHosts: ["api.example.com", "*.example.org", "evil.example.net"],
    }))).toBe(false);
    expect(hasWebGrant(ORIGIN, webManifest({
      scopes: base.scopes,
      networkHosts: ["api.example.com", "*.example.org"],
      liff: { apps: [{ liffId: "123-abc", scopes: ["profile"] }] },
    }))).toBe(false);
    expect(hasWebGrant(ORIGIN, webManifest({
      scopes: base.scopes,
      networkHosts: ["api.example.com", "*.example.org"],
      liff: { apps: [{ liffId: "999-xyz", scopes: ["profile", "openid"] }] },
    }))).toBe(false);
  });

  it("revokes single grants and all grants", () => {
    rememberWebGrant(ORIGIN, manifest());
    rememberWebGrant("https://other.example.com", manifest());
    revokeWebGrant(webGrantKey(ORIGIN, "web-ext"));
    expect(hasWebGrant(ORIGIN, manifest())).toBe(false);
    expect(hasWebGrant("https://other.example.com", manifest())).toBe(true);
    revokeAllWebGrants();
    expect(loadWebGrants()).toEqual([]);
  });
});

// ------------------------------------------------------------ attach guest --

describe("attachWebGuest", () => {
  it("serves callApi over the transport and directly, with scope checks", async () => {
    const { host, store } = makeHost();
    const put = vi.spyOn(store, "put");
    const guest = fakeGuest();
    const record = await host.attachWebGuest({
      manifest: webManifest(), origin: ORIGIN, transport: guest.transport,
    });
    expect(record.id).toBe(`web:${ORIGIN}:web-ext`);
    expect(record.web).toEqual({ origin: ORIGIN });
    expect(record.files).toEqual({});
    expect(record.enabled).toBe(true);
    await flush();
    expect(host.isRunning(record.id)).toBe(true);
    expect(host.isGuestReady(record.id)).toBe(true);
    expect(guest.received[0]).toMatchObject({ kind: "init" });

    guest.send({ kind: "call", id: 1, method: "talk.listChats" });
    await flush();
    const result = guest.received.find((m) => m.kind === "result");
    expect(result).toMatchObject({ kind: "result", id: 1, ok: true });
    expect((result as { value: unknown[] }).value).toHaveLength(1);

    await expect(host.callApi(record.id, "talk.listChats", {})).resolves.toHaveLength(1);
    // Out-of-scope method is rejected both directly and over the wire.
    await expect(host.callApi(record.id, "talk.sendText", { chatMid: "c-group", text: "x" }))
      .rejects.toThrow(/scope not granted: talk\.write/);
    guest.send({ kind: "call", id: 2, method: "talk.sendText", params: { chatMid: "c-group", text: "x" } });
    await flush();
    expect(guest.received.filter((m) => m.kind === "result").at(-1))
      .toMatchObject({ id: 2, ok: false });
    // No panel in a web manifest: ui.openPanel errors.
    await expect(host.callApi(record.id, "ui.openPanel", {})).rejects.toThrow(/scope not granted/);

    expect(put).not.toHaveBeenCalled();
    host.dispose();
  });

  it("is excluded from records()/buttonsFor/customTabs and the store", async () => {
    const { host, store } = makeHost();
    await host.start();
    const guest = fakeGuest();
    await host.attachWebGuest({ manifest: webManifest(), origin: ORIGIN, transport: guest.transport });
    expect(host.records()).toEqual([]);
    expect(host.buttonsFor("chatHeader")).toEqual([]);
    expect(host.customTabs()).toEqual([]);
    expect(await store.list()).toEqual([]);
    host.ensureRunning(); // must not try to (re)start the web guest
    await flush();
    expect(guest.terminated).toBe(false);
    host.dispose();
  });

  it("subscribes to backend events even before start(), exactly once", async () => {
    const { host, backend } = makeHost();
    const guest = fakeGuest();
    await host.attachWebGuest({ manifest: webManifest(), origin: ORIGIN, transport: guest.transport });
    await flush();
    backend.emit({ type: "message", message: backend.message });
    const events = () => guest.received.filter((m) => m.kind === "event");
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: "message.received" });
    await host.start();
    backend.emit({ type: "message", message: backend.message });
    expect(events()).toHaveLength(2); // no double subscription
    host.dispose();
  });

  it("persists options in kv only, merging saved values on re-attach", async () => {
    const { host, store } = makeHost();
    const put = vi.spyOn(store, "put");
    const manifest = webManifest({
      options: {
        flag: { type: "boolean", label: "フラグ", default: false },
        label: { type: "string", label: "ラベル", default: "既定" },
      },
    });
    const guest = fakeGuest();
    const record = await host.attachWebGuest({ manifest, origin: ORIGIN, transport: guest.transport });
    expect(record.options).toEqual({ flag: false, label: "既定" });

    await host.callApi(record.id, "options.set", { key: "flag", value: true });
    expect(await store.kvGet(record.id, "__webOptions")).toEqual({ flag: true, label: "既定" });
    expect(put).not.toHaveBeenCalled();

    // Re-attach (page reload): saved options are merged over defaults,
    // and the previous guest is stopped and replaced.
    const guest2 = fakeGuest();
    const record2 = await host.attachWebGuest({ manifest, origin: ORIGIN, transport: guest2.transport });
    expect(guest.terminated).toBe(true);
    expect(record2.options).toEqual({ flag: true, label: "既定" });
    expect(host.isRunning(record2.id)).toBe(true);
    host.dispose();
  });

  it("drops invalid saved option values", async () => {
    const { host, store } = makeHost();
    const manifest = webManifest({
      options: { flag: { type: "boolean", label: "フラグ", default: false } },
    });
    await store.kvSet(`web:${ORIGIN}:web-ext`, "__webOptions",
      { flag: "not-a-boolean", unknown: 1 });
    const record = await host.attachWebGuest({
      manifest, origin: ORIGIN, transport: fakeGuest().transport,
    });
    expect(record.options).toEqual({ flag: false });
    host.dispose();
  });

  it("runs beforeSend hooks from the web guest", async () => {
    const { host } = makeHost();
    const guest = fakeGuest({
      onHook: () => ({ action: "modify", text: "書き換え済み" }),
    });
    await host.attachWebGuest({
      manifest: webManifest({ scopes: ["talk.read", "talk.hook.send"] }),
      origin: ORIGIN, transport: guest.transport,
    });
    await flush();
    guest.send({ kind: "register-hook", name: "beforeSend" });
    await expect(host.beforeSend({ chatMid: "c-group", text: "元の文" }))
      .resolves.toEqual({ action: "modify", text: "書き換え済み" });
    host.dispose();
  });

  it("stops (without restarting) a guest that never announces ready", async () => {
    const { host } = makeHost({ guestReadyTimeoutMs: 30 });
    const guest = fakeGuest({ ready: false });
    const record = await host.attachWebGuest({
      manifest: webManifest(), origin: ORIGIN, transport: guest.transport,
    });
    expect(host.isRunning(record.id)).toBe(true);
    await new Promise((r) => setTimeout(r, 90));
    expect(host.isRunning(record.id)).toBe(false);
    expect(guest.terminated).toBe(true);
    // No restart attempt: only the initial init was ever posted.
    expect(guest.received).toHaveLength(1);
    host.dispose();
  });

  it("detachWebGuest stops and forgets the guest; lifecycle ops are guarded", async () => {
    const { host } = makeHost();
    const guest = fakeGuest();
    const record = await host.attachWebGuest({
      manifest: webManifest(), origin: ORIGIN, transport: guest.transport,
    });
    await expect(host.setEnabled(record.id, false)).rejects.toThrow(/web extension/);
    await expect(host.uninstall(record.id)).rejects.toThrow(/web extension/);
    expect(() => host.restart(record.id)).toThrow(/web extension/);

    host.detachWebGuest(record.id);
    expect(guest.terminated).toBe(true);
    expect(host.isRunning(record.id)).toBe(false);
    await expect(host.callApi(record.id, "talk.listChats", {}))
      .rejects.toThrow(/extension not running/);
    host.detachWebGuest(record.id); // idempotent
    host.dispose();
  });
});
