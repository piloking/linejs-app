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
}

export interface ChatDto {
  mid: string;
  type: "user" | "group" | "room";
  name: string;
  pictureUrl?: string;
  memberCount?: number;
  unreadCount: number;
  lastMessageText?: string;
  lastMessageAt?: number;
  pinned?: boolean;
  /** Notification muted (group/room: Chat.notificationDisabled). */
  muted?: boolean;
  /** Last message mentions the logged-in user (chatlistItem mention). */
  mentioned?: boolean;
}

export type MessageKind =
  | "text" | "sticker" | "image" | "video" | "audio" | "file"
  | "location" | "contact" | "call" | "system" | "flex" | "unknown";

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
  sticker?: { packageId: string; stickerId: string; imageUrl: string; animationUrl?: string };
  media?: { fileName?: string; size?: number; durationSec?: number; previewUrl?: string };
  reactions?: {
    mid: string;
    /** Unicode emoji for predefined reactions; "" for paid reactions. */
    reaction: string;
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
}

export interface MessagePage {
  messages: MessageDto[]; // oldest -> newest
  nextCursor?: string;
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
    (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0)
  );
}

/** Talk list sort modes (UI switchable, persisted; default "unread"). */
export type ChatSortMode = "unread" | "recent" | "unreadOnly";

export function compareChatsByRecent(a: ChatDto, b: ChatDto): number {
  return (
    Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
    (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0)
  );
}

export function applyChatSort(chats: ChatDto[], mode: ChatSortMode): ChatDto[] {
  if (mode === "recent") return [...chats].sort(compareChatsByRecent);
  if (mode === "unreadOnly") return chats.filter((c) => c.unreadCount > 0).sort(compareChatsByUnread);
  return [...chats].sort(compareChatsByUnread);
}

export interface SquareDto { mid: string; name: string; pictureUrl?: string; memberCount?: number }
export interface SquareChatDto { mid: string; squareMid: string; name: string; pictureUrl?: string; unreadCount: number; lastMessageText?: string; lastMessageAt?: number; mentioned?: boolean; pinned?: boolean }

/**
 * SquareChat list order (APK SquareTabViewModel): pinned chats first
 * (stable), then last message time descending. Unread count does not
 * affect the order.
 */
export function compareSquareChats(a: SquareChatDto, b: SquareChatDto): number {
  return (
    Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
    (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0)
  );
}

/** Note (ノート) scope: a group chat, or a Square chat. */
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

export interface NoteScope {
  kind: "group" | "square";
  /** Group chatMid for kind="group", squareChatMid for kind="square". */
  chatMid: string;
}

export interface NoteDto {
  postId: string;
  chatMid: string;
  /** Note text only; notes have no title concept. */
  text: string;
  authorMid: string;
  authorName: string;
  createdAt: number;
  updatedAt: number;
  likeCount: number;
  likedByMe: boolean;
  commentCount: number;
}

export interface NoteCommentDto {
  commentId: string;
  postId: string;
  authorMid: string;
  authorName: string;
  text: string;
  createdAt: number;
}

export interface NoteInput { text: string }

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

export interface LineBackend {
  readonly kind: "linejs" | "mock";
  applySettings(settings: ConnectionSettings): Promise<void>;
  restoreSession(): Promise<SessionState>;
  loginWithQr(events: LoginEvents): Promise<SessionState>;
  loginWithPassword(email: string, password: string, events: LoginEvents): Promise<SessionState>;
  loginWithToken(token: string): Promise<SessionState>;
  logout(): Promise<void>;
  /** Stop/resume background sync (PUSH subscription + polling). */
  setSyncEnabled?(enabled: boolean): void;
  readonly syncEnabled?: boolean;
  getProfile(): Promise<ProfileDto>;
  listFriends(): Promise<UserDto[]>;
  listChats(): Promise<ChatDto[]>;
  /** Members of a talk chat (incl. self when known). Optional: extension API. */
  listChatMembers?(chatMid: string): Promise<UserDto[]>;
  listMessages(chatMid: string, cursor?: string): Promise<MessagePage>;
  sendText(chatMid: string, text: string, options?: SendOptions): Promise<MessageDto>;
  sendSticker(chatMid: string, packageId: string, stickerId: string): Promise<MessageDto>;
  markRead(chatMid: string, messageId: string): Promise<void>;
  react(chatMid: string, messageId: string, reaction: ReactionInput): Promise<void>;
  unsend(chatMid: string, messageId: string): Promise<void>;
  listSquares(): Promise<SquareDto[]>;
  listSquareChats(): Promise<SquareChatDto[]>;
  listSquareMembers(squareChatMid: string): Promise<UserDto[]>;
  listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage>;
  sendSquareText(squareChatMid: string, text: string, options?: SendOptions): Promise<MessageDto>;
  /** Owned sticker/emoji packages (best effort; may be empty). */
  listStickerPackages(): Promise<StickerPackageDto[]>;
  /** Create a combination sticker; returns its id (send as normal sticker). Talk only. */
  createCombinationSticker?(layouts: CombinationLayout[]): Promise<{ id: string; packageId?: string }>;
  canCreateCombinationSticker?(packageIds: string[]): Promise<{ canCreate: boolean; usablePackageIds: string[] }>;
  // Notes (group / Square). Real-server wire format is unverified; see
  // src/backend/linejs/note.ts and README.
  listNotes(scope: NoteScope): Promise<NoteDto[]>;
  getNote(scope: NoteScope, postId: string): Promise<NoteDto>;
  createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto>;
  updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto>;
  deleteNote(scope: NoteScope, postId: string): Promise<void>;
  listNoteComments(scope: NoteScope, postId: string): Promise<NoteCommentDto[]>;
  createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto>;
  likeNote(scope: NoteScope, postId: string): Promise<NoteDto>;
  unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto>;
  /** Issue a LIFF view (endpoint URL + tokens) for in-app display. */
  issueLiffView(liffId: string, chatMid?: string): Promise<LiffViewDto>;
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
