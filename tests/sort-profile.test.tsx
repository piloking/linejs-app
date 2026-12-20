// @vitest-environment jsdom
// Chat-list descending order from the held last-message object
// (getMessageBoxes box.lastMessages[0] DTO), event replacement,
// profile-modal talk button, and one-line list previews.
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyChatSort,
  chatLastMessageAt,
  chatLastMessageText,
  compareSquareChats,
  normalizeTimestampMs,
  updateChatWithMessage,
  type ChatDto,
  type MessageDto,
  type SquareChatDto,
} from "../src/backend/types";
import { messageToDto, toNumber } from "../src/backend/linejs/dto";
import {
  applySquareEvent,
  createSquareSyncState,
} from "../src/backend/linejs/square-sync";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";
import { ChatsList } from "../src/ui/Lists";
import { SquaresList } from "../src/ui/Square";
import { ProfileModal, profileChatTarget } from "../src/ui/components";

const T = 1_700_000_000_000;
const msg = (id: string, createdAt: number, text = `m${id}`): MessageDto => ({
  id,
  chatMid: "c1",
  fromMid: "u-peer",
  kind: "text",
  text,
  createdAt,
  e2eeState: "plain",
});

const chat = (p: Partial<ChatDto>): ChatDto => ({
  mid: "c1",
  type: "user",
  name: "x",
  unreadCount: 0,
  ...p,
});

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  localStorage.clear();
  location.hash = "";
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

