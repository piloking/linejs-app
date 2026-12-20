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
//  - OBS transfer progress/cancel: the backend installs a control object
//    for the duration of an upload/download. Uploads then go through
//    XMLHttpRequest (fetch has no upload progress), downloads count bytes
//    off the response body. The AbortSignal cancels either.
//  - Everything else passes through untouched (same-origin bookmarklet RPC,
//    LEGY /enc, sticker CDN, ...).

import type { ConnectionSettings, MediaTransferProgress } from "../types";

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
        "Chrome拡張版では設定画面で OBS モードを direct に、" +
        "ブックマークレット版では proxy（自前プロキシ）に変更してください。",
    );
    this.name = "ObsDisabledError";
  }
}

const OBS_HOSTS = new Set(["obs.line-apps.com", "obs.line-scdn.net"]);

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

async function rewriteRequest(request: Request, newUrl: string, signal?: AbortSignal | null): Promise<Request> {
  const init: RequestInit = {
    method: request.method,
    headers: request.headers,
    signal: signal ?? request.signal,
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
): Promise<Response> {
  const body = request.body ? await request.clone().blob() : null;
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(request.method, url, true);
    xhr.responseType = "blob";
    request.headers.forEach((value, name) => {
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

  return async (request: Request): Promise<Response> => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return globalThis.fetch(request);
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
      if (isUpload && control.onProgress && typeof XMLHttpRequest !== "undefined") {
        const response = await xhrUpload(request, target, control);
        if (response.ok) control.onProgress({ phase: "sending" });
        return response;
      }
      const rewritten = await rewriteRequest(request, target, control.signal);
      const response = await globalThis.fetch(rewritten);
      if (isUpload) {
        if (response.ok) control.onProgress?.({ phase: "sending" });
        return response;
      }
      return withDownloadProgress(response, control);
    }

    if (endpoint.rewriteOrigin && url.origin === `https://${endpoint.host}`) {
      return globalThis.fetch(
        await rewriteRequest(request, `${endpoint.rewriteOrigin}${url.pathname}${url.search}`),
      );
    }

    return globalThis.fetch(request);
  };
}
