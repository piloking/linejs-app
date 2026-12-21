// Web extension host page (host.html + linejs-web-host.js).
//
// An external page loads lineextweb.js, which embeds this page in a
// hidden iframe and calls lineext.init(manifest). Protocol:
//   host -> parent  { kind: "lineext-web:ready" }            (targetOrigin "*")
//   parent -> host  { kind: "lineext-web:init", manifest }   (parent window only)
//   host -> parent  { kind: "lineext-web:init-result", ok: true }  + MessagePort
//                   { kind: "lineext-web:init-result", ok: false, error }
//                   { kind: "lineext-web:init-result", ok: false,
//                     denied: true, error }  (user denied approval;
//                     the client removes the iframe and leaves the
//                     init promise unsettled)
//   host -> parent  { kind: "lineext-web:ui", visible }      (parent origin)
//
// The transferred port carries the usual guest protocol
// (GuestMessage / HostMessage); ExtensionHost.attachWebGuest owns the
// host side. This component only does origin/manifest validation,
// login, the approval dialog, and HostUi (toast/confirm/LIFF overlay).
// UI that needs the user (login / approval / confirm / toast / LIFF)
// is announced with lineext-web:ui so the client can show the iframe
// as an overlay; otherwise the iframe stays hidden.
//
// Only one init is accepted per page load. A second init is answered
// with an error; init from anything but the parent window is ignored.
import { useEffect, useRef, useState } from "preact/hooks";
import { MockBackend } from "../backend/mock";
import type { LineBackend, SessionState } from "../backend/types";
import { logEvent } from "../debug/log";
import { ExtensionHost, type HostUi, type LiffApprovalInput } from "../extensions/host";
import { LIFF_SCOPE_DESCRIPTIONS } from "../extensions/liff";
import { validateWebManifest } from "../extensions/manifest";
import { createExtensionStore } from "../extensions/store";
import {
  DANGEROUS_SCOPES,
  SCOPE_DESCRIPTIONS,
  type ExtManifest,
  type GuestMessage,
  type GuestTransport,
} from "../extensions/types";
import { hasWebGrant, rememberWebGrant } from "../extensions/web";
import { loadSettings, loadUi } from "../state/settings";
import { PopupShell, Spinner } from "./components";
import { errText, tt } from "./format";
import { LiffOverlay } from "./Liff";
import { Login } from "./Login";

type Phase = "idle" | "working" | "login" | "approval" | "attached" | "closed";

interface ConfirmRequest {
  title: string;
  body?: string;
  extName: string;
  resolve: (ok: boolean) => void;
}

interface LiffRequest {
  input: LiffApprovalInput;
  resolve: (v: { approved: boolean; remember: boolean }) => void;
}

/** https anywhere, http only on localhost / 127.0.0.1 (dev pages). */
function isAllowedOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // "null" (sandboxed / file:) etc.
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

function replyError(origin: string, error: string, denied = false): void {
  // An opaque origin ("null") cannot be a targetOrigin; the error
  // carries nothing sensitive, so fall back to "*" for delivery.
  const target = origin && origin !== "null" ? origin : "*";
  window.parent.postMessage(
    { kind: "lineext-web:init-result", ok: false, ...(denied ? { denied: true } : {}), error },
    target,
  );
}

/** GuestTransport over the host end of the transferred MessageChannel. */
function portTransport(port: MessagePort): GuestTransport {
  let handler: ((msg: GuestMessage) => void) | null = null;
  port.onmessage = (event) => handler?.(event.data as GuestMessage);
  port.start();
  return {
    post(message) {
      try { port.postMessage(message); } catch { /* guest gone */ }
    },
    onMessage(h) { handler = h; },
    terminate() {
      port.onmessage = null;
      try { port.close(); } catch { /* ignore */ }
    },
  };
}

async function createBackend(): Promise<LineBackend> {
  const settings = loadSettings();
  // ?backend=mock forces MockBackend (QA without a real account),
  // same convention as main.tsx. The client passes it via hostUrl.
  const params = new URLSearchParams(location.search);
  if (params.get("backend") === "mock" || settings.backendKind === "mock") {
    return new MockBackend(settings);
  }
  const { LinejsBackend } = await import("../backend/linejs/index");
  return new LinejsBackend(settings);
}

