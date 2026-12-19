import { SDK_SOURCE } from "./sdk";
import type { GuestMessage, GuestTransport, HostMessage, InstalledExtension } from "./types";

// Browser transports: ui.panel -> sandbox iframe (allow-scripts only,
// opaque origin, kept alive while hidden); otherwise -> Worker.
// Both talk to the host over a MessageChannel port.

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

export interface PanelMount {
  /** Element the panel iframe wrapper is appended to (kept mounted). */
  container: HTMLElement;
  onCloseRequest(extId: string): void;
}

export function createBrowserTransportFactory(mount: () => PanelMount | null) {
  return (record: InstalledExtension): GuestTransport => {
    if (!record.manifest.ui?.panel) return createWorkerTransport(record);
    const panelMount = mount();
    if (!panelMount) throw new Error("panel container is not mounted yet");

    const wrapper = document.createElement("div");
    wrapper.className = "ext-panel";
    wrapper.dataset.extId = record.id;
    wrapper.hidden = true;
    const header = document.createElement("div");
    header.className = "ext-panel-header";
    const title = document.createElement("span");
    title.textContent = record.manifest.ui.panel.title;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn btn-ghost btn-small";
    close.textContent = "閉じる";
    close.addEventListener("click", () => panelMount.onCloseRequest(record.id));
    header.append(title, close);
    const iframe = document.createElement("iframe");
    iframe.className = "ext-panel-frame";
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.title = record.manifest.ui.panel.title;
    const width = record.manifest.ui.panel.width ?? 360;
    const height = record.manifest.ui.panel.height ?? 480;
    wrapper.style.width = `${width}px`;
    iframe.style.height = `${height}px`;
    iframe.srcdoc = buildPanelHtml(record);
    wrapper.append(header, iframe);
    panelMount.container.append(wrapper);

    const channel = new MessageChannel();
    let portSent = false;
    const sendPort = () => {
      if (portSent) return;
      portSent = true;
      // Opaque origin (sandbox without allow-same-origin): targetOrigin "*".
      iframe.contentWindow?.postMessage({ kind: "init-port" }, "*", [channel.port2]);
    };
    // Listener is registered synchronously after append, before the srcdoc
    // document can load, so the load event is reliable. Sending earlier
    // (e.g. setTimeout 0) would lose the port: the guest SDK listener is
    // not registered yet at that point.
    iframe.addEventListener("load", sendPort);

    return portTransport(channel.port1, () => {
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
