// LIFF in-app display (host overlay).
//
// Flow: user confirms -> backend.issueLiffView (/LIFF1) -> endpoint
// origin/scopes shown -> user confirms display -> iframe with tokens
// in the hash (access_token/context_token/feature_token) so the LIFF
// SDK runs in-client. The iframe carries allow-same-origin: without
// it the page gets an opaque origin and its JS dies on
// localStorage/sessionStorage/cookie access (SecurityError) — the
// v0.9.10 liff-sample bug, where the page was nested inside the
// extension panel sandbox (allow-scripts allow-forms only) and
// inherited that. Extension-requested display (lineext.liff.open)
// therefore lands here, never in the panel.
//
// Extension build additionally requests host permission for the
// endpoint origin only, registers the window._liff bridge content
// script (extension/liff-bridge.js, MAIN world) and a tab-scoped
// declarativeNetRequest rule that strips X-Frame-Options/CSP for
// that origin's sub_frame loads. Bridge calls are answered here;
// sending fetches from the SDK are held for confirmation by the
// bridge script. Non-extension (bookmarklet/web) cannot inject the
// bridge or strip framing headers, so bridge APIs are unavailable
// and some endpoints refuse framing; external-browser fallback
// stays available. In particular web/bookmarklet forms cannot inject
// the bridge, so an in-iframe liff:// navigation (a LIFF app
// restarting itself, e.g. SquareMain -> liff://app/<own id>?...) is
// NOT captured there and simply fails inside the frame; only the
// extension bridge relays it here as "liff-navigate". Per APK
// behaviour (LIFF-WEBVIEW.md), a navigation to the SAME liffId as
// the current launch is ignored entirely: no re-issue, no restart,
// the carried feature_token is unused, display continues as-is.
// A navigation to a DIFFERENT liffId re-issues the view and goes
// through the endpoint/scopes confirm again, carrying every query
// parameter through (user instruction; the APK carries only
// feature_token), capped at MAX_RESTARTS restarts in total as a
// loop guard. Tokens are never logged or persisted; the LIFF
// frame cannot reach the linejs-app session token or E2EE keys
// (cross-origin iframe, no shared storage). One LIFF at a time;
// closing unregisters everything.

import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  LiffConsentRequiredError,
  type DeviceKind,
  type LiffViewDto,
  type LineBackend,
} from "../backend/types";
import { isExtensionRuntime } from "../state/runtime";
import { loadSettings, loadUi } from "../state/settings";
import { handleLink, resolveLink, type LiffLaunch } from "./links";
import { PopupShell, Spinner } from "./components";
import { errText, tt } from "./format";

const BRIDGE_SCRIPT_ID = "linejs-app-liff-bridge";
const DNR_RULE_ID = 9101;

/**
 * UA OS-token file registered just before liff-bridge.js, aligned
 * with the connection device setting. The bridge appends the token
 * plus " Line/<version> LIFF" to navigator.userAgent. A mobile
 * token (IOSIPAD/ANDROIDSECONDARY) is required for LIFF apps that
 * branch on UA: w.line.me poll treats a UA without
 * ios/iphone/ipad/ipod/android as desktop and takes its
 * dtLogin/token code-exchange path (chatId from query) instead of
 * the in-client path, and getOS() stays "web" (real-device
 * symptom: poll fetched /poll/dtLogin/token and showed "Only
 * members of the group..." despite a valid hash-token launch).
 * Side effect: with a mobile token the page is treated as
 * mobile (iOS/Android) for layout/feature branching. Desktop
 * devices keep a desktop UA, so such apps stay on their desktop
 * path (poll then needs a launch code this launch does not carry).
 */
export function liffUaOsFile(device: DeviceKind): string {
  return `liff-ua-${device.toLowerCase()}.js`;
}

/**
 * App-language hand-off file registered just before liff-bridge.js,
 * aligned with the UI locale setting (default "ja"). The LIFF SDK's
 * getAppLanguage() on iOS (Line >= 14.11) synchronously calls
 * window.prompt("LIFF:GET_APP_LANGUAGE") and uses the return value
 * as the app language, expecting the native WebView to intercept
 * it; unintercepted, the browser shows a prompt dialog (observed
 * on square-api.line.me/sf/main). The bridge answers that prompt
 * with this locale, no dialog and no confirmation (read-only).
 * Unknown locales fall back to the "ja" file.
 */
