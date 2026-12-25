// Central fetch router for the whole app (design:
// USERSCRIPT-DISTRIBUTION.md section 9).
//
// Every app-side fetch goes through `appFetch` (typeof fetch compatible):
// the linejs transport injected into BaseClient (backend/linejs/fetch.ts),
// lineext network.fetch / getStickerImage
// (extensions/host.ts), builtin theme download, i18n packs, URL preview,
// media-cache background saves and the mock backend. Out of scope by
// design: <img> display loads, LIFF / web-extension iframes, a web
// extension page's own traffic and the extension service worker.
//
// Routing rule (final send URL only):
//   origin == location.origin (relative URLs, data:/blob: included)
//     -> native fetch, original arguments untouched. This keeps the
//        PUSH bidirectional streaming fetch (duplex:"half" + reader +
//        AbortSignal) exactly as before.
//   other origin + GM bridge present (userscript form)
//     -> GM_xmlhttpRequest via the bridge the loader left on window,
//        adapted back to a fetch Response. CORS and mixed content do
//        not apply on that path, which is what unlocks OBS direct,
//        theme STORE http downloads and arbitrary network.fetch hosts.
//   other origin, no bridge (extension / bookmarklet / web)
//     -> native fetch, behaviour unchanged.
//
// The loader contract (agreed with the loader generation side):
//   window.__linejsGmFetch = (details) => GM_xmlhttpRequest(details)
//   window.__linejsGmInfo  = { scriptHandler: GM_info?.scriptHandler ?? null }
// placed before the bundle loads. This module captures both at startup
// and deletes them from window immediately, so the bridge is not left
// callable by other code on the page origin for longer than the bundle
// evaluation itself. (Code running on the legy origin is trusted
// either way; this only minimises the exposure window.)

/** GM_xmlhttpRequest details subset this adapter sends. */
export interface GmRequestDetails {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Request body as a Blob (TM ArrayBuffer support is undocumented). */
  data?: Blob;
  responseType: "arraybuffer";
  /**
   * Fixed true: no cookies, matching fetch's cross-origin default.
   * In Tampermonkey this forces fetch mode and disables the GM
   * `timeout` option, so the timeout is enforced by our own timer
   * below instead of a details field.
   */
  anonymous: true;
  /**
   * Tampermonkey only (build 6180+): "follow" | "error" | "manual".
   * Violentmonkey has no redirect option and always follows, so
   * redirect:"error"/"manual" requests fail closed there before
   * anything is sent (see gmFetch).
   */
  redirect?: "follow" | "error" | "manual";
  onload: (response: GmResponse) => void;
  onerror: (response: GmResponse) => void;
  ontimeout: (response: GmResponse) => void;
  onabort: (response: GmResponse) => void;
}

/** GM_xmlhttpRequest response subset this adapter reads. */
export interface GmResponse {
  status: number;
  statusText?: string;
  /** Raw header block, one "Name: value" per line. */
  responseHeaders?: string;
  /** URL after redirects. */
  finalUrl?: string;
  response?: ArrayBuffer | Blob | string | null;
  error?: string;
}

export interface GmRequestHandle {
  abort(): void;
}

/** The bridge function the userscript loader leaves on window. */
export type GmFetchBridge = (
  details: GmRequestDetails,
) => GmRequestHandle | undefined;

export interface GmInfo {
  scriptHandler: string | null;
}

interface GmWindow {
  __linejsGmFetch?: unknown;
  __linejsGmInfo?: unknown;
}

function captureGmBridge(): { bridge: GmFetchBridge | null; info: GmInfo } {
  try {
    const w = globalThis as GmWindow;
    const bridge = typeof w.__linejsGmFetch === "function"
      ? (w.__linejsGmFetch as GmFetchBridge)
      : null;
    const rawInfo = w.__linejsGmInfo as Partial<GmInfo> | undefined;
    const info: GmInfo = {
      scriptHandler: typeof rawInfo?.scriptHandler === "string"
        ? rawInfo.scriptHandler
        : null,
    };
    // One-shot handoff: remove both globals as soon as they are read,
    // whether or not they held usable values.
    try { delete w.__linejsGmFetch; } catch { /* non-configurable: leave */ }
    try { delete w.__linejsGmInfo; } catch { /* non-configurable: leave */ }
    return { bridge, info };
  } catch {
    return { bridge: null, info: { scriptHandler: null } };
  }
}

const captured = captureGmBridge();

/** True in the userscript form where the loader provided a GM bridge. */
export function hasGmBridge(): boolean {
  return captured.bridge !== null;
}

