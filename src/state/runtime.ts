// Runtime form detection: Chrome extension page vs bookmarklet / web page.
//
// The extension build runs on a chrome-extension:// origin with
// host_permissions for the LINE hosts (see extension/manifest.json), so
// fetch to obs.line-apps.com is not subject to CORS and OBS "direct" mode
// works there. The bookmarklet runs on a legy error page (same-origin RPC
// only); cross-origin OBS fetch stays CORS-blocked, so OBS there remains
// disabled / user-proxy only.

interface ChromeRuntimeLike {
  runtime?: { id?: string };
}

/** True when running as a Chrome extension page (panel window). */
export function isExtensionRuntime(): boolean {
  try {
    if (typeof location !== "undefined" && location.protocol === "chrome-extension:") {
      return true;
    }
    const chromeLike = (globalThis as { chrome?: ChromeRuntimeLike }).chrome;
    return Boolean(chromeLike?.runtime?.id) &&
      typeof location !== "undefined" &&
      location.protocol.startsWith("chrome-extension");
  } catch {
    return false;
  }
}

/** Hosts covered by the extension manifest's static host_permissions. */
export const EXTENSION_STATIC_HOSTS = new Set([
  "legy.line-apps.com",
  "legy-jp.line-apps.com",
  "legy-backup.line-apps.com",
  "gf.line.naver.jp",
  "gw.line.naver.jp",
  "obs.line-apps.com",
  "obs.line-scdn.net",
  "stickershop.line-scdn.net",
  "profile.line-scdn.net",
]);

interface ChromePermissionsLike {
  permissions?: {
    contains?: (query: { origins: string[] }) => Promise<boolean>;
    request?: (query: { origins: string[] }) => Promise<boolean>;
  };
}

/**
 * In the extension build, request host permission for user-configured
 * https origins that static host_permissions do not cover (custom RPC /
 * LEGY endpoint, self-hosted OBS proxy). Declared as
 * optional_host_permissions, so nothing is granted until the user
 * approves the Chrome prompt at settings-save time. Returns the origins
 * that remain ungranted (empty outside the extension / when covered).
 */
export async function requestHostPermissionsFor(values: string[]): Promise<string[]> {
  if (!isExtensionRuntime()) return [];
  const chromeLike = (globalThis as { chrome?: ChromePermissionsLike }).chrome;
  const origins = new Set<string>();
  for (const value of values) {
    const v = value.trim();
    if (!v) continue;
    try {
      const url = new URL(v.includes("://") ? v : `https://${v}`);
      if (url.protocol !== "https:") continue;
      if (EXTENSION_STATIC_HOSTS.has(url.hostname)) continue;
      origins.add(`https://${url.hostname}/*`);
    } catch {
      // Invalid setting values are reported by the settings form itself.
    }
  }
  if (!origins.size || !chromeLike?.permissions?.request) return [...origins];
  try {
    const list = [...origins];
    const already = await chromeLike.permissions.contains?.({ origins: list }).catch(() => false);
    if (already) return [];
    const granted = await chromeLike.permissions.request({ origins: list });
    return granted ? [] : list;
  } catch {
    return [...origins];
  }
}
