// @vitest-environment jsdom
// LIFF overlay: extension-form flow with fake chrome.* APIs
// (permissions/scripting/DNR), bridge call answering, send confirmation,
// and bookmarklet fallback. Real Chrome extension injection is not
// available in this VM (headless shell), so chrome.* is stubbed here.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";
import { buildLiffIframeUrl, LiffOverlay } from "../src/ui/Liff";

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

/** Open the overlay in extension form up to the iframe, with a
 * bridge-message dispatcher bound to the current iframe. */
async function openExtensionLiff(
  liffId = "mock-liff-1",
  props: { onClose?: () => void; onNotice?: (text: string) => void } = {},
) {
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
  const issueSpy = vi.spyOn(backend, "issueLiffView");
  const root = mount(
    <LiffOverlay
      backend={backend}
      launch={{ liffId }}
      onClose={props.onClose ?? (() => {})}
      onNotice={props.onNotice}
      extensionOverride
    />,
  );
  buttonByText(root, "トークンを発行する").click();
  await flush();
  buttonByText(root, "表示する").click();
  await flush();
  const iframe = () =>
    root.querySelector("iframe.liff-frame") as HTMLIFrameElement | null;
  if (!iframe()) throw new Error("iframe did not open");
  const dispatch = (data: Record<string, unknown>) => {
    const frame = iframe();
    if (!frame) throw new Error("no iframe to dispatch from");
    const posted: unknown[] = [];
    const fakeWindow = { postMessage: (msg: unknown) => posted.push(msg) };
    Object.defineProperty(frame, "contentWindow", {
      value: fakeWindow,
      configurable: true,
    });
    const event = new MessageEvent("message", {
      data,
      origin: "http://127.0.0.1:8917",
    });
    Object.defineProperty(event, "source", { value: fakeWindow });
    window.dispatchEvent(event);
    return posted;
  };
  return { root, backend, issueSpy, registered, dnrRules, iframe, dispatch };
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
    // App-language hand-off (default UI locale ja) before the bridge.
    expect(JSON.stringify(registered[0])).toContain("liff-lang-ja.js");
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

  it("buildLiffIframeUrl: all query params carried, carried feature_token wins in hash", () => {
    const url = new URL(buildLiffIframeUrl(
      {
        liffId: "mock-liff-1",
        url: "https://example.invalid/app?b=default",
        accessToken: "dummy-access",
        featureToken: "dummy-issued",
        scopes: [],
        features: [],
        channelId: "dummy-channel",
      },
      {
        liffId: "mock-liff-1",
        path: "/sub",
        query: "feature_token=dummy-carried&a=1&a=2&b=x",
      },
    ));
    expect(url.pathname).toBe("/app/sub");
    expect(url.searchParams.getAll("a")).toEqual(["1", "2"]);
    expect(url.searchParams.get("b")).toBe("x");
    expect(url.searchParams.get("feature_token")).toBe("dummy-carried");
    const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
    expect(hash.get("feature_token")).toBe("dummy-carried");
    expect(hash.get("access_token")).toBe("dummy-access");
  });

  it("liff-navigate same liffId: ignored, no re-issue, display kept", async () => {
    const { root, issueSpy, registered, dnrRules, iframe, dispatch } =
      await openExtensionLiff();
    const srcBefore = iframe()!.src;
    // Repeated self-navigations (more than the restart cap) are all
    // ignored: not errors, and not counted toward the loop cap.
    for (let i = 0; i < 6; i++) {
      dispatch({
        source: "linejs-app-liff-bridge",
        type: "liff-navigate",
        url: `liff://app/mock-liff-1?feature_token=dummy-carried&foo=bar&i=${i}`,
      });
      await flush();
    }
    expect(issueSpy).toHaveBeenCalledTimes(1); // initial issue only
    expect(registered).toHaveLength(1);
    expect(dnrRules).toHaveLength(1);
    expect(iframe()).toBeTruthy();
    expect(iframe()!.src).toBe(srcBefore);
    expect(root.textContent).not.toContain("スコープ:");
    expect(root.textContent).not.toContain("無限ループ防止");
  });

  it("liff-navigate different liffId: ready confirm, all params carried", async () => {
    const { root, issueSpy, registered, iframe, dispatch } =
      await openExtensionLiff();
    dispatch({
      source: "linejs-app-liff-bridge",
      type: "liff-navigate",
      url: "liff://app/mock-liff-2?feature_token=dummy-carried&foo=bar&foo=baz&x=1",
    });
    await flush();

    expect(issueSpy).toHaveBeenCalledTimes(2);
    expect(issueSpy).toHaveBeenLastCalledWith("mock-liff-2", undefined);
    expect(iframe()).toBeNull();
    expect(root.textContent).toContain("mock-liff-2");
    expect(root.textContent).toContain("スコープ:");
    buttonByText(root, "表示する").click();
    await flush();
    const src = new URL(iframe()!.src);
    expect(src.pathname).toBe("/liff-app/mock-liff-2");
    // Every query parameter carried, duplicates included.
    expect(src.searchParams.getAll("foo")).toEqual(["bar", "baz"]);
    expect(src.searchParams.get("x")).toBe("1");
    expect(src.searchParams.get("feature_token")).toBe("dummy-carried");
    // Carried feature_token wins in the hash over the issued one.
    const hash = new URLSearchParams(src.hash.replace(/^#/, ""));
    expect(hash.get("feature_token")).toBe("dummy-carried");
    expect(registered).toHaveLength(2);

    // Bridge calls accept both the carried and the issued token.
    for (const token of ["dummy-carried", "mock-liff-feature-token"]) {
      const posted = dispatch({
        source: "linejs-app-liff-bridge",
        type: "call",
        apiName: "iap.createPayment",
        featureToken: token,
        callbackId: `cb-${token}`,
        params: {},
      });
      await flush();
      expect(JSON.stringify(posted)).toContain("NOT_SUPPORTED");
      expect(JSON.stringify(posted)).not.toContain("INVALID_FEATURE_TOKEN");
    }
    const rejected = dispatch({
      source: "linejs-app-liff-bridge",
      type: "call",
      apiName: "iap.createPayment",
      featureToken: "dummy-wrong",
      callbackId: "cb-wrong",
      params: {},
    });
    await flush();
    expect(JSON.stringify(rejected)).toContain("INVALID_FEATURE_TOKEN");
  });

  it("liff-navigate loop: capped at 5 restarts total, then error", async () => {
    const { root, issueSpy, iframe, dispatch } = await openExtensionLiff();
    // Bounce between two apps; each restart needs the ready confirm.
    // Same-liffId navigations interleaved must not consume the cap.
    let current = "mock-liff-1";
    for (let i = 0; i < 5; i++) {
      dispatch({
        source: "linejs-app-liff-bridge",
        type: "liff-navigate",
        url: `liff://app/${current}?feature_token=dummy-self-${i}`,
      });
      await flush();
      expect(iframe()).toBeTruthy();
      const next = current === "mock-liff-1" ? "mock-liff-2" : "mock-liff-1";
      dispatch({
        source: "linejs-app-liff-bridge",
        type: "liff-navigate",
        url: `liff://app/${next}?feature_token=dummy-${i}`,
      });
      await flush();
      expect(iframe()).toBeNull(); // ready confirm
      buttonByText(root, "表示する").click();
      await flush();
      expect(iframe()).toBeTruthy();
      current = next;
    }
    expect(issueSpy).toHaveBeenCalledTimes(6); // initial + 5 restarts
    const next = current === "mock-liff-1" ? "mock-liff-2" : "mock-liff-1";
    dispatch({
      source: "linejs-app-liff-bridge",
      type: "liff-navigate",
      url: `liff://app/${next}?feature_token=dummy-loop`,
    });
    await flush();
    expect(issueSpy).toHaveBeenCalledTimes(6); // no 6th re-issue
    expect(iframe()).toBeNull();
    expect(root.textContent).toContain("無限ループ防止");
    expect(root.textContent).toContain("5回");
  });

  it("openWindow liff:// same liffId: ignored, no external confirm", async () => {
    const { root, issueSpy, iframe, dispatch } = await openExtensionLiff();
    const srcBefore = iframe()!.src;
    const posted = dispatch({
      source: "linejs-app-liff-bridge",
      type: "call",
      apiName: "openWindow",
      featureToken: "mock-liff-feature-token",
      callbackId: "cb-open-same",
      params: { url: "liff://app/mock-liff-1?feature_token=dummy-open&y=2" },
    });
    await flush();
    expect(root.textContent).not.toContain("外部ページを開こうとしています");
    expect(JSON.stringify(posted)).not.toContain("NOT_SUPPORTED");
    expect(JSON.stringify(posted)).not.toContain("USER_CANCELLED");
    expect(issueSpy).toHaveBeenCalledTimes(1); // no re-issue
    expect(iframe()).toBeTruthy();
    expect(iframe()!.src).toBe(srcBefore);
  });

  it("openWindow liff:// different liffId: restart via ready confirm", async () => {
    const { root, issueSpy, iframe, dispatch } = await openExtensionLiff();
    const posted = dispatch({
      source: "linejs-app-liff-bridge",
      type: "call",
      apiName: "openWindow",
      featureToken: "mock-liff-feature-token",
      callbackId: "cb-open-diff",
      params: { url: "liff://app/mock-liff-2?feature_token=dummy-open&y=2" },
    });
    await flush();
    expect(root.textContent).not.toContain("外部ページを開こうとしています");
    expect(JSON.stringify(posted)).not.toContain("NOT_SUPPORTED");
    expect(JSON.stringify(posted)).not.toContain("USER_CANCELLED");
    expect(issueSpy).toHaveBeenCalledTimes(2);
    expect(issueSpy).toHaveBeenLastCalledWith("mock-liff-2", undefined);
    expect(iframe()).toBeNull(); // ready confirm first
    expect(root.textContent).toContain("スコープ:");
    buttonByText(root, "表示する").click();
    await flush();
    const src = new URL(iframe()!.src);
    expect(src.pathname).toBe("/liff-app/mock-liff-2");
    expect(src.searchParams.get("y")).toBe("2");
    expect(new URLSearchParams(src.hash.replace(/^#/, "")).get("feature_token"))
      .toBe("dummy-open");
  });

  it("line-navigate createSquare: closes overlay, routes with octid", async () => {
    const onClose = vi.fn();
    const { dispatch } = await openExtensionLiff("mock-liff-1", { onClose });
    dispatch({
      source: "linejs-app-liff-bridge",
      type: "line-navigate",
      url: "line://square/createSquare?octid=ref-1",
    });
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#/squares/create?octid=ref-1");
  });

  it("line-navigate dangerous: notice, overlay stays open", async () => {
    const onClose = vi.fn();
    const onNotice = vi.fn();
    const { iframe, dispatch } = await openExtensionLiff("mock-liff-1", {
      onClose,
      onNotice,
    });
    dispatch({
      source: "linejs-app-liff-bridge",
      type: "line-navigate",
      url: "line://au/q/secret",
    });
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining("認証"));
    expect(iframe()).toBeTruthy();
  });

  it("openWindow line://: app link handler, no external confirm", async () => {
    const onClose = vi.fn();
    const { root, dispatch } = await openExtensionLiff("mock-liff-1", { onClose });
    const posted = dispatch({
      source: "linejs-app-liff-bridge",
      type: "call",
      apiName: "openWindow",
      featureToken: "mock-liff-feature-token",
      callbackId: "cb-open-line",
      params: { url: "line://nv/chat" },
    });
    await flush();
    expect(root.textContent).not.toContain("外部ページを開こうとしています");
    expect(JSON.stringify(posted)).not.toContain("NOT_SUPPORTED");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#/chats");
  });
});
