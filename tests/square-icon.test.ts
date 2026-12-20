// Square obs icon path: hash -> profile CDN URL in DTOs, fetchMyEvents
// fold must not wipe a known icon, and entries the reconstruction left
// icon-less (persisted pre-icon state resumed from its syncToken,
// hash-less create payload, chat first seen via a message) are listed
// for a single getSquare/getSquareChat backfill exactly once.
import { describe, expect, it } from "vitest";
import {
  obsHashUrl,
  squareChatToDto,
  squareMemberToUserDto,
  squareToDto,
} from "../src/backend/linejs/dto";
import {
  applyFetchedSquare,
  applyFetchedSquareChat,
  applySquareEvent,
  createSquareSyncState,
  missingSquareIcons,
  restoreSquareSync,
  serializeSquareSync,
  type SquareSyncState,
} from "../src/backend/linejs/square-sync";
import { toLineSquare, toLineSquareChat, toSquareMember } from "../src/extensions/normalize";

const ev = (type: string, payload: unknown) =>
  ({ type, payload } as never);

function joinedState(): SquareSyncState {
  const state = createSquareSyncState();
  applySquareEvent(state, ev("NOTIFIED_CREATE_SQUARE_MEMBER", {
    notifiedCreateSquareMember: {
      square: { mid: "s1", name: "Sq", profileImageObsHash: "sq-hash" },
      squareStatus: { memberCount: 3 },
      squareMember: { squareMemberMid: "p1", squareMid: "s1", displayName: "自分", membershipState: 2 },
    },
  }));
  applySquareEvent(state, ev("NOTIFIED_CREATE_SQUARE_CHAT_MEMBER", {
    notifiedCreateSquareChatMember: {
      chat: { squareChatMid: "m1", squareMid: "s1", name: "Chat", chatImageObsHash: "chat-hash" },
      chatMember: { squareMemberMid: "p1", squareChatMid: "m1", membershipState: 1 },
    },
  }));
  return state;
}

describe("square icon DTOs", () => {
  it("maps square/chat/member hashes to the profile CDN, empty hash to no icon", () => {
    expect(obsHashUrl("h")).toBe("https://profile.line-scdn.net/h");
    expect(obsHashUrl("")).toBeUndefined();
    expect(obsHashUrl("  ")).toBeUndefined();
    expect(squareToDto({ mid: "s1", name: "Sq", profileImageObsHash: "h1" } as never).pictureUrl)
      .toBe("https://profile.line-scdn.net/h1");
    expect(squareChatToDto(
      { squareChatMid: "m1", squareMid: "s1", name: "C", chatImageObsHash: "h2" } as never,
    ).pictureUrl).toBe("https://profile.line-scdn.net/h2");
    expect(squareMemberToUserDto(
      { squareMemberMid: "p1", displayName: "花", profileImageObsHash: "h3" } as never,
    ).pictureUrl).toBe("https://profile.line-scdn.net/h3");
    expect(squareMemberToUserDto(
      { squareMemberMid: "p2", displayName: "葵", profileImageObsHash: "" } as never,
    ).pictureUrl).toBeUndefined();
  });

  it("extension normalization hands the hash back, not an empty string", () => {
    const state = joinedState();
    expect(toLineSquare(state.squares.get("s1")!).profileImageObsHash).toBe("sq-hash");
    expect(toLineSquareChat(state.chats.get("m1")!).chatImageObsHash).toBe("chat-hash");
    expect(toSquareMember({
      mid: "p1", displayName: "花", isFriend: false,
      pictureUrl: "https://profile.line-scdn.net/h3",
    }).profileImageObsHash).toBe("h3");
  });
});

