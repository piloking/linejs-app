// Unit tests for the linejs backend adapter: storage fallback, fetch
// rewriting, DTO mapping. No network, no real account. (The vendored
// browser-standard linejs carries its own crypto/thrift tests.)

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../types";
import { LinejsBackend } from "./index";
import { BrowserStorage } from "./storage";
import { createLineFetch, ObsDisabledError, resolveEndpoint } from "./fetch";
import { messageToDto } from "./dto";



describe("BrowserStorage", () => {
  it("round-trips values through the available backend", async () => {
    const storage = new BrowserStorage();
    await storage.set("authToken", "token-value");
    await storage.set("expire", 12345);
    await storage.set("reqseq", { talk: 3 });
    await storage.set("flag", true);
    expect(await storage.get("authToken")).toBe("token-value");
    expect(await storage.get("expire")).toBe(12345);
    // Objects round-trip as objects (IndexedDB structured clone; the
    // localStorage fallback JSON-serializes transparently).
    expect(await storage.get("reqseq")).toEqual({ talk: 3 });
    expect(await storage.get("flag")).toBe(true);
    expect(await storage.get("missing")).toBeUndefined();
    await storage.delete("authToken");
    expect(await storage.get("authToken")).toBeUndefined();
    await storage.clear();
    expect(await storage.get("expire")).toBeUndefined();
  });

  it("exports all entries and imports with replace / merge", async () => {
    const storage = new BrowserStorage();
    await storage.clear();
    await storage.set("authToken", "token-value");
    await storage.set("reqseq", { talk: 3 });
    await storage.set("stale", "old");
    expect(await storage.entries()).toEqual({
      authToken: "token-value",
      reqseq: { talk: 3 },
      stale: "old",
    });

    // merge: same keys overwritten, other existing keys kept.
    expect(await storage.importEntries({ authToken: "new-token", expire: 99 }, "merge")).toBe(2);
    expect(await storage.entries()).toEqual({
      authToken: "new-token",
      reqseq: { talk: 3 },
      stale: "old",
      expire: 99,
    });

    // replace: everything not in the import is dropped.
    expect(await storage.importEntries({ authToken: "restored", list: [1, "a", null] }, "replace")).toBe(2);
    expect(await storage.entries()).toEqual({
      authToken: "restored",
      list: [1, "a", null],
    });
    await storage.clear();
  });
});

