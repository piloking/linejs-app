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
        "downloads", "notifications", "storage",
        // LIFF in-app display: bridge injection + framing-header strip.
        "scripting", "declarativeNetRequestWithHostAccess",
      ].sort(),
    );
    expect(manifest.host_permissions).not.toContain("*://*/*");
    for (const pattern of manifest.host_permissions) {
      expect(pattern).toMatch(
        /^https:\/\/(legy|legy-jp|legy-backup)\.line-apps\.com\/\*$|^https?:\/\/dl\.shop\.line\.naver\.jp\/\*$|^https:\/\/obs(-jp)?\.(line-apps\.com|line-scdn\.net)\/\*$|^https:\/\/(stickershop|profile)\.line-scdn\.net\/\*$|^https:\/\/(w|square-api)\.line\.me\/\*$/,
      );
    }
    expect(manifest.host_permissions).toContain("https://legy-jp.line-apps.com/*");
    // LEGY /enc unified onto the legy host: gf is no longer used.
    expect(manifest.host_permissions).not.toContain("https://gf.line.naver.jp/*");
    // gw unified onto the legy RPC host (same content).
    expect(manifest.host_permissions).not.toContain("https://gw.line.naver.jp/*");
    // LEGY系 + OBS direct: every host the app talks to without CORS.
    for (const host of [
      "legy.line-apps.com", "legy-jp.line-apps.com", "legy-backup.line-apps.com",
      "obs.line-apps.com", "obs-jp.line-apps.com", "obs.line-scdn.net",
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
      setTitle: vi.fn(async () => {}),
      setIcon: vi.fn(async () => {}),
    },
    notifications: {
      create: vi.fn(async () => {}),
      clear: vi.fn(async () => true),
      onClicked: on("notifications.onClicked"),
    },
    downloads: { download: vi.fn(async () => 7) },
    windows: {
      update: vi.fn(async () => {}),
    },
    tabs: {
      create: vi.fn(async (opts: object) => ({ id: 7, windowId: 42, ...opts })),
      // No url: without the "tabs" permission a web page's URL is
      // hidden; the worker must verify the app tab by probing it.
      get: vi.fn(async (id: number) => ({ id, windowId: 42, status: "complete" })),
      update: vi.fn(async () => {}),
      // The app page answers get-state / action; tests simulating a
      // tab navigated away replace this with a rejection (no receiver).
      sendMessage: vi.fn(async (_id: number, message: { type?: string }) =>
        message?.type === "linejs-app:get-state"
          ? { ok: true, state: { unreadTalk: 0, unreadSquare: 0, loggedIn: false, syncStopped: false } }
          : { ok: true }),
      onRemoved: on("tabs.onRemoved"),
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storageData.get(`local:${key}`) })),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) storageData.set(`local:${k}`, v);
        }),
        remove: vi.fn(async (key: string) => storageData.delete(`local:${key}`)),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: storageData.get(key) })),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) storageData.set(k, v);
        }),
        remove: vi.fn(async (key: string) => storageData.delete(key)),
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
  vm.runInNewContext(code, { chrome, caches, fetch: fetchFn, URL, console, setTimeout, clearTimeout });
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
  it("action click opens the app in a normal tab; second click focuses it", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://test-extension-id/index.html",
    });

    // Second click: the remembered tab is focused, no duplicate tab.
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.get).toHaveBeenCalledWith(7);
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { active: true });
    expect(chrome.windows.update).toHaveBeenCalledWith(42, { focused: true });

    // Notification click also focuses the app tab.
    await listeners["notifications.onClicked"][0]("n1" as never);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.notifications.clear).toHaveBeenCalledWith("n1");

    // After the app tab is closed, the next click opens a fresh tab.
    await listeners["tabs.onRemoved"][0](7 as never);
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
  });

  it("remembers the app tab from message sender.tab", async () => {
    const { chrome, listeners } = loadServiceWorker();
    const sendResponse = vi.fn();
    listeners["runtime.onMessage"][0](
      { type: "linejs-app:badge", count: 1 } as never,
      { id: "test-extension-id", tab: { id: 99, windowId: 5 } } as never,
      sendResponse as never,
    );
    // Let the async storage.session.set land.
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    chrome.tabs.get.mockResolvedValue({ id: 99, windowId: 5, status: "complete" });
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.tabs.update).toHaveBeenCalledWith(99, { active: true });
    expect(chrome.windows.update).toHaveBeenCalledWith(5, { focused: true });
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
        permissions: ["storage", "notifications", "downloads"],
        host_permissions: ["*://*/*"],
      }),
    );
    const result = runBuild(["--dist", dist, "--extension", ext, "--out", join(tmp, "out"), "--skip-build"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing.js");
    expect(result.stderr).toContain("*://*/*");
  });
});

