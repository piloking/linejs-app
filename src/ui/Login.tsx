import { useEffect, useRef, useState } from "preact/hooks";
import QRCode from "qrcode";
import {
  isAbortError,
  isQrCodeTimeoutError,
  type LineBackend,
  type SessionState,
} from "../backend/types";
import { errText, tt } from "./format";
import { Icon } from "./icons";
import { Spinner } from "./components";

type LoginTab = "qr" | "password" | "token";

/**
 * QR pane phase. "waiting" covers both issuing and the read wait
 * (including the auto-reissue delay after expiry); there is no
 * QR-login start button -- waiting starts on mount / tab return.
 * "idle" means another login (password/token) is running, so the QR
 * wait is held until it finishes.
 */
type QrPhase = "waiting" | "cancelled" | "error" | "idle";

/** Base delay before auto-reissuing an expired QR code. */
export const QR_REISSUE_DELAY_MS = 1000;
/** Attempts expiring faster than this back the reissue delay off. */
const QR_QUICK_TIMEOUT_MS = 15_000;

interface Props {
  backend: LineBackend;
  initialError?: string;
  onLoggedIn: (state: SessionState) => void;
  onOpenSettings: () => void;
  /** Auto-reissue delay override (tests); default QR_REISSUE_DELAY_MS. */
  qrReissueDelayMs?: number;
}

