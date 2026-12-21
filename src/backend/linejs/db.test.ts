// Unit tests for the cache DB (db.ts) over the in-memory adapter:
// store definitions, idempotent differential unread updates,
// retention, bootstrap/meta mismatch, schemaVersion reset.
// No IndexedDB, no network, no real account -- the memory adapter
// is the same CacheDb logic the IDB adapter runs (environment
// difference only, see db.ts header).

import { describe, expect, it } from "vitest";
import type { MessageDto } from "../types";
import {
  CACHE_SCHEMA_VERSION,
  CACHE_STORES,
  CacheDb,
  DB_VERSION,
  KV_STORE,
  MESSAGE_RETENTION_PER_CHAT,
  deserializeRaw,
  mergeRetainedUnsent,
  serializeRaw,
} from "./db";

function message(
  chatMid: string,
  id: string,
  fromMid = "u-peer",
  createdAt = 1_700_000_000_000 + Number(id),
): MessageDto {
  return {
    id,
    chatMid,
    fromMid,
    kind: "text",
    text: `msg ${id}`,
    createdAt,
    e2eeState: "plain",
  };
}

describe("cache DB store definitions", () => {
  it("defines every design 3.1 store with keyPath/indexes", () => {
    expect(DB_VERSION).toBe(2);
    expect(KV_STORE).toBe("linejs-storage");
    const byName = new Map(CACHE_STORES.map((s) => [s.name, s]));
    expect([...byName.keys()].sort()).toEqual(
      [
        "chats",
        "contacts",
        "mediaMeta",
        "members",
        "messages",
        "meta",
        "notes",
        "squareChats",
        "squares",
        "stickerPackages",
      ].sort(),
    );
    expect(byName.get("meta")?.keyPath).toBe("key");
    expect(byName.get("chats")?.keyPath).toBe("mid");
    expect(byName.get("chats")?.indexes).toContainEqual({
      name: "lastMessageAt",
      keyPath: "lastMessageAt",
    });
    expect(byName.get("messages")?.keyPath).toEqual(["chatMid", "id"]);
    expect(byName.get("messages")?.indexes).toContainEqual({
      name: "chatMid_createdAt_id",
      keyPath: ["chatMid", "createdAt", "id"],
    });
    expect(byName.get("contacts")?.indexes).toContainEqual({
      name: "displayName",
      keyPath: "displayName",
    });
    expect(byName.get("members")?.keyPath).toEqual(["chatMid", "mid"]);
    expect(byName.get("squareChats")?.indexes.map((i) => i.name)).toEqual([
      "squareMid",
      "lastMessageAt",
    ]);
    expect(byName.get("stickerPackages")?.keyPath).toBe("packageId");
    expect(byName.get("mediaMeta")?.indexes).toContainEqual({
      name: "lastAccessAt",
      keyPath: "lastAccessAt",
    });
    expect(byName.get("notes")?.keyPath).toEqual(["scopeKey", "postId"]);

    const db = CacheDb.memory();
    expect(db.kind).toBe("memory");
    expect(db.storeNames().sort()).toEqual([...byName.keys()].sort());
  });

  it("round-trips chats/messages/contacts/members/squares", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    await db.putChat({
      mid: "c1",
      type: "group",
      name: "group",
      unreadCount: 2,
      lastDeliveredMessageId: { deliveredTime: "1700000000000", messageId: "9" },
      updatedAt: 1,
    });
    await db.putContact({
      mid: "u1",
      displayName: "Aoi",
      isFriend: true,
      updatedAt: 1,
    });
    await db.putMembers("c1", ["u1", "u2"]);
    await db.putSquare({ mid: "s1", name: "square", updatedAt: 1 });
    await db.putSquareChat({
      mid: "m1",
      squareMid: "s1",
      name: "chat",
      unreadCount: 3,
      lastSyncToken: "tok",
      readUp: "5",
      memberCount: 10,
      updatedAt: 1,
    });
    await db.putMessage(message("c1", "9"), {
      id: 9n,
      chunks: [new Uint8Array([1, 2, 3])],
    });

    expect((await db.getChat("c1"))?.unreadCount).toBe(2);
    expect((await db.getContact("u1"))?.displayName).toBe("Aoi");
    expect(await db.getMembers("c1")).toEqual(["u1", "u2"]);
    expect((await db.getSquare("s1"))?.name).toBe("square");
    const squareChat = await db.getSquareChat("m1");
    expect(squareChat?.lastSyncToken).toBe("tok");
    expect(squareChat?.readUp).toBe("5");
    expect(squareChat?.memberCount).toBe(10);
    const stored = await db.getMessage("c1", "9");
    expect(stored?.dto.text).toBe("msg 9");
    // Raw: BigInt stringified, chunks kept as Uint8Array.
    const raw = deserializeRaw(stored?.raw) as {
      id: bigint;
      chunks: Uint8Array[];
    };
    expect(raw.id).toBe(9n);
    expect(raw.chunks[0]).toBeInstanceOf(Uint8Array);
    expect([...raw.chunks[0]]).toEqual([1, 2, 3]);
  });

  it("serializeRaw/deserializeRaw round-trips nested BigInt", () => {
    const raw = { a: 12345678901234567890n, b: [{ c: 1n }], d: "x" };
    const encoded = serializeRaw(raw) as Record<string, unknown>;
    expect(JSON.stringify(encoded)).toContain("12345678901234567890");
    expect(deserializeRaw(encoded)).toEqual(raw);
  });
});

