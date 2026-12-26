// Talk history download (トーク画面3点メニュー):
//  - txt:  "2026.12.16 水曜日" date line inserted whenever the
//    local date changes, then "HH:MM {名前} {本文}" per message.
//    Non-text kinds use a plain label (画像 / スタンプ / 動画 / …).
//  - thrift JSON: the raw thrift Message structs as a JSON array,
//    with `chunks` removed entirely (E2EE key material /
//    ciphertext never goes into the file). BigInt becomes a decimal
//    string, other binary fields become { $binary: "<base64>" }.
//
// Both walk the whole history through the backend paging API
// (listMessages / listSquareMessages) until no nextCursor remains.
// Raw structs are collected page by page right after each fetch,
// while they are still in the backend raw cache / DB retention
// window, so histories longer than the retention cap still export
// completely. Messages whose raw struct cannot be obtained (local
// unsent placeholders etc.) are counted and reported by the caller;
// they are omitted from the JSON array.

import type { LineBackend, MessageDto } from "../backend/types";

export interface ExportedMessage {
  dto: MessageDto;
  /** Raw thrift Message (square wrapper already unwrapped). */
  raw?: unknown;
}

export interface ExportResult {
  messages: ExportedMessage[];
  /** Messages with no raw struct available (JSON export only). */
  rawMissing: number;
}

const WEEKDAYS = ["日曜日", "月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日"];
const pad = (n: number) => String(n).padStart(2, "0");

/** Body text for one txt line, per message kind. */
export function exportMessageBody(m: MessageDto): string {
  if (m.unsent) return "送信を取り消しました";
  switch (m.kind) {
    case "text":
      if (m.text) return m.text;
      return m.e2eeState === "failed" || m.e2eeState === "no-key"
        ? "復号できませんでした"
        : "";
    case "image": return "画像";
    case "sticker": return "スタンプ";
    case "video": return "動画";
    case "audio": return "音声";
    case "file": return "ファイル";
    case "location": return "位置情報";
    case "contact": return m.contact?.displayName ? `連絡先: ${m.contact.displayName}` : "連絡先";
    case "rich": return m.rich?.altText || m.text || "リッチメッセージ";
    case "call": return "通話";
    case "note": return m.text || "ノート";
    case "flex": return m.flex?.altText || m.text || "Flex";
    case "system": return m.text || "システム";
    default: return m.text || "不明";
  }
}

/**
 * Render messages (any order; sorted oldest -> newest here) as the
 * txt export. A "YYYY.MM.DD 曜日" line precedes the first message
 * of each local date.
 */
export function formatTalkTxt(
  messages: readonly MessageDto[],
  nameOf: (mid: string) => string,
): string {
  const sorted = [...messages].sort((a, b) => a.createdAt - b.createdAt);
  const lines: string[] = [];
  let lastDate = "";
  for (const m of sorted) {
    const d = new Date(m.createdAt);
    const date = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
    if (date !== lastDate) {
      lines.push(`${date} ${WEEKDAYS[d.getDay()]}`);
      lastDate = date;
    }
    lines.push(`${pad(d.getHours())}:${pad(d.getMinutes())} ${nameOf(m.fromMid)} ${exportMessageBody(m)}`);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** Recursively drop `chunks` and make a raw struct JSON-safe. */
export function stripChunksForJson(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) {
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < value.length; i += step) {
      binary += String.fromCharCode(...value.subarray(i, i + step));
    }
    return { $binary: btoa(binary) };
  }
  if (Array.isArray(value)) return value.map(stripChunksForJson);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (key === "chunks" || v === undefined) continue;
      out[key] = stripChunksForJson(v);
    }
    return out;
  }
  return value;
}

/** Thrift JSON export body: array of raw Message structs, chunks removed. */
export function formatThriftJson(messages: readonly ExportedMessage[]): string {
  const raws = [...messages]
    .sort((a, b) => a.dto.createdAt - b.dto.createdAt)
    .filter((m) => m.raw !== undefined)
    .map((m) => stripChunksForJson(m.raw));
  return `${JSON.stringify(raws, null, 2)}\n`;
}

/**
 * Fetch the whole history page by page. With `withRaw`, each
 * message's raw thrift struct is fetched via getRawData right
 * after its page arrives (before retention pruning / cache
 * eviction can drop it).
 */
export async function fetchAllMessagesForExport(
  backend: LineBackend,
  chatMid: string,
  square: boolean,
  options: {
    withRaw: boolean;
    onProgress?: (fetched: number) => void;
  },
): Promise<ExportResult> {
  const byId = new Map<string, ExportedMessage>();
  let rawMissing = 0;
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  for (;;) {
    const page = square
      ? await backend.listSquareMessages(chatMid, cursor)
      : await backend.listMessages(chatMid, cursor);
    let added = 0;
    for (const dto of page.messages) {
      if (byId.has(dto.id)) continue;
      const entry: ExportedMessage = { dto };
      byId.set(dto.id, entry);
      added++;
      if (options.withRaw) {
        try {
          if (!backend.getRawData) throw new Error("getRawData unavailable");
          const raw = await backend.getRawData({
            kind: "message", chatMid, messageId: dto.id, square,
          });
          // Square raw data wraps the Message ({message, fromType,
          // state}); the export is the Message struct itself.
          entry.raw = square && raw && typeof raw === "object" && "message" in raw
            ? (raw as { message: unknown }).message
            : raw;
        } catch {
          rawMissing++;
        }
      }
    }
    options.onProgress?.(byId.size);
    const next = page.nextCursor;
    if (!next || next === cursor || seenCursors.has(next) || added === 0) break;
    seenCursors.add(next);
    cursor = next;
  }
  const messages = [...byId.values()]
    .sort((a, b) => a.dto.createdAt - b.dto.createdAt);
  return { messages, rawMissing };
}

/** File name for an export: chat title, filesystem-hostile chars replaced. */
export function exportFileName(title: string, ext: "txt" | "json"): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "talk";
  return `${base}.${ext}`;
}

/** Trigger a browser download of text content. */
export function downloadTextFile(name: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
