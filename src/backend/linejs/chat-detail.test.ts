// Unit tests for event-driven chat-detail updates
// (CHAT-DETAIL-EVENTS.md): numeric operation/square-event type
// conversion, Square detail fold (memberCount / mute / rename /
// icon signal), TTL safety-net constants + jitter, and invitee
// membership in the cache DB. No network, no real account.

import { describe, expect, it } from "vitest";
import type * as LINETypes from "@evex-dev/linejs-types";
import {
  applySquareDetailEvent,
  CHAT_DETAIL_BATCH_SIZE,
  CHAT_DETAIL_JITTER_MS,
  CHAT_DETAIL_TTL_MS,
  operationTypeName,
  parseMidList,
  squareEventTypeName,
} from "./backend";
import {
  CacheDb,
  detailJitterMs,
  isStale,
  jitteredDetailFetchedAt,
} from "./db";
import { createSquareSyncState, type SquareSyncState } from "./square-sync";

describe("operation type conversion (numeric path)", () => {
  it("maps every handled OpType, incl. JOIN/LEAVE 60/61", () => {
    const expected: Record<number, string> = {
      25: "SEND_MESSAGE",
      26: "RECEIVE_MESSAGE",
      41: "SEND_CHAT_REMOVED",
      49: "UPDATE_CONTACT",
      60: "NOTIFIED_JOIN_CHAT",
      61: "NOTIFIED_LEAVE_CHAT",
      80: "UPDATE_ROOM",
      120: "CREATE_CHAT",
      121: "UPDATE_CHAT",
      122: "NOTIFIED_UPDATE_CHAT",
      123: "INVITE_INTO_CHAT",
      124: "NOTIFIED_INVITE_INTO_CHAT",
      125: "CANCEL_CHAT_INVITATION",
      126: "NOTIFIED_CANCEL_CHAT_INVITATION",
      127: "DELETE_SELF_FROM_CHAT",
      128: "NOTIFIED_DELETE_SELF_FROM_CHAT",
      129: "ACCEPT_CHAT_INVITATION",
      130: "NOTIFIED_ACCEPT_CHAT_INVITATION",
      131: "REJECT_CHAT_INVITATION",
      132: "DELETE_OTHER_FROM_CHAT",
      133: "NOTIFIED_DELETE_OTHER_FROM_CHAT",
      137: "SEND_CHAT_HIDDEN",
      138: "CHAT_META_SYNC_ALL",
    };
    for (const [num, name] of Object.entries(expected)) {
      expect(operationTypeName(Number(num) as LINETypes.Operation["type"])).toBe(name);
    }
  });

  it("passes string types through and stringifies unknown numbers", () => {
    expect(operationTypeName("UPDATE_CHAT")).toBe("UPDATE_CHAT");
    expect(operationTypeName(999 as LINETypes.Operation["type"])).toBe("999");
  });

  it("parses \\x1e-separated mid lists", () => {
    expect(parseMidList("u1\x1eu2\x1eu3")).toEqual(["u1", "u2", "u3"]);
    expect(parseMidList("u1")).toEqual(["u1"]);
    expect(parseMidList("")).toEqual([]);
    expect(parseMidList(undefined)).toEqual([]);
  });
});

