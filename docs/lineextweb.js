// lineextweb.js — linejs-app web extension client.
//
// A web extension is a web page (.html) that loads this script and
// declares its manifest:
//
//   <script src="https://piloking.github.io/linejs-app/lineextweb.js"></script>
//   <script>
//     lineext.init({
//       manifestVersion: 1,
//       id: "my-web-ext",
//       name: "My Web Extension",
//       version: "1.0.0",
//       scopes: ["talk.read", "ui.panel", "ui.button"],
//       ui: {
//         panel: { title: "My Panel", width: 360, height: 480 },
//         buttons: [{ id: "open", location: "chatMenu", label: "開く" }],
//       },
//     }).then(() => lineext.talk.listChats());
//   </script>
//
// The page is installed from linejs-app (設定 > 拡張機能 > URLから
// インストール): linejs-app loads the page in an iframe, collects
// the manifest presented here, and after the user approves the
// scopes it keeps the page resident like a normal extension —
// hidden iframe, shown as the panel when ui.panel is declared,
// buttons/customTabs rendered by the host. init() resolves once
// linejs-app connects (MessagePort); the same lineext.* API as zip
// extensions is then available. Opened standalone (not installed /
// not embedded by linejs-app), init() never resolves.
//
// Specification: docs/WEB-EXTENSIONS.md
// Types: types/lineext.d.ts (LineExt.WebManifest / LineExt.InitOptions)