describe("idempotent differential unread updates", () => {
  it("same message event applied twice increments unread once", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    await db.putChat({
      mid: "u-peer",
      type: "user",
      name: "Peer",
      unreadCount: 0,
      updatedAt: 1,
    });
    const dto = message("u-peer", "100");
    const first = await db.applyMessageEvent(dto, { id: 100n }, { selfMid: "u-me" });
    expect(first).toEqual({ inserted: true, unreadCount: 1 });
    // Event replay (PUSH + sync double delivery).
    const replay = await db.applyMessageEvent(dto, { id: 100n }, { selfMid: "u-me" });
    expect(replay).toEqual({ inserted: false, unreadCount: 1 });
    const chat = await db.getChat("u-peer");
    expect(chat?.unreadCount).toBe(1);
    expect(chat?.lastMessage?.id).toBe("100");
    expect(chat?.lastDeliveredMessageId?.messageId).toBe("100");

    // A genuinely new message increments again, exactly once.
    const next = await db.applyMessageEvent(
      message("u-peer", "101"),
      undefined,
      { selfMid: "u-me" },
    );
    expect(next).toEqual({ inserted: true, unreadCount: 2 });
  });

  it("message already stored via bootstrap/history does not recount", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    // Bootstrap: box absolute unread 1, last message stored.
    await db.putChat({
      mid: "u-peer",
      type: "user",
      name: "Peer",
      unreadCount: 1,
      updatedAt: 1,
    });
    await db.putMessage(message("u-peer", "100"));
    const replay = await db.applyMessageEvent(
      message("u-peer", "100"),
      undefined,
      { selfMid: "u-me" },
    );
    expect(replay.inserted).toBe(false);
    expect((await db.getChat("u-peer"))?.unreadCount).toBe(1);
  });

  it("own messages never increment; markRead clears and records read-up", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    const own = await db.applyMessageEvent(
      message("u-peer", "100", "u-me"),
      undefined,
      { selfMid: "u-me" },
    );
    expect(own.unreadCount).toBe(0);
    await db.applyMessageEvent(message("u-peer", "101"), undefined, {
      selfMid: "u-me",
    });
    expect((await db.getChat("u-peer"))?.unreadCount).toBe(1);
    await db.markRead("u-peer", "101");
    const chat = await db.getChat("u-peer");
    expect(chat?.unreadCount).toBe(0);
    expect(chat?.lastReadMessageId).toBe("101");
  });

  it("square chat events are idempotent; absolute count only seeds a new chat", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    // First sight via notification: absolute server count seeds.
    const first = await db.applyMessageEvent(
      message("m1", "100", "member-peer"),
      undefined,
      {
        selfMid: "member-me",
        square: true,
        squareMid: "s1",
        absoluteUnreadIfNewChat: 4,
      },
    );
    expect(first).toEqual({ inserted: true, unreadCount: 4 });
    // Replay with the same absolute value must not stack +1 on it.
    const replay = await db.applyMessageEvent(
      message("m1", "100", "member-peer"),
      undefined,
      {
        selfMid: "member-me",
        square: true,
        squareMid: "s1",
        absoluteUnreadIfNewChat: 4,
      },
    );
    expect(replay).toEqual({ inserted: false, unreadCount: 4 });
    const next = await db.applyMessageEvent(
      message("m1", "101", "member-peer"),
      undefined,
      { selfMid: "member-me", square: true, squareMid: "s1" },
    );
    expect(next).toEqual({ inserted: true, unreadCount: 5 });
    await db.markRead("m1", "101", true);
    const chat = await db.getSquareChat("m1");
    expect(chat?.unreadCount).toBe(0);
    expect(chat?.readUp).toBe("101");
  });

  it("concurrent duplicate events still increment once", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    const dto = message("u-peer", "100");
    const results = await Promise.all([
      db.applyMessageEvent(dto, undefined, { selfMid: "u-me" }),
      db.applyMessageEvent(dto, undefined, { selfMid: "u-me" }),
      db.applyMessageEvent(dto, undefined, { selfMid: "u-me" }),
    ]);
    expect(results.filter((r) => r.inserted)).toHaveLength(1);
    expect((await db.getChat("u-peer"))?.unreadCount).toBe(1);
  });
});

