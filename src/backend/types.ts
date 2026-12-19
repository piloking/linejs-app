// LineBackend adapter contract. UI depends only on this file (DTO + events).
// E2EE is linejs backend's responsibility: DTOs are already decrypted;
// failures surface as MessageDto.e2eeState, never as raw chunks/keys.

export type DeviceKind = "IOSIPAD" | "DESKTOPWIN" | "DESKTOPMAC" | "ANDROIDSECONDARY";
export type LegyMode = "auto" | "always" | "never";
export type LoginV3Mode = "follow" | "on" | "off";
export type ObsMode = "disabled" | "proxy" | "direct";

export interface ConnectionSettings {
  /** Host whose error page the bookmarklet is launched on. */
  launchHost: string;
  /** RPC endpoint host. Empty string = follow launchHost. May include scheme+port for legy-mock-proxy (http://127.0.0.1:PORT). */
  endpoint: string;
  legyMode: LegyMode;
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
  legyEndpoint: "https://gf.line.naver.jp/enc",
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
}

export type MessageKind =
  | "text" | "sticker" | "image" | "video" | "audio" | "file"
  | "location" | "contact" | "call" | "system" | "unknown";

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
  reactions?: { mid: string; reaction: string }[];
  replyToId?: string;
  readByCount?: number;
  unsent?: boolean;
}

export interface MessagePage {
  messages: MessageDto[]; // oldest -> newest
  nextCursor?: string;
}

export interface SquareDto { mid: string; name: string; pictureUrl?: string; memberCount?: number }
export interface SquareChatDto { mid: string; squareMid: string; name: string; unreadCount: number; lastMessageText?: string; lastMessageAt?: number }

/** Note (ノート) scope: a group chat, or a Square chat. */
export interface NoteScope {
  kind: "group" | "square";
  /** Group chatMid for kind="group", squareChatMid for kind="square". */
  chatMid: string;
}

export interface NoteDto {
  postId: string;
  chatMid: string;
  title: string;
  body: string;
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

export interface NoteInput { title: string; body: string }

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

export interface SendOptions { replyToId?: string }

export interface LineBackend {
  readonly kind: "linejs" | "mock";
  applySettings(settings: ConnectionSettings): Promise<void>;
  restoreSession(): Promise<SessionState>;
  loginWithQr(events: LoginEvents): Promise<SessionState>;
  loginWithPassword(email: string, password: string, events: LoginEvents): Promise<SessionState>;
  loginWithToken(token: string): Promise<SessionState>;
  logout(): Promise<void>;
  getProfile(): Promise<ProfileDto>;
  listFriends(): Promise<UserDto[]>;
  listChats(): Promise<ChatDto[]>;
  /** Members of a talk chat (incl. self when known). Optional: extension API. */
  listChatMembers?(chatMid: string): Promise<UserDto[]>;
  listMessages(chatMid: string, cursor?: string): Promise<MessagePage>;
  sendText(chatMid: string, text: string, options?: SendOptions): Promise<MessageDto>;
  sendSticker(chatMid: string, packageId: string, stickerId: string): Promise<MessageDto>;
  markRead(chatMid: string, messageId: string): Promise<void>;
  react(chatMid: string, messageId: string, reaction: string): Promise<void>;
  unsend(chatMid: string, messageId: string): Promise<void>;
  listSquares(): Promise<SquareDto[]>;
  listSquareChats(): Promise<SquareChatDto[]>;
  listSquareMembers(squareChatMid: string): Promise<UserDto[]>;
  listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage>;
  sendSquareText(squareChatMid: string, text: string): Promise<MessageDto>;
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
  downloadMedia(message: MessageDto): Promise<Blob>;
  uploadMedia(chatMid: string, file: File): Promise<MessageDto>;
  subscribe(handler: (event: BackendEvent) => void): () => void;
  dispose(): void;
}