describe("timestamp normalization (derived-value breakage)", () => {
  it("bigint ms, seconds, numeric string, garbage", () => {
    expect(normalizeTimestampMs(1_700_000_000_000n)).toBe(1_700_000_000_000);
    expect(normalizeTimestampMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(normalizeTimestampMs("1700000000000")).toBe(1_700_000_000_000);
    expect(normalizeTimestampMs("1700000000")).toBe(1_700_000_000_000);
    expect(normalizeTimestampMs(undefined)).toBe(0);
    expect(normalizeTimestampMs(0)).toBe(0);
    expect(normalizeTimestampMs(NaN)).toBe(0);
    expect(toNumber("123")).toBe(123);
    expect(toNumber(123n)).toBe(123);
  });

  it("messageToDto normalizes createdTime seconds/string to ms", () => {
    const base = {
      id: "10",
      from: "u-a",
      to: "c1",
      contentType: "NONE",
      contentMetadata: {},
    } as never;
    expect(
      messageToDto({ ...(base as object), createdTime: 1_700_000_000 } as never, {
        chatMid: "c1",
        e2eeState: "plain",
      }).createdAt,
    ).toBe(1_700_000_000_000);
    expect(
      messageToDto({ ...(base as object), createdTime: "1700000000000" } as never, {
        chatMid: "c1",
        e2eeState: "plain",
      }).createdAt,
    ).toBe(1_700_000_000_000);
  });
});

describe("descending order from the held message object", () => {
  it("object createdTime wins over a broken lastMessageAt mirror", () => {
    const list = [
      chat({ mid: "old", lastMessage: msg("1", T + 100_000), lastMessageAt: 999_999_999 }),
      chat({ mid: "new", lastMessage: msg("2", T + 300_000), lastMessageAt: undefined }),
      chat({ mid: "mid", lastMessage: msg("3", 1_700_000_200), lastMessageAt: 1 }), // seconds
    ];
    // 200s -> 200_000ms, so order is new(300k) > mid(200k) > old(100k)
    // in every mode (no pinned/unread differences here).
    for (const mode of ["unread", "recent"] as const) {
      expect(applyChatSort(list, mode).map((c) => c.mid)).toEqual(["new", "mid", "old"]);
    }
    expect(chatLastMessageAt(list[2])).toBe(T + 200_000);
    expect(chatLastMessageText(list[1])).toBe("m2");
  });

  it("unreadOnly: unread only, newest first", () => {
    const list = [
      chat({ mid: "read-new", unreadCount: 0, lastMessage: msg("9", T + 900_000) }),
      chat({ mid: "unread-old", unreadCount: 1, lastMessage: msg("1", T + 100_000) }),
      chat({ mid: "unread-new", unreadCount: 2, lastMessage: msg("5", T + 500_000) }),
    ];
    expect(applyChatSort(list, "unreadOnly").map((c) => c.mid)).toEqual([
      "unread-new",
      "unread-old",
    ]);
  });

  it("same-ms tiebreak by message id descending", () => {
    const list = [
      chat({ mid: "a", lastMessage: msg("100", T + 500_000) }),
      chat({ mid: "b", lastMessage: msg("99", T + 500_000) }),
      chat({ mid: "c", lastMessage: msg("101", T + 500_000) }),
    ];
    expect(applyChatSort(list, "recent").map((c) => c.mid)).toEqual(["c", "a", "b"]);
  });

  it("square chats descending from the object; pinned first", () => {
    const sq = (p: Partial<SquareChatDto>): SquareChatDto => ({
      mid: "m1",
      squareMid: "s1",
      name: "x",
      unreadCount: 0,
      ...p,
    });
    const list = [
      sq({ mid: "old", lastMessage: msg("1", T + 100_000), lastMessageAt: 999_999 }),
      sq({ mid: "new", lastMessage: msg("2", T + 300_000) }),
      sq({ mid: "pinned", pinned: true, lastMessage: msg("3", T + 50_000) }),
    ];
    expect([...list].sort(compareSquareChats).map((c) => c.mid)).toEqual([
      "pinned",
      "new",
      "old",
    ]);
  });
});

describe("event replacement of the held object", () => {
  it("newer event replaces object + mirrors and moves the chat up", () => {
    const chats = [
      chat({ mid: "a", lastMessage: msg("1", T + 100_000, "old a"), lastMessageAt: T + 100_000, lastMessageText: "old a" }),
      chat({ mid: "b", lastMessage: msg("2", T + 200_000, "b"), lastMessageAt: T + 200_000, lastMessageText: "b" }),
    ];
    const updated = updateChatWithMessage(chats[0], msg("3", T + 300_000, "new a"));
    expect(updated.lastMessage?.id).toBe("3");
    expect(updated.lastMessageText).toBe("new a");
    expect(updated.lastMessageAt).toBe(T + 300_000);
    expect(applyChatSort([updated, chats[1]], "recent").map((c) => c.mid)).toEqual(["a", "b"]);
  });

  it("older event does not regress the held object", () => {
    const c = chat({ mid: "a", lastMessage: msg("5", T + 500_000, "keep") });
    const updated = updateChatWithMessage(c, msg("4", T + 400_000, "stale"));
    expect(updated).toBe(c);
    expect(chatLastMessageText(updated)).toBe("keep");
  });

  it("square sync folds status/event message objects", () => {
    const state = createSquareSyncState();
    applySquareEvent(state, {
      type: "NOTIFIED_CREATE_SQUARE_CHAT_MEMBER",
      payload: {
        notifiedCreateSquareChatMember: {
          chat: { squareChatMid: "m1", squareMid: "s1", name: "Chat" },
          chatStatus: {
            otherStatus: { unreadMessageCount: 1 },
            lastMessage: {
              message: {
                id: "11", from: "p-peer", to: "m1", contentType: "NONE",
                text: "first", createdTime: 1_700_000_000, contentMetadata: {},
              },
            },
          },
          chatMember: { squareMemberMid: "p1", squareChatMid: "m1", membershipState: 1 },
        },
      },
    } as never);
    const held = state.chats.get("m1");
    expect(held?.lastMessage?.text).toBe("first");
    expect(held?.lastMessageAt).toBe(1_700_000_000_000);
    applySquareEvent(state, {
      type: "RECEIVE_MESSAGE",
      payload: {
        receiveMessage: {
          squareChatMid: "m1",
          squareMessage: {
            message: {
              id: "12", from: "p-peer", to: "m1", contentType: "NONE",
              text: "second", createdTime: 1_700_000_100_000, contentMetadata: {},
            },
          },
        },
      },
    } as never);
    expect(state.chats.get("m1")?.lastMessage?.id).toBe("12");
    expect(state.chats.get("m1")?.lastMessageText).toBe("second");
  });

  it("mock lists hold lastMessage objects and sort descending", async () => {
    const backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { qrPinDelayMs: 1, qrReadyDelayMs: 2, replyDelayMs: 60_000 },
    );
    try {
      await backend.loginWithQr({});
      const chats = await backend.listChats();
      expect(chats.every((c) => c.lastMessage)).toBe(true);
      const recent = applyChatSort(chats, "recent").filter((c) => !c.pinned);
      const times = recent.map((c) => chatLastMessageAt(c));
      expect(times).toEqual([...times].sort((a, b) => b - a));
      const squareChats = await backend.listSquareChats();
      expect(squareChats.every((c) => c.lastMessage)).toBe(true);
      const sqTimes = squareChats.map((c) => chatLastMessageAt(c));
      expect(sqTimes).toEqual([...sqTimes].sort((a, b) => b - a));
      const squares = await backend.listSquares();
      expect(squares[0].mid).toBe("s-hobby"); // 25min ago vs 180min ago
    } finally {
      backend.dispose();
    }
  });

  it("mock: opening a new 1:1 creates nothing; first send creates it", async () => {
    const backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { qrPinDelayMs: 1, qrReadyDelayMs: 2, replyDelayMs: 60_000 },
    );
    try {
      await backend.loginWithQr({});
      expect((await backend.listMessages("u-sho")).messages).toEqual([]);
      expect((await backend.listChats()).some((c) => c.mid === "u-sho")).toBe(false);
      await backend.sendText("u-sho", "はじめまして");
      const chats = await backend.listChats();
      const created = chats.find((c) => c.mid === "u-sho");
      expect(created?.name).toBe("田中 翔");
      expect(created?.lastMessage?.text).toBe("はじめまして");
    } finally {
      backend.dispose();
    }
  });
});

