// LIFF native bridge injected into the LIFF endpoint iframe (MAIN world,
// document_start) by the extension build only. Also appends an OS
// token plus " Line/26.20.0 LIFF" to navigator.userAgent before the
// SDK loads: isInClient/getLineVersion are UA判定 (LIFF-SDK.md §7)
// and stay false/null on a plain Chrome UA even with hash tokens.
// The OS token comes from the liff-ua-<device>.js file registered
// just before this script (device setting alignment, see
// src/ui/Liff.tsx); it matters because LIFF apps branch on it:
// w.line.me poll treats a UA without ios/iphone/ipad/ipod/android
// as desktop and takes the dtLogin/token code-exchange path
// (chatId from query) instead of the in-client path, and getOS()
// stays "web" — observed on a real device as poll fetching
// /poll/dtLogin/token and showing "Only members of the group..."
// despite a valid hash-token launch. With a mobile OS token the
// page is conversely treated as mobile (iOS/Android) for layout
// and feature branching. Spoofing the UA makes the _liff bridge
// mandatory (SDK init waits for the ready event, no timeout),
// which this script provides below.
// Reproduces the window._liff surface the LIFF SDK expects
// (LIFF-SDK.md survey):
//   window._liff.postMessage(apiName, featureToken, callbackId, paramsJSON)
//   -> host answers with a same-named event, detail={callbackId,data|error}
// Calls are relayed to the parent app page via postMessage; the parent
// validates origin/source and never exposes the linejs-app session
// token or E2EE keys to this frame. fetch() calls that would send
// messages (message/v3/share, shareTargetPicker) are held for explicit
// user confirmation in the parent before they proceed.
// liff:// navigations (a LIFF app restarting itself, e.g. SquareMain
// navigating to liff://app/<own id>?feature_token=...) and line://
// navigations (e.g. line://square/createSquare?octid=...) cannot
// resolve inside the iframe, so they are intercepted below and
// relayed to the parent as {type:"liff-navigate"|"line-navigate",
// url}; the parent re-issues/re-displays LIFF launches and runs
// line:// through the app link handler (src/ui/links.ts), closing
// the overlay for in-app routes. Other navigation passes through
// untouched. This interception needs the extension bridge
// (MAIN-world injection); the web/bookmarklet forms cannot inject
// into the cross-origin LIFF iframe, so in-page line:// / liff://
// navigations are not captured there.
// One SDK API does not use _liff.postMessage at all: getAppLanguage()
// on iOS (Line >= 14.11, isInClient) synchronously calls
// window.prompt("LIFF:GET_APP_LANGUAGE") and uses the return value as
// the app language, expecting the native WebView to intercept the
// prompt (SDK bundle, e.g. square-main chunk). Unintercepted, the
// browser shows a prompt dialog (observed on
// square-api.line.me/sf/main). It is read-only, so it is answered
// below without user confirmation, with the app UI locale handed
// over by the liff-lang-<locale>.js file registered before this
// script (default "ja"). Other prompts pass through untouched.
// Audit of the remaining bridge surface: the only confirmation
// paths are message-sending fetches (below) and openWindow to an
// external http(s) page (host side); every other _liff call
// (closeWindow, scanCode/V2, unsupported calendar/iap/etc.) is
// answered or errored without a confirm, and GET_APP_LANGUAGE was
// the only read-only call falling into a dialog.
(() => {
  if (window._liff && window._liff.__linejsAppBridge) return;
  try {
    const ua = navigator.userAgent;
    // OS token set by liff-ua-<device>.js (registered before this
    // script). Read once and delete so the page cannot observe the
    // hand-off global. Unset (bridge evaluated standalone, e.g.
    // mock QA) defaults to the IOSIPAD token, matching the app's
    // default device.
    let osToken = window.__linejsAppLiffUaOs;
    try { delete window.__linejsAppLiffUaOs; } catch { /* ignore */ }
    if (typeof osToken !== "string" || !osToken) {
      osToken = "iPad; CPU OS 17_0 like Mac OS X";
    }
    if (!/Line\/\d+\.\d+\.\d+ LIFF/.test(ua)) {
      const spoofed = ua.includes(osToken)
        ? `${ua} Line/26.20.0 LIFF`
        : `${ua} (${osToken}) Line/26.20.0 LIFF`;
      Object.defineProperty(navigator, "userAgent", {
        get: () => spoofed,
        configurable: true,
      });
    }
  } catch { /* UA stays plain; isInClient remains false */ }
  // getAppLanguage prompt interception (see header). The locale
  // global is set by liff-lang-<locale>.js (registered before this
  // script); read once and delete so the page cannot observe the
  // hand-off. Unset (bridge evaluated standalone, e.g. mock QA)
  // defaults to "ja", matching the app's default UI locale.
  try {
    let appLang = window.__linejsAppLiffLang;
    try { delete window.__linejsAppLiffLang; } catch { /* ignore */ }
    if (typeof appLang !== "string" || !appLang) appLang = "ja";
    const originalPrompt = window.prompt.bind(window);
    window.prompt = (message, defaultValue) => {
      if (message === "LIFF:GET_APP_LANGUAGE") return appLang;
      return originalPrompt(message, defaultValue);
    };
  } catch { /* prompt stays native; getAppLanguage may dialog */ }
  const FEATURES = ["closeWindow", "openWindow", "scanCode", "scanCodeV2"];
  let confirmSeq = 0;
  const confirmWaiters = new Map();

  const postToHost = (message) => {
    window.parent.postMessage(
      { source: "linejs-app-liff-bridge", ...message },
      "*",
    );
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || data.source !== "linejs-app-liff-host") return;
    if (data.type === "response" && typeof data.apiName === "string") {
      const detail = { callbackId: data.callbackId };
      if (data.error) detail.error = data.error;
      else detail.data = data.data ?? {};
      window.dispatchEvent(new CustomEvent(data.apiName, { detail }));
    } else if (data.type === "confirm-result") {
      const resolve = confirmWaiters.get(data.confirmId);
      if (resolve) {
        confirmWaiters.delete(data.confirmId);
        resolve(Boolean(data.ok));
      }
    }
  });

  window._liff = {
    __linejsAppBridge: true,
    features: FEATURES,
    postMessage(apiName, featureToken, callbackId, paramsJSON) {
      let params = {};
      try {
        params = paramsJSON ? JSON.parse(paramsJSON) : {};
      } catch {
        params = {};
      }
      postToHost({
        type: "call",
        apiName: String(apiName),
        featureToken: featureToken ? String(featureToken) : undefined,
        callbackId,
        params,
      });
    },
  };

  // Hold message-sending SDK fetches for user confirmation. Only the
  // URL and request body preview go to the parent; headers (which carry
  // the LIFF access token) never leave this frame.
  const SEND_PATTERNS = [/\/message\/v3\/share\b/, /shareTargetPicker\b/];
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? "";
    if (SEND_PATTERNS.some((re) => re.test(url))) {
      const body = typeof init?.body === "string" ? init.body.slice(0, 2000) : "";
      const confirmId = `confirm-${++confirmSeq}`;
      const ok = await new Promise((resolve) => {
        confirmWaiters.set(confirmId, resolve);
        postToHost({ type: "confirm-send", confirmId, url, body });
        setTimeout(() => {
          if (confirmWaiters.delete(confirmId)) resolve(false);
        }, 120000);
      });
      if (!ok) {
        return new Response(
          JSON.stringify({ message: "User cancelled in linejs-app" }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
    }
    return originalFetch(input, init);
  };

  // ---- liff:// / line:// navigation interception --------------------
  // Every hook is best-effort and isolated in try/catch: a hook that
  // the platform forbids must not break the bridge or the page.
  // Chrome makes every Location member (href setter, assign, replace)
  // an own, non-configurable property, so those hooks below normally
  // fail there; the Navigation API listener is the capture path that
  // actually fires for location.* navigations in Chrome (verified in
  // headless Chromium: navigate fires with the full liff:// / line://
  // destination and preventDefault stops it). The click/open/form/
  // location hooks cover browsers without the Navigation API, and
  // each prevented navigation fires only one of the paths.
  const isLiffUrl = (value) =>
    typeof value === "string" && /^liff:\/\//i.test(value.trim());
  const isLineUrl = (value) =>
    typeof value === "string" && /^lineb?:\/\//i.test(value.trim());
  const isSchemeUrl = (value) => isLiffUrl(value) || isLineUrl(value);
  const relayLiffNavigate = (url) => {
    const trimmed = String(url).trim();
    postToHost({
      type: isLineUrl(trimmed) ? "line-navigate" : "liff-navigate",
      url: trimmed,
    });
  };

  // Navigation API: location.href/assign/replace, anchor and form
  // navigations to liff:// / line:// all surface here with the destination URL.
  try {
    window.navigation?.addEventListener("navigate", (event) => {
      const url = event.destination?.url;
      if (!isSchemeUrl(url)) return;
      event.preventDefault();
      relayLiffNavigate(url);
    });
  } catch { /* Navigation API unavailable; hooks below still apply */ }

  // Anchor clicks (capture, so page handlers cannot navigate first).
  try {
    document.addEventListener("click", (event) => {
      const anchor = event.target?.closest?.("a[href]");
      const href = anchor?.href ?? anchor?.getAttribute?.("href");
      if (!isSchemeUrl(href)) return;
      event.preventDefault();
      event.stopPropagation();
      relayLiffNavigate(href);
    }, true);
  } catch { /* click interception unavailable */ }

  // Form submits whose action (or the submitter's formaction) is liff:// / line://.
  try {
    document.addEventListener("submit", (event) => {
      const action = event.submitter?.formAction || event.target?.action;
      if (!isSchemeUrl(action)) return;
      event.preventDefault();
      event.stopPropagation();
      relayLiffNavigate(action);
    }, true);
  } catch { /* submit interception unavailable */ }
  // form.submit() bypasses the submit event; hook it separately.
  try {
    const originalSubmit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () {
      if (isSchemeUrl(this.action)) {
        relayLiffNavigate(this.action);
        return;
      }
      return originalSubmit.call(this);
    };
  } catch { /* submit() stays native */ }

  // window.open("liff://..." / "line://...")
  try {
    const originalOpen = window.open.bind(window);
    window.open = (url, ...rest) => {
      if (isSchemeUrl(url == null ? url : String(url))) {
        relayLiffNavigate(String(url));
        return null;
      }
      return originalOpen(url, ...rest);
    };
  } catch { /* window.open stays native */ }

  // location.assign/replace("liff://..." / "line://..."). Own-property override
  // first, prototype override as fallback; both may be forbidden.
  for (const method of ["assign", "replace"]) {
    try {
      const original = window.location[method].bind(window.location);
      const hooked = (url) => {
        if (isSchemeUrl(url == null ? url : String(url))) {
          relayLiffNavigate(String(url));
          return;
        }
        original(url);
      };
      try {
        Object.defineProperty(window.location, method, {
          value: hooked,
          configurable: true,
          writable: true,
        });
      } catch {
        Object.defineProperty(Location.prototype, method, {
          value: hooked,
          configurable: true,
          writable: true,
        });
      }
    } catch { /* location.<method> stays native */ }
  }

  // location.href = "liff://..." / "line://..." setter. Chrome marks href
  // LegacyUnforgeable, so this normally throws and is skipped; where
  // it is definable, non-scheme values go to the original setter.
  try {
    const proto = Location.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "href");
    if (descriptor?.get && descriptor?.set) {
      Object.defineProperty(window.location, "href", {
        configurable: true,
        enumerable: true,
        get() {
          return descriptor.get.call(window.location);
        },
        set(value) {
          if (isSchemeUrl(value == null ? value : String(value))) {
            relayLiffNavigate(String(value));
            return;
          }
          descriptor.set.call(window.location, value);
        },
      });
    }
  } catch { /* href setter unhookable (expected in Chrome) */ }

  window.dispatchEvent(new CustomEvent("ready"));
})();