describe("extension popup", () => {
  it("manifest declares the popup and its files exist", () => {
    expect(manifest.action.default_popup).toBe("popup.html");
    for (const f of ["popup.html", "popup.js",
      "icons/icon16-gray.png", "icons/icon48-gray.png", "icons/icon128-gray.png"]) {
      expect(existsSync(join(repoRoot, "extension", f)), f).toBe(true);
    }
    const html = readFileSync(join(repoRoot, "extension/popup.html"), "utf8");
    for (const label of ["トーク", "オープンチャット", "設定", "停止", "ログアウト"]) {
      expect(html).toContain(label);
    }
  });

  it("state report drives badge and gray icon; popup reads last state", async () => {
    const { chrome, sendMessage } = loadServiceWorker();
    // Logged out: badge cleared, gray icon.
    await sendMessage({ type: "linejs-app:state", unread: 5, loggedIn: false, syncStopped: false });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    expect(chrome.action.setIcon).toHaveBeenLastCalledWith({
      path: expect.objectContaining({ 16: "icons/icon16-gray.png" }),
    });
    // Logged in + syncing: badge = unread, normal icon.
    await sendMessage({ type: "linejs-app:state", unread: 5, loggedIn: true, syncStopped: false });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "5" });
    expect(chrome.action.setIcon).toHaveBeenLastCalledWith({
      path: expect.objectContaining({ 16: "icons/icon16.png" }),
    });
    // Stopped: gray icon, badge kept.
    const stopped = await sendMessage({ type: "linejs-app:popup-action", action: "stop" }) as
      { ok: boolean; state: { syncStopped: boolean; appTabOpen: boolean } };
    expect(stopped.state.syncStopped).toBe(true);
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "5" });
    expect(chrome.action.setIcon).toHaveBeenLastCalledWith({
      path: expect.objectContaining({ 16: "icons/icon16-gray.png" }),
    });
    // Resume toggles back.
    const resumed = await sendMessage({ type: "linejs-app:popup-action", action: "resume" }) as
      { state: { syncStopped: boolean } };
    expect(resumed.state.syncStopped).toBe(false);
    expect(chrome.action.setIcon).toHaveBeenLastCalledWith({
      path: expect.objectContaining({ 16: "icons/icon16.png" }),
    });
    // No app tab: popup-state returns the last reported values.
    const state = await sendMessage({ type: "linejs-app:popup-state" }) as
      { state: { unread: number; loggedIn: boolean; appTabOpen: boolean } };
    expect(state.state).toMatchObject({ unread: 5, loggedIn: true, appTabOpen: false });
  });

  it("popup actions open the app tab with the action carried over", async () => {
    const { chrome, sendMessage } = loadServiceWorker();
    await sendMessage({ type: "linejs-app:popup-action", action: "settings" });
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://test-extension-id/index.html?popupAction=settings#/settings/basic",
    });
    // Existing tab: focused and messaged instead of a new tab.
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true });
    await sendMessage({ type: "linejs-app:popup-action", action: "talk" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(7,
      expect.objectContaining({ type: "linejs-app:action", action: "talk" }));
  });

  it("unread split: badge talk/square, tooltip + popup state breakdown", async () => {
    const { chrome, sendMessage } = loadServiceWorker();
    // Both sides unread: badge is "talk/square", never the sum (10).
    await sendMessage({
      type: "linejs-app:state", unreadTalk: 6, unreadSquare: 4,
      loggedIn: true, syncStopped: false,
    });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "6/4" });
    expect(chrome.action.setTitle).toHaveBeenLastCalledWith({
      title: "LINE (linejs)\nトーク未読 6件 / オープンチャット未読 4件",
    });
    // Popup reads the split counts (plus the legacy derived total).
    const state = await sendMessage({ type: "linejs-app:popup-state" }) as
      { state: { unreadTalk: number; unreadSquare: number; unread: number } };
    expect(state.state).toMatchObject({ unreadTalk: 6, unreadSquare: 4, unread: 10 });
    // One side only: plain count; logged out: cleared.
    await sendMessage({
      type: "linejs-app:state", unreadTalk: 0, unreadSquare: 4,
      loggedIn: true, syncStopped: false,
    });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "4" });
    await sendMessage({
      type: "linejs-app:state", unreadTalk: 6, unreadSquare: 4,
      loggedIn: false, syncStopped: false,
    });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    // Badge message: split form and legacy count form.
    await sendMessage({ type: "linejs-app:badge", talk: 2, square: 3 });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "2/3" });
    await sendMessage({ type: "linejs-app:badge", count: 5 });
    expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "5" });
    // Notify source becomes the オープンチャット / トーク context line.
    await sendMessage({
      type: "linejs-app:notify", title: "LINE", message: "hi", source: "square",
    });
    expect(chrome.notifications.create).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ contextMessage: "オープンチャット" }),
    );
    // Popup オープンチャット action opens the squares tab.
    await sendMessage({ type: "linejs-app:popup-action", action: "square" });
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "chrome-extension://test-extension-id/index.html?popupAction=square#/squares",
    });
  });
});

