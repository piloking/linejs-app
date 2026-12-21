// @vitest-environment jsdom
// QR login UI: auto-start on mount (no QR-login button), abort on tab
// switch / settings / unmount / explicit cancel, auto-reissue on QR
// expiry, retry on other errors, stale attempts never log in.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend, type MockBackendOptions } from "../src/backend/mock";
import {
  DEFAULT_SETTINGS,
  type LineBackend,
  type LoginEvents,
  type SessionState,
} from "../src/backend/types";
import { Login } from "../src/ui/Login";

const WAITING: MockBackendOptions = {
  qrPinDelayMs: 60_000,
  qrReadyDelayMs: 60_000,
  passwordPinDelayMs: 5,
  passwordReadyDelayMs: 60_000,
  tokenReadyDelayMs: 60_000,
  replyDelayMs: 60_000,
};

let backend: MockBackend | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  backend?.dispose();
  backend = undefined;
  container = undefined;
});

function makeBackend(options: MockBackendOptions = {}) {
  backend = new MockBackend(
    { ...DEFAULT_SETTINGS, backendKind: "mock" },
    { ...WAITING, ...options },
  );
  return backend;
}

function mount(
  b: LineBackend,
  props: { qrReissueDelayMs?: number } = {},
) {
  const onLoggedIn = vi.fn();
  const onOpenSettings = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  render(
    <Login
      backend={b}
      onLoggedIn={onLoggedIn}
      onOpenSettings={onOpenSettings}
      qrReissueDelayMs={props.qrReissueDelayMs}
    />,
    container,
  );
  return { el: container, onLoggedIn, onOpenSettings };
}

const qrImg = (el: HTMLElement) =>
  el.querySelector<HTMLImageElement>("img.qr-image");
const buttonByText = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll("button")].find((n) =>
    n.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;

async function waitQrImg(el: HTMLElement): Promise<HTMLImageElement> {
  await vi.waitFor(() => expect(qrImg(el)).toBeTruthy(), {
    timeout: 3000,
    interval: 10,
  });
  return qrImg(el)!;
}

describe("Login QR auto-start / abort", () => {
  it("mount starts QR login and shows the QR code, with cancel instead of a login button", async () => {
    const b = makeBackend();
    const { el, onLoggedIn } = mount(b);
    const img = await waitQrImg(el);
    expect(img.src).toContain("data:image");
    expect((await b.restoreSession()).status).toBe("logging-in");
    expect(buttonByText(el, "読み取り待ちをキャンセル")).toBeTruthy();
    expect(buttonByText(el, "QRコードを再発行")).toBeUndefined();
    expect(buttonByText(el, "再試行")).toBeUndefined();
    // The only QRログイン-labelled control is the tab itself.
    const qrButtons = [...el.querySelectorAll("button")].filter((n) =>
      n.textContent?.includes("QRコードログイン"),
    );
    expect(qrButtons).toHaveLength(1);
    expect(qrButtons[0].getAttribute("role")).toBe("tab");
    expect(onLoggedIn).not.toHaveBeenCalled();
  });

  it("tab switch aborts the QR wait; returning reissues a new QR code", async () => {
    const b = makeBackend();
    const { el } = mount(b);
    const first = await waitQrImg(el);
    const firstSrc = first.src;

    buttonByText(el, "メールアドレスでログイン")!.click();
    await vi.waitFor(async () =>
      expect(await b.restoreSession()).toEqual({ status: "logged-out" }),
    );
    expect(qrImg(el)).toBeNull();

    buttonByText(el, "QRコードログイン")!.click();
    await vi.waitFor(
      () => expect(qrImg(el)?.src).toBeTruthy(),
      { timeout: 3000, interval: 10 },
    );
    await vi.waitFor(
      () => expect(qrImg(el)!.src).not.toBe(firstSrc),
      { timeout: 3000, interval: 10 },
    );
    expect((await b.restoreSession()).status).toBe("logging-in");
    expect(buttonByText(el, "読み取り待ちをキャンセル")).toBeTruthy();
  });

  it("explicit cancel stops the wait; QRコードを再発行 restarts it", async () => {
    const b = makeBackend();
    const { el, onLoggedIn } = mount(b);
    await waitQrImg(el);

    buttonByText(el, "読み取り待ちをキャンセル")!.click();
    await vi.waitFor(() =>
      expect(el.textContent).toContain("読み取り待ちをキャンセルしました"),
    );
    expect(qrImg(el)).toBeNull();
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });
    expect(onLoggedIn).not.toHaveBeenCalled();

    buttonByText(el, "QRコードを再発行")!.click();
    await waitQrImg(el);
    expect((await b.restoreSession()).status).toBe("logging-in");
    expect(buttonByText(el, "読み取り待ちをキャンセル")).toBeTruthy();
  });

  it("opening settings and unmounting both abort the QR wait", async () => {
    const b = makeBackend();
    const { el, onOpenSettings } = mount(b);
    await waitQrImg(el);
    buttonByText(el, "設定")!.click();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(await b.restoreSession()).toEqual({ status: "logged-out" });

    const b2 = makeBackend();
    const second = mount(b2);
    await waitQrImg(second.el);
    render(null, container!);
    expect(await b2.restoreSession()).toEqual({ status: "logged-out" });
    container = undefined;
  });

  it("expired QR code is auto-reissued with a notice", async () => {
    // Long enough for the first QR image to render before it expires.
    const b = makeBackend({ qrExpireDelayMs: 1000, qrExpireTimes: 1 });
    const { el, onLoggedIn } = mount(b, { qrReissueDelayMs: 10 });
    const first = await waitQrImg(el);
    const firstSrc = first.src;

    await vi.waitFor(
      () =>
        expect(el.textContent).toContain(
          "新しいQRコードを発行しました",
        ),
      { timeout: 3000, interval: 10 },
    );
    await vi.waitFor(
      () => expect(qrImg(el)?.src).not.toBe(firstSrc),
      { timeout: 3000, interval: 10 },
    );
    expect((await b.restoreSession()).status).toBe("logging-in");
    expect(buttonByText(el, "読み取り待ちをキャンセル")).toBeTruthy();
    expect(onLoggedIn).not.toHaveBeenCalled();
  });

  it("password login in flight holds the QR wait", async () => {
    const b = makeBackend();
    const { el } = mount(b);
    await waitQrImg(el);
    buttonByText(el, "メールアドレスでログイン")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector('input[type="email"]')).toBeTruthy(),
    );
    const email = el.querySelector<HTMLInputElement>('input[type="email"]')!;
    const password =
      el.querySelector<HTMLInputElement>('input[type="password"]')!;
    email.value = "user@example.com";
    email.dispatchEvent(new Event("input", { bubbles: true }));
    password.value = "secret";
    password.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(email.value).toBe("user@example.com"));
    el.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(async () =>
      expect((await b.restoreSession()).status).toBe("logging-in"),
    );

    buttonByText(el, "QRコードログイン")!.click();
    await vi.waitFor(() =>
      expect(el.textContent).toContain("他のログインを実行中です"),
    );
    expect(qrImg(el)).toBeNull();
  });
});

