// MV3 service worker: app tab launch, badge, notifications, downloads and
// stickershop PNG caching only. The linejs backend itself lives in the app
// page (index.html); the worker is not kept alive for push/polling.
//
// App page -> worker messages (chrome.runtime.sendMessage):
//   { type: "linejs-app:badge", count: number }
//   { type: "linejs-app:notify", title, message, id?, iconUrl? }
//   { type: "linejs-app:download", url, filename? }
//   { type: "linejs-app:cache-sticker", url }        (stickershop PNG)
//   { type: "linejs-app:cache-stickers", urls: [] }
//   { type: "linejs-app:open-app" }                  (focus/open app tab)
// Replies: { ok: true, ... } / { ok: false, error: string }

const APP_PATH = "index.html";
const STICKER_CACHE = "line-chrome-cache"; // same name as the official extension
const STICKER_HOST = "stickershop.line-scdn.net";
const TAB_ID_KEY = "linejs-app:appTabId";

const appUrl = () => chrome.runtime.getURL(APP_PATH);

async function rememberAppTab(tabId) {
  if (tabId === undefined) return;
  await chrome.storage.session.set({ [TAB_ID_KEY]: tabId }).catch(() => {});
}

// No "tabs" permission (kept minimal), so tab.url is not visible and the
// app tab cannot be found by URL query. Instead the tab id is remembered
// in storage.session: set when the worker opens the tab, and refreshed
// from sender.tab on every message the app page sends (which also covers
// an app tab the user opened manually). A stale id (tab closed) is
// dropped when tabs.get fails or tabs.onRemoved fires.
async function findAppTab() {
  const stored = await chrome.storage.session.get(TAB_ID_KEY).catch(() => ({}));
  const storedId = stored?.[TAB_ID_KEY];
  if (storedId === undefined) return null;
  const tab = await chrome.tabs.get(storedId).catch(() => null);
  if (!tab) {
    await chrome.storage.session.remove(TAB_ID_KEY).catch(() => {});
    return null;
  }
  return tab;
}

async function focusOrOpenAppTab() {
  const existing = await findAppTab();
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true }).catch(() => {});
    if (existing.windowId !== undefined) {
      await chrome.windows
        .update(existing.windowId, { focused: true })
        .catch(() => {});
    }
    return existing;
  }
  const tab = await chrome.tabs.create({ url: appUrl() });
  await rememberAppTab(tab?.id);
  return tab;
}

async function setBadge(count) {
  const n = Number(count) || 0;
  await chrome.action.setBadgeBackgroundColor({ color: "#06c755" });
  await chrome.action.setBadgeText({ text: n > 0 ? String(Math.min(n, 999)) : "" });
}

async function notify({ id, title, message, iconUrl }) {
  const notificationId = id ?? `linejs-app:${Date.now()}`;
  await chrome.notifications.create(notificationId, {
    type: "basic",
    iconUrl: iconUrl ?? chrome.runtime.getURL("icons/icon128.png"),
    title: title ?? "LINE",
    message: message ?? "",
  });
  return notificationId;
}

async function download({ url, filename }) {
  if (!url) throw new Error("download: url is required");
  const downloadId = await chrome.downloads.download({
    url,
    ...(filename ? { filename } : {}),
    saveAs: false,
  });
  return downloadId;
}

function assertStickerUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.hostname !== STICKER_HOST) {
    throw new Error(`cache-sticker: only https://${STICKER_HOST} URLs are cached`);
  }
  return parsed.href;
}

async function cacheSticker(url) {
  const href = assertStickerUrl(url);
  const cache = await caches.open(STICKER_CACHE);
  if (await cache.match(href)) return { url: href, cached: true, fetched: false };
  const res = await fetch(href);
  if (!res.ok) throw new Error(`cache-sticker: HTTP ${res.status} for ${href}`);
  await cache.put(href, res.clone());
  return { url: href, cached: true, fetched: true };
}

async function handleMessage(message) {
  switch (message?.type) {
    case "linejs-app:badge":
      await setBadge(message.count);
      return { ok: true };
    case "linejs-app:notify":
      return { ok: true, id: await notify(message) };
    case "linejs-app:download":
      return { ok: true, downloadId: await download(message) };
    case "linejs-app:cache-sticker":
      return { ok: true, ...(await cacheSticker(message.url)) };
    case "linejs-app:cache-stickers": {
      const results = [];
      for (const url of message.urls ?? []) {
        try {
          results.push(await cacheSticker(url));
        } catch (e) {
          results.push({ url, cached: false, error: String(e?.message ?? e) });
        }
      }
      return { ok: true, results };
    }
    case "linejs-app:open-app":
    case "linejs-app:open-panel": // pre-v0.8.2 name, kept as an alias
      await focusOrOpenAppTab();
      return { ok: true };
    default:
      return { ok: false, error: `unknown message type: ${message?.type}` };
  }
}

chrome.action.onClicked.addListener(() =>
  focusOrOpenAppTab().catch((e) => console.error("[linejs-app] open app tab failed:", e)),
);

chrome.notifications.onClicked.addListener((notificationId) => {
  chrome.notifications.clear(notificationId).catch(() => {});
  return focusOrOpenAppTab().catch((e) =>
    console.error("[linejs-app] focus app tab failed:", e),
  );
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const stored = await chrome.storage.session.get(TAB_ID_KEY).catch(() => ({}));
  if (stored?.[TAB_ID_KEY] === tabId) {
    await chrome.storage.session.remove(TAB_ID_KEY).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  // The sender is the app page: remember its tab so the action button and
  // notification clicks can focus it instead of opening a duplicate.
  if (sender.tab?.id !== undefined) void rememberAppTab(sender.tab.id);
  handleMessage(message).then(
    (result) => sendResponse(result),
    (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }),
  );
  return true; // async sendResponse
});
