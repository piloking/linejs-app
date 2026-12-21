// lineextweb.js — linejs-app extension API client for external web pages.
//
// Usage:
//   <script src="https://piloking.github.io/linejs-app/lineextweb.js"></script>
//   <script>
//     lineext.init({
//       manifestVersion: 1,
//       id: "my-web-ext",
//       name: "My Web Extension",
//       version: "1.0.0",
//       scopes: ["talk.read", "talk.events"],
//     }).then(() => lineext.talk.listChats());
//   </script>
//
// init() embeds the linejs-app host page (host.html next to this script,
// or options.hostUrl) in a hidden iframe. The host shows an approval
// dialog (caller origin, extension name, scopes) in a full-screen
// overlay; on approval it transfers a MessagePort and this client
// exposes the same API as the zip-extension guest SDK. On denial the
// iframe is removed and the init promise is left unsettled. Every
// other failure (invalid manifest, host load failure, timeout, host
// error) also removes the iframe — a client-side manifest error is
// detected before embedding, so no iframe is created at all — and
// rejects the init promise. A useless iframe is never left behind.
// (src/extensions/sdk.ts) over that port. Unlike the guest SDK, this
// client does not remove fetch/XMLHttpRequest/etc. from the page.
//
// Specification: docs/WEB-EXTENSIONS.md
// Types: types/lineext.d.ts (LineExt.WebManifest / LineExt.InitOptions)

