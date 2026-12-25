// Guest SDK source, injected before extension code in both the sandbox
// iframe (panel) and the Worker. Defines globalThis.lineext.
//
// The host transfers a MessagePort via postMessage({kind:"init-port"}),
// but only after this SDK announces {kind:"guest-listening"} to the
// parent window (see below). Calls/hooks/events registered before the
// port arrives are queued.

export const SDK_SOURCE = `
(() => {
  "use strict";
  // Extensions must not bypass the network scope: direct network APIs are
  // removed; use lineext.network.fetch (host-proxied, allowlisted hosts).
  try { globalThis.fetch = undefined; } catch {}
  try { globalThis.XMLHttpRequest = undefined; } catch {}
  try { globalThis.WebSocket = undefined; } catch {}
  try { globalThis.EventSource = undefined; } catch {}
  try { globalThis.importScripts = undefined; } catch {}

  let port = null;
  let nextId = 1;
  const pending = new Map();
  const queued = [];
  const eventHandlers = new Map();
  const hookHandlers = new Map();
  let initInfo = null;
  const readyWaiters = [];

  function send(msg) {
    if (port) port.postMessage(msg);
    else queued.push(msg);
  }
  function call(method, params) {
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
      for (const fn of readyWaiters.splice(0)) fn(msg);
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
  globalThis.addEventListener("message", (event) => {
    if (event.data && event.data.kind === "init-port" && event.ports && event.ports[0]) {
      acceptPort(event.ports[0]);
    }
  });
  // Announce that the init-port listener above is registered; the host
  // sends the port only in response to this. It must not use the iframe
  // load event instead: in the extension sandbox route the sandbox page
  // posts "sandbox-ready" while it is still parsing (before its load
  // event), so the host would mistake the sandbox page's own load for
  // the guest document load, post the port to the sandbox document
  // (which has no init-port listener), and lose it. Window contexts
  // only: in a Worker there is no parent (the host posts init-port
  // directly to the worker, whose message queue holds it until this
  // listener exists).
  try {
    if (globalThis.parent && globalThis.parent !== globalThis) {
      globalThis.parent.postMessage({ kind: "guest-listening" }, "*");
    }
  } catch {}

  const api = (method) => (params) => call(method, params);
  globalThis.lineext = {
    get manifest() { return initInfo && initInfo.manifest; },
    get options() { return (initInfo && initInfo.options) || {}; },
    ready() {
      if (initInfo) return Promise.resolve(initInfo);
      return new Promise((resolve) => readyWaiters.push(resolve));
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
      // scope: {kind:"group",chatMid} | {kind:"square",chatMid,squareMid}
      // Square notes belong to the Square (squareMid = home); chatMid
      // is the squareChatMid context. squareMid is required.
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
      // CSS variables (ui.theme): part of the host-held extension
      // theme data; effective only while the extension theme is
      // displayed (light/standard and dark/black are host-owned
      // and never affected).
      setTheme: (variables) => call("ui.setTheme", { variables }),
      clearTheme: () => call("ui.clearTheme"),
      // Theme images (ui.themeImages scope): apply an official
      // theme zip (theme.json + images/*.png) as a Blob, or set
      // individual image slots ({slot: Blob}, PNG only; merged into
      // the extension theme data). clearThemeImages removes the
      // zip-derived colors + images (and resets compatIcons).
      // Resolves {name, slots, variables, compatIcons, compatSlots}.
      // The only target is the single host-held extension theme
      // data; there is no mode selection. options.mode is passed
      // through as-is and validated by the host: omitted or
      // "extension" is accepted, "light" / "dark" is an error.
      // options.compatIcons (boolean, default false) allows compat
      // icon reuse for slots the theme lacks: VOOM -> open chats,
      // wallet -> settings, invite/contacts -> add friend.
      // compatSlots lists the slots actually filled that way.
      // setThemeCompatIcons(compatIcons) changes the setting,
      // reconverting the saved zip if any (without a zip it only
      // stores the value); resolves {compatIcons, slots, compatSlots}.
      applyThemeZip: (blob, options) => call("ui.applyThemeZip", { blob, mode: options?.mode, compatIcons: options?.compatIcons }),
      setThemeCompatIcons: (compatIcons) => call("ui.setThemeCompatIcons", { compatIcons }),
      setThemeImages: (images, options) => call("ui.setThemeImages", { images, mode: options?.mode }),
      clearThemeImages: (options) => call("ui.clearThemeImages", { mode: options?.mode }),
      // Theme font (ui.themeImages scope, same as theme images: a
      // binary applied to the same host-held extension theme data).
      // setThemeFont(blob, {name?}) accepts woff2/woff/ttf/otf up
      // to 10MB, verified by magic bytes host-side; resolves
      // {name, format, size}. The font is an independent element:
      // applyThemeZip / clearThemeImages / clearTheme / clearIcons
      // keep it; only clearThemeFont (or the settings clear)
      // removes it. Effective only while the extension theme is
      // displayed. getThemeFont() resolves {name, format, size}
      // or null (the font bytes are not returned).
      setThemeFont: (blob, options) => call("ui.setThemeFont", { blob, name: options?.name, mode: options?.mode }),
      getThemeFont: () => call("ui.getThemeFont", {}),
      clearThemeFont: (options) => call("ui.clearThemeFont", { mode: options?.mode }),
      // Nav icon replacement (ui.theme): {friends|chats|squares|addFriend|settings: {off, on?}} data URLs.
      // Part of the extension theme data; effective only while the
      // extension theme is displayed.
      setIcons: (icons) => call("ui.setIcons", { icons }),
      clearIcons: () => call("ui.clearIcons"),
      setTabsVisibility: (visibility) => call("ui.setTabsVisibility", { visibility }),
      // Custom tab (ui.customTab scope): {id, label, iconUrl?(https)}.
      // Clicks arrive as "tab.clicked" events; a declared panel opens too.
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
      // Raw thrift struct (debug.raw scope). target: {kind:"message",chatMid,messageId,square?}
      // | {kind:"user",mid} | {kind:"profile"} | {kind:"chat"|"group",chatMid}
      // | {kind:"square",squareMid} | {kind:"squareChat",squareChatMid}
      getRaw: (target) => call("debug.getRaw", { target }),
      // Masked log entries (debug.logs scope); live entries arrive as
      // "log.entry" events via lineext.on("log.entry", handler).
      getLogs: (limit) => call("debug.getLogs", { limit }),
    },
    liff: {
      // Request a LIFF token (liff.token scope). liffId/scopes must be
      // within the manifest liff.apps declaration; a runtime approval
      // dialog is shown. options: {liffId?, scopes?, context?: {chatMid?,
      // squareChatMid?}, includeContextToken?}
      // Resolves {liffId, accessToken, idToken?, scopes, context, ...}
      // where context is LIFF SDK getContext()-shaped JSON.
      requestToken: (options) => call("liff.requestToken", options || {}),
      // Show the LIFF page in the host overlay (liff.token scope,
      // same declaration + per-id approval). Display must not happen
      // in a panel-nested iframe: the panel sandbox lacks
      // allow-same-origin, so the nested page gets an opaque origin
      // and its JS dies on storage/cookie access. The host overlay
      // issues its own token; none is returned here.
      // options: {liffId?, scopes?, context?: {chatMid?, squareChatMid?}}
      // Resolves {liffId, opened: true}.
      open: (options) => call("liff.open", options || {}),
      // Host-side API proxy (liff.token scope, same declaration +
      // per-id approval): the host issues the token, attaches it,
      // and relays to an allowlisted LINE API destination only
      // (https://w.line.me/poll/ajax/*,
      // https://square-api.line.me/smw/*, /sm/api/*, /smsm/*).
      // The token is never returned. Credential headers in
      // options.headers are stripped by the host.
      // options: {liffId?, scopes?, context?: {chatMid?,
      // squareChatMid?, squareMid?}, url, method?, headers?, body?}
      // Resolves {status, ok, headers, bodyText}.
      fetch: (options) => call("liff.fetch", options || {}),
    },
  };
})();
`;
