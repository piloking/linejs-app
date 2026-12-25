// Square bot (v… mid) resolution: DTO mapping, AddBot/RemoveBot
// event extraction, and the getSquareBot background resolver with a
// fake squareBot service over the in-memory cache DB. No network,
// no real mids.

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../types";
import { MockBackend } from "../mock";
import { profileChatTarget } from "../../ui/components";
import { CacheDb } from "./db";
import { squareBotToUserDto } from "./dto";
import {
  isBotMid,
  mergeMemberMidsForPersist,
  SquareBotResolver,
  synthesizeSquareMembers,
  type SquareBotApi,
} from "./square-bot";
import {
  applySquareEvent,
  createSquareSyncState,
  squareBotEventOf,
  squareEventTypeName,
} from "./square-sync";

const BOT = "v-bot-test";
const CHAT = "m-chat-test";
const TTL = 24 * 60 * 60 * 1000;

const ev = (type: unknown, payload: unknown) => ({ type, payload }) as never;

function makeResolver(api: SquareBotApi | undefined, now = () => 1_700_000_000_000) {
  const db = CacheDb.memory();
  const emitted: string[] = [];
  const resolver = new SquareBotResolver({
    api: () => api,
    db: async () => db,
    emitChatUpdated: (chatMid) => emitted.push(chatMid),
    ttlMs: TTL,
    now,
  });
  return { db, emitted, resolver };
}

const fakeApi = (impl?: SquareBotApi["getSquareBot"]) => {
  const getSquareBot = vi.fn(
    impl ??
      (async ({ botMid }: { botMid: string }) => ({
        squareBot: {
          botMid,
          active: true,
          displayName: "テストBot",
          profileImageObsHash: "bot-hash",
          iconType: 0,
        },
      })),
  );
  return { api: { getSquareBot } as SquareBotApi, getSquareBot };
};

describe("squareBotToUserDto", () => {
  it("maps name + obs hash icon and marks isBot", () => {
    expect(
      squareBotToUserDto({
        botMid: BOT,
        active: true,
        displayName: "テストBot",
        profileImageObsHash: "bot-hash",
        iconType: 0,
      }),
    ).toEqual({
      mid: BOT,
      displayName: "テストBot",
      pictureUrl: "https://profile.line-scdn.net/bot-hash",
      isFriend: false,
      isBot: true,
    });
  });

  it("empty hash/name degrade to placeholder fields", () => {
    const dto = squareBotToUserDto({ botMid: BOT, profileImageObsHash: "" });
    expect(dto.pictureUrl).toBeUndefined();
    expect(dto.displayName).toBe("");
    expect(dto.isBot).toBe(true);
  });

  it("isBotMid is the v prefix; profile has no talk button for bots", () => {
    expect(isBotMid(BOT)).toBe(true);
    expect(isBotMid("p-member")).toBe(false);
    expect(isBotMid("u-user")).toBe(false);
    expect(profileChatTarget({ mid: BOT, displayName: "Bot", isBot: true })).toBeNull();
    expect(profileChatTarget({ mid: BOT, displayName: "Bot" })).toBeNull();
  });
});

describe("square-sync bot events (33/34)", () => {
  it("names numeric 33/34 and extracts add/remove payloads", () => {
    expect(squareEventTypeName(33 as never)).toBe("NOTIFIED_ADD_BOT");
    expect(squareEventTypeName(34 as never)).toBe("NOTIFIED_REMOVE_BOT");
    const add = ev(33, {
      notifiedAddBot: {
        squareChatMid: CHAT,
        squareMember: { squareMemberMid: "p-operator" },
        botMid: BOT,
        botDisplayName: "テストBot",
      },
    });
    expect(squareBotEventOf(add)).toEqual({
      kind: "add",
      squareChatMid: CHAT,
      botMid: BOT,
      botDisplayName: "テストBot",
    });
    const remove = ev("NOTIFIED_REMOVE_BOT", {
      notifiedRemoveBot: { squareChatMid: CHAT, botMid: BOT, botDisplayName: "テストBot" },
    });
    expect(squareBotEventOf(remove)?.kind).toBe("remove");
  });

  it("applySquareEvent reports bot membership changes, ignores junk", () => {
    const state = createSquareSyncState();
    expect(
      applySquareEvent(state, ev(33, { notifiedAddBot: { squareChatMid: CHAT, botMid: BOT } })),
    ).toBe(true);
    expect(
      applySquareEvent(state, ev(34, { notifiedRemoveBot: { squareChatMid: CHAT, botMid: BOT } })),
    ).toBe(true);
    expect(applySquareEvent(state, ev(33, { notifiedAddBot: {} }))).toBe(false);
    expect(squareBotEventOf(ev(33, {}))).toBeNull();
    expect(squareBotEventOf(ev("RECEIVE_MESSAGE", {}))).toBeNull();
  });
});

