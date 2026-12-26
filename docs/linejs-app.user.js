// ==UserScript==
// @name        linejs-app
// @namespace   https://piloking.github.io/linejs-app/
// @version     0.9.55
// @description LINE Chrome拡張UIのPreact再実装。legy-jpの/snを開くと自動起動します。
// @match       https://legy-jp.line-apps.com/sn
// @run-at      document-end
// @grant       GM_xmlhttpRequest
// @sandbox     raw
// @inject-into page
// @connect     obs.line-apps.com
// @connect     obs-jp.line-apps.com
// @connect     obs.line-scdn.net
// @connect     dl.shop.line.naver.jp
// @connect     piloking.github.io
// @connect     stickershop.line-scdn.net
// @connect     profile.line-scdn.net
// @connect     w.line.me
// @connect     square-api.line.me
// @connect     api.line.me
// @connect     access.line.me
// @connect     legy-jp.line-apps.com
// @connect     legy.line-apps.com
// @connect     legy-backup.line-apps.com
// @connect     gf.line.naver.jp
// @connect     *
// @updateURL   https://piloking.github.io/linejs-app/linejs-app.meta.js
// @downloadURL https://piloking.github.io/linejs-app/linejs-app.user.js
// ==/UserScript==

(() => {
  "use strict";
  // Already running (e.g. started from the bookmarklet): injecting the
  // bundle again would toggle it off, so do nothing. There is no
  // restore button; disable the userscript and reload to restore.
  if (window.__linePreactBookmarklet) return;
  // GM bridge for the bundle, which grabs and deletes both globals as
  // soon as it starts. Without GM_xmlhttpRequest (manager without GM
  // support) the bridge is left unset and the bundle degrades to
  // bookmarklet-equivalent behaviour instead of failing here.
  if (typeof GM_xmlhttpRequest === "function") {
    window.__linejsGmFetch = (details) => GM_xmlhttpRequest(details);
  }
  window.__linejsGmInfo = { scriptHandler: (typeof GM_info !== "undefined" && GM_info && GM_info.scriptHandler) || null };
  const u = "https://piloking.github.io/linejs-app/linejs-app.js";
  const s = document.createElement("script");
  // Force UTF-8: a classic script otherwise inherits the host error
  // page's encoding (no charset -> mojibake for Japanese strings).
  s.charset = "utf-8";
  // Cache-bust so the fixed-name URL never serves a stale bundle.
  s.src = u + (u.includes("?") ? "&" : "?") + "t=" + Date.now();
  s.onload = () => s.remove();
  s.onerror = () => {
    s.remove();
    alert("linejs-app の読み込みに失敗しました（詳細は取得できません。配信URLとHTTPSを確認してください）");
  };
  (document.head || document.documentElement).appendChild(s);
})();
