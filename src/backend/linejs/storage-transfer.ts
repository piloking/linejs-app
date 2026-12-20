// JSON export / import format for BrowserStorage (設定 > storage).
//
// The exported file contains EVERY storage entry, including authToken,
// refreshToken and E2EE keys (user direction 2026-12-21: authToken込み,
// with a warning in the UI). It is a credential file: anyone holding it
// can act as the account. Nothing here logs values; error messages name
// keys only, never values.
//
// Format (version 1):
//   {
//     "format": "linejs-app-storage",
//     "version": 1,
//     "exportedAt": "<ISO 8601>",
//     "appVersion": "0.8.3",
//     "entries": { "<key>": <JSON value>, ... }
//   }
// Import also accepts a bare entries object ({ "<key>": <value>, ... })
// so hand-assembled files work, but validates every key/value either way.

export const STORAGE_EXPORT_FORMAT = "linejs-app-storage";
export const STORAGE_EXPORT_VERSION = 1;

/** Import refuses files larger than this (checked by the UI on File.size). */
export const STORAGE_IMPORT_MAX_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const MAX_KEY_LENGTH = 512;
const MAX_DEPTH = 64;

import type { StorageImportMode } from "../types";

export type { StorageImportMode };

export interface ParsedStorageExport {
  entries: Record<string, unknown>;
  /** ISO timestamp from the envelope, when present. */
  exportedAt?: string;
  /** True when the file used the envelope format (vs a bare entries map). */
  enveloped: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Throw unless `value` survives a JSON round trip unchanged. `where` is a
 * key path used in the error message (key names only, never values).
 */
export function assertJsonValue(value: unknown, where: string, depth = 0): void {
  if (depth > MAX_DEPTH) throw new Error(`${where}: ネストが深すぎます`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${where}: 有限でない数値はJSON化できません`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertJsonValue(item, `${where}[${i}]`, depth + 1));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__") throw new Error(`${where}: "__proto__" キーは取り込めません`);
      assertJsonValue(item, `${where}.${key}`, depth + 1);
    }
    return;
  }
  throw new Error(`${where}: JSON化できない値（${typeof value}）が含まれています`);
}

function validateEntries(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error("entries がオブジェクトではありません");
  }
  const keys = Object.keys(raw);
  if (keys.length > MAX_ENTRIES) {
    throw new Error(`キーが多すぎます（${keys.length}件、上限${MAX_ENTRIES}件）`);
  }
  const entries: Record<string, unknown> = {};
  for (const key of keys) {
    if (!key || key.length > MAX_KEY_LENGTH) {
      throw new Error(`不正なキーがあります（長さ${key.length}）`);
    }
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error(`キー "${key}" は取り込めません`);
    }
    assertJsonValue(raw[key], key);
    entries[key] = raw[key];
  }
  return entries;
}

/** Serialize all entries to the export JSON text. Throws on non-JSON values. */
export function serializeStorageExport(
  entries: Record<string, unknown>,
  opts: { exportedAt?: string; appVersion?: string } = {},
): string {
  const validated = validateEntries(entries);
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(validated).sort()) sorted[key] = validated[key];
  return JSON.stringify(
    {
      format: STORAGE_EXPORT_FORMAT,
      version: STORAGE_EXPORT_VERSION,
      exportedAt: opts.exportedAt ?? new Date().toISOString(),
      ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
      entries: sorted,
    },
    null,
    2,
  ) + "\n";
}

/**
 * Parse and validate an import file's text. Throws a Japanese Error
 * (key names only, no values) when the file is not a valid export;
 * callers must not touch storage in that case.
 */
export function parseStorageExport(text: string): ParsedStorageExport {
  if (text.length > STORAGE_IMPORT_MAX_BYTES) {
    throw new Error(`ファイルが大きすぎます（上限${Math.floor(STORAGE_IMPORT_MAX_BYTES / 1024 / 1024)}MB）`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("JSONとして読めませんでした");
  }
  if (!isPlainObject(data)) {
    throw new Error("トップレベルがオブジェクトではありません");
  }
  if ("format" in data || "entries" in data) {
    if (data.format !== STORAGE_EXPORT_FORMAT) {
      throw new Error(`format が "${STORAGE_EXPORT_FORMAT}" ではありません`);
    }
    if (data.version !== STORAGE_EXPORT_VERSION) {
      throw new Error(`未対応のversionです（${String(data.version)}）`);
    }
    return {
      entries: validateEntries(data.entries),
      exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : undefined,
      enveloped: true,
    };
  }
  return { entries: validateEntries(data), enveloped: false };
}
