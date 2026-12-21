// Reaction receive updates: Talk SEND_REACTION (139) /
// NOTIFIED_SEND_REACTION (140) operation parsing (APK 26.18.2
// is8/m4, is8/l2, ms8/b$a format), mid-keyed replacement (no
// double count vs the optimistic own update), cancel, paid
// reactions, Square aggregate status reconciliation (event 46),
// and DB persistence through CacheDb.updateMessage.
// No network, no real account.

import { describe, expect, it } from "vitest";
import type * as LINETypes from "@evex-dev/linejs-types";
import type { MessageDto } from "../types";
import {
  applyReactionEntry,
  operationTypeName,
  parseTalkReactionOperation,
  reconcileSquareReactionStatus,
  squareEventTypeName,
} from "./backend";
import { CacheDb } from "./db";

const SELF = "u-self";
const PEER = "u-peer";
const CHAT = "c-group";

function dto(reactions?: MessageDto["reactions"]): MessageDto {
  return {
    id: "1001",
    chatMid: CHAT,
    fromMid: PEER,
    kind: "text",
    text: "hi",
    createdAt: 1_700_000_000_000,
    e2eeState: "plain",
    reactions,
  };
}

function operation(
  type: number,
  param1?: string,
  param2?: string,
  param3?: string,
): LINETypes.Operation {
  return { type, param1, param2, param3 } as unknown as LINETypes.Operation;
}

function reactionOp(
  type: 139 | 140,
  curr: unknown,
  actor = PEER,
  createdTime?: number,
): LINETypes.Operation {
  const op = operation(
    type,
    "1001",
    JSON.stringify(curr === undefined ? { chatMid: CHAT } : { chatMid: CHAT, curr }),
    type === 140 ? actor : undefined,
  );
  if (createdTime !== undefined) {
    (op as unknown as Record<string, unknown>).createdTime = createdTime;
  }
  return op;
}

