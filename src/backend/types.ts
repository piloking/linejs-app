// LineBackend adapter contract. UI depends only on this file (DTO + events).
// E2EE is linejs backend's responsibility: DTOs are already decrypted;
// failures surface as MessageDto.e2eeState, never as raw chunks/keys.

export type DeviceKind = "IOSIPAD" | "DESKTOPWIN" | "DESKTOPMAC" | "ANDROIDSECONDARY";
export type LegyMode = "auto" | "always" | "never";
export type LoginV3Mode = "follow" | "on" | "off";
export type ObsMode = "disabled" | "proxy" | "direct";
/** storage import: replace = drop all existing keys first, merge = overwrite same keys only. */
export type StorageImportMode = "replace" | "merge";

/**
 * OBS transfer progress. `loaded`/`total` are bytes when known (upload via
 * XHR progress events, download via response body counting); phases without
 * byte counts (E2EE encrypt/decrypt, message send after upload) report only
 * the phase.
 */
export interface MediaTransferProgress {
  phase: "encrypting" | "uploading" | "downloading" | "decrypting" | "sending";
  loaded?: number;
  total?: number;
}

export interface MediaTransferOptions {
  signal?: AbortSignal;
  onProgress?: (progress: MediaTransferProgress) => void;
}

export interface ConnectionSettings {
  /** Host whose error page the bookmarklet is launched on. */
  launchHost: string;
  /** RPC endpoint host. Empty string = follow launchHost. May include scheme+port for legy-mock-proxy (http://127.0.0.1:PORT). */
  endpoint: string;
  legyMode: LegyMode;
  /** LEGY /enc URL. Empty = /enc on the RPC host (legy host unified). */
  legyEndpoint: string;
  device: DeviceKind;
  loginV3: LoginV3Mode;
  obsMode: ObsMode;
  /** User's own self-hosted OBS proxy base URL. Never a shared default. */
  obsProxyUrl: string;
  backendKind: "linejs" | "mock";
}

export const DEFAULT_SETTINGS: ConnectionSettings = {
  launchHost: "legy-jp.line-apps.com",
  endpoint: "",
  legyMode: "auto",
  legyEndpoint: "",
  device: "IOSIPAD",
  loginV3: "follow",
  obsMode: "disabled",
  obsProxyUrl: "",
  backendKind: "linejs",
};

export interface ProfileDto {
  mid: string;
  displayName: string;
  statusMessage?: string;
  pictureUrl?: string;
}

export interface UserDto {
  mid: string;
  displayName: string;
  statusMessage?: string;
  pictureUrl?: string;
  isFriend: boolean;
  /** Square bot (v… mid; not a SquareMember, resolved via getSquareBot). */
  isBot?: boolean;
  /** Own SquareMember entry (p… mid) in a Square member list. */
  isSelf?: boolean;
  /** Official account (Contact.type PROMOTION_BOT / V3 userType BOT). */
  isOfficial?: boolean;
  /** Square member role (ADMIN / CO_ADMIN / MEMBER), Square lists only. */
  role?: string;
  /**
   * Square membership state (JOINED / JOIN_REQUESTED / BANNED /
   * KICK_OUT / LEFT / REJECTED / ...), Square lists only.
   */
  membershipState?: string;
  /**
   * Square join-request message (SquareMember.joinMessage): the
   * applicant's answer to the approval question, Square lists only.
   */
  joinMessage?: string;
}

/** Display name for the chat with oneself (i18n Keep.info.from.keepmemo). */
export const KEEP_MEMO_NAME = "Keepメモ";

/** Chat display name: a 1:1 chat with oneself is always Keepメモ. */
export function chatDisplayName(mid: string, selfMid: string | undefined, name: string): string {
  return selfMid && mid === selfMid ? KEEP_MEMO_NAME : name;
}

export interface ChatDto {
  mid: string;
  type: "user" | "group" | "room";
  name: string;
  pictureUrl?: string;
  /** Group cover background image, when known. */
  backgroundUrl?: string;
  memberCount?: number;
  unreadCount: number;
  /**
   * The actual last message object (getMessageBoxes box.lastMessages[0]
   * DTO-ified, replaced by message events). List order, preview text
   * and timestamp derive from this object, not from a detached
   * lastMessageAt number, so a broken derived value (seconds/ms mix,
   * string/bigint conversion, undefined) cannot silently unsort the
   * list. lastMessageText/lastMessageAt are kept only as derived
   * compatibility mirrors of this object.
   */
  lastMessage?: MessageDto;
  lastMessageText?: string;
  lastMessageAt?: number;
  pinned?: boolean;
  /** Notification muted (group/room: Chat.notificationDisabled). */
  muted?: boolean;
  /**
   * Hidden from the chat list (SEND_CHAT_HIDDEN / SEND_CHAT_REMOVED).
   * The record (incl. mute setting) is kept; a new message unhides.
   */
  hidden?: boolean;
  /** Last message mentions the logged-in user (chatlistItem mention). */
  mentioned?: boolean;
  /** 1:1 chat with an official account (公式アカウント category). */
  isOfficial?: boolean;
  /** Invited-but-not-joined user mids (groupExtra.inviteeMids), when fetched. */
  inviteeMids?: string[];
  /** Current invitation ticket id (groupExtra.invitationTicket), when fetched. */
  invitationTicket?: string;
}

export type MessageKind =
  | "text" | "sticker" | "image" | "video" | "audio" | "file"
  | "location" | "contact" | "call" | "system" | "flex" | "note" | "rich" | "unknown";

