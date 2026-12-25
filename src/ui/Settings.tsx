import { useMemo, useState } from "preact/hooks";
import type { ConnectionSettings, DeviceKind, LegyMode, LineBackend, LoginV3Mode, ObsMode, ProfileDto } from "../backend/types";
import { LOCALES } from "../i18n";
import { effectiveEndpoint, saveSettings, type UiSettings } from "../state/settings";
import { hasCrossOriginFetch, isExtensionRuntime, isUserscriptGmRuntime, requestHostPermissionsFor } from "../state/runtime";
import type { SettingsTab } from "./router";
import { chatPath, navigate } from "./router";
import { Avatar } from "./components";
import { ProfileEditDialog } from "./ProfileEdit";
import { ExtensionsPage } from "./Extensions";
import { DebugLogPage } from "./DebugLog";
import { StorageTransferPage } from "./StorageTransfer";
import type { ExtensionHost } from "../extensions/host";
import { errText, tt } from "./format";
import { APP_VERSION } from "../version";

interface Props {
  backend: LineBackend;
  profile: ProfileDto | null;
  tab: SettingsTab;
  ui: UiSettings;
  conn: ConnectionSettings;
  onUiChange: (ui: UiSettings) => void;
  onConnChange: (conn: ConnectionSettings) => void;
  onLogout: () => void;
  extHost: ExtensionHost | null;
  onProfileUpdated?: (profile: ProfileDto) => void;
}

const NAV: { id: SettingsTab; label: () => string }[] = [
  { id: "basic", label: () => tt("setting.maintab.basicSetting", "基本設定") },
  { id: "chats", label: () => tt("setting.maintab.chat", "トーク") },
  { id: "friends", label: () => tt("setting.maintab.contact", "友だち管理") },
  { id: "notifications", label: () => tt("setting.maintab.alarm", "通知") },
  { id: "shortcuts", label: () => tt("setting.shortcut.lable", "ショートカット") },
  { id: "about_line", label: () => tt("menu.menubar.line.about", "LINE情報") },
  { id: "connection", label: () => "接続設定" },
  { id: "extensions", label: () => "拡張機能" },
  { id: "debug", label: () => "ログ" },
  { id: "storage", label: () => "storage" },
];

const DEVICES: DeviceKind[] = ["IOSIPAD", "DESKTOPWIN", "DESKTOPMAC", "ANDROIDSECONDARY"];

function hostOf(value: string): string {
  const v = value.trim();
  if (!v) return "";
  try { return new URL(v.includes("://") ? v : `https://${v}`).host; } catch { return v; }
}