describe("unsent body retention", () => {
  it("mergeRetainedUnsent: stored unsent flag/body win over a cleared refetch", () => {
    const stored = { ...message("u-peer", "100"), unsent: true };
    const cleared = { ...message("u-peer", "100"), text: undefined };
    const merged = mergeRetainedUnsent(stored, cleared);
    expect(merged.unsent).toBe(true);
    expect(merged.text).toBe("msg 100");
    // Incoming unsent with body (Square history) is kept as-is.
    const incoming = { ...message("u-peer", "100"), unsent: true, text: "kept" };
    expect(mergeRetainedUnsent(undefined, incoming)).toBe(incoming);
    // Neither unsent: incoming untouched (edits still win).
    const edit = { ...message("u-peer", "100"), text: "edited" };
    expect(mergeRetainedUnsent(message("u-peer", "100"), edit)).toBe(edit);
  });

  it("history refetch after unsend neither resurrects nor clears the body", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    await db.putMessage(message("u-peer", "100"));
    // Unsend event: flag only, body retained.
    await db.updateMessage({ ...message("u-peer", "100"), unsent: true });
    let stored = (await db.getMessage("u-peer", "100"))?.dto;
    expect(stored?.unsent).toBe(true);
    expect(stored?.text).toBe("msg 100");
    // History refetch returns it server-cleared, no flag.
    await db.putMessage({ ...message("u-peer", "100"), text: undefined });
    stored = (await db.getMessage("u-peer", "100"))?.dto;
    expect(stored?.unsent).toBe(true);
    expect(stored?.text).toBe("msg 100");
  });
});

describe("message retention", () => {
  it("keeps the newest 500 per chat, pruning oldest first", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    const total = MESSAGE_RETENTION_PER_CHAT + 25;
    await db.putMessages(
      Array.from({ length: total }, (_, i) => ({
        dto: message("c1", String(i + 1)),
      })),
    );
    expect(await db.countMessages("c1")).toBe(MESSAGE_RETENTION_PER_CHAT);
    const stored = await db.listMessages("c1", 0);
    expect(stored[0].id).toBe("26");
    expect(stored.at(-1)?.id).toBe(String(total));
    // Other chats are unaffected.
    await db.putMessage(message("c2", "1"));
    expect(await db.countMessages("c2")).toBe(1);
    expect(await db.countMessages("c1")).toBe(MESSAGE_RETENTION_PER_CHAT);
  });
});

