// Runtime form detection: Chrome extension page vs userscript (GM
// bridge) vs bookmarklet / web page.
//
// The extension build runs on a chrome-extension:// origin with
// host_permissions for the LINE hosts (see extension/manifest.json), so
// fetch to obs.line-apps.com is not subject to CORS and OBS "direct" mode
// works there. The userscript form runs on the legy error page like the
// bookmarklet (same origin, same storage), but its loader hands the
// bundle a GM_xmlhttpRequest bridge, so cross-origin fetch through the
// fetch router (src/fetch-router.ts) escapes CORS / mixed content and
// OBS "direct" / theme STORE http work there too. The plain bookmarklet
// and web forms have neither: cross-origin OBS fetch stays CORS-blocked,
// so OBS there remains disabled / user-proxy only.
//
// What the GM form deliberately does NOT change: device default and
// LIFF display form stay non-extension (no LIFF bridge / UA spoofing is
// possible from a userscript), and PUSH stays same-origin (pool
// rotation is pinned; see backend.ts).

import { gmRedirectOptionSupported, gmScriptHandler, hasGmBridge } from "../fetch-router";

export { gmRedirectOptionSupported, gmScriptHandler, hasGmBridge };

interface ChromeRuntimeLike {
  runtime?: { id?: string };
}

/** True when running as a Chrome extension page (app tab). */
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

/**
 * True in the userscript form: page origin (legy) plus a GM bridge from
 * the loader. An extension page never counts, even if a bridge global
 * somehow existed there.
 */
export function isUserscriptGmRuntime(): boolean {
  return !isExtensionRuntime() && hasGmBridge();
}

export type RuntimeForm = "extension" | "userscript-gm" | "page";

export function runtimeForm(): RuntimeForm {
  if (isExtensionRuntime()) return "extension";
  if (hasGmBridge()) return "userscript-gm";
  return "page";
}

/**
 * True when cross-origin fetch is not CORS/mixed-content bound:
 * extension host_permissions, or the userscript GM bridge. This is the
 * gate for OBS "direct" and theme STORE http downloads.
 */
export function hasCrossOriginFetch(): boolean {
  return isExtensionRuntime() || isUserscriptGmRuntime();
}

/** Human-readable form name for approval dialogs and notices. */
export function runtimeLabel(): string {
  switch (runtimeForm()) {
    case "extension": return "Chrome拡張版";
    case "userscript-gm": return "userscript版（GM）";
    default: return "ブックマークレット版";
  }
}

/** Hosts covered by the extension manifest's static host_permissions. */
export const EXTENSION_STATIC_HOSTS = new Set([
  "legy.line-apps.com",
  "legy-jp.line-apps.com",
  "legy-backup.line-apps.com",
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