const LIFF_LANG_LOCALES = [
  "ja", "en", "ko", "th", "ru", "id", "tr", "es", "es_419",
  "es_ES", "zh_CN", "zh_TW",
];
export function liffLangFile(locale: string): string {
  return `liff-lang-${LIFF_LANG_LOCALES.includes(locale) ? locale : "ja"}.js`;
}

interface ChromeLiffLike {
  permissions?: {
    contains?: (q: { origins: string[] }) => Promise<boolean>;
    request?: (q: { origins: string[] }) => Promise<boolean>;
  };
  scripting?: {
    registerContentScripts?: (scripts: unknown[]) => Promise<void>;
    unregisterContentScripts?: (filter: { ids: string[] }) => Promise<void>;
  };
  declarativeNetRequest?: {
    // tabIds conditions are session-scoped only; dynamic rules
    // reject them ("Rule with id 9101 specifies a value for
    // \"tabIds\" ... only supported for session-scoped rules").
    updateSessionRules?: (options: {
      removeRuleIds?: number[];
      addRules?: unknown[];
    }) => Promise<void>;
  };
  tabs?: { getCurrent?: () => Promise<{ id?: number } | undefined> };
}

const chromeLike = (): ChromeLiffLike | undefined =>
  (globalThis as { chrome?: ChromeLiffLike }).chrome;

/** feature_token carried in the launch query (liff:// restart), if any. */
export function carriedFeatureToken(launch: LiffLaunch): string | undefined {
  if (!launch.query) return undefined;
  return new URLSearchParams(launch.query).get("feature_token") ?? undefined;
}

/** Build the iframe URL: endpoint + launch path/query + token hash. */
export function buildLiffIframeUrl(view: LiffViewDto, launch: LiffLaunch): string {
  const url = new URL(view.url);
  if (launch.path) {
    url.pathname = `${url.pathname.replace(/\/$/, "")}${launch.path}`;
  }
  if (launch.query) {
    // Carry every launch query parameter to the endpoint search,
    // including duplicates; launch values replace same-named
    // endpoint defaults.
    const params = new URLSearchParams(launch.query);
    for (const key of new Set(params.keys())) url.searchParams.delete(key);
    for (const [k, v] of params) url.searchParams.append(k, v);
  }
  const hash = new URLSearchParams();
  hash.set("access_token", view.accessToken);
  if (view.contextToken) hash.set("context_token", view.contextToken);
  // A feature_token carried by a liff:// restart wins in the hash
  // (the app handed it to itself); it also stays in the search above.
  const featureToken = carriedFeatureToken(launch) ?? view.featureToken;
  if (featureToken) hash.set("feature_token", featureToken);
  if (view.idToken) hash.set("id_token", view.idToken);
  url.hash = hash.toString();
  return url.toString();
}

/**
 * Max liff:// restarts (different-liffId navigations) per overlay
 * before giving up (loop cap, e.g. two apps bouncing between each
 * other). Same-liffId navigations are ignored and do not count.
 */
const MAX_RESTARTS = 5;

type Phase =
  | { name: "confirm" }
  | { name: "issuing" }
  | { name: "ready"; view: LiffViewDto; origin: string }
  | { name: "starting"; view: LiffViewDto; origin: string }
  | { name: "open"; view: LiffViewDto; origin: string; iframeUrl: string }
  | { name: "consent"; consentUrl?: string }
  | { name: "error"; message: string };

interface ConfirmRequest {
  title: string;
  body: string;
  resolve: (ok: boolean) => void;
}

export type LiffDisplayForm = "extension" | "web" | "bookmarklet";

/**
 * Display form: extension build injects the _liff bridge + Line UA
 * and strips framing headers; plain web page can iframe (allow-
 * same-origin) but cannot inject, so isInClient stays false and
 * some apps stop at login; bookmarklet (legy origin) falls back to
 * external browser explicitly.
 */
export function liffDisplayForm(): LiffDisplayForm {
  if (isExtensionRuntime()) return "extension";
  try {
    if (/(^|\.)line-apps\.com$/.test(location.hostname)) return "bookmarklet";
  } catch { /* ignore */ }
  return "web";
}