(() => {
  "use strict";

  // Loading the script twice must not reset an in-flight init.
  if (globalThis.lineext && globalThis.lineext.__webClient) return;

  // Origins allowed to act as the linejs-app host. Without this, any
  // site embedding the page could pose as the host and harvest API
  // call contents. Extra origins (self-hosted linejs-app, bookmarklet
  // host page, dev) can be added via init(manifest, { hostOrigins }).
  const DEFAULT_HOST_ORIGINS = [
    "https://piloking.github.io",
    "chrome-extension://fhfgppnobeaaphipihfaaibnhhijcnpf",
  ];
  const isLocalOrigin = (origin) =>
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

  // ------------------------------------------------------------ state --
  let port = null;
  let nextId = 1;
  const pending = new Map();      // call id -> {resolve, reject}
  const queued = [];              // wire messages waiting for the port
  const eventHandlers = new Map();
  const hookHandlers = new Map();
  let initInfo = null;            // {manifest, options} from the host
  const readyWaiters = [];        // {resolve, reject}

  let initState = null; // {manifestKey, manifest, hostOrigins, promise, ...}
  let failure = null;   // Error once init has failed for good
  let hostOrigin = null; // verified linejs-app parent origin

  function send(msg) {
    if (port) port.postMessage(msg);
    else if (!failure) queued.push(msg);
    // After a failed init there is nowhere to send; calls are
    // rejected in call() and hook registrations never fire.
  }

  function call(method, params) {
    if (failure) return Promise.reject(failure);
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

  function failInit(error) {
    if (!initState || initState.settled) return;
    initState.settled = true;
    failure = error;
    queued.length = 0;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    for (const waiter of readyWaiters.splice(0)) waiter.reject(error);
    initState.reject(error);
  }

  // ------------------------------------------------------------- init --
  function stableKey(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(stableKey).join(",") + "]";
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableKey(value[k])).join(",") + "}";
  }

  // Shallow client-side check so authoring mistakes surface at once;
  // the host validates strictly and rejects the connection (init
  // rejects) on anything else.
  function validateManifest(manifest) {
    const errors = [];
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      return ["manifest はオブジェクトである必要があります"];
    }
    if (manifest.manifestVersion !== 1) errors.push("manifestVersion は 1 である必要があります");
    if (typeof manifest.id !== "string" || !manifest.id) errors.push("id が必要です");
    if (typeof manifest.name !== "string" || !manifest.name) errors.push("name が必要です");
    if (typeof manifest.version !== "string" || !manifest.version) errors.push("version が必要です");
    if (!Array.isArray(manifest.scopes)) errors.push("scopes は配列である必要があります");
    if (manifest.main !== undefined) {
      errors.push("main はウェブ版では使えません（ページ自体がエントリです）");
    }
    const panel = manifest.ui && manifest.ui.panel;
    if (panel && panel.entry !== undefined) {
      errors.push("ui.panel.entry はウェブ版では使えません（ページ自体がパネルです）");
    }
    return errors;
  }

  let manifestPresented = false;
  function presentManifest() {
    // Once per document: host-ready can arrive more than once
    // (hello reply + iframe load), and a second presentation would
    // look like a page reload to the host.
    if (manifestPresented) return;
    if (!initState || initState.settled || port || !hostOrigin) return;
    manifestPresented = true;
    window.parent.postMessage(
      { kind: "lineext-web:manifest", manifest: initState.manifest },
      hostOrigin,
    );
  }

  // Host handshake. The host announces itself (host-ready) after
  // loading this page in its iframe; only then is the manifest
  // presented, and only to a verified host origin. Connect/rejected
  // are likewise accepted only from that parent + origin.
  window.addEventListener("message", (event) => {
    if (window.parent === window || event.source !== window.parent) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "lineext-web:host-ready") {
      const allowed = DEFAULT_HOST_ORIGINS.includes(event.origin) ||
        isLocalOrigin(event.origin) ||
        (initState && initState.hostOrigins.includes(event.origin));
      if (!allowed) return;
      hostOrigin = event.origin;
      presentManifest();
    } else if (msg.kind === "lineext-web:connect") {
      if (!hostOrigin || event.origin !== hostOrigin || port) return;
      const transferred = event.ports && event.ports[0];
      if (!transferred) {
        failInit(new Error("ホストからMessagePortが渡されませんでした"));
        return;
      }
      acceptPort(transferred);
    } else if (msg.kind === "lineext-web:rejected") {
      if (!hostOrigin || event.origin !== hostOrigin) return;
      failInit(new Error(
        typeof msg.error === "string" && msg.error
          ? msg.error
          : "linejs-app に接続できませんでした",
      ));
    }
  });

  function init(manifest, options) {
    const manifestKey = stableKey(manifest);
    if (initState) {
      // One init per page: the same manifest returns the same promise,
      // a different one is rejected.
      if (initState.manifestKey === manifestKey) return initState.promise;
      return Promise.reject(new Error(
        "lineext.init は1ページに1回だけ呼べます（異なるmanifestでの再呼び出し）",
      ));
    }
    const state = {
      manifestKey,
      manifest,
      hostOrigins: (options && options.hostOrigins) || [],
      settled: false,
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
      failInit(new Error("manifest が不正です:\n- " + errors.join("\n- ")));
      return state.promise;
    }
    if (window.parent === window) {
      // Standalone: not installed in linejs-app. Never resolves
      // (there is no host to approve or connect); the page can show
      // its own "install from linejs-app" guidance.
      return state.promise;
    }
    if (hostOrigin) {
      // Host announced itself before init() was called, but its
      // origin was checked without init options; re-check with them.
      const allowed = DEFAULT_HOST_ORIGINS.includes(hostOrigin) ||
        isLocalOrigin(hostOrigin) || state.hostOrigins.includes(hostOrigin);
      if (!allowed) hostOrigin = null;
    }
    presentManifest();
    if (!hostOrigin) {
      // Ask the parent to announce itself. The manifest itself is
      // only sent after the host origin is verified above.
      window.parent.postMessage({ kind: "lineext-web:hello" }, "*");
    }
    return state.promise;
  }

  // -------------------------------------------------------------- api --
  // Same surface as the zip-extension guest SDK (src/extensions/sdk.ts),
  // including ui.openPanel / setTheme / addTab. Only assets.getDataUrl
  // has no package to read from and always rejects.
  const api = {
    init,
    get manifest() { return initInfo && initInfo.manifest; },
    get options() { return (initInfo && initInfo.options) || {}; },
    ready() {
      if (initInfo) return Promise.resolve(initInfo);
      if (failure) return Promise.reject(failure);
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
      // Theme font (ui.themeImages): woff2/woff/ttf/otf Blob up to
      // 10MB; independent element of the extension theme data,
      // effective only while the extension theme is displayed.
      setThemeFont: (blob, options) => call("ui.setThemeFont", { blob, name: options?.name, mode: options?.mode }),
      getThemeFont: () => call("ui.getThemeFont", {}),
      clearThemeFont: (options) => call("ui.clearThemeFont", { mode: options?.mode }),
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
      // Host-side API proxy: token stays in the host, destinations
      // allowlisted (w.line.me/poll/ajax/*, square-api.line.me
      // /smw/*, /sm/api/*, /smsm/*). options: {liffId?, scopes?,
      // context?: {chatMid?, squareChatMid?, squareMid?}, url,
      // method?, headers?, body?} -> {status, ok, headers, bodyText}
      fetch: (options) => call("liff.fetch", options || {}),
    },
  };
  Object.defineProperty(api, "__webClient", { value: true });
  globalThis.lineext = api;
})();
