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
// which are folded into the same state. The state + syncToken are
// persisted so a restart resumes incrementally instead of
// re-bootstrapping.
//
// Real-server event shapes are unverified (no real account in
// development); payload fields are read defensively and unknown
// events are ignored.

import type * as LINETypes from "@evex-dev/linejs-types";
import type { SquareChatDto, SquareDto } from "../types";
import { messageToDto, squareChatToDto, squareToDto, toNumber } from "./dto";

export interface SquareSyncState {
  squares: Map<string, SquareDto>;
  chats: Map<string, SquareChatDto>;
  /** squareMid -> own squareMemberMid. */
  selfMember: Map<string, string>;
  syncToken?: string;
  /** True once a token-less bootstrap drain has completed. */
  bootstrapped: boolean;
}

export function createSquareSyncState(): SquareSyncState {
  return {
    squares: new Map(),
    chats: new Map(),
    selfMember: new Map(),
    bootstrapped: false,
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

function summarize(raw: LINETypes.Message | undefined, chatMid: string): { text?: string; at?: number } {
  if (!raw) return {};
  try {
    const dto = messageToDto(raw, { chatMid, e2eeState: "plain" });
    return {
      text: dto.text ?? (dto.kind === "sticker" ? "[スタンプ]" : `[${dto.kind}]`),
      at: dto.createdAt || undefined,
    };
  } catch {
    return { at: toNumber(raw.createdTime) };
  }
}

function upsertSquare(
  state: SquareSyncState,
  raw: LINETypes.Square | undefined,
  memberCount?: number,
): boolean {
  if (!raw?.mid) return false;
  const prev = state.squares.get(raw.mid);
  state.squares.set(raw.mid, {
    ...squareToDto(raw, memberCount ?? prev?.memberCount),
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
  const last = status?.lastMessage?.message
    ? summarize(status.lastMessage.message, raw.squareChatMid)
    : undefined;
  const dto = squareChatToDto(raw, status);
  state.chats.set(raw.squareChatMid, {
    ...prev,
    ...dto,
    // A status-less update (rename etc.) must not wipe unread/last.
    unreadCount: status?.otherStatus ? dto.unreadCount : (prev?.unreadCount ?? 0),
    lastMessageText: last?.text ?? prev?.lastMessageText,
    lastMessageAt: last?.at ?? prev?.lastMessageAt,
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

function removeSquare(state: SquareSyncState, squareMid: string | undefined): boolean {
  if (!squareMid || !state.squares.has(squareMid)) return false;
  state.squares.delete(squareMid);
  state.selfMember.delete(squareMid);
  for (const [mid, chat] of state.chats) {
    if (chat.squareMid === squareMid) state.chats.delete(mid);
  }
  return true;
}

/**
 * Fold one SquareEvent into the state. Returns true when the joined
 * Square/SquareChat lists changed (callers may emit chat-updated).
 * Message/read events update last-message/unread in place; the caller
 * still handles emitting message/read backend events separately.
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
        return state.chats.delete(p.chat.squareChatMid);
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
        return state.chats.delete(member.squareChatMid);
      }
      return false;
    }
    case "NOTIFIED_LEAVE_SQUARE_CHAT": {
      const p = payload.notifiedLeaveSquareChat;
      if (!p?.squareChatMid) return false;
      const chat = state.chats.get(p.squareChatMid);
      const self = chat ? state.selfMember.get(chat.squareMid) : undefined;
      if (self && p.squareMemberMid === self) return state.chats.delete(p.squareChatMid);
      return false;
    }
    case "NOTIFIED_DELETE_SQUARE_CHAT":
    case "NOTIFICATION_SQUARE_CHAT_DELETE": {
      const mid =
        payload.notifiedDeleteSquareChat?.squareChat?.squareChatMid ??
        payload.notificationSquareChatDelete?.squareChatMid;
      return mid ? state.chats.delete(mid) : false;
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
      const last = summarize(raw, chatMid);
      if (last.at !== undefined && (chat.lastMessageAt ?? 0) <= last.at) {
        chat.lastMessageText = last.text;
        chat.lastMessageAt = last.at;
      }
      const notif = payload.notificationMessage;
      if (notif && typeof notif.unreadCount === "number") {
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
}

export function serializeSquareSync(state: SquareSyncState): PersistedSquareSync {
  return {
    v: 1,
    syncToken: state.syncToken,
    squares: [...state.squares.values()],
    chats: [...state.chats.values()],
    selfMember: [...state.selfMember.entries()],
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
  state.syncToken = typeof data.syncToken === "string" ? data.syncToken : undefined;
  // A persisted state came from a completed bootstrap; resume from the
  // saved cursor. If the cursor is gone, the caller re-bootstraps.
  state.bootstrapped = Boolean(state.syncToken);
  return state;
}
