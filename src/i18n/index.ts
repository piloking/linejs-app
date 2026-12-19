// Official extension language packs, reused per user direction (2026-12-19).
// ja/en are bundled; other locales lazy-load from i18n/messages_<locale>.json
// relative to the bundle base (extension page / hosting origin).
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
      const res = await fetch(`${baseUrl}i18n/messages_${locale}.json`);
      if (res.ok) packs[locale] = await res.json();
    } catch { /* fall back to ja/en */ }
  }
}
export const getLocale = () => current;

/** t("chat.desc.xxx", {1: "foo"}) — %1..%9 and %n placeholders. */
export function t(key: string, params: Record<string, string | number> = {}): string {
  let s = packs[current]?.[key] ?? packs.ja[key] ?? packs.en[key] ?? key;
  for (const [k, v] of Object.entries(params)) s = s.split(`%${k}`).join(String(v));
  return s;
}
