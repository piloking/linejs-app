import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(
  readFileSync(join(repoRoot, "extension/manifest.json"), "utf8"),
);

describe("extension manifest", () => {
  it("is MV3 with the minimal permissions and limited host_permissions", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBeTruthy();
    expect(manifest.version).toBeTruthy();
    expect(manifest.background.service_worker).toBe("service-worker.js");
    expect(manifest.action).toBeTruthy();
    expect([...manifest.permissions].sort()).toEqual(
      [
        "downloads", "notifications", "storage", "system.display",
        // LIFF in-app display: bridge injection + framing-header strip.
        "scripting", "declarativeNetRequestWithHostAccess",
      ].sort(),
    );
    expect(manifest.host_permissions).not.toContain("*://*/*");
    for (const pattern of manifest.host_permissions) {
      expect(pattern).toMatch(
        /^https:\/\/(legy|legy-jp|legy-backup)\.line-apps\.com\/\*$|^https:\/\/gw\.line\.naver\.jp\/\*$|^https:\/\/obs\.(line-apps\.com|line-scdn\.net)\/\*$|^https:\/\/(stickershop|profile)\.line-scdn\.net\/\*$/,
      );
    }
    expect(manifest.host_permissions).toContain("https://legy-jp.line-apps.com/*");
    // LEGY /enc unified onto the legy host: gf is no longer used.
    expect(manifest.host_permissions).not.toContain("https://gf.line.naver.jp/*");
    // LEGY系 + OBS direct: every host the app talks to without CORS.
    for (const host of [
      "legy.line-apps.com", "legy-jp.line-apps.com", "legy-backup.line-apps.com",
      "gw.line.naver.jp",
      "obs.line-apps.com", "obs.line-scdn.net",
    ]) {
      expect(manifest.host_permissions).toContain(`https://${host}/*`);
    }
    // Custom endpoints/proxy/LIFF origins are optional, requested at
    // runtime only; http is localhost-only for mock development.
    expect(manifest.optional_host_permissions).toEqual([
      "https://*/*", "http://127.0.0.1/*", "http://localhost/*",
    ]);
    expect(existsSync(join(repoRoot, "extension/liff-bridge.js"))).toBe(true);
  });

  it("referenced files exist under extension/", () => {
    const referenced = [
      manifest.background.service_worker,
      ...Object.values<string>(manifest.icons),
      ...Object.values<string>(manifest.action.default_icon),
    ];
    for (const file of referenced) {
      expect(existsSync(join(repoRoot, "extension", file)), file).toBe(true);
    }
  });
});

// Run service-worker.js in a vm with a fake chrome.* surface.
function loadServiceWorker() {
  const listeners: Record<string, ((...args: never[]) => unknown)[]> = {};
  const on = (name: string) => ({
    addListener: (fn: (...args: never[]) => unknown) => {
      (listeners[name] ??= []).push(fn);
    },
  });
  const storageData = new Map<string, unknown>();
  const chrome = {
    runtime: {
      id: "test-extension-id",
      getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
      onMessage: on("runtime.onMessage"),
    },
    action: {
      onClicked: on("action.onClicked"),
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
    notifications: {
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => true),
      onClicked: on("notifications.onClicked"),
    },
    downloads: { download: vi.fn(async () => 7) },
    windows: {
      getAll: vi.fn(async () => [] as unknown[]),
      create: vi.fn(async (opts: object) => ({ id: 42, ...opts })),
      update: vi.fn(async () => {}),
      onRemoved: on("windows.onRemoved"),
    },
    tabs: { update: vi.fn(async () => {}) },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: storageData.get(key) })),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) storageData.set(k, v);
        }),
        remove: vi.fn(async (key: string) => storageData.delete(key)),
      },
    },
    system: {
      display: {
        getInfo: vi.fn(async () => [
          { isPrimary: true, workArea: { left: 0, top: 0, width: 1600, height: 900 } },
        ]),
      },
    },
  };
  const cacheStore = new Map<string, unknown>();
  const caches = {
    open: vi.fn(async () => ({
      match: vi.fn(async (url: string) => cacheStore.get(url)),
      put: vi.fn(async (url: string, res: unknown) => cacheStore.set(url, res)),
    })),
  };
  const fetchFn = vi.fn(async () => ({
    ok: true,
    status: 200,
    clone: () => ({ ok: true, status: 200 }),
  }));
  const code = readFileSync(join(repoRoot, "extension/service-worker.js"), "utf8");
  vm.runInNewContext(code, { chrome, caches, fetch: fetchFn, URL, console });
  const sendMessage = (message: unknown) =>
    new Promise<unknown>((resolve) => {
      const keepAlive = listeners["runtime.onMessage"][0](
        message as never,
        { id: "test-extension-id" } as never,
        resolve as never,
      );
      expect(keepAlive).toBe(true);
    });
  return { chrome, listeners, sendMessage, fetchFn, cacheStore };
}

