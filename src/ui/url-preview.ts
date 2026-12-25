import { effectiveEndpoint, loadSettings, loadUi } from "../state/settings";
import { appFetch, isLocalOrPrivateUrl } from "../fetch-router";
import { tokenizeLinks } from "./links";

/**
 * URL preview (official Chrome extension form): the text message
 * component collects autolinked URLs (deduped, max 5) and each card
 * fetches GET {legy}/sc/api/v2/pageinfo/get?url=<url>&caller=LINE_CHROME
 * with Accept-Language: <locale>. Response: { result: { title,
 * summary, image_source } }. No auth header is attached by the
 * official client (plain axios GET). Retry: up to 3 attempts except
 * for 400/403/404/408/413/414/422/451, exponential backoff capped
 * at 8s; results are cached for the session (staleTime/cacheTime
 * Infinity in the official query).
 */
export interface UrlPreviewData {
  title: string;
  description: string;
  image?: string;
  url: string;
}

const NO_RETRY_STATUS = new Set([400, 403, 404, 408, 413, 414, 422, 451]);

/** http/https URLs in text, deduped, max 5 (official slice(0, 5)). */
export function extractPreviewUrls(text: string): string[] {
  const urls: string[] = [];
  for (const seg of tokenizeLinks(text)) {
    if (seg.href && /^https?:\/\//i.test(seg.href) && !urls.includes(seg.href)) {
      urls.push(seg.href);
      if (urls.length >= 5) break;
    }
  }
  return urls;
}

export function pageInfoUrl(base: string, url: string): string {
  const origin = /^https?:\/\//i.test(base) ? base.replace(/\/$/, "") : `https://${base}`;
  return `${origin}/sc/api/v2/pageinfo/get?url=${encodeURIComponent(url)}&caller=LINE_CHROME`;
}

export function parsePageInfo(json: unknown, url: string): UrlPreviewData | null {
  const result = (json as { result?: { title?: unknown; summary?: unknown; image_source?: unknown } })?.result;
  if (!result || typeof result.title !== "string" || !result.title) return null;
  return {
    title: result.title,
    description: typeof result.summary === "string" ? result.summary : "",
    image: typeof result.image_source === "string" && result.image_source ? result.image_source : undefined,
    url,
  };
}

const cache = new Map<string, Promise<UrlPreviewData | null>>();

export function fetchUrlPreview(url: string): Promise<UrlPreviewData | null> {
  const locale = loadUi().locale;
  const key = `${locale}\n${url}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const endpoint = effectiveEndpoint(loadSettings());
      const target = pageInfoUrl(endpoint, url);
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await appFetch(target, { headers: { "Accept-Language": locale } }, {
            // User-configured (mock) endpoint: private-host exception.
            allowPrivateHost: isLocalOrPrivateUrl(endpoint),
          });
          if (!res.ok) {
            if (NO_RETRY_STATUS.has(res.status) || attempt === 2) return null;
          } else {
            return parsePageInfo(await res.json(), url);
          }
        } catch {
          if (attempt === 2) return null;
        }
        await new Promise((r) => setTimeout(r, Math.min(2 ** attempt * 1000, 8000)));
      }
      return null;
    })();
    cache.set(key, pending);
  }
  return pending;
}
