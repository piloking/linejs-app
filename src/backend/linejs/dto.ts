// Raw linejs types -> LineBackend DTOs. E2EE decryption itself is linejs'
// job (base.e2ee.decryptE2EEMessage); this module only maps the decrypted
// (or failed) result onto MessageDto, never exposing chunks/keys.

import type * as LINETypes from "@evex-dev/linejs-types";
import type {
  ChatDto,
  MessageDto,
  MessageKind,
  ProfileDto,
  SquareChatDto,
  SquareDto,
  UserDto,
} from "../types";

export const toNumber = (value: number | bigint | undefined | null): number | undefined => {
  if (value === undefined || value === null) return undefined;
  const num = typeof value === "bigint" ? Number(value) : value;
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
}

export function messageToDto(raw: LINETypes.Message, options: MessageDtoOptions): MessageDto {
  const metadata = raw.contentMetadata ?? {};
  const kind = messageKind(raw.contentType);
  const dto: MessageDto = {
    id: String(raw.id),
    chatMid: options.chatMid,
    fromMid: raw.from ?? "",
    kind,
    createdAt: toNumber(raw.createdTime) ?? toNumber(raw.deliveredTime) ?? 0,
    e2eeState: options.e2eeState,
  };
  if (options.unsent) dto.unsent = true;
  if (raw.text) dto.text = raw.text;
  if (kind === "location" && raw.location) {
    const loc = raw.location as { title?: string; address?: string };
    dto.text = dto.text ?? loc.title ?? loc.address;
  }
  if (kind === "contact") {
    dto.text = dto.text ?? metadata.displayName;
  }
  if (kind === "sticker" && metadata.STKID) {
    dto.sticker = {
      packageId: metadata.STKPKGID ?? "",
      stickerId: metadata.STKID,
      imageUrl: stickerImageUrl(metadata.STKID),
      ...(metadata.STKOPT === "A" ? { animationUrl: stickerAnimationUrl(metadata.STKID) } : {}),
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
  if (Array.isArray(raw.reactions) && raw.reactions.length) {
    dto.reactions = raw.reactions.map((reaction: LINETypes.Reaction) => {
      const rawType = reaction.reactionType as unknown;
      const numeric: Record<string, string> = { "2": "NICE", "3": "LOVE", "4": "FUN", "5": "AMAZING", "6": "SAD", "7": "OMG" };
      let typeName: string;
      if (typeof rawType === "object" && rawType !== null) {
        const obj = rawType as Record<string, unknown>;
        const found = [obj.type, obj.name, obj.value, ...Object.values(obj)]
          .map((v) => numeric[String(v)] ?? String(v))
          .find((v) => v in REACTION_EMOJI);
        typeName = found ?? "";
      } else {
        typeName = numeric[String(rawType)] ?? String(rawType);
      }
      return { mid: reaction.fromUserMid, reaction: REACTION_EMOJI[typeName] ?? typeName };
    });
  }
  return dto;
}

export function squareToDto(raw: LINETypes.Square, memberCount?: number): SquareDto {
  return {
    mid: raw.mid,
    name: raw.name ?? "",
    // profileImageObsHash is an OBS hash, not a public URL; there is no
    // unauthenticated CDN form we can rely on, so no pictureUrl.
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
    unreadCount: status?.otherStatus?.unreadMessageCount ?? 0,
    lastMessageText: lastMessage?.text,
    lastMessageAt: lastMessage?.createdAt,
  };
}

export function squareMemberToUserDto(raw: LINETypes.SquareMember): UserDto {
  return {
    mid: raw.squareMemberMid,
    displayName: raw.displayName ?? "",
    isFriend: false,
  };
}
