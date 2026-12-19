import { useEffect, useRef, useState } from "preact/hooks";
import QRCode from "qrcode";
import type { LineBackend, SessionState } from "../backend/types";
import { errText, tt } from "./format";
import { Icon } from "./icons";
import { Spinner } from "./components";

type LoginTab = "qr" | "password" | "token";

interface Props {
  backend: LineBackend;
  initialError?: string;
  onLoggedIn: (state: SessionState) => void;
  onOpenSettings: () => void;
}

export function Login({ backend, initialError, onLoggedIn, onOpenSettings }: Props) {
  const [tab, setTab] = useState<LoginTab>("qr");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? "");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const attemptRef = useRef(0);

  // Convert the QR login URL to a data URL for <img> display.
  useEffect(() => {
    if (!qrUrl) { setQrDataUrl(""); return; }
    let cancelled = false;
    QRCode.toDataURL(qrUrl, { width: 264, margin: 2 })
      .then((url) => { if (!cancelled) setQrDataUrl(url); })
      .catch((e) => { if (!cancelled) setError(errText(e)); });
    return () => { cancelled = true; };
  }, [qrUrl]);

  const finish = (state: SessionState) => {
    if (state.status === "ready") onLoggedIn(state);
    else if (state.status === "error") setError(state.message);
    else if (state.status === "logged-out") setError("ログインできませんでした。もう一度お試しください。");
  };

  const run = async (fn: () => Promise<SessionState>) => {
    const attempt = ++attemptRef.current;
    setBusy(true);
    setError("");
    setPin("");
    try {
      const state = await fn();
      if (attemptRef.current === attempt) finish(state);
    } catch (e) {
      if (attemptRef.current === attempt) setError(errText(e));
    } finally {
      if (attemptRef.current === attempt) setBusy(false);
    }
  };

  const startQr = () => {
    setQrUrl("");
    void run(() => backend.loginWithQr({
      onQrUrl: (url) => setQrUrl(url),
      onPin: (p) => setPin(p),
    }));
  };

  const startPassword = (e: Event) => {
    e.preventDefault();
    if (!email.trim() || !password) { setError(tt("login.emailLogin.label.error.inputError", "メールアドレスまたはパスワードを入力していません。")); return; }
    void run(() => backend.loginWithPassword(email.trim(), password, {
      onQrUrl: (url) => setQrUrl(url),
      onPin: (p) => setPin(p),
    }));
  };

  const startToken = (e: Event) => {
    e.preventDefault();
    if (!token.trim()) { setError("トークンを入力してください。"); return; }
    void run(() => backend.loginWithToken(token.trim()));
  };

  const pinBlock = pin && (
    <div class="pin-block" role="status">
      <div class="pin-label">スマートフォンで次のPINコードを入力してください</div>
      <div class="pin-code">{pin}</div>
    </div>
  );

  return (
    <main class="login-page">
      <div class="login-card">
        <div class="login-logo" aria-hidden="true"><Icon name="logo" size={35} /></div>
        <p class="login-sub">linejs バックエンド ({backend.kind})</p>

        <div class="login-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "qr"} class={tab === "qr" ? "active" : ""} onClick={() => setTab("qr")}>
            {tt("login.qrLogin.title", "QRコードログイン")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "password"} class={tab === "password" ? "active" : ""} onClick={() => setTab("password")}>
            {tt("desktop.login.button.gotoemailwithPhoneNumber", "メールアドレスでログイン")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "token"} class={tab === "token" ? "active" : ""} onClick={() => setTab("token")}>
            トークン
          </button>
        </div>

        {error && <div class="error-box" role="alert">{error}</div>}

        {tab === "qr" && (
          <section class="login-pane">
            {qrDataUrl ? (
              <img class="qr-image" src={qrDataUrl} alt="QRコード" width={264} height={264} />
            ) : (
              <div class="qr-placeholder">{busy ? <Spinner label={tt("login.label.doingLogin", "ログイン中...")} /> : "QRコード未発行"}</div>
            )}
            <p class="login-note">{tt("login.qrLogin.desc.howto", "スマートフォン版LINEでQRコードをスキャンしてください。")}</p>
            {pinBlock}
            <button type="button" class="btn btn-primary btn-block" disabled={busy} onClick={startQr}>
              <Icon name={qrUrl ? "qrRefresh" : "qrLine"} size={18} /> {qrUrl ? tt("login.simpleLogin.btn.updateQrCode", "QRコードを更新") : tt("login.qrLogin.title", "QRコードログイン")}
            </button>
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
            {pinBlock}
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

        <button type="button" class="btn btn-ghost btn-block" onClick={onOpenSettings}>
          <Icon name="settings" size={16} /> {tt("chat.menu.settings", "設定")}（接続設定）
        </button>
      </div>
    </main>
  );
}
