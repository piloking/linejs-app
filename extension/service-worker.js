// MV3 service worker: app tab launch, badge, notifications, downloads and
// stickershop PNG caching only. The linejs backend itself lives in the app
// page (index.html); the worker is not kept alive for push/polling.
//
// App page -> worker messages (chrome.runtime.sendMessage):
//   { type: "linejs-app:badge", talk, square }   (legacy: { count })
//   { type: "linejs-app:notify", title, message, id?, iconUrl?,
//     source?: "talk" | "square" }
//   { type: "linejs-app:download", url, filename? }
//   { type: "linejs-app:cache-sticker", url }        (stickershop PNG)
//   { type: "linejs-app:cache-stickers", urls: [] }
//   { type: "linejs-app:open-app" }                  (focus/open app tab)
//   { type: "linejs-app:state", unreadTalk, unreadSquare, loggedIn,
//     syncStopped }  (legacy unread total also accepted)
// Popup -> worker:
//   { type: "linejs-app:popup-state" }               (fresh or last state)
//   { type: "linejs-app:popup-action", action }      talk/square/settings/
//                                                    stop/resume/logout/login
// Worker -> app tab (chrome.tabs.sendMessage):
//   { type: "linejs-app:get-state" } / { type: "linejs-app:action", action }
// Replies: { ok: true, ... } / { ok: false, error: string }

const APP_PATH = "index.html";
const STICKER_CACHE = "line-chrome-cache"; // same name as the official extension
const STICKER_HOST = "stickershop.line-scdn.net";
const TAB_ID_KEY = "linejs-app:appTabId";
const STATE_KEY = "linejs-app:popupState";

const appUrl = () => chrome.runtime.getURL(APP_PATH);

async function rememberAppTab(tabId) {
  if (tabId === undefined) return;
  await chrome.storage.session.set({ [TAB_ID_KEY]: tabId }).catch(() => {});
}

/** Drop the remembered id, unless a newer app tab replaced it meanwhile. */
async function forgetAppTab(tabId) {
  const stored = await chrome.storage.session.get(TAB_ID_KEY).catch(() => ({}));
  if (stored?.[TAB_ID_KEY] === tabId) {
    await chrome.storage.session.remove(TAB_ID_KEY).catch(() => {});
  }
}

function isAppPageUrl(url) {
  try {
    const parsed = new URL(url);
    const app = new URL(appUrl());
    return parsed.origin === app.origin &&
      (parsed.pathname === app.pathname || parsed.pathname === "/");
  } catch {
    return false;
  }
}

const PROBE_TIMEOUT_MS = 1000;
const LOADING_RETRY_MS = 300;
const LOADING_WAIT_MS = 3000;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Liveness probe: only the app page answers get-state. A tab that was
 * navigated to a web page has no receiver (no content script is
 * injected), so tabs.sendMessage rejects there.
 */
async function probeAppTab(tabId) {
  let timer;
  try {
    const res = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type: "linejs-app:get-state" }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("probe timeout")), PROBE_TIMEOUT_MS);
      }),
    ]);
    return res?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// No "tabs" permission (kept minimal), so tab.url is not visible for
// ordinary web pages and the app tab cannot be found by URL query.
// Instead the tab id is remembered in storage.session: set when the
// worker opens the tab, and refreshed from sender.tab on every message
// the app page sends (which also covers an app tab the user opened
// manually).
//
// The remembered tab may no longer show the app (the user typed another
// URL into its address bar), so existence alone is not enough: every
// use re-verifies that the tab still is the app page, and forgets it
// otherwise so a fresh app tab is opened instead of focusing the other
// site. Verification, cheapest first:
//   - tab.url, when visible (own extension pages / host-permitted
//     hosts), decides directly;
//   - a discarded/frozen tab cannot answer a probe, but focusing it
//     reloads whatever it shows; it is kept rather than risking a
//     duplicate app tab (two syncing backends);
//   - otherwise the get-state probe above. While the tab is still
//     loading (app page reloading, listener not registered yet) the
//     probe is retried for a few seconds before giving up, so a reload
//     does not spawn a duplicate either. A slow-loading other site
//     delays the fallback open by the same few seconds at most.
// A closed tab is dropped when tabs.get fails or tabs.onRemoved fires.
async function findAppTab() {
  const stored = await chrome.storage.session.get(TAB_ID_KEY).catch(() => ({}));
  const storedId = stored?.[TAB_ID_KEY];
  if (storedId === undefined) return null;
  let tab = await chrome.tabs.get(storedId).catch(() => null);
  if (!tab) {
    await forgetAppTab(storedId);
    return null;
  }
  const deadline = Date.now() + LOADING_WAIT_MS;
  for (;;) {
    if (tab.url) {
      if (isAppPageUrl(tab.url)) return tab;
      break;
    }
    if (tab.discarded || tab.frozen) return tab;
    if (await probeAppTab(tab.id)) return tab;
    if (tab.status !== "loading" || Date.now() >= deadline) break;
    await delay(LOADING_RETRY_MS);
    tab = await chrome.tabs.get(storedId).catch(() => null);
    if (!tab) {
      await forgetAppTab(storedId);
      return null;
    }
  }
  await forgetAppTab(storedId);
  return null;
}