describe("extension service worker", () => {
  it("action click opens an 800x580 centered panel window; second click focuses it", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    expect(chrome.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "chrome-extension://test-extension-id/index.html",
        type: "popup",
        width: 800,
        height: 580,
        left: 400,
        top: 160,
      }),
    );

    // Panel now exists (found via stored window id).
    chrome.windows.getAll.mockResolvedValue([
      { id: 42, tabs: [{ id: 1, url: "chrome-extension://test-extension-id/index.html" }] },
    ]);
    await listeners["action.onClicked"][0]();
    expect(chrome.windows.create).toHaveBeenCalledTimes(1);
    expect(chrome.windows.update).toHaveBeenCalledWith(42, { focused: true });
  });

  it("badge / notify / download messages", async () => {
    const { chrome, sendMessage } = loadServiceWorker();
    expect(await sendMessage({ type: "linejs-app:badge", count: 3 })).toEqual({ ok: true });
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ text: "3" });
    await sendMessage({ type: "linejs-app:badge", count: 0 });
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ text: "" });

    const notified = (await sendMessage({
      type: "linejs-app:notify",
      title: "佐藤 葵",
      message: "こんにちは",
    })) as { ok: boolean; id: string };
    expect(notified.ok).toBe(true);
    expect(chrome.notifications.create).toHaveBeenCalledWith(
      notified.id,
      expect.objectContaining({ type: "basic", title: "佐藤 葵", message: "こんにちは" }),
    );

    expect(
      await sendMessage({ type: "linejs-app:download", url: "blob:x", filename: "a.png" }),
    ).toEqual({ ok: true, downloadId: 7 });
    expect(chrome.downloads.download).toHaveBeenCalledWith(
      expect.objectContaining({ url: "blob:x", filename: "a.png" }),
    );

    expect(await sendMessage({ type: "nope" })).toMatchObject({ ok: false });
  });

  it("caches stickershop PNGs in Cache Storage, rejects other hosts", async () => {
    const { sendMessage, fetchFn, cacheStore } = loadServiceWorker();
    const url = "https://stickershop.line-scdn.net/stickershop/v1/sticker/1/android/sticker.png";
    expect(await sendMessage({ type: "linejs-app:cache-sticker", url })).toMatchObject({
      ok: true,
      cached: true,
      fetched: true,
    });
    expect(cacheStore.has(url)).toBe(true);
    // Second time: served from cache, no fetch.
    expect(await sendMessage({ type: "linejs-app:cache-sticker", url })).toMatchObject({
      ok: true,
      fetched: false,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(
      await sendMessage({ type: "linejs-app:cache-sticker", url: "https://example.com/x.png" }),
    ).toMatchObject({ ok: false });
  });

  it("ignores messages from other extensions", async () => {
    const { listeners } = loadServiceWorker();
    const sendResponse = vi.fn();
    const keepAlive = listeners["runtime.onMessage"][0](
      { type: "linejs-app:badge", count: 1 } as never,
      { id: "other-extension" } as never,
      sendResponse as never,
    );
    expect(keepAlive).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });
});

describe("scripts/build-extension.mjs", () => {
  function runBuild(args: string[]) {
    return spawnSync("node", [join(repoRoot, "scripts/build-extension.mjs"), ...args], {
      cwd: repoRoot,
      encoding: "utf8",
    });
  }

  it("assembles dist + extension and validates the manifest", () => {
    const tmp = mkdtempSync(join(tmpdir(), "linejs-app-ext-"));
    const dist = join(tmp, "dist");
    const out = join(tmp, "dist-extension");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html><body>app</body></html>");
    writeFileSync(join(dist, "assets/app.js"), "console.log(1)");
    const result = runBuild(["--dist", dist, "--out", out, "--skip-build"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("manifest validation: OK");
    for (const file of ["index.html", "assets/app.js", "manifest.json", "service-worker.js", "icons/icon128.png"]) {
      expect(existsSync(join(out, file)), file).toBe(true);
    }
  });

  it("fails when the manifest references a missing file or a wildcard host", () => {
    const tmp = mkdtempSync(join(tmpdir(), "linejs-app-ext-bad-"));
    const dist = join(tmp, "dist");
    const ext = join(tmp, "extension");
    mkdirSync(dist, { recursive: true });
    mkdirSync(ext, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<html></html>");
    writeFileSync(
      join(ext, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "x",
        version: "0.0.1",
        action: {},
        background: { service_worker: "missing.js" },
        permissions: ["storage", "notifications", "downloads", "system.display"],
        host_permissions: ["*://*/*"],
      }),
    );
    const result = runBuild(["--dist", dist, "--extension", ext, "--out", join(tmp, "out"), "--skip-build"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing.js");
    expect(result.stderr).toContain("*://*/*");
  });
});
