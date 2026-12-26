import type * as LINETypes from "@evex-dev/linejs-types";
import type {
  ChatDto,
  MessageDto,
  ProfileDto,
  SquareChatDto,
  SquareDto,
  UserDto,
} from "../backend/types";

// DTO -> linejs-types-shaped objects for extensions. The host normalizes
// (E2EE decrypted, chunks/tokens/keys removed) but keeps the linejs type
// shape so extension authors can use @evex-dev/linejs-types directly.
// Fields the adapter does not know are filled with type-appropriate empty
// values; Int64 fields are numbers (ms / ids that fit), message ids stay
// strings as in linejs' Message.id.

const KIND_TO_CONTENT_TYPE: Record<MessageDto["kind"], LINETypes.ContentType> = {
  text: "NONE",
  image: "IMAGE",
  video: "VIDEO",
  audio: "AUDIO",
  call: "CALL",
  sticker: "STICKER",
  contact: "CONTACT",
  file: "FILE",
  location: "LOCATION",
  system: "CHATEVENT",
  flex: "FLEX",
  rich: "RICH",
  note: "POSTNOTIFICATION",
  unknown: "NONE",
};

const EMOJI_TO_REACTION: Record<string, LINETypes.MessageReactionType> = {
  "👍": "NICE",
  "❤️": "LOVE",
  "❤": "LOVE",
  "😂": "FUN",
  "🙏": "AMAZING",
  "😢": "SAD",
  "😮": "OMG",
};

export function midTypeOf(mid: string): LINETypes.MIDType {
  if (mid.startsWith("c")) return "GROUP";
  if (mid.startsWith("r")) return "ROOM";
  if (mid.startsWith("s")) return "SQUARE";
  if (mid.startsWith("m") || mid.startsWith("t")) return "SQUARE_CHAT";
  if (mid.startsWith("p")) return "SQUARE_MEMBER";
  return "USER";
}

/** MessageDto -> LINETypes.Message (chunks omitted on purpose). */
export function toLineMessage(dto: MessageDto): LINETypes.Message {
  const contentMetadata: Record<string, string> = {};
  if (dto.sticker) {
    contentMetadata.STKID = dto.sticker.stickerId;
    contentMetadata.STKPKGID = dto.sticker.packageId;
    if (dto.sticker.animationUrl) contentMetadata.STKOPT = "A";
  }
  if (dto.flex) {
    contentMetadata.ALT_TEXT = dto.flex.altText;
    if (dto.flex.contents !== undefined) {
      contentMetadata.FLEX_JSON = JSON.stringify(dto.flex.contents);
    }
  }
  if (dto.contact) {
    contentMetadata.displayName = dto.contact.displayName;
    if (dto.contact.mid) contentMetadata.mid = dto.contact.mid;
    if (dto.contact.vCard) contentMetadata.vCard = dto.contact.vCard;
  }
  if (dto.rich) {
    contentMetadata.ALT_TEXT = dto.rich.altText;
    if (dto.rich.downloadUrl) contentMetadata.DOWNLOAD_URL = dto.rich.downloadUrl;
    if (dto.rich.markup !== undefined) {
      contentMetadata.MARKUP_JSON = JSON.stringify(dto.rich.markup);
    }
  }
  if (dto.decorations?.length && dto.text) {
    // Rebuild MENTION / REPLACE metadata from decoration runs.
    const mentionees: { S: string; E: string; M?: string; A?: string }[] = [];
    const resources: Record<string, unknown>[] = [];
    let cursor = 0;
    for (const run of dto.decorations) {
      const start = dto.text.indexOf(run.text, cursor);
      if (start < 0) continue;
      const end = start + run.text.length;
      if (run.mention) {
        mentionees.push(
          run.mention.mid
            ? { S: String(start), E: String(end), M: run.mention.mid }
            : { S: String(start), E: String(end), A: "1" },
        );
      }
      if (run.emoji) {
        resources.push({
          S: start, E: end, productId: run.emoji.productId,
          sticonId: run.emoji.sticonId, version: 1, resourceType: "STATIC",
        });
      }
      cursor = end;
    }
    if (mentionees.length) contentMetadata.MENTION = JSON.stringify({ MENTIONEES: mentionees });
    if (resources.length) contentMetadata.REPLACE = JSON.stringify({ sticon: { resources } });
  }
  if (dto.media?.fileName) contentMetadata.FILE_NAME = dto.media.fileName;
  if (dto.media?.size !== undefined) contentMetadata.FILE_SIZE = String(dto.media.size);
  if (dto.media?.durationSec !== undefined) contentMetadata.DURATION = String(Math.round(dto.media.durationSec * 1000));
  if (dto.media?.previewUrl) contentMetadata.PREVIEW_URL = dto.media.previewUrl;

  const message = {
    from: dto.fromMid,
    to: dto.chatMid,
    toType: midTypeOf(dto.chatMid),
    id: dto.id,
    createdTime: dto.createdAt,
    deliveredTime: dto.createdAt,
    // E2EE is decrypted by the backend; failed decryption surfaces as empty
    // text rather than ciphertext.
    // Unsent messages keep their body: renderMessage hooks (and
    // message.updated subscribers) receive it as-is; the host UI
    // is what hides it behind the unsent rendering.
    text: dto.text ?? "",
    location: undefined,
    hasContent: dto.kind !== "text",
    contentType: KIND_TO_CONTENT_TYPE[dto.kind],
    contentPreview: "",
    contentMetadata,
    sessionId: 0,
    // chunks intentionally omitted (never expose ciphertext/keys)
    relatedMessageId: dto.replyToId ?? "",
    messageRelationType: dto.replyToId ? "REPLY" : "NONE",
    readCount: dto.readByCount ?? 0,
    reactions: (dto.reactions ?? []).map((r) => ({
      fromUserMid: r.mid,
      atMillis: r.atMillis ?? dto.createdAt,
      reactionType: { predefinedReactionType: EMOJI_TO_REACTION[r.reaction] ?? "ALL" },
    })),
    updatedTime: dto.createdAt,
  };
  return message as unknown as LINETypes.Message;
}