export function Settings({ backend, profile, tab, ui, conn, onUiChange, onConnChange, onLogout, extHost, onProfileUpdated }: Props) {
  const [profileEditOpen, setProfileEditOpen] = useState(false);
  const [draft, setDraft] = useState<ConnectionSettings>(conn);
  const [savedMsg, setSavedMsg] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [extThemeTick, setExtThemeTick] = useState(0);
  void extThemeTick;
  const extThemeInfo = extHost?.extensionThemeInfo();

  const set = <K extends keyof ConnectionSettings>(key: K, value: ConnectionSettings[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setSavedMsg("");
  };

  const extension = isExtensionRuntime();
  const userscriptGm = isUserscriptGmRuntime();
  // The extension build talks to legy/LEGY/push/Square/note/OBS hosts
  // directly under host_permissions, so launchHost != endpoint is fine
  // there. The userscript GM form reaches a cross-origin endpoint via
  // GM_xmlhttpRequest for RPC, but PUSH cannot stream through GM, so it
  // keeps a (different) warning. The bookmarklet is same-origin only.
  const corsMismatch = useMemo(() => {
    if (extension || !draft.endpoint.trim()) return false;
    return hostOf(draft.endpoint) !== hostOf(draft.launchHost);
  }, [draft.endpoint, draft.launchHost, extension]);

  const kindChanged = draft.backendKind !== conn.backendKind;

  const save = async () => {
    setSaving(true);
    setSaveError("");
    setSavedMsg("");
    try {
      // Extension: custom endpoint/LEGY/proxy hosts need a host
      // permission grant (optional_host_permissions) before fetch can
      // reach them without CORS. Must run in the save click handler.
      const ungranted = await requestHostPermissionsFor([
        draft.endpoint,
        draft.legyEndpoint,
        draft.obsProxyUrl,
      ]);
      saveSettings(draft);
      await backend.applySettings(draft);
      onConnChange(draft);
      setSavedMsg(
        (kindChanged ? "保存しました。バックエンド種別の変更は再読み込み後に反映されます。" : "保存しました。") +
        (ungranted.length ? ` ただしホスト権限が許可されなかったため ${ungranted.join(", ")} へは接続できません。` : ""),
      );
    } catch (e) {
      setSaveError(errText(e));
    } finally {
      setSaving(false);
    }
  };

  const sendKeyField = (
    <fieldset class="field">
      <legend>送信キー</legend>
      <label class="radio-row">
        <input type="radio" name="sendKey" checked={ui.sendKey === "enter"} onChange={() => onUiChange({ ...ui, sendKey: "enter" })} />
        Enterで送信（Shift+Enterで改行）
      </label>
      <label class="radio-row">
        <input type="radio" name="sendKey" checked={ui.sendKey === "ctrl-enter"} onChange={() => onUiChange({ ...ui, sendKey: "ctrl-enter" })} />
        Ctrl+Enterで送信（Enterで改行）
      </label>
    </fieldset>
  );

  return (
    <section class="settings-page setting-popup" aria-label={tt("chat.menu.settings", "設定")}>
      <nav class="settings-nav menu" aria-label={tt("chat.menu.settings", "設定")}>
        <h1>{tt("chat.menu.settings", "設定")}</h1>
        <ul class="settings-menu-list menu-list">
          {NAV.map((item) => (
            <li key={item.id} class="menu-list-item">
              <button
                type="button"
                class={`button-menu ${tab === item.id ? "active" : ""} ${item.id === "connection" ? "settings-nav-connection" : ""}`}
                aria-current={tab === item.id ? "page" : undefined}
                onClick={() => navigate(`#/settings/${item.id}`)}
              >
                {item.label()}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div class="settings-body contents">
        {tab === "basic" && (
          <div class="settings-pane setting-group">
            <h2>{tt("setting.maintab.basicSetting", "基本設定")}</h2>
            {profile && (
              <div class="settings-profile">
                <Avatar name={profile.displayName} pictureUrl={profile.pictureUrl} size={56} />
                <div>
                  <div class="settings-profile-name">{profile.displayName}</div>
                  {profile.statusMessage && <div class="muted">{profile.statusMessage}</div>}
                  <div class="muted mono">{profile.mid}</div>
                </div>
                <button
                  type="button"
                  class="btn btn-outline btn-small"
                  onClick={() => setProfileEditOpen(true)}
                >
                  プロフィール編集
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-small"
                  onClick={() => navigate(chatPath("chats", profile.mid))}
                >
                  {tt("Keep.info.from.keepmemo", "Keepメモ")}
                </button>
              </div>
            )}
            <label class="field">
              <span>{tt("setting.basic.heading.language", "言語")}</span>
              <select value={ui.locale} onChange={(e) => onUiChange({ ...ui, locale: (e.currentTarget as HTMLSelectElement).value })}>
                {LOCALES.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </label>
            <fieldset class="field">
              <legend>{tt("setting.theme.title", "画面表示モード")}</legend>
              <label class="radio-row">
                <input type="radio" name="theme" checked={ui.theme === "light"} onChange={() => onUiChange({ ...ui, theme: "light" })} />
                {tt("setting.theme.mode.light.standard", "ライト（標準）")}
              </label>
              <label class="radio-row">
                <input type="radio" name="theme" checked={ui.theme === "dark"} onChange={() => onUiChange({ ...ui, theme: "dark" })} />
                {tt("setting.theme.mode.dark.black", "ダーク（ブラック）")}
              </label>
              <label class="radio-row">
                <input type="radio" name="theme" checked={ui.theme === "extension"} onChange={() => onUiChange({ ...ui, theme: "extension" })} />
                {tt("setting.theme.mode.extension", "拡張着せ替え")}
              </label>
              <div class="muted">
                {extThemeInfo?.hasData
                  ? `現在の拡張着せ替え: ${extThemeInfo.name ?? "（名前なし）"}` +
                    (extThemeInfo.font
                      ? `／フォント: ${extThemeInfo.font.name ?? extThemeInfo.font.format}`
                      : "")
                  : "現在の拡張着せ替え: 未設定（ライト（標準）のまま表示）"}
                {extThemeInfo?.hasData && extHost && (
                  <button
                    type="button"
                    class="btn btn-outline btn-small"
                    onClick={() => {
                      void extHost.clearExtensionTheme()
                        .then(() => setExtThemeTick((v) => v + 1));
                    }}
                  >
                    解除
                  </button>
                )}
              </div>
            </fieldset>
            <label class="check-row">
              <input type="checkbox" checked={ui.notifications} onChange={(e) => onUiChange({ ...ui, notifications: (e.currentTarget as HTMLInputElement).checked })} />
              新着メッセージ通知
            </label>
            {sendKeyField}
            {profile && (
              <button type="button" class="btn btn-danger-outline" onClick={onLogout}>{tt("talk.menu.logout", "ログアウト")}</button>
            )}
          </div>
        )}

        {tab === "chats" && (
          <div class="settings-pane setting-group">
            <h2>{tt("setting.maintab.chat", "トーク")}</h2>
            {sendKeyField}
            <label class="check-row">
              <input type="checkbox" checked={ui.urlPreview} onChange={(e) => onUiChange({ ...ui, urlPreview: (e.currentTarget as HTMLInputElement).checked })} />
              {tt("setting.tab.url.preview", "URLプレビュー")}
            </label>
            <p class="muted">トーク背景・フォルダ等の公式設定は未対応です。</p>
          </div>
        )}

        {tab === "friends" && (
          <div class="settings-pane setting-group">
            <h2>{tt("setting.maintab.contact", "友だち管理")}</h2>
            <label class="check-row">
              <input type="checkbox" disabled />
              {tt("settings.privacy.publicUserID", "IDによる友だち追加を許可")}
            </label>
            <p class="muted">{tt("settings.privacy.publicUserID.description", "他のユーザーがあなたのIDを検索して友だち追加することができます。")}（このクライアントでは変更未対応）</p>
            <p class="muted">ブロック・非表示リストの管理は未対応です。</p>
          </div>
        )}

        {tab === "notifications" && (
          <div class="settings-pane setting-group">
            <h2>{tt("setting.maintab.alarm", "通知")}</h2>
            <label class="check-row">
              <input type="checkbox" checked={ui.notifications} onChange={(e) => onUiChange({ ...ui, notifications: (e.currentTarget as HTMLInputElement).checked })} />
              新着メッセージ通知
            </label>
            <p class="muted">未読はトークとオープンチャットで分けて、各タブのバッジ・タブのタイトル・拡張アイコン（内訳はツールチップとPopup）に表示されます。ブラウザ通知は、許可済みかつタブが非表示のときに、トーク／オープンチャット由来を表示して出します。</p>
            {"Notification" in window && Notification.permission === "default" && (
              <button type="button" class="btn btn-outline" onClick={() => { void Notification.requestPermission(); }}>
                ブラウザ通知を許可
              </button>
            )}
            {"Notification" in window && <p class="muted">ブラウザ通知の許可状態: {Notification.permission}</p>}
          </div>
        )}

        {tab === "shortcuts" && (
          <div class="settings-pane setting-group">
            <h2>{tt("setting.shortcut.lable", "ショートカット")}</h2>
            {sendKeyField}
            <table class="shortcut-table">
              <tbody>
                <tr><td>{ui.sendKey === "enter" ? "Enter" : "Ctrl+Enter"}</td><td>メッセージ送信</td></tr>
                <tr><td>{ui.sendKey === "enter" ? "Shift+Enter" : "Enter"}</td><td>{tt("setting.shortcut.chat.newline", "メッセージの改行")}</td></tr>
                <tr><td>Esc</td><td>ピッカー／メニューを閉じる（ブラウザ依存）</td></tr>
              </tbody>
            </table>
          </div>
        )}

        {tab === "about_line" && (
          <div class="settings-pane setting-group">
            <h2>{tt("menu.menubar.line.about", "LINE情報")}</h2>
            <dl class="about-list">
              <dt>クライアント</dt><dd>linejs-app（Preact再実装、非公式）</dd>
              <dt>バックエンド</dt><dd>{backend.kind}</dd>
              <dt>バージョン</dt><dd>{APP_VERSION}</dd>
              {profile && (<><dt>ログイン中</dt><dd>{profile.displayName}（<span class="mono">{profile.mid}</span>）</dd></>)}
            </dl>
            <p class="muted">E2EE（Letter Sealing）の復号はlinejsバックエンドが担当し、UIは復号済みDTOのみを受け取ります。</p>
          </div>
        )}

        {tab === "extensions" && <ExtensionsPage host={extHost} />}
        {tab === "debug" && <DebugLogPage />}
        {tab === "storage" && <StorageTransferPage backend={backend} />}

        {tab === "connection" && (
          <div class="settings-pane setting-group">
            <h2>接続設定</h2>
            <p class="muted">現在の有効エンドポイント: <span class="mono">{effectiveEndpoint(draft)}</span></p>
            <p class="muted">
              {extension
                ? "Chrome拡張版: host_permissions により通常RPC・LEGY暗号化（legyホストの/enc）・push・オープンチャット・ノート・OBSへ直接通信できます。起動ホストとエンドポイントが異なっても問題ありません。device/loginV3はToken V3系（DESKTOPWIN等）も使えます。"
                : "ブックマークレット版: 起動ページと同一オリジンのRPCのみ通信できます。LEGY暗号化は起動ホストと同一オリジンの/encへ向きます。legacy-opaqueトークンではgf/enc・legyホスト/encとも実サーバー404（2026-12-20実測）で、directが正です。暗号化が404の場合は自動でdirectへ落とします。OBS直接通信はCORSでブロックされます。"}
            </p>

            <label class="field">
              <span>launchHost（ブックマークレット起動ホスト）</span>
              <input value={draft.launchHost} autoComplete="off" onInput={(e) => set("launchHost", (e.currentTarget as HTMLInputElement).value)} />
            </label>
            <label class="field">
              <span>endpoint（RPCエンドポイント。空=launchHostに追従）</span>
              <input value={draft.endpoint} placeholder={draft.launchHost} autoComplete="off" onInput={(e) => set("endpoint", (e.currentTarget as HTMLInputElement).value)} />
            </label>
            {corsMismatch && (
              <div class="warning-box" role="alert">
                ⚠ launchHost（{hostOf(draft.launchHost)}）とendpoint（{hostOf(draft.endpoint)}）が食い違っています。
                {userscriptGm
                  ? "RPCはGM経由で届きますが、PUSHは別オリジンでは受信できません（同一オリジンのendpointを推奨）。"
                  : "起動ページと異なるオリジンへのRPCはCORSでブロックされる可能性があります。"}
              </div>
            )}

            <label class="field">
              <span>legyMode（LEGY暗号化）</span>
              <select value={draft.legyMode} onChange={(e) => set("legyMode", (e.currentTarget as HTMLSelectElement).value as LegyMode)}>
                <option value="auto">auto（トークン種別に従う。legacy-opaqueはdirect）</option>
                <option value="always">always（常にLEGY）</option>
                <option value="never">never（LEGYを使わない）</option>
              </select>
            </label>
            <label class="field">
              <span>legyEndpoint（空=RPCホストの/encに追従）</span>
              <input value={draft.legyEndpoint} placeholder={`https://${hostOf(effectiveEndpoint(draft))}/enc`} autoComplete="off" onInput={(e) => set("legyEndpoint", (e.currentTarget as HTMLInputElement).value)} />
            </label>
            <label class="field">
              <span>device</span>
              <select value={draft.device} onChange={(e) => set("device", (e.currentTarget as HTMLSelectElement).value as DeviceKind)}>
                {DEVICES.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
            <label class="field">
              <span>loginV3（Token V3）</span>
              <select value={draft.loginV3} onChange={(e) => set("loginV3", (e.currentTarget as HTMLSelectElement).value as LoginV3Mode)}>
                <option value="follow">follow（deviceに従う）</option>
                <option value="on">on（V3を要求）</option>
                <option value="off">off（V3を使わない）</option>
              </select>
            </label>

            <label class="field">
              <span>obsMode（メディア送受信）</span>
              <select value={draft.obsMode} onChange={(e) => set("obsMode", (e.currentTarget as HTMLSelectElement).value as ObsMode)}>
                <option value="disabled">disabled（メディア送受信なし）</option>
                <option value="proxy">proxy（自前proxy経由）</option>
                <option value="direct" disabled={!hasCrossOriginFetch()}>
                  direct（OBSへ直接通信{extension ? "、拡張版の既定" : userscriptGm ? "、userscript版の既定" : "、Chrome拡張版・userscript版のみ"}）
                </option>
              </select>
            </label>
            <p class="muted">
              {extension
                ? "Chrome拡張版では host_permissions によりOBSへ直接通信できます（CORS回避）。TalkのE2EEメディアは暗号化した上でアップロードされます。"
                : userscriptGm
                  ? "userscript版では GM_xmlhttpRequest 経由でOBSへ直接通信できます（CORS回避）。アップロード進捗は表示されません（不定表示）。TalkのE2EEメディアは暗号化した上でアップロードされます。"
                  : "ブックマークレット版ではOBSへの直接通信はCORSでブロックされるため direct は使えません。自前proxyを指定するか、Chrome拡張版・userscript版を使ってください。"}
            </p>
            {draft.obsMode === "proxy" && (
              <>
                <div class="warning-box" role="alert">
                  ⚠ 認証headerがproxy運営者に見える。自分で建てたproxy以外を指定しないでください。
                </div>
                <label class="field">
                  <span>obsProxyUrl（自前proxyのベースURL）</span>
                  <input value={draft.obsProxyUrl} placeholder="https://your-proxy.example" autoComplete="off" onInput={(e) => set("obsProxyUrl", (e.currentTarget as HTMLInputElement).value)} />
                </label>
              </>
            )}
            {draft.obsMode !== "proxy" && (
              <label class="field">
                <span>obsProxyUrl</span>
                <input value={draft.obsProxyUrl} disabled placeholder="（proxy選択時のみ）" />
              </label>
            )}

            <label class="field">
              <span>backendKind</span>
              <select value={draft.backendKind} onChange={(e) => set("backendKind", (e.currentTarget as HTMLSelectElement).value as ConnectionSettings["backendKind"])}>
                <option value="linejs">linejs</option>
                <option value="mock">mock</option>
              </select>
            </label>
            {kindChanged && <p class="muted">backendKindの変更は再読み込み後に反映されます。</p>}

            {saveError && <div class="error-box" role="alert">{saveError}</div>}
            {savedMsg && <div class="notice-box" role="status">{savedMsg}</div>}
            <footer class="settings-footer footer">
              <div class="button-group">
                <button type="button" class="btn btn-outline button-cancel" onClick={() => { setDraft(conn); setSavedMsg(""); setSaveError(""); }}>
                  {tt("common.btn.cancel", "キャンセル")}
                </button>
                {kindChanged && savedMsg && (
                  <button type="button" class="btn btn-outline" onClick={() => location.reload()}>再読み込み</button>
                )}
                <button type="button" class="btn btn-primary button-confirm" disabled={saving} onClick={() => void save()}>
                  {saving ? tt("keep.desc.saving", "保存中...") : tt("common.btn.save", "保存")}
                </button>
              </div>
            </footer>
          </div>
        )}
      </div>
      {profileEditOpen && profile && (
        <ProfileEditDialog
          backend={backend}
          profile={profile}
          onClose={() => setProfileEditOpen(false)}
          onUpdated={onProfileUpdated}
        />
      )}
    </section>
  );
}