/** One run of message text after MENTION / REPLACE interpretation. */
export interface TextDecoration {
  text: string;
  mention?: { mid?: string; all?: boolean; self?: boolean };
  /** LINE emoji (sticon) replacing this text run. */
  emoji?: { productId: string; sticonId: string; url: string };
}

export interface MessageDto {
  id: string;
  chatMid: string;
  fromMid: string;
  kind: MessageKind;
  text?: string;
  createdAt: number;
  /** E2EE outcome from linejs: plain / decrypted / failed / no-key. */
  e2eeState: "plain" | "decrypted" | "failed" | "no-key";
  sticker?: {
    packageId: string;
    stickerId: string;
    imageUrl: string;
    animationUrl?: string;
    /**
     * Combination sticker (スタンプアレンジ) id from CSSTKID
     * metadata. Such messages carry no STKID/STKPKGID; packageId /
     * stickerId are "" and imageUrl may be "" when no display image
     * is known (received form; the sender can pass one).
     */
    combinationId?: string;
  };
  media?: { fileName?: string; size?: number; durationSec?: number; previewUrl?: string };
  reactions?: {
    mid: string;
    /** Unicode emoji for predefined reactions; "" for paid reactions. */
    reaction: string;
    /** Reaction time (epoch ms); absent on pre-v0.9.6 DB records. */
    atMillis?: number;
    /** Paid (LINE emoji) reaction, Talk only. */
    paid?: { productId: string; emojiId: string; resourceType?: string; version?: number; imageUrl: string };
  }[];
  replyToId?: string;
  readByCount?: number;
  unsent?: boolean;
  /** Mention / LINE-emoji runs; present only when metadata had them. */
  decorations?: TextDecoration[];
  /** Flex Message payload (contentType FLEX); contents is sender JSON. */
  flex?: { altText: string; contents: unknown };
  /**
   * Note share (contentType POSTNOTIFICATION with note metadata).
   * Rendered as a normal message; tapping opens the note.
   * homeId is the note home (group chatMid or squareMid).
   */
  note?: { homeId?: string; postId?: string };
  /**
   * Shared contact (contentType CONTACT=13). LINE form carries
   * mid + displayName; phone-book form carries vCard + displayName
   * (exclusive). text mirrors displayName for summary/search.
   */
  contact?: { mid?: string; displayName: string; vCard?: string };
  /**
   * Rich message / image map (contentType RICH=17). markup is the
   * parsed MARKUP_JSON (sender JSON, untrusted; undefined when the
   * parse failed), downloadUrl the DOWNLOAD_URL image base, and
   * altText the ALT_TEXT (also mirrored into text).
   */
  rich?: { altText: string; downloadUrl?: string; markup?: unknown };
}

export interface MessagePage {
  messages: MessageDto[]; // oldest -> newest
  nextCursor?: string;
}

/**
 * Chat announcement (アナウンス): a message pinned to the top of a
 * Talk group/room or a SquareChat. seq is the server announcementSeq
 * stringified (i64 on the wire). Talk announcements carry no source
 * message id (contents text/link only); Square ones reference the
 * announced message (messageId) and its sender (creatorMid is the
 * senderSquareMemberMid).
 */
export interface AnnouncementDto {
  seq: string;
  text: string;
  creatorMid?: string;
  createdAt?: number;
  messageId?: string;
  link?: string;
}

/**
 * Normalize a raw timestamp to epoch milliseconds. Sources disagree:
 * thrift Int64 arrives as bigint (ms), compact-message responses are
 * seconds, persisted/JSON values may be numeric strings, and a missing
 * createdTime surfaces as 0/undefined. Anything unusable becomes 0.
 * Values below 1e11 are read as seconds (ms values that small predate
 * 1973); values above 1e15 as microseconds.
 */
export function normalizeTimestampMs(value: unknown): number {
  const num =
    typeof value === "bigint" ? Number(value)
    : typeof value === "string" && value.trim() !== "" ? Number(value)
    : typeof value === "number" ? value
    : NaN;
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (num < 1e11) return Math.round(num * 1000);
  if (num > 1e15) return Math.round(num / 1000);
  return Math.round(num);
}

/** One-line preview for a message object (chat-list summary). */
export function messageSummaryText(message: MessageDto): string | undefined {
  if (message.unsent) return "送信を取り消しました";
  if (message.text) return message.text;
  switch (message.kind) {
    case "sticker": return "[スタンプ]";
    case "image": return "[画像]";
    case "video": return "[動画]";
    case "audio": return "[音声]";
    case "file": return "[ファイル]";
    case "location": return "[位置情報]";
    case "contact": return "[連絡先]";
    case "call": return "[通話]";
    case "note": return "[ノート]";
    case "rich": return "[リッチメッセージ]";
    default: return undefined;
  }
}

/** Chat-list fields derived from the held last-message object. */
export interface LastMessageFields {
  lastMessage?: MessageDto;
  lastMessageText?: string;
  lastMessageAt?: number;
}

/**
 * Last-activity time of a chat, from the held message object first
 * (its createdTime), falling back to the derived mirror only when no
 * object is held (e.g. box without lastMessages).
 */
export function chatLastMessageAt(chat: LastMessageFields): number {
  return (
    normalizeTimestampMs(chat.lastMessage?.createdAt) ||
    normalizeTimestampMs(chat.lastMessageAt)
  );
}

/** Preview text from the held message object, mirror as fallback. */
export function chatLastMessageText(chat: LastMessageFields): string {
  return (
    (chat.lastMessage ? messageSummaryText(chat.lastMessage) : undefined) ??
    chat.lastMessageText ??
    ""
  );
}

