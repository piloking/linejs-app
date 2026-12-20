import { SDK_SOURCE } from "./sdk";
import type { GuestMessage, GuestTransport, HostMessage, InstalledExtension } from "./types";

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

function portTransport(port: MessagePort, terminate: () => void): GuestTransport {
  let handler: ((msg: GuestMessage) => void) | null = null;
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
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">` +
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
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const kind = (event.data as { kind?: string } | null)?.kind;
      if (kind === "guest-listening") {
        sendPort();
      } else if (kind === "sandbox-ready" && options.sandboxUrl && !documentSent) {
        // Extension build: the MV3 sandbox page is up; hand it the
        // extension document, which it navigates to as a blob
        // (inline scripts allowed there). Its message listener was
        // registered before it posted sandbox-ready, so this cannot
        // be lost either.
        documentSent = true;
        iframe.contentWindow?.postMessage({ kind: "panel-document", html }, "*");
      }
    };
    window.addEventListener("message", onMessage);
    if (options.sandboxUrl) {
      iframe.src = options.sandboxUrl;
    } else {
      iframe.srcdoc = html;
      // Fallback only: a single srcdoc document whose SDK listener is
      // registered (in <head>) before load. Normally guest-listening
      // has already sent the port and this is a no-op.
      iframe.addEventListener("load", sendPort);
    }

    return portTransport(channel.port1, () => {
      window.removeEventListener("message", onMessage);
      wrapper.remove();
      channel.port1.close();
    });
  };
}

/** Show/hide a panel wrapper without destroying the iframe. */
export function setPanelVisible(container: HTMLElement | null, extId: string | null): void {
  if (!container) return;
  for (const el of container.querySelectorAll<HTMLElement>(".ext-panel")) {
    el.hidden = el.dataset.extId !== extId;
  }
}
