// Raw linejs types -> LineBackend DTOs. E2EE decryption itself is linejs'
// job (base.e2ee.decryptE2EEMessage); this module only maps the decrypted
// (or failed) result onto MessageDto, never exposing chunks/keys.

import type * as LINETypes from "@evex-dev/linejs-types";
import {
  messageSummaryText,
  normalizeTimestampMs,
  type AnnouncementDto,
  type ChatDto,
  type MessageDto,
  type MessageKind,
  type ProfileDto,
  type SquareChatDto,
  type SquareDto,
  type TextDecoration,
  type UserDto,
} from "../types";

export const toNumber = (
  value: number | bigint | string | undefined | null,
): number | undefined => {
  if (value === undefined || value === null) return undefined;
  // Thrift Int64 may surface as bigint or (after JSON round-trips) as a
  // numeric string; both must convert instead of becoming undefined,
  // which previously zeroed lastMessageAt and unsorted the chat list.
  const num =
    typeof value === "bigint" ? Number(value)
    : typeof value === "string" ? (value.trim() === "" ? NaN : Number(value))
    : value;
  return Number.isFinite(num) ? num : undefined;
};

/** picturePath values look like "/0h..."; served from the profile CDN. */
export function pictureUrl(picturePath: string | undefined | null): string | undefined {
  if (!picturePath) return undefined;
  if (/^https?:\/\//.test(picturePath)) return picturePath;
  return `https://profile.line-scdn.net${picturePath.startsWith("/") ? "" : "/"}${picturePath}`;
}

export function profileToDto(profile: LINETypes.Profile): ProfileDto {
  return {
    mid: profile.mid,
    displayName: profile.displayName ?? "",
    statusMessage: profile.statusMessage || undefined,
    pictureUrl: pictureUrl(profile.picturePath) ?? (profile.thumbnailUrl || undefined),
  };
}

export function contactToUserDto(contact: LINETypes.Contact, isFriend: boolean): UserDto {
  return {
    mid: contact.mid,
    displayName: contact.displayNameOverridden || contact.displayName || "",
    statusMessage: contact.statusMessage || undefined,
    pictureUrl: pictureUrl(contact.picturePath) ?? (contact.thumbnailUrl || undefined),
    isFriend,
    // ContactType.PROMOTION_BOT = 8; the thrift rename layer
    // normally maps it to the name, numeric form kept for safety.
    // Explicit false = known non-official (undefined = unknown,
    // e.g. a DB record from before this field existed).
    isOfficial: contact.type === "PROMOTION_BOT" || contact.type === 8,
  };
}

export function contactV3ToUserDto(raw: LINETypes.GetContactV3Response, isFriend: boolean): UserDto {
  const detail = raw.targetProfileDetail;
  return {
    mid: raw.targetUserMid,
    displayName: detail?.profileName ?? "",
    statusMessage: detail?.statusMessage?.content || undefined,
    pictureUrl: pictureUrl(detail?.picturePath),
    isFriend,
    // userType (LN0_X0) BOT = 2, same numeric-form note as above.
    isOfficial: raw.userType === "BOT" || raw.userType === 2,
  };
}

export function chatTypeOf(mid: string): ChatDto["type"] {
  if (mid.startsWith("c")) return "group";
  if (mid.startsWith("r")) return "room";
  return "user";
}

const CONTENT_KIND: Record<string, MessageKind> = {
  NONE: "text",
  IMAGE: "image",
  VIDEO: "video",
  AUDIO: "audio",
  CALL: "call",
  STICKER: "sticker",
  CONTACT: "contact",
  FILE: "file",
  LOCATION: "location",
  RICH: "rich",
  FLEX: "flex",
  CHATEVENT: "system",
  POSTNOTIFICATION: "system",
  PRESENCE: "system",
};

const CONTENT_KIND_BY_NUMBER: Record<number, MessageKind> = {
  0: "text",
  1: "image",
  2: "video",
  3: "audio",
  6: "call",
  7: "sticker",
  13: "contact",
  14: "file",
  15: "location",
  16: "system",
  17: "rich",
  22: "flex",
  18: "system",
};

export function messageKind(contentType: LINETypes.ContentType): MessageKind {
  if (typeof contentType === "number") return CONTENT_KIND_BY_NUMBER[contentType] ?? "unknown";
  return CONTENT_KIND[contentType] ?? "unknown";
}

export function stickerImageUrl(stickerId: string): string {
  return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerId}/android/sticker.png`;
}

export function stickerAnimationUrl(stickerId: string): string {
  return `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerId}/android/sticker_animation.png`;
}

/** LINE reaction type <-> the emoji the UI uses. */
export const REACTION_EMOJI: Record<string, string> = {
  NICE: "👍",
  LOVE: "❤️",
  FUN: "😂",
  AMAZING: "🙏",
  SAD: "😢",
  OMG: "😮",
};

export const EMOJI_REACTION: Record<string, LINETypes.MessageReactionType> = {
  "👍": "NICE",
  "❤️": "LOVE",
  "❤": "LOVE",
  "😂": "FUN",
  "🙏": "AMAZING",
  "😢": "SAD",
  "😮": "OMG",
};

export interface MessageDtoOptions {
  chatMid: string;
  e2eeState: MessageDto["e2eeState"];
  unsent?: boolean;
  /** Own mids (profile + squareMemberMid) for self-mention marking. */
  selfMids?: string[];
}

/**
 * Interpret contentMetadata MENTION / REPLACE the way linejs'
 * TalkMessage.getTextDecorations() does, but defensively: malformed
 * JSON, out-of-range or overlapping spans are dropped instead of
 * throwing, so one bad message cannot break the room.
 */
export function textDecorations(
  text: string,
  metadata: Record<string, string>,
  selfMids: string[] = [],
): TextDecoration[] | undefined {
  interface Span { start: number; end: number; deco: Omit<TextDecoration, "text"> }
  const spans: Span[] = [];
  try {
    const mention = metadata.MENTION ? JSON.parse(metadata.MENTION) : undefined;
    for (const e of mention?.MENTIONEES ?? []) {
      const start = parseInt(e.S, 10);
      const end = parseInt(e.E, 10);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      spans.push({
        start,
        end,
        deco: {
          mention: e.M
            ? { mid: String(e.M), self: selfMids.includes(String(e.M)) }
            : { all: Boolean(e.A), self: Boolean(e.A) },
        },
      });
    }
  } catch { /* malformed MENTION: plain text */ }
  try {
    const replace = metadata.REPLACE ? JSON.parse(metadata.REPLACE) : undefined;
    for (const e of replace?.sticon?.resources ?? []) {
      if (typeof e.S !== "number" || typeof e.E !== "number" || !e.productId || !e.sticonId) continue;
      spans.push({
        start: e.S,
        end: e.E,
        deco: {
          emoji: {
            productId: String(e.productId),
            sticonId: String(e.sticonId),
            url: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${e.productId}/android/${e.sticonId}.png`,
          },
        },
      });
    }
  } catch { /* malformed REPLACE: plain text */ }
  if (!spans.length) return undefined;
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const out: TextDecoration[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor || span.start < 0 || span.end > text.length || span.end <= span.start) continue;
    if (span.start > cursor) out.push({ text: text.slice(cursor, span.start) });
    out.push({ text: text.slice(span.start, span.end), ...span.deco });
    cursor = span.end;
  }
  if (!out.length) return undefined;
  if (cursor < text.length) out.push({ text: text.slice(cursor) });
  return out;
}

