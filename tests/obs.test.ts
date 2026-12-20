// OBS direct (extension host_permissions) + transfer progress/cancel +
// runtime-form settings defaults.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, type MediaTransferProgress } from "../src/backend/types";
import {
  createLineFetch,
  createObsTransferControl,
  ObsDisabledError,
} from "../src/backend/linejs/fetch";
import { loadSettings } from "../src/state/settings";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createLineFetch OBS routing", () => {
  it("direct: OBS host is left alone (extension host_permissions), double slash normalized", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push(request.url);
      return new Response("ok", { headers: { "x-obs-oid": "123" } });
    });
    const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, obsMode: "direct" });
    const res = await fetchFn(
      new Request("https://obs.line-apps.com//r/talk/emi/reqid-x", {
        method: "POST",
        body: "ciphertext",
        headers: { "x-line-access": "token" },
      }),
    );
    expect(seen).toEqual(["https://obs.line-apps.com/r/talk/emi/reqid-x"]);
    expect(res.headers.get("x-obs-oid")).toBe("123");
  });

  it("direct with a local mock endpoint rewrites OBS onto the mock origin", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push(request.url);
      return new Response("ok");
    });
    const fetchFn = createLineFetch({
      ...DEFAULT_SETTINGS,
      obsMode: "direct",
      endpoint: "http://127.0.0.1:8917",
    });
    await fetchFn(new Request("https://obs.line-apps.com//r/g2/m/456"));
    await fetchFn(new Request("https://obs.line-scdn.net/r/talk/m/789/preview"));
    expect(seen).toEqual([
      "http://127.0.0.1:8917/r/g2/m/456",
      "http://127.0.0.1:8917/r/talk/m/789/preview",
    ]);
  });

  it("disabled blocks both OBS hosts", async () => {
    const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, obsMode: "disabled" });
    await expect(fetchFn(new Request("https://obs.line-apps.com/r/talk/m/1")))
      .rejects.toBeInstanceOf(ObsDisabledError);
    await expect(fetchFn(new Request("https://obs.line-scdn.net/r/talk/m/1")))
      .rejects.toBeInstanceOf(ObsDisabledError);
  });

  it("download progress counts body bytes; abort signal is forwarded", async () => {
    const control = createObsTransferControl();
    const progress: MediaTransferProgress[] = [];
    control.onProgress = (p) => progress.push(p);
    const controller = new AbortController();
    control.signal = controller.signal;
    const seen: { signal?: AbortSignal } = {};
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.signal = request.signal;
      return new Response("0123456789", { headers: { "content-length": "10" } });
    });
    const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, obsMode: "direct" }, control);
    const res = await fetchFn(new Request("https://obs.line-apps.com/r/talk/m/1"));
    expect(await res.text()).toBe("0123456789");
    expect(seen.signal?.aborted).toBe(false);
    controller.abort();
    expect(seen.signal?.aborted).toBe(true);
    expect(progress.at(-1)).toEqual({ phase: "downloading", loaded: 10, total: 10 });
  });

  it("pre-aborted transfer rejects before fetching", async () => {
    const control = createObsTransferControl();
    const controller = new AbortController();
    controller.abort();
    control.signal = controller.signal;
    const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, obsMode: "direct" }, control);
    await expect(
      fetchFn(new Request("https://obs.line-apps.com/r/talk/m/1", { method: "POST", body: "x" })),
    ).rejects.toThrow(/キャンセル/);
  });
});

describe("settings defaults by runtime form", () => {
  function stubRuntime(protocol: string, stored?: object) {
    const data = new Map<string, string>();
    if (stored) data.set("linejs-app:settings", JSON.stringify(stored));
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    vi.stubGlobal("location", { protocol });
    return data;
  }

  it("extension: OBS direct + DESKTOPWIN by default", () => {
    stubRuntime("chrome-extension:");
    const settings = loadSettings();
    expect(settings.obsMode).toBe("direct");
    expect(settings.device).toBe("DESKTOPWIN");
    expect(settings.legyEndpoint).toBe(""); // empty = /enc on the RPC (legy) host
  });

  it("extension: stored disabled migrates to direct once, proxy is kept", () => {
    stubRuntime("chrome-extension:", { ...DEFAULT_SETTINGS, obsMode: "disabled" });
    expect(loadSettings().obsMode).toBe("direct");
    stubRuntime("chrome-extension:", {
      ...DEFAULT_SETTINGS,
      obsMode: "proxy",
      obsProxyUrl: "https://proxy.example",
    });
    expect(loadSettings().obsMode).toBe("proxy");
  });

  it("bookmarklet: OBS disabled + IOSIPAD; stored direct is downgraded", () => {
    stubRuntime("https:");
    const settings = loadSettings();
    expect(settings.obsMode).toBe("disabled");
    expect(settings.device).toBe("IOSIPAD");
    stubRuntime("https:", { ...DEFAULT_SETTINGS, obsMode: "direct" });
    expect(loadSettings().obsMode).toBe("disabled");
    stubRuntime("https:", {
      ...DEFAULT_SETTINGS,
      obsMode: "direct",
      obsProxyUrl: "https://proxy.example",
    });
    expect(loadSettings().obsMode).toBe("proxy");
  });
});

describe("MockBackend media transfer", () => {
  it("upload reports encrypting/uploading/sending and download round-trips locally", async () => {
    const backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock", obsMode: "direct" },
      { tokenReadyDelayMs: 1, replyDelayMs: 5 },
    );
    try {
      await backend.loginWithToken("mock");
      const progress: MediaTransferProgress[] = [];
      const file = new File(["hello-media"], "hello.txt", { type: "text/plain" });
      const sent = await backend.uploadMedia("c-aoi", file, {
        onProgress: (p) => progress.push(p),
      });
      expect(progress.map((p) => p.phase)).toEqual([
        "encrypting",
        "uploading",
        "uploading",
        "sending",
      ]);
      expect(sent.e2eeState).toBe("decrypted");
      const blob = await backend.downloadMedia(sent);
      expect(await blob.text()).toBe("hello-media");

      const controller = new AbortController();
      controller.abort();
      await expect(
        backend.uploadMedia("c-aoi", file, { signal: controller.signal }),
      ).rejects.toThrow(/キャンセル/);
    } finally {
      backend.dispose();
    }
  });
});

describe("createLineFetch OBS auth passthrough", () => {
  // OBS encrypted-token issuance / ttl pre-renewal / 401 renew+retry
  // live in linejs base.obs; fetch.ts must not rewrite auth headers.
  it("passes x-line-access / x-line-channeltoken / cookie through untouched, 401 included", async () => {
    const seen: { access: string | null; channel: string | null; cookie: string | null }[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push({
        access: request.headers.get("x-line-access"),
        channel: request.headers.get("x-line-channeltoken"),
        cookie: request.headers.get("cookie"),
      });
      return new Response("", { status: 401 });
    });
    const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, obsMode: "direct" });
    const res = await fetchFn(
      new Request("https://obs.line-apps.com/r/talk/m/1/playback.obs", {
        headers: { "x-line-access": "enc-token", cookie: "la=enc-token" },
      }),
    );
    expect(res.status).toBe(401);
    await fetchFn(
      new Request("https://obs.line-apps.com/myhome/h/upload.nhn", {
        method: "POST",
        body: "image",
        headers: { "x-line-channeltoken": "channel-token" },
      }),
    );
    expect(seen).toEqual([
      { access: "enc-token", channel: null, cookie: "la=enc-token" },
      { access: null, channel: "channel-token", cookie: null },
    ]);
  });
});
