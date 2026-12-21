// @vitest-environment jsdom
// LIFF overlay: extension-form flow with fake chrome.* APIs
// (permissions/scripting/DNR), bridge call answering, send confirmation,
// and bookmarklet fallback. Real Chrome extension injection is not
// available in this VM (headless shell), so chrome.* is stubbed here.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";
import { LiffOverlay } from "../src/ui/Liff";

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  delete (globalThis as { chrome?: unknown }).chrome;
});

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 10));
};

function mount(node: Parameters<typeof render>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node, container);
  return container;
}

function buttonByText(root: HTMLElement, text: string) {
  const btn = [...root.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  );
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn;
}

describe("LiffOverlay", () => {
  it("extension form: issue -> confirm origin/scopes -> iframe + bridge", async () => {
    const registered: unknown[] = [];
    const dnrRules: unknown[] = [];
    (globalThis as { chrome?: unknown }).chrome = {
      permissions: {
        contains: vi.fn(async () => false),
        request: vi.fn(async () => true),
      },
      scripting: {
        registerContentScripts: vi.fn(async (scripts: unknown[]) => {
          registered.push(...scripts);
        }),
        unregisterContentScripts: vi.fn(async () => {}),
      },
      declarativeNetRequest: {
        updateSessionRules: vi.fn(async (options: unknown) => {
          dnrRules.push(options);
        }),
      },
      tabs: { getCurrent: vi.fn(async () => ({ id: 42 })) },
    };
    const backend = new MockBackend({
      ...DEFAULT_SETTINGS,
      endpoint: "http://127.0.0.1:8917",
    });
    const onClose = vi.fn();
    const root = mount(
      <LiffOverlay
        backend={backend}
        launch={{ liffId: "mock-liff-1" }}
        onClose={onClose}
        extensionOverride
      />,
    );
    buttonByText(root, "トークンを発行する").click();
    await flush();
    expect(root.textContent).toContain("http://127.0.0.1:8917");
    expect(root.textContent).toContain("profile");
    buttonByText(root, "表示する").click();
    await flush();

    const iframe = root.querySelector("iframe.liff-frame") as HTMLIFrameElement;
    expect(iframe).toBeTruthy();
    expect(iframe.src).toContain("/liff-app/mock-liff-1#");
    expect(iframe.src).toContain("access_token=mock-liff-access-mock-liff-1");
    expect(iframe.src).toContain("feature_token=mock-liff-feature-token");
    expect(registered).toHaveLength(1);
    expect(JSON.stringify(registered[0])).toContain("liff-bridge.js");
    expect(JSON.stringify(dnrRules)).toContain("x-frame-options");

    // Bridge call from the LIFF frame: iap is explicitly unsupported.
    const posted: unknown[] = [];
    const fakeWindow = {
      postMessage: (msg: unknown) => posted.push(msg),
    };
    Object.defineProperty(iframe, "contentWindow", { value: fakeWindow });
    const dispatchBridge = (data: Record<string, unknown>) => {
      const event = new MessageEvent("message", {
        data,
        origin: "http://127.0.0.1:8917",
      });
      Object.defineProperty(event, "source", { value: fakeWindow });
      window.dispatchEvent(event);
    };
    dispatchBridge({
      source: "linejs-app-liff-bridge",
      type: "call",
      apiName: "iap.createPayment",
      featureToken: "mock-liff-feature-token",
      callbackId: "cb-1",
      params: {},
    });
    await flush();
    expect(JSON.stringify(posted)).toContain("NOT_SUPPORTED");

    // Send confirmation: held until the user approves.
    dispatchBridge({
      source: "linejs-app-liff-bridge",
      type: "confirm-send",
      confirmId: "confirm-1",
      url: "https://api.line.me/message/v3/share",
      body: "{\"messages\":[{\"type\":\"text\",\"text\":\"hi\"}]}",
    });
    await flush();
    expect(root.textContent).toContain("メッセージを送信しようとしています");
    buttonByText(root, "拒否する").click();
    await flush();
    expect(JSON.stringify(posted)).toContain('"ok":false');

    // closeWindow closes the overlay.
    dispatchBridge({
      source: "linejs-app-liff-bridge",
      type: "call",
      apiName: "closeWindow",
      featureToken: "mock-liff-feature-token",
      callbackId: "cb-2",
      params: {},
    });
    await flush();
    expect(onClose).toHaveBeenCalled();
  });

  it("bookmarklet form: external fallback dialog, no token issue", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS);
    const issue = vi.spyOn(backend, "issueLiffView");
    const root = mount(
      <LiffOverlay
        backend={backend}
        launch={{ liffId: "mock-liff-1" }}
        onClose={() => {}}
        extensionOverride={false}
      />,
    );
    expect(root.textContent).toContain("内蔵表示はできません");
    expect(root.textContent).toContain("外部ブラウザで開く");
    expect(issue).not.toHaveBeenCalled();
  });
});
