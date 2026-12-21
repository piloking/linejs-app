// @vitest-environment jsdom
// Chat-list category tabs: filtering, unread dots, persistence,
// sort combination, and the open-chat transition callback.
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatDto } from "../src/backend/types";
import {
  categoryHasUnread,
  chatInCategory,
  ChatsList,
  loadChatCategory,
} from "../src/ui/Lists";

const chat = (p: Partial<ChatDto>): ChatDto => ({
  mid: "u-x",
  type: "user",
  name: "x",
  unreadCount: 0,
  ...p,
});

const OFFICIAL = new Set(["u-official"]);
const chats: ChatDto[] = [
  chat({ mid: "u-self", name: "Keepメモ", lastMessageAt: 500 }),
  chat({ mid: "u-aoi", name: "佐藤 葵", unreadCount: 2, lastMessageAt: 400 }),
  chat({ mid: "u-official", name: "公式くん", unreadCount: 1, lastMessageAt: 300 }),
  chat({ mid: "c-dev", type: "group", name: "開発チーム", lastMessageAt: 200 }),
  chat({ mid: "r-room", type: "room", name: "複数人", unreadCount: 3, lastMessageAt: 100 }),
];

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  localStorage.clear();
});

function mount(node: Parameters<typeof render>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node, container);
  return container;
}
const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 5));
};
const rowMids = (el: HTMLElement) =>
  [...el.querySelectorAll(".chat-row[data-mid]")].map((n) => n.getAttribute("data-mid"));
const tab = (el: HTMLElement, cat: string) =>
  el.querySelector(`.chat-category-tabs [data-category="${cat}"]`) as HTMLButtonElement;

describe("chatInCategory / categoryHasUnread", () => {
  it("friends = 1:1 incl. Keepメモ, excluding official; groups = group+room", () => {
    const by = (cat: Parameters<typeof chatInCategory>[1]) =>
      chats.filter((c) => chatInCategory(c, cat, OFFICIAL)).map((c) => c.mid);
    expect(by("all")).toEqual(chats.map((c) => c.mid));
    expect(by("friends")).toEqual(["u-self", "u-aoi"]);
    expect(by("groups")).toEqual(["c-dev", "r-room"]);
    expect(by("official")).toEqual(["u-official"]);
    expect(by("openchats")).toEqual([]);
    // Without officialMids the official chat stays in friends (no guessing).
    expect(chats.filter((c) => chatInCategory(c, "official")).map((c) => c.mid)).toEqual([]);
    expect(chats.filter((c) => chatInCategory(c, "friends")).map((c) => c.mid))
      .toEqual(["u-self", "u-aoi", "u-official"]);
  });

  it("unread dot per category; openchats from squareUnreadCount", () => {
    expect(categoryHasUnread(chats, "all", OFFICIAL)).toBe(true);
    expect(categoryHasUnread(chats, "friends", OFFICIAL)).toBe(true);
    expect(categoryHasUnread(chats, "groups", OFFICIAL)).toBe(true); // room unread
    expect(categoryHasUnread(chats, "official", OFFICIAL)).toBe(true);
    expect(categoryHasUnread(chats, "openchats", OFFICIAL, 0)).toBe(false);
    expect(categoryHasUnread(chats, "openchats", OFFICIAL, 5)).toBe(true);
    const read = chats.map((c) => ({ ...c, unreadCount: 0 }));
    expect(categoryHasUnread(read, "all", OFFICIAL)).toBe(false);
    expect(categoryHasUnread(null, "friends", OFFICIAL)).toBe(false);
  });

  it("loadChatCategory: stored value, invalid falls back to all", () => {
    expect(loadChatCategory()).toBe("all");
    localStorage.setItem("linejs-app:chatCategory", "groups");
    expect(loadChatCategory()).toBe("groups");
    localStorage.setItem("linejs-app:chatCategory", "openchats");
    expect(loadChatCategory()).toBe("openchats");
    localStorage.setItem("linejs-app:chatCategory", "bogus");
    expect(loadChatCategory()).toBe("all");
  });
});