/** MessageDto (Square) -> LINETypes.SquareMessage. */
export function toSquareMessage(dto: MessageDto): LINETypes.SquareMessage {
  return {
    message: toLineMessage(dto),
    fromType: midTypeOf(dto.fromMid),
    squareMessageRevision: 0,
    state: dto.unsent ? "UNSENT" : "SENT",
    threadInfo: { chatThreadMid: "", threadRoot: false },
  } as unknown as LINETypes.SquareMessage;
}

export function toLineProfile(dto: ProfileDto): LINETypes.Profile {
  return {
    mid: dto.mid,
    userid: "",
    phone: "",
    email: "",
    regionCode: "",
    displayName: dto.displayName,
    phoneticName: "",
    pictureStatus: "",
    thumbnailUrl: dto.pictureUrl ?? "",
    statusMessage: dto.statusMessage ?? "",
    allowSearchByUserid: false,
    allowSearchByEmail: false,
    picturePath: "",
    musicProfile: "",
    videoProfile: "",
    statusMessageContentMetadata: {},
    avatarProfile: undefined,
    nftProfile: false,
    pictureSource: "LINE",
    profileId: "",
    profileType: "LINE",
    createdTimeMillis: 0,
  } as unknown as LINETypes.Profile;
}

export function toLineContact(dto: UserDto): LINETypes.Contact {
  return {
    mid: dto.mid,
    createdTime: 0,
    type: "FRIEND",
    status: dto.isFriend ? "FRIEND" : "RECOMMEND",
    relation: "ONEWAY",
    displayName: dto.displayName,
    phoneticName: "",
    pictureStatus: "",
    thumbnailUrl: dto.pictureUrl ?? "",
    statusMessage: dto.statusMessage ?? "",
    displayNameOverridden: "",
    favoriteTime: 0,
    capableVoiceCall: false,
    capableVideoCall: false,
    capableMyhome: false,
    capableBuddy: false,
    attributes: 0,
    settings: 0,
    picturePath: "",
    recommendParams: "",
    friendRequestStatus: "NONE",
    musicProfile: "",
    videoProfile: "",
    statusMessageContentMetadata: {},
    avatarProfile: undefined,
    friendRingtone: "",
    friendRingbackTone: "",
    nftProfile: false,
    pictureSource: "LINE",
    profileId: "",
    premiumBlocked: false,
    hiddenFromList: false,
  } as unknown as LINETypes.Contact;
}

