// LIFF native bridge injected into the LIFF endpoint iframe (MAIN world,
// document_start) by the extension build only. Also appends
// " Line/26.20.0 LIFF" to navigator.userAgent before the SDK loads:
// isInClient/getLineVersion are UA判定 (LIFF-SDK.md §7) and stay
// false/null on a plain Chrome UA even with hash tokens. Spoofing
// the UA makes the _liff bridge mandatory (SDK init waits for the
// ready event, no timeout), which this script provides below.
// Reproduces the window._liff surface the LIFF SDK expects
// (LIFF-SDK.md survey):
//   window._liff.postMessage(apiName, featureToken, callbackId, paramsJSON)
//   -> host answers with a same-named event, detail={callbackId,data|error}
// Calls are relayed to the parent app page via postMessage; the parent
// validates origin/source and never exposes the linejs-app session
// token or E2EE keys to this frame. fetch() calls that would send
// messages (message/v3/share, shareTargetPicker) are held for explicit
// user confirmation in the parent before they proceed.
(() => {
  if (window._liff && window._liff.__linejsAppBridge) return;
  try {
    const ua = navigator.userAgent;
    if (!/Line\/\d+\.\d+\.\d+ LIFF/.test(ua)) {
      Object.defineProperty(navigator, "userAgent", {
        get: () => `${ua} Line/26.20.0 LIFF`,
        configurable: true,
      });
    }
  } catch { /* UA stays plain; isInClient remains false */ }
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

  window.dispatchEvent(new CustomEvent("ready"));
})();