/** Descending message-id compare (numeric ids compare numerically). */
function compareMessageIdsDesc(a: string | undefined, b: string | undefined): number {
  if (!a || !b || a === b) return 0;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const na = a.replace(/^0+/, "");
    const nb = b.replace(/^0+/, "");
    if (na.length !== nb.length) return nb.length - na.length;
    return na < nb ? 1 : -1;
  }
  return a < b ? 1 : -1;
}

/**
 * Descending last-activity compare from the held message objects:
 * createdTime first, message id as the tiebreak (same-ms messages).
 */
export function compareLastMessageDesc(a: LastMessageFields, b: LastMessageFields): number {
  return (
    chatLastMessageAt(b) - chatLastMessageAt(a) ||
    compareMessageIdsDesc(a.lastMessage?.id, b.lastMessage?.id)
  );
}

/**
 * Fold a message event into a chat-list entry: the held last-message
 * object is replaced (and the derived mirrors re-derived from it)
 * when the event is at least as new as the held object; an older
 * event (history sync / replay) never regresses the entry. Returns a
 * new object; unread handling stays with the caller.
 */
export function updateChatWithMessage<T extends LastMessageFields>(
  chat: T,
  message: MessageDto,
): T {
  const incomingAt = normalizeTimestampMs(message.createdAt);
  const heldAt = chatLastMessageAt(chat);
  const newer =
    incomingAt > heldAt ||
    (incomingAt === heldAt &&
      compareMessageIdsDesc(message.id, chat.lastMessage?.id) <= 0);
  if (!newer) return chat;
  const lastMessage: MessageDto = { ...message, createdAt: incomingAt || message.createdAt };
  return {
    ...chat,
    lastMessage,
    lastMessageText: messageSummaryText(lastMessage),
    lastMessageAt: incomingAt || undefined,
  };
}

/**
 * Talk chat list order, aligned with the APK ChatListSortManager:
 * pinned first; UNREAD mode then puts mentioned chats first, then
 * unread, then read, each by last message time descending. DEFAULT
 * (recent) is pinned + last message time only.
 */
export function compareChatsByUnread(a: ChatDto, b: ChatDto): number {
  return (
    Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
    Number(b.mentioned ?? false) - Number(a.mentioned ?? false) ||
    Number(b.unreadCount > 0) - Number(a.unreadCount > 0) ||
    compareLastMessageDesc(a, b)
  );
}

/** Talk list sort modes (UI switchable, persisted; default "unread"). */
export type ChatSortMode = "unread" | "recent" | "unreadOnly";

export function compareChatsByRecent(a: ChatDto, b: ChatDto): number {
  return (
    Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
    compareLastMessageDesc(a, b)
  );
}

export function applyChatSort(chats: ChatDto[], mode: ChatSortMode): ChatDto[] {
  if (mode === "recent") return [...chats].sort(compareChatsByRecent);
  if (mode === "unreadOnly") return chats.filter((c) => c.unreadCount > 0).sort(compareChatsByUnread);
  return [...chats].sort(compareChatsByUnread);
}

export interface SquareDto { mid: string; name: string; pictureUrl?: string; memberCount?: number }

/** Input for creating an OpenChat (SquareService.createSquare). */
export interface SquareCreateInput {
  /** Square (OpenChat) name. */
  name: string;
  /** Creator's display name inside the Square (max 20 chars). */
  displayName: string;
  description?: string;
  /** Searchable from OpenChat search. Default false. */
  searchable?: boolean;
  /**
   * Join method. CODE needs a code value the linejs createSquare
   * wrapper cannot carry yet, so the UI only offers NONE/APPROVAL.
   */
  joinMethodType?: "NONE" | "APPROVAL" | "CODE";
  /**
   * Referral id carried from line://square/createSquare?octid=...
   * (APK: referral/tracking only, SQUARE-BOT-LIFF.md). There is no
   * octid field in CreateSquareRequest, so it is preserved through
   * the route/UI/backend input but not sent on the wire. Never log
   * its value.
   */
  octid?: string;
}

export interface SquareCreateResult {
  squareMid: string;
  squareChatMid?: string;
}

/**
 * Pre-join preview of a Square invitation ticket
 * (findSquareByInvitationTicket; PROFILE-SQUARE-ADMIN.md §8).
 * joinMethod.type: NONE = join immediately, APPROVAL = join request
 * (approvalMessage is the admin's question; the applicant's answer
 * is sent as joinSquareByTicket's options.approvalMessage and stored
 * server-side as SquareMember.joinMessage), CODE = join code
 * required (options.joinCode, verified via checkJoinCode).
 * myMembershipState is the caller's current state when known
 * (JOINED / JOIN_REQUESTED / ...).
 */
export interface SquareJoinPreview {
  squareMid: string;
  squareName?: string;
  squareChatMid?: string;
  joinMethod: {
    type: "NONE" | "APPROVAL" | "CODE";
    approvalMessage?: string;
  };
  adultOnly?: boolean;
  myMembershipState?: string;
  /** Cover fields from the thrift Square (native cover screen). */
  description?: string;
  pictureUrl?: string;
  memberCount?: number;
  noteCount?: number;
  squareChatName?: string;
}
export interface SquareChatDto {
  mid: string;
  squareMid: string;
  name: string;
  pictureUrl?: string;
  unreadCount: number;
  /** Actual last message object; see ChatDto.lastMessage. */
  lastMessage?: MessageDto;
  lastMessageText?: string;
  lastMessageAt?: number;
  mentioned?: boolean;
  pinned?: boolean;
  memberCount?: number;
  /**
   * Notification muted for this SquareChat (own SquareChatMember
   * .notificationForMessage === false, NOTIFIED_UPDATE_SQUARE_CHAT_MEMBER).
   */
  muted?: boolean;
}

