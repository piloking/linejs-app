// Custom fetch injected into linejs (BaseClient `fetch` option).
//
// Responsibilities:
//  - Endpoint forms linejs cannot express: it builds `https://{endpoint}{path}`
//    and puts `endpoint` in the Host header, so an endpoint with a scheme or
//    a non-HTTPS port (legy-mock-proxy: http://127.0.0.1:PORT) is handed to linejs
//    as bare host:port and rewritten back to the real origin here.
//  - OBS gating: obs.line-apps.com requests are rejected when obsMode is
//    "disabled", rewritten onto the user's own proxy when "proxy", and left
//    alone when "direct" (extension build). Auth headers linejs set are
//    preserved, which is what the proxy needs.
//  - Everything else passes through untouched (same-origin bookmarklet RPC,
//    LEGY /enc, sticker CDN, ...).

import type { ConnectionSettings } from "../types";

export interface ResolvedEndpoint {
  /** Value passed as BaseClient `endpoint` (host or host:port, no scheme). */
  host: string;
  /** Real origin to rewrite `https://{host}` to, or null if already correct. */
  rewriteOrigin: string | null;
}

export function resolveEndpoint(settings: ConnectionSettings): ResolvedEndpoint {
  const raw = settings.endpoint.trim() || settings.launchHost.trim() || "legy-jp.line-apps.com";
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    const host = url.host;
    const implied = `https://${host}`;
    return { host, rewriteOrigin: url.origin === implied ? null : url.origin };
  }
  // Bare host or host:port: linejs' https:// prefix is already right.
  const host = raw.replace(/\/.*$/, "");
  return { host, rewriteOrigin: null };
}

export class ObsDisabledError extends Error {
  constructor() {
    super(
      "OBS（メディアのダウンロード/アップロード）は設定で無効化されています。" +
        "設定画面で OBS モードを proxy（自前プロキシ）または direct に変更してください。",
    );
    this.name = "ObsDisabledError";
  }
}

async function rewriteRequest(request: Request, newUrl: string): Promise<Request> {
  const init: RequestInit = {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    credentials: request.credentials,
    redirect: request.redirect,
  };
  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    // Buffer the body: streaming request bodies (duplex:"half") require
    // HTTP/2 in Chrome and fail with ERR_ALPN_NEGOTIATION_FAILED on
    // plain-HTTP endpoints such as legy-mock-proxy.
    init.body = await request.clone().arrayBuffer();
  }
  return new Request(newUrl, init);
}

export type FetchLike = (request: Request) => Promise<Response>;

/**
 * Builds the fetch function for one settings snapshot. The returned function
 * reads OBS settings from the snapshot, so applySettings creates a new
 * BaseClient (endpoint/device/legy are constructor-time in linejs anyway).
 */
export function createLineFetch(settings: ConnectionSettings): FetchLike {
  const endpoint = resolveEndpoint(settings);
  const obsProxyBase = settings.obsProxyUrl.trim().replace(/\/+$/, "");

  return async (request: Request): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return globalThis.fetch(request);
    }

    if (url.hostname === "obs.line-apps.com") {
      if (settings.obsMode === "disabled") throw new ObsDisabledError();
      if (settings.obsMode === "proxy") {
        if (!obsProxyBase) {
          throw new Error(
            "OBS モードが proxy ですが、OBS プロキシ URL が設定されていません。設定画面で自前のプロキシ URL を入力してください。",
          );
        }
        // Proxy receives the same path (e.g. /r/talk/m/{id}) and the auth
        // headers linejs attached (x-line-access, x-line-application, ...).
        return globalThis.fetch(await rewriteRequest(request, `${obsProxyBase}${url.pathname}${url.search}`));
      }
      // direct: fall through
    }

    if (endpoint.rewriteOrigin && url.origin === `https://${endpoint.host}`) {
      return globalThis.fetch(
        await rewriteRequest(request, `${endpoint.rewriteOrigin}${url.pathname}${url.search}`),
      );
    }

    return globalThis.fetch(request);
  };
}