describe("square icon fold", () => {
  it("create events fill icons; hash-less update events do not wipe them", () => {
    const state = joinedState();
    expect(state.squares.get("s1")?.pictureUrl).toBe("https://profile.line-scdn.net/sq-hash");
    expect(state.chats.get("m1")?.pictureUrl).toBe("https://profile.line-scdn.net/chat-hash");

    applySquareEvent(state, ev("NOTIFIED_UPDATE_SQUARE", {
      notifiedUpdateSquare: { square: { mid: "s1", name: "Sq2", profileImageObsHash: "" } },
    }));
    applySquareEvent(state, ev("NOTIFIED_UPDATE_SQUARE_CHAT", {
      notifiedUpdateSquareChat: {
        squareChat: { squareChatMid: "m1", squareMid: "s1", name: "Chat2" },
      },
    }));
    expect(state.squares.get("s1")?.pictureUrl).toBe("https://profile.line-scdn.net/sq-hash");
    expect(state.chats.get("m1")?.pictureUrl).toBe("https://profile.line-scdn.net/chat-hash");
    expect(missingSquareIcons(state)).toEqual({ squares: [], chats: [] });
  });

  it("a later hash replaces the icon", () => {
    const state = joinedState();
    applySquareEvent(state, ev("NOTIFIED_UPDATE_SQUARE", {
      notifiedUpdateSquare: { square: { mid: "s1", name: "Sq", profileImageObsHash: "new-hash" } },
    }));
    expect(state.squares.get("s1")?.pictureUrl).toBe("https://profile.line-scdn.net/new-hash");
  });
});

describe("square icon backfill", () => {
  it("persisted pre-icon state (no pictureUrl, resumed) lists everything missing", () => {
    const restored = restoreSquareSync({
      v: 1,
      syncToken: "tok",
      squares: [{ mid: "s1", name: "Sq", memberCount: 3 }],
      chats: [{ mid: "m1", squareMid: "s1", name: "Chat", unreadCount: 0 }],
      selfMember: [["s1", "p1"]],
    });
    expect(restored).not.toBeNull();
    expect(missingSquareIcons(restored!)).toEqual({ squares: ["s1"], chats: ["m1"] });

    // Single-object fetch results fill the icon (and name/memberCount).
    expect(applyFetchedSquare(restored!,
      { mid: "s1", name: "Sq", profileImageObsHash: "sq-hash" } as never, 5)).toBe(true);
    expect(applyFetchedSquareChat(restored!,
      { squareChatMid: "m1", squareMid: "s1", name: "Chat", chatImageObsHash: "chat-hash" } as never)).toBe(true);
    expect(restored!.squares.get("s1")?.pictureUrl).toBe("https://profile.line-scdn.net/sq-hash");
    expect(restored!.squares.get("s1")?.memberCount).toBe(5);
    expect(restored!.chats.get("m1")?.pictureUrl).toBe("https://profile.line-scdn.net/chat-hash");
    expect(missingSquareIcons(restored!)).toEqual({ squares: [], chats: [] });
  });

  it("hash-less fetch result is recorded once and persisted, not refetched", () => {
    const state = createSquareSyncState();
    state.squares.set("s1", { mid: "s1", name: "Sq" });
    state.chats.set("m1", { mid: "m1", squareMid: "s1", name: "Chat", unreadCount: 0 });
    applyFetchedSquare(state, { mid: "s1", name: "Sq", profileImageObsHash: "" } as never);
    applyFetchedSquareChat(state,
      { squareChatMid: "m1", squareMid: "s1", name: "Chat", chatImageObsHash: "" } as never);
    expect(state.squares.get("s1")?.pictureUrl).toBeUndefined();
    expect(missingSquareIcons(state)).toEqual({ squares: [], chats: [] });

    const restored = restoreSquareSync(serializeSquareSync(state));
    expect(missingSquareIcons(restored!)).toEqual({ squares: [], chats: [] });

    // An update event carrying a hash afterwards still fills the icon.
    applySquareEvent(restored!, ev("NOTIFIED_UPDATE_SQUARE", {
      notifiedUpdateSquare: { square: { mid: "s1", name: "Sq", profileImageObsHash: "late" } },
    }));
    expect(restored!.squares.get("s1")?.pictureUrl).toBe("https://profile.line-scdn.net/late");
  });

  it("backfill never resurrects a left square/chat", () => {
    const state = createSquareSyncState();
    expect(applyFetchedSquare(state,
      { mid: "sX", name: "Gone", profileImageObsHash: "h" } as never)).toBe(false);
    expect(applyFetchedSquareChat(state,
      { squareChatMid: "mX", squareMid: "sX", name: "Gone", chatImageObsHash: "h" } as never)).toBe(false);
    expect(state.squares.size).toBe(0);
    expect(state.chats.size).toBe(0);
  });

  it("icons survive a serialize/restore round trip", () => {
    const restored = restoreSquareSync(serializeSquareSync(joinedState()));
    expect(restored!.squares.get("s1")?.pictureUrl).toBe("https://profile.line-scdn.net/sq-hash");
    expect(restored!.chats.get("m1")?.pictureUrl).toBe("https://profile.line-scdn.net/chat-hash");
  });
});