async function focusTab(tab) {
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  if (tab.windowId !== undefined) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
}

async function focusOrOpenAppTab() {
  const existing = await findAppTab();
  if (existing) {
    await focusTab(existing);
    return existing;
  }
  const tab = await chrome.tabs.create({ url: appUrl() });
  await rememberAppTab(tab?.id);
  return tab;
}

async function loadState() {
  const stored = await chrome.storage.local.get(STATE_KEY).catch(() => ({}));
  const state = {
    unreadTalk: 0, unreadSquare: 0, loggedIn: false, syncStopped: false,
    ...(stored?.[STATE_KEY] ?? {}),
  };
  // Pre-split stored state only had a summed `unread`; its breakdown
  // is unknown, so keep it visible as Talk until the app tab reports
  // the split counts (popup-state asks the tab first when open).
  if (state.unreadTalk === 0 && state.unreadSquare === 0 && state.unread) {
    state.unreadTalk = Number(state.unread) || 0;
  }
  state.unread = state.unreadTalk + state.unreadSquare;
  return state;
}

const ICON_NORMAL = { 16: "icons/icon16.png", 48: "icons/icon48.png", 128: "icons/icon128.png" };
const ICON_GRAY = { 16: "icons/icon16-gray.png", 48: "icons/icon48-gray.png", 128: "icons/icon128-gray.png" };

async function saveState(patch) {
  const next = { ...(await loadState()), ...patch };
  next.unread = (next.unreadTalk || 0) + (next.unreadSquare || 0);
  await chrome.storage.local.set({ [STATE_KEY]: next }).catch(() => {});
  await setBadge(
    next.loggedIn ? next.unreadTalk || 0 : 0,
    next.loggedIn ? next.unreadSquare || 0 : 0,
  );
  // Gray icon while sync is stopped or logged out; badge stays as-is.
  const gray = next.syncStopped || !next.loggedIn;
  await chrome.action.setIcon({ path: gray ? ICON_GRAY : ICON_NORMAL }).catch(() => {});
  return next;
}

/** Fresh state from the app tab when open; last reported otherwise. */
async function currentState() {
  const tab = await findAppTab();
  if (tab) {
    const fresh = await chrome.tabs
      .sendMessage(tab.id, { type: "linejs-app:get-state" })
      .catch(() => null);
    if (fresh?.ok) {
      const saved = await saveState(fresh.state);
      return { ...saved, appTabOpen: true };
    }
  }
  return { ...(await loadState()), appTabOpen: Boolean(tab) };
}

async function popupAction(action) {
  if (action === "stop" || action === "resume") {
    const syncStopped = action === "stop";
    await saveState({ syncStopped });
    const tab = await findAppTab();
    if (tab) {
      await chrome.tabs
        .sendMessage(tab.id, { type: "linejs-app:action", action })
        .catch(() => {});
    }
    // No app tab: the flag persists and the app applies it on launch.
    return { ok: true, state: await currentState() };
  }
  const hash = action === "settings" ? "#/settings/basic"
    : action === "square" ? "#/squares" : "#/chats";
  const existing = await findAppTab();
  if (existing) {
    await focusTab(existing);
    const delivered = await chrome.tabs
      .sendMessage(existing.id, { type: "linejs-app:action", action, hash })
      .then(() => true)
      .catch(() => false);
    if (delivered) return { ok: true, state: await currentState() };
    // The tab navigated away between verification and delivery: fall
    // through and open a fresh app tab instead of leaving the user on
    // the other site.
    await forgetAppTab(existing.id);
  }
  // New tab: carry the action in the query so the app runs it on load
  // (logout needs the backend; talk/settings/login are navigation).
  const url = `${appUrl()}?popupAction=${encodeURIComponent(action)}${hash}`;
  const tab = await chrome.tabs.create({ url });
  await rememberAppTab(tab?.id);
  return { ok: true, state: await currentState() };
}

