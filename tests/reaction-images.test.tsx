// @vitest-environment jsdom
// Standard reactions render as the official extension's icon_100N_32x32.svg
// images (src/ui/reactions.tsx), not Unicode emoji text. DTO values stay
// emoji; paid (LINE絵文字) reactions are untouched.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type LineBackend, type MessageDto } from "../src/backend/types";
import { DEFAULT_UI } from "../src/state/settings";
import { ReactionImage, STANDARD_REACTIONS, standardReaction } from "../src/ui/reactions";
import { TalkRoom } from "../src/ui/TalkRoom";

const PROFILE = { mid: "u-self", displayName: "自分" };
const FRIENDS = [{ mid: "u-a", displayName: "相手A", isFriend: true }];
const CHAT = { mid: "c-room", type: "user" as const, name: "相手A", unreadCount: 0 };
const T0 = new Date(2026, 11, 21, 12, 0, 0).getTime();

let container: HTMLDivElement | undefined;
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 5));
};
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});
function mount(node: preact.ComponentChild) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node as never, container);
  return container;
}

describe("standard reaction images", () => {
  it("covers the 6 predefined types with official SVG sources", () => {
    expect(STANDARD_REACTIONS.map((r) => [r.type, r.emoji])).toEqual([
      ["LOVE", "❤️"], ["NICE", "👍"], ["FUN", "😂"],
      ["OMG", "😮"], ["SAD", "😢"], ["AMAZING", "🙏"],
    ]);
    for (const r of STANDARD_REACTIONS) {
      expect(r.svg.startsWith('<svg width="32" height="32"')).toBe(true);
      expect(r.src.startsWith("data:image/svg+xml;utf8,")).toBe(true);
      expect(decodeURIComponent(r.src.slice("data:image/svg+xml;utf8,".length)))
        .toBe(r.svg);
    }
    // Distinct artwork per type, and ❤ (no VS16) is LOVE.
    expect(new Set(STANDARD_REACTIONS.map((r) => r.svg)).size).toBe(6);
    expect(standardReaction("❤")?.type).toBe("LOVE");
    expect(standardReaction("ALL")).toBeUndefined();
  });

  it("ReactionImage renders img with type alt; unknown falls back to text", () => {
    const el = mount(<div><ReactionImage emoji="👍" /><ReactionImage emoji="ALL" /></div>);
    const img = el.querySelector("img.reaction-img")!;
    expect(img.getAttribute("alt")).toBe("NICEリアクション");
    expect(img.getAttribute("data-reaction-type")).toBe("NICE");
    expect(el.textContent).toContain("ALL");
  });

  it("TalkRoom chip + picker use images, keep count/selection, send emoji DTO", async () => {
    const react = vi.fn(async () => {});
    const message: MessageDto = {
      id: "m-1", chatMid: "c-room", fromMid: "u-a", kind: "text", text: "hi",
      createdAt: T0, e2eeState: "decrypted",
      reactions: [
        { mid: "u-a", reaction: "❤️" },
        { mid: "u-self", reaction: "❤️" },
        { mid: "u-b", reaction: "😢" },
      ],
    };
    const backend = {
      kind: "mock",
      listMessages: async () => ({ messages: [message] }),
      markRead: async () => {},
      react,
      listChats: async () => [CHAT],
    } as unknown as LineBackend;
    const el = mount(
      <TalkRoom backend={backend} chatMid="c-room" chat={CHAT} profile={PROFILE}
        friends={FRIENDS} ui={DEFAULT_UI}
        conn={{ ...DEFAULT_SETTINGS, backendKind: "mock" }}
        incoming={[]} onBack={() => {}} onRead={() => {}} />,
    );
    await flush();
    const chips = [...el.querySelectorAll(".reaction-chip")];
    expect(chips).toHaveLength(2);
    expect(chips[0].querySelector("img.reaction-img")?.getAttribute("alt"))
      .toBe("LOVEリアクション");
    expect(chips[0].textContent).toContain("2");
    expect(chips[1].querySelector("img.reaction-img")?.getAttribute("alt"))
      .toBe("SADリアクション");
    expect(el.querySelector(".reactions")?.textContent).not.toContain("❤️");

    el.querySelector(".msg-row[data-message-id='m-1']")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    await flush();
    const buttons = [...el.querySelectorAll<HTMLButtonElement>(
      ".msg-menu-reactions > button:not(.msg-menu-more-reactions)")];
    expect(buttons).toHaveLength(6);
    expect(buttons.map((b) => b.querySelector("img")?.getAttribute("data-reaction-type")))
      .toEqual(["LOVE", "NICE", "FUN", "OMG", "SAD", "AMAZING"]);
    expect(buttons[0].getAttribute("aria-label")).toContain("LOVE");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[0].classList.contains("reaction-selected")).toBe(true);
    expect(buttons[1].getAttribute("aria-pressed")).toBe("false");

    buttons[1].click();
    await flush();
    expect(react).toHaveBeenCalledWith("c-room", "m-1", "👍");
  });
});