export function Login({
  backend,
  initialError,
  onLoggedIn,
  onOpenSettings,
  qrReissueDelayMs = QR_REISSUE_DELAY_MS,
}: Props) {
  const [tab, setTab] = useState<LoginTab>("qr");
  const [busy, setBusy] = useState(false); // password / token login
  const [error, setError] = useState(initialError ?? "");
  const [qrPhase, setQrPhase] = useState<QrPhase>("waiting");
  const [qrNotice, setQrNotice] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [qrPin, setQrPin] = useState("");
  const [passwordPin, setPasswordPin] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");

  // Latest props via refs: the mount effect must not restart the QR
  // wait when the parent re-renders (session events do that often).
  const backendRef = useRef(backend);
  backendRef.current = backend;
  const onLoggedInRef = useRef(onLoggedIn);
  onLoggedInRef.current = onLoggedIn;
  const onOpenSettingsRef = useRef(onOpenSettings);
  onOpenSettingsRef.current = onOpenSettings;

  const tabRef = useRef<LoginTab>("qr");
  /** QR attempt generation: stale attempts never touch the UI. */
  const qrGenRef = useRef(0);
  const qrControllerRef = useRef<AbortController | null>(null);
  const qrTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** True while a QR attempt or its auto-reissue timer is pending. */
  const qrActiveRef = useRef(false);
  const qrQuickTimeoutsRef = useRef(0);
  /** Password/token attempt generation + busy flag (refs for guards). */
  const otherGenRef = useRef(0);
  const otherBusyRef = useRef(false);

  // Convert the QR login URL to a data URL for <img> display.
  useEffect(() => {
    if (!qrUrl) { setQrDataUrl(""); return; }
    let cancelled = false;
    QRCode.toDataURL(qrUrl, { width: 264, margin: 2 })
      .then((url) => { if (!cancelled) setQrDataUrl(url); })
      .catch((e) => { if (!cancelled) setError(errText(e)); });
    return () => { cancelled = true; };
  }, [qrUrl]);

  const finish = (state: SessionState): boolean => {
    if (state.status === "ready") {
      onLoggedInRef.current(state);
      return true;
    }
    if (state.status === "error") setError(state.message);
    else if (state.status === "logged-out") {
      setError("ログインできませんでした。もう一度お試しください。");
    }
    return false;
  };

  const startQr = (options: { reissued?: boolean } = {}) => {
    if (qrActiveRef.current) return;
    if (otherBusyRef.current) {
      // Password/token login in flight: hold the QR wait (it starts
      // when that login finishes, if the QR tab is showing).
      setQrPhase("idle");
      return;
    }
    if (!options.reissued) qrQuickTimeoutsRef.current = 0;
    const gen = ++qrGenRef.current;
    const controller = new AbortController();
    qrControllerRef.current = controller;
    qrActiveRef.current = true;
    setQrPhase("waiting");
    setError("");
    setQrPin("");
    setQrUrl("");
    if (options.reissued) {
      setQrNotice("QRコードの有効期限が切れたため、新しいQRコードを発行しました。");
    } else {
      setQrNotice("");
    }
    const startedAt = Date.now();
    const isCurrent = () =>
      gen === qrGenRef.current && !controller.signal.aborted;
    void (async () => {
      try {
        const state = await backendRef.current.loginWithQr(
          {
            onQrUrl: (url) => { if (isCurrent()) setQrUrl(url); },
            onPin: (pin) => { if (isCurrent()) setQrPin(pin); },
          },
          controller.signal,
        );
        if (!isCurrent()) return; // aborted/superseded: never log in
        qrActiveRef.current = false;
        qrControllerRef.current = null;
        if (!finish(state)) setQrPhase("error");
      } catch (e) {
        if (!isCurrent()) return; // stop/cancel already set the phase
        qrControllerRef.current = null;
        if (isAbortError(e)) {
          qrActiveRef.current = false;
          setQrPhase("cancelled");
          setQrUrl("");
          setQrPin("");
          return;
        }
        if (isQrCodeTimeoutError(e)) {
          // Expired QR code: auto-reissue like the official desktop
          // app, with a delay (backing off on instant expiries so a
          // broken server cannot spin a tight reissue loop). The
          // wait stays cancellable during the delay.
          const quick = Date.now() - startedAt < QR_QUICK_TIMEOUT_MS;
          qrQuickTimeoutsRef.current = quick
            ? qrQuickTimeoutsRef.current + 1
            : 0;
          const delay =
            qrReissueDelayMs *
            2 ** Math.min(qrQuickTimeoutsRef.current, 5);
          setQrUrl("");
          setQrPin("");
          setQrNotice("QRコードの有効期限が切れたため、新しいQRコードを発行しています…");
          qrTimerRef.current = setTimeout(() => {
            qrTimerRef.current = null;
            if (gen !== qrGenRef.current) return;
            qrActiveRef.current = false;
            startQr({ reissued: true });
          }, delay);
          return;
        }
        qrActiveRef.current = false;
        setQrPhase("error");
        setQrUrl("");
        setQrPin("");
        setError(errText(e));
      }
    })();
  };

  /**
   * Stop the QR read wait (tab switch, settings, unmount, explicit
   * cancel). Bumping the generation makes the aborted attempt's late
   * result/PIN a no-op even if the backend resolves anyway.
   */
  const stopQr = (phase: QrPhase, updateUi = true) => {
    qrGenRef.current++;
    if (qrTimerRef.current !== null) {
      clearTimeout(qrTimerRef.current);
      qrTimerRef.current = null;
    }
    qrControllerRef.current?.abort();
    qrControllerRef.current = null;
    qrActiveRef.current = false;
    if (!updateUi) return;
    setQrPhase(phase);
    setQrUrl("");
    setQrPin("");
    setQrNotice("");
  };

  // Unauthenticated startup: show the QR code right away. Unmount
  // (login success, settings, logout return) stops the wait.
  useEffect(() => {
    startQr();
    return () => stopQr("idle", false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectTab = (next: LoginTab) => {
    if (next === tabRef.current) return;
    tabRef.current = next;
    setTab(next);
    setError("");
    if (next === "qr") {
      startQr(); // reissue on return (held while another login runs)
    } else {
      stopQr("idle");
    }
  };

  const cancelQr = () => {
    stopQr("cancelled");
    setError("");
  };

  const openSettings = () => {
    stopQr("idle");
    onOpenSettingsRef.current();
  };

  const runOther = async (fn: (gen: number) => Promise<SessionState>) => {
    const gen = ++otherGenRef.current;
    otherBusyRef.current = true;
    setBusy(true);
    setError("");
    setPasswordPin("");
    let loggedIn = false;
    let failed = false;
    try {
      const state = await fn(gen);
      if (otherGenRef.current === gen) {
        loggedIn = finish(state);
        failed = !loggedIn;
      }
    } catch (e) {
      if (otherGenRef.current === gen) {
        failed = true;
        setError(errText(e));
      }
    } finally {
      if (otherGenRef.current === gen) {
        otherBusyRef.current = false;
        setBusy(false);
        if (!loggedIn && tabRef.current === "qr") {
          // The QR wait was held for this login. On failure keep the
          // error visible with a retry button instead of clearing it
          // by auto-starting; on success the app has moved on.
          if (failed) setQrPhase("error");
          else startQr();
        }
      }
    }
  };

  const startPassword = (e: Event) => {
    e.preventDefault();
    if (!email.trim() || !password) { setError(tt("login.emailLogin.label.error.inputError", "メールアドレスまたはパスワードを入力していません。")); return; }
    void runOther((gen) =>
      backendRef.current.loginWithPassword(email.trim(), password, {
        onPin: (pin) => {
          if (gen === otherGenRef.current) setPasswordPin(pin);
        },
      }),
    );
  };

  const startToken = (e: Event) => {
    e.preventDefault();
    if (!token.trim()) { setError("トークンを入力してください。"); return; }
    void runOther(() => backendRef.current.loginWithToken(token.trim()));
  };

  const pinBlock = (pin: string) =>
    pin ? (
      <div class="pin-block" role="status">
        <div class="pin-label">スマートフォンで次のPINコードを入力してください</div>
        <div class="pin-code">{pin}</div>
      </div>
    ) : null;

  return (
    <main class="login-page">
      <div class="login-card">
        <div class="login-logo" aria-hidden="true"><Icon name="logo" size={35} /></div>
        <p class="login-sub">linejs バックエンド ({backend.kind})</p>

        <div class="login-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "qr"} class={tab === "qr" ? "active" : ""} onClick={() => selectTab("qr")}>
            {tt("login.qrLogin.title", "QRコードログイン")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "password"} class={tab === "password" ? "active" : ""} onClick={() => selectTab("password")}>
            {tt("desktop.login.button.gotoemailwithPhoneNumber", "メールアドレスでログイン")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "token"} class={tab === "token" ? "active" : ""} onClick={() => selectTab("token")}>
            トークン
          </button>
        </div>

        {error && <div class="error-box" role="alert">{error}</div>}

        {tab === "qr" && (
          <section class="login-pane">
            {qrDataUrl && qrPhase === "waiting" ? (
              <img class="qr-image" src={qrDataUrl} alt="QRコード" width={264} height={264} />
            ) : (
              <div class="qr-placeholder">
                {qrPhase === "waiting" ? (
                  <Spinner label={qrUrl ? tt("login.label.doingLogin", "ログイン中...") : "QRコードを発行中..."} />
                ) : qrPhase === "cancelled" ? (
                  "読み取り待ちをキャンセルしました"
                ) : qrPhase === "error" ? (
                  "QRコードを発行できませんでした"
                ) : (
                  "他のログインを実行中です"
                )}
              </div>
            )}
            {qrNotice && <p class="login-notice" role="status">{qrNotice}</p>}
            {qrPhase === "waiting" && (
              <p class="login-note">{tt("login.qrLogin.desc.howto", "スマートフォン版LINEでQRコードをスキャンしてください。")}</p>
            )}
            {pinBlock(qrPin)}
            {qrPhase === "waiting" && (
              <button type="button" class="btn btn-outline btn-block" onClick={cancelQr}>
                読み取り待ちをキャンセル
              </button>
            )}
            {qrPhase === "cancelled" && (
              <button type="button" class="btn btn-primary btn-block" onClick={() => startQr()}>
                <Icon name="qrRefresh" size={18} /> QRコードを再発行
              </button>
            )}
            {qrPhase === "error" && (
              <button type="button" class="btn btn-primary btn-block" onClick={() => startQr()}>
                <Icon name="qrRefresh" size={18} /> 再試行
              </button>
            )}
          </section>
        )}

        {tab === "password" && (
          <form class="login-pane" onSubmit={startPassword}>
            <label class="field">
              <span>{tt("login.emailLogin.placeHolder.email", "メールアドレス")}</span>
              <input type="email" autoComplete="username" value={email} onInput={(e) => setEmail((e.currentTarget as HTMLInputElement).value)} />
            </label>
            <label class="field">
              <span>{tt("login.emailLogin.placeHolder.password", "パスワード")}</span>
              <input type="password" autoComplete="current-password" value={password} onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)} />
            </label>
            {pinBlock(passwordPin)}
            {busy && <Spinner label={tt("login.label.doingLogin", "ログイン中...")} />}
            <button type="submit" class="btn btn-primary btn-block" disabled={busy}>{tt("login.btn.login", "ログイン")}</button>
          </form>
        )}

        {tab === "token" && (
          <form class="login-pane" onSubmit={startToken}>
            <label class="field">
              <span>認証トークン</span>
              <textarea rows={4} value={token} placeholder="トークンを貼り付け" onInput={(e) => setToken((e.currentTarget as HTMLTextAreaElement).value)} />
            </label>
            <p class="login-note">トークンはこの端末のバックエンドにのみ渡されます。</p>
            {busy && <Spinner label={tt("login.label.doingLogin", "ログイン中...")} />}
            <button type="submit" class="btn btn-primary btn-block" disabled={busy}>{tt("login.btn.login", "ログイン")}</button>
          </form>
        )}

        <button type="button" class="btn btn-ghost btn-block" onClick={openSettings}>
          <Icon name="settings" size={16} /> {tt("chat.menu.settings", "設定")}（接続設定）
        </button>
      </div>
    </main>
  );
}