describe("profile talk button", () => {
  it("target: user mid -> chat, self -> Keepメモ, square member -> none", () => {
    expect(profileChatTarget({ mid: "u-aoi", displayName: "葵" })).toBe("chat");
    expect(profileChatTarget({ mid: "u-self", displayName: "自分", isSelf: true })).toBe("keepMemo");
    expect(profileChatTarget({ mid: "p-member", displayName: "Square" })).toBeNull();
    expect(profileChatTarget({ mid: "c-group", displayName: "G" })).toBeNull();
  });

  it("modal without onOpenChat navigates to the 1:1 room", async () => {
    const el = mount(
      <ProfileModal
        user={{ mid: "u-aoi", displayName: "佐藤 葵", isFriend: true }}
        onClose={() => {}}
      />,
    );
    const btn = el.querySelector(".profile-chat-button") as HTMLButtonElement;
    expect(btn?.textContent).toContain("トーク");
    btn.click();
    await flush();
    expect(location.hash).toBe("#/chats/u-aoi");
  });

  it("self modal shows Keepメモ; square member modal has no chat button", async () => {
    const el = mount(
      <ProfileModal
        user={{ mid: "u-self", displayName: "自分", isSelf: true }}
        onClose={() => {}}
      />,
    );
    expect(el.querySelector(".profile-chat-button")?.textContent).toContain("Keepメモ");
    render(null, el);
    render(
      <ProfileModal
        user={{ mid: "p-member", displayName: "Squareメンバー", isFriend: false }}
        onClose={() => {}}
      />,
      el,
    );
    await flush();
    expect(el.querySelector(".profile-chat-button")).toBeNull();
  });
});

describe("one-line latest-message preview", () => {
  it("talk list: preview span holds full text incl. newlines, rows descending", async () => {
    localStorage.setItem("linejs-app:chatSortMode", "recent");
    const long = `一行目\n二行目 ${"長いテキスト".repeat(30)}`;
    const chats = [
      chat({ mid: "c-old", name: "古い", lastMessage: msg("1", T + 100_000, "old") }),
      chat({ mid: "c-new", name: "新しい", lastMessage: msg("2", T + 300_000, long) }),
    ];
    const el = mount(
      <ChatsList chats={chats} error="" onRetry={() => {}} onOpenChat={() => {}} />,
    );
    await flush();
    const rows = [...el.querySelectorAll(".chat-row")];
    expect(rows.map((r) => r.getAttribute("data-mid"))).toEqual(["c-new", "c-old"]);
    const preview = rows[0].querySelector(".list-row-preview");
    expect(preview?.textContent).toBe(long);
  });

  it("square lists: newest first, preview span present", async () => {
    const squares = [
      { mid: "s-old", name: "古いSquare" },
      { mid: "s-new", name: "新しいSquare" },
    ];
    const squareChats: SquareChatDto[] = [
      { mid: "m-old", squareMid: "s-old", name: "旧", unreadCount: 0, lastMessage: msg("1", T + 100_000, "old\ntext") },
      { mid: "m-new", squareMid: "s-new", name: "新", unreadCount: 0, lastMessage: msg("2", T + 300_000, "new\ntext") },
      { mid: "m-new2", squareMid: "s-new", name: "新2", unreadCount: 0, lastMessage: msg("3", T + 200_000, "mid") },
    ];
    const el = mount(
      <SquaresList squares={squares} squareChats={squareChats} error="" onRetry={() => {}} />,
    );
    await flush();
    const rows = [...el.querySelectorAll(".chat-row")];
    expect(rows.map((r) => r.getAttribute("data-mid"))).toEqual(["s-new", "s-old"]);
    expect(rows[0].querySelector(".list-row-preview")?.textContent).toContain("new");
    render(null, el);
    render(
      <SquaresList
        squares={squares}
        squareChats={squareChats}
        error=""
        squareMid="s-new"
        onRetry={() => {}}
      />,
      el,
    );
    await flush();
    const chatRows = [...el.querySelectorAll(".chat-row")];
    expect(chatRows.map((r) => r.getAttribute("data-mid"))).toEqual(["m-new", "m-new2"]);
    expect(chatRows[0].querySelector(".list-row-preview")?.textContent).toBe("new\ntext");
  });
});