describe("bootstrap state / meta mismatch", () => {
  it("no meta -> bootstrap; matching meta -> no bootstrap", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    expect(await db.bootstrapState("u-me")).toEqual({
      needsBootstrap: true,
      reason: "no-account",
    });
    await db.setMeta("accountMid", "u-me");
    expect(await db.bootstrapState("u-me")).toEqual({
      needsBootstrap: true,
      reason: "not-bootstrapped",
    });
    await db.setMeta("bootstrappedAt", Date.now());
    expect(await db.bootstrapState("u-me")).toEqual({
      needsBootstrap: false,
    });
  });

  it("account mismatch and corrupt meta require rebuild", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    await db.setMeta("accountMid", "u-other");
    await db.setMeta("bootstrappedAt", Date.now());
    expect(await db.bootstrapState("u-me")).toEqual({
      needsBootstrap: true,
      reason: "account-mismatch",
    });
    await db.setMeta("accountMid", 42);
    expect(await db.bootstrapState("u-me")).toEqual({
      needsBootstrap: true,
      reason: "corrupt",
    });
    await db.setMeta("accountMid", "u-me");
    await db.setMeta("bootstrappedAt", "yesterday");
    expect(await db.bootstrapState("u-me")).toEqual({
      needsBootstrap: true,
      reason: "corrupt",
    });
  });
});

describe("schemaVersion reset", () => {
  it("mismatch discards cache stores only and re-stamps the version", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    expect(await db.getMeta("schemaVersion")).toBe(CACHE_SCHEMA_VERSION);
    await db.putChat({
      mid: "c1",
      type: "group",
      name: "group",
      unreadCount: 1,
      updatedAt: 1,
    });
    await db.putMessage(message("c1", "1"));
    await db.setMeta("accountMid", "u-me");
    await db.setMeta("bootstrappedAt", Date.now());
    await db.setMeta("schemaVersion", CACHE_SCHEMA_VERSION + 99);

    const result = await db.initSchema();
    expect(result.schemaReset).toBe(true);
    expect(await db.allChats()).toEqual([]);
    expect(await db.countMessages("c1")).toBe(0);
    expect(await db.getMeta("accountMid")).toBeUndefined();
    expect(await db.getMeta("schemaVersion")).toBe(CACHE_SCHEMA_VERSION);
    // After reset the DB counts as "no DB": bootstrap runs again.
    expect((await db.bootstrapState("u-me")).needsBootstrap).toBe(true);
    // The KV store is a separate store and is never cleared here;
    // db.ts only ever clears CACHE_STORE_NAMES.
    expect(KV_STORE).not.toBe("chats");
  });

  it("matching version keeps the cache", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    await db.putChat({
      mid: "c1",
      type: "group",
      name: "group",
      unreadCount: 1,
      updatedAt: 1,
    });
    expect(await db.initSchema()).toEqual({ schemaReset: false });
    expect(await db.allChats()).toHaveLength(1);
  });

  it("clearCache wipes cache and re-stamps schemaVersion (logout)", async () => {
    const db = CacheDb.memory();
    await db.initSchema();
    await db.putChat({
      mid: "c1",
      type: "group",
      name: "group",
      unreadCount: 1,
      updatedAt: 1,
    });
    await db.setMeta("squareSyncToken", "tok");
    await db.clearCache();
    expect(await db.allChats()).toEqual([]);
    expect(await db.getMeta("squareSyncToken")).toBeUndefined();
    expect(await db.getMeta("schemaVersion")).toBe(CACHE_SCHEMA_VERSION);
  });
});
