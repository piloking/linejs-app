// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyChatSort, type ChatDto } from "../src/backend/types";
import { buildDecorationMetadata, textDecorations } from "../src/backend/linejs/dto";
import {
  applySquareEvent,
  createSquareSyncState,
  restoreSquareSync,
  serializeSquareSync,
} from "../src/backend/linejs/square-sync";
import { computeRange, indexAtOffset, prefixOffsets } from "../src/ui/virtual";
import { customPackage } from "../src/ui/Picker";
import { parseProductProperty } from "../src/backend/linejs/backend";
import { isRenderableFlex, validateFlex } from "../src/ui/FlexMessage";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";

const chat = (mid: string, unreadCount: number, lastMessageAt: number, pinned = false): ChatDto => ({
  mid, type: "user", name: mid, unreadCount, lastMessageAt, pinned,
});

describe("chat sort modes", () => {
  const chats = [chat("a", 0, 300), chat("b", 3, 100), chat("c", 3, 200), chat("d", 1, 400), chat("e", 0, 500, true)];
  it("unread: APK order pinned, mentioned, unread, read, recent within", () => {
    expect(applyChatSort(chats, "unread").map((c) => c.mid)).toEqual(["e", "d", "c", "b", "a"]);
  });
  it("recent: pinned first, then last updated", () => {
    expect(applyChatSort(chats, "recent").map((c) => c.mid)).toEqual(["e", "d", "a", "c", "b"]);
  });
  it("unreadOnly filters and keeps unread order", () => {
    expect(applyChatSort(chats, "unreadOnly").map((c) => c.mid)).toEqual(["d", "c", "b"]);
  });
});

describe("virtual list math", () => {
  it("prefix offsets + index lookup", () => {
    const offsets = prefixOffsets([10, 20, 30]);
    expect(offsets).toEqual([0, 10, 30, 60]);
    expect(indexAtOffset(offsets, 0)).toBe(0);
    expect(indexAtOffset(offsets, 10)).toBe(1);
    expect(indexAtOffset(offsets, 59)).toBe(2);
  });
  it("range covers viewport + overscan only", () => {
    const offsets = prefixOffsets(Array.from({ length: 1000 }, () => 50));
    const range = computeRange(offsets, 10000, 600, 600);
    expect(range.start).toBe(188);
    expect(range.end).toBeLessThan(230);
    expect(range.totalHeight).toBe(50000);
    expect(range.offsetTop).toBe(9400);
  });
  it("empty list", () => {
    expect(computeRange(prefixOffsets([]), 0, 600, 600)).toEqual({
      start: 0, end: 0, offsetTop: 0, totalHeight: 0,
    });
  });
});

describe("text decorations (mention / replacee)", () => {
  it("parses mention + self flag", () => {
    const text = "@自分 確認お願い";
    const meta = { MENTION: JSON.stringify({ MENTIONEES: [{ S: "0", E: "3", M: "u-self" }] }) };
    const segs = textDecorations(text, meta, ["u-self"]);
    expect(segs?.[0]).toEqual({ text: "@自分", mention: { mid: "u-self", self: true } });
    expect(segs?.[1].text).toBe(" 確認お願い");
  });
  it("parses replacee LINE emoji", () => {
    const text = "ありがとう (emoji) また明日";
    const meta = {
      REPLACE: JSON.stringify({ sticon: { resources: [
        { S: 5, E: 12, productId: "p1", sticonId: "9", version: 1, resourceType: "STATIC" },
      ] } }),
    };
    const segs = textDecorations(text, meta, []);
    expect(segs?.[1].emoji).toEqual({
      productId: "p1", sticonId: "9",
      url: "https://stickershop.line-scdn.net/sticonshop/v1/sticon/p1/android/9.png",
    });
  });
  it("malformed metadata never throws", () => {
    expect(textDecorations("hi", { MENTION: "{broken", REPLACE: "[]" }, [])).toBeUndefined();
    expect(textDecorations("hi", {}, [])).toBeUndefined();
  });
  it("builds send metadata round-trip", () => {
    const text = "@葵 ありがとう (emoji)";
    const meta = buildDecorationMetadata(text, [{ mid: "u-aoi", name: "葵" }], [{ productId: "p1", sticonId: "2" }]);
    const segs = textDecorations(text, meta, []);
    expect(segs?.[0].mention?.mid).toBe("u-aoi");
    expect(segs?.some((s) => s.emoji?.sticonId === "2")).toBe(true);
  });
});

