// MV3 service worker: panel window, badge, notifications, downloads and
// stickershop PNG caching only. The linejs backend itself lives in the app
// page (index.html); the worker is not kept alive for push/polling.
//
// App page -> worker messages (chrome.runtime.sendMessage):
//   { type: "linejs-app:badge", count: number }
//   { type: "linejs-app:notify", title, message, id?, iconUrl? }
//   { type: "linejs-app:download", url, filename? }
//   { type: "linejs-app:cache-sticker", url }        (stickershop PNG)
//   { type: "linejs-app:cache-stickers", urls: [] }
// Replies: { ok: true, ... } / { ok: false, error: string }

const PANEL_PATH = "index.html";
const PANEL_WIDTH = 800;
const PANEL_HEIGHT = 580;
const STICKER_CACHE = "line-chrome-cache"; // same name as the official extension
const STICKER_HOST = "stickershop.line-scdn.net";
const WINDOW_ID_KEY = "linejs-app:panelWindowId";

const panelUrl = () => chrome.runtime.getURL(PANEL_PATH);

async function findPanelWindow() {
  const stored = await chrome.storage.session.get(WINDOW_ID_KEY).catch(() => ({}));
  const storedId = stored?.[WINDOW_ID_KEY];
  const windows = await chrome.windows.getAll({ populate: true });
  const isPanel = (win) =>
    win.tabs?.some((tab) => tab.url?.startsWith(panelUrl()));
  // No "tabs" permission (kept minimal), so tab.url may be hidden; the
  // stored window id from creation is the primary way to find the panel.
  return (
    windows.find((win) => win.id === storedId) ??
    windows.find(isPanel) ??
    null
  );
}

async function focusOrOpenPanel() {
  const existing = await findPanelWindow();
  if (existing) {
    const tab = existing.tabs?.find((t) => t.url?.startsWith(panelUrl()));
    if (tab?.id !== undefined) {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    }
    await chrome.windows.update(existing.id, { focused: true });
    return existing;
  }
  const bounds = await centeredBounds();
  const win = await chrome.windows.create({
    url: panelUrl(),
    type: "popup",
    width: PANEL_WIDTH,
    height: PANEL_HEIGHT,
    ...bounds,
  });
  if (win?.id !== undefined) {
    await chrome.storage.session.set({ [WINDOW_ID_KEY]: win.id }).catch(() => {});
  }
  return win;
}

async function centeredBounds() {
  try {
    const displays = await chrome.system.display.getInfo();
    const primary = displays.find((d) => d.isPrimary) ?? displays[0];
    const area = primary?.workArea;
    if (!area) return {};
    return {
      left: Math.round(area.left + (area.width - PANEL_WIDTH) / 2),
      top: Math.round(area.top + (area.height - PANEL_HEIGHT) / 2),
    };
  } catch {
    return {};
  }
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
    case "linejs-app:open-panel":
      await focusOrOpenPanel();
      return { ok: true };
    default:
      return { ok: false, error: `unknown message type: ${message?.type}` };
  }
}

chrome.action.onClicked.addListener(() =>
  focusOrOpenPanel().catch((e) => console.error("[linejs-app] open panel failed:", e)),
);

chrome.notifications.onClicked.addListener((notificationId) => {
  chrome.notifications.clear(notificationId).catch(() => {});
  return focusOrOpenPanel().catch((e) =>
    console.error("[linejs-app] focus panel failed:", e),
  );
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const stored = await chrome.storage.session.get(WINDOW_ID_KEY).catch(() => ({}));
  if (stored?.[WINDOW_ID_KEY] === windowId) {
    await chrome.storage.session.remove(WINDOW_ID_KEY).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  handleMessage(message).then(
    (result) => sendResponse(result),
    (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }),
  );
  return true; // async sendResponse
});
