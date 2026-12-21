// @vitest-environment jsdom
// v0.9.3 picker / message-menu fixes (user real-device report
// 2026-12-21): picker tab row clipped by grid height allocation,
// paid-reaction picker rendering every owned emoji at once, and the
// phone message menu being too narrow for its reaction row.
import { readFileSync } from "node:fs";
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clampMsgMenuPosition, msgMenuWidth, PaidReactionPicker,
} from "../src/ui/TalkRoom";
import { VirtualPickerGrid } from "../src/ui/Picker";

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 10));
};

function mount(node: preact.ComponentChild) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node as never, container);
  return container;
}

const paidPackages = (packageCount: number, perPackage: number) =>
  Array.from({ length: packageCount }, (_, p) => ({
    packageId: `pkg-${p}`,
    stickers: Array.from({ length: perPackage }, (_, s) => ({
      stickerId: `${p}-${s}`,
      imageUrl: `https://example.invalid/${p}/${s}.png`,
    })),
  }));

describe("PaidReactionPicker virtualization", () => {
  it("renders only a window of 800 owned emoji, not all of them", async () => {
    const onPick = vi.fn();
    const el = mount(<PaidReactionPicker packages={paidPackages(20, 40)} onPick={onPick} />);
    await flush();
    const buttons = el.querySelectorAll(".paid-reaction-picker button");
    // 6 fallback columns x a few 44px rows (viewport + overscan).
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.length).toBeLessThan(60);
    expect(el.querySelector('[aria-label="絵文字リアクション 0-0"]')).not.toBeNull();
    expect(el.querySelector('[aria-label="絵文字リアクション 19-39"]')).toBeNull();
    // Spacer still represents the full height: ceil(800/6)=134 rows.
    const spacer = el.querySelector(".virtual-spacer") as HTMLElement;
    expect(spacer.style.height).toBe(`${134 * 44}px`);
  });

  it("scrolling reveals the tail and selection still fires", async () => {
    const onPick = vi.fn();
    const el = mount(<PaidReactionPicker packages={paidPackages(20, 40)} onPick={onPick} />);
    await flush();
    const scroller = el.querySelector(".paid-reaction-picker") as HTMLElement;
    scroller.scrollTop = 134 * 44;
    scroller.dispatchEvent(new Event("scroll"));
    await flush();
    const last = el.querySelector('[aria-label="絵文字リアクション 19-39"]');
    expect(last).not.toBeNull();
    expect(el.querySelector('[aria-label="絵文字リアクション 0-0"]')).toBeNull();
    (last as HTMLButtonElement).click();
    expect(onPick).toHaveBeenCalledWith("pkg-19", "19-39");
  });

  it("empty package list shows the notice without a virtual grid", async () => {
    const el = mount(<PaidReactionPicker packages={[]} onPick={() => {}} />);
    await flush();
    expect(el.querySelector(".paid-reaction-picker")?.textContent)
      .toContain("保有LINE絵文字がありません");
    expect(el.querySelectorAll(".paid-reaction-picker button")).toHaveLength(0);
    expect(el.querySelector(".virtual-spacer")).toBeNull();
  });
});

describe("VirtualPickerGrid (emoji-grid shape: 44px cells)", () => {
  it("windows a large emoji set by rows", async () => {
    const items = Array.from({ length: 600 }, (_, i) => ({ key: `e-${i}`, id: i }));
    const onPick = vi.fn();
    const el = mount(
      <VirtualPickerGrid
        class="picker-grid"
        ariaLabel="LINE絵文字"
        items={items}
        minCellWidth={44}
        gap={6}
        rowHeight={50}
        fallbackColumns={8}
        renderItem={(item) => (
          <button key={item.key} type="button" class="emoji-cell"
            aria-label={`LINE絵文字 ${item.id}`}
            onClick={() => onPick(item.id)}>{item.id}</button>
        )}
      />,
    );
    await flush();
    const cells = el.querySelectorAll(".emoji-cell");
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.length).toBeLessThan(100);
    expect(el.querySelector('[aria-label="LINE絵文字 599"]')).toBeNull();
    (cells[0] as HTMLButtonElement).click();
    expect(onPick).toHaveBeenCalledWith(0);
  });
});

describe("message menu width / placement", () => {
  it("phone menu is 320px, desktop 280px, both viewport-capped", () => {
    expect(msgMenuWidth(375)).toBe(320);
    expect(msgMenuWidth(760)).toBe(320);
    expect(msgMenuWidth(761)).toBe(280);
    expect(msgMenuWidth(1280)).toBe(280);
    expect(msgMenuWidth(320)).toBe(304);
    expect(msgMenuWidth(280)).toBe(264);
  });

  it("clamps the menu fully inside the viewport with an 8px margin", () => {
    // Phone, long-press near the bottom-right corner, tall menu
    // (paid picker open): right/bottom edges stay on screen.
    const pos = clampMsgMenuPosition(370, 660, 320, 467, 375, 667);
    expect(pos.left).toBe(375 - 320 - 8);
    expect(pos.top).toBe(667 - 467 - 8);
    expect(pos.left + 320).toBeLessThanOrEqual(375 - 8);
    expect(pos.top + 467).toBeLessThanOrEqual(667 - 8);
    // Click point is kept when the menu fits there.
    expect(clampMsgMenuPosition(40, 120, 320, 300, 375, 667))
      .toEqual({ left: 40, top: 120 });
    // Never closer than 8px to the top-left either.
    expect(clampMsgMenuPosition(0, 0, 320, 300, 375, 667))
      .toEqual({ left: 8, top: 8 });
  });
});

describe("picker / menu CSS height allocation", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const rule = (selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = [...css.matchAll(new RegExp(`${escaped} \\{([^}]*)\\}`, "g"))];
    return matches.map((m) => m[1]).join("\n");
  };

  it("tab row cannot shrink; grid takes the remainder and scrolls", () => {
    expect(rule(".picker")).toContain("height: min(340px, 48dvh)");
    expect(rule(".picker")).toContain("overflow: hidden");
    expect(rule(".picker-tabs")).toContain("flex: none");
    expect(rule(".picker-grid")).toContain("flex: 1 1 auto");
    expect(rule(".picker-grid")).toContain("min-height: 0");
    expect(rule(".picker-grid")).toContain("overflow-y: auto");
    expect(rule(".picker-add")).toContain("flex: none");
  });

  it("paid-reaction picker height is capped; phone menu is wider", () => {
    expect(rule(".paid-reaction-picker")).toContain("height: min(188px, 32dvh)");
    expect(rule(".msg-menu-overlay.msg-menu-message"))
      .toContain("width: min(320px, calc(100vw - 16px))");
    expect(rule(".msg-menu-reactions button")).toContain("flex: 1 1 0");
    expect(rule(".msg-menu-reactions button")).toContain("min-width: 0");
  });
});