/** GM_info.scriptHandler as reported by the loader (null if unknown). */
export function gmScriptHandler(): string | null {
  return captured.info.scriptHandler;
}

/**
 * True when the GM handler supports the redirect option
 * (Tampermonkey). Violentmonkey and unknown handlers always follow
 * redirects, so redirect:"error"/"manual" must fail closed there.
 */
export function gmRedirectOptionSupported(
  scriptHandler: string | null = captured.info.scriptHandler,
): boolean {
  return isTampermonkey(scriptHandler);
}

function isTampermonkey(scriptHandler: string | null): boolean {
  return scriptHandler !== null && /tampermonkey/i.test(scriptHandler);
}

/**
 * Headers fetch itself forbids setting. A browser Request already drops
 * most of these at construction; stripping again here keeps the GM path
 * from sending what native fetch would have discarded (linejs sets
 * Host / user-agent / accept-encoding on RPC requests, for example).
 * Sending them via GM would change server-visible behaviour.
 */
const FORBIDDEN_HEADERS = new Set([
  "accept-charset", "accept-encoding", "access-control-request-headers",
  "access-control-request-method", "connection", "content-length",
  "cookie", "cookie2", "date", "dnt", "expect", "host", "keep-alive",
  "origin", "referer", "te", "trailer", "transfer-encoding", "upgrade",
  "user-agent", "via",
]);

function isForbiddenHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return FORBIDDEN_HEADERS.has(lower) ||
    lower.startsWith("proxy-") || lower.startsWith("sec-");
}

/**
 * localhost / private / link-local / CGNAT / .local destination check.
 * In the GM form the bridge plus `@connect *` would otherwise become a
 * fetch path from the page origin into the user's LAN (media-cache URLs
 * come from message DTOs, i.e. other people). Cross-origin GM requests
 * to such hosts are blocked unless the caller explicitly allows them
 * for the two established exceptions: a user-configured mock endpoint
 * and network.fetch's existing http-localhost allowance. Native-fetch
 * forms are not affected (their CORS/mixed-content rules already apply
 * and existing behaviour must not change).
 */
export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local")) return true;
  if (host.includes(":")) {
    // IPv6 literal (URL parser normalises: no zone id, mapped v4 in hex).
    if (host === "::1" || host === "::") return true;
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mapped) {
      const hi = parseInt(mapped[1], 16);
      const lo = parseInt(mapped[2], 16);
      return isLocalOrPrivateIpv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
    }
    const first = parseInt(host.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    return false;
  }
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    return isLocalOrPrivateIpv4(parts.map(Number));
  }
  return false;
}

function isLocalOrPrivateIpv4([a, b]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link local
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 (incl. NAT64/DNS64)
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 240) return true; // reserved incl. 255.255.255.255
  return false;
}

/** True when the value parses as a URL with a local/private host. */
export function isLocalOrPrivateUrl(value: string): boolean {
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return isLocalOrPrivateHost(url.hostname);
  } catch {
    return false;
  }
}

export interface FetchRouteOptions {
  /**
   * Allow a cross-origin GM request to a localhost/private host.
   * Only for the established exceptions (user-configured mock endpoint,
   * network.fetch http localhost); never set this from remote input.
   */
  allowPrivateHost?: boolean;
}

export interface FetchRouterConfig {
  /** Bridge to use; defaults to the one captured from window. */
  gmBridge?: GmFetchBridge | null;
  scriptHandler?: string | null;
  /** Native fetch implementation; defaults to globalThis.fetch. */
  nativeFetch?: typeof fetch;
  /** Page origin provider; defaults to location.origin. */
  pageOrigin?: () => string | null;
  /**
   * GM-path timeout enforced by our own timer (the GM timeout option
   * does not work together with anonymous:true in Tampermonkey).
   * fetch() itself has no timeout, and callers that need one pass an
   * AbortSignal (linejs RPC: 30s), which is propagated as abort; this
   * is only a generous backstop so a hung GM request cannot pend
   * forever. 0 disables it.
   */
  gmTimeoutMs?: number;
}

export const DEFAULT_GM_TIMEOUT_MS = 600_000;

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function parseResponseHeaders(raw: string | undefined): Headers {
  const headers = new Headers();
  if (!raw) return headers;
  for (const line of raw.split(/\r\n|\n|\r/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!name) continue;
    try {
      headers.append(name, value);
    } catch {
      // A malformed header line from the GM layer must not fail the
      // whole response; native fetch would never surface it either.
    }
  }
  return headers;
}

