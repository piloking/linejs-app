import { validateWebManifest } from "./manifest";
import { SDK_SOURCE } from "./sdk";
import type { GuestMessage, GuestTransport, HostMessage, InstalledExtension } from "./types";
import { parseWebExtensionUrl, webManifestApprovalError } from "./web";

// Browser transports: ui.panel -> sandbox iframe (allow-scripts +
// allow-forms, opaque origin, kept alive while hidden); otherwise ->
// Worker. allow-forms only lets panel <form> submit events fire (e.g.
// mid-tools search); the guest document CSP meta (form-action 'none')
// still blocks any actual form submission/navigation. The extension
// sandbox CSP in the manifest must carry allow-forms too, or the
// sandbox page's CSP re-blocks forms in the blob guest document.
// Both talk to the host over a MessageChannel port.
//
// Chrome extension build: MV3 extension pages run under
// script-src 'self', which blocks inline scripts in a srcdoc panel
// document and blob: Workers (buttons rendered, clicks did nothing).
// There, every extension document (panel or worker entry) is loaded
// through the manifest sandbox page (extension/ext-sandbox.html),
// whose CSP allows inline script; the document's own CSP meta still
// blocks all network access.

const decoder = new TextDecoder();
const textOf = (record: InstalledExtension, path: string) =>
  decoder.decode(record.files[path] ?? new Uint8Array());

function portTransport(
  port: MessagePort,
  terminate: () => void,
): GuestTransport & { notifyLost(): void } {
  let handler: ((msg: GuestMessage) => void) | null = null;
  let lostNotified = false;
  const queued: HostMessage[] = [];
  port.onmessage = (event) => handler?.(event.data as GuestMessage);
  port.start();
  return {
    post(message) {
      // init must wait until the guest listener exists; the guest queues
      // its own calls, and port messages are ordered, so plain post is fine.
      try { port.postMessage(message); } catch { queued.push(message); }
    },
    onMessage(h) { handler = h; },
    terminate,
    // The guest document is gone (iframe removed/reloaded): the
    // transferred port is dead and cannot be re-sent, so tell the host
    // to restart the guest with a fresh transport. Synthetic message,
    // handled in host.ts before the GuestMessage kinds.
    notifyLost() {
      if (lostNotified) return;
      lostNotified = true;
      handler?.({ kind: "guest-lost" } as unknown as GuestMessage);
    },
  };
}

function createWorkerTransport(record: InstalledExtension): GuestTransport {
  const main = record.manifest.main;
  if (!main) throw new Error(`extension ${record.id} has no main entry`);
  const source = `${SDK_SOURCE}\n;\n${textOf(record, main)}`;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const worker = new Worker(url);
  const channel = new MessageChannel();
  worker.postMessage({ kind: "init-port" }, [channel.port2]);
  worker.onerror = (e) => console.error(`[lineext] worker ${record.id} error`, e.message);
  return portTransport(channel.port1, () => {
    worker.terminate();
    URL.revokeObjectURL(url);
    channel.port1.close();
  });
}

/**
 * Build the panel document: SDK first, then the extension HTML with local
 * <script src>/<link href> inlined. CSP blocks all network access from the
 * panel; external communication goes through the host API only.
 */
export function buildPanelHtml(record: InstalledExtension): string {
  const entry = record.manifest.ui?.panel?.entry;
  if (!entry) throw new Error(`extension ${record.id} has no panel entry`);
  let html = textOf(record, entry);
  html = html.replace(/<script[^>]+src=["']([^"']+)["'][^>]*>\s*<\/script>/gi, (_m, src: string) => {
    const code = record.files[src] ? textOf(record, src) : "";
    return `<script>${code.replace(/<\/script/gi, "<\\/script")}</script>`;
  });
  html = html.replace(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/gi, (_m, href: string) => {
    const css = record.files[href] ? textOf(record, href) : "";
    return `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`;
  });
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    // No frame-src: panels stay frameless. LIFF pages must not be
    // nested in the panel (sandbox without allow-same-origin gives
    // the nested page an opaque origin; its JS dies on storage
    // access). Display goes through lineext.liff.open (host overlay).
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  // Panel surface is fixed white in every theme (THEME-BUGS §9):
  // guest pages assume a light surface. Injected before the
  // guest's own styles so a panel can still override it. (Web
  // extensions are external pages; the host cannot fix their
  // background, only the panel frame around them.)
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>html,body{background:#fff;color:#1f1f1f;color-scheme:light}</style>` +
    `<script>${SDK_SOURCE.replace(/<\/script/gi, "<\\/script")}</script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${head}`);
  return `<!DOCTYPE html><html><head>${head}</head><body>${html}</body></html>`;
}

