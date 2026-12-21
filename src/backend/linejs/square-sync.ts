// Square membership state reconstructed from fetchMyEvents.
//
// getJoinedSquareChats does not work against the real server (user
// measurement, 2026-12-20), so joined Squares / SquareChats are built
// by folding the fetchMyEvents event stream instead -- the same
// approach linejs' own Client.fetchJoinedSquareChats uses (it reads
// notifiedCreateSquareChatMember out of a token-less fetchMyEvents).
//
// Bootstrap: fetchMyEvents without a syncToken returns the create
// events for everything joined (notifiedCreateSquareMember /
// notifiedCreateSquareChatMember, each carrying the Square/SquareChat
// plus its status). After that, the syncToken cursor yields
// incremental events (updates, leave/delete, messages, read receipts)
// which are folded into the same state. The state is persisted in the
// cache DB (squares / squareChats stores + meta.squareSyncToken /
// meta.squareSelfMember, see db.ts) so a restart resumes from the
// syncToken with differential fetchMyEvents only; the token-less
// bootstrap runs once, when the DB has no Square state. The old KV
// serialization below is kept only to migrate pre-DB persisted state.
//
// Real-server event shapes are unverified (no real account in
// development); payload fields are read defensively and unknown
// events are ignored.

import type * as LINETypes from "@evex-dev/linejs-types";
import {
  messageSummaryText,
  normalizeTimestampMs,
  updateChatWithMessage,
  type MessageDto,
  type SquareChatDto,
  type SquareDto,
} from "../types";
import { messageToDto, squareChatToDto, squareToDto } from "./dto";

export interface SquareSyncState {
  squares: Map<string, SquareDto>;
  chats: Map<string, SquareChatDto>;
  /** squareMid -> own squareMemberMid. */
  selfMember: Map<string, string>;
  syncToken?: string;
  /** True once a token-less bootstrap drain has completed. */
  bootstrapped: boolean;
  /**
   * Mids (Square or SquareChat) whose icon was already backfilled via
   * a single getSquare/getSquareChat fetch and came back without a
   * hash (genuinely no icon). Persisted so a hash-less Square is not
   * refetched on every launch; an update event carrying a hash still
   * fills pictureUrl afterwards.
   */
  iconBackfillAttempted: Set<string>;
}

export function createSquareSyncState(): SquareSyncState {
  return {
    squares: new Map(),
    chats: new Map(),
    selfMember: new Map(),
    bootstrapped: false,
    iconBackfillAttempted: new Set(),
  };
}

const EVENT_TYPE_BY_NUMBER: Record<number, string> = {
  0: "RECEIVE_MESSAGE",
  1: "SEND_MESSAGE",
  2: "NOTIFIED_JOIN_SQUARE_CHAT",
  3: "NOTIFIED_INVITE_INTO_SQUARE_CHAT",
  4: "NOTIFIED_LEAVE_SQUARE_CHAT",
  5: "NOTIFIED_DESTROY_MESSAGE",
  6: "NOTIFIED_MARK_AS_READ",
  7: "NOTIFIED_UPDATE_SQUARE_MEMBER_PROFILE",
  8: "NOTIFIED_UPDATE_SQUARE",
  9: "NOTIFIED_UPDATE_SQUARE_STATUS",
  10: "NOTIFIED_UPDATE_SQUARE_AUTHORITY",
  11: "NOTIFIED_UPDATE_SQUARE_MEMBER",
  12: "NOTIFIED_UPDATE_SQUARE_CHAT",
  13: "NOTIFIED_UPDATE_SQUARE_CHAT_STATUS",
  14: "NOTIFIED_UPDATE_SQUARE_CHAT_MEMBER",
  15: "NOTIFIED_CREATE_SQUARE_MEMBER",
  16: "NOTIFIED_CREATE_SQUARE_CHAT_MEMBER",
  17: "NOTIFIED_UPDATE_SQUARE_MEMBER_RELATION",
  18: "NOTIFIED_SHUTDOWN_SQUARE",
  19: "NOTIFIED_KICKOUT_FROM_SQUARE",
  20: "NOTIFIED_DELETE_SQUARE_CHAT",
  26: "NOTIFICATION_KICKED_OUT",
  27: "NOTIFICATION_SQUARE_DELETE",
  28: "NOTIFICATION_SQUARE_CHAT_DELETE",
  29: "NOTIFICATION_MESSAGE",
  30: "NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_NAME",
  33: "NOTIFIED_ADD_BOT",
  34: "NOTIFIED_REMOVE_BOT",
  37: "NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT",
  41: "MUTATE_MESSAGE",
};

