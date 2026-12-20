// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { applyChatSort, compareSquareChats, type ChatDto, type SquareChatDto } from "../src/backend/types";
import { obsHashUrl, squareChatToDto, squareToDto } from "../src/backend/linejs/dto";
import { logStore } from "../src/debug/log";

const chat = (p: Partial<ChatDto>): ChatDto => ({
  mid: "u1", type: "user", name: "x", unreadCount: 0, ...p,
});

describe("APK chat sort", () => {
  it("unread mode: pinned, mentioned, unread, read; recent within groups", () => {
    const list = [
      chat({ mid: "read-new", lastMessageAt: 100 }),
      chat({ mid: "unread-old", unreadCount: 1, lastMessageAt: 10 }),
      chat({ mid: "mention", unreadCount: 1, mentioned: true, lastMessageAt: 5 }),
      chat({ mid: "pinned-read", pinned: true, lastMessageAt: 1 }),
      chat({ mid: "unread-new", unreadCount: 9, lastMessageAt: 50 }),
    ];
    expect(applyChatSort(list, "unread").map((c) => c.mid)).toEqual([
      "pinned-read", "mention", "unread-new", "unread-old", "read-new",
    ]);
    expect(applyChatSort(list, "recent").map((c) => c.mid)).toEqual([
      "pinned-read", "read-new", "unread-new", "unread-old", "mention",
    ]);
  });

  it("square chats: pinned first, then last message; unread ignored", () => {
    const sq = (p: Partial<SquareChatDto>): SquareChatDto => ({
      mid: "m", squareMid: "s", name: "x", unreadCount: 0, ...p,
    });
    const list = [
      sq({ mid: "unread-old", unreadCount: 99, lastMessageAt: 10 }),
      sq({ mid: "read-new", lastMessageAt: 100 }),
      sq({ mid: "pinned", pinned: true, lastMessageAt: 1 }),
    ];
    expect([...list].sort(compareSquareChats).map((c) => c.mid)).toEqual([
      "pinned", "read-new", "unread-old",
    ]);
  });
});

describe("square icon url", () => {
  it("obs hash maps to profile CDN without auth", () => {
    expect(obsHashUrl("abc123")).toBe("https://profile.line-scdn.net/abc123");
    expect(obsHashUrl("")).toBeUndefined();
    expect(obsHashUrl(undefined)).toBeUndefined();
    expect(squareToDto({ mid: "s1", name: "sq", profileImageObsHash: "h1" } as never).pictureUrl)
      .toBe("https://profile.line-scdn.net/h1");
    expect(squareChatToDto({
      squareChatMid: "m1", squareMid: "s1", name: "chat", chatImageObsHash: "h2",
    } as never).pictureUrl).toBe("https://profile.line-scdn.net/h2");
  });
});

describe("console.log log output toggle", () => {
  it("mirrors masked entries only when enabled, without re-capture", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      logStore.setConsoleOutput(false);
      logStore.add("info", "test", "off");
      expect(spy).not.toHaveBeenCalled();
      logStore.setConsoleOutput(true);
      logStore.add("info", "test", "on access_token=secretvalue");
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(spy.mock.calls)).not.toContain("secretvalue");
      // console-sourced entries are not mirrored back.
      logStore.add("info", "console", "from console");
      expect(spy).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem("linejs-app:logConsoleOutput")).toBe("1");
    } finally {
      logStore.setConsoleOutput(false);
      spy.mockRestore();
    }
  });
});