/** Build MENTION / REPLACE contentMetadata for sending (linejs format). */
export function buildDecorationMetadata(
  text: string,
  mentions: { mid: string; name: string }[] = [],
  lineEmojis: { productId: string; sticonId: string }[] = [],
): Record<string, string> {
  const metadata: Record<string, string> = {};
  if (mentions.length) {
    const mentionees: { S: string; E: string; M: string }[] = [];
    let searchFrom = 0;
    for (const mention of mentions) {
      const token = `@${mention.name}`;
      const start = text.indexOf(token, searchFrom);
      if (start < 0) continue;
      mentionees.push({ S: String(start), E: String(start + token.length), M: mention.mid });
      searchFrom = start + token.length;
    }
    if (mentionees.length) metadata.MENTION = JSON.stringify({ MENTIONEES: mentionees });
  }
  if (lineEmojis.length) {
    const resources: Record<string, unknown>[] = [];
    let searchFrom = 0;
    for (const emoji of lineEmojis) {
      const start = text.indexOf("(emoji)", searchFrom);
      if (start < 0) break;
      resources.push({
        S: start,
        E: start + "(emoji)".length,
        productId: emoji.productId,
        sticonId: emoji.sticonId,
        version: 1,
        resourceType: "STATIC",
      });
      searchFrom = start + "(emoji)".length;
    }
    if (resources.length) {
      metadata.REPLACE = JSON.stringify({ sticon: { resources } });
      metadata.STICON_OWNERSHIP = JSON.stringify([...new Set(lineEmojis.map((e) => e.productId))]);
    }
  }
  return metadata;
}

