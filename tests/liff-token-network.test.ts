import { describe, expect, it, vi } from "vitest";
import type { BackendEvent, LineBackend } from "../src/backend/types";
import { ExtensionHost, type HostUi, type LiffApprovalInput } from "../src/extensions/host";
import { MemoryExtensionStore } from "../src/extensions/store";
import type { GuestTransport, InstalledExtension } from "../src/extensions/types";
import { createZip } from "../src/extensions/zip";

// Mock方式は tests/extensions.test.ts に合わせる: fakeBackend /
// fakeUi / fakeTransport + host.callApi 直接呼び出し。

const LIFF_ID = "1234567890-AbCdEfGh";
const ACCESS_TOKEN = "secret-liff-access-token-xyz";

function fakeBackend() {
  const handlers = new Set<(e: BackendEvent) => void>();
  const backend = {
    kind: "mock",
    subscribe: (h: (e: BackendEvent) => void) => {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    getProfile: async () => ({ mid: "u-me", displayName: "自分" }),
    issueLiffView: vi.fn(async (liffId: string) => ({
      liffId,
      url: "https://example.com/liff",
      accessToken: ACCESS_TOKEN,
      accessTokenExpiresIn: 3600,
      idToken: "secret-id-token",
      contextToken: "secret-context-token",
      scopes: ["profile"],
      features: [],
    })),
  };
  return backend as unknown as LineBackend & typeof backend;
}

function fakeUi() {
  const ui = {
    approvals: [] as LiffApprovalInput[],
    approve: true,
    toast: vi.fn(),
    confirm: vi.fn(async () => true),
    confirmLiff: vi.fn(async (input: LiffApprovalInput) => {
      ui.approvals.push(input);
      return { approved: ui.approve, remember: false };
    }),
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    applyExtensionTheme: vi.fn(),
    applyTabsVisibility: vi.fn(),
    clipboardWriteText: vi.fn(async () => {}),
    clipboardWriteImage: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
  };
  return ui as unknown as HostUi & typeof ui;
}

function fakeTransportFactory() {
  return (_record: InstalledExtension): GuestTransport => {
    let handler: ((msg: never) => void) | null = null;
    return {
      post: (msg) => {
        if (msg.kind === "init") {
          queueMicrotask(() => handler?.({ kind: "guest-ready" } as never));
        }
      },
      onMessage: (h) => { handler = h as (msg: never) => void; },
      terminate: () => {},
    };
  };
}

const manifest = {
  manifestVersion: 1, id: "liff-token-ext", name: "テスト", version: "1.0.0",
  main: "main.js", scopes: ["liff.token", "network"],
  networkHosts: ["w.line.me", "square-api.line.me"],
  liff: { apps: [{ liffId: LIFF_ID, scopes: ["profile", "openid"] }] },
};

async function makeHost(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> =
    async () => new Response("ok", { status: 200 }),
) {
  const backend = fakeBackend();
  const ui = fakeUi();
  const fetchFn = vi.fn(fetchImpl);
  const host = new ExtensionHost({
    backend,
    store: new MemoryExtensionStore(),
    ui,
    createTransport: fakeTransportFactory(),
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  await host.start();
  const zip = createZip({
    "manifest.json": JSON.stringify(manifest),
    "main.js": "// noop",
  });
  const { files } = await host.inspectZip(zip);
  await host.install(files);
  return { host, backend, ui, fetchFn };
}

interface FetchResult {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  bodyText: string;
}

describe("liff token + network.fetch (liff.fetch removed)", () => {
  it("liff.fetch is no longer a host method", async () => {
    const { host, backend } = await makeHost();
    await expect(host.callApi("liff-token-ext", "liff.fetch", {
      liffId: LIFF_ID,
      url: "https://w.line.me/poll/ajax/getMessages",
    })).rejects.toThrow(/unknown method/);
    expect(backend.issueLiffView).not.toHaveBeenCalled();
  });

  it("requestToken hands the token to the extension (purpose=token)", async () => {
    const { host, backend, ui } = await makeHost();
    const res = await host.callApi("liff-token-ext", "liff.requestToken", {
      liffId: LIFF_ID,
      scopes: ["profile"],
      context: { chatMid: "c-group" },
    }) as { accessToken: string; accessTokenExpiresIn?: number };
    expect(res.accessToken).toBe(ACCESS_TOKEN);
    expect(ui.approvals).toHaveLength(1);
    expect(ui.approvals[0].purpose).toBe("token");
    expect(backend.issueLiffView).toHaveBeenCalledWith(LIFF_ID, "c-group");
  });

  it("network.fetch passes redirect through and validates it", async () => {
    const { host, fetchFn } = await makeHost();
    const res = await host.callApi("liff-token-ext", "network.fetch", {
      url: "https://w.line.me/poll/ajax/getMessages",
      init: {
        method: "POST",
        headers: { "X-Liff-Token": `Bearer ${ACCESS_TOKEN}` },
        body: "{}",
        redirect: "error",
      },
    }) as FetchResult;
    expect(res.status).toBe(200);
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");

    await host.callApi("liff-token-ext", "network.fetch", {
      url: "https://w.line.me/poll/ajax/getMessages",
    });
    const [, init2] = fetchFn.mock.calls[1] as [string, RequestInit];
    expect(init2.redirect).toBe("follow");

    await expect(host.callApi("liff-token-ext", "network.fetch", {
      url: "https://w.line.me/poll/ajax/getMessages",
      init: { redirect: "bogus" },
    })).rejects.toThrow(/redirect/);
  });

  it("network.fetch still enforces networkHosts for the LIFF API hosts", async () => {
    const { host } = await makeHost();
    await expect(host.callApi("liff-token-ext", "network.fetch", {
      url: "https://evil.example.com/poll/ajax/getMessages",
      init: { redirect: "error" },
    })).rejects.toThrow(/not in networkHosts/);
  });
});
