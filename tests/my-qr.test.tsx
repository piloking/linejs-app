// @vitest-environment jsdom
// My QR card (自分のticket): explicit-button-only issuance, QR + link
// display, reissue changes the link, expiration/maxUseCount shown
// as-is (epoch-ms-plausible values formatted as a date), unsupported
// backend, and the MockBackend implementation.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import {
  DEFAULT_SETTINGS,
  type LineBackend,
  type UserTicketDto,
} from "../src/backend/types";
import {
  MyQrCard,
  formatEpochMs,
  isPlausibleEpochMs,
  userTicketLink,
} from "../src/ui/MyQr";

let container: HTMLDivElement | undefined;
let mock: MockBackend | undefined;

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  mock?.dispose();
  container = undefined;
  mock = undefined;
});

function mount(backend?: LineBackend) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(<MyQrCard backend={backend} />, container);
  return container;
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.includes(text));

const linkInput = (el: HTMLElement) =>
  el.querySelector<HTMLInputElement>('input[aria-label="友だち追加リンク"]');

describe("user ticket helpers", () => {
  it("builds the https://line.me/ti/p/<id> link", () => {
    expect(userTicketLink("abc123")).toBe("https://line.me/ti/p/abc123");
  });

  it("only epoch-ms-plausible expiration values count as dates", () => {
    expect(isPlausibleEpochMs(999999)).toBe(false); // fixed request echo
    expect(isPlausibleEpochMs(1_800_000_000)).toBe(false); // epoch seconds
    expect(isPlausibleEpochMs(Date.now())).toBe(true);
    expect(isPlausibleEpochMs(Number.NaN)).toBe(false);
  });
});

describe("MockBackend generateUserTicket", () => {
  it("issues mock-user-ticket-<seq> and changes id on reissue", async () => {
    mock = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { qrPinDelayMs: 1, qrReadyDelayMs: 1, replyDelayMs: 1 },
    );
    await mock.loginWithQr({ onQrUrl: () => {}, onPin: () => {} });
    const first = await mock.generateUserTicket();
    const second = await mock.generateUserTicket();
    expect(first.ticketId).toMatch(/^mock-user-ticket-\d+$/);
    expect(second.ticketId).toMatch(/^mock-user-ticket-\d+$/);
    expect(second.ticketId).not.toBe(first.ticketId);
    expect(first.expirationTime).toBe(999999);
    expect(first.maxUseCount).toBe(999999);
  });
});

describe("MyQrCard", () => {
  it("issues only on explicit button press, shows QR/link/meta, reissue changes link", async () => {
    let seq = 0;
    const generateUserTicket = vi.fn(async (): Promise<UserTicketDto> => ({
      ticketId: `ticket-${++seq}`,
      expirationTime: 999999,
      maxUseCount: 999999,
    }));
    const el = mount({ generateUserTicket } as unknown as LineBackend);

    // No auto-issue on mount.
    expect(generateUserTicket).not.toHaveBeenCalled();
    expect(linkInput(el)).toBeNull();

    button(el, "自分のQRコードを発行")!.click();
    await vi.waitFor(() => expect(linkInput(el)?.value)
      .toBe("https://line.me/ti/p/ticket-1"));
    expect(generateUserTicket).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      const img = el.querySelector<HTMLImageElement>("img.qr-image");
      expect(img?.src).toContain("data:image");
    });
    // Raw values as-is; 999999 is not epoch-ms-plausible.
    expect(el.textContent).toContain("有効期限: 999999（生値・単位未検証）");
    expect(el.textContent).toContain("回数上限: 999999");

    button(el, "再発行")!.click();
    await vi.waitFor(() => expect(linkInput(el)?.value)
      .toBe("https://line.me/ti/p/ticket-2"));
    expect(generateUserTicket).toHaveBeenCalledTimes(2);
  });

  it("formats an epoch-ms-plausible expiration as a date with the raw value", async () => {
    const expirationTime = Date.UTC(2027, 0, 2, 3, 4);
    const el = mount({
      generateUserTicket: async () => ({
        ticketId: "ticket-x",
        expirationTime,
        maxUseCount: 5,
      }),
    } as unknown as LineBackend);
    button(el, "自分のQRコードを発行")!.click();
    await vi.waitFor(() => expect(linkInput(el)).toBeTruthy());
    expect(el.textContent).toContain(
      `有効期限: ${formatEpochMs(expirationTime)}（生値 ${expirationTime}）`,
    );
    expect(el.textContent).not.toContain("単位未検証");
    expect(el.textContent).toContain("回数上限: 5");
  });

  it("shows 未対応 and disables issuance without backend support", () => {
    const el = mount({} as LineBackend);
    expect(el.textContent).toContain("未対応");
    expect(button(el, "自分のQRコードを発行")!.disabled).toBe(true);
  });

  it("surfaces issuance errors and allows retry", async () => {
    const el = mount({
      generateUserTicket: async () => { throw new Error("発行できませんでした"); },
    } as unknown as LineBackend);
    button(el, "自分のQRコードを発行")!.click();
    await vi.waitFor(() =>
      expect(el.querySelector('[role="alert"]')?.textContent)
        .toContain("発行できませんでした"));
    expect(linkInput(el)).toBeNull();
    expect(button(el, "自分のQRコードを発行")!.disabled).toBe(false);
  });
});
