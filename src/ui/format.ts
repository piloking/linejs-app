import { fillParams, t } from "../i18n";

/** t() with a Japanese fallback when the key does not exist (or is empty) in any pack. */
export function tt(key: string, fallback: string, params: Record<string, string | number> = {}): string {
  const s = t(key, params);
  return s === key || s === "" ? fillParams(fallback, params) : s;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return tt("common.today", "今日");
  if (diff === 1) return tt("common.yesterday", "昨日");
  const week = [tt("common.sunday.short", "日"), tt("common.monday.short", "月"), tt("common.tuesday.short", "火"), tt("common.wednesday.short", "水"), tt("common.thursday.short", "木"), tt("common.friday.short", "金"), tt("common.saturday.short", "土")][d.getDay()];
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日(${week})`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${week})`;
}

/** Chat-list timestamp: time today, 昨日, weekday within a week, else date. */
export function formatListTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return formatTime(ts);
  if (diff === 1) return tt("common.yesterday", "昨日");
  if (diff < 7) return [tt("common.sunday", "日曜日"), tt("common.monday", "月曜日"), tt("common.tuesday", "火曜日"), tt("common.wednesday", "水曜日"), tt("common.thursday", "木曜日"), tt("common.friday", "金曜日"), tt("common.saturday", "土曜日")][d.getDay()];
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

export function formatSize(bytes?: number): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatDuration(sec?: number): string {
  if (sec == null) return "";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${pad(s)}`;
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
