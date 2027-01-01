// Custom fetch injected into linejs (BaseClient `fetch` option).
//
// Responsibilities:
//  - Endpoint forms linejs cannot express: it builds `https://{endpoint}{path}`
//    and puts `endpoint` in the Host header, so an endpoint with a scheme or
//    a non-HTTPS port (legy-mock-proxy: http://127.0.0.1:PORT) is handed to linejs
//    as bare host:port and rewritten back to the real origin here.
//  - OBS gating: obs.line-apps.com / obs.line-scdn.net requests are rejected
//    when obsMode is "disabled", rewritten onto the user's own proxy when
//    "proxy", and left alone when "direct". Direct relies on the Chrome
//    extension build's host_permissions (extension/manifest.json) to avoid
//    CORS; on the bookmarklet origin it would be CORS-blocked, so settings
//    loading downgrades direct outside the extension (state/settings.ts).
//    With a local legy-mock-proxy endpoint, direct OBS requests are
//    rewritten onto the mock origin instead (its /r/* routes), which is
//    what makes mock verification of the direct path possible.
//    Auth headers linejs set are preserved, which is what the proxy needs;
//    they are never logged here.
//  - OBS auth is linejs' job (base.obs): it attaches the encrypted
//    access token (OBS_GENERAL / OBS_VIDEO for playback.obs), renews
//    ahead of ttl expiry and retries once on 401. Headers are passed
//    through untouched here.
//  - OBS transfer progress/cancel: the backend installs a control object
//    for the duration of an upload/download. Uploads then go through
//    XMLHttpRequest (fetch has no upload progress), downloads count bytes
//    off the response body. The AbortSignal cancels either. On the
//    userscript GM path XHR would be CORS-blocked cross-origin and GM
//    upload progress is not available (Tampermonkey documents none), so
//    GM uploads report an indeterminate "uploading" phase instead.
//  - /PUSH subscriptions against the real server are converted to a
//    buffered-body request (push-buffer.ts): Chrome's duplex:"half"
//    streaming upload withholds the response until the request body
//    closes, so the open-ended subscription body would starve the
//    event reader while connected. Mock endpoints (rewriteOrigin)
//    and GM cross-origin keep the original streaming request.
//  - The final send goes through the app fetch router
//    (src/fetch-router.ts): same-origin stays native fetch,
//    cross-origin uses the GM bridge when present.
//    A user-configured mock endpoint on a local/private host is the one
//    private-host exception this layer claims.
//  - Everything else passes through untouched (same-origin bookmarklet RPC,
//    LEGY /enc, sticker CDN, ...).

import type { ConnectionSettings, MediaTransferProgress } from "../types";
import { logEvent } from "../../debug/log";
import { appFetch, hasGmBridge, isLocalOrPrivateUrl } from "../../fetch-router";
import { bufferedPushFetch } from "./push-buffer";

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
        "Chrome拡張版・userscript版では設定画面で OBS モードを direct に、" +
        "ブックマークレット版では proxy（自前プロキシ）に変更してください。",
    );
    this.name = "ObsDisabledError";
  }
}

const OBS_HOSTS = new Set(["obs.line-apps.com", "obs.line-scdn.net", "obs-jp.line-apps.com"]);

/**
 * Mutable control the backend fills in while an OBS transfer is running.
 * One transfer at a time per backend (the UI uploads sequentially).
 */
export interface ObsTransferControl {
  signal: AbortSignal | null;
  onProgress: ((progress: MediaTransferProgress) => void) | null;
}

export function createObsTransferControl(): ObsTransferControl {
  return { signal: null, onProgress: null };
}

function abortError(): Error {
  const error = new Error("メディア転送をキャンセルしました");
  error.name = "AbortError";
  return error;
}

async function rewriteRequest(
  request: Request,
  newUrl: string,
  signal?: AbortSignal | null,
  headers?: Headers,
): Promise<Request> {
  const init: RequestInit = {
    method: request.method,
    headers: headers ?? request.headers,
    signal: signal ?? request.signal,
    credentials: request.credentials,
    redirect: request.redirect,
  };
  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    if (new URL(request.url).pathname.startsWith("/PUSH/")) {
      // The push subscription body is an open-ended stream: buffering it
      // would wait forever for the stream to close and the request
      // would never be sent, while the reconnect loop kept issuing new
      // subscriptions. Pass the stream (and its abort signal) through.
      init.body = request.body;
      (init as RequestInit & { duplex: "half" }).duplex = "half";
    } else {
      // Buffer the body: streaming request bodies (duplex:"half") require
      // HTTP/2 in Chrome and fail with ERR_ALPN_NEGOTIATION_FAILED on
      // plain-HTTP endpoints such as legy-mock-proxy.
      init.body = await request.clone().arrayBuffer();
    }
  }
  return new Request(newUrl, init);
}

