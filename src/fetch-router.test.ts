import { describe, expect, it, vi } from "vitest";
import {
  createFetchRouter,
  isLocalOrPrivateHost,
  type GmRequestDetails,
  type GmResponse,
} from "./fetch-router";

const PAGE_ORIGIN = "https://legy-jp.line-apps.com";

function gmOk(overrides: Partial<GmResponse> = {}): GmResponse {
  return {
    status: 200,
    statusText: "OK",
    responseHeaders: "content-type: text/plain\r\nx-test: 1",
    finalUrl: "https://obs.line-apps.com/r/talk/m/1",
    response: new TextEncoder().encode("hello").buffer as ArrayBuffer,
    ...overrides,
  };
}

function makeRouter(options: {
  scriptHandler?: string | null;
  gm?: (details: GmRequestDetails) => GmResponse | "hang";
  gmTimeoutMs?: number;
  withBridge?: boolean;
} = {}) {
  const nativeCalls: unknown[][] = [];
  const gmCalls: GmRequestDetails[] = [];
  const nativeFetch = (async (...args: unknown[]) => {
    nativeCalls.push(args);
    return new Response("native");
  }) as typeof fetch;
  const bridge = options.withBridge === false
    ? null
    : (details: GmRequestDetails) => {
        gmCalls.push(details);
        const result = options.gm ? options.gm(details) : gmOk();
        if (result !== "hang") queueMicrotask(() => details.onload(result));
        return { abort: vi.fn() };
      };
  const router = createFetchRouter({
    gmBridge: bridge,
    scriptHandler: "scriptHandler" in options
      ? options.scriptHandler
      : "Tampermonkey",
    nativeFetch,
    pageOrigin: () => PAGE_ORIGIN,
    gmTimeoutMs: options.gmTimeoutMs ?? 0,
  });
  return { router, nativeCalls, gmCalls };
}