describe("fetch rewriting", () => {
  it("resolves endpoint forms", () => {
    expect(resolveEndpoint(DEFAULT_SETTINGS)).toEqual({
      host: "legy-jp.line-apps.com",
      rewriteOrigin: null,
    });
    expect(
      resolveEndpoint({ ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" }),
    ).toEqual({ host: "127.0.0.1:8917", rewriteOrigin: "http://127.0.0.1:8917" });
    expect(
      resolveEndpoint({ ...DEFAULT_SETTINGS, endpoint: "legy.line-apps.com" }),
    ).toEqual({ host: "legy.line-apps.com", rewriteOrigin: null });
  });

  it("rewrites mock endpoint requests to http", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push(request.url);
      return new Response("ok");
    });
    try {
      const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" });
      await fetchFn(new Request("https://127.0.0.1:8917/S4", { method: "POST", body: "x" }));
      expect(seen).toEqual(["http://127.0.0.1:8917/S4"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("converts same-origin /PUSH to a buffered body, leaves mock/cross-origin streaming", async () => {
    const frame = (type: number, payload: number[]) => {
      const out = new Uint8Array(3 + payload.length);
      out[1] = payload.length;
      out[2] = type;
      out.set(payload, 3);
      return out;
    };
    const initial = new Uint8Array([
      ...frame(0, [0, 0, 30]),
      ...frame(2, [0, 1, 3, 0, 0, 0]),
      ...frame(2, [0, 2, 8, 0, 0, 0]),
    ]);
    const pushRequest = (url: string) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(initial);
        },
      });
      return new Request(url, {
        method: "POST",
        body,
        // @ts-expect-error duplex is required by the fetch spec for streams
        duplex: "half",
      });
    };
    const seen: Request[] = [];
    vi.stubGlobal("location", {
      origin: "https://legy-jp.line-apps.com",
      protocol: "https:",
      href: "https://legy-jp.line-apps.com/sn",
    });
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push(request);
      return new Response("ok");
    });
    try {
      const real = createLineFetch(DEFAULT_SETTINGS);
      await real(pushRequest("https://legy-jp.line-apps.com/PUSH/1/subs?m=132"));
      expect(seen).toHaveLength(1);
      // Buffered: the whole initial frame set is readable at once.
      expect(new Uint8Array(await seen[0].arrayBuffer())).toEqual(initial);

      const mock = createLineFetch({ ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" });
      await mock(pushRequest("https://127.0.0.1:8917/PUSH/1/subs?m=132"));
      expect(seen[1].url).toBe("http://127.0.0.1:8917/PUSH/1/subs?m=132");
      expect(seen[1].body).toBeInstanceOf(ReadableStream);

      await real(pushRequest("https://legy-backup.line-apps.com/PUSH/1/subs?m=132"));
      expect(seen[2].body).toBeInstanceOf(ReadableStream);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("blocks OBS when disabled and rewrites to the user proxy otherwise", async () => {
    const disabled = createLineFetch(DEFAULT_SETTINGS);
    await expect(
      disabled(new Request("https://obs.line-apps.com/r/talk/m/123")),
    ).rejects.toBeInstanceOf(ObsDisabledError);

    const seen: { url: string; access: string | null }[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push({ url: request.url, access: request.headers.get("x-line-access") });
      return new Response("ok");
    });
    try {
      const proxy = createLineFetch({
        ...DEFAULT_SETTINGS,
        obsMode: "proxy",
        obsProxyUrl: "https://obs-proxy.example.com/base/",
      });
      await proxy(
        new Request("https://obs.line-apps.com/r/talk/m/123", {
          headers: { "x-line-access": "token" },
        }),
      );
      expect(seen).toEqual([
        { url: "https://obs-proxy.example.com/base/r/talk/m/123", access: "token" },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("DTO mapping", () => {
  it("maps sticker and reaction metadata", () => {
    const dto = messageToDto(
      {
        id: "123",
        from: "u1",
        to: "u2",
        toType: "USER",
        createdTime: 1700000000000,
        deliveredTime: 1700000000000,
        text: "",
        contentType: "STICKER",
        contentMetadata: { STKPKGID: "10", STKID: "20", STKOPT: "A" },
        reactions: [{ fromUserMid: "u2", atMillis: 1700000001000, reactionType: "LOVE" }],
      } as never,
      { chatMid: "u2", e2eeState: "plain" },
    );
    expect(dto.kind).toBe("sticker");
    expect(dto.sticker?.imageUrl).toBe(
      "https://stickershop.line-scdn.net/stickershop/v1/sticker/20/android/sticker.png",
    );
    expect(dto.sticker?.animationUrl).toContain("sticker_animation.png");
    expect(dto.reactions).toEqual([{ mid: "u2", reaction: "❤️", atMillis: 1700000001000 }]);
  });
});

describe("LinejsBackend session", () => {
  it("restoreSession with no stored token is logged-out", async () => {
    const backend = new LinejsBackend(DEFAULT_SETTINGS);
    await expect(backend.restoreSession()).resolves.toEqual({ status: "logged-out" });
    backend.dispose();
  });

  it("applySettings with a mock endpoint does not throw while logged out", async () => {
    const backend = new LinejsBackend(DEFAULT_SETTINGS);
    await backend.applySettings({
      ...DEFAULT_SETTINGS,
      endpoint: "http://127.0.0.1:8917",
      legyMode: "never",
    });
    await expect(backend.restoreSession()).resolves.toEqual({ status: "logged-out" });
    backend.dispose();
  });
});