/**
 * OBS upload via XMLHttpRequest for upload progress + abort. Only used
 * when a progress handler is installed and XHR exists (browser); Node
 * tests keep the fetch path. Headers (incl. auth) are copied verbatim
 * and never logged.
 */
async function xhrUpload(
  request: Request,
  url: string,
  control: ObsTransferControl,
  headers?: Headers,
): Promise<Response> {
  const body = request.body ? await request.clone().blob() : null;
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(request.method, url, true);
    xhr.responseType = "blob";
    (headers ?? request.headers).forEach((value, name) => {
      try {
        xhr.setRequestHeader(name, value);
      } catch {
        // Forbidden header names are dropped by the browser anyway.
      }
    });
    const onAbort = () => xhr.abort();
    if (control.signal) {
      if (control.signal.aborted) {
        reject(abortError());
        return;
      }
      control.signal.addEventListener("abort", onAbort, { once: true });
    }
    const cleanup = () => control.signal?.removeEventListener("abort", onAbort);
    xhr.upload.onprogress = (event) => {
      control.onProgress?.({
        phase: "uploading",
        loaded: event.loaded,
        total: event.lengthComputable ? event.total : body?.size,
      });
    };
    xhr.onload = () => {
      cleanup();
      const headers = new Headers();
      for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
        const idx = line.indexOf(":");
        if (idx > 0) headers.append(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      }
      // 204/205/304 must not carry a body in the Response constructor.
      const noBody = [204, 205, 304].includes(xhr.status);
      resolve(new Response(noBody ? null : (xhr.response as Blob), {
        status: xhr.status,
        statusText: xhr.statusText,
        headers,
      }));
    };
    xhr.onerror = () => {
      cleanup();
      reject(new TypeError("OBS アップロードに失敗しました（ネットワークエラー）"));
    };
    xhr.onabort = () => {
      cleanup();
      reject(abortError());
    };
    control.onProgress?.({ phase: "uploading", loaded: 0, total: body?.size });
    xhr.send(body);
  });
}