describe("reaction type conversion (numeric path)", () => {
  it("maps Talk 139/140 and Square 41/46/47/55", () => {
    expect(operationTypeName(139 as LINETypes.Operation["type"])).toBe("SEND_REACTION");
    expect(operationTypeName(140 as LINETypes.Operation["type"]))
      .toBe("NOTIFIED_SEND_REACTION");
    expect(squareEventTypeName(41 as LINETypes.SquareEvent["type"])).toBe("MUTATE_MESSAGE");
    expect(squareEventTypeName(46 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFIED_UPDATE_MESSAGE_STATUS");
    expect(squareEventTypeName(47 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFICATION_MESSAGE_REACTION");
    expect(squareEventTypeName(55 as LINETypes.SquareEvent["type"]))
      .toBe("NOTIFICATION_THREAD_MESSAGE_REACTION");
  });
});

describe("parseTalkReactionOperation", () => {
  it("140: predefined reaction from param3 actor", () => {
    const event = parseTalkReactionOperation(
      reactionOp(140, { predefinedReactionType: 3 }),
      SELF,
    );
    expect(event).toEqual({
      chatMid: CHAT,
      messageId: "1001",
      actorMid: PEER,
      entry: { mid: PEER, reaction: "❤️" },
    });
  });

  it("139: actor is self, param3 ignored", () => {
    const event = parseTalkReactionOperation(
      reactionOp(139, { predefinedReactionType: 2 }),
      SELF,
    );
    expect(event?.actorMid).toBe(SELF);
    expect(event?.entry).toEqual({ mid: SELF, reaction: "👍" });
  });

  it("operation.createdTime becomes entry.atMillis", () => {
    const event = parseTalkReactionOperation(
      reactionOp(140, { predefinedReactionType: 3 }, PEER, 1700000001234),
      SELF,
    );
    expect(event?.entry).toEqual({
      mid: PEER, reaction: "❤️", atMillis: 1700000001234,
    });
  });

  it("curr absent / null / UNDO = cancel", () => {
    for (const curr of [undefined, null, { predefinedReactionType: 1 }]) {
      const event = parseTalkReactionOperation(reactionOp(140, curr), SELF);
      expect(event?.entry).toBeNull();
      expect(event?.actorMid).toBe(PEER);
    }
  });

  it("paid reaction carries product/emoji/resource/version", () => {
    const event = parseTalkReactionOperation(
      reactionOp(140, {
        paidReactionType: {
          productId: "pkg1",
          emojiId: "7",
          resourceType: "ANIMATION",
          version: 3,
        },
      }),
      SELF,
    );
    expect(event?.entry).toEqual({
      mid: PEER,
      reaction: "",
      paid: {
        productId: "pkg1",
        emojiId: "7",
        resourceType: "ANIMATION",
        version: 3,
        imageUrl:
          "https://stickershop.line-scdn.net/sticonshop/v1/sticon/pkg1/android/7.png",
      },
    });
  });

  it("rejects malformed operations instead of guessing", () => {
    // Not JSON.
    expect(parseTalkReactionOperation(operation(140, "1001", "nope", PEER), SELF))
      .toBeNull();
    // No chatMid in JSON.
    expect(parseTalkReactionOperation(
      operation(140, "1001", JSON.stringify({ curr: { predefinedReactionType: 2 } }), PEER),
      SELF,
    )).toBeNull();
    // 140 without actor.
    expect(parseTalkReactionOperation(reactionOp(140, { predefinedReactionType: 2 }, ""), SELF))
      .toBeNull();
    // Unknown predefined value.
    expect(parseTalkReactionOperation(reactionOp(140, { predefinedReactionType: 99 }), SELF))
      .toBeNull();
    // Other operation types.
    expect(parseTalkReactionOperation(operation(26, "1001", "{}", PEER), SELF)).toBeNull();
  });
});

describe("applyReactionEntry (mid-keyed replacement)", () => {
  it("other's reaction is added, then replaced, then cancelled", () => {
    let message = dto();
    const add = parseTalkReactionOperation(reactionOp(140, { predefinedReactionType: 3 }), SELF)!;
    message = applyReactionEntry(message, add.actorMid, add.entry);
    expect(message.reactions).toEqual([{ mid: PEER, reaction: "❤️" }]);

    const change = parseTalkReactionOperation(reactionOp(140, { predefinedReactionType: 4 }), SELF)!;
    message = applyReactionEntry(message, change.actorMid, change.entry);
    expect(message.reactions).toEqual([{ mid: PEER, reaction: "😂" }]);

    const cancel = parseTalkReactionOperation(reactionOp(140, undefined), SELF)!;
    message = applyReactionEntry(message, cancel.actorMid, cancel.entry);
    expect(message.reactions).toBeUndefined();
  });

  it("own optimistic update + 139 echo counts once", () => {
    // react() optimistic state.
    let message = dto([{ mid: SELF, reaction: "👍" }]);
    const echo = parseTalkReactionOperation(reactionOp(139, { predefinedReactionType: 2 }), SELF)!;
    message = applyReactionEntry(message, echo.actorMid, echo.entry);
    expect(message.reactions).toEqual([{ mid: SELF, reaction: "👍" }]);

    // Cancel echo removes it.
    const cancel = parseTalkReactionOperation(reactionOp(139, undefined), SELF)!;
    message = applyReactionEntry(message, cancel.actorMid, cancel.entry);
    expect(message.reactions).toBeUndefined();
  });

  it("replay of the same 140 does not double-count", () => {
    const event = parseTalkReactionOperation(reactionOp(140, { predefinedReactionType: 5 }), SELF)!;
    let message = dto([{ mid: SELF, reaction: "👍" }]);
    message = applyReactionEntry(message, event.actorMid, event.entry);
    message = applyReactionEntry(message, event.actorMid, event.entry);
    expect(message.reactions).toHaveLength(2);
  });
});

describe("reconcileSquareReactionStatus (event 46 aggregate)", () => {
  const SQUARE_CHAT = "m-square-chat";
  const SELF_MEMBER = "p-self-member";

  function squareDto(reactions?: MessageDto["reactions"]): MessageDto {
    return { ...dto(reactions), chatMid: SQUARE_CHAT };
  }

  it("counts become chips; unknown reactors are placeholders", () => {
    const next = reconcileSquareReactionStatus(
      squareDto(),
      { totalCount: 3, countByReactionType: { "3": 2, LOVE: 1 } },
      [SELF_MEMBER],
      SELF,
    );
    expect(next.reactions).toHaveLength(3);
    expect(next.reactions?.every((r) => r.reaction === "❤️")).toBe(true);
  });

  it("known mids are kept, excess dropped, deficit placeholdered", () => {
    const next = reconcileSquareReactionStatus(
      squareDto([
        { mid: "p-a", reaction: "👍" },
        { mid: "p-b", reaction: "👍" },
        { mid: "p-c", reaction: "😂" },
      ]),
      { totalCount: 3, countByReactionType: { NICE: 1, FUN: 2 } },
      [SELF_MEMBER],
      SELF,
    );
    expect(next.reactions).toContainEqual({ mid: "p-a", reaction: "👍" });
    expect(next.reactions).toContainEqual({ mid: "p-c", reaction: "😂" });
    expect(next.reactions).toHaveLength(3);
    expect(next.reactions?.some((r) => r.mid === "p-b")).toBe(false);
  });

  it("myReaction sets own entry once; its absence removes own", () => {
    const withMine = reconcileSquareReactionStatus(
      squareDto([{ mid: SELF, reaction: "👍" }]),
      {
        totalCount: 2,
        countByReactionType: { NICE: 1, LOVE: 1 },
        myReaction: { type: "LOVE", reactor: { squareMemberMid: SELF_MEMBER } },
      },
      [SELF_MEMBER],
      SELF,
    );
    expect(withMine.reactions).toContainEqual({ mid: SELF, reaction: "❤️" });
    expect(withMine.reactions).toHaveLength(2);

    const withoutMine = reconcileSquareReactionStatus(
      withMine,
      { totalCount: 1, countByReactionType: { NICE: 1 } },
      [SELF_MEMBER],
      SELF,
    );
    expect(withoutMine.reactions).toHaveLength(1);
    expect(withoutMine.reactions?.some((r) => r.mid === SELF)).toBe(false);
  });

  it("myReaction updatedAt becomes own atMillis; known entries keep theirs", () => {
    const next = reconcileSquareReactionStatus(
      squareDto([{ mid: "p-a", reaction: "👍", atMillis: 1700000000001 }]),
      {
        totalCount: 2,
        countByReactionType: { NICE: 1, LOVE: 1 },
        myReaction: {
          type: "LOVE",
          reactor: { squareMemberMid: SELF_MEMBER },
          createdAt: 1700000000002,
          updatedAt: 1700000000003,
        },
      },
      [SELF_MEMBER],
      SELF,
    );
    expect(next.reactions).toContainEqual({
      mid: SELF, reaction: "❤️", atMillis: 1700000000003,
    });
    expect(next.reactions).toContainEqual({
      mid: "p-a", reaction: "👍", atMillis: 1700000000001,
    });
  });

  it("accepts the fid-keyed _any shape from older linejs snapshots", () => {
    const next = reconcileSquareReactionStatus(
      squareDto(),
      { 1: 2, 2: { "3": 2 }, 3: { 1: 3, 2: { 1: SELF_MEMBER } } },
      [SELF_MEMBER],
      SELF,
    );
    expect(next.reactions).toHaveLength(2);
    expect(next.reactions).toContainEqual({ mid: SELF, reaction: "❤️" });
  });

  it("zero total clears; no breakdown and nonzero total is a no-op", () => {
    const cleared = reconcileSquareReactionStatus(
      squareDto([{ mid: "p-a", reaction: "👍" }]),
      { totalCount: 0, countByReactionType: {} },
      [SELF_MEMBER],
      SELF,
    );
    expect(cleared.reactions).toBeUndefined();

    const untouched = squareDto([{ mid: "p-a", reaction: "👍" }]);
    expect(reconcileSquareReactionStatus(untouched, { totalCount: 5 }, [SELF_MEMBER], SELF))
      .toBe(untouched);
  });
});

describe("reaction update persistence (CacheDb)", () => {
  it("updateMessage stores reactions; unknown message is ignored", async () => {
    const db = CacheDb.memory();
    await db.putMessage(dto());
    const event = parseTalkReactionOperation(reactionOp(140, { predefinedReactionType: 3 }), SELF)!;
    const stored = (await db.getMessage(CHAT, "1001"))!.dto;
    const updated = applyReactionEntry(stored, event.actorMid, event.entry);
    expect(await db.updateMessage(updated)).toBe(true);
    expect((await db.getMessage(CHAT, "1001"))?.dto.reactions)
      .toEqual([{ mid: PEER, reaction: "❤️" }]);

    // Unknown message: no insert (next history fetch carries it).
    expect(await db.updateMessage({ ...dto(), id: "9999" })).toBe(false);
    expect(await db.getMessage(CHAT, "9999")).toBeUndefined();
  });
});