describe("SquareBotResolver", () => {
  it("unknown bot sender: membership recorded, profile fetched + saved, chat-updated emitted", async () => {
    const { api, getSquareBot } = fakeApi();
    const { db, emitted, resolver } = makeResolver(api);
    await resolver.noteBotSender(CHAT, BOT);
    await vi.waitFor(async () => {
      expect((await db.getContact(BOT))?.displayName).toBe("テストBot");
    });
    expect(getSquareBot).toHaveBeenCalledTimes(1);
    expect(getSquareBot).toHaveBeenCalledWith({ botMid: BOT });
    expect(await db.getMembers(CHAT)).toEqual([BOT]);
    const contact = await db.getContact(BOT);
    expect(contact?.isBot).toBe(true);
    expect(contact?.pictureUrl).toBe("https://profile.line-scdn.net/bot-hash");
    // New membership emit + fetch-completion emit.
    expect(emitted).toContain(CHAT);
    // Synthesized member list resolves name/icon from contacts.
    const contacts = new Map((await db.allContacts()).map((c) => [c.mid, c] as const));
    expect(synthesizeSquareMembers([BOT], contacts)[0]).toMatchObject({
      mid: BOT,
      displayName: "テストBot",
      isBot: true,
    });
  });

  it("fresh profile within TTL is not refetched; stale is", async () => {
    let now = 1_700_000_000_000;
    const { api, getSquareBot } = fakeApi();
    const { db, resolver } = makeResolver(api, () => now);
    await db.putContact({
      mid: BOT, displayName: "旧Bot", isFriend: false, isBot: true, updatedAt: now,
    });
    await resolver.fetchBot(BOT, CHAT);
    expect(getSquareBot).not.toHaveBeenCalled();
    now += TTL + 1;
    await resolver.fetchBot(BOT, CHAT);
    expect(getSquareBot).toHaveBeenCalledTimes(1);
    expect((await db.getContact(BOT))?.displayName).toBe("テストBot");
  });

  it("in-flight fetches dedupe and emit for every waiting chat", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { api, getSquareBot } = fakeApi(async ({ botMid }) => {
      await gate;
      return { squareBot: { botMid, displayName: "テストBot", profileImageObsHash: "h" } };
    });
    const { emitted, resolver } = makeResolver(api);
    const first = resolver.fetchBot(BOT, CHAT);
    const second = resolver.fetchBot(BOT, "m-other-chat");
    resolver.scheduleFetch(BOT, CHAT);
    release();
    await Promise.all([first, second]);
    expect(getSquareBot).toHaveBeenCalledTimes(1);
    expect(emitted.sort()).toEqual([CHAT, "m-other-chat"].sort());
  });

  it("failure records the attempt and gates retries until TTL", async () => {
    let now = 1_700_000_000_000;
    const { api, getSquareBot } = fakeApi(async () => {
      throw new Error("boom");
    });
    const { db, resolver } = makeResolver(api, () => now);
    await resolver.fetchBot(BOT, CHAT);
    await resolver.fetchBot(BOT, CHAT);
    resolver.scheduleFetch(BOT, CHAT);
    await vi.waitFor(() => expect(getSquareBot).toHaveBeenCalledTimes(1));
    expect(await db.getContact(BOT)).toBeUndefined();
    now += TTL + 1;
    await resolver.fetchBot(BOT, CHAT);
    expect(getSquareBot).toHaveBeenCalledTimes(2);
  });

  it("missing squareBot service (old vendor) degrades without recording an attempt", async () => {
    const { db, resolver } = makeResolver(undefined);
    await resolver.applyBotEvent({
      kind: "add", squareChatMid: CHAT, botMid: BOT, botDisplayName: "追加Bot",
    });
    // Name from the event is saved immediately; no icon yet.
    expect(await db.getMembers(CHAT)).toEqual([BOT]);
    expect((await db.getContact(BOT))?.displayName).toBe("追加Bot");
    expect((await db.getContact(BOT))?.pictureUrl).toBeUndefined();
  });

  it("AddBot saves the name immediately, keeps the known icon, still fetches", async () => {
    const { api, getSquareBot } = fakeApi(async ({ botMid }) => ({
      squareBot: { botMid, displayName: "取得Bot", profileImageObsHash: "" },
    }));
    const { db, resolver } = makeResolver(api);
    await db.putContact({
      mid: BOT,
      displayName: "旧Bot",
      pictureUrl: "https://profile.line-scdn.net/old-hash",
      isFriend: false,
      isBot: true,
      updatedAt: 0,
    });
    await resolver.applyBotEvent({
      kind: "add", squareChatMid: CHAT, botMid: BOT, botDisplayName: "追加Bot",
    });
    // Immediate save (before the background fetch lands).
    expect((await db.getContact(BOT))?.displayName).toBe("追加Bot");
    await vi.waitFor(() => expect(getSquareBot).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => {
      expect((await db.getContact(BOT))?.displayName).toBe("取得Bot");
    });
    // Hash-less fetch response must not wipe the known icon.
    expect((await db.getContact(BOT))?.pictureUrl).toBe(
      "https://profile.line-scdn.net/old-hash",
    );
  });

  it("RemoveBot drops membership but keeps the contacts profile", async () => {
    const { api } = fakeApi();
    const { db, resolver } = makeResolver(api);
    await resolver.noteBotSender(CHAT, BOT);
    await vi.waitFor(async () => {
      expect((await db.getContact(BOT))?.displayName).toBe("テストBot");
    });
    await resolver.applyBotEvent({ kind: "remove", squareChatMid: CHAT, botMid: BOT });
    expect(await db.getMembers(CHAT)).toEqual([]);
    expect((await db.getContact(BOT))?.displayName).toBe("テストBot");
  });

  it("putMembers replacement keeps known bots via mergeMemberMidsForPersist", async () => {
    const db = CacheDb.memory();
    await db.putMembers(CHAT, ["p-a", BOT]);
    // getSquareChatMembers refresh returns SquareMembers only.
    const merged = mergeMemberMidsForPersist(["p-a", "p-b"], await db.getMembers(CHAT));
    await db.putMembers(CHAT, merged);
    expect((await db.getMembers(CHAT)).sort()).toEqual(["p-a", "p-b", BOT].sort());
    // A bot already in the fetched list is not duplicated.
    expect(mergeMemberMidsForPersist([BOT], [BOT])).toEqual([BOT]);
  });

  it("synthesizeSquareMembers placeholders unknown bots, resolves known ones", () => {
    const contacts = new Map([
      [BOT, {
        mid: BOT, displayName: "テストBot", isFriend: false, isBot: true, updatedAt: 1,
      }],
    ]);
    const list = synthesizeSquareMembers(["p-a", BOT, "v-unknown"], contacts);
    expect(list[0]).toEqual({ mid: "p-a", displayName: "p-a", isFriend: false });
    expect(list[1]).toMatchObject({ displayName: "テストBot", isBot: true });
    expect(list[1]).not.toHaveProperty("updatedAt");
    expect(list[2]).toMatchObject({ mid: "v-unknown", isBot: true });
  });
});