/** Count download bytes off the response body for progress reporting. */
function withDownloadProgress(response: Response, control: ObsTransferControl): Response {
  if (!response.body || !control.onProgress) return response;
  const totalHeader = response.headers.get("content-length");
  const total = totalHeader ? Number(totalHeader) : undefined;
  let loaded = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      control.onProgress?.({
        phase: "downloading",
        loaded,
        total: total !== undefined && Number.isFinite(total) ? total : undefined,
      });
      controller.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(counter), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export type FetchLike = (request: Request) => Promise<Response>;

/**
 * Whether a /PUSH subscription gets the buffered-body conversion
 * (push-buffer.ts). Real server over https only: a mock endpoint
 * (rewriteOrigin) keeps the streaming request so the polling
 * fallback path is unchanged, and a GM cross-origin request cannot
 * stream a response through GM_xmlhttpRequest anyway (the router
 * rejects it as before). The extension form is cross-origin but
 * native fetch, so it has the same half-duplex starvation and is
 * included.
 */
function isBufferedPushCandidate(
  request: Request,
  url: URL,
  rewriteOrigin: string | null,
): boolean {
  if (request.method !== "POST" || !request.body) return false;
  if (!url.pathname.startsWith("/PUSH/")) return false;
  if (url.protocol !== "https:" || rewriteOrigin !== null) return false;
  if (typeof location === "undefined") return false;
  if (url.origin === location.origin) return true;
  if (location.protocol === "chrome-extension:") return true;
  // Cross-origin page/GM form: leave the router's existing
  // behaviour (native fetch, or GM rejection) untouched.
  return false;
}

/**
 * Builds the fetch function for one settings snapshot. The returned function
 * reads OBS settings from the snapshot, so applySettings creates a new
 * BaseClient (endpoint/device/legy are constructor-time in linejs anyway).
 * The transfer control object is shared across client rebuilds.
 */
export function createLineFetch(
  settings: ConnectionSettings,
  control: ObsTransferControl = createObsTransferControl(),
): FetchLike {
  const endpoint = resolveEndpoint(settings);
  const obsProxyBase = settings.obsProxyUrl.trim().replace(/\/+$/, "");

  const inner = async (request: Request): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return appFetch(request);
    }

    if (OBS_HOSTS.has(url.hostname)) {
      if (settings.obsMode === "disabled") throw new ObsDisabledError();
      if (control.signal?.aborted) throw abortError();
      // linejs builds https://obs.line-apps.com//r/... (double slash);
      // normalize so proxy/mock routing sees a clean path.
      const path = url.pathname.replace(/\/{2,}/g, "/");
      let target: string;
      if (settings.obsMode === "proxy") {
        if (!obsProxyBase) {
          throw new Error(
            "OBS モードが proxy ですが、OBS プロキシ URL が設定されていません。設定画面で自前のプロキシ URL を入力してください。",
          );
        }
        // Proxy receives the same path (e.g. /r/talk/m/{id}) and the auth
        // headers linejs attached (x-line-access, x-line-application, ...).
        target = `${obsProxyBase}${path}${url.search}`;
      } else if (endpoint.rewriteOrigin) {
        // Direct against a local legy-mock-proxy endpoint: OBS lives on
        // the mock origin (/r/*). Real endpoints have no rewriteOrigin,
        // so direct there goes to obs.line-apps.com itself, where the
        // extension's host_permissions make it CORS-free.
        target = `${endpoint.rewriteOrigin}${path}${url.search}`;
      } else {
        target = `https://${url.hostname}${path}${url.search}`;
      }

      const isUpload = request.method !== "GET" && request.method !== "HEAD";
      // Mock-endpoint exception for the router's private-host block:
      // direct OBS rewritten onto a user-configured local mock origin.
      const allowPrivateHost = settings.obsMode === "direct" &&
        endpoint.rewriteOrigin !== null &&
        isLocalOrPrivateUrl(endpoint.rewriteOrigin);
      // Cross-origin GM upload: no XHR (CORS) and no GM upload
      // progress, so the phase is indeterminate (no loaded/total).
      const gmCrossOrigin = hasGmBridge() && (() => {
        try {
          return new URL(target).origin !== location.origin;
        } catch {
          return false;
        }
      })();
      const sendOnce = async (headers: Headers): Promise<Response> => {
        if (isUpload && control.onProgress && !gmCrossOrigin &&
          typeof XMLHttpRequest !== "undefined") {
          return xhrUpload(request, target, control, headers);
        }
        if (isUpload && gmCrossOrigin) {
          control.onProgress?.({ phase: "uploading" });
        }
        const rewritten = await rewriteRequest(request, target, control.signal, headers);
        return appFetch(rewritten, undefined, { allowPrivateHost });
      };

      // Headers pass through untouched: linejs base.obs already put
      // the encrypted access token (or only x-line-channeltoken) on
      // the request and handles 401 renew+retry itself.
      const headers = new Headers(request.headers);
      const response = await sendOnce(headers);
      if (isUpload) {
        if (response.ok) control.onProgress?.({ phase: "sending" });
        return response;
      }
      return withDownloadProgress(response, control);
    }

    if (endpoint.rewriteOrigin && url.origin === `https://${endpoint.host}`) {
      return appFetch(
        await rewriteRequest(request, `${endpoint.rewriteOrigin}${url.pathname}${url.search}`),
        undefined,
        // User-configured mock endpoint (e.g. http://127.0.0.1:PORT):
        // the established private-host exception on the GM path.
        { allowPrivateHost: isLocalOrPrivateUrl(endpoint.rewriteOrigin) },
      );
    }

    if (isBufferedPushCandidate(request, url, endpoint.rewriteOrigin)) {
      return bufferedPushFetch(
        request,
        (body, signal) =>
          appFetch(new Request(request.url, {
            method: request.method,
            headers: request.headers,
            body,
            signal,
            credentials: request.credentials,
            redirect: request.redirect,
          })),
        { log: (message) => logEvent("debug", "push", message) },
      );
    }

    return appFetch(request);
  };
  // RPC summary log: method + host/path + status + duration only.
  // Headers, query and bodies (tokens, E2EE) are never logged.
  return async (request: Request): Promise<Response> => {
    const started = Date.now();
    let label = request.method;
    try {
      const u = new URL(request.url);
      label = `${request.method} ${u.hostname}${u.pathname}`;
    } catch { /* keep method */ }
    try {
      const response = await inner(request);
      logEvent(response.ok ? "debug" : "warn", "rpc",
        `${label} -> ${response.status} (${Date.now() - started}ms)`);
      return response;
    } catch (e) {
      logEvent("error", "rpc", `${label} failed (${Date.now() - started}ms)`,
        e instanceof Error ? e.message : String(e));
      throw e;
    }
  };
}