describe("Login QR failure / stale attempts", () => {
  it("non-timeout failure shows the error and a retry button (no auto-reissue)", async () => {
    const loginWithQr = vi
      .fn<(events: LoginEvents, signal?: AbortSignal) => Promise<SessionState>>()
      .mockRejectedValueOnce(new Error("network down"))
      .mockImplementation((events) => {
        events.onQrUrl?.("line://au/q/retry");
        return new Promise<SessionState>(() => {});
      });
    const stub = { kind: "mock", loginWithQr } as unknown as LineBackend;
    const { el } = mount(stub);

    await vi.waitFor(() =>
      expect(el.textContent).toContain("network down"),
    );
    expect(buttonByText(el, "再試行")).toBeTruthy();
    // No auto-reissue for non-expiry errors.
    await new Promise((r) => setTimeout(r, 50));
    expect(loginWithQr).toHaveBeenCalledTimes(1);

    buttonByText(el, "再試行")!.click();
    await waitQrImg(el);
    expect(loginWithQr).toHaveBeenCalledTimes(2);
    expect(el.textContent).not.toContain("network down");
  });

  it("a cancelled attempt resolving ready late does not log in", async () => {
    let resolveFirst: ((state: SessionState) => void) | undefined;
    const loginWithQr = vi
      .fn<(events: LoginEvents, signal?: AbortSignal) => Promise<SessionState>>()
      .mockImplementationOnce((events) => {
        events.onQrUrl?.("line://au/q/first");
        events.onPin?.("123456");
        return new Promise<SessionState>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementation((events) => {
        events.onQrUrl?.("line://au/q/second");
        return new Promise<SessionState>(() => {});
      });
    const stub = { kind: "mock", loginWithQr } as unknown as LineBackend;
    const { el, onLoggedIn } = mount(stub);
    await waitQrImg(el);
    await vi.waitFor(() => expect(el.textContent).toContain("123456"));

    buttonByText(el, "読み取り待ちをキャンセル")!.click();
    await vi.waitFor(() =>
      expect(buttonByText(el, "QRコードを再発行")).toBeTruthy(),
    );
    expect(el.textContent).not.toContain("123456");

    // The aborted attempt completes anyway (old QR scanned late).
    resolveFirst!({
      status: "ready",
      profile: { mid: "u-stale", displayName: "stale" },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(onLoggedIn).not.toHaveBeenCalled();
    expect(buttonByText(el, "QRコードを再発行")).toBeTruthy();
  });
});