/** Worker-entry document for the extension sandbox page (no UI). */
export function buildWorkerHtml(record: InstalledExtension): string {
  const main = record.manifest.main;
  if (!main) throw new Error(`extension ${record.id} has no main entry`);
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const code = `${SDK_SOURCE}\n;\n${textOf(record, main)}`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp}"></head>` +
    `<body><script>${code.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
}

/**
 * Smartphone bottom-sheet panel: drag the header up/down to resize
 * the panel height (pointer events cover touch + mouse). Desktop
 * layout is untouched (matchMedia gate), header buttons keep their
 * tap (drag starts only outside buttons), and the iframe follows
 * via flex. Height clamps to [first-open height, 96dvh].
 */
function enablePanelDragResize(header: HTMLElement, wrapper: HTMLElement): void {
  header.addEventListener("pointerdown", (event) => {
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const startY = event.clientY;
    const startHeight = wrapper.getBoundingClientRect().height;
    const minHeight = Number(wrapper.dataset.minHeight ?? startHeight);
    wrapper.dataset.minHeight = String(minHeight);
    let dragging = false;
    header.setPointerCapture(event.pointerId);
    const onMove = (move: PointerEvent) => {
      const dy = startY - move.clientY;
      if (!dragging && Math.abs(dy) < 4) return;
      dragging = true;
      const maxHeight = window.innerHeight * 0.96;
      const height = Math.min(maxHeight, Math.max(minHeight, startHeight + dy));
      wrapper.style.height = `${height}px`;
    };
    const onUp = () => {
      header.removeEventListener("pointermove", onMove);
      header.removeEventListener("pointerup", onUp);
      header.removeEventListener("pointercancel", onUp);
    };
    header.addEventListener("pointermove", onMove);
    header.addEventListener("pointerup", onUp);
    header.addEventListener("pointercancel", onUp);
  });
}

export interface PanelMount {
  /** Element the panel iframe wrapper is appended to (kept mounted). */
  container: HTMLElement;
  onCloseRequest(extId: string): void;
}

export function createBrowserTransportFactory(
  mount: () => PanelMount | null,
  options: { sandboxUrl?: string } = {},
) {
  return (record: InstalledExtension): GuestTransport => {
    if (record.web) {
      const panelMount = mount();
      if (!panelMount) throw new Error("panel container is not mounted yet");
      return createWebTransport(record, panelMount);
    }
    const isPanel = Boolean(record.manifest.ui?.panel);
    if (!isPanel && !options.sandboxUrl) return createWorkerTransport(record);
    const panelMount = mount();
    if (!panelMount) throw new Error("panel container is not mounted yet");

    const wrapper = document.createElement("div");
    wrapper.className = "ext-panel";
    wrapper.dataset.extId = record.id;
    wrapper.hidden = true;
    const iframe = document.createElement("iframe");
    iframe.className = "ext-panel-frame";
    iframe.setAttribute("sandbox", "allow-scripts allow-forms");
    if (isPanel) {
      const header = document.createElement("div");
      header.className = "ext-panel-header";
      const title = document.createElement("span");
      title.textContent = record.manifest.ui!.panel!.title;
      const close = document.createElement("button");
      close.type = "button";
      close.className = "btn btn-ghost btn-small";
      close.textContent = "閉じる";
      close.addEventListener("click", () => panelMount.onCloseRequest(record.id));
      header.append(title, close);
      enablePanelDragResize(header, wrapper);
      iframe.title = record.manifest.ui!.panel!.title;
      const width = record.manifest.ui!.panel!.width ?? 360;
      const height = record.manifest.ui!.panel!.height ?? 480;
      wrapper.style.width = `${width}px`;
      iframe.style.height = `${height}px`;
      wrapper.append(header, iframe);
    } else {
      // Worker entry running in a hidden sandbox document.
      iframe.title = record.manifest.name;
      iframe.style.display = "none";
      wrapper.append(iframe);
    }
    panelMount.container.append(wrapper);

    const channel = new MessageChannel();
    let portSent = false;
    const sendPort = () => {
      if (portSent) return;
      portSent = true;
      // Opaque origin (sandbox without allow-same-origin): targetOrigin "*".
      iframe.contentWindow?.postMessage({ kind: "init-port" }, "*", [channel.port2]);
    };
    const html = isPanel ? buildPanelHtml(record) : buildWorkerHtml(record);
    // Handshake, registered before src/srcdoc is set so no guest
    // message can arrive before this listener exists. Messages are
    // matched to this iframe by event.source (the WindowProxy identity
    // is stable across the sandbox -> blob navigation), so concurrent
    // extensions cannot cross-talk.
    //
    // The port is sent only on the guest SDK's "guest-listening"
    // announcement, which it posts after registering its init-port
    // listener. The iframe load event cannot be used for this in the
    // sandbox route: the sandbox page posts "sandbox-ready" from an
    // inline script while it is still parsing, i.e. before its own
    // load event, so "document sent, next load is the guest" fires on
    // the sandbox page's load and the port is posted to the sandbox
    // document (no init-port listener) and lost; the real guest load
    // afterwards is then suppressed by the portSent guard.
    let documentSent = false;
    let terminated = false;
    const transport = portTransport(channel.port1, () => {
      terminated = true;
      observer.disconnect();
      window.removeEventListener("message", onMessage);
      wrapper.remove();
      channel.port1.close();
    });
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const kind = (event.data as { kind?: string } | null)?.kind;
      if (kind === "guest-listening") {
        if (portSent) {
          // A second guest-listening means the iframe document was
          // replaced (extension page reload, iframe moved in the DOM):
          // the port already transferred to the old document is dead
          // and cannot be re-sent. Ask the host to restart the guest.
          console.error(`[lineext] ${record.id} guest document reloaded; port lost`);
          transport.notifyLost();
        } else {
          sendPort();
        }
      } else if (kind === "sandbox-ready" && options.sandboxUrl) {
        if (documentSent) {
          // Sandbox page reloaded (e.g. extension reload): same as above.
          console.error(`[lineext] ${record.id} sandbox page reloaded; port lost`);
          transport.notifyLost();
          return;
        }
        // Extension build: the MV3 sandbox page is up; hand it the
        // extension document, which it navigates to as a blob
        // (inline scripts allowed there). Its message listener was
        // registered before it posted sandbox-ready, so this cannot
        // be lost either.
        documentSent = true;
        iframe.contentWindow?.postMessage({ kind: "panel-document", html }, "*");
      }
    };
    // If the wrapper leaves the document (panel container remounted by
    // a UI tree change: boot -> login -> main), the iframe document is
    // destroyed and the port dies with it. Detect and let the host
    // restart the guest into the new container instead of leaving a
    // zombie that never answers ("リロード後、拡張機能が応答しない").
    let wasConnected = wrapper.isConnected;
    const observer = new MutationObserver(() => {
      if (wrapper.isConnected) {
        wasConnected = true;
        return;
      }
      if (!terminated && wasConnected) {
        console.error(`[lineext] ${record.id} panel iframe removed from DOM; port lost`);
        transport.notifyLost();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    iframe.addEventListener("error", () => {
      console.error(`[lineext] ${record.id} panel iframe error`);
    });
    window.addEventListener("message", onMessage);
    if (options.sandboxUrl) {
      iframe.src = options.sandboxUrl;
    } else {
      // No load-event fallback: if the SDK ran, guest-listening has
      // already sent the port; if it never ran (CSP-blocked inline
      // script), posting the port on load only loses it and blocks a
      // later guest-listening. The host's guest-ready watchdog
      // restarts such a guest and eventually toasts.
      iframe.srcdoc = html;
    }

    return transport;
  };
}

// ------------------------------------------------------ web extensions --
//
// A web extension is a page (.html loading lineextweb.js) installed
// from a URL. linejs-app embeds it in an iframe: hidden while
// resident, shown as the panel when the manifest declares one (the
// same iframe/document throughout; panel open/close only toggles
// visibility). Handshake:
//   host -> page  { kind: "lineext-web:host-ready" }   (page origin)
//   page -> host  { kind: "lineext-web:hello" }        (asks for above)
//   page -> host  { kind: "lineext-web:manifest", manifest }
//   host -> page  { kind: "lineext-web:connect" } + MessagePort
//   host -> page  { kind: "lineext-web:rejected", error }
// After connect, the usual guest protocol runs over the port. The
// page runs with its own origin (sandbox allow-same-origin): it
// cannot reach the host DOM, and its storage is its own (partitioned
// as third-party); lineext.storage is the durable store.

const WEB_MANIFEST_TIMEOUT_MS = 25000;

function createWebIframe(url: string): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.setAttribute(
    "sandbox", "allow-scripts allow-same-origin allow-forms allow-popups",
  );
  // Clipboard writes from the guest page need this delegation.
  iframe.allow = "clipboard-write";
  iframe.src = url;
  return iframe;
}

/**
 * Install probe: load the page in a hidden iframe, collect the
 * manifest it presents via lineext.init(manifest), then remove the
 * iframe whatever happens (success, invalid manifest, load failure,
 * timeout). Approval happens afterwards in the settings UI; on
 * approval the resident guest loads the page again. The page runs
 * during the probe but receives no port, so it cannot reach any
 * LINE API before approval.
 */
export function probeWebManifest(
  inputUrl: string,
  timeoutMs = 15000,
): Promise<{ manifest: unknown; url: string; origin: string }> {
  const { url, origin } = parseWebExtensionUrl(inputUrl);
  return new Promise((resolve, reject) => {
    const iframe = createWebIframe(url);
    iframe.title = "web extension install probe";
    iframe.style.display = "none";
    let settled = false;
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      iframe.remove();
    };
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const msg = event.data as { kind?: string; manifest?: unknown } | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.kind === "lineext-web:hello") {
        iframe.contentWindow?.postMessage(
          { kind: "lineext-web:host-ready" }, origin,
        );
      } else if (msg.kind === "lineext-web:manifest") {
        if (event.origin !== origin) {
          settle(() => reject(new Error(
            `ページのオリジンがURLと異なります（${origin} → ${event.origin}）。リダイレクト先のURLでインストールしてください`,
          )));
          return;
        }
        const manifest = msg.manifest;
        settle(() => resolve({ manifest, url, origin }));
      }
    };
    const timer = setTimeout(() => {
      settle(() => reject(new Error(
        "ページからmanifestが提示されませんでした。lineextweb.jsを読み込み lineext.init(manifest) を呼んでいるか、ページがiframe埋め込み（frame-ancestors）を許可しているか確認してください",
      )));
    }, timeoutMs);
    iframe.addEventListener("error", () => {
      settle(() => reject(new Error(`ページの読み込みに失敗しました: ${url}`)));
    });
    iframe.addEventListener("load", () => {
      iframe.contentWindow?.postMessage(
        { kind: "lineext-web:host-ready" }, origin,
      );
    });
    window.addEventListener("message", onMessage);
    document.body.append(iframe);
  });
}

function createWebTransport(
  record: InstalledExtension,
  panelMount: PanelMount,
): GuestTransport {
  const web = record.web!;
  const isPanel = Boolean(record.manifest.ui?.panel);
  const wrapper = document.createElement("div");
  wrapper.className = isPanel ? "ext-panel" : "ext-web-resident";
  wrapper.dataset.extId = record.id;
  wrapper.hidden = true;
  const iframe = createWebIframe(web.url);
  iframe.className = "ext-panel-frame";
  if (isPanel) {
    const header = document.createElement("div");
    header.className = "ext-panel-header";
    const title = document.createElement("span");
    title.textContent = record.manifest.ui!.panel!.title;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn btn-ghost btn-small";
    close.textContent = "閉じる";
    close.addEventListener("click", () => panelMount.onCloseRequest(record.id));
    header.append(title, close);
    enablePanelDragResize(header, wrapper);
    iframe.title = record.manifest.ui!.panel!.title;
    wrapper.style.width = `${record.manifest.ui!.panel!.width ?? 360}px`;
    iframe.style.height = `${record.manifest.ui!.panel!.height ?? 480}px`;
    wrapper.append(header, iframe);
  } else {
    iframe.title = record.manifest.name;
    iframe.style.display = "none";
    wrapper.append(iframe);
  }
  panelMount.container.append(wrapper);

  let handler: ((msg: GuestMessage) => void) | null = null;
  let port: MessagePort | null = null;
  let terminated = false;
  let lostNotified = false;
  const queued: HostMessage[] = [];

  const notify = (kind: "guest-lost" | "guest-failed", reason?: string) => {
    if (terminated || lostNotified) return;
    lostNotified = true;
    handler?.({ kind, reason } as unknown as GuestMessage);
  };

  const manifestTimer = setTimeout(() => {
    console.error(`[lineext] ${record.id} web page presented no manifest; restarting`);
    notify("guest-lost");
  }, WEB_MANIFEST_TIMEOUT_MS);

  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    const msg = event.data as { kind?: string; manifest?: unknown } | null;
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "lineext-web:hello") {
      if (!port) {
        iframe.contentWindow?.postMessage(
          { kind: "lineext-web:host-ready" }, web.origin,
        );
      }
      return;
    }
    if (msg.kind !== "lineext-web:manifest") return;
    if (port) {
      // Page reloaded after connecting: the transferred port is dead.
      console.error(`[lineext] ${record.id} web page reloaded; port lost`);
      notify("guest-lost");
      return;
    }
    clearTimeout(manifestTimer);
    let presented;
    try {
      if (event.origin !== web.origin) {
        throw new Error(
          `ページのオリジンがインストール時と異なります（${web.origin} → ${event.origin}）`,
        );
      }
      presented = validateWebManifest(msg.manifest);
      const approvalError = webManifestApprovalError(record.manifest, presented);
      if (approvalError) throw new Error(approvalError);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      try {
        iframe.contentWindow?.postMessage(
          { kind: "lineext-web:rejected", error: reason }, web.origin,
        );
      } catch { /* page gone */ }
      notify("guest-failed", reason);
      return;
    }
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = (e) => handler?.(e.data as GuestMessage);
    port.start();
    iframe.contentWindow?.postMessage(
      { kind: "lineext-web:connect" }, web.origin, [channel.port2],
    );
    for (const queuedMsg of queued.splice(0)) {
      try { port.postMessage(queuedMsg); } catch { /* guest gone */ }
    }
  };

  // Same container-remount detection as zip panels.
  let wasConnected = wrapper.isConnected;
  const observer = new MutationObserver(() => {
    if (wrapper.isConnected) {
      wasConnected = true;
      return;
    }
    if (!terminated && wasConnected) {
      console.error(`[lineext] ${record.id} web iframe removed from DOM; port lost`);
      notify("guest-lost");
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  iframe.addEventListener("error", () => {
    console.error(`[lineext] ${record.id} web iframe load error`);
    if (!port) notify("guest-lost");
  });
  iframe.addEventListener("load", () => {
    if (!port) {
      iframe.contentWindow?.postMessage(
        { kind: "lineext-web:host-ready" }, web.origin,
      );
    }
  });
  window.addEventListener("message", onMessage);

  return {
    post(message) {
      if (port) {
        try { port.postMessage(message); } catch { /* guest gone */ }
      } else {
        // init etc. wait for the manifest handshake + connect.
        queued.push(message);
      }
    },
    onMessage(h) { handler = h; },
    terminate() {
      terminated = true;
      clearTimeout(manifestTimer);
      observer.disconnect();
      window.removeEventListener("message", onMessage);
      wrapper.remove();
      try { port?.close(); } catch { /* ignore */ }
      port = null;
    },
  };
}

/** Show/hide a panel wrapper without destroying the iframe. */
export function setPanelVisible(container: HTMLElement | null, extId: string | null): void {
  if (!container) return;
  for (const el of container.querySelectorAll<HTMLElement>(".ext-panel")) {
    el.hidden = el.dataset.extId !== extId;
  }
}
