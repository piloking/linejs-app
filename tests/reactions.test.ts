// Official reaction display ordering: newest first by atMillis,
// entries without atMillis (old DB records / Square placeholders)
// last in stable order; list rows dedupe by reactor mid.
import { describe, expect, it } from "vitest";
import { reactionListRows, sortReactions } from "../src/ui/reactions";

describe("sortReactions", () => {
  it("orders by atMillis descending, missing atMillis last and stable", () => {
    const sorted = sortReactions([
      { mid: "a", reaction: "👍", atMillis: 100 },
      { mid: "b", reaction: "❤️" },
      { mid: "c", reaction: "😂", atMillis: 300 },
      { mid: "d", reaction: "😮" },
      { mid: "e", reaction: "😢", atMillis: 200 },
    ]);
    expect(sorted.map((r) => r.mid)).toEqual(["c", "e", "a", "b", "d"]);
  });
});

describe("reactionListRows", () => {
  it("dedupes by mid keeping the newest entry", () => {
    const rows = reactionListRows([
      { mid: "a", reaction: "👍", atMillis: 100 },
      { mid: "b", reaction: "❤️", atMillis: 200 },
      { mid: "a", reaction: "", atMillis: 300 },
    ]);
    expect(rows.map((r) => [r.mid, r.reaction])).toEqual([
      ["a", ""],
      ["b", "❤️"],
    ]);
  });
});