export function squareEventTypeName(type: LINETypes.SquareEvent["type"]): string {
  return typeof type === "number" ? (EVENT_TYPE_BY_NUMBER[type] ?? String(type)) : String(type);
}

function isJoinedState(state: unknown): boolean {
  // SquareMembershipState: 2 JOINED, 4 LEFT. SquareChatMembershipState:
  // 1 JOINED, 2 LEFT. Only an explicit LEFT removes membership.
  return state !== 4 && state !== "LEFT";
}

function isChatJoinedState(state: unknown): boolean {
  return state !== 2 && state !== "LEFT" && state !== 4 && state !== "JOIN_RESERVATION_EXPIRED";
}

/** The actual last-message object (DTO), held on the SquareChatDto. */
function lastMessageDto(
  raw: LINETypes.Message | undefined,
  chatMid: string,
): MessageDto | undefined {
  if (!raw) return undefined;
  try {
    return messageToDto(raw, { chatMid, e2eeState: "plain" });
  } catch {
    return undefined;
  }
}

function upsertSquare(
  state: SquareSyncState,
  raw: LINETypes.Square | undefined,
  memberCount?: number,
): boolean {
  if (!raw?.mid) return false;
  const prev = state.squares.get(raw.mid);
  const dto = squareToDto(raw, memberCount ?? prev?.memberCount);
  state.squares.set(raw.mid, {
    ...dto,
    // An event whose Square carries no profileImageObsHash (slim
    // payload / hash-less update) must not wipe an icon already
    // known from an earlier event or a getSquare backfill.
    pictureUrl: dto.pictureUrl ?? prev?.pictureUrl,
    name: dto.name || prev?.name || "",
  });
  return true;
}

function upsertChat(
  state: SquareSyncState,
  raw: LINETypes.SquareChat | undefined,
  status?: LINETypes.SquareChatStatus,
): boolean {
  if (!raw?.squareChatMid) return false;
  const prev = state.chats.get(raw.squareChatMid);
  const last = lastMessageDto(status?.lastMessage?.message, raw.squareChatMid);
  const dto = squareChatToDto(raw, status, last);
  state.chats.set(raw.squareChatMid, {
    ...prev,
    ...dto,
    // Same as upsertSquare: a hash-less chatImageObsHash in an update
    // event must not wipe a known icon; a name-less payload neither.
    pictureUrl: dto.pictureUrl ?? prev?.pictureUrl,
    name: dto.name || prev?.name || "",
    squareMid: dto.squareMid || prev?.squareMid || "",
    // A status-less update (rename etc.) must not wipe unread/last.
    unreadCount: status?.otherStatus ? dto.unreadCount : (prev?.unreadCount ?? 0),
    lastMessage: last ?? prev?.lastMessage,
    lastMessageText: last ? messageSummaryText(last) : prev?.lastMessageText,
    lastMessageAt: last
      ? normalizeTimestampMs(last.createdAt) || undefined
      : prev?.lastMessageAt,
  });
  return true;
}