/**
 * ChatDto -> LINETypes.Chat plus host extras (unreadCount etc. have no Chat
 * field; they ride along as extra properties, documented in EXTENSIONS.md).
 */
export function toLineChat(dto: ChatDto): LINETypes.Chat & {
  unreadCount: number;
  memberCount?: number;
  lastMessageText?: string;
  lastMessageAt?: number;
  pictureUrl?: string;
} {
  return {
    type: dto.type === "group" ? "GROUP" : dto.type === "room" ? "ROOM" : "USER",
    chatMid: dto.mid,
    createdTime: 0,
    notificationDisabled: false,
    favoriteTimestamp: dto.pinned ? 1 : 0,
    chatName: dto.name,
    picturePath: "",
    extra: undefined,
    unreadCount: dto.unreadCount,
    memberCount: dto.memberCount,
    lastMessageText: dto.lastMessageText,
    lastMessageAt: dto.lastMessageAt,
    pictureUrl: dto.pictureUrl,
  } as unknown as LINETypes.Chat & {
    unreadCount: number;
    memberCount?: number;
    lastMessageText?: string;
    lastMessageAt?: number;
    pictureUrl?: string;
  };
}

/** profile CDN icon URL -> the obs hash it was built from ("" if none). */
function obsHashOf(pictureUrl: string | undefined): string {
  const prefix = "https://profile.line-scdn.net/";
  return pictureUrl?.startsWith(prefix) ? pictureUrl.slice(prefix.length) : "";
}

export function toLineSquare(dto: SquareDto): LINETypes.Square {
  return {
    mid: dto.mid,
    name: dto.name,
    welcomeMessage: "",
    profileImageObsHash: obsHashOf(dto.pictureUrl),
    desc: "",
    searchable: false,
    type: "OPEN",
    categoryId: 0,
    invitationURL: "",
    revision: 0,
    ableToUseInvitationTicket: false,
    state: "ALIVE",
    emblems: [],
    joinMethod: "NONE",
    adultOnly: "NONE",
    svcTags: [],
    createdAt: 0,
    paidSquare: false,
    benefitKeywords: [],
    sneakPeekContents: [],
    memberCount: dto.memberCount,
  } as unknown as LINETypes.Square;
}

export function toLineSquareChat(dto: SquareChatDto): LINETypes.SquareChat & {
  unreadCount: number;
  lastMessageText?: string;
  lastMessageAt?: number;
} {
  return {
    squareChatMid: dto.mid,
    squareMid: dto.squareMid,
    type: "OPEN",
    name: dto.name,
    chatImageObsHash: obsHashOf(dto.pictureUrl),
    squareChatRevision: 0,
    maxMemberCount: 0,
    state: "ALIVE",
    invitationUrl: "",
    messageVisibility: { showJoinMessage: true, showLeaveMessage: true, showKickoutMessage: true },
    ableToSearchMessage: "ENABLED",
    unreadCount: dto.unreadCount,
    lastMessageText: dto.lastMessageText,
    lastMessageAt: dto.lastMessageAt,
  } as unknown as LINETypes.SquareChat & {
    unreadCount: number;
    lastMessageText?: string;
    lastMessageAt?: number;
  };
}

/** Square member UserDto -> LINETypes.SquareMember (partial, documented). */
export function toSquareMember(dto: UserDto, squareMid = ""): LINETypes.SquareMember {
  return {
    squareMemberMid: dto.mid,
    squareMid,
    displayName: dto.displayName,
    profileImageObsHash: obsHashOf(dto.pictureUrl),
    ableToReceiveMessage: true,
    membershipState: "JOINED",
    role: "MEMBER",
    revision: 0,
    preference: undefined,
    joinMessage: "",
    createdAt: 0,
    pictureUrl: dto.pictureUrl,
    statusMessage: dto.statusMessage,
  } as unknown as LINETypes.SquareMember;
}
