import { useEffect, useRef, useState } from "preact/hooks";
import { BUNDLED_EXTENSIONS } from "../extensions/bundled";
import { compareVersions, type ExtensionHost } from "../extensions/host";
import { validateWebManifest } from "../extensions/manifest";
import { probeWebManifest } from "../extensions/runtime";
import {
  BUTTON_LOCATION_DESCRIPTIONS,
  DANGEROUS_SCOPES,
  SCOPE_DESCRIPTIONS,
  type ExtManifest,
  type InstalledExtension,
} from "../extensions/types";
import { errText, tt } from "./format";
import { PopupShell } from "./components";

interface PendingInstall {
  manifest: ExtManifest;
  /** zip install */
  files?: Record<string, Uint8Array>;
  /** web install (URL of the .html page) */
  webUrl?: string;
  existing?: InstalledExtension;
  bundled?: boolean;
}

export function ExtensionsPage({ host }: { host: ExtensionHost | null }) {
  const [, setTick] = useState(0);
  const [pending, setPending] = useState<PendingInstall | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [webUrl, setWebUrl] = useState("");
  const [probing, setProbing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => host?.subscribe(() => setTick((v) => v + 1)), [host]);

  if (!host) return <div class="settings-pane"><h2>拡張機能</h2><p class="muted">{tt("common.loading", "読み込み中...")}</p></div>;
  const records = host.records();
  const installedIds = new Set(records.map((r) => r.id));

  const inspect = async (bytes: Uint8Array, bundled = false) => {
    setError("");
    setNotice("");
    try {
      const result = await host.inspectZip(bytes);
      setPending({ ...result, bundled });
    } catch (e) {
      setError(errText(e));
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    await inspect(new Uint8Array(await file.arrayBuffer()));
  };

  // Web install: load the page in a hidden probe iframe to collect
  // its manifest (probeWebManifest always removes the iframe), then
  // show the same approval dialog as zip installs. Denying/cancelling
  // leaves no iframe behind; approving installs and starts the
  // resident guest.
  const inspectWeb = async () => {
    const url = webUrl.trim();
    if (!url || probing) return;
    setError("");
    setNotice("");
    setProbing(true);
    try {
      const probe = await probeWebManifest(url);
      const manifest = validateWebManifest(probe.manifest);
      setPending({
        manifest,
        webUrl: probe.url,
        existing: records.find((r) => r.id === manifest.id),
      });
    } catch (e) {
      setError(errText(e));
    } finally {
      setProbing(false);
    }
  };

  const approve = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const record = pending.webUrl
        ? await host.installWeb({ url: pending.webUrl, manifest: pending.manifest })
        : await host.install(pending.files!, { bundled: pending.bundled });
      setNotice(`${record.manifest.name} v${record.manifest.version} を${pending.existing ? "更新" : tt("desktop.installer.button.install", "インストール")}しました。`);
      setPending(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="settings-pane ext-page">
      <h2>拡張機能</h2>
      <p class="muted">
        zip形式（.lineext.zip）またはURL（.htmlページ）の拡張をインストールできます。拡張は隔離環境（sandbox iframe / Worker / URLページのiframe）で動作し、
        承認したスコープの範囲でのみLINE操作ができます。トークンやE2EE鍵にはアクセスできません。
      </p>
      <p>
        拡張機能の作成方法:{" "}
        <a href="https://github.com/piloking/linejs-app/blob/main/docs/EXTENSIONS.md" target="_blank" rel="noopener noreferrer">
          docs/EXTENSIONS.md
        </a>
        {" / "}
        <a href="https://github.com/piloking/linejs-app/blob/main/docs/WEB-EXTENSIONS.md" target="_blank" rel="noopener noreferrer">
          docs/WEB-EXTENSIONS.md
        </a>
      </p>

      {error && <div class="error-box" role="alert">{error}</div>}
      {notice && <div class="notice-box" role="status">{notice}</div>}

      <details class="ext-section" open>
        <summary>zipからインストール</summary>
        <div class="ext-section-body">
          <input
            ref={fileRef}
            type="file"
            accept=".zip,.lineext.zip,application/zip"
            class="ext-file-input"
            aria-label="拡張zipファイル"
            onChange={(e) => void onFile((e.currentTarget as HTMLInputElement).files?.[0])}
          />
          <p class="muted">同じidのzipを再インストールすると更新になります（スコープは再承認）。</p>
        </div>
      </details>

      <details class="ext-section" open>
        <summary>URLからインストール（ウェブ拡張）</summary>
        <div class="ext-section-body">
          <div class="ext-url-row">
            <input
              type="url"
              value={webUrl}
              placeholder="https://example.com/my-extension.html"
              aria-label="ウェブ拡張のURL"
              onInput={(e) => setWebUrl((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => { if (e.key === "Enter") void inspectWeb(); }}
            />
            <button
              type="button"
              class="btn btn-outline btn-small ext-touch-btn"
              disabled={probing || !webUrl.trim()}
              onClick={() => void inspectWeb()}
            >
              {probing ? "読み込み中..." : "読み込む"}
            </button>
          </div>
          <p class="muted">
            lineextweb.jsを読み込んで lineext.init(manifest) を呼ぶ.htmlページのURLを指定します。
            ページを読み込んでmanifestを確認し、権限を承認すると通常の拡張として常駐します
            （panel/buttons/customTabも使えます）。同じidのURLを再インストールすると更新になります。
          </p>
        </div>
      </details>

      <details class="ext-section" open>
        <summary>同梱拡張</summary>
        <div class="ext-section-body">
          {BUNDLED_EXTENSIONS.map((bundled) => {
            const installed = records.find((r) => r.id === bundled.id);
            const updateAvailable = installed !== undefined &&
              compareVersions(bundled.version, installed.manifest.version) > 0;
            return (
            <div key={bundled.id} class="ext-row">
              <div class="ext-row-main">
                <div class="ext-row-name">{bundled.name} <span class="muted">v{bundled.version}</span></div>
                <div class="muted">{bundled.description}</div>
                {installed && (
                  <div class="muted">
                    インストール済み v{installed.manifest.version}
                    {updateAvailable ? "（更新あり。再インストールで更新、スコープが増えていなければ起動時に自動更新）" : ""}
                  </div>
                )}
              </div>
              <button
                type="button"
                class="btn btn-outline btn-small ext-touch-btn"
                onClick={() => void inspect(bundled.buildZip(), true)}
              >
                {updateAvailable ? "更新" : installedIds.has(bundled.id) ? "再インストール" : tt("desktop.installer.button.install", "インストール")}
              </button>
            </div>
            );
          })}
        </div>
      </details>

      <details class="ext-section" open>
        <summary>インストール済み（{records.length}）</summary>
        <div class="ext-section-body">
          {records.length === 0 && <p class="muted">まだ拡張がインストールされていません。</p>}
          {records.map((record) => (
            <InstalledRow key={record.id} host={host} record={record} onError={setError} />
          ))}
        </div>
      </details>

      {pending && (
        <PopupShell
          title={pending.existing ? "拡張の更新" : "拡張のインストール"}
          onClose={() => setPending(null)}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel" disabled={busy} onClick={() => setPending(null)}>
                
                {tt("common.btn.cancel", "キャンセル")}
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm" disabled={busy} onClick={() => void approve()}>
                承認して{pending.existing ? "更新" : tt("desktop.installer.button.install", "インストール")}
              </button>
            </>
          )}
        >
            <p>
              <strong>{pending.manifest.name}</strong> v{pending.manifest.version}
              {pending.existing && <>（現在 v{pending.existing.manifest.version}）</>}
              <span class="muted"> — {pending.manifest.id}</span>
            </p>
            {pending.manifest.description && <p class="muted">{pending.manifest.description}</p>}
            {pending.webUrl && (
              <p class="muted">
                URL: <span class="mono">{pending.webUrl}</span><br />
                承認すると、このURLのページが常駐し、承認範囲内のスコープで
                将来更新されたコードにも効きます。スコープ等が拡大した場合は
                接続されず、再インストールでの再承認が必要です。
              </p>
            )}
            <p>この拡張は次の権限を要求しています:</p>
            <ul class="ext-scope-list">
              {pending.manifest.scopes.map((scope) => {
                const isNew = pending.existing && !pending.existing.manifest.scopes.includes(scope);
                return (
                  <li key={scope} class={DANGEROUS_SCOPES.has(scope) ? "ext-scope-danger" : ""}>
                    <code>{scope}</code> {SCOPE_DESCRIPTIONS[scope]}
                    {DANGEROUS_SCOPES.has(scope) && <strong>（要注意）</strong>}
                    {isNew && <strong>（新規）</strong>}
                  </li>
                );
              })}
              {pending.manifest.scopes.length === 0 && <li class="muted">権限なし</li>}
            </ul>
            {pending.manifest.networkHosts && (
              <p class="muted">通信先host: {pending.manifest.networkHosts.join(", ")}</p>
            )}
            {pending.manifest.liff?.apps && (
              <p class="muted">
                LIFFアプリ宣言: {pending.manifest.liff.apps
                  .map((a) => `${a.liffId === "*" ? "任意のliffId（指定ごとに実行時承認）" : a.liffId}（${a.scopes.join(", ")}）`).join(" / ")}
                。実行時にも承認ダイアログが出ます。
              </p>
            )}
            {pending.manifest.ui?.customTabs && (
              <p class="muted">
                カスタムタブ: {pending.manifest.ui.customTabs
                  .map((t) => t.iconUrl ? `${t.label}（${t.iconUrl}）` : t.label).join(" / ")}
              </p>
            )}
            {pending.manifest.ui?.buttons && pending.manifest.ui.buttons.length > 0 && (
              <p class="muted">
                追加メニュー: {[...new Set(pending.manifest.ui.buttons.map((b) => b.location))]
                  .map((loc) => BUTTON_LOCATION_DESCRIPTIONS[loc]).join("、")}
              </p>
            )}
        </PopupShell>
      )}
    </div>
  );
}

function InstalledRow({ host, record, onError }: {
  host: ExtensionHost;
  record: InstalledExtension;
  onError: (msg: string) => void;
}) {
  const { manifest } = record;
  const run = (fn: () => Promise<void>) => { void fn().catch((e) => onError(errText(e))); };
  return (
    <div class="ext-installed">
      <div class="ext-row">
        <div class="ext-row-main">
          <div class="ext-row-name">
            {manifest.name} <span class="muted">v{manifest.version}</span>
            {record.bundled && <span class="ext-badge">同梱</span>}
            {record.web && <span class="ext-badge">ウェブ</span>}
            {!record.enabled && <span class="ext-badge ext-badge-off">無効</span>}
          </div>
          <div class="muted">{manifest.description ?? manifest.id}</div>
          {record.web && <div class="muted mono">{record.web.url}</div>}
          <div class="muted ext-scopes">{manifest.scopes.join(" / ")}</div>
        </div>
        <label class="ext-switch">
          <input
            type="checkbox"
            checked={record.enabled}
            aria-label={`${manifest.name} を有効化`}
            onChange={(e) => run(() => host.setEnabled(record.id, (e.currentTarget as HTMLInputElement).checked))}
          />
          有効
        </label>
      </div>
      <div class="ext-actions">
        {manifest.ui?.panel && record.enabled && (
          <button type="button" class="btn btn-outline btn-small ext-touch-btn"
            onClick={() => run(() => host.callApi(record.id, "ui.openPanel", {}).then(() => undefined))}>
            パネルを開く
          </button>
        )}
        <button type="button" class="btn btn-ghost btn-small ext-touch-btn"
          onClick={() => { host.restart(record.id); }}>
          
          {tt("msgbox.btn.restart", "再起動")}
        </button>
        <button type="button" class="btn btn-danger-outline btn-small ext-touch-btn"
          onClick={() => {
            if (confirm(`${manifest.name} を削除しますか？保存データも削除されます。`)) {
              run(() => host.uninstall(record.id));
            }
          }}>
          
          {tt("common.menu.delete", "削除")}
        </button>
      </div>
      {manifest.options && Object.keys(manifest.options).length > 0 && (
        <details class="ext-options">
          <summary>{tt("chat.menu.settings", "設定")}</summary>
          <div class="ext-options-body">
            {Object.entries(manifest.options).map(([key, opt]) => (
              <OptionField key={key} host={host} record={record} optionKey={key} onError={onError} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

function OptionField({ host, record, optionKey, onError }: {
  host: ExtensionHost;
  record: InstalledExtension;
  optionKey: string;
  onError: (msg: string) => void;
}) {
  const opt = record.manifest.options![optionKey];
  const value = record.options[optionKey];
  const [draft, setDraft] = useState<string>(
    opt.type === "stringList" ? (Array.isArray(value) ? value.join("\n") : "") : String(value ?? ""),
  );
  useEffect(() => {
    setDraft(opt.type === "stringList" ? (Array.isArray(value) ? value.join("\n") : "") : String(value ?? ""));
  }, [value, opt.type]);

  const save = (next: unknown) => {
    void host.setOption(record.id, optionKey, next).catch((e) => onError(errText(e)));
  };

  if (opt.type === "boolean") {
    return (
      <label class="check-row ext-option">
        <input type="checkbox" checked={Boolean(value)}
          onChange={(e) => save((e.currentTarget as HTMLInputElement).checked)} />
        <span>{opt.label}{opt.description && <span class="muted"> — {opt.description}</span>}</span>
      </label>
    );
  }
  if (opt.type === "select") {
    return (
      <label class="field ext-option">
        <span>{opt.label}</span>
        <select value={String(value ?? "")} onChange={(e) => save((e.currentTarget as HTMLSelectElement).value)}>
          {opt.choices?.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        {opt.description && <span class="muted">{opt.description}</span>}
      </label>
    );
  }
  return (
    <div class="field ext-option">
      <span>{opt.label}</span>
      {opt.type === "stringList" ? (
        <textarea rows={3} value={draft} placeholder="1行に1つ"
          onInput={(e) => setDraft((e.currentTarget as HTMLTextAreaElement).value)} />
      ) : (
        <input
          type={opt.type === "number" ? "number" : "text"}
          value={draft}
          min={opt.min}
          max={opt.max}
          onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
        />
      )}
      {opt.description && <span class="muted">{opt.description}</span>}
      <button type="button" class="btn btn-outline btn-small ext-touch-btn"
        onClick={() => save(
          opt.type === "number" ? Number(draft)
            : opt.type === "stringList" ? draft.split("\n").map((s) => s.trim()).filter(Boolean)
            : draft,
        )}>
        
        {tt("common.btn.save", "保存")}
      </button>
    </div>
  );
}