/**
 * SquareChat list order (APK SquareTabViewModel): pinned chats first
 * (stable), then last message time descending. Unread count does not
 * affect the order.
 */
export function compareSquareChats(a: SquareChatDto, b: SquareChatDto): number {
  return (
    Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
    compareLastMessageDesc(a, b)
  );
}

export interface StickerPackageDto {
  packageId: string;
  name: string;
  /** Combination sticker (スタンプアレンジ) availability. */
  availableForCombinationSticker?: boolean;
  /** FORBIDDEN / ALLOWED / SAME_PACKAGE. */
  combinationUseType?: string;
  /** LINE emoji (sticon) package instead of a sticker package. */
  emoji?: boolean;
  stickers: { stickerId: string; imageUrl: string; animationUrl?: string }[];
}

/**
 * Note (ノート) scope.
 *
 * Group notes belong to the group chat (homeId = group chatMid,
 * "c..."). Square (OpenChat) notes belong to the Square itself
 * (homeId = squareMid, "s..."), NOT to a Square chat: every chat in
 * one Square shares one note list. The square scope therefore
 * carries both ids: squareMid is the note home, chatMid
 * (squareChatMid, "m...") is only the return/navigation context.
 * Never substitute chatMid for squareMid.
 */
export type NoteScope =
  | { kind: "group"; chatMid: string }
  | { kind: "square"; chatMid: string; squareMid: string };

/** Note home id: group chatMid for group, squareMid for Square. */
export function noteHomeId(scope: NoteScope): string {
  return scope.kind === "square" ? scope.squareMid : scope.chatMid;
}

/**
 * Validate an untrusted note scope (extension RPC). A Square scope
 * without squareMid is rejected rather than guessing the Square
 * from the squareChatMid.
 */
export function parseNoteScope(value: unknown): NoteScope {
  const scope = (value ?? {}) as { kind?: unknown; chatMid?: unknown; squareMid?: unknown };
  const chatMid = typeof scope.chatMid === "string" ? scope.chatMid : "";
  if (scope.kind === "group" && chatMid) return { kind: "group", chatMid };
  if (scope.kind === "square" && chatMid) {
    const squareMid = typeof scope.squareMid === "string" ? scope.squareMid : "";
    if (squareMid && squareMid !== chatMid) {
      return { kind: "square", chatMid, squareMid };
    }
    throw new Error("note scope (square) には squareMid（オープンチャット本体のmid）が必要です");
  }
  throw new Error('note scope は {kind:"group",chatMid} か {kind:"square",chatMid,squareMid} です');
}

/** Notes list page size; a full page (== NOTE_PAGE_SIZE) may have more. */
export const NOTE_PAGE_SIZE = 20;

/**
 * Cursor for fetching the next (older) notes page: the last note of
 * the page already shown. Maps to the linejs timeline cursor
 * { postId, updatedTime }.
 */
export interface NoteCursor {
  postId: string;
  updatedAt: number;
}

export interface NoteDto {
  postId: string;
  /** Note home id: group chatMid ("c...") or squareMid ("s..."). */
  chatMid: string;
  /** Note text only; notes have no title concept. May be empty (media-only). */
  text: string;
  authorMid: string;
  authorName: string;
  /** Author profile image URL (userInfo.pictureUrl), when present. */
  authorPictureUrl?: string;
  createdAt: number;
  updatedAt: number;
  likeCount: number;
  likedByMe: boolean;
  commentCount: number;
  /**
   * Comments embedded in the post itself. There is no separate
   * comment-list fetch: list/get already carry them.
   */
  comments: NoteCommentDto[];
  /**
   * The note has media attached. The media body is not part of the
   * DTO and is never displayed; this flag only drives the
   * placeholder shown for an empty text.
   */
  hasMedia: boolean;
  /**
   * URL preview from additionalContents { title, main, sub,
   * url.targetUrl } when the note links a page. Displayed as a
   * preview card (unlike note media, which is never shown).
   */
  linkPreview?: NoteLinkPreviewDto;
}

export interface NoteLinkPreviewDto {
  url: string;
  title?: string;
  description?: string;
  /** Host name (additionalContents.sub). */
  siteName?: string;
}

export interface NoteCommentDto {
  commentId: string;
  postId: string;
  authorMid: string;
  authorName: string;
  authorPictureUrl?: string;
  text: string;
  createdAt: number;
}

export interface NoteInput { text: string }

/**
 * Album (アルバム) of a talk chat: group (c...) or 1:1 peer (u...)
 * only. Square/OpenChat has no albums. Wire details are linejs'
 * Moa service (base.moa, /ext/album REST + album OBS); see
 * src/backend/linejs/album.ts.
 */