function ensureChat(state: SquareSyncState, chatMid: string, squareMid?: string): SquareChatDto {
  let chat = state.chats.get(chatMid);
  if (!chat) {
    chat = { mid: chatMid, squareMid: squareMid ?? "", name: "", unreadCount: 0 };
    state.chats.set(chatMid, chat);
  } else if (squareMid && !chat.squareMid) {
    chat.squareMid = squareMid;
  }
  return chat;
}

function removeChat(state: SquareSyncState, chatMid: string): boolean {
  state.iconBackfillAttempted.delete(chatMid);
  return state.chats.delete(chatMid);
}

function removeSquare(state: SquareSyncState, squareMid: string | undefined): boolean {
  if (!squareMid || !state.squares.has(squareMid)) return false;
  state.squares.delete(squareMid);
  state.selfMember.delete(squareMid);
  state.iconBackfillAttempted.delete(squareMid);
  for (const [mid, chat] of state.chats) {
    if (chat.squareMid === squareMid) removeChat(state, mid);
  }
  return true;
}

// ------------------------------------------------------- icon backfill --

/**
 * Joined Squares/SquareChats with no icon yet and no backfill attempt
 * recorded. This is the state a pre-icon persisted sync (resumed from
 * its syncToken, so create events never replay), a hash-less create
 * event, or a chat first seen through a message event leaves behind:
 * without a single-object fetch the icon stays unset forever.
 */
export function missingSquareIcons(state: SquareSyncState): {
  squares: string[];
  chats: string[];
} {
  return {
    squares: [...state.squares.values()]
      .filter((sq) => !sq.pictureUrl && !state.iconBackfillAttempted.has(sq.mid))
      .map((sq) => sq.mid),
    chats: [...state.chats.values()]
      .filter((chat) => !chat.pictureUrl && !state.iconBackfillAttempted.has(chat.mid))
      .map((chat) => chat.mid),
  };
}

/**
 * Fold a getSquare response into an existing entry and record the
 * attempt (also when the hash is empty: no icon is a valid answer).
 * Never resurrects a Square that left the joined set meanwhile.
 */
export function applyFetchedSquare(
  state: SquareSyncState,
  raw: LINETypes.Square | undefined,
  memberCount?: number,
): boolean {
  if (!raw?.mid || !state.squares.has(raw.mid)) return false;
  state.iconBackfillAttempted.add(raw.mid);
  return upsertSquare(state, raw, memberCount);
}

/** getSquareChat counterpart of applyFetchedSquare. */
export function applyFetchedSquareChat(
  state: SquareSyncState,
  raw: LINETypes.SquareChat | undefined,
): boolean {
  if (!raw?.squareChatMid || !state.chats.has(raw.squareChatMid)) return false;
  state.iconBackfillAttempted.add(raw.squareChatMid);
  return upsertChat(state, raw);
}

/**
 * Fold a just-joined/created Square (joinSquare/createSquare
 * response) into the joined set, creating the entry when absent.
 * Unlike applyFetchedSquare this may add: the response itself is
 * proof of membership.
 */
export function upsertJoinedSquare(
  state: SquareSyncState,
  raw: LINETypes.Square | undefined,
  memberCount?: number,
): boolean {
  if (!raw?.mid) return false;
  return upsertSquare(state, raw, memberCount);
}

/** SquareChat counterpart of upsertJoinedSquare. */
export function upsertJoinedSquareChat(
  state: SquareSyncState,
  raw: LINETypes.SquareChat | undefined,
): boolean {
  if (!raw?.squareChatMid) return false;
  return upsertChat(state, raw);
}

/** Square bot membership change carried by NOTIFIED_ADD_BOT (33) /
 * NOTIFIED_REMOVE_BOT (34). squareMember is the operator; the bot
 * itself is only botMid + botDisplayName (icon needs getSquareBot). */
export interface SquareBotEvent {
  kind: "add" | "remove";
  squareChatMid: string;
  botMid: string;
  botDisplayName?: string;
}

