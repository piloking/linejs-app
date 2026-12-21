// Web extension approval memory (lineextweb.js guests).
//
// An external page embeds the linejs-app host in a hidden iframe and
// asks for extension scopes via lineext.init({ manifest }). The user
// approves on the host page; approval may be remembered per
// origin + manifest id so a later visit with the same (or narrower)
// request skips the dialog. A remembered grant only covers a request
// whose scopes are a subset of the granted scopes AND whose
// networkHosts / liff declarations match the granted ones exactly —
// widening either declaration always needs a fresh approval. Grants
// are revocable from 設定 > ログ (DebugLog.tsx). No tokens or keys are
// involved; the guest only ever reaches the scope-checked callApi.

import type { ExtManifest, Scope } from "./types";

export interface WebGrant {
  origin: string;
  /** manifest.id (not the host-side `web:${origin}:${id}` record id). */
  extId: string;
  /** manifest.name at grant time, for the revocation list. */
  name: string;
  scopes: Scope[];
  networkHosts: string[];
  liffApps: { liffId: string; scopes: string[] }[];
  grantedAt: number;
}

const GRANT_KEY = "linejs-app:webGrants";

export function webGrantKey(origin: string, extId: string): string {
  return `${origin}|${extId}`;
}

function normalizeGrant(value: unknown): WebGrant | null {
  if (typeof value !== "object" || value === null) return null;
  const g = value as Record<string, unknown>;
  if (typeof g.origin !== "string" || !g.origin) return null;
  if (typeof g.extId !== "string" || !g.extId) return null;
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const liffApps = Array.isArray(g.liffApps)
    ? g.liffApps.flatMap((app) => {
        const a = app as { liffId?: unknown; scopes?: unknown } | null;
        return typeof a?.liffId === "string"
          ? [{ liffId: a.liffId, scopes: strings(a.scopes) }]
          : [];
      })
    : [];
  return {
    origin: g.origin,
    extId: g.extId,
    name: typeof g.name === "string" ? g.name : g.extId,
    scopes: strings(g.scopes) as Scope[],
    networkHosts: strings(g.networkHosts),
    liffApps,
    grantedAt: typeof g.grantedAt === "number" ? g.grantedAt : 0,
  };
}

export function loadWebGrants(): WebGrant[] {
  try {
    const raw = localStorage.getItem(GRANT_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list.flatMap((g) => {
      const grant = normalizeGrant(g);
      return grant ? [grant] : [];
    });
  } catch {
    return [];
  }
}

function saveWebGrants(grants: WebGrant[]): void {
  try { localStorage.setItem(GRANT_KEY, JSON.stringify(grants)); } catch { /* ignore */ }
}

/** Order-insensitive canonical form of a string list. */
function canonicalList(values: readonly string[]): string {
  return JSON.stringify([...values].sort());
}

/** Order-insensitive canonical form of a liff.apps declaration. */
function canonicalLiffApps(apps: readonly { liffId: string; scopes: string[] }[]): string {
  return JSON.stringify(
    apps
      .map((a) => ({ liffId: a.liffId, scopes: [...a.scopes].sort() }))
      .sort((a, b) => a.liffId.localeCompare(b.liffId)),
  );
}

/**
 * True when a remembered grant covers this request: same origin and
 * manifest id, requested scopes within the granted scopes, and the
 * networkHosts / liff declarations identical to the granted ones.
 */
export function hasWebGrant(origin: string, manifest: ExtManifest): boolean {
  const key = webGrantKey(origin, manifest.id);
  const grant = loadWebGrants().find((g) => webGrantKey(g.origin, g.extId) === key);
  if (!grant) return false;
  if (!manifest.scopes.every((scope) => grant.scopes.includes(scope))) return false;
  if (canonicalList(manifest.networkHosts ?? []) !== canonicalList(grant.networkHosts)) {
    return false;
  }
  return canonicalLiffApps(manifest.liff?.apps ?? []) === canonicalLiffApps(grant.liffApps);
}

/** Remember an approval (replacing any previous grant for the key). */
export function rememberWebGrant(origin: string, manifest: ExtManifest): void {
  const key = webGrantKey(origin, manifest.id);
  const next = loadWebGrants().filter((g) => webGrantKey(g.origin, g.extId) !== key);
  next.push({
    origin,
    extId: manifest.id,
    name: manifest.name,
    scopes: [...manifest.scopes],
    networkHosts: [...(manifest.networkHosts ?? [])],
    liffApps: (manifest.liff?.apps ?? []).map((a) => ({
      liffId: a.liffId,
      scopes: [...a.scopes],
    })),
    grantedAt: Date.now(),
  });
  saveWebGrants(next);
}

export function revokeWebGrant(key: string): void {
  saveWebGrants(loadWebGrants().filter((g) => webGrantKey(g.origin, g.extId) !== key));
}

export function revokeAllWebGrants(): void {
  try { localStorage.removeItem(GRANT_KEY); } catch { /* ignore */ }
}