export interface AlbumDto {
  albumId: string;
  /** Owning talk chatMid (group mid or 1:1 peer mid). */
  chatMid: string;
  title: string;
  mediaCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AlbumMediaDto {
  /** Photo id used for deletion (wire id/photoId, stringified). */
  mediaId: string;
  albumId: string;
  chatMid: string;
  kind: "image" | "video";
  /** OBS object id; the body is fetched via downloadAlbumMedia. */
  oid: string;
  width?: number;
  height?: number;
  /** Shot/creation time (epoch ms, 0 when unknown). */
  createdAt: number;
  ownerMid?: string;
}

export interface AlbumInput { title: string }

export type ReactionInput =
  | string
  | { paid: { productId: string; emojiId: string; resourceType?: "STATIC" | "ANIMATION"; version?: number } }
  | { cancel: true };

export interface CombinationLayout {
  packageId: string;
  stickerId: string;
  imageUrl: string;
  /** Canvas coordinates (canvas 370x320 logical units). */
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export type SessionState =
  | { status: "logged-out" }
  | { status: "logging-in" }
  | { status: "ready"; profile: ProfileDto }
  | { status: "error"; message: string };

export interface LoginEvents {
  onQrUrl?: (url: string) => void;
  onPin?: (pin: string) => void;
}

/**
 * QR login cancellation contract: aborting the signal passed to
 * loginWithQr rejects with an error whose name is "AbortError" and
 * returns the session to logged-out (never error). A QR code that
 * simply expires while waiting rejects with a TimeoutError whose
 * message is "checkQrCodeVerified timed out" (linejs InternalError);
 * the UI auto-reissues a fresh QR code for that case only.
 */
export function createAbortError(message = "QRログインを中断しました"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "AbortError";
}

export function createQrCodeTimeoutError(): Error {
  const error = new Error("checkQrCodeVerified timed out");
  error.name = "TimeoutError";
  return error;
}

export function isQrCodeTimeoutError(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown } | null;
  return (
    typeof e?.message === "string" &&
    e.message.includes("checkQrCodeVerified") &&
    (e.name === "TimeoutError" || /timed out|timeout/i.test(e.message))
  );
}

export type BackendEvent =
  | { type: "message"; message: MessageDto }
  | { type: "message-updated"; message: MessageDto }
  | { type: "chat-updated"; chatMid: string }
  /**
   * Someone read up to messageId in chatMid (readerMid when known).
   * For Square, readerMid is the squareMemberMid. `self` is true when the
   * reader is the logged-in user (own markAsRead echo).
   */
  | { type: "message-read"; chatMid: string; messageId?: string; readerMid?: string; at: number; self?: boolean }
  | { type: "member"; chatMid: string; mid: string; joined: boolean }
  /**
   * Announcements of chatMid changed (created/removed by anyone,
   * incl. own echo): re-list via listAnnouncements. Talk:
   * RECEIVE_ANNOUNCEMENT (30); Square:
   * NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT (37).
   */
  | { type: "announcements"; chatMid: string; square?: boolean }
  | { type: "session"; state: SessionState }
  | { type: "connection"; connected: boolean };

export interface SendOptions {
  replyToId?: string;
  /** Mentions to embed: each "@name" occurrence in text is matched in order. */
  mentions?: { mid: string; name: string }[];
  /** LINE emoji to embed: each "(emoji)" placeholder in text is matched in order. */
  lineEmojis?: { productId: string; sticonId: string }[];
}

/**
 * LIFF view issued by /LIFF1 issueLiffView. Tokens are for the LIFF
 * app only (hash hand-off to its endpoint); never log or persist them.
 */
export interface LiffViewDto {
  liffId: string;
  /** LIFF endpoint URL (view.url). */
  url: string;
  appName?: string;
  accessToken: string;
  idToken?: string;
  contextToken?: string;
  featureToken?: string;
  scopes: string[];
  /** Numeric feature flags from the server (mapping unverified). */
  features: number[];
  channelId?: string;
  /** view.type from issueLiffView (LIFF getContext viewType source). */
  viewType?: string;
  accessTokenExpiresIn?: number;
}

/** Target of a raw thrift data request (debug.raw extension scope). */
export type RawTarget =
  | { kind: "message"; chatMid: string; messageId: string; square?: boolean }
  | { kind: "user"; mid: string }
  | { kind: "profile" }
  | { kind: "chat"; chatMid: string }
  | { kind: "group"; chatMid: string }
  | { kind: "square"; squareMid: string }
  | { kind: "squareChat"; squareChatMid: string; squareMid?: string }
  | { kind: "squareMember"; squareChatMid: string; mid: string };

/** ChatApp from getMyChatapps (LINE-provided LIFF apps, e.g. poll). */
export interface ChatappDto {
  chatappId: string;
  name: string;
  icon?: string;
  /** Launch URL (liff.line.me/<liffId>... or line://app/<liffId>...). */
  url: string;
  availableChatTypes: number[];
}

/** issueLiffView requires user consent (CONSENT_REQUIRED). */
export class LiffConsentRequiredError extends Error {
  consentUrl?: string;
  channelId?: string;
  constructor(consentUrl?: string, channelId?: string) {
    super("LIFFアプリの利用には同意が必要です");
    this.name = "LiffConsentRequiredError";
    this.consentUrl = consentUrl;
    this.channelId = channelId;
  }
}

/** Profile popup target kind, by mid prefix (u…/p…/v…). */
export type ProfilePopupKind = "user" | "squareMember" | "squareBot";

/**
 * Fetch-failure wording for getProfileByMid / friends.profilePopup.
 * "Does not exist" and "not allowed to fetch" are deliberately not
 * distinguished: a missing entry in the server response cannot tell
 * them apart, and the message must not sharpen existence checks.
 */
export const PROFILE_POPUP_NOT_FOUND: Record<ProfilePopupKind, string> = {
  user: "profilePopup: プロフィールを取得できませんでした（存在しないmidか、取得できないユーザーです）",
  squareMember: "profilePopup: メンバーを取得できませんでした（存在しないmidか、取得が許可されていないメンバーです）",
  squareBot: "profilePopup: Botを取得できませんでした（存在しないmidか、取得できないBotです）",
};

/** v… fetch path absent (vendored linejs without squareBot). */
export const PROFILE_POPUP_BOT_UNSUPPORTED =
  "profilePopup: このビルドではBotプロフィールの取得が未対応です";

/**
 * Own user ticket from Talk generateUserTicket (マイQR / 友だち追加リンク用).
 * `expirationTime` / `maxUseCount` are the raw Ticket fields as returned
 * by the server. Their units/semantics are UNVERIFIED (no real-server
 * check): expirationTime may be an epoch-ms absolute time or a relative
 * duration, and maxUseCount limits / 0-or-negative meaning are unknown.
 * The UI shows them as-is (formatting expirationTime as a date only when
 * it is plausible as epoch ms).
 */
export interface UserTicketDto {
  ticketId: string;
  expirationTime?: number;
  maxUseCount?: number;
}

/**
 * How a friend-add target was found, carried to addFriend so the
 * server tracking metadata matches the official flow
 * (bySearchId / byUserTicket). hint is the LINE ID / ticket the
 * user searched with; absent provenance = added from a profile
 * that was already on screen (member list, mid input, ...).
 */
export type AddFriendProvenance =
  | { kind: "searchId"; hint: string }
  | { kind: "ticket"; hint: string };

export interface LineBackend {
  readonly kind: "linejs" | "mock";
  applySettings(settings: ConnectionSettings): Promise<void>;
  restoreSession(): Promise<SessionState>;
  /**
   * QR login. Aborting `signal` stops the read wait and rejects with
   * an AbortError (session returns to logged-out); an expired QR code
   * rejects with the checkQrCodeVerified TimeoutError above.
   */
  loginWithQr(events: LoginEvents, signal?: AbortSignal): Promise<SessionState>;
  loginWithPassword(email: string, password: string, events: LoginEvents): Promise<SessionState>;
  loginWithToken(token: string): Promise<SessionState>;
  logout(): Promise<void>;
  /** Stop/resume background sync (PUSH subscription + polling). */
  setSyncEnabled?(enabled: boolean): void;
  readonly syncEnabled?: boolean;
  getProfile(): Promise<ProfileDto>;
  /** Update own display name / status message (partial update). */
  updateProfile?(update: { displayName?: string; statusMessage?: string }): Promise<ProfileDto>;
  /** Upload own profile image (OBS talk/p/<mid>; upload itself is the commit). */
  uploadProfileImage?(file: Blob): Promise<ProfileDto>;
  listFriends(): Promise<UserDto[]>;
  /**
   * Profile for one mid, for the profile popup
   * (lineext.friends.profilePopup). Only u… (user, incl.
   * non-friends / self / official accounts), p… (open-chat
   * member) and v… (open-chat bot) are accepted; the host rejects
   * other prefixes before calling. A fresh contacts-store record
   * (24h TTL) is used as-is, otherwise the profile is fetched
   * (u: getContactsV3 -> getContacts, p: getSquareMembers,
   * v: getSquareBot) and persisted. isFriend is never overwritten
   * by the fetch result; isSelf is set for the own u…/p… mid.
   * Unfetchable mids throw PROFILE_POPUP_NOT_FOUND[kind] (the
   * popup must not open); a build without the v… fetch path
   * throws PROFILE_POPUP_BOT_UNSUPPORTED when no record is held.
   */
  getProfileByMid?(mid: string): Promise<UserDto>;
  /**
   * Resolve a LINE ID (searchId, official accounts include the
   * leading @) or a user ticket (friend-add QR / link identifier)
   * to a user (Relation findContactBySearchIdOrTicketV3).
   * isFriend / isSelf are reconciled against the local state;
   * resolving never adds the friend. Throws when nothing matches
   * (unknown id, expired ticket, rate limit -- not distinguished).
   */
  findUserBySearchIdOrTicket?(
    query: { searchId: string } | { ticket: string },
  ): Promise<UserDto>;
  /**
   * Add a u… user as a friend (Relation addFriendByMid), with
   * tracking metadata from the provenance when given. On success
   * the contact is persisted as isFriend and the updated DTO is
   * returned; callers reload the friend list.
   */
  addFriend?(mid: string, provenance?: AddFriendProvenance): Promise<UserDto>;
  listChats(): Promise<ChatDto[]>;
  /** Members of a talk chat (incl. self when known). Optional: extension API. */
  listChatMembers?(chatMid: string): Promise<UserDto[]>;
  /** Room opened: background TTL refresh of that chat only (no-op when fresh). */
  refreshChatOnOpen?(chatMid: string): void;
  /** Profile opened: background TTL refresh of that contact only. */
  refreshContactOnOpen?(mid: string): void;
  /**
   * User cover (プロフィール背景画像) display URL for a user mid
   * (u…), fetched when the profile opens (24h TTL cache, like the
   * contact refresh; never from list display). Null = unset /
   * server default / unavailable; failures also resolve null so
   * the profile keeps its previous display. Source is the home
   * cover REST API -- thrift Profile/Contact have no background
   * field (PROFILE-COVER.md).
   */
  getUserCover?(mid: string): Promise<string | null>;
  /**
   * Group cover (グループ背景画像) display URL for a group chatMid
   * (c…), fetched when the group cover opens; same TTL / null
   * contract as getUserCover. A fetched URL also fills
   * ChatDto.backgroundUrl on later listChats.
   */
  getGroupCover?(chatMid: string): Promise<string | null>;
  /** Pin/unpin a talk chat (server favorite state). */
  setChatPinned?(chatMid: string, pinned: boolean): Promise<void>;
  /** Rename a group/room chat (updateChat NAME). */
  renameChat?(chatMid: string, name: string): Promise<void>;
  /** Pin/unpin an open chat (local only; no server concept). */
  setSquareChatPinned?(squareChatMid: string, pinned: boolean): Promise<void>;
  listMessages(chatMid: string, cursor?: string): Promise<MessagePage>;
  sendText(chatMid: string, text: string, options?: SendOptions): Promise<MessageDto>;
  sendSticker(chatMid: string, packageId: string, stickerId: string, options?: { replyToId?: string }): Promise<MessageDto>;
  /**
   * Send a combination sticker (スタンプアレンジ) by its created id:
   * contentType=STICKER with contentMetadata {CSSTKID: id} only --
   * never the normal STKID/STKPKGID/STKVER form. `imageUrl` is a
   * local display hint for the sent DTO (not sent on the wire).
   */
  sendCombinationSticker?(
    chatMid: string,
    combinationId: string,
    options?: { replyToId?: string; imageUrl?: string },
  ): Promise<MessageDto>;
  // Talk group/room invitation & membership (c… group / r… room).
  inviteIntoChat?(chatMid: string, mids: string[]): Promise<void>;
  cancelChatInvitation?(chatMid: string, mids: string[]): Promise<void>;
  acceptChatInvitation?(chatMid: string): Promise<void>;
  rejectChatInvitation?(chatMid: string): Promise<void>;
  /** Leave a group (deleteSelfFromChat) / room (leaveRoom). */
  deleteSelfFromChat?(chatMid: string): Promise<void>;
  deleteOtherFromChat?(chatMid: string, mids: string[]): Promise<void>;
  /** Current invitation ticket id, or null when none is known/issued. */
  getChatInvitationTicket?(chatMid: string): Promise<string | null>;
  /** Reissue the invitation ticket (old ticket invalidated); returns the new id. */
  reissueChatTicket?(chatMid: string): Promise<string>;
  /** Resolve an invitation ticket to its chat (pre-join preview), null when invalid. */
  findChatByTicket?(ticket: string): Promise<ChatDto | null>;
  acceptChatInvitationByTicket?(chatMid: string, ticket: string): Promise<void>;
  /**
   * Issue own user ticket (Talk generateUserTicket) for the マイQR /
   * friend-add link. Issued with fixed expirationTime/maxUseCount
   * (999999/999999, from the linejs example); the units/semantics of
   * those values are UNVERIFIED against the real server, so the
   * returned Ticket fields are surfaced as-is. Explicit user action
   * only -- never auto-issue (whether reissue invalidates the old
   * ticket is also unverified).
   */
  generateUserTicket?(): Promise<UserTicketDto>;
  markRead(chatMid: string, messageId: string): Promise<void>;
  react(chatMid: string, messageId: string, reaction: ReactionInput): Promise<void>;
  unsend(chatMid: string, messageId: string): Promise<void>;
  // Announcements (アナウンス) of a Talk group/room or SquareChat.
  // `square` selects the SquareChat form; when omitted it is derived
  // from the chatMid prefix (m/t = SquareChat), like markRead/react.
  listAnnouncements?(chatMid: string, square?: boolean): Promise<AnnouncementDto[]>;
  /** Announce an existing message (its text becomes the announcement). */
  createAnnouncement?(chatMid: string, message: MessageDto, square?: boolean): Promise<AnnouncementDto>;
  deleteAnnouncement?(chatMid: string, seq: string, square?: boolean): Promise<void>;
  listSquares(): Promise<SquareDto[]>;
  listSquareChats(): Promise<SquareChatDto[]>;
  listSquareMembers(squareChatMid: string): Promise<UserDto[]>;
  listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage>;
  sendSquareText(squareChatMid: string, text: string, options?: SendOptions): Promise<MessageDto>;
  // Square (OpenChat) profile / member administration / invitation.
  // Member state and role are Square-wide (squareMemberMid), not
  // per-SquareChat. See PROFILE-SQUARE-ADMIN.md §2-§9.
  /** Update own Square profile (display name and/or icon) for one Square. */
  updateSquareProfile?(
    squareMid: string,
    update: { displayName?: string; image?: Blob },
  ): Promise<UserDto>;
  /**
   * Members of a Square filtered by membership state name
   * (JOIN_REQUESTED = approval queue, BANNED = rejoin-ban list,
   * JOINED, LEFT, ...), one page via continuationToken.
   */
  listSquareMembersByState?(
    squareMid: string,
    state: string,
    continuationToken?: string,
  ): Promise<{ members: UserDto[]; continuationToken?: string; totalCount?: number }>;
  /**
   * Set a member's membership state: BANNED (kick + rejoin ban,
   * the official app's 強制退会) or KICK_OUT (kick, rejoin allowed;
   * also the unban transition from BANNED).
   */
  setSquareMemberState?(squareMemberMid: string, state: "BANNED" | "KICK_OUT"): Promise<void>;
  approveSquareMembers?(squareMid: string, mids: string[]): Promise<void>;
  rejectSquareMembers?(squareMid: string, mids: string[]): Promise<void>;
  /** Leave a whole Square (all its chats leave the list). */
  leaveSquare?(squareMid: string): Promise<void>;
  /** Leave one SquareChat (the Square itself stays joined). */
  leaveSquareChat?(squareChatMid: string): Promise<void>;
  /** Grant/revoke co-admin (共同管理者): role CO_ADMIN or MEMBER. */
  setSquareMemberRole?(squareMemberMid: string, role: "CO_ADMIN" | "MEMBER"): Promise<void>;
  listSquareCoAdmins?(squareMid: string): Promise<UserDto[]>;
  /** Invitation link URL for a SquareChat (getInvitationTicketUrl). */
  getSquareInvitationUrl?(squareChatMid: string): Promise<string>;
  /** Invite friends (user mids) into a Square + SquareChat. */
  inviteToSquare?(squareMid: string, squareChatMid: string, mids: string[]): Promise<void>;
  /** Resolve an invitation ticket to its Square + join method (pre-join preview). */
  previewSquareByTicket?(ticket: string): Promise<SquareJoinPreview>;
  /**
   * Join a Square via invitation ticket with the given display
   * name. APPROVAL Squares take options.approvalMessage (answer to
   * the admin question) and land in JOIN_REQUESTED; CODE Squares
   * take options.joinCode. membershipState is the resulting state
   * (JOINED / JOIN_REQUESTED) when the server reports it.
   */
  joinSquareByTicket?(
    ticket: string,
    displayName: string,
    options?: { approvalMessage?: string; joinCode?: string },
  ): Promise<{ squareMid: string; squareChatMid?: string; membershipState?: string }>;
  /** Cover data for a joined Square (SquareService.getSquare). */
  getSquareCover?(squareMid: string): Promise<SquareJoinPreview>;
  /** Create a new OpenChat (SquareService.createSquare via linejs). */
  createSquare?(input: SquareCreateInput): Promise<SquareCreateResult>;
  /**
   * LIFF scheme for the "recently left members" webview
   * (config function.square.left_square_members_webview.scheme),
   * or null when the server config does not carry it.
   */
  getLeftMembersScheme?(squareMid?: string): Promise<string | null>;
  /** Owned sticker/emoji packages (best effort; may be empty). */
  listStickerPackages(): Promise<StickerPackageDto[]>;
  /** Create a combination sticker; returns its id (send via sendCombinationSticker). Talk only. */
  createCombinationSticker?(layouts: CombinationLayout[]): Promise<{ id: string; packageId?: string }>;
  canCreateCombinationSticker?(packageIds: string[]): Promise<{ canCreate: boolean; usablePackageIds: string[] }>;
  // Notes (group / Square; Square notes are per-Square, see NoteScope).
  // Square wire format is APK-derived and not live-verified yet; see
  // src/backend/linejs/note.ts and README. Comments come embedded in
  // NoteDto.comments; there is no comment-list call, and note media
  // is never fetched or displayed (NoteDto.hasMedia only).
  /**
   * One page (NOTE_PAGE_SIZE, newest first) of notes. Without a
   * cursor the first page; with a cursor (last shown note) the next
   * older page. A page shorter than NOTE_PAGE_SIZE is the last one.
   */
  listNotes(scope: NoteScope, cursor?: NoteCursor): Promise<NoteDto[]>;
  getNote(scope: NoteScope, postId: string): Promise<NoteDto>;
  createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto>;
  updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto>;
  deleteNote(scope: NoteScope, postId: string): Promise<void>;
  createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto>;
  likeNote(scope: NoteScope, postId: string): Promise<NoteDto>;
  unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto>;
  // Albums (group / 1:1 talk chats only; Square has none). Media
  // bodies live in album OBS and are fetched as Blobs, never as
  // direct URLs (auth headers are required).
  listAlbums(chatMid: string): Promise<AlbumDto[]>;
  listAlbumMedia(chatMid: string, albumId: string): Promise<AlbumMediaDto[]>;
  createAlbum(chatMid: string, input: AlbumInput): Promise<AlbumDto>;
  renameAlbum(chatMid: string, albumId: string, title: string): Promise<AlbumDto>;
  deleteAlbum(chatMid: string, albumId: string): Promise<void>;
  /** Upload files to album OBS and register them; returns the refreshed media list. */
  addAlbumMedia(
    chatMid: string,
    albumId: string,
    files: File[],
    options?: MediaTransferOptions,
  ): Promise<AlbumMediaDto[]>;
  deleteAlbumMedia(chatMid: string, albumId: string, mediaIds: string[]): Promise<void>;
  downloadAlbumMedia(
    chatMid: string,
    albumId: string,
    media: AlbumMediaDto,
    options?: MediaTransferOptions,
  ): Promise<Blob>;
  /** Issue a LIFF view (endpoint URL + tokens) for in-app display. */
  issueLiffView(liffId: string, chatMid?: string): Promise<LiffViewDto>;
  /** LINE-provided ChatApps (getMyChatapps); poll LIFF id is resolved from this. */
  getChatapps(): Promise<ChatappDto[]>;
  /**
   * Raw linejs-types-shaped struct for the debug.raw extension scope.
   * Implementations must strip tokens / E2EE keys; message `chunks`
   * are reported as lengths only (ciphertext/key material never leave
   * the backend). Optional: hosts fall back to normalized data.
   */
  getRawData?(target: RawTarget): Promise<unknown>;
  downloadMedia(message: MessageDto, options?: MediaTransferOptions): Promise<Blob>;
  uploadMedia(chatMid: string, file: File, options?: MediaTransferOptions): Promise<MessageDto>;
  /**
   * All persisted storage entries, authToken / refreshToken / E2EE keys
   * included (設定 > storage export). Credential material: the UI warns
   * before download and values must never be logged.
   */
  exportStorage(): Promise<Record<string, unknown>>;
  /**
   * Import storage entries (already format-validated by the UI layer).
   * Returns the number of imported keys. Caller should reload the app
   * afterwards so the session is rebuilt from the imported values.
   */
  importStorage(entries: Record<string, unknown>, mode: StorageImportMode): Promise<number>;
  subscribe(handler: (event: BackendEvent) => void): () => void;
  dispose(): void;
}