export function WebHost() {
  const framed = window.parent !== window;
  const [phase, setPhase] = useState<Phase>("idle");
  const [backend, setBackend] = useState<LineBackend | null>(null);
  const [session, setSession] = useState<SessionState | null>(null);
  const [loginReq, setLoginReq] = useState<{ manifest: ExtManifest; origin: string } | null>(null);
  const [approvalReq, setApprovalReq] = useState<{ manifest: ExtManifest; origin: string } | null>(null);
  const [remember, setRemember] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; text: string; extName: string }[]>([]);
  const [confirmQueue, setConfirmQueue] = useState<ConfirmRequest[]>([]);
  const [liffQueue, setLiffQueue] = useState<LiffRequest[]>([]);
  const [liffRemember, setLiffRemember] = useState(false);
  const [liffLaunch, setLiffLaunch] = useState<{ liffId: string; contextMid?: string; seq: number } | null>(null);

  const sessionRef = useRef<SessionState | null>(null);
  sessionRef.current = session;
  const bootRef = useRef<Promise<{ backend: LineBackend; host: ExtensionHost }> | null>(null);
  const initSeenRef = useRef(false);
  /** Parent origin of the accepted init; ui messages go here. */
  const parentOriginRef = useRef<string | null>(null);
  const lastVisibleRef = useRef(false);
  const loginWaiterRef = useRef<((ok: boolean) => void) | null>(null);
  const approvalWaiterRef = useRef<((v: { approved: boolean; remember: boolean }) => void) | null>(null);
  const toastSeqRef = useRef(0);

  // UI visibility announcement: login / approval / confirm / LIFF
  // approval / toast / LIFF overlay need the iframe on screen.
  const uiVisible = phase === "login" || phase === "approval" ||
    toasts.length > 0 || confirmQueue.length > 0 || liffQueue.length > 0 ||
    liffLaunch !== null;
  useEffect(() => {
    const origin = parentOriginRef.current;
    if (!origin || lastVisibleRef.current === uiVisible) return;
    lastVisibleRef.current = uiVisible;
    window.parent.postMessage({ kind: "lineext-web:ui", visible: uiVisible }, origin);
  }, [uiVisible]);

  useEffect(() => {
    if (!framed) return;
    document.documentElement.dataset.theme = loadUi().theme;

    const showToast = (text: string, extName: string) => {
      const id = ++toastSeqRef.current;
      setToasts((prev) => [...prev.slice(-4), { id, text, extName }]);
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
    };

    const ui: HostUi = {
      toast: showToast,
      confirm: (input, extName) =>
        new Promise<boolean>((resolve) =>
          setConfirmQueue((prev) => [...prev, { ...input, extName, resolve }])),
      // liffRemember is reset in settleLiff, not here: a queued
      // request must not uncheck the dialog currently on screen.
      confirmLiff: (input) =>
        new Promise((resolve) =>
          setLiffQueue((prev) => [...prev, { input, resolve }])),
      openExternal: (url) => { window.open(url, "_blank", "noopener,noreferrer"); },
      // lineext.liff.open: host overlay display, tokens never reach
      // the guest (same as app.tsx).
      openLiff: ({ liffId, contextMid }) =>
        setLiffLaunch({ liffId, contextMid, seq: Date.now() }),
      // No app shell in the web host: panels / theme / tabs have
      // nothing to attach to.
      openPanel: () => {},
      closePanel: () => {},
      applyTheme: () => {},
      applyTabsVisibility: () => {},
      clipboardWriteText: async (text) => { await navigator.clipboard.writeText(text); },
      clipboardWriteImage: async (mime, dataBase64) => {
        // Same normalization as app.tsx: Chrome's ClipboardItem only
        // accepts image/png on write, so non-GIF images go through
        // canvas to a plain PNG; GIF is attempted as-is.
        const binary = atob(dataBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const raw = new Blob([bytes], { type: mime });
        if (mime !== "image/gif") {
          try {
            const bitmap = await createImageBitmap(raw);
            try {
              const canvas = document.createElement("canvas");
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
              const ctx = canvas.getContext("2d");
              if (!ctx) throw new Error("canvas 2d context unavailable");
              ctx.drawImage(bitmap, 0, 0);
              const png = await new Promise<Blob | null>((resolve) =>
                canvas.toBlob(resolve, "image/png"));
              if (!png) throw new Error("canvas PNG encode failed");
              await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
              return;
            } finally {
              bitmap.close();
            }
          } catch {
            // Fall through to the raw write (see app.tsx).
          }
        }
        await navigator.clipboard.write([new ClipboardItem({ [mime]: raw })]);
      },
      notify: async (title, body) => {
        if (!("Notification" in window)) throw new Error("Notification API is not available");
        if (Notification.permission === "default") await Notification.requestPermission();
        if (Notification.permission !== "granted") throw new Error("notification permission not granted");
        new Notification(title, { body });
      },
    };

    let host: ExtensionHost | null = null;
    let backendInstance: LineBackend | null = null;
    let unsubscribe: (() => void) | null = null;
    let disposed = false;

    // Boot in parallel with the ready announcement: init handling
    // awaits this, so a slow backend load does not delay ready.
    // host.start() is deliberately not called: it would launch the
    // installed zip extensions through createTransport (which throws
    // here) and toast about them. attachWebGuest owns the web guest.
    bootRef.current = (async () => {
      const created = await createBackend();
      backendInstance = created;
      if (disposed) { created.dispose(); throw new Error("web host disposed"); }
      setBackend(created);
      host = new ExtensionHost({
        backend: created,
        store: createExtensionStore(),
        createTransport: () => {
          throw new Error("web host cannot run installed extensions");
        },
        ui,
        runtimeLabel: "Web版",
      });
      (window as unknown as { __lineextHost?: ExtensionHost }).__lineextHost = host;
      unsubscribe = created.subscribe((event) => {
        if (event.type !== "session") return;
        setSession(event.state);
        if (event.state.status === "ready" && loginWaiterRef.current) {
          const resolve = loginWaiterRef.current;
          loginWaiterRef.current = null;
          resolve(true);
        }
      });
      try {
        const state = await created.restoreSession();
        if (!disposed) setSession(state);
      } catch (e) {
        if (!disposed) setSession({ status: "error", message: errText(e) });
      }
      return { backend: created, host };
    })();
    // Avoid an unhandled rejection when no init ever arrives; the
    // init path awaits the same promise and reports the error.
    bootRef.current.catch((e) => {
      console.error("[lineext-web] boot failed", e);
      logEvent("error", "ext", `web host boot failed: ${errText(e)}`);
    });

    const handleInit = async (rawManifest: unknown, origin: string): Promise<void> => {
      if (!isAllowedOrigin(origin)) {
        replyError(origin,
          `呼び出し元オリジンが許可されていません（https、または http://localhost / http://127.0.0.1 のみ）: ${origin}`);
        setPhase("closed");
        return;
      }
      let manifest: ExtManifest;
      try {
        manifest = validateWebManifest(rawManifest);
      } catch (e) {
        replyError(origin, errText(e));
        setPhase("closed");
        return;
      }
      parentOriginRef.current = origin;
      setPhase("working");
      let channel: MessageChannel | null = null;
      try {
        const boot = bootRef.current;
        if (!boot) throw new Error("web host not started");
        const { host: extHost } = await boot;

        if (sessionRef.current?.status !== "ready") {
          setLoginReq({ manifest, origin });
          setPhase("login");
          const ok = await new Promise<boolean>((resolve) => {
            loginWaiterRef.current = resolve;
          });
          setLoginReq(null);
          if (!ok) {
            setPhase("closed");
            replyError(origin, "ログインがキャンセルされました");
            return;
          }
          setPhase("working");
        }

        let rememberGrant = false;
        if (!hasWebGrant(origin, manifest)) {
          setRemember(false);
          setApprovalReq({ manifest, origin });
          setPhase("approval");
          const decision = await new Promise<{ approved: boolean; remember: boolean }>(
            (resolve) => { approvalWaiterRef.current = resolve; });
          setApprovalReq(null);
          if (!decision.approved) {
            setPhase("closed");
            replyError(origin, "ユーザーが権限要求を拒否しました", true);
            return;
          }
          rememberGrant = decision.remember;
          setPhase("working");
        }

        channel = new MessageChannel();
        const record = await extHost.attachWebGuest({
          manifest,
          origin,
          transport: portTransport(channel.port1),
        });
        logEvent("info", "ext", `web guest attached: ${record.id} from ${origin}`);
        if (rememberGrant) {
          try { rememberWebGrant(origin, manifest); } catch { /* best effort */ }
        }
        window.parent.postMessage(
          { kind: "lineext-web:init-result", ok: true }, origin, [channel.port2]);
        channel = null; // port2 transferred; port1 owned by the host
        setPhase("attached");
      } catch (e) {
        if (channel) {
          try { channel.port1.close(); } catch { /* ignore */ }
          try { channel.port2.close(); } catch { /* ignore */ }
        }
        setPhase("closed");
        replyError(origin, errText(e));
      }
    };

    const onMessage = (event: MessageEvent) => {
      // Only the embedding page may init; anything else is ignored.
      if (event.source !== window.parent) return;
      const data = event.data as { kind?: unknown; manifest?: unknown } | null;
      if (!data || typeof data !== "object" || data.kind !== "lineext-web:init") return;
      if (initSeenRef.current) {
        replyError(event.origin, "lineext.init は1回のみ呼び出せます");
        return;
      }
      initSeenRef.current = true;
      void handleInit(data.manifest, event.origin);
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ kind: "lineext-web:ready" }, "*");

    return () => {
      disposed = true;
      window.removeEventListener("message", onMessage);
      unsubscribe?.();
      host?.dispose();
      backendInstance?.dispose();
    };
    // Mount once: the host page lives for the iframe's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!framed) {
    return (
      <main class="boot-page">
        <div style="max-width:560px;padding:24px;line-height:1.7">
          <h1 style="font-size:20px">linejs-app 拡張機能 Web版ホスト</h1>
          <p>
            このページは、外部サイトが <code>lineextweb.js</code> 経由で
            iframe として埋め込むためのホストページです。直接開いても
            操作はできません。利用方法は WEB-EXTENSIONS.md を参照してください。
          </p>
        </div>
      </main>
    );
  }

  const confirmReq = confirmQueue[0] ?? null;
  const liffReq = liffQueue[0] ?? null;
  const settleConfirm = (ok: boolean) => {
    if (!confirmReq) return;
    confirmReq.resolve(ok);
    setConfirmQueue((prev) => prev.slice(1));
  };
  const settleLiff = (approved: boolean) => {
    if (!liffReq) return;
    liffReq.resolve({ approved, remember: approved && liffRemember });
    setLiffQueue((prev) => prev.slice(1));
    setLiffRemember(false);
  };
  const settleApproval = (approved: boolean) => {
    const resolve = approvalWaiterRef.current;
    approvalWaiterRef.current = null;
    resolve?.({ approved, remember: approved && remember });
  };
  const cancelLogin = () => {
    const resolve = loginWaiterRef.current;
    loginWaiterRef.current = null;
    resolve?.(false);
  };

  return (
    <div class="webext-host">
      {phase === "working" && (
        <main class="boot-page"><Spinner label="確認中..." /></main>
      )}

      {phase === "login" && loginReq && backend && (
        <div class="webext-login">
          <div class="warning-box" role="note" style="margin:16px">
            <strong class="mono">{loginReq.origin}</strong> の拡張機能
            「{loginReq.manifest.name}」がLINEへのアクセスを要求しています。
            続けるにはログインしてください。
            <div style="margin-top:8px">
              <button type="button" class="btn btn-outline btn-small" onClick={cancelLogin}>
                {tt("common.btn.cancel", "キャンセル")}
              </button>
            </div>
          </div>
          <Login
            backend={backend}
            initialError={session?.status === "error" ? session.message : undefined}
            onLoggedIn={(state) => {
              setSession(state);
              const resolve = loginWaiterRef.current;
              loginWaiterRef.current = null;
              resolve?.(true);
            }}
            onOpenSettings={() => {
              // No settings page in the web host (default connection
              // settings for this origin are used as-is).
              const id = ++toastSeqRef.current;
              setToasts((prev) => [...prev.slice(-4), {
                id,
                text: "Web版ホストでは接続設定を変更できません（既定の設定で接続します）",
                extName: "linejs-app",
              }]);
              setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
            }}
          />
        </div>
      )}

      {phase === "approval" && approvalReq && (
        <PopupShell
          title="拡張機能の権限要求"
          className="webext-approval"
          onClose={() => settleApproval(false)}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel"
                onClick={() => settleApproval(false)}>
                {tt("desktop.chat.warning.btn.decline", "拒否")}
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm"
                onClick={() => settleApproval(true)}>
                承認する
              </button>
            </>
          )}
        >
          <p>
            <strong class="mono webext-origin">{approvalReq.origin}</strong>
            {" "}のサイトが、拡張機能
            「<strong>{approvalReq.manifest.name}</strong>」
            v{approvalReq.manifest.version}
            <span class="muted">（{approvalReq.manifest.id}）</span>
            としてLINEへのアクセスを要求しています（Web版）。
          </p>
          {approvalReq.manifest.description && (
            <p class="muted">{approvalReq.manifest.description}</p>
          )}
          {approvalReq.manifest.author && (
            <p class="muted">作者: {approvalReq.manifest.author}</p>
          )}
          <p>承認すると、このサイトは次の権限であなたのLINEアカウントを操作できます:</p>
          <ul class="ext-scope-list">
            {approvalReq.manifest.scopes.map((scope) => (
              <li key={scope} class={DANGEROUS_SCOPES.has(scope) ? "ext-scope-danger" : ""}>
                <code>{scope}</code> {SCOPE_DESCRIPTIONS[scope]}
                {DANGEROUS_SCOPES.has(scope) && <strong>（要注意）</strong>}
              </li>
            ))}
            {approvalReq.manifest.scopes.length === 0 && <li class="muted">権限なし</li>}
          </ul>
          {approvalReq.manifest.networkHosts && approvalReq.manifest.networkHosts.length > 0 && (
            <p class="muted">通信先host: {approvalReq.manifest.networkHosts.join(", ")}</p>
          )}
          {approvalReq.manifest.liff?.apps && approvalReq.manifest.liff.apps.length > 0 && (
            <p class="muted">
              LIFFアプリ宣言: {approvalReq.manifest.liff.apps
                .map((a) => `${a.liffId === "*" ? "任意のliffId（指定ごとに実行時承認）" : a.liffId}（${a.scopes.join(", ")}）`).join(" / ")}
              。実行時にも承認ダイアログが出ます。
            </p>
          )}
          <label class="check-row">
            <input type="checkbox" checked={remember} aria-label="次回から確認しない"
              onChange={(e) => setRemember((e.currentTarget as HTMLInputElement).checked)} />
            次回から確認しない（このオリジン・この権限範囲）
          </label>
        </PopupShell>
      )}

      <div class="ext-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} class="ext-toast">
            <span class="ext-toast-name">{t.extName}</span> {t.text}
          </div>
        ))}
      </div>

      {confirmReq && (
        <PopupShell
          title={confirmReq.title}
          onClose={() => settleConfirm(false)}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel"
                onClick={() => settleConfirm(false)}>
                {tt("common.btn.cancel", "キャンセル")}
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm"
                onClick={() => settleConfirm(true)}>
                OK
              </button>
            </>
          )}
        >
          {confirmReq.body && <p class="ext-confirm-body">{confirmReq.body}</p>}
          <p class="muted">拡張機能「{confirmReq.extName}」からの確認です。</p>
        </PopupShell>
      )}

      {liffReq && (
        <PopupShell
          title={liffReq.input.purpose === "open" ? "LIFFページの表示" : "LIFFトークンの要求"}
          onClose={() => settleLiff(false)}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel"
                onClick={() => settleLiff(false)}>
                {tt("desktop.chat.warning.btn.decline", "拒否")}
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm"
                onClick={() => settleLiff(true)}>
                {liffReq.input.purpose === "open" ? "承認して表示" : "承認して渡す"}
              </button>
            </>
          )}
        >
          <p>拡張機能「<strong>{liffReq.input.extName}</strong>」が{liffReq.input.purpose === "open" ? "LIFFページの表示" : "LIFFトークン"}を要求しています（{liffReq.input.runtimeLabel}）。</p>
          <dl class="profile-meta">
            <dt>liffId</dt><dd class="mono">{liffReq.input.liffId}</dd>
            <dt>スコープ</dt>
            <dd>{liffReq.input.scopes.map((sc) => `${sc}（${LIFF_SCOPE_DESCRIPTIONS[sc] ?? sc}）`).join("、")}</dd>
            <dt>文脈</dt>
            <dd>{liffReq.input.contextMid ? `${liffReq.input.contextKind} ${liffReq.input.contextMid}` : tt("square.create.default.category", "なし")}</dd>
            {liffReq.input.purpose === "open" ? (
              <>
                <dt>表示方法</dt>
                <dd>
                  本体側オーバーレイで表示します。トークンは拡張機能に渡しません。
                  トークンは保存・ログ記録されません。
                </dd>
              </>
            ) : (
              <>
                <dt>渡す情報</dt>
                <dd>
                  accessToken{liffReq.input.scopes.includes("openid") ? "、idToken" : ""}、
                  context JSON（type / viewType / userId / トークID等）
                  {liffReq.input.includeContextToken ? "、contextToken生文字列" : ""}
                  。featureTokenは渡しません。トークンは保存・ログ記録されません。
                </dd>
              </>
            )}
          </dl>
          <label class="check-row">
            <input type="checkbox" checked={liffRemember} aria-label="次回から確認しない"
              onChange={(e) => setLiffRemember((e.currentTarget as HTMLInputElement).checked)} />
            次回から確認しない
          </label>
        </PopupShell>
      )}

      {liffLaunch && backend && (
        <LiffOverlay
          key={liffLaunch.seq}
          backend={backend}
          launch={{ liffId: liffLaunch.liffId }}
          chatMid={liffLaunch.contextMid}
          autoIssue
          onClose={() => setLiffLaunch(null)}
        />
      )}
    </div>
  );
}