describe("ChatsList category tabs", () => {
  it("renders 5 tabs in order, filters, dots, persists, sort still applies", async () => {
    const el = mount(
      <ChatsList chats={chats} error="" onRetry={() => {}} onOpenChat={() => {}}
        officialMids={OFFICIAL} squareUnreadCount={4} />,
    );
    const labels = [...el.querySelectorAll(".chat-category-tabs [role='tab']")]
      .map((n) => n.textContent);
    expect(labels).toEqual(["すべて", "友だち", "グループ", "公式アカウント", "オープンチャット"]);
    // Dots: every category has unread here (openchats via prop).
    for (const cat of ["all", "friends", "groups", "official", "openchats"]) {
      expect(tab(el, cat).querySelector(".category-unread-dot"), cat).toBeTruthy();
    }
    expect(tab(el, "all").getAttribute("aria-selected")).toBe("true");
    expect(rowMids(el)).toHaveLength(5);

    tab(el, "friends").click();
    await flush();
    expect(rowMids(el).sort()).toEqual(["u-aoi", "u-self"]);
    expect(tab(el, "friends").classList.contains("active")).toBe(true);
    expect(localStorage.getItem("linejs-app:chatCategory")).toBe("friends");

    tab(el, "official").click();
    await flush();
    expect(rowMids(el)).toEqual(["u-official"]);

    tab(el, "groups").click();
    await flush();
    expect(rowMids(el).sort()).toEqual(["c-dev", "r-room"]);
    // Sort switch still works inside the category: 未読のみ keeps the room.
    const unreadOnly = [...el.querySelectorAll(".sort-switch button")]
      .find((b) => b.textContent === "未読のみ") as HTMLButtonElement;
    unreadOnly.click();
    await flush();
    expect(rowMids(el)).toEqual(["r-room"]);
  });

  it("restores the persisted category on mount", async () => {
    localStorage.setItem("linejs-app:chatCategory", "groups");
    const el = mount(
      <ChatsList chats={chats} error="" onRetry={() => {}} onOpenChat={() => {}}
        officialMids={OFFICIAL} />,
    );
    expect(tab(el, "groups").getAttribute("aria-selected")).toBe("true");
    expect(rowMids(el).sort()).toEqual(["c-dev", "r-room"]);
    // No squareUnreadCount prop -> no open-chat dot.
    expect(tab(el, "openchats").querySelector(".category-unread-dot")).toBeNull();
  });

  it("オープンチャット category lists squareChats (m…) and opens the room", async () => {
    const squareChats = [
      { mid: "m-talk", squareMid: "s-1", name: "雑談", unreadCount: 2, memberCount: 10, lastMessageText: "やあ", lastMessageAt: 1700000000000 },
      { mid: "m-photo", squareMid: "s-1", name: "写真", unreadCount: 0, lastMessageText: "写真です", lastMessageAt: 1700000001000 },
    ];
    let opened: string | undefined;
    const el = mount(
      <ChatsList chats={chats} error="" onRetry={() => {}} onOpenChat={() => {}}
        officialMids={OFFICIAL} squareChats={squareChats}
        onOpenSquareChat={(c) => { opened = `${c.squareMid}/${c.mid}`; }} />,
    );
    tab(el, "openchats").click();
    await flush();
    expect(rowMids(el).sort()).toEqual(["m-photo", "m-talk"]);
    expect(tab(el, "openchats").getAttribute("aria-selected")).toBe("true");
    expect(localStorage.getItem("linejs-app:chatCategory")).toBe("openchats");
    (el.querySelector('.chat-row[data-mid="m-talk"]') as HTMLButtonElement).click();
    await flush();
    expect(opened).toBe("s-1/m-talk");
  });
});