/**
 * Note share detection: contentType POSTNOTIFICATION (16) whose
 * contentMetadata carries note evidence (serviceType SN/NOTE/NT or
 * a postId). Real Square note share (2026-12-22): serviceType "SN",
 * postEndUrl "line://square/post?squareMid=...&postId=...&
 * sourceType=TALKROOM_HOME", metadata.text is the note preview and
 * the message text is a "{{...}}" placeholder. Album shares share
 * the contentType (serviceType AB + albumId) and stay system
 * messages for now; note metadata may also carry cafeId, so
 * cafeId alone is not album evidence (vyline mappers.ts
 * parsePostNotification). Returns the note target, or null when
 * this is not a note share.
 */
export function noteShareOf(
  contentType: LINETypes.ContentType,
  metadata: Record<string, string>,
): { homeId?: string; postId?: string } | null {
  if (contentType !== "POSTNOTIFICATION" && contentType !== 16) return null;
  const serviceType = String(metadata.serviceType ?? metadata.SERVICE_TYPE ?? "").toUpperCase();
  let params: URLSearchParams | null = null;
  const postEndUrl = metadata.postEndUrl ?? metadata.POST_END_URL;
  if (postEndUrl) {
    try { params = new URL(postEndUrl, "https://line.me").searchParams; }
    catch { params = null; }
  }
  const postId = metadata.postId ?? metadata.POST_ID ?? metadata.noteId
    ?? metadata.NOTE_ID ?? params?.get("postId") ?? undefined;
  if (!postId && serviceType !== "NOTE" && serviceType !== "NT" && serviceType !== "SN") return null;
  const homeId = metadata.chatId ?? metadata.homeId ?? metadata.HOME_ID
    ?? params?.get("homeId") ?? params?.get("squareMid") ?? params?.get("chatId") ?? undefined;
  return { homeId: homeId || undefined, postId: postId || undefined };
}

