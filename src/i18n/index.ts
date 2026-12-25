// Official extension language packs, reused per user direction (2026-12-19).
// ja/en are bundled; other locales lazy-load from i18n/messages_<locale>.json
// relative to the bundle base (extension page / hosting origin).
import { appFetch } from "../fetch-router";
import ja from "../../public/i18n/messages_ja.json";
import en from "../../public/i18n/messages_en.json";

export const LOCALES = ["ja", "en", "ko", "th", "ru", "id", "tr", "es", "es_419", "es_ES", "zh_CN", "zh_TW"] as const;
type Pack = Record<string, string>;
const packs: Record<string, Pack> = { ja: ja as Pack, en: en as Pack };
let current = "ja";

export async function setLocale(locale: string, baseUrl = ""): Promise<void> {
  current = locale;
  if (!packs[locale]) {
    try {
      const res = await appFetch(`${baseUrl}i18n/messages_${locale}.json`);
      if (res.ok) packs[locale] = await res.json();
    } catch { /* fall back to ja/en */ }
  }
}
export const getLocale = () => current;

/** Substitute %1..%9 / %n / %d placeholders in one pass (values are not re-scanned). */
export function fillParams(s: string, params: Record<string, string | number>): string {
  return s.replace(/%([0-9a-zA-Z])/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** t("chat.desc.xxx", {1: "foo"}) — %1..%9 and %n placeholders. */
export function t(key: string, params: Record<string, string | number> = {}): string {
  // Empty-string values (e.g. 137 keys in ko) count as missing, not as "".
  const s = [packs[current]?.[key], packs.ja[key], packs.en[key]].find((v) => v) ?? key;
  return fillParams(s, params);
}