async function responseBodyBytes(
  response: GmResponse,
): Promise<ArrayBuffer | null> {
  const body = response.response;
  if (body === null || body === undefined) return null;
  if (body instanceof ArrayBuffer) return body;
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    return body.arrayBuffer();
  }
  if (typeof body === "string") {
    return new TextEncoder().encode(body).buffer as ArrayBuffer;
  }
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    return view.buffer.slice(
      view.byteOffset,
      view.byteOffset + view.byteLength,
    ) as ArrayBuffer;
  }
  return null;
}

/**
 * Send one normalized Request through the GM bridge and rebuild a
 * fetch Response from the GM result. Errors are normalised to fetch
 * shapes: network failure / timeout -> TypeError, caller abort ->
 * the signal's AbortError reason.
 */
async function gmFetch(
  bridge: GmFetchBridge,
  scriptHandler: string | null,
  request: Request,
  timeoutMs: number,
  allowPrivateHost: boolean,
): Promise<Response> {
  const url = new URL(request.url);
  const redirect = request.redirect;
  if (redirect !== "follow" && !isTampermonkey(scriptHandler)) {
    // Violentmonkey (and unknown handlers) always follow redirects and
    // offer no option to stop them. Credential-bearing requests
    // (e.g. noliff's LIFF token headers) rely on redirect:"error"
    // so the headers cannot leak to a redirect
    // target; checking finalUrl afterwards cannot undo the leak, so
    // fail closed before sending anything.
    throw new TypeError(
      `Failed to fetch: redirect "${redirect}" is not supported by ` +
        `${scriptHandler ?? "this userscript manager"} ` +
        "(GM_xmlhttpRequest always follows redirects)",
    );
  }
  if (request.signal.aborted) throw abortReason(request.signal);

  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    if (!isForbiddenHeader(name)) headers[name] = value;
  });

  let data: Blob | undefined;
  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    // Blob body: Tampermonkey's ArrayBuffer `data` support is not
    // documented, Blob is. Buffering also means a streaming request
    // body cannot go through GM; the router rejects duplex streams
    // before reaching here.
    data = await request.clone().blob();
    if (request.signal.aborted) throw abortReason(request.signal);
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let handle: GmRequestHandle | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      request.signal.removeEventListener("abort", onSignalAbort);
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onSignalAbort = () => {
      try { handle?.abort(); } catch { /* bridge abort is best-effort */ }
      settle(() => reject(abortReason(request.signal)));
    };
    request.signal.addEventListener("abort", onSignalAbort, { once: true });
    if (request.signal.aborted) {
      onSignalAbort();
      return;
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { handle?.abort(); } catch { /* best-effort */ }
        settle(() => reject(new TypeError(
          `Failed to fetch: GM request timeout after ${timeoutMs}ms`,
        )));
      }, timeoutMs);
    }

    const details: GmRequestDetails = {
      method: request.method,
      url: request.url,
      headers,
      ...(data !== undefined ? { data } : {}),
      responseType: "arraybuffer",
      anonymous: true,
      // Only Tampermonkey understands the redirect option; other
      // handlers reaching here are in follow mode, which is their
      // native behaviour anyway.
      ...(isTampermonkey(scriptHandler) ? { redirect } : {}),
      onload: (gmResponse) => {
        void (async () => {
          try {
            const status = gmResponse.status;
            if (!status || status < 100 || status > 599) {
              settle(() => reject(new TypeError("Failed to fetch")));
              return;
            }
            const finalUrl = gmResponse.finalUrl || request.url;
            // A public URL redirecting into the LAN must not hand the
            // private response back to the caller (the request itself
            // is the manager's @connect check to stop; this at least
            // blocks reading the result). The allowPrivateHost
            // exception covers only the initial host.
            try {
              const final = new URL(finalUrl);
              if (isLocalOrPrivateHost(final.hostname) &&
                !(allowPrivateHost && final.hostname === url.hostname)) {
                settle(() => reject(new TypeError(
                  "Failed to fetch: redirect to a local/private host " +
                    "is blocked on the userscript GM path",
                )));
                return;
              }
            } catch { /* unparseable finalUrl: keep it as reported */ }
            if (redirect === "error" &&
              (finalUrl !== request.url || (status >= 300 && status < 400))) {
              settle(() => reject(new TypeError(
                "Failed to fetch: redirect not allowed (redirect: \"error\")",
              )));
              return;
            }
            const bytes = await responseBodyBytes(gmResponse);
            // 204/205/304 and HEAD responses must not carry a body.
            const noBody = request.method === "HEAD" ||
              status === 204 || status === 205 || status === 304;
            const responseInit: ResponseInit = {
              status,
              statusText: gmResponse.statusText ?? "",
              headers: parseResponseHeaders(gmResponse.responseHeaders),
            };
            let response: Response;
            try {
              response = new Response(noBody ? null : bytes, responseInit);
            } catch {
              // A statusText outside the reason-phrase grammar must
              // not fail the whole response.
              response = new Response(noBody ? null : bytes, {
                ...responseInit, statusText: "",
              });
            }
            // Response.url / redirected are read-only accessors set by
            // the fetch machinery; shadow them with the GM final URL so
            // callers see where the request actually landed.
            try {
              Object.defineProperty(response, "url", { value: finalUrl });
              Object.defineProperty(response, "redirected", {
                value: finalUrl !== request.url,
              });
            } catch { /* keep constructor defaults */ }
            settle(() => resolve(response));
          } catch (e) {
            settle(() => reject(
              e instanceof TypeError ? e : new TypeError("Failed to fetch"),
            ));
          }
        })();
      },
      onerror: () => settle(() => reject(new TypeError("Failed to fetch"))),
      ontimeout: () => settle(() => reject(new TypeError(
        "Failed to fetch: GM request timeout",
      ))),
      onabort: () => settle(() => reject(
        request.signal.aborted
          ? abortReason(request.signal)
          : Object.assign(new Error("The operation was aborted"), {
              name: "AbortError",
            }),
      )),
    };

    try {
      handle = bridge(details) ?? undefined;
    } catch {
      settle(() => reject(new TypeError("Failed to fetch")));
      return;
    }
    // The signal may have aborted while the bridge call was running
    // synchronously without firing our listener first.
    if (request.signal.aborted) onSignalAbort();
  });
}