export function messageToDto(raw: LINETypes.Message, options: MessageDtoOptions): MessageDto {
  const metadata = raw.contentMetadata ?? {};
  const note = noteShareOf(raw.contentType, metadata);
  const kind = note ? "note" : messageKind(raw.contentType);
  const dto: MessageDto = {
    id: String(raw.id),
    chatMid: options.chatMid,
    fromMid: raw.from ?? "",
    kind,
    // createdTime is the message object's own timestamp; normalize
    // unit/type (bigint ms / seconds / numeric string) to epoch ms.
    createdAt:
      normalizeTimestampMs(raw.createdTime) ||
      normalizeTimestampMs(raw.deliveredTime),
    e2eeState: options.e2eeState,
  };
  // Talk history marks unsent messages with
  // contentMetadata.UNSENT="true" (real-device confirmed
  // 2026-12-21); Square uses SquareMessage.state=UNSENT instead
  // (options.unsent). Either way the body, when present, is kept.
  if (options.unsent || metadata.UNSENT === "true") dto.unsent = true;
  if (note) dto.note = note;
  if (raw.text) dto.text = raw.text;
  // Note share: metadata.text is the preview; raw.text is a
  // "{{...}}" placeholder, never shown.
  if (note) {
    if (metadata.text) dto.text = metadata.text;
    else if (dto.text && /^\{\{.*\}\}$/.test(dto.text.trim())) delete dto.text;
  }
  if (kind === "location" && raw.location) {
    const loc = raw.location as { title?: string; address?: string };
    dto.text = dto.text ?? loc.title ?? loc.address;
  }
  if (kind === "contact") {
    // CONTACT metadata: mid + displayName (LINE contact) or
    // vCard + displayName (phone-book contact), exclusive. Keep
    // mid/vCard in the DTO (the tap target / popup body); text
    // mirrors displayName for summary/quote/search compatibility.
    dto.contact = {
      mid: metadata.mid || undefined,
      displayName: metadata.displayName ?? dto.text ?? "",
      vCard: metadata.vCard || undefined,
    };
    dto.text = dto.text ?? (metadata.displayName || undefined);
  }
  if (kind === "rich") {
    // RICH metadata: DOWNLOAD_URL / MARKUP_JSON / ALT_TEXT /
    // SPEC_REV. MARKUP_JSON is sender JSON: parse defensively, a
    // failure leaves markup undefined (UI falls back to ALT_TEXT).
    let markup: unknown;
    const markupJson = (metadata as Record<string, unknown>).MARKUP_JSON;
    try {
      markup = typeof markupJson === "string" ? JSON.parse(markupJson) : markupJson;
    } catch {
      markup = undefined;
    }
    dto.rich = {
      altText: metadata.ALT_TEXT ?? raw.text ?? "",
      downloadUrl: metadata.DOWNLOAD_URL || undefined,
      markup,
    };
    if (!dto.text && dto.rich.altText) dto.text = dto.rich.altText;
  }
  if (kind === "sticker" && metadata.STKID) {
    dto.sticker = {
      packageId: metadata.STKPKGID ?? "",
      stickerId: metadata.STKID,
      imageUrl: stickerImageUrl(metadata.STKID),
      ...(metadata.STKOPT === "A" ? { animationUrl: stickerAnimationUrl(metadata.STKID) } : {}),
    };
  }
  if (kind === "sticker" && !dto.sticker && metadata.CSSTKID) {
    // Combination sticker (スタンプアレンジ): contentType=STICKER
    // with contentMetadata {CSSTKID: created id} only -- no
    // STKID/STKPKGID/STKVER. No display-image URL form is known
    // for the created id, so imageUrl stays "" (unverified).
    dto.sticker = {
      packageId: "",
      stickerId: "",
      imageUrl: "",
      combinationId: metadata.CSSTKID,
    };
  }
  if (kind === "image" || kind === "video" || kind === "audio" || kind === "file") {
    const size = metadata.FILE_SIZE ? Number(metadata.FILE_SIZE) : undefined;
    const durationMs = metadata.DURATION ? Number(metadata.DURATION) : undefined;
    dto.media = {
      fileName: metadata.FILE_NAME || undefined,
      size: size !== undefined && Number.isFinite(size) ? size : undefined,
      durationSec:
        durationMs !== undefined && Number.isFinite(durationMs) ? durationMs / 1000 : undefined,
      previewUrl: metadata.PREVIEW_URL || undefined,
    };
  }
  if (raw.relatedMessageId && (raw.messageRelationType === 3 || raw.messageRelationType === "REPLY")) {
    dto.replyToId = String(raw.relatedMessageId);
  }
  if (typeof raw.readCount === "number") dto.readByCount = raw.readCount;
  if (kind === "text" && raw.text) {
    dto.decorations = textDecorations(raw.text, metadata, options.selfMids ?? []);
    if (!dto.decorations) delete dto.decorations;
  }
  if (kind === "flex") {
    // FlexMeta: FLEX_JSON / ALT_TEXT / FLEX_VER in contentMetadata.
    // FLEX_JSON may arrive as a JSON string (thrift map) or an object.
    let contents: unknown;
    const flexJson = (metadata as Record<string, unknown>).FLEX_JSON;
    try {
      contents = typeof flexJson === "string" ? JSON.parse(flexJson) : flexJson;
    } catch {
      contents = undefined;
    }
    dto.flex = { altText: metadata.ALT_TEXT ?? raw.text ?? "", contents };
    if (!dto.text && dto.flex.altText) dto.text = dto.flex.altText;
  }
  if (Array.isArray(raw.reactions) && raw.reactions.length) {
    dto.reactions = raw.reactions.map((reaction: LINETypes.Reaction) => {
      const atMillis = normalizeTimestampMs(reaction.atMillis) || undefined;
      const rt = reaction.reactionType as unknown as Record<string, unknown> | undefined;
      const paid = rt?.paidReactionType as Record<string, unknown> | undefined;
      if (paid?.productId && paid?.emojiId) {
        const productId = String(paid.productId);
        const emojiId = String(paid.emojiId);
        return {
          mid: reaction.fromUserMid,
          reaction: "",
          atMillis,
          paid: {
            productId, emojiId,
            resourceType: paid.resourceType ? String(paid.resourceType) : undefined,
            version: paid.version !== undefined ? Number(paid.version) : undefined,
            imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${productId}/android/${emojiId}.png`,
          },
        };
      }
      const numeric: Record<string, string> = { "2": "NICE", "3": "LOVE", "4": "FUN", "5": "AMAZING", "6": "SAD", "7": "OMG" };
      let typeName = "";
      if (typeof rt === "string" || typeof rt === "number") {
        typeName = numeric[String(rt)] ?? String(rt);
      } else if (rt && typeof rt === "object") {
        const pre = rt.predefinedReactionType;
        typeName = numeric[String(pre)] ?? String(pre ?? "");
        if (!(typeName in REACTION_EMOJI)) {
          const found = Object.values(rt).map((v) => numeric[String(v)] ?? String(v))
            .find((v) => v in REACTION_EMOJI);
          typeName = found ?? typeName;
        }
      }
      return { mid: reaction.fromUserMid, reaction: REACTION_EMOJI[typeName] ?? typeName, atMillis };
    });
  }
  return dto;
}

/**
 * Square profile/chat/member image hash -> profile CDN URL.
 * APK (ar8/b.h): https://profile.line-scdn.net/<hash>[/preview],
 * no auth header (the Glide header builder only signs OBS-host URLs).
 * Empty hash means no icon; Avatar falls back to the initial.
 */
export function obsHashUrl(hash: string | undefined | null): string | undefined {
  const h = hash?.trim();
  if (!h) return undefined;
  if (/^https?:\/\//.test(h)) return h;
  return `https://profile.line-scdn.net/${h.replace(/^\/+/, "")}`;
}

export function squareToDto(raw: LINETypes.Square, memberCount?: number): SquareDto {
  return {
    mid: raw.mid,
    name: raw.name ?? "",
    pictureUrl: obsHashUrl(raw.profileImageObsHash),
    memberCount,
  };
}

export function squareChatToDto(
  raw: LINETypes.SquareChat,
  status?: LINETypes.SquareChatStatus,
  lastMessage?: MessageDto,
): SquareChatDto {
  return {
    mid: raw.squareChatMid,
    squareMid: raw.squareMid,
    name: raw.name ?? "",
    pictureUrl: obsHashUrl(raw.chatImageObsHash),
    unreadCount: status?.otherStatus?.unreadMessageCount ?? 0,
    lastMessage,
    lastMessageText: lastMessage ? messageSummaryText(lastMessage) : undefined,
    lastMessageAt: lastMessage
      ? normalizeTimestampMs(lastMessage.createdAt) || undefined
      : undefined,
  };
}

const SQUARE_ROLE_BY_NUMBER: Record<number, string> = {
  1: "ADMIN",
  2: "CO_ADMIN",
  10: "MEMBER",
};

const SQUARE_MEMBERSHIP_STATE_BY_NUMBER: Record<number, string> = {
  1: "JOIN_REQUESTED",
  2: "JOINED",
  3: "REJECTED",
  4: "LEFT",
  5: "KICK_OUT",
  6: "BANNED",
  7: "DELETED",
  8: "JOIN_REQUEST_WITHDREW",
  9: "JOIN_RESERVED",
  10: "JOIN_RESERVATION_EXPIRED",
};

/** SquareMemberRole (name or numeric thrift form) -> name, if known. */
export function squareRoleName(role: unknown): string | undefined {
  if (typeof role === "string" && role) return role;
  if (typeof role === "number") return SQUARE_ROLE_BY_NUMBER[role];
  return undefined;
}

/** SquareMembershipState (name or numeric thrift form) -> name, if known. */
export function squareMembershipStateName(state: unknown): string | undefined {
  if (typeof state === "string" && state) return state;
  if (typeof state === "number") return SQUARE_MEMBERSHIP_STATE_BY_NUMBER[state];
  return undefined;
}

export function squareMemberToUserDto(raw: LINETypes.SquareMember): UserDto {
  return {
    mid: raw.squareMemberMid,
    displayName: raw.displayName ?? "",
    pictureUrl: obsHashUrl(raw.profileImageObsHash),
    isFriend: false,
    role: squareRoleName(raw.role),
    membershipState: squareMembershipStateName(raw.membershipState),
  };
}

/**
 * Talk Chat (getChats / findChatByTicket) -> ChatDto, including the
 * groupExtra invitation fields (inviteeMids / invitationTicket)
 * when the server returned them.
 */
export function chatToDto(raw: LINETypes.Chat, unreadCount = 0): ChatDto {
  const groupExtra = raw.extra?.groupExtra;
  return {
    mid: raw.chatMid,
    type: chatTypeOf(raw.chatMid),
    name: raw.chatName ?? "",
    pictureUrl: pictureUrl(raw.picturePath),
    memberCount: groupExtra?.memberMids
      ? Object.keys(groupExtra.memberMids).length
      : undefined,
    unreadCount,
    muted: raw.notificationDisabled || undefined,
    inviteeMids: groupExtra?.inviteeMids
      ? Object.keys(groupExtra.inviteeMids)
      : undefined,
    invitationTicket: groupExtra?.invitationTicket || undefined,
  };
}

/**
 * Square bot as returned by getSquareBot (/BP1). Bots are not
 * SquareMembers: the v… mid never appears in getSquareChatMembers,
 * and name/icon are only available from this dedicated RPC. The
 * shape mirrors LINETypes.SquareBot; it is declared locally because
 * the vendored linejs-types re-export list does not carry it yet
 * (same intersection/wire pattern as album.ts).
 */
export interface SquareBotWire {
  botMid: string;
  active?: boolean;
  displayName?: string;
  profileImageObsHash?: string;
  iconType?: number;
}

export function squareBotToUserDto(raw: SquareBotWire): UserDto {
  return {
    mid: raw.botMid,
    displayName: raw.displayName ?? "",
    pictureUrl: obsHashUrl(raw.profileImageObsHash),
    isFriend: false,
    isBot: true,
  };
}

/**
 * Talk ChatRoomAnnouncement -> DTO. contents carries text/link only
 * (no source message id on the Talk form); createdTime is epoch ms.
 */
export function chatRoomAnnouncementToDto(
  raw: LINETypes.ChatRoomAnnouncement,
): AnnouncementDto {
  const createdAt = normalizeTimestampMs(toNumber(raw.createdTime));
  return {
    seq: String(raw.announcementSeq),
    text: raw.contents?.text ?? "",
    creatorMid: raw.creatorMid || undefined,
    createdAt: createdAt || undefined,
    link: raw.contents?.link || undefined,
  };
}

/**
 * SquareChatAnnouncement -> DTO. The text-message contents reference
 * the announced message and its sender (senderSquareMemberMid);
 * `creator` (announcement creator) is the fallback creatorMid.
 */
export function squareChatAnnouncementToDto(
  raw: LINETypes.SquareChatAnnouncement,
): AnnouncementDto {
  const contents = raw.contents?.textMessageAnnouncementContents;
  const createdAt = normalizeTimestampMs(
    toNumber(contents?.createdAt) ?? toNumber(raw.createdAt),
  );
  return {
    seq: String(raw.announcementSeq),
    text: contents?.text ?? "",
    creatorMid: contents?.senderSquareMemberMid || raw.creator || undefined,
    createdAt: createdAt || undefined,
    messageId: contents?.messageId || undefined,
  };
}
