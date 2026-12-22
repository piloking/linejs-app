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
  manifestVersion: 1, id: "liff-fetch-ext", name: "テスト", version: "1.0.0",
  main: "main.js", scopes: ["liff.token"],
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

describe("liff.fetch", () => {
  it("poll: injects Bearer token + context headers, strips extension credentials", async () => {
    const { host, backend, ui, fetchFn } = await makeHost(async () =>
      new Response(`echo:${ACCESS_TOKEN}`, {
        status: 200,
        headers: { "x-echo": ACCESS_TOKEN, "content-type": "text/plain" },
      }));
    const res = await host.callApi("liff-fetch-ext", "liff.fetch", {
      liffId: LIFF_ID,
      scopes: ["profile"],
      context: { chatMid: "c-group", squareMid: "s-square1" },
      url: "https://w.line.me/poll/ajax/getMessages?x=1",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer evil",
        "X-Liff-Token": "Bearer evil",
        "x-line-channeltoken": "evil",
        Cookie: "session=evil",
        "x-line-chat-id": "c-spoofed",
      },
      body: "{}",
    }) as FetchResult;

    expect(ui.approvals).toHaveLength(1);
    expect(ui.approvals[0].purpose).toBe("api");
    expect(ui.approvals[0].includeContextToken).toBe(false);
    expect(backend.issueLiffView).toHaveBeenCalledWith(LIFF_ID, "c-group");

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://w.line.me/poll/ajax/getMessages?x=1");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
    expect(init.credentials).toBe("omit");
    expect(init.redirect).toBe("error");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Liff-Token"]).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(headers["X-LINE-Chat-ID"]).toBe("c-group");
    expect(headers["X-LINE-Square-ID"]).toBe("s-square1");
    expect(headers["Region"]).toBe("JP");
    expect(headers["X-LINE-Accept-Language"]).toBe("ja");
    expect(headers["Content-Type"]).toBe("application/json");
    const names = Object.keys(headers).map((n) => n.toLowerCase());
    expect(names).not.toContain("authorization");
    expect(names).not.toContain("cookie");
    expect(names).not.toContain("x-line-channeltoken");
    // spoofed duplicate must not merge with the host value
    expect(names.filter((n) => n === "x-line-chat-id")).toHaveLength(1);

    expect(res.status).toBe(200);
    expect(res.ok).toBe(true);
    // token never reaches the extension, even echoed by the API
    expect(JSON.stringify(res)).not.toContain(ACCESS_TOKEN);
    expect(res.bodyText).toBe("echo:[redacted]");
    expect(res.headers["x-echo"]).toBe("[redacted]");
  });

  it("square: injects raw x-line-channeltoken on all three prefixes", async () => {
    const { host, backend, fetchFn } = await makeHost();
    for (const path of ["/smw/notes", "/sm/api/members", "/smsm/poll"]) {
      const res = await host.callApi("liff-fetch-ext", "liff.fetch", {
        liffId: LIFF_ID,
        context: { squareChatMid: "m-squarechat", squareMid: "s-square1" },
        url: `https://square-api.line.me${path}`,
        headers: { "X-LINE-ChannelToken": "evil", Authorization: "Bearer evil" },
      }) as FetchResult;
      expect(res).toMatchObject({ status: 200, ok: true, bodyText: "ok" });
      expect(JSON.stringify(res)).not.toContain(ACCESS_TOKEN);
    }
    expect(backend.issueLiffView).toHaveBeenCalledWith(LIFF_ID, "m-squarechat");
    expect(fetchFn).toHaveBeenCalledTimes(3);
    for (const call of fetchFn.mock.calls) {
      const headers = (call[1] as RequestInit).headers as Record<string, string>;
      expect(headers["x-line-channeltoken"]).toBe(ACCESS_TOKEN);
      const names = Object.keys(headers).map((n) => n.toLowerCase());
      expect(names.filter((n) => n === "x-line-channeltoken")).toHaveLength(1);
      expect(names).not.toContain("x-liff-token");
      expect(names).not.toContain("authorization");
      expect((call[1] as RequestInit).credentials).toBe("omit");
    }
  });

  it("rejects destinations outside the allowlist before approval/token/fetch", async () => {
    const { host, backend, ui, fetchFn } = await makeHost();
    const denied = [
      "https://evil.example.com/poll/ajax/x",
      "https://w.line.me.evil.example.com/poll/ajax/x",
      "https://w.line.me/other/x",
      "https://w.line.me/poll/ajax",
      "https://w.line.me/poll/ajaxx/y",
      "https://square-api.line.me/other/x",
      "https://square-api.line.me/smw",
      "https://square-api.line.me/sm/other/x",
      "http://w.line.me/poll/ajax/x",
      "https://user:pass@w.line.me/poll/ajax/x",
      "https://w.line.me:8443/poll/ajax/x",
      "https://w.line.me/poll/ajax/%2e%2e/secret",
      "https://square-api.line.me/smw/..%2fsecret",
      "not a url",
    ];
    for (const url of denied) {
      await expect(
        host.callApi("liff-fetch-ext", "liff.fetch", { liffId: LIFF_ID, url }),
        url,
      ).rejects.toThrow(/not allowed|invalid url/);
    }
    expect(ui.confirmLiff).not.toHaveBeenCalled();
    expect(backend.issueLiffView).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("enforces method and 2MB response limits like network.fetch", async () => {
    const { host, fetchFn } = await makeHost(async () =>
      new Response("x".repeat(2 * 1024 * 1024 + 1), { status: 200 }));
    await expect(host.callApi("liff-fetch-ext", "liff.fetch", {
      liffId: LIFF_ID, url: "https://w.line.me/poll/ajax/x", method: "TRACE",
    })).rejects.toThrow(/method not allowed/);
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(host.callApi("liff-fetch-ext", "liff.fetch", {
      liffId: LIFF_ID, url: "https://w.line.me/poll/ajax/x",
    })).rejects.toThrow(/too large/);
  });

  it("does not issue a token or fetch when the user denies approval", async () => {
    const { host, backend, ui, fetchFn } = await makeHost();
    ui.approve = false;
    await expect(host.callApi("liff-fetch-ext", "liff.fetch", {
      liffId: LIFF_ID, url: "https://w.line.me/poll/ajax/x",
    })).rejects.toThrow(/denied/);
    expect(backend.issueLiffView).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects undeclared liffId/scopes", async () => {
    const { host, fetchFn } = await makeHost();
    await expect(host.callApi("liff-fetch-ext", "liff.fetch", {
      liffId: "9999999999-OtherApp", url: "https://w.line.me/poll/ajax/x",
    })).rejects.toThrow(/not declared/);
    await expect(host.callApi("liff-fetch-ext", "liff.fetch", {
      liffId: LIFF_ID, scopes: ["email"], url: "https://w.line.me/poll/ajax/x",
    })).rejects.toThrow(/not declared/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
