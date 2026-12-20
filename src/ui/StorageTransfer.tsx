// 設定 > storage: JSON export / import of the whole linejs storage,
// authToken / refreshToken / E2EE keys included (user direction
// 2026-12-21). Both directions warn and ask for confirmation first;
// values are never shown on screen or written to the debug log.
import { useRef, useState } from "preact/hooks";
import type { LineBackend, StorageImportMode } from "../backend/types";
import {
  parseStorageExport,
  serializeStorageExport,
  STORAGE_IMPORT_MAX_BYTES,
  type ParsedStorageExport,
} from "../backend/linejs/storage-transfer";
import { APP_VERSION } from "../version";
import { errText } from "./format";

const WARNING =
  "このファイルにはauthToken・refreshToken・E2EE鍵など、アカウントそのものとして使える認証情報が平文で含まれます。" +
  "他人に渡したり、共有フォルダやクラウドへ置いたりしないでください。";

function download(name: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  // Older Safari / jsdom: FileReader fallback.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("ファイルを読めませんでした"));
    reader.readAsText(file);
  });
}

function exportFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `linejs-app-storage-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
}

export function StorageTransferPage({ backend }: { backend: LineBackend }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<{ fileName: string; parsed: ParsedStorageExport } | null>(null);
  const [mode, setMode] = useState<StorageImportMode>("replace");
  const [imported, setImported] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    if (!window.confirm(`storageをエクスポートしますか？\n\n⚠ ${WARNING}`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const entries = await backend.exportStorage();
      const text = serializeStorageExport(entries, { appVersion: APP_VERSION });
      download(exportFilename(), text);
      setNotice(`${Object.keys(entries).length}件のキーをエクスポートしました。ファイルの保管に注意してください。`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (file: File | undefined) => {
    setError("");
    setNotice("");
    setPending(null);
    setImported(false);
    if (!file) return;
    if (file.size > STORAGE_IMPORT_MAX_BYTES) {
      setError(`ファイルが大きすぎます（上限${Math.floor(STORAGE_IMPORT_MAX_BYTES / 1024 / 1024)}MB）`);
      return;
    }
    try {
      // Format validation happens here, before anything touches storage.
      const parsed = parseStorageExport(await readFileText(file));
      setPending({ fileName: file.name, parsed });
    } catch (e) {
      setError(`取り込めません: ${errText(e)}`);
    }
  };

  const doImport = async () => {
    if (!pending) return;
    const count = Object.keys(pending.parsed.entries).length;
    const modeText = mode === "replace"
      ? "既存のstorageを全て消してから取り込みます（全置換）"
      : "同じキーは上書きし、それ以外の既存キーは残します（上書きマージ）";
    if (!window.confirm(
      `storageをインポートしますか？（${count}件）\n${modeText}。\n\n⚠ ${WARNING}\n` +
      "出所の分からないファイルを取り込むと、アカウントを乗っ取られる可能性があります。",
    )) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const importedCount = await backend.importStorage(pending.parsed.entries, mode);
      setPending(null);
      setImported(true);
      setNotice(`${importedCount}件のキーを取り込みました。反映するには再読み込みしてください。`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const pendingCount = pending ? Object.keys(pending.parsed.entries).length : 0;
  const pendingHasAuth = pending ? "authToken" in pending.parsed.entries : false;

  return (
    <div class="settings-pane setting-group">
      <h2>storage</h2>
      <p class="muted">
        linejsのstorage（IndexedDB / localStorageフォールバック）全キーをJSONで
        エクスポート／インポートします。端末・ブラウザ間の移行やバックアップ用です。
      </p>
      <div class="warning-box" role="alert">⚠ {WARNING}</div>

      <h3>エクスポート</h3>
      <p class="muted">authToken・refreshToken・E2EE鍵を含む全キーをJSONファイルとしてダウンロードします。</p>
      <button type="button" class="btn btn-outline" disabled={busy} onClick={() => void doExport()}>
        storageをエクスポート（JSON）
      </button>

      <h3>インポート</h3>
      <p class="muted">
        エクスポートしたJSONファイルを取り込みます。形式が不正なファイルは取り込みません。
        取り込み後は再読み込みが必要です。
      </p>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        aria-label="storageインポートファイル"
        onChange={(e) => void onFile((e.currentTarget as HTMLInputElement).files?.[0])}
      />
      {pending && (
        <div class="storage-import-pending">
          <p>
            {pending.fileName}: {pendingCount}件のキー
            {pendingHasAuth ? "（authToken含む）" : "（authTokenなし）"}
            {pending.parsed.exportedAt ? `、エクスポート日時 ${pending.parsed.exportedAt}` : ""}
          </p>
          <fieldset class="field">
            <legend>取り込み方法</legend>
            <label class="radio-row">
              <input type="radio" name="storageImportMode" checked={mode === "replace"}
                onChange={() => setMode("replace")} />
              全置換（既存のstorageを全て消してから取り込む。移行・復元用、推奨）
            </label>
            <label class="radio-row">
              <input type="radio" name="storageImportMode" checked={mode === "merge"}
                onChange={() => setMode("merge")} />
              上書きマージ（同じキーは上書き、それ以外の既存キーは残す）
            </label>
          </fieldset>
          <div class="warning-box" role="alert">⚠ {WARNING}</div>
          <button type="button" class="btn btn-danger-outline" disabled={busy} onClick={() => void doImport()}>
            インポートを実行
          </button>
        </div>
      )}

      {error && <div class="error-box" role="alert">{error}</div>}
      {notice && <div class="notice-box" role="status">{notice}</div>}
      {imported && (
        <button type="button" class="btn btn-primary" onClick={() => location.reload()}>
          再読み込みして反映
        </button>
      )}
    </div>
  );
}
