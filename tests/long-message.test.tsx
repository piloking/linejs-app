import { describe, expect, it } from "vitest";
import {
  isLongMessageText, LONG_MESSAGE_MAX_CHARS, LONG_MESSAGE_MAX_LINES,
  truncateDecorations, truncateLongMessageText,
} from "../src/ui/TalkRoom";

describe("long message truncation", () => {
  it("short text is not long", () => {
    expect(isLongMessageText("こんにちは")).toBe(false);
    expect(isLongMessageText("a".repeat(LONG_MESSAGE_MAX_CHARS))).toBe(false);
    expect(isLongMessageText(Array(LONG_MESSAGE_MAX_LINES).fill("行").join("\n"))).toBe(false);
  });
  it("over char or line budget is long", () => {
    expect(isLongMessageText("a".repeat(LONG_MESSAGE_MAX_CHARS + 1))).toBe(true);
    expect(isLongMessageText(Array(LONG_MESSAGE_MAX_LINES + 1).fill("行").join("\n"))).toBe(true);
  });
  it("truncate keeps first 1000 chars / 20 lines", () => {
    expect(truncateLongMessageText("a".repeat(1500))).toBe("a".repeat(1000));
    const lines = Array(30).fill("行").join("\n");
    expect(truncateLongMessageText(lines).split("\n")).toHaveLength(20);
  });
  it("decorations: mention/emoji runs kept whole, plain runs cut", () => {
    const segs = truncateDecorations([
      { text: "x".repeat(990) },
      { text: "@花子", mention: { mid: "u1" } },
      { text: "y".repeat(100) },
    ]);
    expect(segs[1].mention?.mid).toBe("u1");
    expect(segs).toHaveLength(3);
    expect(segs[2].text).toHaveLength(7); // budget remainder
    const cut = truncateDecorations([{ text: "a".repeat(2000) }]);
    expect(cut[0].text).toHaveLength(1000);
  });
});