describe("square event type conversion (numeric path)", () => {
  it("maps detail event types incl. 31 profile image", () => {
    expect(squareEventTypeName(12 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFIED_UPDATE_SQUARE_CHAT");
    expect(squareEventTypeName(13 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFIED_UPDATE_SQUARE_CHAT_STATUS");
    expect(squareEventTypeName(14 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFIED_UPDATE_SQUARE_CHAT_MEMBER");
    expect(squareEventTypeName(31 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_IMAGE");
    expect(squareEventTypeName("NOTIFIED_UPDATE_SQUARE_CHAT")).toBe(
      "NOTIFIED_UPDATE_SQUARE_CHAT",
    );
  });
});

const CHAT = "m-square-chat";
const SQUARE = "s-square";
const SELF_MEMBER = "p-self";

function squareState(): SquareSyncState {
  const state = createSquareSyncState();
  state.chats.set(CHAT, {
    mid: CHAT,
    squareMid: SQUARE,
    name: "雑談",
    unreadCount: 0,
    memberCount: 3,
  });
  state.selfMember.set(SQUARE, SELF_MEMBER);
  return state;
}

function squareEvent(type: number, payload: unknown): LINETypes.SquareEvent {
  return {
    type,
    createdTime: 1_700_000_000_000,
    payload,
  } as unknown as LINETypes.SquareEvent;
}

describe("applySquareDetailEvent", () => {
  it("13: memberCount from statusWithoutMessage", () => {
    const state = squareState();
    const result = applySquareDetailEvent(state, squareEvent(13, {
      notifiedUpdateSquareChatStatus: {
        squareChatMid: CHAT,
        statusWithoutMessage: { memberCount: 5, unreadMessageCount: 0 },
      },
    }));
    expect(result).toEqual({ changed: true, chatMid: CHAT });
    expect(state.chats.get(CHAT)?.memberCount).toBe(5);
    // Same value again: no change, still reports the emit target.
    const again = applySquareDetailEvent(state, squareEvent(13, {
      notifiedUpdateSquareChatStatus: {
        squareChatMid: CHAT,
        statusWithoutMessage: { memberCount: 5, unreadMessageCount: 1 },
      },
    }));
    expect(again.changed).toBe(false);
    expect(again.chatMid).toBe(CHAT);
  });

  it("14: own mute on/off via notificationForMessage", () => {
    const state = squareState();
    const mute = (notificationForMessage: boolean, mid = SELF_MEMBER) =>
      applySquareDetailEvent(state, squareEvent(14, {
        notifiedUpdateSquareChatMember: {
          squareChatMid: CHAT,
          squareChatMember: {
            squareMemberMid: mid,
            squareChatMid: CHAT,
            membershipState: "JOINED",
            notificationForMessage,
          },
        },
      }));
    expect(mute(false).changed).toBe(true);
    expect(state.chats.get(CHAT)?.muted).toBe(true);
    expect(mute(false).changed).toBe(false);
    expect(mute(true).changed).toBe(true);
    expect(state.chats.get(CHAT)?.muted).toBeUndefined();
    // Another member's setting must not change own mute.
    expect(mute(false, "p-other").changed).toBe(false);
    expect(state.chats.get(CHAT)?.muted).toBeUndefined();
  });

  it("14: does not resurrect a chat removed by LEFT fold", () => {
    const state = squareState();
    state.chats.delete(CHAT);
    const result = applySquareDetailEvent(state, squareEvent(14, {
      notifiedUpdateSquareChatMember: {
        squareChatMid: CHAT,
        squareChatMember: {
          squareMemberMid: SELF_MEMBER,
          squareChatMid: CHAT,
          membershipState: "LEFT",
          notificationForMessage: false,
        },
      },
    }));
    expect(result).toEqual({ changed: false, chatMid: CHAT });
    expect(state.chats.has(CHAT)).toBe(false);
  });

  it("16: create carries memberCount and mute", () => {
    const state = squareState();
    const result = applySquareDetailEvent(state, squareEvent(16, {
      notifiedCreateSquareChatMember: {
        chat: { squareChatMid: CHAT, squareMid: SQUARE, name: "雑談" },
        chatStatus: { otherStatus: { memberCount: 7, unreadMessageCount: 0 } },
        chatMember: {
          squareMemberMid: SELF_MEMBER,
          squareChatMid: CHAT,
          membershipState: "JOINED",
          notificationForMessage: false,
        },
      },
    }));
    expect(result.changed).toBe(true);
    expect(state.chats.get(CHAT)?.memberCount).toBe(7);
    expect(state.chats.get(CHAT)?.muted).toBe(true);
  });

  it("30: rename from updatedChatName", () => {
    const state = squareState();
    const result = applySquareDetailEvent(state, squareEvent(30, {
      notifiedUpdateSquareChatProfileName: {
        squareChatMid: CHAT,
        updatedChatName: "新しい名前",
      },
    }));
    expect(result).toEqual({ changed: true, chatMid: CHAT });
    expect(state.chats.get(CHAT)?.name).toBe("新しい名前");
  });

  it("31: icon change signal without hash asks for a refetch", () => {
    const state = squareState();
    const result = applySquareDetailEvent(state, squareEvent(31, {
      notifiedUpdateSquareChatProfileImage: { squareChatMid: CHAT },
    }));
    expect(result).toEqual({
      changed: false,
      chatMid: CHAT,
      iconRefreshMid: CHAT,
    });
  });

  it("reports emit targets for fold-applied rename/delete/square changes", () => {
    const state = squareState();
    expect(applySquareDetailEvent(state, squareEvent(12, {
      notifiedUpdateSquareChat: { squareChat: { squareChatMid: CHAT } },
    })).chatMid).toBe(CHAT);
    expect(applySquareDetailEvent(state, squareEvent(20, {
      notifiedDeleteSquareChat: { squareChat: { squareChatMid: CHAT } },
    })).chatMid).toBe(CHAT);
    expect(applySquareDetailEvent(state, squareEvent(8, {
      notifiedUpdateSquare: { square: { mid: SQUARE } },
    })).squareMid).toBe(SQUARE);
    expect(applySquareDetailEvent(state, squareEvent(9, {
      notifiedUpdateSquareStatus: { squareMid: SQUARE },
    })).squareMid).toBe(SQUARE);
  });
});

describe("TTL safety net constants and jitter", () => {
  it("24h TTL, 100-chat batches, 6h jitter window", () => {
    expect(CHAT_DETAIL_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(CHAT_DETAIL_BATCH_SIZE).toBe(100);
    expect(CHAT_DETAIL_JITTER_MS).toBe(6 * 60 * 60 * 1000);
  });

  it("jitter is deterministic, in-window, and spreads expiry", () => {
    const mids = Array.from({ length: 200 }, (_, i) => `c${String(i).padStart(32, "0")}`);
    const jitters = mids.map((mid) => detailJitterMs(mid, CHAT_DETAIL_JITTER_MS));
    for (const jitter of jitters) {
      expect(jitter).toBeGreaterThanOrEqual(0);
      expect(jitter).toBeLessThan(CHAT_DETAIL_JITTER_MS);
    }
    expect(detailJitterMs(mids[0], CHAT_DETAIL_JITTER_MS)).toBe(jitters[0]);
    // Bootstrap stamps all chats at once; expiry must not be simultaneous.
    expect(new Set(jitters).size).toBeGreaterThan(150);
    const now = 1_700_000_000_000;
    const stamp = jitteredDetailFetchedAt(mids[0], now, CHAT_DETAIL_JITTER_MS);
    expect(stamp).toBe(now - jitters[0]);
    // Fresh right after fetch, stale once TTL past the jittered stamp.
    expect(isStale(stamp, CHAT_DETAIL_TTL_MS, now)).toBe(false);
    expect(isStale(stamp, CHAT_DETAIL_TTL_MS, stamp + CHAT_DETAIL_TTL_MS)).toBe(true);
  });
});

describe("invitee membership in the cache DB", () => {
  it("invitees are not members until accepted", async () => {
    const db = CacheDb.memory();
    await db.putMembers("c1", ["u-self", "u-a"]);
    await db.addInvitees("c1", ["u-b", "u-c"]);
    expect((await db.getMembers("c1")).sort()).toEqual(["u-a", "u-self"]);
    expect((await db.getInvitees("c1")).sort()).toEqual(["u-b", "u-c"]);
    expect(await db.hasMember("c1", "u-b")).toBe(false);
    expect(await db.hasMember("c1", "u-b", { includeInvited: true })).toBe(true);
    // Accept: promote to member.
    await db.addMember("c1", "u-b");
    expect((await db.getMembers("c1")).sort()).toEqual(["u-a", "u-b", "u-self"]);
    expect(await db.getInvitees("c1")).toEqual(["u-c"]);
  });

  it("putMembers preserves invitees; putInvitees replaces them", async () => {
    const db = CacheDb.memory();
    await db.putMembers("c1", ["u-self"]);
    await db.addInvitees("c1", ["u-b"]);
    await db.putMembers("c1", ["u-self", "u-a"]);
    expect(await db.getInvitees("c1")).toEqual(["u-b"]);
    await db.putInvitees("c1", ["u-d"]);
    expect(await db.getInvitees("c1")).toEqual(["u-d"]);
    expect((await db.getMembers("c1")).sort()).toEqual(["u-a", "u-self"]);
  });

  it("deleteChatAndMembers removes chat and membership rows", async () => {
    const db = CacheDb.memory();
    await db.putChat({
      mid: "c1", type: "group", name: "g", unreadCount: 0, updatedAt: 1,
    });
    await db.putMembers("c1", ["u-self", "u-a"]);
    await db.addInvitees("c1", ["u-b"]);
    await db.deleteChatAndMembers("c1");
    expect(await db.getChat("c1")).toBeUndefined();
    expect(await db.getMembers("c1", { includeInvited: true })).toEqual([]);
  });
});