function inputUrlString(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function defaultPageOrigin(): string | null {
  try {
    return typeof location !== "undefined" ? location.origin : null;
  } catch {
    return null;
  }
}

export type AppFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: FetchRouteOptions,
) => Promise<Response>;

/**
 * Build a router with explicit dependencies (tests). The app uses the
 * `appFetch` singleton below, wired to the captured bridge and the
 * live global fetch/location.
 */
export function createFetchRouter(config: FetchRouterConfig = {}): AppFetch {
  const bridge = config.gmBridge !== undefined ? config.gmBridge : captured.bridge;
  const scriptHandler = config.scriptHandler !== undefined
    ? config.scriptHandler
    : captured.info.scriptHandler;
  const timeoutMs = config.gmTimeoutMs ?? DEFAULT_GM_TIMEOUT_MS;
  const pageOrigin = config.pageOrigin ?? defaultPageOrigin;

  return async (input, init, options) => {
    const nativeFetch = config.nativeFetch ??
      ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

    let url: URL;
    try {
      const base = typeof location !== "undefined" ? location.href : undefined;
      url = new URL(inputUrlString(input), base);
    } catch {
      // Unparseable input: let native fetch produce its own error.
      return nativeFetch(input, init);
    }

    // data:/blob: and every non-http(s) scheme stay native, as does
    // anything same-origin (relative URLs resolve to the page origin).
    // Original arguments are passed through untouched so streaming
    // bodies (PUSH duplex) and signals are never disturbed.
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return nativeFetch(input, init);
    }
    const origin = pageOrigin();
    if (origin !== null && url.origin === origin) {
      return nativeFetch(input, init);
    }
    if (!bridge) return nativeFetch(input, init);

    // Cross-origin with a GM bridge: this request leaves via
    // GM_xmlhttpRequest from here on.
    if (isLocalOrPrivateHost(url.hostname) && !options?.allowPrivateHost) {
      throw new TypeError(
        `Failed to fetch: ${url.hostname} is a local/private host ` +
          "(blocked on the userscript GM path)",
      );
    }
    const duplex = (init as { duplex?: string } | undefined)?.duplex;
    if (duplex === "half" || url.pathname.startsWith("/PUSH/")) {
      // GM has no streaming request body. Buffering an open-ended PUSH
      // subscription would hang forever, so fail fast instead. Pool
      // rotation is pinned in the GM form (backend.ts) so PUSH stays
      // same-origin unless the endpoint was explicitly changed.
      throw new TypeError(
        "Failed to fetch: streaming request bodies (PUSH) cannot use " +
          "the userscript GM path; the endpoint must stay same-origin",
      );
    }
    const request = new Request(input, init);
    return gmFetch(bridge, scriptHandler, request, timeoutMs, options?.allowPrivateHost ?? false);
  };
}

/** The app-wide fetch. See the module comment for the routing rule. */
export const appFetch: AppFetch = createFetchRouter();
