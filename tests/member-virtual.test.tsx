// @vitest-environment jsdom
// Member lists are virtualized (VirtualRows) and the room header …
// menu dedupes extension buttons declared under two locations
// (raw-thrift 生データ in chatMenu + squareChatMenu).
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { dedupeExtMenuButtons } from "../src/ui/TalkRoom";
import { VirtualRows } from "../src/ui/virtual-rows";

afterEach(() => {
  render(null, document.body);
  document.body.innerHTML = "";
});

describe("dedupeExtMenuButtons", () => {
  const btn = (extId: string, buttonId: string, label: string) =>
    ({ extId, extName: extId, buttonId, label });

  it("drops same ext+label from the second location (raw-thrift square)", () => {
    const chatMenu = [btn("raw-thrift", "raw-chat-menu", "生データ"), btn("read-users", "r", "既読")];
    const squareChatMenu = [btn("raw-thrift", "raw-square-chat", "生データ"), btn("mid-tools", "m", "midコピー")];
    expect(dedupeExtMenuButtons(chatMenu, squareChatMenu).map((b) => b.buttonId))
      .toEqual(["m"]);
  });

  it("keeps different labels from the same extension (group)", () => {
    const chatMenu = [btn("raw-thrift", "raw-chat-menu", "生データ")];
    const groupMenu = [btn("raw-thrift", "raw-group", "グループ生データ")];
    expect(dedupeExtMenuButtons(chatMenu, groupMenu)).toHaveLength(1);
  });

  it("keeps same label from different extensions", () => {
    const chatMenu = [btn("a", "1", "生データ")];
    const extra = [btn("b", "2", "生データ")];
    expect(dedupeExtMenuButtons(chatMenu, extra)).toHaveLength(1);
  });
});

describe("VirtualRows member list", () => {
  it("renders only a window of a large member list", () => {
    const members = Array.from({ length: 500 }, (_, i) => ({
      mid: `p-${i}`,
      displayName: `メンバー${i}`,
    }));
    render(
      <VirtualRows
        items={members}
        keyOf={(m) => m.mid}
        className="member-virtual-list"
        listClassName="member-list"
        ariaLabel="メンバー一覧"
        renderItem={(m) => (
          <li data-mid={m.mid}>
            <span>{m.displayName}</span>
          </li>
        )}
      />,
      document.body,
    );
    const box = document.querySelector(".virtual-rows");
    expect(box?.getAttribute("data-virtual-count")).toBe("500");
    const rendered = document.querySelectorAll(".member-list li");
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(100);
    expect(document.body.textContent).toContain("メンバー0");
    expect(document.body.textContent).not.toContain("メンバー499");
    // Spacer carries the full estimated height.
    const spacer = document.querySelector(".virtual-spacer") as HTMLElement;
    expect(parseInt(spacer.style.height, 10)).toBe(500 * 56);
  });
});
