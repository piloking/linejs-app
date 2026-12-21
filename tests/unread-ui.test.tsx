// @vitest-environment jsdom
// Talk / Square （オープンチャット) unread separation in the app:
// GNB (and mobile bottom-tab, same rail) badges, document title,
// and browser notifications each keep the two counts apart.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";

const FAST = {
  qrPinDelayMs: 1, qrReadyDelayMs: 2, passwordPinDelayMs: 1,
  passwordReadyDelayMs: 2, tokenReadyDelayMs: 1, replyDelayMs: 30,
};

let backend: MockBackend | undefined;
let container: HTMLDivElement | undefined;
const notifications: { title: string; options?: NotificationOptions }[] = [];

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  backend?.dispose();
  backend = undefined;
  container = undefined;
  notifications.length = 0;
  localStorage.clear();
  location.hash = "";
  document.title = "";
});

const flush = async (ms = 120) => {
  await new Promise((r) => setTimeout(r, ms));
};

function railBadges(el: HTMLElement): string[] {
  return [...el.querySelectorAll(".rail .rail-tab .badge")]
    .map((b) => b.textContent ?? "");
}

describe("unread separation (mock App)", () => {
  it("rail badges + title split Talk/Square; incoming replies notify by source", async () => {
    // Browser notifications: granted + tab hidden, record instead of show.
    class FakeNotification {
      static permission = "granted";
      constructor(title: string, options?: NotificationOptions) {
        notifications.push({ title, options });
      }
    }
    Object.defineProperty(window, "Notification", {
      value: FakeNotification, configurable: true,
    });
    Object.defineProperty(document, "hidden", { value: true, configurable: true });

    backend = new MockBackend({ ...DEFAULT_SETTINGS, backendKind: "mock" }, FAST);
    const state = await backend.loginWithQr({});
    expect(state.status).toBe("ready");
    // Badge totals exclude server-muted chats (v0.9.6).
    const talkSeed = (await backend.listChats())
      .reduce((sum, c) => sum + (c.muted ? 0 : c.unreadCount), 0);
    const squareSeed = (await backend.listSquareChats())
      .reduce((sum, c) => sum + (c.muted ? 0 : c.unreadCount), 0);
    expect(talkSeed).toBeGreaterThan(0);
    expect(squareSeed).toBeGreaterThan(0);

    container = document.createElement("div");
    document.body.appendChild(container);
    render(<App backend={backend} />, container);
    // Badges render synchronously, the title is set from an effect.
    await vi.waitFor(() => {
      expect(railBadges(container!)).toHaveLength(2);
      expect(document.title).toContain("オープンチャット");
    }, { timeout: 5000, interval: 50 });

    // GNB badges: Talk tab then Square tab, each its own count
    // (the mobile bottom tab bar is this same rail via CSS).
    expect(railBadges(container)).toEqual([String(talkSeed), String(squareSeed)]);
    // Title carries the breakdown, not the sum.
    expect(document.title).toBe(
      `(トーク${talkSeed}・オープンチャット${squareSeed}) LINE (linejs)`,
    );

    // Talk reply (room not open): only the Talk badge grows and the
    // notification says トーク.
    await backend.sendText("c-ken", "未読分離テスト");
    await vi.waitFor(() => expect(notifications).toHaveLength(1),
      { timeout: 5000, interval: 50 });
    await flush(50);
    expect(railBadges(container)).toEqual([String(talkSeed + 1), String(squareSeed)]);
    const talkNote = notifications.at(-1);
    expect(talkNote?.title).toContain("トーク");
    expect(talkNote?.title).not.toContain("オープンチャット");
    expect(talkNote?.options?.tag).toBe("linejs:talk:c-ken");

    // Square reply: only the Square badge grows, notification says
    // オープンチャット with square/chat names.
    await backend.sendSquareText("m-hobby-talk", "未読分離テスト");
    await vi.waitFor(() => expect(notifications).toHaveLength(2),
      { timeout: 5000, interval: 50 });
    await flush(50);
    expect(railBadges(container)).toEqual([String(talkSeed + 1), String(squareSeed + 1)]);
    const squareNote = notifications.at(-1);
    expect(squareNote?.title).toContain("オープンチャット");
    expect(squareNote?.title).toContain("雑談");
    expect(squareNote?.options?.tag).toBe("linejs:square:m-hobby-talk");
    await vi.waitFor(() => expect(document.title).toBe(
      `(トーク${talkSeed + 1}・オープンチャット${squareSeed + 1}) LINE (linejs)`,
    ), { timeout: 5000, interval: 50 });
  });
});