/** Extract the bot add/remove payload, or null for other events. */
export function squareBotEventOf(event: LINETypes.SquareEvent): SquareBotEvent | null {
  const type = squareEventTypeName(event.type);
  if (type !== "NOTIFIED_ADD_BOT" && type !== "NOTIFIED_REMOVE_BOT") return null;
  const payload = event.payload ?? ({} as LINETypes.SquareEvent["payload"]);
  const p =
    type === "NOTIFIED_ADD_BOT" ? payload.notifiedAddBot : payload.notifiedRemoveBot;
  if (!p?.squareChatMid || !p.botMid) return null;
  return {
    kind: type === "NOTIFIED_ADD_BOT" ? "add" : "remove",
    squareChatMid: p.squareChatMid,
    botMid: p.botMid,
    botDisplayName: p.botDisplayName || undefined,
  };
}

/**
 * Fold one SquareEvent into the state. Returns true when the joined
 * Square/SquareChat lists changed (callers may emit chat-updated).
 * Message/read events update last-message/unread in place; the caller
 * still handles emitting message/read backend events separately.
 * Bot add/remove (33/34) carries no Square/SquareChat state: it
 * returns true so callers notice the membership change, and the
 * caller applies the members/contacts side via squareBotEventOf()
 * (see square-bot.ts).
 */