describe("MockBackend square bot seed", () => {
  it("v-prefix bot member with icon + a bot message in 雑談", async () => {
    const backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { tokenReadyDelayMs: 1, replyDelayMs: 10 },
    );
    try {
      await backend.loginWithToken("dummy-token");
      const chats = await backend.listSquareChats();
      const target = chats.find((c) => c.name === "雑談")!;
      const members = await backend.listSquareMembers(target.mid);
      const bot = members.find((m) => m.isBot);
      expect(bot?.mid.startsWith("v")).toBe(true);
      expect(bot?.displayName).toContain("Bot");
      expect(bot?.pictureUrl).toMatch(/^data:image\/svg\+xml/);
      const page = await backend.listSquareMessages(target.mid);
      expect(page.messages.some((m) => m.fromMid === bot?.mid)).toBe(true);
      // Every sender still resolves to a member (bot included).
      for (const m of page.messages) {
        expect(members.some((member) => member.mid === m.fromMid)).toBe(true);
      }
    } finally {
      backend.dispose();
    }
  });
});

describe("SquareBotResolver.fetchBotProfile (profile popup)", () => {
  it("fresh contacts record is returned without an RPC", async () => {
    const now = 1_700_000_000_000;
    const { api, getSquareBot } = fakeApi();
    const { db, resolver } = makeResolver(api, () => now);
    await db.putContact({
      mid: BOT, displayName: "保存済みBot", isFriend: false, isBot: true,
      updatedAt: now,
    });
    await expect(resolver.fetchBotProfile(BOT)).resolves.toMatchObject({
      mid: BOT, displayName: "保存済みBot", isBot: true,
    });
    expect(getSquareBot).not.toHaveBeenCalled();
  });

  it("stale record: direct await fetches, persists, and bypasses the failed-attempt gate", async () => {
    const now = 1_700_000_000_000;
    let fail = true;
    const { api, getSquareBot } = fakeApi(async ({ botMid }) => {
      if (fail) throw new Error("boom");
      return { squareBot: { botMid, displayName: "取得Bot", profileImageObsHash: "h" } };
    });
    const { db, resolver } = makeResolver(api, () => now);
    await db.putContact({
      mid: BOT, displayName: "旧Bot", isFriend: false, isBot: true, updatedAt: 0,
    });
    // Background failure records an attempt (gates fetchBot)…
    await resolver.fetchBot(BOT, CHAT);
    expect(getSquareBot).toHaveBeenCalledTimes(1);
    // …but the explicit popup fetch still goes to the server.
    fail = false;
    await expect(resolver.fetchBotProfile(BOT)).resolves.toMatchObject({
      mid: BOT, displayName: "取得Bot", isBot: true,
    });
    expect(getSquareBot).toHaveBeenCalledTimes(2);
    expect((await db.getContact(BOT))?.displayName).toBe("取得Bot");
    expect((await db.getContact(BOT))?.updatedAt).toBe(now);
  });

  it("fetch failure throws the not-found wording (stale record not shown)", async () => {
    const { api } = fakeApi(async () => {
      throw new Error("BOT_NOT_FOUND");
    });
    const { db, resolver } = makeResolver(api);
    await db.putContact({
      mid: BOT, displayName: "旧Bot", isFriend: false, isBot: true, updatedAt: 0,
    });
    await expect(resolver.fetchBotProfile(BOT)).rejects.toThrow(
      "profilePopup: Botを取得できませんでした（存在しないmidか、取得できないBotです）",
    );
  });

  it("empty / mismatched response is a not-found error", async () => {
    const { api } = fakeApi(async () => ({
      squareBot: { botMid: "v-other", displayName: "別Bot" },
    }));
    const { resolver } = makeResolver(api);
    await expect(resolver.fetchBotProfile(BOT)).rejects.toThrow(
      /Botを取得できませんでした/,
    );
  });

  it("no squareBot service: held record shows, absent record is unsupported", async () => {
    const { db, resolver } = makeResolver(undefined);
    await expect(resolver.fetchBotProfile(BOT)).rejects.toThrow(
      "profilePopup: このビルドではBotプロフィールの取得が未対応です",
    );
    await db.putContact({
      mid: BOT, displayName: "追加Bot", isFriend: false, isBot: true, updatedAt: 0,
    });
    await expect(resolver.fetchBotProfile(BOT)).resolves.toMatchObject({
      mid: BOT, displayName: "追加Bot", isBot: true,
    });
  });
});
