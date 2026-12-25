// Square bot (v… mid) name/icon resolution.
//
// Bots are not SquareMembers: getSquareChatMembers never returns
// them, so a bot sender used to render as an unresolved mid. Name +
// profileImageObsHash come only from the dedicated getSquareBot RPC
// (/BP1, linejs BaseClient.squareBot). Membership is learned from
// NOTIFIED_ADD_BOT / NOTIFIED_REMOVE_BOT events (square-sync.ts) and
// from bot senders in received/history messages; both are recorded
// in the cache DB members store so TalkRoom's members array resolves
// name/icon/quote/mention/member-list uniformly, and the profile
// itself is kept in the contacts store (isBot) with the usual
// contact TTL.
//
// The vendored linejs predates BaseClient.squareBot, so the service
// is received through an intersection type (album.ts pattern) and
// may be absent at runtime until the vendor refresh lands; every
// path here degrades to the AddBot display name / mid placeholder
// instead of throwing.

import {
  PROFILE_POPUP_BOT_UNSUPPORTED,
  PROFILE_POPUP_NOT_FOUND,
  type UserDto,
} from "../types";
import { squareBotToUserDto, type SquareBotWire } from "./dto";
import { isStale, type ContactRecord } from "./db";
import type { SquareBotEvent } from "./square-sync";

/** getSquareBot as implemented in linejs (working tree, 2026-12-21). */
export interface SquareBotApi {
  getSquareBot(arg: { botMid: string }): Promise<{ squareBot: SquareBotWire }>;
}

/** The slice of CacheDb the resolver needs (tests use CacheDb.memory()). */
export interface SquareBotDb {
  getContact(mid: string): Promise<ContactRecord | undefined>;
  putContact(record: ContactRecord): Promise<void>;
  getMembers(chatMid: string): Promise<string[]>;
  addMember(chatMid: string, mid: string): Promise<void>;
  removeMember(chatMid: string, mid: string): Promise<void>;
}

/** Square bot mids carry the v prefix (SquareMember mids are p…). */
export function isBotMid(mid: string): boolean {
  return mid.startsWith("v");
}

/**
 * Member mids to persist after a getSquareChatMembers fetch. The
 * fetch never contains bots, so a plain putMembers replacement
 * would wipe bot membership learned from events/senders; keep the
 * known v… mids alongside the fetched SquareMembers.
 */
export function mergeMemberMidsForPersist(
  fetchedMids: string[],
  existingMids: string[],
): string[] {
  const fetched = new Set(fetchedMids);
  return [
    ...fetchedMids,
    ...existingMids.filter((mid) => isBotMid(mid) && !fetched.has(mid)),
  ];
}

/**
 * Resolve a chat's member mids (SquareMembers + known bots) to
 * UserDtos via the contacts store. A bot whose profile has not been
 * fetched yet still appears (mid placeholder, isBot) so the sender
 * row / member list has an entry to upgrade once getSquareBot lands.
 * Bots known only in contacts (another chat) are not added: without
 * per-chat membership that would leak them into every chat; a bot
 * speaking here re-registers via noteBotSender instead.
 */
export function synthesizeSquareMembers(
  memberMids: string[],
  contacts: Map<string, ContactRecord>,
): UserDto[] {
  return memberMids.map((mid) => {
    const contact = contacts.get(mid);
    if (contact) {
      const { updatedAt: _updated, ...dto } = contact;
      return isBotMid(mid) && !dto.isBot ? { ...dto, isBot: true } : dto;
    }
    return {
      mid,
      displayName: mid,
      isFriend: false,
      ...(isBotMid(mid) ? { isBot: true } : {}),
    };
  });
}

export interface SquareBotResolverDeps {
  /** Undefined while the vendored linejs lacks BaseClient.squareBot. */
  api: () => SquareBotApi | undefined | null;
  db: () => Promise<SquareBotDb>;
  /** Nudge the UI to reload members for this chat. */
  emitChatUpdated: (chatMid: string) => void;
  /** Profile freshness TTL (backend passes CONTACT_TTL_MS, 24h). */
  ttlMs: number;
  now?: () => number;
}