export function LiffOverlay({
  backend,
  launch,
  chatMid,
  onClose,
  onNotice,
  extensionOverride,
  autoIssue,
}: {
  backend: LineBackend;
  launch: LiffLaunch;
  /** Talk/squareChat mid when launched from that talk; undefined
   * outside a talk = none context (APK majority, LIFF-CONTEXT.md). */
  chatMid?: string;
  onClose: () => void;
  /** Notice sink for line:// navigations that do not execute. */
  onNotice?: (text: string) => void;
  /** Test hook: force extension/bookmarklet form. App never passes it. */
  extensionOverride?: boolean;
  /** Extension-requested open: approval already happened in the
   * host, so skip the first confirm and issue immediately. The
   * endpoint/scopes display confirm still runs. */
  autoIssue?: boolean;
}) {
  const form: LiffDisplayForm = extensionOverride !== undefined
    ? (extensionOverride ? "extension" : "bookmarklet")
    : liffDisplayForm();
  const extension = form === "extension";
  const [phase, setPhase] = useState<Phase>(
    autoIssue && form !== "bookmarklet" ? { name: "issuing" } : { name: "confirm" },
  );
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [scanReq, setScanReq] = useState<{
    resolve: (value: string | null) => void;
  } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const viewRef = useRef<LiffViewDto | null>(null);
  const originRef = useRef<string>("");
  const cleanedRef = useRef(false);
  // Current launch: starts as the prop, replaced on liff:// restart.
  // The ref mirrors it for bridge-message closures, which are
  // registered per "open" phase and must not act on a stale launch.
  const [currentLaunch, setCurrentLaunch] = useState<LiffLaunch>(launch);
  const currentLaunchRef = useRef<LiffLaunch>(launch);
  const restartsRef = useRef(0);
  const restartingRef = useRef(false);

  const cleanupExtension = useCallback(async () => {
    if (cleanedRef.current) return;
    cleanedRef.current = true;
    const chrome = chromeLike();
    try {
      await chrome?.scripting?.unregisterContentScripts?.({ ids: [BRIDGE_SCRIPT_ID] });
    } catch { /* not registered */ }
    try {
      await chrome?.declarativeNetRequest?.updateSessionRules?.({
        removeRuleIds: [DNR_RULE_ID],
      });
    } catch { /* no rule */ }
  }, []);

  const close = useCallback(() => {
    void cleanupExtension();
    onClose();
  }, [cleanupExtension, onClose]);

  useEffect(() => () => { void cleanupExtension(); }, [cleanupExtension]);

  const askConfirm = useCallback(
    (title: string, body: string) =>
      new Promise<boolean>((resolve) => setConfirmReq({ title, body, resolve })),
    [],
  );

  const issue = async (target: LiffLaunch = currentLaunchRef.current) => {
    setPhase({ name: "issuing" });
    try {
      const view = await backend.issueLiffView(target.liffId, chatMid);
      viewRef.current = view;
      const origin = new URL(view.url).origin;
      originRef.current = origin;
      setPhase({ name: "ready", view, origin });
    } catch (e) {
      if (e instanceof LiffConsentRequiredError) {
        setPhase({ name: "consent", consentUrl: e.consentUrl });
      } else {
        setPhase({ name: "error", message: errText(e) });
      }
    }
  };

  const autoIssuedRef = useRef(false);
  useEffect(() => {
    if (!autoIssue || form === "bookmarklet" || autoIssuedRef.current) return;
    autoIssuedRef.current = true;
    void issue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoIssue]);

  // Reused for the first display and for liff:// restarts: bridge
  // script and DNR rule are unregistered/re-registered against the
  // (possibly new) origin every time. cleanedRef is reset to false
  // below once permission holds, so close/unmount cleanup still
  // unregisters the latest registration even after a restart; if
  // permission is refused on a restart, cleanedRef stays false from
  // the previous display and cleanup removes that registration.
  const startDisplay = async (
    view: LiffViewDto,
    origin: string,
    target: LiffLaunch = currentLaunchRef.current,
  ) => {
    setPhase({ name: "starting", view, origin });
    const chrome = chromeLike();
    try {
      if (!extension) {
        // Bookmarklet/web: no bridge injection or framing-header
        // stripping, but the iframe itself (allow-same-origin) lets
        // the page JS/storage run. Framing-refusing endpoints stay
        // blank; the error phase's external fallback covers that.
        // (No bridge means liff:// restarts never reach here in
        // these forms; see the header comment.)
        setPhase({
          name: "open",
          view,
          origin,
          iframeUrl: buildLiffIframeUrl(view, target),
        });
        return;
      }
      const pattern = `${origin}/*`;
      const already = await chrome?.permissions?.contains?.({ origins: [pattern] })
        .catch(() => false);
      if (!already) {
        const granted = await chrome?.permissions?.request?.({ origins: [pattern] });
        if (!granted) {
          setPhase({
            name: "error",
            message: `LIFFエンドポイント（${origin}）へのホスト権限が許可されなかったため、内蔵表示できません。`,
          });
          return;
        }
      }
      cleanedRef.current = false;
      // Bridge injection for this origin only, while the LIFF is open.
      await chrome?.scripting?.unregisterContentScripts?.({ ids: [BRIDGE_SCRIPT_ID] })
        .catch(() => {});
      await chrome?.scripting?.registerContentScripts?.([{
        id: BRIDGE_SCRIPT_ID,
        matches: [pattern],
        // OS-token and app-language files first (set the globals
        // the bridge reads), then the bridge itself; all MAIN
        // world document_start.
        js: [
          liffUaOsFile(loadSettings().device),
          liffLangFile(loadUi().locale),
          "liff-bridge.js",
        ],
        runAt: "document_start",
        world: "MAIN",
        allFrames: true,
        persistAcrossSessions: false,
      }]);
      // Strip framing headers for this tab + origin sub_frame loads only.
      const tab = await chrome?.tabs?.getCurrent?.().catch(() => undefined);
      await chrome?.declarativeNetRequest?.updateSessionRules?.({
        removeRuleIds: [DNR_RULE_ID],
        addRules: [{
          id: DNR_RULE_ID,
          priority: 1,
          action: {
            type: "modifyHeaders",
            responseHeaders: [
              { header: "x-frame-options", operation: "remove" },
              { header: "content-security-policy", operation: "remove" },
            ],
          },
          condition: {
            urlFilter: `|${origin}/`,
            resourceTypes: ["sub_frame"],
            ...(tab?.id !== undefined ? { tabIds: [tab.id] } : {}),
          },
        }],
      });
      setPhase({
        name: "open",
        view,
        origin,
        iframeUrl: buildLiffIframeUrl(view, target),
      });
    } catch (e) {
      setPhase({ name: "error", message: errText(e) });
    }
  };

  // LINE-provided LIFF (API-resolved / known LINE channel,
  // currentLaunch.trusted): no confirm popup at all -- issue
  // (autoIssue) and display straight away. Applies to the initial
  // launch and to a liff:// restart onto a LINE-provided app.
  const trustedStartedViewRef = useRef<LiffViewDto | null>(null);
  useEffect(() => {
    if (!currentLaunch.trusted || phase.name !== "ready") return;
    if (trustedStartedViewRef.current === phase.view) return;
    trustedStartedViewRef.current = phase.view;
    void startDisplay(phase.view, phase.origin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, currentLaunch]);

  /**
   * Handle a liff:// navigation relayed by the bridge (or an
   * openWindow with a liff:// URL). Same liffId as the current
   * launch: ignored entirely (APK behaviour) — no re-issue, no
   * restart, display untouched, not an error, and not counted
   * toward the loop cap. Different liffId: re-issue the view and
   * go through the ready phase so endpoint/scopes are confirmed
   * again, carrying every query parameter through
   * buildLiffIframeUrl; at most MAX_RESTARTS such restarts per
   * overlay, beyond that an error phase (loop guard). Returns
   * false when the URL does not resolve to a LIFF launch.
   */
  const handleLiffNavigate = (url: string): boolean => {
    const action = resolveLink(url);
    if (action.kind !== "liff") return false;
    const next = action.launch;
    if (next.liffId === currentLaunchRef.current.liffId) {
      // Self-navigation: event only, feature_token unused.
      return true;
    }
    if (restartingRef.current) return true; // one restart at a time
    restartsRef.current += 1;
    if (restartsRef.current > MAX_RESTARTS) {
      setPhase({
        name: "error",
        message:
          `LIFFアプリの別アプリへの遷移（再起動）が` +
          `${MAX_RESTARTS}回を超えたため、無限ループ防止で停止しました。`,
      });
      return true;
    }
    currentLaunchRef.current = next;
    setCurrentLaunch(next);
    restartingRef.current = true;
    void (async () => {
      try {
        setPhase({ name: "issuing" });
        const view = await backend.issueLiffView(next.liffId, chatMid);
        viewRef.current = view;
        const origin = new URL(view.url).origin;
        originRef.current = origin;
        setPhase({ name: "ready", view, origin });
      } catch (e) {
        if (e instanceof LiffConsentRequiredError) {
          setPhase({ name: "consent", consentUrl: e.consentUrl });
        } else {
          setPhase({ name: "error", message: errText(e) });
        }
      } finally {
        restartingRef.current = false;
      }
    })();
    return true;
  };

  /**
   * Handle a line:// navigation relayed by the bridge (or an
   * openWindow with a line:// URL) through the app link handler.
   * LIFF launches stay in the overlay (handleLiffNavigate); notices
   * keep the LIFF open and surface the reason; everything else
   * (in-app route, invite confirmation, draft, external shop page)
   * closes the overlay first, then executes.
   */
  const handleLineNavigate = (url: string): boolean => {
    const action = resolveLink(url);
    if (action.kind === "liff") return handleLiffNavigate(url);
    if (action.kind === "notice") {
      onNotice?.(action.message);
      return true;
    }
    close();
    handleLink(url, onNotice);
    return true;
  };

  // Bridge host: answer window._liff calls relayed by liff-bridge.js.
  useEffect(() => {
    if (phase.name !== "open") return;
    const respond = (apiName: string, callbackId: unknown, data?: unknown, error?: unknown) => {
      iframeRef.current?.contentWindow?.postMessage(
        {
          source: "linejs-app-liff-host",
          type: "response",
          apiName,
          callbackId,
          ...(error ? { error } : { data: data ?? {} }),
        },
        originRef.current,
      );
    };
    const unsupported = (apiName: string) => ({
      code: "NOT_SUPPORTED",
      message: `${apiName} is not supported in linejs-app`,
    });
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== originRef.current) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as {
        source?: string;
        type?: string;
        apiName?: string;
        featureToken?: string;
        callbackId?: unknown;
        params?: Record<string, unknown>;
        confirmId?: string;
        url?: string;
        body?: string;
      };
      if (!data || data.source !== "linejs-app-liff-bridge") return;
      if (data.type === "confirm-send") {
        const ok = await askConfirm(
          "LIFFアプリがメッセージを送信しようとしています",
          `${data.url ?? ""}\n${(data.body ?? "").slice(0, 500)}`,
        );
        iframeRef.current?.contentWindow?.postMessage(
          {
            source: "linejs-app-liff-host",
            type: "confirm-result",
            confirmId: data.confirmId,
            ok,
          },
          originRef.current,
        );
        return;
      }
      if (data.type === "liff-navigate" || data.type === "line-navigate") {
        // In-iframe liff:// / line:// navigation intercepted by
        // the bridge. Origin/source were validated above, same as
        // bridge calls.
        if (typeof data.url === "string") {
          if (data.type === "line-navigate") handleLineNavigate(data.url);
          else handleLiffNavigate(data.url);
        }
        return;
      }
      if (data.type !== "call" || !data.apiName) return;
      const { apiName, callbackId } = data;
      // Accept both the freshly issued featureToken and one carried
      // in through a liff:// restart query (the SDK may present
      // either after a restart).
      const acceptedTokens = [
        viewRef.current?.featureToken,
        carriedFeatureToken(currentLaunchRef.current),
      ].filter((t): t is string => Boolean(t));
      if (acceptedTokens.length > 0 && !acceptedTokens.includes(data.featureToken ?? "")) {
        respond(apiName, callbackId, undefined, {
          code: "INVALID_FEATURE_TOKEN",
          message: "Invalid featureToken for client features",
        });
        return;
      }
      switch (apiName) {
        case "closeWindow":
          respond(apiName, callbackId, {});
          close();
          return;
        case "openWindow": {
          const url = typeof data.params?.url === "string" ? data.params.url : "";
          if (/^(?:liff|lineb?):\/\//i.test(url.trim())) {
            // Same path as an intercepted liff:// / line://
            // navigation (same liffId ignored, different liffId
            // restarts, line:// runs the app link handler); no
            // external-browser confirmation. Respond before a
            // restart/close re-renders/unmounts this iframe.
            const handled = /^lineb?:\/\//i.test(url.trim())
              ? handleLineNavigate(url.trim())
              : handleLiffNavigate(url.trim());
            respond(apiName, callbackId, {}, handled ? undefined : unsupported(apiName));
            return;
          }
          let parsed: URL | null = null;
          try { parsed = new URL(url); } catch { /* invalid */ }
          if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
            respond(apiName, callbackId, undefined, unsupported(apiName));
            return;
          }
          const ok = await askConfirm(
            "LIFFアプリが外部ページを開こうとしています",
            parsed.href,
          );
          if (ok) window.open(parsed.href, "_blank", "noopener,noreferrer");
          respond(apiName, callbackId, {}, ok ? undefined : {
            code: "USER_CANCELLED",
            message: "User cancelled in linejs-app",
          });
          return;
        }
        case "scanCode":
        case "scanCodeV2": {
          const value = await new Promise<string | null>((resolve) =>
            setScanReq({ resolve }),
          );
          if (value == null) {
            respond(apiName, callbackId, undefined, {
              code: "USER_CANCELLED",
              message: "QR scan cancelled or unavailable in linejs-app",
            });
          } else {
            respond(apiName, callbackId, { value });
          }
          return;
        }
        default:
          // calendar.* / iap.* / shareTargetPicker / shortcut /
          // getAdvertisingId / unknown: explicit error, never faked.
          respond(apiName, callbackId, undefined, unsupported(apiName));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [phase.name, askConfirm, close]);

  const externalUrl = `https://liff.line.me/${encodeURIComponent(currentLaunch.liffId)}${currentLaunch.path ?? ""}`;

  return (
    <div class="liff-overlay" role="dialog" aria-modal="true" aria-label="LIFF">
      <div class="liff-panel">
        <header class="liff-header">
          <strong>
            {phase.name === "open" || phase.name === "ready" || phase.name === "starting"
              ? phase.view.appName ?? "LIFF"
              : "LIFF"}
          </strong>
          <span class="liff-header-sub">
            {currentLaunch.liffId}
            {(phase.name === "open" || phase.name === "ready" || phase.name === "starting") &&
              ` / ${phase.origin}`}
          </span>
          <button type="button" class="btn btn-ghost" onClick={close}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
        </header>

        {phase.name === "confirm" && (
          <div class="liff-body">
            {form === "bookmarklet" ? (
              <p>
                ブックマークレット版ではLIFFの内蔵表示はできません
                （ブリッジ注入とLine UA付与が不可のため、isInClientが
                falseになりログイン画面で止まるアプリがあります）。
                外部ブラウザモードで開くか、Chrome拡張版を使ってください。
              </p>
            ) : (
              <p>
                LIFFアプリ（{currentLaunch.liffId}）を内蔵表示で開きます。
                トークン発行（issueLiffView）後、エンドポイントとスコープを
                確認してから表示します。
                {form === "web" &&
                  "この形態ではブリッジ注入とLine UA付与ができないため、isInClientはfalseになり、一部アプリはログイン画面で止まります。実機相当の表示はChrome拡張版を使ってください。"}
              </p>
            )}
            <div class="liff-actions">
              {form === "bookmarklet" ? (
                <button
                  type="button"
                  class="btn btn-primary"
                  onClick={() => window.open(externalUrl, "_blank", "noopener,noreferrer")}
                >
                  外部ブラウザで開く
                </button>
              ) : (
                <>
                  <button type="button" class="btn btn-primary" onClick={() => void issue()}>
                    トークンを発行する
                  </button>
                  {form === "web" && (
                    <button
                      type="button"
                      class="btn"
                      onClick={() => window.open(externalUrl, "_blank", "noopener,noreferrer")}
                    >
                      外部ブラウザで開く
                    </button>
                  )}
                </>
              )}
              <button type="button" class="btn" onClick={close}>{tt("common.btn.cancel", "キャンセル")}</button>
            </div>
          </div>
        )}

        {phase.name === "issuing" && (
          <div class="liff-body"><Spinner /> LIFFトークンを発行中…</div>
        )}

        {phase.name === "ready" && (
          <div class="liff-body">
            <p>エンドポイント: {phase.origin}</p>
            <p>スコープ: {phase.view.scopes.join(", ") || "（なし）"}</p>
            <p class="muted">
              {extension
                ? "表示時にこのオリジンへのホスト権限（ブリッジ注入とiframe埋め込みヘッダ除去のため）をChromeに確認します。メッセージ送信は都度確認します。"
                : "ブリッジ注入と埋め込みヘッダ除去はできないため、一部機能・一部アプリは表示できません。"}
              LIFFアプリからlinejs-app本体のトークンやE2EE鍵には触れません。
            </p>
            <div class="liff-actions">
              <button
                type="button"
                class="btn btn-primary"
                onClick={() => void startDisplay(phase.view, phase.origin)}
              >
                
                {tt("chat.label.open", "表示する")}
              </button>
              <button type="button" class="btn" onClick={close}>{tt("common.btn.cancel", "キャンセル")}</button>
            </div>
          </div>
        )}

        {phase.name === "starting" && (
          <div class="liff-body"><Spinner /> LIFFを表示中…</div>
        )}

        {phase.name === "open" && (
          <iframe
            ref={iframeRef}
            class="liff-frame"
            title={phase.view.appName ?? "LIFF"}
            src={phase.iframeUrl}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            allow="camera; geolocation; clipboard-write"
          />
        )}

        {phase.name === "consent" && (
          <div class="liff-body">
            <p>
              このLIFFアプリの利用には同意が必要です。
              同意は自動では行いません。同意画面を開いて同意した後、
              もう一度開いてください。
            </p>
            <div class="liff-actions">
              {phase.consentUrl && (
                <button
                  type="button"
                  class="btn btn-primary"
                  onClick={() => window.open(phase.consentUrl, "_blank", "noopener,noreferrer")}
                >
                  同意画面を開く
                </button>
              )}
              <button type="button" class="btn" onClick={() => void issue()}>
                同意後に再試行
              </button>
              <button type="button" class="btn" onClick={close}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
            </div>
          </div>
        )}

        {phase.name === "error" && (
          <div class="liff-body">
            <p role="alert">{phase.message}</p>
            <div class="liff-actions">
              <button
                type="button"
                class="btn"
                onClick={() => window.open(externalUrl, "_blank", "noopener,noreferrer")}
              >
                外部ブラウザで開く
              </button>
              <button type="button" class="btn" onClick={close}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
            </div>
          </div>
        )}
      </div>

      {confirmReq && (
        <PopupShell title={confirmReq.title} onClose={() => {
          confirmReq.resolve(false);
          setConfirmReq(null);
        }}>
          <pre class="liff-confirm-body">{confirmReq.body}</pre>
          <div class="liff-actions">
            <button type="button" class="btn btn-primary" onClick={() => {
              confirmReq.resolve(true);
              setConfirmReq(null);
            }}>{tt("call.youtube.popupbutton.allow", "許可する")}</button>
            <button type="button" class="btn" onClick={() => {
              confirmReq.resolve(false);
              setConfirmReq(null);
            }}>拒否する</button>
          </div>
        </PopupShell>
      )}

      {scanReq && (
        <LiffScanDialog
          onResult={(value) => {
            scanReq.resolve(value);
            setScanReq(null);
          }}
        />
      )}
    </div>
  );
}

/** QR scan via getUserMedia + BarcodeDetector (browser permission prompt). */
function LiffScanDialog({ onResult }: { onResult: (value: string | null) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let cancelled = false;
    const Detector = (globalThis as {
      BarcodeDetector?: new (options?: { formats?: string[] }) => {
        detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]>;
      };
    }).BarcodeDetector;
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setError("このブラウザではQR読み取り（BarcodeDetector/カメラ）を利用できません。");
      return;
    }
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (cancelled) return;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        const detector = new Detector({ formats: ["qr_code"] });
        const tick = async () => {
          if (cancelled) return;
          try {
            const codes = await detector.detect(video);
            if (codes[0]?.rawValue) {
              onResult(codes[0].rawValue);
              return;
            }
          } catch { /* keep scanning */ }
          timer = window.setTimeout(() => void tick(), 300);
        };
        void tick();
      } catch {
        if (!cancelled) setError("カメラを利用できませんでした（権限を確認してください）。");
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);

  return (
    <PopupShell title="QRコード読み取り" onClose={() => onResult(null)}>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <video ref={videoRef} class="liff-scan-video" playsInline muted />
      )}
      <div class="liff-actions">
        <button type="button" class="btn" onClick={() => onResult(null)}>
          
          {tt("common.btn.cancel", "キャンセル")}
        </button>
      </div>
    </PopupShell>
  );
}