export function applySquareEvent(state: SquareSyncState, event: LINETypes.SquareEvent): boolean {
  const type = squareEventTypeName(event.type);
  const payload = event.payload ?? ({} as LINETypes.SquareEvent["payload"]);
  switch (type) {
    case "NOTIFIED_CREATE_SQUARE_MEMBER": {
      const p = payload.notifiedCreateSquareMember;
      if (!p?.square) return false;
      if (!isJoinedState(p.squareMember?.membershipState)) {
        return removeSquare(state, p.square.mid);
      }
      let changed = upsertSquare(state, p.square, p.squareStatus?.memberCount);
      if (p.squareMember?.squareMemberMid) {
        state.selfMember.set(p.square.mid, p.squareMember.squareMemberMid);
        changed = true;
      }
      return changed;
    }
    case "NOTIFIED_CREATE_SQUARE_CHAT_MEMBER": {
      const p = payload.notifiedCreateSquareChatMember;
      if (!p?.chat) return false;
      if (!isChatJoinedState(p.chatMember?.membershipState)) {
        return removeChat(state, p.chat.squareChatMid);
      }
      return upsertChat(state, p.chat, p.chatStatus);
    }
    case "NOTIFIED_UPDATE_SQUARE": {
      const p = payload.notifiedUpdateSquare;
      return upsertSquare(state, p?.square);
    }
    case "NOTIFIED_UPDATE_SQUARE_STATUS": {
      const p = payload.notifiedUpdateSquareStatus;
      const prev = p?.squareMid ? state.squares.get(p.squareMid) : undefined;
      if (!prev || !p?.squareStatus) return false;
      prev.memberCount = p.squareStatus.memberCount ?? prev.memberCount;
      return true;
    }
    case "NOTIFIED_UPDATE_SQUARE_MEMBER": {
      // Own membership state change (e.g. LEFT) removes the Square.
      const p = payload.notifiedUpdateSquareMember;
      if (!p?.squareMid || !p.squareMember) return false;
      const self = state.selfMember.get(p.squareMid);
      if (self && p.squareMember.squareMemberMid === self && !isJoinedState(p.squareMember.membershipState)) {
        return removeSquare(state, p.squareMid);
      }
      return false;
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT": {
      const p = payload.notifiedUpdateSquareChat;
      return upsertChat(state, p?.squareChat);
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_NAME": {
      const p = payload.notifiedUpdateSquareChatProfileName as
        | { squareChatMid?: string; name?: string }
        | undefined;
      const chat = p?.squareChatMid ? state.chats.get(p.squareChatMid) : undefined;
      if (!chat || !p?.name) return false;
      chat.name = p.name;
      return true;
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT_STATUS": {
      const p = payload.notifiedUpdateSquareChatStatus;
      if (!p?.squareChatMid || !p.statusWithoutMessage) return false;
      const chat = ensureChat(state, p.squareChatMid);
      chat.unreadCount = p.statusWithoutMessage.unreadMessageCount ?? chat.unreadCount;
      return true;
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT_MEMBER": {
      const p = payload.notifiedUpdateSquareChatMember as
        | { squareChatMember?: { squareChatMid?: string; membershipState?: unknown } }
        | undefined;
      const member = p?.squareChatMember;
      if (member?.squareChatMid && !isChatJoinedState(member.membershipState)) {
        return removeChat(state, member.squareChatMid);
      }
      return false;
    }
    case "NOTIFIED_LEAVE_SQUARE_CHAT": {
      const p = payload.notifiedLeaveSquareChat;
      if (!p?.squareChatMid) return false;
      const chat = state.chats.get(p.squareChatMid);
      const self = chat ? state.selfMember.get(chat.squareMid) : undefined;
      if (self && p.squareMemberMid === self) return removeChat(state, p.squareChatMid);
      return false;
    }
    case "NOTIFIED_DELETE_SQUARE_CHAT":
    case "NOTIFICATION_SQUARE_CHAT_DELETE": {
      const mid =
        payload.notifiedDeleteSquareChat?.squareChat?.squareChatMid ??
        payload.notificationSquareChatDelete?.squareChatMid;
      return mid ? removeChat(state, mid) : false;
    }
    case "NOTIFIED_SHUTDOWN_SQUARE":
    case "NOTIFICATION_SQUARE_DELETE": {
      const mid =
        payload.notifiedShutdownSquare?.square?.mid ??
        payload.notificationSquareDelete?.squareMid;
      return removeSquare(state, mid);
    }
    case "NOTIFIED_KICKOUT_FROM_SQUARE":
    case "NOTIFICATION_KICKED_OUT": {
      const p = payload.notifiedKickoutFromSquare;
      const chat = p?.squareChatMid ? state.chats.get(p.squareChatMid) : undefined;
      const self = chat ? state.selfMember.get(chat.squareMid) : undefined;
      if (self && (p?.kickees ?? []).some((k: LINETypes.SquareMember) => k.squareMemberMid === self)) {
        return removeSquare(state, chat?.squareMid);
      }
      const squareMid = payload.notificationKickedOut?.squareMid;
      return squareMid ? removeSquare(state, squareMid) : false;
    }
    case "RECEIVE_MESSAGE":
    case "SEND_MESSAGE":
    case "NOTIFICATION_MESSAGE": {
      const p =
        payload.receiveMessage ?? payload.sendMessage ?? payload.notificationMessage;
      const raw = p?.squareMessage?.message;
      const chatMid = p?.squareChatMid ?? raw?.to;
      if (!chatMid || !raw) return false;
      const squareMid = payload.receiveMessage?.squareMid;
      const chat = ensureChat(state, chatMid, squareMid);
      const last = lastMessageDto(raw, chatMid);
      if (last) {
        // Replace the held last-message object with the event's.
        Object.assign(chat, updateChatWithMessage(chat, last));
      }
      const notif = payload.notificationMessage;
      if (notif && typeof notif.unreadCount === "number") {
        // Absolute server count, folded for bootstrap/drain. For live
        // events the backend overwrites this with the DB's idempotent
        // relative increment (db.applyMessageEvent) so the absolute
        // value and a relative +1 never stack into a double count.
        chat.unreadCount = notif.unreadCount;
      }
      return true;
    }
    case "NOTIFIED_MARK_AS_READ": {
      const p = payload.notifiedMarkAsRead;
      if (!p?.squareChatMid) return false;
      const chat = state.chats.get(p.squareChatMid);
      const self = chat ? state.selfMember.get(chat.squareMid) : undefined;
      if (chat && self && p.sMemberMid === self && chat.unreadCount !== 0) {
        chat.unreadCount = 0;
        return true;
      }
      return false;
    }
    case "NOTIFIED_ADD_BOT":
    case "NOTIFIED_REMOVE_BOT":
      // No Square/SquareChat fold state; membership side is the
      // caller's (squareBotEventOf + square-bot.ts).
      return squareBotEventOf(event) !== null;
    default:
      return false;
  }
}

