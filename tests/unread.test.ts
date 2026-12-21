// Talk / Square （オープンチャット) unread separation: pure format
// helpers behind the document title, extension badge/tooltip and
// browser notifications. The service-worker mirror is pinned in
// tests/extension.test.ts.
import { describe, expect, it } from "vitest";
import {
  badgeUnreadTotal,
  isSquareChatMid,
  notificationTitle,
  unreadBadgeText,
  unreadSourceOf,
  unreadTitle,
  unreadTooltip,
} from "../src/ui/unread";

describe("unread source classification", () => {
  it("m/t mids are Square, everything else is Talk", () => {
    expect(isSquareChatMid("m-hobby-talk")).toBe(true);
    expect(isSquareChatMid("t-dev-qa")).toBe(true);
    expect(isSquareChatMid("c-aoi")).toBe(false);
    expect(isSquareChatMid("u-aoi")).toBe(false);
    expect(unreadSourceOf("m1")).toBe("square");
    expect(unreadSourceOf("c1")).toBe("talk");
  });
});

describe("unreadTitle (document title)", () => {
  it("shows the breakdown, never a summed total", () => {
    expect(unreadTitle(6, 4)).toBe("(トーク6・オープンチャット4) LINE (linejs)");
    expect(unreadTitle(6, 0)).toBe("(トーク6) LINE (linejs)");
    expect(unreadTitle(0, 4)).toBe("(オープンチャット4) LINE (linejs)");
    expect(unreadTitle(0, 0)).toBe("LINE (linejs)");
    expect(unreadTitle(1500, 2)).toBe("(トーク999+・オープンチャット2) LINE (linejs)");
  });
});

describe("unreadBadgeText (extension icon)", () => {
  it("both sides: talk/square; one side: its count; none: empty", () => {
    expect(unreadBadgeText(6, 4)).toBe("6/4");
    expect(unreadBadgeText(6, 0)).toBe("6");
    expect(unreadBadgeText(0, 4)).toBe("4");
    expect(unreadBadgeText(0, 0)).toBe("");
    // Both sides cap at 99 in the badge; exact counts are tooltip/popup.
    expect(unreadBadgeText(150, 4)).toBe("99/4");
    expect(unreadBadgeText(1500, 0)).toBe("999");
  });
});

describe("unreadTooltip (extension icon)", () => {
  it("carries the exact breakdown", () => {
    expect(unreadTooltip(6, 4)).toBe(
      "LINE (linejs)\nトーク未読 6件 / オープンチャット未読 4件",
    );
    expect(unreadTooltip(0, 0)).toBe("LINE (linejs)");
  });
});

describe("notificationTitle", () => {
  it("names Talk vs オープンチャット origin", () => {
    expect(notificationTitle("talk", "佐藤 葵")).toBe("LINE トーク「佐藤 葵」");
    expect(notificationTitle("square", "雑談", "趣味の広場")).toBe(
      "LINE オープンチャット「趣味の広場 / 雑談」",
    );
    expect(notificationTitle("square", "雑談")).toBe("LINE オープンチャット「雑談」");
    expect(notificationTitle("talk")).toBe("LINE トーク");
    expect(notificationTitle("square")).toBe("LINE オープンチャット");
  });
});

describe("badgeUnreadTotal (local mute / server muted)", () => {
  it("excludes server-muted and locally notification-off chats", () => {
    const chats = [
      { mid: "u-a", unreadCount: 3 },
      { mid: "u-b", unreadCount: 5, muted: true },
      { mid: "c-g", unreadCount: 7 },
    ];
    expect(badgeUnreadTotal(chats, new Set())).toBe(10);
    expect(badgeUnreadTotal(chats, new Set(["c-g"]))).toBe(3);
    expect(badgeUnreadTotal(chats, new Set(["u-a", "c-g"]))).toBe(0);
  });
});