// Talk / Square （オープンチャット) unread are never summed for
// display. The action badge is one short string: both sides unread
// shows "talk/square" (each capped at 99), one side shows its count,
// and the tooltip + popup carry the exact breakdown. Mirrors
// unreadBadgeText / unreadTooltip in src/ui/unread.ts.
async function setBadge(talk, square) {
  const t = Number(talk) || 0;
  const q = Number(square) || 0;
  const text = t > 0 && q > 0
    ? `${Math.min(t, 99)}/${Math.min(q, 99)}`
    : t > 0 || q > 0
      ? String(Math.min(t > 0 ? t : q, 999))
      : "";
  await chrome.action.setBadgeBackgroundColor({ color: "#06c755" });
  await chrome.action.setBadgeText({ text });
  const title = t === 0 && q === 0
    ? "LINE (linejs)"
    : `LINE (linejs)\nトーク未読 ${t}件 / オープンチャット未読 ${q}件`;
  await chrome.action.setTitle?.({ title })?.catch(() => {});
}

async function notify({ id, title, message, iconUrl, source }) {
  const notificationId = id ?? `linejs-app:${Date.now()}`;
  await chrome.notifications.create(notificationId, {
    type: "basic",
    iconUrl: iconUrl ?? chrome.runtime.getURL("icons/icon128.png"),
    title: title ?? "LINE",
    message: message ?? "",
    // Talk vs オープンチャット origin, shown under the message.
    ...(source === "talk" || source === "square"
      ? { contextMessage: source === "square" ? "オープンチャット" : "トーク" }
      : {}),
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
      // Split counts; legacy { count } is shown as Talk only.
      await setBadge(message.talk ?? message.count ?? 0, message.square ?? 0);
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
    case "linejs-app:state": {
      const state = await saveState({
        unreadTalk: Number(message.unreadTalk ?? message.unread) || 0,
        unreadSquare: Number(message.unreadSquare) || 0,
        loggedIn: Boolean(message.loggedIn),
        syncStopped: Boolean(message.syncStopped),
      });
      return { ok: true, state };
    }
    case "linejs-app:popup-state":
      return { ok: true, state: await currentState() };
    case "linejs-app:popup-action":
      return popupAction(message.action);
    case "linejs-app:open-app":
    case "linejs-app:open-panel": // pre-v0.8.2 name, kept as an alias
      await focusOrOpenAppTab();
      return { ok: true };
    default:
      return { ok: false, error: `unknown message type: ${message?.type}` };
  }
}

// Icon click shows popup.html (action.default_popup); onClicked does
// not fire while a popup is set. Kept as a fallback if the popup is
// ever removed from the manifest.
chrome.action.onClicked.addListener(() =>
  focusOrOpenAppTab().catch((e) => console.error("[linejs-app] open app tab failed:", e)),
);

chrome.notifications.onClicked.addListener((notificationId) => {
  chrome.notifications.clear(notificationId).catch(() => {});
  return focusOrOpenAppTab().catch((e) =>
    console.error("[linejs-app] focus app tab failed:", e),
  );
});

chrome.tabs.onRemoved.addListener((tabId) => forgetAppTab(tabId));

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  // Remember the app page's tab so the action button and notification
  // clicks can focus it instead of opening a duplicate. A sender URL
  // that is not the app page (e.g. a future content script in a web
  // tab) must not overwrite the tracked tab.
  if (sender.tab?.id !== undefined &&
      (sender.url === undefined || isAppPageUrl(sender.url))) {
    void rememberAppTab(sender.tab.id);
  }
  handleMessage(message).then(
    (result) => sendResponse(result),
    (e) => sendResponse({ ok: false, error: String(e?.message ?? e) }),
  );
  return true; // async sendResponse
});