describe("square sync fold (fetchMyEvents)", () => {
  const square = { mid: "s1", name: "Sq", revision: 1 };
  const chatObj = { squareChatMid: "m1", squareMid: "s1", name: "Chat", type: 4, squareChatRevision: 1, maxMemberCount: 100, state: 0 };
  it("reconstructs joined squares/chats from create events, removes on leave", () => {
    const state = createSquareSyncState();
    applySquareEvent(state, {
      type: "NOTIFIED_CREATE_SQUARE_MEMBER",
      payload: { notifiedCreateSquareMember: {
        square, squareAuthority: {}, squareStatus: { memberCount: 3 },
        squareMember: { squareMemberMid: "p1", squareMid: "s1", displayName: "自分", membershipState: 2 },
      } },
    } as never);
    applySquareEvent(state, {
      type: "NOTIFIED_CREATE_SQUARE_CHAT_MEMBER",
      payload: { notifiedCreateSquareChatMember: {
        chat: chatObj, chatStatus: { otherStatus: { unreadMessageCount: 2 } },
        chatMember: { squareMemberMid: "p1", squareChatMid: "m1", membershipState: 1 },
      } },
    } as never);
    expect(state.squares.get("s1")?.name).toBe("Sq");
    expect(state.chats.get("m1")?.unreadCount).toBe(2);
    expect(state.selfMember.get("s1")).toBe("p1");
    // persistence round-trip
    const restored = restoreSquareSync(serializeSquareSync(state));
    expect(restored?.chats.get("m1")?.name).toBe("Chat");
    // leave removes the chat
    applySquareEvent(state, {
      type: "NOTIFIED_LEAVE_SQUARE_CHAT",
      payload: { notifiedLeaveSquareChat: { squareChatMid: "m1", squareMemberMid: "p1" } },
    } as never);
    expect(state.chats.has("m1")).toBe(false);
  });
  it("unknown events are ignored", () => {
    const state = createSquareSyncState();
    expect(applySquareEvent(state, { type: "SOMETHING_ELSE", payload: {} } as never)).toBe(false);
  });
});

describe("picker helpers", () => {
  it("parses real ProductDetail numeric shape (sticker + sticon)", () => {
    // linejs defs name the result struct obfuscated, so the decoded
    // product is fully numeric-keyed: 95 productProperty union.
    const sticker = parseProductProperty({
      1: "11537", 11: "pkg", 21: 1,
      95: { 1: { 9: ["10", "11"], 16: true, 17: { 1: 2 } } },
    });
    expect(sticker).toEqual({
      stickerIds: ["10", "11"], emoji: false,
      availableForCombinationSticker: true, combinationUseType: "SAME_PACKAGE",
    });
    const sticon = parseProductProperty({ 1: "e1", 95: { 3: { 2: ["1", "2"] } } });
    expect(sticon).toEqual({ stickerIds: ["1", "2"], emoji: true });
    // Named shape also accepted.
    expect(parseProductProperty({
      productProperty: { stickerProperty: { stickerIds: ["5"] } },
    }).stickerIds).toEqual(["5"]);
    expect(parseProductProperty({}).stickerIds).toEqual([]);
  });
  it("custom package builds sticker urls", () => {
    const pkg = customPackage("42");
    expect(pkg.stickers).toHaveLength(40);
    expect(pkg.stickers[0].imageUrl).toContain("/sticker/1/");
    expect(customPackage("e1", true).emoji).toBe(true);
  });
});

describe("flex", () => {
  it("renderable check", () => {
    expect(isRenderableFlex({ type: "bubble" })).toBe(true);
    expect(isRenderableFlex({ type: "carousel" })).toBe(true);
    expect(isRenderableFlex({ type: "box" })).toBe(false);
    expect(isRenderableFlex(null)).toBe(false);
  });
  it("validator accepts a bubble, flags garbage", () => {
    const ok = validateFlex({ type: "bubble", body: { type: "box", layout: "vertical", contents: [{ type: "text", text: "hi" }] } });
    expect(Array.isArray(ok)).toBe(true);
    const bad = validateFlex({ type: "bubble", body: 42 });
    expect(bad.length).toBeGreaterThan(0);
  });
});

describe("mock backend additions", () => {
  it("sticker packages + history paging to the end", async () => {
    const backend = new MockBackend(DEFAULT_SETTINGS, {
      qrPinDelayMs: 0, qrReadyDelayMs: 0, bulkHistory: 120,
    });
    await backend.loginWithToken("mock-token");
    const packages = await backend.listStickerPackages();
    expect(packages.map((p) => p.packageId)).toContain("mock-emoji-1");
    expect(packages.find((p) => p.emoji)?.stickers.length).toBeGreaterThan(0);

    // Page backwards through c-aoi until no cursor; no duplicates.
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await backend.listMessages("c-aoi", cursor);
      for (const m of page.messages) {
        expect(seen.has(m.id)).toBe(false);
        seen.add(m.id);
      }
      cursor = page.nextCursor;
      pages++;
      expect(pages).toBeLessThan(10);
    } while (cursor);
    expect(seen.size).toBeGreaterThanOrEqual(120);

    // Mention + LINE emoji send round-trips decorations.
    const sent = await backend.sendText("c-group-dev", "@佐藤 葵 ありがとう (emoji)", {
      mentions: [{ mid: "u-aoi", name: "佐藤 葵" }],
      lineEmojis: [{ productId: "mock-emoji-1", sticonId: "1" }],
    });
    expect(sent.decorations?.[0].mention?.mid).toBe("u-aoi");
    expect(sent.decorations?.some((d) => d.emoji?.sticonId === "1")).toBe(true);
    backend.dispose();
  });
});