describe("fetch router routing", () => {
  it("same-origin, relative, data: and blob: stay native with original args", async () => {
    const { router, nativeCalls, gmCalls } = makeRouter();
    const init = { method: "POST", body: "x" };
    await router(`${PAGE_ORIGIN}/S4`, init);
    await router("/sn", init);
    await router("data:text/plain,hi");
    await router("blob:https://legy-jp.line-apps.com/abc");
    expect(nativeCalls).toHaveLength(4);
    expect(nativeCalls[0][1]).toBe(init);
    expect(gmCalls).toHaveLength(0);
  });

  it("cross-origin without a bridge stays native (bookmarklet/web/extension)", async () => {
    const { router, nativeCalls, gmCalls } = makeRouter({ withBridge: false });
    const res = await router("https://obs.line-apps.com/r/talk/m/1");
    expect(await res.text()).toBe("native");
    expect(nativeCalls).toHaveLength(1);
    expect(gmCalls).toHaveLength(0);
  });

  it("cross-origin with a bridge goes GM and rebuilds the Response", async () => {
    const { router, nativeCalls, gmCalls } = makeRouter({
      gm: () => gmOk({ finalUrl: "https://obs.line-apps.com/final" }),
    });
    const res = await router("https://obs.line-apps.com/r/talk/m/1", {
      headers: {
        "x-line-access": "token",
        Host: "obs.line-apps.com",
        Origin: PAGE_ORIGIN,
        Cookie: "secret=1",
        "User-Agent": "LINE/1.0",
        "Sec-Fetch-Mode": "cors",
      },
    });
    expect(nativeCalls).toHaveLength(0);
    expect(gmCalls).toHaveLength(1);
    const details = gmCalls[0];
    expect(details.method).toBe("GET");
    expect(details.anonymous).toBe(true);
    expect(details.responseType).toBe("arraybuffer");
    expect(details.redirect).toBe("follow");
    // Forbidden headers never reach GM; app headers pass through.
    expect(details.headers["x-line-access"]).toBe("token");
    for (const name of ["host", "origin", "cookie", "user-agent", "sec-fetch-mode"]) {
      expect(details.headers[name]).toBeUndefined();
    }
    expect(res.status).toBe(200);
    expect(res.statusText).toBe("OK");
    expect(res.headers.get("x-test")).toBe("1");
    expect(res.url).toBe("https://obs.line-apps.com/final");
    expect(res.redirected).toBe(true);
    expect(await res.text()).toBe("hello");
  });

  it("http cross-origin (theme STORE) goes GM", async () => {
    const { router, gmCalls } = makeRouter({
      gm: () => gmOk({ finalUrl: "http://dl.shop.line.naver.jp/theme.zip" }),
    });
    const res = await router("http://dl.shop.line.naver.jp/theme.zip");
    expect(gmCalls).toHaveLength(1);
    expect(res.ok).toBe(true);
  });

  it("POST body becomes a Blob, content-type preserved", async () => {
    const { router, gmCalls } = makeRouter();
    await router("https://obs.line-apps.com/r/talk/m/1", {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(gmCalls[0].data).toBeInstanceOf(Blob);
    expect(gmCalls[0].data?.size).toBe(3);
    expect(gmCalls[0].headers["content-type"]).toBe("application/octet-stream");
  });

  it("204 and HEAD responses carry no body", async () => {
    const { router } = makeRouter({ gm: () => gmOk({ status: 204 }) });
    const res = await router("https://obs.line-apps.com/r/talk/m/1");
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    const head = makeRouter();
    const headRes = await head.router("https://obs.line-apps.com/x", { method: "HEAD" });
    expect(await headRes.text()).toBe("");
  });
});

describe("fetch router redirect handling", () => {
  it("Violentmonkey redirect:error fails closed before sending", async () => {
    const { router, gmCalls } = makeRouter({ scriptHandler: "Violentmonkey" });
    await expect(router("https://w.line.me/poll/ajax/x", { redirect: "error" }))
      .rejects.toBeInstanceOf(TypeError);
    expect(gmCalls).toHaveLength(0);
  });

  it("unknown handler redirect:manual fails closed before sending", async () => {
    const { router, gmCalls } = makeRouter({ scriptHandler: null });
    await expect(router("https://example.com/x", { redirect: "manual" }))
      .rejects.toBeInstanceOf(TypeError);
    expect(gmCalls).toHaveLength(0);
  });

  it("Tampermonkey receives the redirect option", async () => {
    const { router, gmCalls } = makeRouter({
      gm: () => gmOk({ finalUrl: "https://w.line.me/poll/ajax/x" }),
    });
    await router("https://w.line.me/poll/ajax/x", { redirect: "error" });
    expect(gmCalls[0].redirect).toBe("error");
  });

  it("Tampermonkey redirect:error still rejects if GM followed anyway", async () => {
    const { router } = makeRouter({
      gm: () => gmOk({ finalUrl: "https://elsewhere.example/x" }),
    });
    await expect(router("https://w.line.me/poll/ajax/x", { redirect: "error" }))
      .rejects.toBeInstanceOf(TypeError);
  });

  it("Violentmonkey follow sends no redirect option", async () => {
    const { router, gmCalls } = makeRouter({ scriptHandler: "Violentmonkey" });
    await router("https://obs.line-apps.com/r/talk/m/1");
    expect(gmCalls[0].redirect).toBeUndefined();
  });
});

describe("fetch router error normalisation", () => {
  it("GM onerror becomes TypeError", async () => {
    const router = createFetchRouter({
      gmBridge: (details) => {
        queueMicrotask(() => details.onerror(gmOk({ status: 0, error: "boom" })));
        return { abort: () => {} };
      },
      scriptHandler: "Tampermonkey",
      pageOrigin: () => PAGE_ORIGIN,
      gmTimeoutMs: 0,
    });
    await expect(router("https://obs.line-apps.com/x"))
      .rejects.toBeInstanceOf(TypeError);
  });

  it("own timer enforces the GM timeout as TypeError and aborts GM", async () => {
    const abort = vi.fn();
    const router = createFetchRouter({
      gmBridge: () => ({ abort }),
      scriptHandler: "Tampermonkey",
      pageOrigin: () => PAGE_ORIGIN,
      gmTimeoutMs: 20,
    });
    await expect(router("https://obs.line-apps.com/x"))
      .rejects.toMatchObject({ name: "TypeError" });
    expect(abort).toHaveBeenCalled();
  });

  it("AbortSignal propagates to GM abort and rejects AbortError", async () => {
    const abort = vi.fn();
    const router = createFetchRouter({
      gmBridge: () => ({ abort }),
      scriptHandler: "Tampermonkey",
      pageOrigin: () => PAGE_ORIGIN,
      gmTimeoutMs: 0,
    });
    const controller = new AbortController();
    const pending = router("https://obs.line-apps.com/x", {
      signal: controller.signal,
    });
    // Let the adapter reach the bridge before aborting.
    await new Promise((r) => setTimeout(r, 0));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(abort).toHaveBeenCalled();
  });

  it("already-aborted signal rejects without sending", async () => {
    const { router, gmCalls } = makeRouter();
    const controller = new AbortController();
    controller.abort();
    await expect(router("https://obs.line-apps.com/x", { signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(gmCalls).toHaveLength(0);
  });

  it("streaming PUSH body cross-origin fails fast instead of hanging", async () => {
    const { router, gmCalls } = makeRouter();
    await expect(router("https://legy-backup.line-apps.com/PUSH/1/sync", {
      method: "POST",
      body: new ReadableStream(),
      // @ts-expect-error duplex is required by the fetch spec for streams
      duplex: "half",
    })).rejects.toBeInstanceOf(TypeError);
    expect(gmCalls).toHaveLength(0);
  });
});

describe("local/private host guard", () => {
  it("classifies hosts", () => {
    for (const host of [
      "localhost", "foo.localhost", "printer.local", "127.0.0.1", "127.5.0.9",
      "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1",
      "169.254.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1",
      "::ffff:7f00:1", "::ffff:c0a8:101",
    ]) {
      expect(isLocalOrPrivateHost(host), host).toBe(true);
    }
    for (const host of [
      "obs.line-apps.com", "legy-jp.line-apps.com", "8.8.8.8",
      "172.32.0.1", "192.169.0.1", "100.128.0.1", "example.com",
      "2606:4700:4700::1111",
    ]) {
      expect(isLocalOrPrivateHost(host), host).toBe(false);
    }
  });

  it("blocks cross-origin GM to private hosts, allows the exception flag", async () => {
    const { router, gmCalls } = makeRouter({
      gm: () => gmOk({ finalUrl: "http://127.0.0.1:9999/x" }),
    });
    await expect(router("http://192.168.1.10/admin"))
      .rejects.toBeInstanceOf(TypeError);
    await expect(router("http://127.0.0.1:9999/x"))
      .rejects.toBeInstanceOf(TypeError);
    expect(gmCalls).toHaveLength(0);
    const res = await router(
      "http://127.0.0.1:9999/x", undefined, { allowPrivateHost: true },
    );
    expect(res.ok).toBe(true);
    expect(gmCalls).toHaveLength(1);
  });

  it("redirect from a public URL into a private host is not handed back", async () => {
    const { router } = makeRouter({
      gm: () => gmOk({ finalUrl: "http://192.168.1.10/admin" }),
    });
    await expect(router("https://example.com/redirect"))
      .rejects.toBeInstanceOf(TypeError);
  });

  it("invalid statusText does not fail the response", async () => {
    const { router } = makeRouter({
      gm: () => gmOk({ statusText: "OK\r\nInjected: 1" }),
    });
    const res = await router("https://obs.line-apps.com/r/talk/m/1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello");
  });

  it("same-origin private host stays native (mock /sn page)", async () => {
    const nativeCalls: unknown[][] = [];
    const router = createFetchRouter({
      gmBridge: () => { throw new Error("must not be called"); },
      scriptHandler: "Tampermonkey",
      nativeFetch: (async (...args: unknown[]) => {
        nativeCalls.push(args);
        return new Response("native");
      }) as typeof fetch,
      pageOrigin: () => "http://127.0.0.1:8917",
      gmTimeoutMs: 0,
    });
    const res = await router("http://127.0.0.1:8917/S4", { method: "POST", body: "x" });
    expect(await res.text()).toBe("native");
    expect(nativeCalls).toHaveLength(1);
  });
});