// Regression: the tracked app tab was navigated to another site from
// the address bar; popup/notification/action must open a fresh app tab
// instead of focusing that site. No "tabs" permission, so the worker
// verifies by probing get-state (no receiver on a web page).
describe("extension app-tab tracking after navigation", () => {
  const noReceiver = async () => { throw new Error("Could not establish connection"); };

  async function openThenNavigateAway() {
    const ctx = loadServiceWorker();
    await ctx.listeners["action.onClicked"][0]();
    expect(ctx.chrome.tabs.create).toHaveBeenCalledTimes(1);
    // User typed another URL into the app tab: probe gets no receiver,
    // tab.url stays hidden without the "tabs" permission.
    (ctx.chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(noReceiver);
    ctx.chrome.tabs.update.mockClear();
    return ctx;
  }

  it("popup talk opens a fresh app tab instead of focusing the other site", async () => {
    const { chrome, sendMessage } = await openThenNavigateAway();
    await sendMessage({ type: "linejs-app:popup-action", action: "talk" });
    expect(chrome.tabs.update).not.toHaveBeenCalledWith(7, { active: true });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
    expect(chrome.tabs.create).toHaveBeenLastCalledWith({
      url: "chrome-extension://test-extension-id/index.html?popupAction=talk#/chats",
    });
  });

  it("notification and action clicks open a fresh app tab", async () => {
    const { chrome, listeners } = await openThenNavigateAway();
    await listeners["notifications.onClicked"][0]("n1" as never);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    // The fresh tab is tracked again: navigating it away too and
    // clicking the action opens another, never focuses the site.
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(3);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  it("popup-state reports the app tab as not open after navigation", async () => {
    const { sendMessage } = await openThenNavigateAway();
    const res = await sendMessage({ type: "linejs-app:popup-state" }) as
      { state: { appTabOpen: boolean } };
    expect(res.state.appTabOpen).toBe(false);
  });

  it("stop after navigation persists the flag without messaging the site", async () => {
    const { chrome, sendMessage } = await openThenNavigateAway();
    const stopped = await sendMessage({ type: "linejs-app:popup-action", action: "stop" }) as
      { state: { syncStopped: boolean; appTabOpen: boolean } };
    expect(stopped.state).toMatchObject({ syncStopped: true, appTabOpen: false });
    const sentTypes = (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mock.calls
      .map(([, message]) => (message as { type: string }).type);
    expect(sentTypes).not.toContain("linejs-app:action");
    // Resume likewise, then talk opens a fresh tab carrying the action.
    await sendMessage({ type: "linejs-app:popup-action", action: "resume" });
    await sendMessage({ type: "linejs-app:popup-action", action: "talk" });
    expect(chrome.tabs.create).toHaveBeenLastCalledWith({
      url: "chrome-extension://test-extension-id/index.html?popupAction=talk#/chats",
    });
  });

  it("visible non-app tab.url decides without probing", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    // Host-permitted host: url is visible even without "tabs".
    chrome.tabs.get.mockResolvedValue(
      { id: 7, windowId: 42, status: "complete", url: "https://legy-jp.line-apps.com/" } as never,
    );
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockClear();
    chrome.tabs.update.mockClear();
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it("visible app tab.url focuses even before the page answers", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    chrome.tabs.get.mockResolvedValue({
      id: 7, windowId: 42, status: "loading",
      url: "chrome-extension://test-extension-id/index.html#/chats",
    } as never);
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(noReceiver);
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { active: true });
  });

  it("app page reload: probe retried while loading, no duplicate tab", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    chrome.tabs.get.mockResolvedValue({ id: 7, windowId: 42, status: "loading" } as never);
    let probes = 0;
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async () => {
        probes += 1;
        if (probes === 1) throw new Error("no receiver yet");
        return { ok: true, state: {} };
      },
    );
    await listeners["action.onClicked"][0]();
    expect(probes).toBeGreaterThan(1);
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { active: true });
  });

  it("slow-loading other site: opens fresh tab once loading finishes", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    chrome.tabs.get
      .mockResolvedValueOnce({ id: 7, windowId: 42, status: "loading" } as never)
      .mockResolvedValue({ id: 7, windowId: 42, status: "complete" } as never);
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(noReceiver);
    chrome.tabs.update.mockClear();
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  it("discarded app tab is focused (reloads) instead of duplicated", async () => {
    const { chrome, listeners } = loadServiceWorker();
    await listeners["action.onClicked"][0]();
    chrome.tabs.get.mockResolvedValue(
      { id: 7, windowId: 42, status: "complete", discarded: true } as never,
    );
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(noReceiver);
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { active: true });
  });

  it("action delivery racing a navigation opens a fresh tab", async () => {
    const { chrome, sendMessage } = loadServiceWorker();
    await sendMessage({ type: "linejs-app:popup-action", action: "talk" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    (chrome.tabs.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      async (_id: number, message: { type?: string }) => {
        if (message?.type === "linejs-app:get-state") return { ok: true, state: {} };
        throw new Error("navigated away");
      },
    );
    await sendMessage({ type: "linejs-app:popup-action", action: "settings" });
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2);
    expect(chrome.tabs.create).toHaveBeenLastCalledWith({
      url: "chrome-extension://test-extension-id/index.html?popupAction=settings#/settings/basic",
    });
  });

  it("sender.tab is remembered only for the app page", async () => {
    const { chrome, listeners } = loadServiceWorker();
    const sendFrom = async (sender: object) => {
      const sendResponse = vi.fn();
      listeners["runtime.onMessage"][0](
        { type: "linejs-app:badge", count: 1 } as never,
        sender as never,
        sendResponse as never,
      );
      await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    };
    // A web-tab sender (e.g. a future content script) must not hijack
    // the tracked tab.
    await sendFrom({ id: "test-extension-id", url: "https://example.com/", tab: { id: 55, windowId: 5 } });
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).not.toHaveBeenCalledWith(55, { active: true });
    // The app page itself is remembered and focused.
    await sendFrom({
      id: "test-extension-id",
      url: "chrome-extension://test-extension-id/index.html#/chats",
      tab: { id: 99, windowId: 5 },
    });
    chrome.tabs.get.mockResolvedValue({ id: 99, windowId: 5, status: "complete" } as never);
    await listeners["action.onClicked"][0]();
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledWith(99, { active: true });
  });
});
