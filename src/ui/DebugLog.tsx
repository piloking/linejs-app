// 設定 > ログ: debug log viewer.
// Entries are masked at capture time (debug/log.ts); mid / message
// bodies may still be present, so download asks for confirmation.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { formatLogText, logStore, type LogEntry, type LogLevel } from "../debug/log";
import {
  grantKey,
  loadLiffGrants,
  revokeAllLiffGrants,
  revokeLiffGrant,
} from "../extensions/liff";
import {
  loadWebGrants,
  revokeAllWebGrants,
  revokeWebGrant,
  webGrantKey,
} from "../extensions/web";
import { tt } from "./format";

const LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];

function download(name: string, text: string, type: string) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DebugLogPage() {
  const [entries, setEntries] = useState<LogEntry[]>(() => logStore.entries());
  const [levels, setLevels] = useState<Set<LogLevel>>(new Set(LEVELS));
  const [query, setQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [cap, setCap] = useState(logStore.cap);
  const [consoleOutput, setConsoleOutput] = useState(logStore.consoleOutput);
  const [notice, setNotice] = useState("");
  const [grants, setGrants] = useState(loadLiffGrants);
  const [webGrants, setWebGrants] = useState(loadWebGrants);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => logStore.subscribe(() => setEntries(logStore.entries())), []);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) =>
      levels.has(e.level) &&
      (!q || `${e.source} ${e.message} ${e.detail ?? ""}`.toLowerCase().includes(q)));
  }, [entries, levels, query]);

  useEffect(() => {
    if (autoScroll && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [filtered.length, autoScroll]);

  const confirmDownload = () =>
    window.confirm(
      "ログにはmidやメッセージ本文が含まれる場合があります（トークン・認証ヘッダ・E2EE鍵はマスク済み）。ダウンロードしますか？",
    );

  return (
    <div class="settings-pane debug-log-page">
      <h2>ログ</h2>
      <p class="muted">
        linejsの内部ログ・RPC（メソッド/パス/ステータスのみ）・pushイベント・console出力を表示します。
        トークン・認証ヘッダ・E2EE鍵は表示・ダウンロードともマスク済みです。
      </p>
      <div class="debug-log-controls">
        {LEVELS.map((level) => (
          <label key={level} class="check-row">
            <input
              type="checkbox"
              checked={levels.has(level)}
              aria-label={`レベル ${level}`}
              onChange={(e) => {
                const next = new Set(levels);
                if ((e.currentTarget as HTMLInputElement).checked) next.add(level);
                else next.delete(level);
                setLevels(next);
              }}
            />
            {level}
          </label>
        ))}
        <input
          type="search"
          placeholder="ログ検索"
          aria-label="ログ検索"
          value={query}
          onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
        />
        <label class="check-row">
          <input
            type="checkbox"
            checked={autoScroll}
            aria-label="自動スクロール"
            onChange={(e) => setAutoScroll((e.currentTarget as HTMLInputElement).checked)}
          />
          自動スクロール
        </label>
        <label class="check-row">
          <input
            type="checkbox"
            checked={consoleOutput}
            aria-label="console.logへ出力"
            onChange={(e) => {
              const v = (e.currentTarget as HTMLInputElement).checked;
              logStore.setConsoleOutput(v);
              setConsoleOutput(v);
            }}
          />
          console.logへ出力
        </label>
        <label>
          保持件数
          <select
            aria-label="保持件数上限"
            value={String(cap)}
            onChange={(e) => {
              const v = Number((e.currentTarget as HTMLSelectElement).value);
              logStore.setCap(v);
              setCap(logStore.cap);
              setEntries(logStore.entries());
            }}
          >
            {[100, 500, 1000, 5000, 10000].map((v) => (
              <option key={v} value={String(v)}>{v}</option>
            ))}
          </select>
        </label>
      </div>
      <div class="debug-log-actions">
        <button type="button" class="btn btn-outline btn-small"
          onClick={() => {
            void navigator.clipboard?.writeText(formatLogText(filtered))
              .then(() => setNotice("コピーしました"))
              .catch(() => setNotice("コピーできませんでした"));
          }}>{tt("chat.menu.copy", "コピー")}</button>
        <button type="button" class="btn btn-outline btn-small"
          onClick={() => { if (confirmDownload()) download("linejs-app.log", formatLogText(filtered), "text/plain"); }}>
          テキストでダウンロード
        </button>
        <button type="button" class="btn btn-outline btn-small"
          onClick={() => { if (confirmDownload()) download("linejs-app-log.json", JSON.stringify(filtered, null, 2), "application/json"); }}>
          JSONでダウンロード
        </button>
        <button type="button" class="btn btn-ghost btn-small"
          onClick={() => { logStore.clear(); setEntries([]); }}>クリア</button>
        <span class="muted">{filtered.length} / {entries.length} 件</span>
        {notice && <span role="status">{notice}</span>}
      </div>
      <div class="debug-log-list" ref={listRef} role="log" aria-label="デバッグログ">
        {filtered.map((e) => (
          <div key={e.id} class={`debug-log-entry level-${e.level}`}>
            <time>{new Date(e.ts).toLocaleTimeString("ja-JP", { hour12: false })}</time>
            <span class="debug-log-level">{e.level}</span>
            <span class="debug-log-source">{e.source}</span>
            <span class="debug-log-message">{e.message}</span>
            {e.detail && <span class="debug-log-detail">{e.detail}</span>}
          </div>
        ))}
        {filtered.length === 0 && <p class="muted">ログがありません</p>}
      </div>

      <h3>LIFF権限の記憶</h3>
      <p class="muted">
        拡張のLIFFトークン要求で「次回から確認しない」を選んだ承認の一覧です。取り消すと次回から再確認します。
      </p>
      {grants.length === 0 && <p class="muted">記憶された承認はありません</p>}
      {grants.map((g) => {
        const key = grantKey(g.extId, g.liffId, g.scopes, g.contextMid);
        return (
          <div key={key} class="ext-row">
            <div class="ext-row-main">
              <div>{g.extId} / {g.liffId}</div>
              <div class="muted">
                {g.scopes.join(", ")}{g.contextMid ? ` / 文脈 ${g.contextMid}` : " / 文脈なし"}
              </div>
            </div>
            <button type="button" class="btn btn-outline btn-small"
              onClick={() => { revokeLiffGrant(key); setGrants(loadLiffGrants()); }}>
              取り消す
            </button>
          </div>
        );
      })}
      {grants.length > 0 && (
        <button type="button" class="btn btn-ghost btn-small"
          onClick={() => { revokeAllLiffGrants(); setGrants([]); }}>
          すべて取り消す
        </button>
      )}

      <h3>Web拡張の権限の記憶</h3>
      <p class="muted">
        外部Webページ（lineextweb.js）からの拡張権限要求で「次回から確認しない」を選んだ承認の一覧です。取り消すと次回から再確認します。
      </p>
      {webGrants.length === 0 && <p class="muted">記憶された承認はありません</p>}
      {webGrants.map((g) => {
        const key = webGrantKey(g.origin, g.extId);
        return (
          <div key={key} class="ext-row">
            <div class="ext-row-main">
              <div>{g.name}（{g.extId}）</div>
              <div class="muted">
                {g.origin} / {g.scopes.join(", ")}
                {g.networkHosts.length > 0 && ` / networkHosts: ${g.networkHosts.join(", ")}`}
                {g.liffApps.length > 0 &&
                  ` / LIFF: ${g.liffApps.map((a) => `${a.liffId}（${a.scopes.join(", ")}）`).join(", ")}`}
              </div>
            </div>
            <button type="button" class="btn btn-outline btn-small"
              onClick={() => { revokeWebGrant(key); setWebGrants(loadWebGrants()); }}>
              取り消す
            </button>
          </div>
        );
      })}
      {webGrants.length > 0 && (
        <button type="button" class="btn btn-ghost btn-small"
          onClick={() => { revokeAllWebGrants(); setWebGrants([]); }}>
          すべて取り消す
        </button>
      )}
    </div>
  );
}