(() => {
  "use strict";

  // Loading the script twice must not reset an in-flight init.
  if (globalThis.lineext && globalThis.lineext.__webClient) return;

  const DEFAULT_HOST_URL =
    "https://piloking.github.io/linejs-app/host.html";
  // Overall init budget (host load + approval dialog + possible login).
  const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
  // The host page must announce itself well before that; if it does not,
  // it failed to load (404, CSP frame-src, network) and waiting for an
  // approval that can never appear is pointless.
  const READY_TIMEOUT_MS = 30 * 1000;

  // Scopes / manifest fields that only make sense inside the linejs-app
  // UI and are not available to web extensions.
  const UNSUPPORTED_SCOPES = [
    "ui.panel", "ui.button", "ui.customTab",
    "ui.theme", "ui.tabs", "ui.render",
  ];

  // Captured at load time: document.currentScript is only set while
  // this script executes.
  const scriptSrc = (() => {
    try {
      if (document.currentScript && document.currentScript.src) {
        return document.currentScript.src;
      }
      // Dynamically inserted / module-loaded: find our own tag.
      const tags = document.querySelectorAll('script[src*="lineextweb.js"]');
      for (const tag of tags) {
        if (/\/lineextweb\.js(?:[?#]|$)/.test(tag.src)) return tag.src;
      }
    } catch { /* fall through to the default */ }
    return null;
  })();

  function defaultHostUrl() {
    if (scriptSrc) {
      try {
        return new URL("host.html", scriptSrc).href;
      } catch { /* fall through */ }
    }
    return DEFAULT_HOST_URL;
  }

  // ------------------------------------------------------------ state --
  let port = null;
  let nextId = 1;
  const pending = new Map();      // call id -> {resolve, reject}
  const queued = [];              // wire messages waiting for the port
  const eventHandlers = new Map();
  const hookHandlers = new Map();
  let initInfo = null;            // {manifest, options} from the host
  const readyWaiters = [];        // {resolve, reject}

  let initState = null; // {manifestKey, promise, resolve, reject, ...}
  let failure = null;   // Error once init has failed for good
  let denied = false;   // user denied approval: iframe removed, the
                        // init promise (and queued calls) never settle

  function send(msg) {
    if (port) port.postMessage(msg);
    else if (!failure && !denied) queued.push(msg);
    // After a failed init there is nowhere to send; calls are rejected
    // in call() and hook registrations simply never fire. After a
    // denial everything simply never settles.
  }

  function call(method, params) {
    if (failure) return Promise.reject(failure);
    if (denied) return new Promise(() => {});
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ kind: "call", id, method, params });
    });
  }

  function onPortMessage(event) {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "init") {
      initInfo = msg;
      for (const waiter of readyWaiters.splice(0)) waiter.resolve(msg);
      if (initState && !initState.settled) {
        initState.settled = true;
        clearInitTimers(initState);
        initState.resolve(msg);
      }
    } else if (msg.kind === "result") {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.value);
      else entry.reject(new Error(msg.error || "host API error"));
    } else if (msg.kind === "event") {
      for (const fn of eventHandlers.get(msg.type) ?? []) {
        try { fn(msg.payload); } catch (e) { console.error("[lineext] event handler error", e); }
      }
    } else if (msg.kind === "hook") {
      const fn = hookHandlers.get(msg.name);
      Promise.resolve()
        .then(() => (fn ? fn(msg.payload) : undefined))
        .then(
          (value) => send({ kind: "hook-result", id: msg.id, value }),
          (error) => send({ kind: "hook-result", id: msg.id, error: String(error && error.message || error) }),
        );
    }
  }

  function acceptPort(p) {
    if (port) return;
    port = p;
    port.onmessage = onPortMessage;
    if (port.start) port.start();
    for (const msg of queued.splice(0)) port.postMessage(msg);
    port.postMessage({ kind: "guest-ready" });
  }

  // ------------------------------------------------------------- init --
  function stableKey(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(stableKey).join(",") + "]";
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableKey(value[k])).join(",") + "}";
  }

  function validateManifest(manifest) {
    const errors = [];
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      return ["manifest はオブジェクトである必要があります"];
    }
    if (manifest.manifestVersion !== 1) errors.push("manifestVersion は 1 である必要があります");
    if (typeof manifest.id !== "string" || !manifest.id) errors.push("id が必要です");
    if (typeof manifest.name !== "string" || !manifest.name) errors.push("name が必要です");
    if (typeof manifest.version !== "string" || !manifest.version) errors.push("version が必要です");
    if (!Array.isArray(manifest.scopes)) {
      errors.push("scopes は配列である必要があります");
    } else {
      for (const scope of manifest.scopes) {
        if (UNSUPPORTED_SCOPES.includes(scope)) {
          errors.push(`スコープ ${scope} はウェブ版では使えません`);
        }
      }
    }
    if (manifest.main !== undefined) errors.push("main はウェブ版では使えません");
    if (manifest.icon !== undefined) errors.push("icon はウェブ版では使えません");
    const ui = manifest.ui;
    if (ui && typeof ui === "object") {
      if (ui.panel !== undefined) errors.push("ui.panel はウェブ版では使えません");
      if (ui.buttons !== undefined) errors.push("ui.buttons はウェブ版では使えません");
      if (ui.customTabs !== undefined) errors.push("ui.customTabs はウェブ版では使えません");
    }
    return errors;
  }

  function setOverlay(iframe, visible) {
    const style = iframe.style;
    style.position = "fixed";
    style.left = "0";
    style.top = "0";
    style.border = "0";
    style.margin = "0";
    style.padding = "0";
    style.background = "transparent";
    if (visible) {
      style.right = "0";
      style.bottom = "0";
      style.width = "100%";
      style.height = "100%";
      style.visibility = "visible";
      style.pointerEvents = "auto";
      style.zIndex = "2147483647";
    } else {
      // Hidden but alive: 0 size, not display:none, so the host page
      // keeps running (events, connection) while invisible.
      style.right = "auto";
      style.bottom = "auto";
      style.width = "0";
      style.height = "0";
      style.visibility = "hidden";
      style.pointerEvents = "none";
      style.zIndex = "auto";
    }
  }

  function clearInitTimers(state) {
    if (state.readyTimer) clearTimeout(state.readyTimer);
    if (state.timeoutTimer) clearTimeout(state.timeoutTimer);
    state.readyTimer = null;
    state.timeoutTimer = null;
  }

  // Remove the host iframe and any pending mount, so no failure
  // path leaves a useless iframe (or a listener that would mount
  // one later) in the page.
  function removeIframe(state) {
    if (state.mountListener) {
      document.removeEventListener("DOMContentLoaded", state.mountListener);
      state.mountListener = null;
    }
    if (state.iframe) {
      state.iframe.remove();
      state.iframe = null;
    }
  }

  function failInit(state, error) {
    if (state.settled) return;
    state.settled = true;
    clearInitTimers(state);
    failure = error;
    window.removeEventListener("message", state.onWindowMessage);
    removeIframe(state);
    if (port) {
      // Approved and port transferred, but init never completed
      // (e.g. overall timeout): drop the port with the iframe.
      try { port.close(); } catch { /* already gone */ }
      port = null;
    }
    // Everything queued behind init fails with it.
    queued.length = 0;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    for (const waiter of readyWaiters.splice(0)) waiter.reject(error);
    state.reject(error);
  }

  // User denied the approval dialog: remove the host iframe and stop
  // there. The init promise is deliberately left unsettled (no
  // rejection for the page to observe), and queued / later API calls
  // and ready() likewise never settle.
  function denyInit(state) {
    if (state.settled) return;
    state.settled = true;
    denied = true;
    clearInitTimers(state);
    window.removeEventListener("message", state.onWindowMessage);
    removeIframe(state);
    queued.length = 0;
    pending.clear();
    readyWaiters.length = 0;
  }

  function errorFromHost(error, fallback) {
    if (typeof error === "string" && error) return new Error(error);
    if (error && typeof error.message === "string" && error.message) {
      return new Error(error.message);
    }
    return new Error(fallback);
  }

  function init(manifest, options) {
    const manifestKey = stableKey(manifest);
    if (initState) {
      // One init per page: the same manifest returns the same promise,
      // a different one is rejected (reload the page to start over,
      // including after a denial or failure).
      if (initState.manifestKey === manifestKey) return initState.promise;
      return Promise.reject(new Error(
        "lineext.init は1ページに1回だけ呼べます（異なるmanifestでの再呼び出し）",
      ));
    }

    const state = {
      manifestKey,
      settled: false,
      iframe: null,
      mountListener: null,
      readyTimer: null,
      timeoutTimer: null,
      onWindowMessage: null,
      promise: null,
      resolve: null,
      reject: null,
    };
    state.promise = new Promise((resolve, reject) => {
      state.resolve = resolve;
      state.reject = reject;
    });
    initState = state;

    const errors = validateManifest(manifest);
    if (errors.length) {
      failInit(state, new Error("manifest が不正です:\n- " + errors.join("\n- ")));
      return state.promise;
    }

    const opts = options || {};
    let hostUrl;
    try {
      hostUrl = new URL(opts.hostUrl || defaultHostUrl(), location.href).href;
    } catch {
      failInit(state, new Error(`hostUrl が不正です: ${String(opts.hostUrl)}`));
      return state.promise;
    }
    const hostOrigin = new URL(hostUrl).origin;
    const timeoutMs = opts.timeoutMs === undefined
      ? DEFAULT_TIMEOUT_MS
      : opts.timeoutMs;

    let iframe;
    try {
      iframe = document.createElement("iframe");
      state.iframe = iframe;
      iframe.title = "linejs-app";
      // Clipboard writes from the host page need this delegation.
      iframe.allow = "clipboard-write";
      setOverlay(iframe, false);
    } catch (e) {
      failInit(state, errorFromHost(e, "ホスト iframe を作成できませんでした"));
      return state.promise;
    }

    let initSent = false;
    // Load failure that surfaces as an error event (network error,
    // blocked navigation): fail at once instead of waiting out the
    // ready timeout with a useless iframe in the page. Failures
    // with no error event (404 page, CSP frame-src block) are
    // caught by the ready timeout below; both remove the iframe.
    iframe.addEventListener("error", () => {
      if (state.settled || initSent || port) return;
      failInit(state, new Error(
        `linejs-app ホスト（${hostUrl}）の読み込みに失敗しました`,
      ));
    });
    state.onWindowMessage = (event) => {
      // Only the host iframe we embedded, from the expected origin.
      if (event.source !== iframe.contentWindow) return;
      if (event.origin !== hostOrigin) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.kind === "lineext-web:ready") {
        if (initSent || state.settled) return;
        initSent = true;
        if (state.readyTimer) clearTimeout(state.readyTimer);
        state.readyTimer = null;
        iframe.contentWindow.postMessage(
          { kind: "lineext-web:init", manifest },
          hostOrigin,
        );
      } else if (msg.kind === "lineext-web:init-result") {
        if (state.settled || port) return;
        if (!msg.ok) {
          if (msg.denied) {
            denyInit(state);
            return;
          }
          failInit(state, errorFromHost(
            msg.error,
            "linejs-app への接続が承認されませんでした",
          ));
          return;
        }
        const transferred = event.ports && event.ports[0];
        if (!transferred) {
          failInit(state, new Error(
            "ホストからMessagePortが渡されませんでした",
          ));
          return;
        }
        // Approved. The init promise resolves when the host's "init"
        // wire message (manifest/options) arrives over the port; the
        // overall timeout still applies until then.
        acceptPort(transferred);
      } else if (msg.kind === "lineext-web:ui") {
        // Approval dialog, login, confirm, LIFF overlay, ...: expand
        // to a full-screen overlay while the host needs the screen.
        setOverlay(iframe, !!msg.visible);
      }
    };
    window.addEventListener("message", state.onWindowMessage);

    // Host no-response detection: the host page announces
    // "lineext-web:ready" once loaded. This applies even when the
    // overall timeout is disabled (timeoutMs: 0 / Infinity), because
    // a host that never loads can never show the approval dialog.
    const readyBudget = timeoutMs > 0 && Number.isFinite(timeoutMs)
      ? Math.min(READY_TIMEOUT_MS, timeoutMs)
      : READY_TIMEOUT_MS;
    state.readyTimer = setTimeout(() => {
      failInit(state, new Error(
        `linejs-app ホスト（${hostUrl}）から応答がありません。` +
        "ホストページの読み込み失敗、またはページのCSP（frame-src）で" +
        "ブロックされている可能性があります",
      ));
    }, readyBudget);

    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      state.timeoutTimer = setTimeout(() => {
        failInit(state, new Error(
          "lineext.init がタイムアウトしました（承認またはログインが" +
          `${timeoutMs}ms 以内に完了しませんでした）。` +
          "options.timeoutMs で延長できます（0で無期限）",
        ));
      }, timeoutMs);
    }

    const mount = () => {
      state.mountListener = null;
      if (state.settled) return;
      try {
        (document.body || document.documentElement).appendChild(iframe);
        // Set src only once mounted and all listeners are in place,
        // so a load failure is always observed and cleaned up.
        iframe.src = hostUrl;
      } catch (e) {
        failInit(state, errorFromHost(
          e, "ホスト iframe を埋め込めませんでした",
        ));
      }
    };
    if (document.body) mount();
    else {
      state.mountListener = mount;
      document.addEventListener("DOMContentLoaded", mount, { once: true });
    }

    return state.promise;
  }

  // -------------------------------------------------------------- api --
  // Same surface as the zip-extension guest SDK (src/extensions/sdk.ts).
  // Methods whose scope is unavailable on the web (ui.openPanel,
  // ui.setTheme, ui.addTab, assets.getDataUrl, ...) exist for parity
  // but the host rejects them; see docs/WEB-EXTENSIONS.md.
  const api = {
    init,
    get manifest() { return initInfo && initInfo.manifest; },
    get options() { return (initInfo && initInfo.options) || {}; },
    ready() {
      if (initInfo) return Promise.resolve(initInfo);
      if (failure) return Promise.reject(failure);
      if (denied) return new Promise(() => {});
      return new Promise((resolve, reject) => readyWaiters.push({ resolve, reject }));
    },
    on(type, handler) {
      if (!eventHandlers.has(type)) eventHandlers.set(type, []);
      eventHandlers.get(type).push(handler);
      return () => {
        const list = eventHandlers.get(type);
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    hook(name, handler) {
      hookHandlers.set(name, handler);
      send({ kind: "register-hook", name });
    },
    profile: { me: () => call("profile.me") },
    friends: {
      list: () => call("friends.list"),
      searchByMid: (mid) => call("friends.searchByMid", { mid }),
      search: (query) => call("friends.search", { query }),
    },
    talk: {
      listChats: () => call("talk.listChats"),
      listMessages: (chatMid, cursor) => call("talk.listMessages", { chatMid, cursor }),
      listMembers: (chatMid) => call("talk.listMembers", { chatMid }),
      sendText: (chatMid, text, options) => call("talk.sendText", { chatMid, text, replyToId: options && options.replyToId }),
      sendSticker: (chatMid, packageId, stickerId) => call("talk.sendSticker", { chatMid, packageId, stickerId }),
      markRead: (chatMid, messageId) => call("talk.markRead", { chatMid, messageId }),
      react: (chatMid, messageId, reaction) => call("talk.react", { chatMid, messageId, reaction }),
      unsend: (chatMid, messageId) => call("talk.unsend", { chatMid, messageId }),
      getStickerImage: (stickerId, animated) => call("talk.getStickerImage", { stickerId, animated: !!animated }),
    },
    square: {
      list: () => call("square.list"),
      listChats: () => call("square.listChats"),
      listMessages: (chatMid, cursor) => call("square.listMessages", { chatMid, cursor }),
      listMembers: (chatMid) => call("square.listMembers", { chatMid }),
      sendText: (chatMid, text) => call("square.sendText", { chatMid, text }),
      markRead: (chatMid, messageId) => call("square.markRead", { chatMid, messageId }),
      react: (chatMid, messageId, reaction) => call("square.react", { chatMid, messageId, reaction }),
      unsend: (chatMid, messageId) => call("square.unsend", { chatMid, messageId }),
    },
    note: {
      list: (scope) => call("note.list", { scope }),
      get: (scope, postId) => call("note.get", { scope, postId }),
      create: (scope, input) => call("note.create", { scope, input }),
      update: (scope, postId, input) => call("note.update", { scope, postId, input }),
      delete: (scope, postId) => call("note.delete", { scope, postId }),
      createComment: (scope, postId, text) => call("note.createComment", { scope, postId, text }),
      like: (scope, postId) => call("note.like", { scope, postId }),
      unlike: (scope, postId) => call("note.unlike", { scope, postId }),
    },
    storage: {
      get: (key) => call("storage.get", { key }),
      set: (key, value) => call("storage.set", { key, value }),
      delete: (key) => call("storage.delete", { key }),
      keys: () => call("storage.keys"),
    },
    optionsApi: {
      getAll: () => call("options.getAll"),
      set: (key, value) => call("options.set", { key, value }),
    },
    ui: {
      toast: (text) => call("ui.toast", { text }),
      confirm: (input) => call("ui.confirm", input),
      openPanel: () => call("ui.openPanel"),
      closePanel: () => call("ui.closePanel"),
      setTheme: (variables) => call("ui.setTheme", { variables }),
      clearTheme: () => call("ui.clearTheme"),
      setTabsVisibility: (visibility) => call("ui.setTabsVisibility", { visibility }),
      addTab: (tab) => call("ui.addTab", { tab }),
      removeTab: (tabId) => call("ui.removeTab", { tabId }),
      setTabBadge: (tabId, count) => call("ui.setTabBadge", { tabId, count }),
    },
    clipboard: {
      writeText: (text) => call("clipboard.writeText", { text }),
      writeImage: (mime, dataBase64) => call("clipboard.writeImage", { mime, dataBase64 }),
    },
    network: {
      fetch: (url, init) => call("network.fetch", { url, init }),
    },
    notifications: {
      show: (title, body) => call("notifications.show", { title, body }),
    },
    assets: {
      getDataUrl: (path) => call("assets.getDataUrl", { path }),
    },
    debug: {
      getRaw: (target) => call("debug.getRaw", { target }),
      getLogs: (limit) => call("debug.getLogs", { limit }),
    },
    liff: {
      requestToken: (options) => call("liff.requestToken", options || {}),
      open: (options) => call("liff.open", options || {}),
    },
  };
  Object.defineProperty(api, "__webClient", { value: true });
  globalThis.lineext = api;
})();