// ------------------------------------------------------------ persistence --

export interface PersistedSquareSync {
  v: 1;
  syncToken?: string;
  squares: SquareDto[];
  chats: SquareChatDto[];
  selfMember: [string, string][];
  /** Optional: absent in states persisted before icon backfill. */
  iconBackfillAttempted?: string[];
}

export function serializeSquareSync(state: SquareSyncState): PersistedSquareSync {
  return {
    v: 1,
    syncToken: state.syncToken,
    squares: [...state.squares.values()],
    chats: [...state.chats.values()],
    selfMember: [...state.selfMember.entries()],
    iconBackfillAttempted: [...state.iconBackfillAttempted],
  };
}

export function restoreSquareSync(raw: unknown): SquareSyncState | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Partial<PersistedSquareSync>;
  if (data.v !== 1 || !Array.isArray(data.squares) || !Array.isArray(data.chats)) return null;
  const state = createSquareSyncState();
  for (const sq of data.squares) if (sq?.mid) state.squares.set(sq.mid, sq);
  for (const chat of data.chats) if (chat?.mid) state.chats.set(chat.mid, chat);
  for (const [k, v] of data.selfMember ?? []) state.selfMember.set(k, v);
  for (const mid of data.iconBackfillAttempted ?? []) {
    if (typeof mid === "string") state.iconBackfillAttempted.add(mid);
  }
  state.syncToken = typeof data.syncToken === "string" ? data.syncToken : undefined;
  // A persisted state came from a completed bootstrap; resume from the
  // saved cursor. If the cursor is gone, the caller re-bootstraps.
  state.bootstrapped = Boolean(state.syncToken);
  return state;
}

/**
 * Rebuild the in-memory folding state from cache-DB records
 * (squares / squareChats stores + meta). Record-only fields
 * (lastSyncToken / readUp / memberCount) stay in the DB; the state
 * carries the DTO projection the fold logic works on.
 */
export function squareSyncStateFromRecords(input: {
  squares: (SquareDto & { iconBackfillAttempted?: boolean })[];
  chats: (SquareChatDto & { iconBackfillAttempted?: boolean })[];
  selfMember: [string, string][];
  syncToken?: string;
}): SquareSyncState {
  const state = createSquareSyncState();
  for (const sq of input.squares) {
    const { iconBackfillAttempted, ...dto } = sq as SquareDto & {
      iconBackfillAttempted?: boolean;
      updatedAt?: number;
    };
    delete (dto as { updatedAt?: number }).updatedAt;
    state.squares.set(sq.mid, dto);
    if (iconBackfillAttempted) state.iconBackfillAttempted.add(sq.mid);
  }
  for (const chat of input.chats) {
    const { iconBackfillAttempted, ...dto } = chat as SquareChatDto & {
      iconBackfillAttempted?: boolean;
      updatedAt?: number;
      memberCount?: number;
      lastSyncToken?: string;
      readUp?: string;
    };
    delete (dto as { updatedAt?: number }).updatedAt;
    delete (dto as { memberCount?: number }).memberCount;
    delete (dto as { lastSyncToken?: string }).lastSyncToken;
    delete (dto as { readUp?: string }).readUp;
    state.chats.set(chat.mid, dto);
    if (iconBackfillAttempted) state.iconBackfillAttempted.add(chat.mid);
  }
  for (const [k, v] of input.selfMember) state.selfMember.set(k, v);
  state.syncToken = input.syncToken;
  state.bootstrapped = Boolean(input.syncToken);
  return state;
}