export class SquareBotResolver {
  #deps: SquareBotResolverDeps;
  #now: () => number;
  /** botMid -> in-flight fetch + chats waiting for its chat-updated. */
  #inflight = new Map<string, { promise: Promise<void>; chats: Set<string> }>();
  /** botMid -> last failed attempt (in-memory; restart may retry). */
  #attemptedAt = new Map<string, number>();
  /** botMid -> fresh until (epoch ms), to skip DB reads per message. */
  #freshUntil = new Map<string, number>();
  /** `${chatMid}:${botMid}` membership already recorded this session. */
  #knownMembers = new Set<string>();
  /** Bumped by reset(); in-flight fetches from before it are dropped. */
  #epoch = 0;

  constructor(deps: SquareBotResolverDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? (() => Date.now());
  }

  /** Logout / account switch: forget attempts and membership cache. */
  reset(): void {
    this.#epoch++;
    this.#inflight.clear();
    this.#attemptedAt.clear();
    this.#freshUntil.clear();
    this.#knownMembers.clear();
  }

  /** Background getSquareBot for a bot seen in a chat. Never throws. */
  scheduleFetch(botMid: string, chatMid?: string): void {
    if (!isBotMid(botMid)) return;
    if ((this.#freshUntil.get(botMid) ?? 0) > this.#now()) return;
    void this.fetchBot(botMid, chatMid).catch(() => {});
  }

  /**
   * Fetch + persist one bot profile when missing/stale. Deduped
   * while in flight (extra chats join the completion emit), gated
   * by the contact TTL when fresh and by the last failed attempt
   * after a failure, so message bursts cannot hammer /BP1.
   */
  fetchBot(botMid: string, chatMid?: string): Promise<void> {
    const running = this.#inflight.get(botMid);
    if (running) {
      if (chatMid) running.chats.add(chatMid);
      return running.promise;
    }
    const chats = new Set(chatMid ? [chatMid] : []);
    const epoch = this.#epoch;
    // Register the entry before starting the body: the fresh /
    // attempt gates return without awaiting, so the finally below
    // can run before the async IIFE has returned its promise.
    const entry: { promise: Promise<void>; chats: Set<string> } = {
      promise: Promise.resolve(),
      chats,
    };
    this.#inflight.set(botMid, entry);
    entry.promise = (async () => {
      try {
        const now = this.#now();
        if ((this.#freshUntil.get(botMid) ?? 0) > now) return;
        const attempted = this.#attemptedAt.get(botMid);
        if (attempted !== undefined && now - attempted < this.#deps.ttlMs) return;
        const db = await this.#deps.db();
        const prev = await db.getContact(botMid);
        if (prev?.isBot && !isStale(prev.updatedAt, this.#deps.ttlMs, now)) {
          this.#freshUntil.set(botMid, prev.updatedAt + this.#deps.ttlMs);
          return;
        }
        const api = this.#deps.api();
        // Vendor without squareBot yet: keep the AddBot name /
        // placeholder, and do not record an attempt -- the fetch
        // should run as soon as the service exists.
        if (!api?.getSquareBot) return;
        let dto: UserDto;
        try {
          const res = await api.getSquareBot({ botMid });
          if (!res?.squareBot?.botMid) throw new Error("getSquareBot: empty response");
          dto = squareBotToUserDto(res.squareBot);
        } catch {
          this.#attemptedAt.set(botMid, this.#now());
          return;
        }
        if (epoch !== this.#epoch) return;
        const fetchedAt = this.#now();
        await db.putContact({
          mid: botMid,
          // A hash-less/name-less response must not wipe what the
          // AddBot event or an earlier fetch already gave us.
          displayName: dto.displayName || prev?.displayName || "",
          statusMessage: prev?.statusMessage,
          pictureUrl: dto.pictureUrl ?? prev?.pictureUrl,
          isFriend: false,
          isBot: true,
          updatedAt: fetchedAt,
        });
        this.#attemptedAt.delete(botMid);
        this.#freshUntil.set(botMid, fetchedAt + this.#deps.ttlMs);
        for (const chat of chats) this.#deps.emitChatUpdated(chat);
      } finally {
        if (this.#inflight.get(botMid) === entry) {
          this.#inflight.delete(botMid);
        }
      }
    })();
    return entry.promise;
  }

  /**
   * Direct-await profile fetch for the profile popup
   * (friends.profilePopup, v… mid). Unlike fetchBot (background,
   * failures swallowed, retry suppressed for a TTL), this reports
   * the outcome: a fresh contacts record is returned as-is,
   * otherwise getSquareBot is awaited now -- the failed-attempt
   * gate does not apply to an explicit user action -- persisted,
   * and returned. Failure throws PROFILE_POPUP_NOT_FOUND.squareBot
   * so the caller opens nothing. A build whose vendored linejs
   * lacks squareBot can still show a held record (even stale);
   * with no record it throws PROFILE_POPUP_BOT_UNSUPPORTED
   * instead of opening a placeholder profile.
   */
  async fetchBotProfile(botMid: string): Promise<UserDto> {
    const db = await this.#deps.db();
    const prev = await db.getContact(botMid);
    const now = this.#now();
    if (prev?.isBot && prev.displayName
      && !isStale(prev.updatedAt, this.#deps.ttlMs, now)) {
      const { updatedAt: _updated, ...dto } = prev;
      return dto;
    }
    const api = this.#deps.api();
    if (!api?.getSquareBot) {
      if (prev?.isBot && prev.displayName) {
        const { updatedAt: _updated, ...dto } = prev;
        return dto;
      }
      throw new Error(PROFILE_POPUP_BOT_UNSUPPORTED);
    }
    let dto: UserDto;
    try {
      const res = await api.getSquareBot({ botMid });
      if (!res?.squareBot?.botMid || res.squareBot.botMid !== botMid) {
        throw new Error("getSquareBot: empty response");
      }
      dto = squareBotToUserDto(res.squareBot);
    } catch {
      // Record the attempt so background fetches do not hammer
      // /BP1 right after this explicit failure.
      this.#attemptedAt.set(botMid, this.#now());
      throw new Error(PROFILE_POPUP_NOT_FOUND.squareBot);
    }
    const fetchedAt = this.#now();
    const user: UserDto = {
      mid: botMid,
      // Same no-wipe rule as fetchBot for name-less responses.
      displayName: dto.displayName || prev?.displayName || "",
      statusMessage: prev?.statusMessage,
      pictureUrl: dto.pictureUrl ?? prev?.pictureUrl,
      isFriend: false,
      isBot: true,
    };
    await db.putContact({ ...user, updatedAt: fetchedAt });
    this.#attemptedAt.delete(botMid);
    this.#freshUntil.set(botMid, fetchedAt + this.#deps.ttlMs);
    return user;
  }

  /**
   * A bot sent a message in this chat (live event or history page):
   * record membership so it joins the members array, then resolve
   * the profile in the background. Emits chat-updated when the
   * membership is new so an open room reloads members even before
   * (or without) the profile fetch landing.
   */
  async noteBotSender(chatMid: string, botMid: string): Promise<void> {
    if (!isBotMid(botMid)) return;
    const key = `${chatMid}:${botMid}`;
    if (!this.#knownMembers.has(key)) {
      const db = await this.#deps.db();
      const members = await db.getMembers(chatMid);
      if (!members.includes(botMid)) {
        await db.addMember(chatMid, botMid);
        this.#deps.emitChatUpdated(chatMid);
      }
      this.#knownMembers.add(key);
    }
    this.scheduleFetch(botMid, chatMid);
  }

  /**
   * NOTIFIED_ADD_BOT / NOTIFIED_REMOVE_BOT. Add records membership
   * and saves botDisplayName immediately (keeping any known icon;
   * updatedAt stays old so the background getSquareBot still runs
   * for the icon). Remove drops membership only; the contacts
   * profile is kept for history rendering / re-add.
   */
  async applyBotEvent(event: SquareBotEvent): Promise<void> {
    const db = await this.#deps.db();
    const key = `${event.squareChatMid}:${event.botMid}`;
    if (event.kind === "remove") {
      this.#knownMembers.delete(key);
      await db.removeMember(event.squareChatMid, event.botMid);
      return;
    }
    this.#knownMembers.add(key);
    await db.addMember(event.squareChatMid, event.botMid);
    const prev = await db.getContact(event.botMid);
    await db.putContact({
      mid: event.botMid,
      displayName: event.botDisplayName || prev?.displayName || "",
      statusMessage: prev?.statusMessage,
      pictureUrl: prev?.pictureUrl,
      isFriend: false,
      isBot: true,
      // Not a profile fetch: keep the old timestamp (0 when new) so
      // fetchBot's TTL gate does not skip the icon fetch.
      updatedAt: prev?.updatedAt ?? 0,
    });
    this.scheduleFetch(event.botMid, event.squareChatMid);
  }
}
