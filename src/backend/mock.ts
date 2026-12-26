// MockBackend: in-memory LineBackend for UI development / display checks.
// No network except OBS proxy mode, which really fetches the configured
// proxy URL (so a misconfigured proxy surfaces as an error, like the real
// backend). All data is fictional and deterministic apart from timestamps
// (relative to construction time) and the login PIN.
import {
  chatDisplayName,
  chatLastMessageAt,
  compareChatsByUnread,
  compareSquareChats,
  createAbortError,
  createQrCodeTimeoutError,
  DEFAULT_SETTINGS,
  NOTE_PAGE_SIZE,
  noteHomeId,
  PROFILE_POPUP_NOT_FOUND,
  type AddFriendProvenance,
  type AlbumDto,
  type AlbumInput,
  type AlbumMediaDto,
  type AnnouncementDto,
  type BackendEvent,
  type ChatDto,
  type ChatappDto,
  type ConnectionSettings,
  type LiffViewDto,
  type LineBackend,
  type LoginEvents,
  type MediaTransferOptions,
  type MessageDto,
  type MessagePage,
  type NoteCommentDto,
  type NoteCursor,
  type NoteDto,
  type NoteInput,
  type NoteScope,
  type ProfileDto,
  type CombinationLayout,
  type RawTarget,
  type ReactionInput,
  type SendOptions,
  type SessionState,
  type SquareChatDto,
  type SquareCreateInput,
  type SquareCreateResult,
  type SquareDto,
  type SquareJoinPreview,
  type StickerPackageDto,
  type StorageImportMode,
  type UserDto,
  type UserTicketDto,
} from "./types";
import { buildDecorationMetadata, textDecorations } from "./linejs/dto";
import { BrowserStorage } from "./linejs/storage";
import { appFetch } from "../fetch-router";

export interface MockBackendOptions {
  /** Delay before the QR login PIN is shown. Default 1200ms. */
  qrPinDelayMs?: number;
  /** Delay before QR login completes. Default 3000ms. */
  qrReadyDelayMs?: number;
  /**
   * QR expiry simulation: the first `qrExpireTimes` QR attempts reject
   * with the checkQrCodeVerified TimeoutError after this delay
   * (default qrReadyDelayMs) instead of becoming ready, so the UI's
   * auto-reissue path is reproducible. Later attempts succeed.
   */
  qrExpireDelayMs?: number;
  /** Number of QR attempts that expire; default 1 when qrExpireDelayMs is set, else 0. */
  qrExpireTimes?: number;
  /** Delay before password login shows a PIN / completes. Default 600/1400ms. */
  passwordPinDelayMs?: number;
  passwordReadyDelayMs?: number;
  /** Delay before token login completes. Default 400ms. */
  tokenReadyDelayMs?: number;
  /** Delay before the peer's automatic reply. Default 2000ms. */
  replyDelayMs?: number;
  /** listMessages page size. Default 50. */
  messagePageSize?: number;
  /** Clock override (tests). */
  now?: () => number;
  /** fetch override (tests / OBS proxy checks). */
  fetchFn?: typeof fetch;
  /** Extra history messages seeded into the first chat (virtual list checks). */
  bulkHistory?: number;
  /** Extra chats seeded (virtual list checks). */
  bulkChats?: number;
}

const SELF: ProfileDto = {
  mid: "u-self",
  displayName: "自分（モック）",
  statusMessage: "MockBackend で表示確認中",
};

const FRIENDS: UserDto[] = [
  { mid: "u-aoi", displayName: "佐藤 葵", statusMessage: "よろしく！", isFriend: true },
  { mid: "u-ken", displayName: "鈴木 健", statusMessage: "仕事中", isFriend: true },
  { mid: "u-misaki", displayName: "高橋 美咲", isFriend: true },
  { mid: "u-sho", displayName: "田中 翔", statusMessage: "ランニング中", isFriend: true },
  { mid: "u-rin", displayName: "伊藤 凛", isFriend: true },
  { mid: "u-daisuke", displayName: "渡辺 大輔", statusMessage: "出張中", isFriend: true },
  { mid: "u-yui", displayName: "山本 結衣", isFriend: true },
  { mid: "u-yuma", displayName: "中村 悠真", statusMessage: "ゲーム中", isFriend: true },
];

/**
 * Non-friend user: absent from listFriends / listChats, resolvable
 * only by mid lookup (getProfileByMid, the mock counterpart of the
 * real backend's getContactsV3 -> getContacts chain). Profile-popup
 * QA for the 「友だち一覧にいません」 display.
 */
const NON_FRIEND_USER: UserDto = {
  mid: "u-stranger",
  displayName: "非友達ユーザー（モック）",
  statusMessage: "友だち一覧にはいないモックユーザー",
  isFriend: false,
};

/**
 * Friend-add seeds (findUserBySearchIdOrTicket): the non-friend
 * resolves by LINE ID mock_stranger (same userid as the
 * legy-mock-proxy seed) and by user ticket mock-user-ticket-1;
 * mock_self resolves to oneself. Adding moves the user into
 * listFriends for this instance only.
 */
const MOCK_SEARCH_IDS: Record<string, string> = {
  mock_stranger: NON_FRIEND_USER.mid,
  mock_self: SELF.mid,
};
const MOCK_USER_TICKETS: Record<string, string> = {
  "mock-user-ticket-1": NON_FRIEND_USER.mid,
};

/** Official account: 1:1 chat peer, not in the friend list. */
const OFFICIAL_USER: UserDto = {
  mid: "u-official",
  displayName: "公式アカウント（モック）",
  statusMessage: "モックの公式アカウント",
  isFriend: false,
  isOfficial: true,
};

/**
 * Square members resolvable only by mid lookup (getProfileByMid).
 * The joined-member lists (squareMembers / squareRegistry) reuse
 * u… mids and only carry p… seeds for JOIN_REQUESTED / BANNED /
 * LEFT, so a normal JOINED p… member (and own p… member) live
 * here instead of changing those lists (existing QA counts them).
 */
const PROFILE_SQUARE_MEMBERS: UserDto[] = [
  {
    mid: "p-mock-member",
    displayName: "オープンチャットメンバー（モック）",
    isFriend: false,
    role: "MEMBER",
    membershipState: "JOINED",
  },
  {
    mid: "p-mock-self",
    displayName: SELF.displayName,
    isFriend: false,
    isSelf: true,
    role: "MEMBER",
    membershipState: "JOINED",
  },
];

/**
 * Square bot (v… mid): not a SquareMember on the real server;
 * name/icon come from getSquareBot and it rides in the members
 * list for sender/mention/member-list resolution (isBot).
 */
const MOCK_BOT: UserDto = {
  mid: "v-mock-bot",
  displayName: "お知らせBot（モック）",
  pictureUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='104' height='104'%3E%3Crect width='104' height='104' fill='%237c3aed'/%3E%3Ctext x='52' y='66' font-size='44' text-anchor='middle' fill='white'%3EB%3C/text%3E%3C/svg%3E",
  isFriend: false,
  isBot: true,
};

const REPLY_TEXTS = [
  "了解！",
  "なるほど、それいいね",
  "OK、確認したよ",
  "ありがとう！",
  "あとで詳しく聞かせて",
];

const IMAGE_PLACEHOLDER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240">` +
      `<rect width="100%" height="100%" fill="#06c755"/>` +
      `<text x="50%" y="50%" font-size="20" fill="#fff" text-anchor="middle">mock image</text></svg>`,
  );

const stickerUrl = (stickerId: string) =>
  `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerId}/android/sticker.png`;

/**
 * Seed cover (背景画像) display URL: wide gradient SVG data URI.
 * The label stays readable in the encoded URI so mock QA can assert
 * the background actually switched to the cover image.
 */
const mockCoverUrl = (label: string, from: string, to: string) =>
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450">` +
      `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>` +
      `</linearGradient></defs>` +
      `<rect width="100%" height="100%" fill="url(#g)"/>` +
      `<text x="50%" y="50%" font-size="36" fill="#fff" text-anchor="middle">${label}</text></svg>`,
  );

/** Seed covers by mid; mids absent here have no cover (null). */
const MOCK_USER_COVERS: Record<string, string> = {
  "u-aoi": mockCoverUrl("mock-user-cover", "#f59e0b", "#ef4444"),
  [SELF.mid]: mockCoverUrl("mock-self-cover", "#06c755", "#0ea5e9"),
  // Non-friend cover: profile popup shows it like a friend's.
  [NON_FRIEND_USER.mid]: mockCoverUrl("mock-stranger-cover", "#0ea5e9", "#7c3aed"),
};
const MOCK_GROUP_COVERS: Record<string, string> = {
  "c-group-dev": mockCoverUrl("mock-group-cover", "#7c3aed", "#db2777"),
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Display URL for an uploaded mock image (object URL when available). */
const mockBlobUrl = (file: Blob): string =>
  typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
    ? URL.createObjectURL(file)
    : IMAGE_PLACEHOLDER;

interface SeedMessage {
  fromMid: string;
  kind?: MessageDto["kind"];
  text?: string;
  minutesAgo: number;
  e2eeState?: MessageDto["e2eeState"];
  stickerId?: string;
  reactions?: MessageDto["reactions"];
  readByCount?: number;
  decorations?: MessageDto["decorations"];
  flex?: MessageDto["flex"];
  note?: MessageDto["note"];
  contact?: MessageDto["contact"];
  rich?: MessageDto["rich"];
  /** Index (within the same seed list) of the quoted original. */
  replyToIndex?: number;
  /** Raw quoted-original id (e.g. an unloaded/missing original). */
  replyToId?: string;
  unsent?: boolean;
  media?: MessageDto["media"];
}

const flexBubble = (title: string, body: string, buttonLabel: string, uri: string) => ({
  type: "bubble",
  body: {
    type: "box",
    layout: "vertical",
    contents: [
      { type: "text", text: title, weight: "bold", size: "lg" },
      { type: "text", text: body, wrap: true, margin: "md" },
    ],
  },
  footer: {
    type: "box",
    layout: "vertical",
    contents: [
      {
        type: "button",
        style: "primary",
        action: { type: "uri", label: buttonLabel, uri },
      },
    ],
  },
});

export class MockBackend implements LineBackend {
  readonly kind = "mock" as const;

  private settings: ConnectionSettings;
  private readonly opts: Required<Omit<MockBackendOptions, "now" | "fetchFn" | "bulkHistory" | "bulkChats" | "qrExpireDelayMs" | "qrExpireTimes">>;
  private readonly qrExpireDelayMs: number | undefined;
  private qrExpireTimesLeft: number;
  /** Latest login attempt; superseded attempts never move the session. */
  private loginGeneration = 0;
  private readonly nowFn: () => number;
  private readonly fetchFn: typeof fetch;

  private session: SessionState = { status: "logged-out" };
  syncEnabled = true;

  setSyncEnabled(enabled: boolean): void {
    this.syncEnabled = enabled;
    this.emit({ type: "connection", connected: enabled });
  }
  /** Same BrowserStorage as the real backend, so 設定 > storage works in mock QA. */
  private readonly storage = new BrowserStorage();
  private handlers = new Set<(event: BackendEvent) => void>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private pendingLoginRejects = new Set<(err: Error) => void>();
  private seq = 0;
  private replySeq = 0;
  private disposed = false;

  private chats: ChatDto[];
  private messages = new Map<string, MessageDto[]>();
  /** Peer mids that can auto-reply in each chat (rotated). */
  private chatPeers = new Map<string, string[]>();
  private squares: SquareDto[];
  private squareChats: SquareChatDto[];
  private squareMembers = new Map<string, UserDto[]>();
  private squareMessages = new Map<string, MessageDto[]>();
  /** Notes keyed by `${scope.kind}:${noteHomeId(scope)}` (Square: per-Square); comments embedded. */
  private notes = new Map<string, NoteDto[]>();
  /** Announcements keyed by chatMid (Talk group/room or SquareChat). */
  private announcements = new Map<string, AnnouncementDto[]>();
  private announcementSeq = 0;
  /** Albums keyed by chatMid (group / 1:1 only), media embedded. */
  private albums = new Map<string, { album: AlbumDto; media: AlbumMediaDto[] }[]>();
  /** Album media bodies kept locally so download/display round-trips (mock). */
  private albumMediaBlobs = new Map<string, Blob>();
  private combinations = new Map<string, CombinationLayout[]>();
  /** Uploaded media kept locally so download/display round-trips (mock). */
  private localMedia = new Map<string, Blob>();
  /** Own profile (instance copy; SELF stays the seed template). */
  private profile: ProfileDto = clone(SELF);
  /** Mids added as friends via addFriend (instance state). */
  private addedFriendMids = new Set<string>();
  /**
   * Square-wide member registry (role / membershipState), keyed by
   * squareMid. Chat member lists (squareMembers) use the same mids
   * for joined members so admin actions line up with the room list;
   * approval-queue / banned / left entries exist only here.
   */
  private squareRegistry = new Map<string, UserDto[]>();
  /** Friends invited to a Square but not yet joined, by squareMid. */
  private squareInvitees = new Map<string, string[]>();
  /** Talk group invitees by chatMid (mirrored onto ChatDto.inviteeMids). */
  private chatInvitees = new Map<string, string[]>();

  constructor(settings: ConnectionSettings = DEFAULT_SETTINGS, options: MockBackendOptions = {}) {
    this.settings = { ...settings };
    this.opts = {
      qrPinDelayMs: options.qrPinDelayMs ?? 1200,
      qrReadyDelayMs: options.qrReadyDelayMs ?? 3000,
      passwordPinDelayMs: options.passwordPinDelayMs ?? 600,
      passwordReadyDelayMs: options.passwordReadyDelayMs ?? 1400,
      tokenReadyDelayMs: options.tokenReadyDelayMs ?? 400,
      replyDelayMs: options.replyDelayMs ?? 2000,
      messagePageSize: options.messagePageSize ?? 50,
    };
    this.qrExpireDelayMs = options.qrExpireDelayMs;
    this.qrExpireTimesLeft =
      options.qrExpireTimes ?? (options.qrExpireDelayMs !== undefined ? 1 : 0);
    this.nowFn = options.now ?? (() => Date.now());
    this.fetchFn = options.fetchFn ?? appFetch;

    const now = this.nowFn();
    this.chats = [
      { mid: "c-aoi", type: "user", name: "佐藤 葵", unreadCount: 2, pinned: true },
      // Chat with oneself: DTO name becomes Keepメモ in listChats.
      { mid: SELF.mid, type: "user", name: SELF.displayName, unreadCount: 0 },
      { mid: "c-ken", type: "user", name: "鈴木 健", unreadCount: 0 },
      { mid: "c-misaki", type: "user", name: "高橋 美咲", unreadCount: 1 },
      { mid: "c-group-dev", type: "group", name: "開発チーム", memberCount: 5, unreadCount: 3, muted: true,
        inviteeMids: ["u-yuma"], invitationTicket: "mock-ticket-group-dev" },
      { mid: "c-group-family", type: "group", name: "家族", memberCount: 4, unreadCount: 0,
        invitationTicket: "mock-ticket-group-family" },
      { mid: "c-room-lunch", type: "room", name: "ランチ調整", memberCount: 3, unreadCount: 0 },
      { mid: OFFICIAL_USER.mid, type: "user", name: OFFICIAL_USER.displayName, unreadCount: 1, isOfficial: true },
    ];
    this.chatPeers.set("c-aoi", ["u-aoi"]);
    this.chatPeers.set(SELF.mid, [SELF.mid]);
    this.chatPeers.set("c-ken", ["u-ken"]);
    this.chatPeers.set("c-misaki", ["u-misaki"]);
    this.chatPeers.set("c-group-dev", ["u-ken", "u-misaki", "u-sho", "u-rin"]);
    this.chatPeers.set("c-group-family", ["u-yui", "u-yuma", "u-aoi"]);
    this.chatPeers.set("c-room-lunch", ["u-ken", "u-aoi"]);
    this.chatPeers.set("u-official", ["u-official"]);

    const seed = (chatMid: string, list: SeedMessage[]) => {
      this.messages.set(chatMid, this.makeSeedList(chatMid, list, now));
    };
    seed("u-official", [
      { fromMid: "u-official", text: "公式アカウントへようこそ（モック）", minutesAgo: 2880 },
      { fromMid: "u-official", text: "新着情報があります（モック）", minutesAgo: 1440 },
      { fromMid: "u-official", text: "公式アカウントからのお知らせ（モック）", minutesAgo: 30 },
    ]);
    seed("c-aoi", [
      { fromMid: "u-aoi", text: "おはよう！今日の予定どうする？", minutesAgo: 180, e2eeState: "decrypted" },
      { fromMid: SELF.mid, text: "昼からなら空いてるよ", minutesAgo: 175, e2eeState: "decrypted", readByCount: 1 },
      { fromMid: "u-aoi", kind: "sticker", stickerId: "1", minutesAgo: 170, e2eeState: "decrypted" },
      { fromMid: "u-aoi", text: "じゃあ13時に駅前で！", minutesAgo: 12, e2eeState: "decrypted" },
      { fromMid: "u-aoi", text: "遅れそうだったら連絡してね", minutesAgo: 10, e2eeState: "decrypted" },
    ]);
    seed(SELF.mid, [
      { fromMid: SELF.mid, text: "買い物リスト: 牛乳、卵", minutesAgo: 90, e2eeState: "decrypted", readByCount: 1 },
    ]);
    seed("c-ken", [
      { fromMid: "u-ken", text: "資料送ったよ、確認お願い", minutesAgo: 300, e2eeState: "decrypted" },
      { fromMid: SELF.mid, text: "ありがとう、見てみる", minutesAgo: 290, e2eeState: "decrypted", readByCount: 1 },
      // Decryption failure surfaces as e2eeState, never as raw chunks.
      { fromMid: "u-ken", text: undefined, minutesAgo: 280, e2eeState: "failed" },
      { fromMid: "u-ken", text: "さっきのは鍵が合わなかったみたい。再送するね", minutesAgo: 275, e2eeState: "decrypted" },
    ]);
    seed("c-misaki", [
      { fromMid: "u-misaki", text: "この前の写真送るね", minutesAgo: 1500, e2eeState: "decrypted" },
      {
        fromMid: "u-misaki",
        kind: "image",
        minutesAgo: 1495,
        e2eeState: "decrypted",
      },
      { fromMid: SELF.mid, text: "いい写真！保存した", minutesAgo: 1400, e2eeState: "decrypted", readByCount: 1 },
      { fromMid: "u-misaki", text: "また撮りに行こう", minutesAgo: 60, e2eeState: "decrypted" },
    ]);
    seed("c-group-dev", [
      { fromMid: "u-ken", kind: "system", text: "伊藤 凛がグループに参加しました", minutesAgo: 2880 },
      { fromMid: "u-misaki", text: "明日のレビュー、10時からでいいですか？", minutesAgo: 240 },
      { fromMid: "u-sho", text: "大丈夫です", minutesAgo: 235, reactions: [{ mid: "u-misaki", reaction: "👍", atMillis: now - 230 * 60000 }, { mid: "u-aoi", reaction: "", atMillis: now - 229 * 60000, paid: { productId: "mock-emoji-1", emojiId: "3", imageUrl: "https://stickershop.line-scdn.net/sticonshop/v1/sticon/mock-emoji-1/android/3.png" } }] },
      { fromMid: SELF.mid, text: "資料は共有ドライブに上げました", minutesAgo: 230, readByCount: 3 },
      { fromMid: "u-rin", text: "ありがとうございます！", minutesAgo: 45, e2eeState: "no-key" },
      { fromMid: "u-ken", text: "では明日よろしくお願いします", minutesAgo: 40 },
      { fromMid: "u-misaki", kind: "sticker", stickerId: "2", minutesAgo: 38 },
      {
        fromMid: "u-ken",
        text: "@自分（モック） レビュー資料の確認お願いします",
        minutesAgo: 30,
        decorations: [
          { text: "@自分（モック）", mention: { mid: SELF.mid, self: true } },
          { text: " レビュー資料の確認お願いします" },
        ],
      },
      {
        fromMid: "u-aoi",
        text: "ありがとう (emoji) また明日",
        minutesAgo: 28,
        decorations: [
          { text: "ありがとう " },
          {
            text: "(emoji)",
            emoji: {
              productId: "mock-emoji-1",
              sticonId: "1",
              url: "https://stickershop.line-scdn.net/sticonshop/v1/sticon/mock-emoji-1/android/1.png",
            },
          },
          { text: " また明日" },
        ],
      },
      {
        fromMid: "u-sho",
        kind: "flex",
        text: "モックFlexのお知らせ",
        minutesAgo: 26,
        flex: {
          altText: "モックFlexのお知らせ",
          contents: flexBubble("お知らせ", "Flex Message の表示確認用バブルです。", "開く", "https://example.com/"),
        },
      },
      {
        fromMid: "u-rin",
        kind: "flex",
        text: "カルーセルFlex",
        minutesAgo: 24,
        flex: {
          altText: "カルーセルFlex",
          contents: {
            type: "carousel",
            contents: [
              flexBubble("カード1", "カルーセル1枚目", "詳細", "https://example.com/1"),
              flexBubble("カード2", "カルーセル2枚目", "詳細", "https://example.com/2"),
            ],
          },
        },
      },
      {
        // Malicious flex: script-ish text and a javascript: URI must not run.
        fromMid: "u-daisuke",
        kind: "flex",
        text: "悪意あるFlex（モック）",
        minutesAgo: 22,
        flex: {
          altText: "悪意あるFlex（モック）",
          contents: flexBubble(
            "<script>window.__flexXss=1</script>",
            "<img src=x onerror=window.__flexXss=2>",
            "押すな",
            "javascript:window.__flexXss=3",
          ),
        },
      },
      // Reply display seeds (official replyMessageContent form): quoted
      // originals of each kind + replies to them. Indices below count
      // from the start of this seed list (12 = the text original).
      { fromMid: "u-ken", text: "リプライ確認用の元メッセージです。長い文章でも引用プレビューは2行まで表示されて省略されます。", minutesAgo: 20 },
      { fromMid: "u-misaki", text: "テキスト引用への返信です", minutesAgo: 19, replyToIndex: 12 },
      { fromMid: "u-sho", kind: "image", text: "画像のキャプション", minutesAgo: 18 },
      { fromMid: "u-rin", text: "画像引用への返信です", minutesAgo: 17, replyToIndex: 14 },
      { fromMid: "u-ken", kind: "video", text: "動画です", minutesAgo: 16, media: { fileName: "mock-video.mp4", size: 2048, durationSec: 12, previewUrl: IMAGE_PLACEHOLDER } },
      { fromMid: "u-misaki", text: "動画引用への返信です", minutesAgo: 15, replyToIndex: 16 },
      { fromMid: "u-sho", kind: "sticker", stickerId: "3", text: "スタンプ", minutesAgo: 14 },
      { fromMid: "u-rin", text: "スタンプ引用への返信です", minutesAgo: 13, replyToIndex: 18 },
      { fromMid: "u-ken", kind: "file", text: "資料ファイル", minutesAgo: 12, media: { fileName: "資料.pdf", size: 12345 } },
      { fromMid: "u-misaki", text: "ファイル引用への返信です", minutesAgo: 11, replyToIndex: 20 },
      { fromMid: "u-sho", kind: "audio", text: "音声です", minutesAgo: 10, media: { fileName: "mock-audio.m4a", size: 4096, durationSec: 5 } },
      { fromMid: "u-rin", text: "音声引用への返信です", minutesAgo: 9, replyToIndex: 22 },
      { fromMid: "u-ken", text: "取り消される元メッセージ", minutesAgo: 8, unsent: true },
      { fromMid: "u-misaki", text: "取消済み引用への返信です", minutesAgo: 7, replyToIndex: 24 },
      { fromMid: "u-sho", text: "未取得引用への返信です", minutesAgo: 6, replyToId: "m-missing-original" },
      { fromMid: SELF.mid, text: "自分のリプライです", minutesAgo: 5, readByCount: 3, replyToIndex: 12 },
      { fromMid: "u-rin", kind: "sticker", stickerId: "4", minutesAgo: 4, replyToIndex: 12 },
      {
        fromMid: "u-aoi",
        text: "(emoji)",
        minutesAgo: 3,
        decorations: [{
          text: "(emoji)",
          emoji: {
            productId: "mock-emoji-1",
            sticonId: "2",
            url: "https://stickershop.line-scdn.net/sticonshop/v1/sticon/mock-emoji-1/android/2.png",
          },
        }],
      },
      { fromMid: "u-ken", text: "LINE絵文字引用への返信です", minutesAgo: 2, replyToIndex: 29 },
      // CONTACT (13) / RICH (17) display seeds: friend form,
      // non-friend form (getProfileByMid resolves u-stranger),
      // vCard form, rich image map (web/clipboard/sendMessage/
      // postback quadrants), and a broken-markup rich fallback.
      {
        fromMid: "u-ken", kind: "contact", text: "佐藤 葵", minutesAgo: 1.9,
        contact: { mid: "u-aoi", displayName: "佐藤 葵" },
      },
      {
        fromMid: "u-misaki", kind: "contact", text: NON_FRIEND_USER.displayName, minutesAgo: 1.8,
        contact: { mid: NON_FRIEND_USER.mid, displayName: NON_FRIEND_USER.displayName },
      },
      {
        fromMid: "u-sho", kind: "contact", text: "電話帳 太郎（モック）", minutesAgo: 1.7,
        contact: {
          displayName: "電話帳 太郎（モック）",
          vCard: "BEGIN:VCARD\nVERSION:3.0\nFN:電話帳 太郎（モック）\nTEL;TYPE=CELL:090-0000-0000\nEMAIL:taro@example.com\nEND:VCARD",
        },
      },
      {
        fromMid: "u-rin", kind: "rich", text: "モックリッチメッセージ", minutesAgo: 1.6,
        rich: {
          altText: "モックリッチメッセージ",
          downloadUrl: "https://example.com/mock-rich",
          markup: {
            canvas: { width: 1040, height: 650, initialScene: "scene1" },
            images: {
              image1: { x: 0, y: 0, w: 1040, h: 650, imageUrl: "https://placehold.co/1040x650/png" },
            },
            actions: {
              web1: { type: "web", params: { linkUri: "https://example.com/" } },
              clip1: { type: "clipboard", params: { clipboardText: "モックコピー" } },
              send1: { type: "sendMessage", params: { text: "送信されないはず" } },
              post1: { type: "postback", params: { linkUri: "https://example.com/postback" } },
            },
            scenes: {
              scene1: {
                draws: [{ image: "image1" }],
                listeners: [
                  { type: "touch", action: "web1", params: { value: [0, 0, 520, 325] } },
                  { type: "touch", action: "clip1", params: { value: [520, 0, 1040, 325] } },
                  { type: "touch", action: "send1", params: { value: [0, 325, 520, 650] } },
                  { type: "touch", action: "post1", params: { value: [520, 325, 1040, 650] } },
                ],
              },
            },
          },
        },
      },
      {
        // Broken MARKUP_JSON: DTO markup is undefined, ALT_TEXT only.
        fromMid: "u-daisuke", kind: "rich", text: "壊れたリッチ（モック）", minutesAgo: 1.5,
        rich: { altText: "壊れたリッチ（モック）" },
      },
      { fromMid: "u-misaki", text: "この記事 https://example.com/article 見た？", minutesAgo: 1 },
    ]);
    seed("c-group-family", [
      { fromMid: "u-yui", text: "週末帰るね", minutesAgo: 4320 },
      { fromMid: SELF.mid, text: "了解、何時ごろ？", minutesAgo: 4300, readByCount: 2 },
      { fromMid: "u-yuma", kind: "call", text: "通話時間 03:24", minutesAgo: 1440 },
      { fromMid: "u-yui", text: "夕方には着くと思う", minutesAgo: 1430 },
    ]);
    seed("c-room-lunch", [
      { fromMid: "u-ken", text: "明日のランチどこにする？", minutesAgo: 600 },
      { fromMid: "u-aoi", kind: "location", text: "駅前カフェ（モック住所）", minutesAgo: 590 },
      { fromMid: SELF.mid, text: "そこにしよう", minutesAgo: 580, readByCount: 2 },
    ]);
    for (const chat of this.chats) this.refreshChatSummary(chat.mid);

    // Bulk data for virtual-list verification (opt-in via options).
    const bulkHistory = options.bulkHistory ?? 0;
    if (bulkHistory > 0) {
      const target = this.messages.get("c-aoi")!;
      const bulk: MessageDto[] = [];
      for (let i = 0; i < bulkHistory; i++) {
        bulk.push({
          id: this.nextId("m"),
          chatMid: "c-aoi",
          fromMid: i % 2 ? SELF.mid : "u-aoi",
          kind: "text",
          text: `履歴メッセージ ${i + 1}` + (i % 7 === 0 ? "\n複数行の履歴です。折り返し確認用の長いテキストを入れています。" : ""),
          createdAt: now - (bulkHistory - i + 200) * 60_000,
          e2eeState: "decrypted",
        });
      }
      this.messages.set("c-aoi", [...bulk, ...target]);
      this.refreshChatSummary("c-aoi");
    }
    const bulkChats = options.bulkChats ?? 0;
    for (let i = 0; i < bulkChats; i++) {
      const mid = `c-bulk-${i}`;
      const lastMessage: MessageDto = {
        id: this.nextId("m"),
        chatMid: mid,
        fromMid: "u-aoi",
        kind: "text",
        text: `一括メッセージ ${i + 1}`,
        createdAt: now - i * 60_000,
        e2eeState: "plain",
      };
      this.chats.push({
        mid,
        type: "user",
        name: `一括チャット ${i + 1}`,
        unreadCount: i % 5,
        lastMessage,
        lastMessageText: lastMessage.text,
        lastMessageAt: lastMessage.createdAt,
      });
      this.messages.set(mid, [lastMessage]);
      this.chatPeers.set(mid, ["u-aoi"]);
    }

    this.squares = [
      { mid: "s-hobby", name: "趣味の広場（モック）", memberCount: 128, pictureUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='104' height='104'%3E%3Crect width='104' height='104' fill='%2306c755'/%3E%3Ctext x='52' y='66' font-size='44' text-anchor='middle' fill='white'%3E趣%3C/text%3E%3C/svg%3E" },
      { mid: "s-dev", name: "開発コミュニティ（モック）", memberCount: 512, pictureUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='104' height='104'%3E%3Crect width='104' height='104' fill='%23457ed7'/%3E%3Ctext x='52' y='66' font-size='44' text-anchor='middle' fill='white'%3E開%3C/text%3E%3C/svg%3E" },
    ];
    this.squareChats = [
      { mid: "m-hobby-talk", squareMid: "s-hobby", name: "雑談", unreadCount: 2, pictureUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='104' height='104'%3E%3Crect width='104' height='104' fill='%23f59e0b'/%3E%3Ctext x='52' y='66' font-size='44' text-anchor='middle' fill='white'%3E雑%3C/text%3E%3C/svg%3E" },
      { mid: "m-hobby-photo", squareMid: "s-hobby", name: "写真共有", unreadCount: 0, memberCount: 42, muted: true },
      { mid: "t-dev-qa", squareMid: "s-dev", name: "質問部屋", unreadCount: 2 },
    ];
    const byMid = (mid: string) => FRIENDS.find((f) => f.mid === mid)!;
    const selfUser: UserDto = { mid: SELF.mid, displayName: SELF.displayName, isFriend: false };
    const botUser: UserDto = clone(MOCK_BOT);
    this.squareMembers.set("m-hobby-talk", [selfUser, byMid("u-aoi"), byMid("u-sho"), byMid("u-yui"), botUser]);
    this.squareMembers.set("m-hobby-photo", [selfUser, byMid("u-misaki"), byMid("u-rin")]);
    this.squareMembers.set("t-dev-qa", [selfUser, byMid("u-ken"), byMid("u-daisuke"), byMid("u-yuma")]);
    this.chatInvitees.set("c-group-dev", ["u-yuma"]);
    // Square-wide registry seed: co-admin, approval queue, banned
    // and left entries for the admin UI (v0.9.7). Joined entries
    // reuse the chat-list mids (see squareRegistry note).
    const reg = (
      mid: string,
      displayName: string,
      role: string,
      membershipState: string,
      extra?: Partial<UserDto>,
    ): UserDto => ({ mid, displayName, isFriend: false, role, membershipState, ...extra });
    this.squareRegistry.set("s-hobby", [
      reg(SELF.mid, SELF.displayName, "ADMIN", "JOINED", { isSelf: true }),
      reg("u-aoi", byMid("u-aoi").displayName, "CO_ADMIN", "JOINED"),
      reg("u-sho", byMid("u-sho").displayName, "MEMBER", "JOINED"),
      reg("u-yui", byMid("u-yui").displayName, "MEMBER", "JOINED"),
      reg("u-misaki", byMid("u-misaki").displayName, "MEMBER", "JOINED"),
      reg("u-rin", byMid("u-rin").displayName, "MEMBER", "JOINED"),
      reg("p-pending-1", "申請中（モック）1", "MEMBER", "JOIN_REQUESTED"),
      reg("p-pending-2", "申請中（モック）2", "MEMBER", "JOIN_REQUESTED"),
      reg("p-banned-1", "禁止中（モック）", "MEMBER", "BANNED"),
      reg("p-left-1", "退会済み（モック）", "MEMBER", "LEFT"),
    ]);
    this.squareRegistry.set("s-dev", [
      reg(SELF.mid, SELF.displayName, "MEMBER", "JOINED", { isSelf: true }),
      reg("u-ken", byMid("u-ken").displayName, "CO_ADMIN", "JOINED"),
      reg("u-daisuke", byMid("u-daisuke").displayName, "MEMBER", "JOINED"),
      reg("u-yuma", byMid("u-yuma").displayName, "MEMBER", "JOINED"),
      reg("p-pending-dev", "申請中（モック）dev", "MEMBER", "JOIN_REQUESTED"),
    ]);
    const seedSquare = (chatMid: string, list: SeedMessage[]) => {
      this.squareMessages.set(chatMid, this.makeSeedList(chatMid, list, now));
      this.refreshSquareSummary(chatMid);
    };
    seedSquare("m-hobby-talk", [
      { fromMid: "u-sho", text: "週末の予定は？", minutesAgo: 120 },
      { fromMid: SELF.mid, text: "近くの山に行こうかと", minutesAgo: 115, readByCount: 2 },
      { fromMid: "u-aoi", text: "山に登る予定です", minutesAgo: 110, reactions: [{ mid: "u-yui", reaction: "👍", atMillis: now - 105 * 60000 }] },
      { fromMid: "v-mock-bot", text: "Botからのお知らせです（モック）", minutesAgo: 100 },
      { fromMid: "u-yui", text: "天気も良さそうですね", minutesAgo: 25 },
    ]);
    seedSquare("m-hobby-photo", [
      { fromMid: "u-misaki", kind: "image", minutesAgo: 900 },
      { fromMid: "u-rin", text: "きれい！", minutesAgo: 890 },
    ]);
    seedSquare("t-dev-qa", [
      { fromMid: "u-ken", text: "ビルドが通らない件、誰か分かりますか？", minutesAgo: 200 },
      { fromMid: "u-daisuke", text: "キャッシュを消すと直ることがあります", minutesAgo: 190 },
      { fromMid: "u-yuma", text: "ありがとう、直りました", minutesAgo: 180 },
    ]);

    // --- Announcement seed: one Talk group + one SquareChat, each
    // announcing an existing seed message, so banner/list/delete
    // are exercisable from the start.
    const seedAnnouncement = (
      chatMid: string,
      messages: MessageDto[] | undefined,
      text: string,
      minutesAgo: number,
      link?: string,
    ) => {
      const message = messages?.find((m) => m.text === text);
      const dto: AnnouncementDto = {
        seq: String(++this.announcementSeq),
        text,
        creatorMid: message?.fromMid,
        createdAt: now - minutesAgo * 60_000,
        messageId: message?.id,
        ...(link ? { link } : {}),
      };
      this.announcements.set(chatMid, [dto]);
    };
    seedAnnouncement(
      "c-group-dev",
      this.messages.get("c-group-dev"),
      "明日のレビュー、10時からでいいですか？",
      235,
      "https://example.com/announce",
    );
    seedAnnouncement(
      "m-hobby-talk",
      this.squareMessages.get("m-hobby-talk"),
      "山に登る予定です",
      105,
    );

    // --- Note seed: group (開発チーム) + Square (趣味の広場) notes, a
    // self-authored group note so edit/delete are exercisable, and a
    // media-only group note (empty text, hasMedia) for the placeholder.
    const seedNote = (
      scope: NoteScope,
      note: Omit<NoteDto, "postId" | "chatMid" | "commentCount" | "comments" | "hasMedia"> & {
        comments: Omit<NoteCommentDto, "commentId" | "postId">[];
        hasMedia?: boolean;
      },
    ) => {
      const postId = this.nextId("note");
      const { comments, hasMedia, ...rest } = note;
      const dto: NoteDto = {
        ...rest,
        authorPictureUrl: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="104" height="104"><rect width="100%" height="100%" fill="#06c755"/><text x="50%" y="66%" font-size="44" text-anchor="middle" fill="white">${note.authorName.charAt(0)}</text></svg>`)}`,
        postId,
        chatMid: noteHomeId(scope),
        commentCount: comments.length,
        comments: comments.map((c) => ({
          ...c,
          authorPictureUrl: `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="104" height="104"><rect width="100%" height="100%" fill="#457ed7"/><text x="50%" y="66%" font-size="44" text-anchor="middle" fill="white">${c.authorName.charAt(0)}</text></svg>`)}`,
          commentId: this.nextId("comment"),
          postId,
        })),
        hasMedia: hasMedia ?? false,
      };
      const key = noteScopeKey(scope);
      this.notes.set(key, [...(this.notes.get(key) ?? []), dto]);
      return postId;
    };
    const nameOf = (mid: string) =>
      mid === SELF.mid ? SELF.displayName : (FRIENDS.find((f) => f.mid === mid)?.displayName ?? mid);
    const groupNotePostId = seedNote(
      { kind: "group", chatMid: "c-group-dev" },
      {
        text: "明日のレビューの議題\n\n1. リリース日程の確認\n2. 未解決の不具合の棚卸し\n3. 次スプリントの担当決め",
        authorMid: "u-misaki",
        authorName: nameOf("u-misaki"),
        createdAt: now - 26 * 60 * 60_000,
        updatedAt: now - 26 * 60 * 60_000,
        likeCount: 2,
        likedByMe: false,
        comments: [
          { authorMid: "u-ken", authorName: nameOf("u-ken"), text: "資料は共有ドライブに上げました", createdAt: now - 25 * 60 * 60_000 },
        ],
      },
    );
    seedNote(
      { kind: "group", chatMid: "c-group-dev" },
      {
        text: "自分のメモ（モック）\n\nこれは自分が書いたノートのサンプルです。編集・削除できます。",
        authorMid: SELF.mid,
        authorName: SELF.displayName,
        createdAt: now - 3 * 60 * 60_000,
        updatedAt: now - 3 * 60 * 60_000,
        likeCount: 1,
        likedByMe: true,
        comments: [],
      },
    );
    seedNote(
      { kind: "group", chatMid: "c-group-dev" },
      {
        // Media-only note: no text, media itself is never displayed.
        text: "",
        authorMid: "u-ken",
        authorName: nameOf("u-ken"),
        createdAt: now - 30 * 60 * 60_000,
        updatedAt: now - 30 * 60 * 60_000,
        likeCount: 0,
        likedByMe: false,
        comments: [],
        hasMedia: true,
      },
    );
    seedNote(
      { kind: "group", chatMid: "c-group-dev" },
      {
        text: "参考リンク https://example.com/article",
        authorMid: "u-misaki",
        authorName: nameOf("u-misaki"),
        createdAt: now - 2 * 60 * 60_000,
        updatedAt: now - 2 * 60 * 60_000,
        likeCount: 0,
        likedByMe: false,
        comments: [],
        linkPreview: {
          url: "https://example.com/article",
          title: "Example Page Title",
          description: "Example description text for the linked page.",
          siteName: "example.com",
        },
      },
    );
    seedNote(
      { kind: "group", chatMid: "c-group-dev" },
      {
        // Long unbroken first line: list-card overflow QA.
        text: `${"LongUnbrokenTitle".repeat(12)}\n本文です。`,
        authorMid: "u-ken",
        authorName: nameOf("u-ken"),
        createdAt: now - 1 * 60 * 60_000,
        updatedAt: now - 1 * 60 * 60_000,
        likeCount: 0,
        likedByMe: false,
        comments: [],
      },
    );
    // Older group notes so the list exceeds one page
    // (NOTE_PAGE_SIZE): 5 recent + 20 old = first page 20, then 5.
    // Scroll-to-load-more QA (scripts/qa-note-pagination.mjs).
    for (let i = 0; i < 20; i++) {
      const authorMid = i % 2 === 0 ? "u-misaki" : "u-ken";
      seedNote(
        { kind: "group", chatMid: "c-group-dev" },
        {
          text: `過去のノート ${i + 1}\n\nページング確認用の古いノートです。`,
          authorMid,
          authorName: nameOf(authorMid),
          createdAt: now - (48 + i) * 60 * 60_000,
          updatedAt: now - (48 + i) * 60 * 60_000,
          likeCount: 0,
          likedByMe: false,
          comments: [],
        },
      );
    }
    const squareNotePostId = seedNote(
      { kind: "square", chatMid: "m-hobby-talk", squareMid: "s-hobby" },
      {
        text: "週末登山の持ち物リスト\n\n水 1L、雨具、ヘッドライト、行動食。集合は駅前に8時です。",
        authorMid: "u-aoi",
        authorName: nameOf("u-aoi"),
        createdAt: now - 5 * 60 * 60_000,
        updatedAt: now - 4 * 60 * 60_000,
        likeCount: 3,
        likedByMe: false,
        comments: [
          { authorMid: "u-sho", authorName: nameOf("u-sho"), text: "参加します！", createdAt: now - 4 * 60 * 60_000 },
          { authorMid: "u-yui", authorName: nameOf("u-yui"), text: "私も行きます", createdAt: now - 3 * 60 * 60_000 },
        ],
      },
    );

    // Note-share messages (POSTNOTIFICATION form): normal message
    // with note preview, tap opens the note. Square form is the
    // real shape (serviceType SN); group form is the same DTO.
    const groupMsgs = this.messages.get("c-group-dev")!;
    groupMsgs.push(this.makeMessage("c-group-dev", {
      fromMid: "u-misaki", kind: "note", minutesAgo: 20,
      text: "明日のレビューの議題",
      note: { homeId: "c-group-dev", postId: groupNotePostId },
    }, now));
    groupMsgs.sort((a, b) => a.createdAt - b.createdAt);
    this.refreshChatSummary("c-group-dev");
    const squareMsgs = this.squareMessages.get("m-hobby-talk")!;
    squareMsgs.push(this.makeMessage("m-hobby-talk", {
      fromMid: "u-aoi", kind: "note", minutesAgo: 30,
      text: "週末登山の持ち物リスト",
      note: { homeId: "s-hobby", postId: squareNotePostId },
    }, now));
    squareMsgs.sort((a, b) => a.createdAt - b.createdAt);
    this.refreshSquareSummary("m-hobby-talk");

    // --- Album seed: group (開発チーム) + 1:1 (佐藤 葵) albums with
    // placeholder SVG media so grid/viewer/delete are exercisable.
    const seedAlbum = (
      chatMid: string,
      title: string,
      daysAgo: number,
      media: { kind: AlbumMediaDto["kind"]; ownerMid: string; label: string; color: string }[],
    ) => {
      const albumId = this.nextId("album");
      const createdAt = now - daysAgo * 24 * 60 * 60_000;
      const items: AlbumMediaDto[] = media.map((m, i) => {
        const mediaId = this.nextId("album-media");
        this.albumMediaBlobs.set(
          mediaId,
          new Blob(
            [
              `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">` +
                `<rect width="100%" height="100%" fill="${m.color}"/>` +
                `<text x="50%" y="50%" font-size="36" fill="#fff" text-anchor="middle">${m.label}</text></svg>`,
            ],
            { type: "image/svg+xml" },
          ),
        );
        return {
          mediaId,
          albumId,
          chatMid,
          kind: m.kind,
          oid: `mock-oid-${mediaId}`,
          width: 640,
          height: 480,
          createdAt: createdAt + i * 60_000,
          ownerMid: m.ownerMid,
        };
      });
      const album: AlbumDto = {
        albumId,
        chatMid,
        title,
        mediaCount: items.length,
        createdAt,
        updatedAt: items.length ? items[items.length - 1].createdAt : createdAt,
      };
      this.albums.set(chatMid, [...(this.albums.get(chatMid) ?? []), { album, media: items }]);
    };
    seedAlbum("c-group-dev", "合宿の写真", 6, [
      { kind: "image", ownerMid: "u-misaki", label: "mock album 1", color: "#06c755" },
      { kind: "image", ownerMid: "u-ken", label: "mock album 2", color: "#1e88e5" },
      { kind: "image", ownerMid: SELF.mid, label: "mock album 3", color: "#8e24aa" },
      { kind: "video", ownerMid: "u-sho", label: "mock video", color: "#fb8c00" },
    ]);
    seedAlbum("c-group-dev", "リリース記念", 1, [
      { kind: "image", ownerMid: SELF.mid, label: "mock album 4", color: "#00897b" },
    ]);
    seedAlbum("c-aoi", "旅行", 3, [
      { kind: "image", ownerMid: "u-aoi", label: "mock album 5", color: "#5e35b1" },
      { kind: "image", ownerMid: SELF.mid, label: "mock album 6", color: "#c0ca33" },
    ]);
  }

  // ---- settings / session -------------------------------------------------

  async applySettings(settings: ConnectionSettings): Promise<void> {
    this.settings = { ...settings };
  }

  /** Current settings as last applied (test / UI inspection helper). */
  getSettings(): ConnectionSettings {
    return { ...this.settings };
  }

  async restoreSession(): Promise<SessionState> {
    return clone(this.session);
  }

  loginWithQr(events: LoginEvents, signal?: AbortSignal): Promise<SessionState> {
    if (signal?.aborted) {
      // Already cancelled before issuing: no QR, and neither the
      // session nor a newer attempt is touched.
      return Promise.reject(createAbortError());
    }
    const generation = this.beginLogin();
    // Dummy QR payload; the UI renders it as a QR code. Not a real LINE URL.
    events.onQrUrl?.(`line://au/q/mock-${this.nowFn().toString(36)}-${++this.seq}`);
    let expireAfterMs: number | undefined;
    if (this.qrExpireTimesLeft > 0) {
      this.qrExpireTimesLeft--;
      expireAfterMs = this.qrExpireDelayMs ?? this.opts.qrReadyDelayMs;
    }
    return this.finishLogin(events, this.opts.qrPinDelayMs, this.opts.qrReadyDelayMs, {
      signal,
      generation,
      expireAfterMs,
    });
  }

  loginWithPassword(email: string, password: string, events: LoginEvents): Promise<SessionState> {
    if (!email.includes("@") || !password) {
      return Promise.reject(new Error("メールアドレスとパスワードを入力してください (mock)"));
    }
    const generation = this.beginLogin();
    return this.finishLogin(events, this.opts.passwordPinDelayMs, this.opts.passwordReadyDelayMs, { generation });
  }

  loginWithToken(token: string): Promise<SessionState> {
    if (!token.trim()) return Promise.reject(new Error("トークンが空です (mock)"));
    const generation = this.beginLogin();
    return this.finishLogin({}, undefined, this.opts.tokenReadyDelayMs, { generation });
  }

  async logout(): Promise<void> {
    this.loginGeneration++;
    this.cancelTimersAndLogins(new Error("login cancelled (mock logout)"));
    this.session = { status: "logged-out" };
    this.emit({ type: "session", state: clone(this.session) });
    this.emit({ type: "connection", connected: false });
  }

  async getProfile(): Promise<ProfileDto> {
    this.requireReady();
    return clone(this.profile);
  }

  async updateProfile(update: {
    displayName?: string;
    statusMessage?: string;
  }): Promise<ProfileDto> {
    this.requireReady();
    if (update.displayName !== undefined) {
      if (!update.displayName.trim()) {
        throw new Error("表示名を入力してください (mock)");
      }
      this.profile.displayName = update.displayName;
    }
    if (update.statusMessage !== undefined) {
      this.profile.statusMessage = update.statusMessage || undefined;
    }
    this.session = { status: "ready", profile: clone(this.profile) };
    this.emit({ type: "session", state: clone(this.session) });
    return clone(this.profile);
  }

  async uploadProfileImage(file: Blob): Promise<ProfileDto> {
    this.requireReady();
    if (!file.size) throw new Error("空のファイルは送信できません (mock)");
    this.profile.pictureUrl = mockBlobUrl(file);
    this.session = { status: "ready", profile: clone(this.profile) };
    this.emit({ type: "session", state: clone(this.session) });
    return clone(this.profile);
  }

  // ---- friends / chats / messages ----------------------------------------

  async listFriends(): Promise<UserDto[]> {
    this.requireReady();
    const added = [...this.addedFriendMids]
      .map((mid) => this.knownUser(mid))
      .filter((u): u is UserDto => !!u && !FRIENDS.some((f) => f.mid === u.mid));
    return clone([...FRIENDS, ...added]);
  }

  /** Seed user by u… mid: friend, non-friend, or official account. */
  private knownUser(mid: string): UserDto | undefined {
    const user = FRIENDS.find((f) => f.mid === mid)
      ?? [NON_FRIEND_USER, OFFICIAL_USER].find((f) => f.mid === mid);
    if (!user) return undefined;
    return this.addedFriendMids.has(mid) ? { ...user, isFriend: true } : user;
  }

  /**
   * Resolve a LINE ID / user ticket seed (MOCK_SEARCH_IDS /
   * MOCK_USER_TICKETS). Unknown values throw without
   * distinguishing unknown id from expired ticket, like the
   * real backend contract.
   */
  async findUserBySearchIdOrTicket(
    query: { searchId: string } | { ticket: string },
  ): Promise<UserDto> {
    this.requireReady();
    const mid = "searchId" in query
      ? MOCK_SEARCH_IDS[query.searchId.trim()]
      : MOCK_USER_TICKETS[query.ticket.trim()];
    if (!mid) throw new Error("ユーザーが見つかりませんでした (mock)");
    if (mid === SELF.mid) {
      return { ...clone(this.profile), isFriend: false, isSelf: true };
    }
    const user = this.knownUser(mid);
    if (!user) throw new Error("ユーザーが見つかりませんでした (mock)");
    return clone(user);
  }

  /** Add a known u… user; idempotent, reflected in listFriends. */
  async addFriend(
    mid: string,
    _provenance?: AddFriendProvenance,
  ): Promise<UserDto> {
    this.requireReady();
    if (!mid.startsWith("u")) {
      throw new Error("友だち追加できるのは通常ユーザーのみです (mock)");
    }
    if (mid === SELF.mid) {
      throw new Error("自分自身は友だち追加できません (mock)");
    }
    const user = this.knownUser(mid);
    if (!user) throw new Error("ユーザーが見つかりませんでした (mock)");
    this.addedFriendMids.add(mid);
    return clone({ ...user, isFriend: true });
  }

  /**
   * Profile by arbitrary mid (profile popup): u… user (self /
   * friend / non-friend / official), p… Square member, v… Square
   * bot. Unknown mids throw the spec §4.5 wording; other prefixes
   * are rejected by the host before reaching the backend, and the
   * mock mirrors that with the format error. isFriend comes from
   * the seed (friend list membership), never from the lookup.
   */
  async getProfileByMid(mid: string): Promise<UserDto> {
    this.requireReady();
    const target = mid.trim();
    if (target === SELF.mid) {
      return { ...clone(this.profile), isFriend: false, isSelf: true };
    }
    if (target.startsWith("u")) {
      const user = this.knownUser(target);
      if (!user) {
throw new Error(PROFILE_POPUP_NOT_FOUND.user);
      }
      return clone(user);
    }
    if (target.startsWith("p")) {
      const member = PROFILE_SQUARE_MEMBERS.find((m) => m.mid === target)
        ?? [...this.squareRegistry.values()].flat().find((m) => m.mid === target)
        ?? [...this.squareMembers.values()].flat().find((m) => m.mid === target);
      if (!member) {
throw new Error(PROFILE_POPUP_NOT_FOUND.squareMember);
      }
      return clone(member);
    }
    if (target.startsWith("v")) {
      const bot = target === MOCK_BOT.mid
        ? MOCK_BOT
        : [...this.squareMembers.values()].flat().find((m) => m.mid === target && m.isBot);
      if (!bot) {
throw new Error(PROFILE_POPUP_NOT_FOUND.squareBot);
      }
      return clone(bot);
    }
    throw new Error("profilePopup: mid の形式が不正です");
  }

  async listChats(): Promise<ChatDto[]> {
    this.requireReady();
    return clone(
      [...this.chats]
        .filter((c) => !c.hidden)
        .map((c) => ({ ...c, name: chatDisplayName(c.mid, SELF.mid, c.name) }))
        .sort(compareChatsByUnread),
    );
  }

  async listChatMembers(chatMid: string): Promise<UserDto[]> {
    this.requireReady();
    // Not-yet-created 1:1 chat (profile -> トーク): self + peer only.
    const peers = this.chatPeers.get(chatMid)
      ?? (chatMid.startsWith("u") && chatMid !== SELF.mid ? [chatMid] : undefined);
    if (!peers) throw new Error(`chat not found: ${chatMid} (mock)`);
    return clone([
      { ...SELF, isFriend: false },
      // Non-friend / official peers resolve by seed too (profile
      // popup -> トーク opens a not-yet-created 1:1 with them).
      ...peers.map((mid) => this.knownUser(mid) ?? { mid, displayName: mid, isFriend: false }),
    ]);
  }

  async listMessages(chatMid: string, cursor?: string): Promise<MessagePage> {
    this.requireReady();
    const all = this.messages.get(chatMid) ?? this.squareMessages.get(chatMid);
    if (!all) {
      // Not-yet-created 1:1 chat: empty history; the chat itself is
      // created on first send (ensureUserChat), not by opening it.
      if (chatMid.startsWith("u")) return { messages: [] };
      throw new Error(`chat not found: ${chatMid} (mock)`);
    }
    return this.page(all, cursor);
  }

  /** Create a 1:1 chat entry on first send to a user mid. */
  private ensureUserChat(chatMid: string): ChatDto {
    const existing = this.chats.find((c) => c.mid === chatMid);
    if (existing) return existing;
    if (!chatMid.startsWith("u")) return this.requireChat(chatMid);
    const peer = this.knownUser(chatMid);
    const chat: ChatDto = {
      mid: chatMid,
      type: "user",
      name: peer?.displayName ?? chatMid,
      pictureUrl: peer?.pictureUrl,
      unreadCount: 0,
    };
    this.chats.push(chat);
    this.messages.set(chatMid, []);
    this.chatPeers.set(chatMid, chatMid === SELF.mid ? [SELF.mid] : [chatMid]);
    return chat;
  }

  async sendText(chatMid: string, text: string, options?: SendOptions): Promise<MessageDto> {
    this.requireReady();
    if (!text.trim()) throw new Error("空のメッセージは送信できません (mock)");
    if (this.squareMessages.has(chatMid)) return this.sendSquareText(chatMid, text, options);
    const chat = this.ensureUserChat(chatMid);
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid,
      fromMid: SELF.mid,
      kind: "text",
      text,
      createdAt: this.nowFn(),
      e2eeState: chat.type === "user" ? "decrypted" : "plain",
      readByCount: 0,
      ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
    };
    const decorations = textDecorations(
      text,
      buildDecorationMetadata(text, options?.mentions, options?.lineEmojis),
      [SELF.mid],
    );
    if (decorations) message.decorations = decorations;
    this.appendMessage(chatMid, message);
    this.scheduleReply(chatMid, message.id);
    return clone(message);
  }

  async sendSticker(chatMid: string, packageId: string, stickerId: string, options?: { replyToId?: string }): Promise<MessageDto> {
    this.requireReady();
    if (this.squareMessages.has(chatMid)) {
      const message: MessageDto = {
        id: this.nextId("m"),
        chatMid,
        fromMid: SELF.mid,
        kind: "sticker",
        createdAt: this.nowFn(),
        e2eeState: "plain",
        sticker: { packageId, stickerId, imageUrl: this.combinations.get(stickerId)?.[0]?.imageUrl ?? stickerUrl(stickerId) },
        readByCount: 0,
        ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
      };
      this.appendSquareMessage(chatMid, message);
      this.scheduleSquareReply(chatMid, message.id);
      return clone(message);
    }
    const chat = this.ensureUserChat(chatMid);
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid,
      fromMid: SELF.mid,
      kind: "sticker",
      createdAt: this.nowFn(),
      e2eeState: chat.type === "user" ? "decrypted" : "plain",
      sticker: { packageId, stickerId, imageUrl: this.combinations.get(stickerId)?.[0]?.imageUrl ?? stickerUrl(stickerId) },
      readByCount: 0,
      ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
    };
    this.appendMessage(chatMid, message);
    this.scheduleReply(chatMid, message.id);
    return clone(message);
  }

  /**
   * Combination sticker: CSSTKID form only (no package/sticker
   * id); the display image comes from the created layout (or the
   * caller's imageUrl hint), mirroring the real backend DTO.
   */
  async sendCombinationSticker(
    chatMid: string,
    combinationId: string,
    options?: { replyToId?: string; imageUrl?: string },
  ): Promise<MessageDto> {
    this.requireReady();
    if (!combinationId) throw new Error("複合スタンプIDが空です (mock)");
    const sticker = {
      packageId: "",
      stickerId: "",
      imageUrl:
        options?.imageUrl ??
        this.combinations.get(combinationId)?.[0]?.imageUrl ??
        "",
      combinationId,
    };
    if (this.squareMessages.has(chatMid)) {
      const message: MessageDto = {
        id: this.nextId("m"),
        chatMid,
        fromMid: SELF.mid,
        kind: "sticker",
        createdAt: this.nowFn(),
        e2eeState: "plain",
        sticker,
        readByCount: 0,
        ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
      };
      this.appendSquareMessage(chatMid, message);
      this.scheduleSquareReply(chatMid, message.id);
      return clone(message);
    }
    const chat = this.ensureUserChat(chatMid);
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid,
      fromMid: SELF.mid,
      kind: "sticker",
      createdAt: this.nowFn(),
      e2eeState: chat.type === "user" ? "decrypted" : "plain",
      sticker,
      readByCount: 0,
      ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
    };
    this.appendMessage(chatMid, message);
    this.scheduleReply(chatMid, message.id);
    return clone(message);
  }

  // ---- Talk group/room invitation & membership ---------------------------

  private requireGroupChat(chatMid: string): ChatDto {
    const chat = this.requireChat(chatMid);
    if (chat.type === "user") {
      throw new Error(`group chat not found: ${chatMid} (mock)`);
    }
    return chat;
  }

  private syncChatInvitees(chatMid: string): void {
    const chat = this.chats.find((c) => c.mid === chatMid);
    const invitees = this.chatInvitees.get(chatMid) ?? [];
    if (chat) chat.inviteeMids = invitees.length ? [...invitees] : undefined;
  }

  private removeChatLocal(chatMid: string): void {
    this.chats = this.chats.filter((c) => c.mid !== chatMid);
    this.messages.delete(chatMid);
    this.chatPeers.delete(chatMid);
    this.chatInvitees.delete(chatMid);
    this.emit({ type: "chat-updated", chatMid });
  }

  async inviteIntoChat(chatMid: string, mids: string[]): Promise<void> {
    this.requireReady();
    this.requireGroupChat(chatMid);
    const peers = this.chatPeers.get(chatMid) ?? [];
    const invitees = this.chatInvitees.get(chatMid) ?? [];
    for (const mid of mids) {
      if (mid !== SELF.mid && !peers.includes(mid) && !invitees.includes(mid)) {
        invitees.push(mid);
      }
    }
    this.chatInvitees.set(chatMid, invitees);
    this.syncChatInvitees(chatMid);
    this.emit({ type: "chat-updated", chatMid });
  }

  async cancelChatInvitation(chatMid: string, mids: string[]): Promise<void> {
    this.requireReady();
    this.requireGroupChat(chatMid);
    const removing = new Set(mids);
    this.chatInvitees.set(
      chatMid,
      (this.chatInvitees.get(chatMid) ?? []).filter((m) => !removing.has(m)),
    );
    this.syncChatInvitees(chatMid);
    this.emit({ type: "chat-updated", chatMid });
  }

  async acceptChatInvitation(chatMid: string): Promise<void> {
    this.requireReady();
    this.requireGroupChat(chatMid);
    this.chatInvitees.set(
      chatMid,
      (this.chatInvitees.get(chatMid) ?? []).filter((m) => m !== SELF.mid),
    );
    this.syncChatInvitees(chatMid);
    this.emit({ type: "chat-updated", chatMid });
  }

  async rejectChatInvitation(chatMid: string): Promise<void> {
    this.requireReady();
    this.requireGroupChat(chatMid);
    this.removeChatLocal(chatMid);
  }

  async deleteSelfFromChat(chatMid: string): Promise<void> {
    this.requireReady();
    this.requireGroupChat(chatMid);
    this.removeChatLocal(chatMid);
  }

  async deleteOtherFromChat(chatMid: string, mids: string[]): Promise<void> {
    this.requireReady();
    const chat = this.requireGroupChat(chatMid);
    const removing = new Set(mids);
    const peers = this.chatPeers.get(chatMid) ?? [];
    const kept = peers.filter((m) => !removing.has(m));
    this.chatPeers.set(chatMid, kept);
    this.chatInvitees.set(
      chatMid,
      (this.chatInvitees.get(chatMid) ?? []).filter((m) => !removing.has(m)),
    );
    if (chat.memberCount !== undefined) {
      chat.memberCount = Math.max(0, chat.memberCount - (peers.length - kept.length));
    }
    this.syncChatInvitees(chatMid);
    for (const mid of mids) {
      this.emit({ type: "member", chatMid, mid, joined: false });
    }
    this.emit({ type: "chat-updated", chatMid });
  }

  async getChatInvitationTicket(chatMid: string): Promise<string | null> {
    this.requireReady();
    const chat = this.chats.find((c) => c.mid === chatMid);
    return chat?.invitationTicket ?? null;
  }

  async reissueChatTicket(chatMid: string): Promise<string> {
    this.requireReady();
    const chat = this.requireGroupChat(chatMid);
    chat.invitationTicket = `mock-ticket-${chatMid}-${++this.seq}`;
    this.emit({ type: "chat-updated", chatMid });
    return chat.invitationTicket;
  }

  async generateUserTicket(): Promise<UserTicketDto> {
    this.requireReady();
    // Mock own ticket: id changes on every (re)issue. The fixed
    // 999999/999999 echo mirrors the real adapter's request values;
    // their units/semantics are unverified (see types.ts UserTicketDto).
    return {
      ticketId: `mock-user-ticket-${++this.seq}`,
      expirationTime: 999999,
      maxUseCount: 999999,
    };
  }

  async findChatByTicket(ticket: string): Promise<ChatDto | null> {
    this.requireReady();
    if (!ticket) return null;
    // Age-verification requirement arrives as the thrift exception
    // reason; the dialog shows it verbatim (mock seed).
    if (ticket === "mock-group-ticket-age") {
      throw new Error(
        "年齢確認が完了していないため、このグループに参加できません。年齢確認を行ってください。",
      );
    }
    const chat = this.chats.find((c) => c.invitationTicket === ticket);
    if (chat) return clone(chat);
    // Joinable group that is not in the chat list yet (mock seed
    // for the ticket-join flow).
    if (ticket === "mock-ticket-joinable") {
      return {
        mid: "c-joinable",
        type: "group",
        name: "招待グループ（モック）",
        memberCount: 3,
        unreadCount: 0,
        invitationTicket: ticket,
      };
    }
    return null;
  }

  async acceptChatInvitationByTicket(
    chatMid: string,
    ticket: string,
  ): Promise<void> {
    this.requireReady();
    const found = await this.findChatByTicket(ticket);
    if (!found || found.mid !== chatMid) {
      throw new Error("招待リンクが無効です (mock)");
    }
    if (!this.chats.some((c) => c.mid === chatMid)) {
      this.chats.push({ ...found });
      this.messages.set(chatMid, []);
      this.chatPeers.set(chatMid, ["u-aoi", "u-ken"]);
    }
    this.emit({ type: "chat-updated", chatMid });
  }

  async markRead(chatMid: string, _messageId: string): Promise<void> {
    this.requireReady();
    const squareChat = this.squareChats.find((c) => c.mid === chatMid);
    if (squareChat) {
      if (squareChat.unreadCount !== 0) {
        squareChat.unreadCount = 0;
        this.emit({ type: "chat-updated", chatMid });
      }
      return;
    }
    const chat = this.chats.find((c) => c.mid === chatMid);
    if (!chat) return; // not-yet-created 1:1 chat: nothing to mark
    if (chat.unreadCount !== 0) {
      chat.unreadCount = 0;
      this.emit({ type: "chat-updated", chatMid });
    }
  }

  async react(chatMid: string, messageId: string, reaction: ReactionInput): Promise<void> {
    this.requireReady();
    const message = this.requireMessage(chatMid, messageId);
    const paid = typeof reaction === "object" && "paid" in reaction ? reaction.paid : null;
    if (paid && this.squareMessages.has(chatMid)) {
      throw new Error("拡張リアクションはオープンチャットでは使えません (mock)");
    }
    const cancel = typeof reaction === "object" && "cancel" in reaction;
    const others = (message.reactions ?? []).filter((r) => r.mid !== SELF.mid);
    const own = (message.reactions ?? []).find((r) => r.mid === SELF.mid);
    const had = cancel || Boolean(own && (paid
      ? own.paid?.productId === paid.productId && own.paid?.emojiId === paid.emojiId
      : own.reaction === reaction));
    message.reactions = had ? others : [...others, paid
      ? { mid: SELF.mid, reaction: "", atMillis: this.nowFn(), paid: { ...paid,
          imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${paid.productId}/android/${paid.emojiId}.png` } }
      : { mid: SELF.mid, reaction: reaction as string, atMillis: this.nowFn() }];
    this.emit({ type: "message-updated", message: clone(message) });
  }

  async canCreateCombinationSticker(packageIds: string[]) {
    this.requireReady();
    const usable = packageIds.filter((id) => id === "1" || id === "2");
    return { canCreate: usable.length > 0, usablePackageIds: usable };
  }

  async createCombinationSticker(layouts: CombinationLayout[]) {
    this.requireReady();
    if (!layouts.length || layouts.length > 6) {
      throw new Error("複合スタンプは1〜6個で作成してください (mock)");
    }
    const id = `combination-${layouts.map((l) => l.stickerId).join("-")}-${++this.seq}`;
    this.combinations.set(id, clone(layouts));
    return { id, packageId: layouts[0].packageId };
  }

  async unsend(chatMid: string, messageId: string): Promise<void> {
    this.requireReady();
    const message = this.requireMessage(chatMid, messageId);
    if (message.fromMid !== SELF.mid) {
      throw new Error("自分のメッセージ以外は送信取消できません (mock)");
    }
    // Keep the body; only the unsent flag flips (rendering hides it).
    message.unsent = true;
    if (this.squareMessages.has(chatMid)) this.refreshSquareSummary(chatMid);
    else this.refreshChatSummary(chatMid);
    this.emit({ type: "message-updated", message: clone(message) });
    this.emit({ type: "chat-updated", chatMid });
  }

  // ---- Square -------------------------------------------------------------

  async listSquares(): Promise<SquareDto[]> {
    this.requireReady();
    // Newest activity first, from the held last-message objects.
    const activity = (squareMid: string) =>
      Math.max(
        0,
        ...this.squareChats
          .filter((c) => c.squareMid === squareMid)
          .map((c) => chatLastMessageAt(c)),
      );
    return clone([...this.squares].sort((a, b) => activity(b.mid) - activity(a.mid)));
  }

  async listSquareChats(): Promise<SquareChatDto[]> {
    this.requireReady();
    return clone([...this.squareChats].sort(compareSquareChats));
  }

  async setChatPinned(chatMid: string, pinned: boolean): Promise<void> {
    this.requireReady();
    const chat = this.chats.find((c) => c.mid === chatMid);
    if (chat) chat.pinned = pinned || undefined;
  }

  async setSquareChatPinned(
    squareChatMid: string,
    pinned: boolean,
  ): Promise<void> {
    this.requireReady();
    const chat = this.squareChats.find((c) => c.mid === squareChatMid);
    if (chat) chat.pinned = pinned || undefined;
  }

  async listStickerPackages(): Promise<StickerPackageDto[]> {
    this.requireReady();
    const stickers = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        stickerId: String(from + i),
        imageUrl: stickerUrl(String(from + i)),
      }));
    return clone([
      { packageId: "1", name: "モックスタンプ1", availableForCombinationSticker: true, combinationUseType: "ALLOWED", stickers: stickers(1, 8) },
      { packageId: "2", name: "モックスタンプ2", availableForCombinationSticker: true, combinationUseType: "SAME_PACKAGE", stickers: stickers(9, 8) },
      {
        packageId: "mock-emoji-1",
        name: "モックLINE絵文字",
        emoji: true,
        stickers: Array.from({ length: 8 }, (_, i) => ({
          stickerId: String(i + 1),
          imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/mock-emoji-1/android/${i + 1}.png`,
        })),
      },
    ]);
  }

  async listSquareMembers(squareChatMid: string): Promise<UserDto[]> {
    this.requireReady();
    const members = this.squareMembers.get(squareChatMid);
    if (!members) throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    const selfMid = SELF.mid;
    const squareMid = this.squareChats.find((c) => c.mid === squareChatMid)?.squareMid;
    const registry = new Map(
      (squareMid ? this.squareRegistry.get(squareMid) ?? [] : [])
        .map((m) => [m.mid, m] as const),
    );
    return clone(members.map((m) => {
      const reg = registry.get(m.mid);
      return {
        ...m,
        ...(reg?.role ? { role: reg.role } : {}),
        ...(reg?.membershipState ? { membershipState: reg.membershipState } : {}),
        ...(m.mid === selfMid ? { isSelf: true } : {}),
      };
    }));
  }

  // ---- Square profile / administration / invitation ----------------------

  private requireSquare(squareMid: string): SquareDto {
    const square = this.squares.find((sq) => sq.mid === squareMid);
    if (!square) throw new Error(`square not found: ${squareMid} (mock)`);
    return square;
  }

  private registryOf(squareMid: string): UserDto[] {
    // A JOIN_REQUESTED Square has a registry but is not in the
    // joined squares list; only a Square with neither is unknown
    // (e.g. after leaveSquare dropped both).
    if (!this.squareRegistry.has(squareMid)) this.requireSquare(squareMid);
    let registry = this.squareRegistry.get(squareMid);
    if (!registry) {
      registry = [];
      this.squareRegistry.set(squareMid, registry);
    }
    return registry;
  }

  private findRegistryMember(
    squareMemberMid: string,
  ): { squareMid: string; member: UserDto } {
    for (const [squareMid, registry] of this.squareRegistry) {
      const member = registry.find((m) => m.mid === squareMemberMid);
      if (member) return { squareMid, member };
    }
    throw new Error(`square member not found: ${squareMemberMid} (mock)`);
  }

  private emitSquareUpdated(squareMid: string): void {
    const chats = this.squareChats.filter((c) => c.squareMid === squareMid);
    if (!chats.length) {
      this.emit({ type: "chat-updated", chatMid: squareMid });
      return;
    }
    for (const chat of chats) {
      this.emit({ type: "chat-updated", chatMid: chat.mid });
    }
  }

  async updateSquareProfile(
    squareMid: string,
    update: { displayName?: string; image?: Blob },
  ): Promise<UserDto> {
    this.requireReady();
    const registry = this.registryOf(squareMid);
    const self = registry.find((m) => m.isSelf || m.mid === SELF.mid);
    if (!self) throw new Error("このオープンチャットのメンバーではありません (mock)");
    if (update.displayName !== undefined) {
      if (!update.displayName.trim()) {
        throw new Error("表示名を入力してください (mock)");
      }
      self.displayName = update.displayName;
    }
    if (update.image) {
      if (!update.image.size) throw new Error("空のファイルは送信できません (mock)");
      self.pictureUrl = mockBlobUrl(update.image);
    }
    // Mirror onto this Square's chat member lists (self entry).
    for (const chat of this.squareChats.filter((c) => c.squareMid === squareMid)) {
      const members = this.squareMembers.get(chat.mid) ?? [];
      for (const member of members) {
        if (member.mid === SELF.mid) {
          member.displayName = self.displayName;
          member.pictureUrl = self.pictureUrl;
        }
      }
    }
    this.emitSquareUpdated(squareMid);
    return clone({ ...self, isSelf: true });
  }

  async listSquareMembersByState(
    squareMid: string,
    state: string,
    continuationToken?: string,
  ): Promise<{
    members: UserDto[];
    continuationToken?: string;
    totalCount?: number;
  }> {
    this.requireReady();
    const filtered = this.registryOf(squareMid)
      .filter((m) => m.membershipState === state);
    const offset = continuationToken ? Number(continuationToken) : 0;
    if (!Number.isFinite(offset) || offset < 0) {
      throw new Error(`invalid continuationToken: ${continuationToken} (mock)`);
    }
    const pageSize = 200;
    const members = filtered.slice(offset, offset + pageSize);
    const next = offset + pageSize;
    return {
      members: clone(members),
      continuationToken: next < filtered.length ? String(next) : undefined,
      totalCount: filtered.length,
    };
  }

  async setSquareMemberState(
    squareMemberMid: string,
    state: "BANNED" | "KICK_OUT",
  ): Promise<void> {
    this.requireReady();
    const { squareMid, member } = this.findRegistryMember(squareMemberMid);
    member.membershipState = state;
    for (const chat of this.squareChats.filter((c) => c.squareMid === squareMid)) {
      const members = this.squareMembers.get(chat.mid);
      if (members) {
        this.squareMembers.set(
          chat.mid,
          members.filter((m) => m.mid !== squareMemberMid),
        );
      }
    }
    this.emitSquareUpdated(squareMid);
  }

  async approveSquareMembers(squareMid: string, mids: string[]): Promise<void> {
    this.requireReady();
    const registry = this.registryOf(squareMid);
    const firstChat = this.squareChats.find((c) => c.squareMid === squareMid);
    for (const mid of mids) {
      const member = registry.find((m) => m.mid === mid);
      if (!member) continue;
      member.membershipState = "JOINED";
      if (firstChat) {
        const members = this.squareMembers.get(firstChat.mid) ?? [];
        if (!members.some((m) => m.mid === mid)) {
          members.push({
            mid: member.mid,
            displayName: member.displayName,
            pictureUrl: member.pictureUrl,
            isFriend: false,
          });
          this.squareMembers.set(firstChat.mid, members);
        }
      }
    }
    this.emitSquareUpdated(squareMid);
  }

  async rejectSquareMembers(squareMid: string, mids: string[]): Promise<void> {
    this.requireReady();
    const registry = this.registryOf(squareMid);
    for (const mid of mids) {
      const member = registry.find((m) => m.mid === mid);
      if (member) member.membershipState = "REJECTED";
    }
    this.emitSquareUpdated(squareMid);
  }

  async leaveSquare(squareMid: string): Promise<void> {
    this.requireReady();
    this.requireSquare(squareMid);
    const chatMids = this.squareChats
      .filter((c) => c.squareMid === squareMid)
      .map((c) => c.mid);
    this.squares = this.squares.filter((sq) => sq.mid !== squareMid);
    this.squareChats = this.squareChats.filter((c) => c.squareMid !== squareMid);
    for (const chatMid of chatMids) {
      this.squareMembers.delete(chatMid);
      this.squareMessages.delete(chatMid);
      this.emit({ type: "chat-updated", chatMid });
    }
    this.squareRegistry.delete(squareMid);
    this.squareInvitees.delete(squareMid);
    this.emit({ type: "chat-updated", chatMid: squareMid });
  }

  async leaveSquareChat(squareChatMid: string): Promise<void> {
    this.requireReady();
    if (!this.squareChats.some((c) => c.mid === squareChatMid)) {
      throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    }
    this.squareChats = this.squareChats.filter((c) => c.mid !== squareChatMid);
    this.squareMembers.delete(squareChatMid);
    this.squareMessages.delete(squareChatMid);
    this.emit({ type: "chat-updated", chatMid: squareChatMid });
  }

  async setSquareMemberRole(
    squareMemberMid: string,
    role: "CO_ADMIN" | "MEMBER",
  ): Promise<void> {
    this.requireReady();
    const { squareMid, member } = this.findRegistryMember(squareMemberMid);
    member.role = role;
    this.emitSquareUpdated(squareMid);
  }

  async listSquareCoAdmins(squareMid: string): Promise<UserDto[]> {
    this.requireReady();
    return clone(
      this.registryOf(squareMid).filter(
        (m) => m.membershipState === "JOINED" && m.role === "CO_ADMIN",
      ),
    );
  }

  async getSquareInvitationUrl(squareChatMid: string): Promise<string> {
    this.requireReady();
    if (!this.squareChats.some((c) => c.mid === squareChatMid)) {
      throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    }
    return `https://line.me/ti/g2/mock-${squareChatMid}`;
  }

  async inviteToSquare(
    squareMid: string,
    squareChatMid: string,
    mids: string[],
  ): Promise<void> {
    this.requireReady();
    this.requireSquare(squareMid);
    if (!this.squareChats.some((c) => c.mid === squareChatMid)) {
      throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    }
    const invitees = this.squareInvitees.get(squareMid) ?? [];
    for (const mid of mids) {
      if (!invitees.includes(mid)) invitees.push(mid);
    }
    this.squareInvitees.set(squareMid, invitees);
    this.emit({ type: "chat-updated", chatMid: squareChatMid });
  }

  /**
   * Join-method seeds (previewSquareByTicket / joinSquareByTicket):
   * mock-ticket-joinable = NONE, mock-ticket-approval = APPROVAL
   * (admin question below), mock-ticket-code = CODE (the only
   * accepted join code is "1234"). Tickets from
   * getSquareInvitationUrl (mock-<squareChatMid>) preview as NONE
   * against the existing Square.
   */
  private squareJoinSeed(ticket: string): {
    squareMid: string;
    squareChatMid: string;
    squareName: string;
    type: SquareJoinPreview["joinMethod"]["type"];
    approvalMessage?: string;
    joinCode?: string;
  } | null {
    switch (ticket) {
      case "mock-ticket-joinable":
        return {
          squareMid: "s-joinable",
          squareChatMid: "m-joinable",
          squareName: "招待オープンチャット（モック）",
          type: "NONE",
        };
      case "mock-ticket-approval":
        return {
          squareMid: "s-joinable-approval",
          squareChatMid: "m-joinable-approval",
          squareName: "承認制オープンチャット（モック）",
          type: "APPROVAL",
          approvalMessage: "参加理由を教えてください（モック）",
        };
      case "mock-ticket-code":
        return {
          squareMid: "s-joinable-code",
          squareChatMid: "m-joinable-code",
          squareName: "コード制オープンチャット（モック）",
          type: "CODE",
          joinCode: "1234",
        };
      default:
        return null;
    }
  }

  private selfRegistryEntry(squareMid: string): UserDto | undefined {
    return this.squareRegistry
      .get(squareMid)
      ?.find((m) => m.isSelf || m.mid === SELF.mid);
  }

  async previewSquareByTicket(
    ticket: string,
  ): Promise<SquareJoinPreview> {
    this.requireReady();
    if (!ticket) throw new Error("招待チケットが空です (mock)");
    if (ticket === "mock-square-ticket-age") {
      throw new Error(
        "年齢確認が完了していないため、このオープンチャットに参加できません。年齢確認を行ってください。",
      );
    }
    const seed = this.squareJoinSeed(ticket);
    if (seed) {
      return {
        squareMid: seed.squareMid,
        squareName: seed.squareName,
        squareChatMid: seed.squareChatMid,
        joinMethod: {
          type: seed.type,
          ...(seed.approvalMessage
            ? { approvalMessage: seed.approvalMessage }
            : {}),
        },
        myMembershipState: this.selfRegistryEntry(seed.squareMid)
          ?.membershipState,
        description: "モックのオープンチャット説明です。\nカバー画面の表示確認用。",
        memberCount: 42,
        noteCount: 3,
        squareChatName: "雑談",
      };
    }
    // Ticket from getSquareInvitationUrl: mock-<squareChatMid>.
    const chatMid = ticket.startsWith("mock-") ? ticket.slice("mock-".length) : "";
    const existingChat = this.squareChats.find((c) => c.mid === chatMid);
    if (existingChat) {
      return {
        squareMid: existingChat.squareMid,
        squareName: this.squares.find((sq) => sq.mid === existingChat.squareMid)
          ?.name,
        squareChatMid: existingChat.mid,
        joinMethod: { type: "NONE" },
        myMembershipState: this.selfRegistryEntry(existingChat.squareMid)
          ?.membershipState,
        description: "モックのオープンチャット説明です。",
        memberCount: existingChat.memberCount,
        noteCount: 0,
        squareChatName: existingChat.name,
      };
    }
    throw new Error("招待リンクが無効です (mock)");
  }

  /** Materialize a joined seed Square + chat + registry (once). */
  private materializeJoinedSquare(
    squareMid: string,
    squareChatMid: string,
    squareName: string,
    displayName: string,
  ): void {
    if (!this.squares.some((sq) => sq.mid === squareMid)) {
      this.squares.push({ mid: squareMid, name: squareName, memberCount: 1 });
    }
    if (!this.squareChats.some((c) => c.mid === squareChatMid)) {
      this.squareChats.push({
        mid: squareChatMid,
        squareMid,
        name: "雑談",
        unreadCount: 0,
        memberCount: 1,
      });
      this.squareMembers.set(squareChatMid, [
        { mid: SELF.mid, displayName, isFriend: false },
      ]);
      this.squareMessages.set(squareChatMid, []);
    }
    const registry = this.squareRegistry.get(squareMid) ?? [];
    const self = registry.find((m) => m.isSelf || m.mid === SELF.mid);
    if (self) {
      self.displayName = displayName;
      self.membershipState = "JOINED";
    } else {
      registry.push({
        mid: SELF.mid,
        displayName,
        isFriend: false,
        isSelf: true,
        role: "MEMBER",
        membershipState: "JOINED",
      });
    }
    this.squareRegistry.set(squareMid, registry);
  }

  async joinSquareByTicket(
    ticket: string,
    displayName: string,
    options?: { approvalMessage?: string; joinCode?: string },
  ): Promise<{
    squareMid: string;
    squareChatMid?: string;
    membershipState?: string;
  }> {
    this.requireReady();
    if (!ticket) throw new Error("招待チケットが空です (mock)");
    if (!displayName.trim()) throw new Error("表示名を入力してください (mock)");
    const seed = this.squareJoinSeed(ticket);
    if (seed) {
      if (seed.type === "CODE" && options?.joinCode?.trim() !== seed.joinCode) {
        throw new Error("参加コードが正しくありません (mock)");
      }
      if (seed.type === "APPROVAL") {
        // Join request only: registry entry with the applicant's
        // answer as joinMessage (readable via
        // listSquareMembersByState JOIN_REQUESTED), but the Square
        // does not enter the joined squares/chats lists.
        const registry = this.squareRegistry.get(seed.squareMid) ?? [];
        const self = registry.find((m) => m.isSelf || m.mid === SELF.mid);
        if (self) {
          self.displayName = displayName;
          self.membershipState = "JOIN_REQUESTED";
          self.joinMessage = options?.approvalMessage;
        } else {
          registry.push({
            mid: SELF.mid,
            displayName,
            isFriend: false,
            isSelf: true,
            role: "MEMBER",
            membershipState: "JOIN_REQUESTED",
            joinMessage: options?.approvalMessage,
          });
        }
        this.squareRegistry.set(seed.squareMid, registry);
        return {
          squareMid: seed.squareMid,
          squareChatMid: seed.squareChatMid,
          membershipState: "JOIN_REQUESTED",
        };
      }
      this.materializeJoinedSquare(
        seed.squareMid,
        seed.squareChatMid,
        seed.squareName,
        displayName,
      );
      this.emit({ type: "chat-updated", chatMid: seed.squareChatMid });
      return {
        squareMid: seed.squareMid,
        squareChatMid: seed.squareChatMid,
        membershipState: "JOINED",
      };
    }
    // Ticket from getSquareInvitationUrl: mock-<squareChatMid>.
    const chatMid = ticket.startsWith("mock-") ? ticket.slice("mock-".length) : "";
    const existingChat = this.squareChats.find((c) => c.mid === chatMid);
    if (existingChat) {
      const registry = this.registryOf(existingChat.squareMid);
      const self = registry.find((m) => m.isSelf || m.mid === SELF.mid);
      if (self) {
        self.displayName = displayName;
        self.membershipState = "JOINED";
      }
      this.emitSquareUpdated(existingChat.squareMid);
      return {
        squareMid: existingChat.squareMid,
        squareChatMid: existingChat.mid,
        membershipState: "JOINED",
      };
    }
    // Unknown ticket: join a fresh mock Square so the flow is
    // exercisable end to end.
    const n = ++this.seq;
    const squareMid = `s-joined-${n}`;
    const squareChatMid = `m-joined-${n}`;
    this.materializeJoinedSquare(
      squareMid,
      squareChatMid,
      "招待オープンチャット（モック）",
      displayName,
    );
    this.emit({ type: "chat-updated", chatMid: squareChatMid });
    return { squareMid, squareChatMid, membershipState: "JOINED" };
  }

  async renameChat(chatMid: string, name: string): Promise<void> {
    this.requireReady();
    const chat = this.chats.find((c) => c.mid === chatMid);
    if (!chat) throw new Error(`chat not found: ${chatMid} (mock)`);
    chat.name = name.trim();
    this.emit({ type: "chat-updated", chatMid });
  }

  async getUserCover(mid: string): Promise<string | null> {
    this.requireReady();
    return MOCK_USER_COVERS[mid] ?? null;
  }

  async getGroupCover(chatMid: string): Promise<string | null> {
    this.requireReady();
    const url = MOCK_GROUP_COVERS[chatMid] ?? null;
    // Fill ChatDto.backgroundUrl once fetched, like the real
    // backend's cache overlay on listChats.
    const chat = this.chats.find((c) => c.mid === chatMid);
    if (chat && url) chat.backgroundUrl = url;
    return url;
  }

  async getSquareCover(squareMid: string): Promise<SquareJoinPreview> {
    this.requireReady();
    const square = this.squares.find((sq) => sq.mid === squareMid);
    if (!square) throw new Error("オープンチャットが見つかりません (mock)");
    const chat = this.squareChats.find((c) => c.squareMid === squareMid);
    return {
      squareMid,
      squareName: square.name,
      squareChatMid: chat?.mid,
      joinMethod: { type: "NONE" },
      myMembershipState: "JOINED",
      description: "モックのオープンチャット説明です。\nカバー画面の表示確認用。",
      pictureUrl: square.pictureUrl,
      memberCount: square.memberCount,
      noteCount: 0,
      squareChatName: chat?.name,
    };
  }

  async createSquare(input: SquareCreateInput): Promise<SquareCreateResult> {
    this.requireReady();
    const name = input.name.trim();
    const displayName = input.displayName.trim();
    if (!name) throw new Error("オープンチャット名を入力してください (mock)");
    if (!displayName) throw new Error("表示名を入力してください (mock)");
    if (input.joinMethodType === "CODE") {
      throw new Error("コード制での作成は未対応です (mock)");
    }
    // octid is a referral id with no wire field; accepted and
    // dropped here exactly like the real backend (never logged).
    const n = ++this.seq;
    const squareMid = `s-created-${n}`;
    const squareChatMid = `m-created-${n}`;
    this.materializeJoinedSquare(squareMid, squareChatMid, name, displayName);
    const registry = this.squareRegistry.get(squareMid) ?? [];
    const self = registry.find((m) => m.isSelf || m.mid === SELF.mid);
    if (self) self.role = "ADMIN";
    this.emit({ type: "chat-updated", chatMid: squareChatMid });
    return { squareMid, squareChatMid };
  }

  async getLeftMembersScheme(squareMid?: string): Promise<string | null> {
    this.requireReady();
    return squareMid
      ? `line://app/mock-left-members?to=leftSquareMember&squareEmid=mock-emid-${squareMid.slice(-8)}`
      : "line://app/mock-left-members";
  }

  async listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage> {
    this.requireReady();
    const all = this.squareMessages.get(squareChatMid);
    if (!all) throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    return this.page(all, cursor);
  }

  async sendSquareText(squareChatMid: string, text: string, options?: SendOptions): Promise<MessageDto> {
    this.requireReady();
    if (!text.trim()) throw new Error("空のメッセージは送信できません (mock)");
    const all = this.squareMessages.get(squareChatMid);
    if (!all) throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid: squareChatMid,
      fromMid: SELF.mid,
      kind: "text",
      text,
      createdAt: this.nowFn(),
      e2eeState: "plain",
      readByCount: 0,
      ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
    };
    const decorations = textDecorations(
      text,
      buildDecorationMetadata(text, options?.mentions, options?.lineEmojis),
      [SELF.mid],
    );
    if (decorations) message.decorations = decorations;
    this.appendSquareMessage(squareChatMid, message);
    this.scheduleSquareReply(squareChatMid, message.id);
    return clone(message);
  }

  /**
   * Square counterpart of scheduleReply: every other member marks the
   * sent message as read (message-read events, like
   * NOTIFIED_MARK_AS_READ), then one member replies.
   */
  private scheduleSquareReply(squareChatMid: string, sentMessageId: string): void {
    const members = (this.squareMembers.get(squareChatMid) ?? []).filter((m) => m.mid !== SELF.mid);
    if (members.length === 0) return;
    const fromMid = members[this.replySeq % members.length].mid;
    this.schedule(() => {
      if (this.session.status !== "ready") return;
      const sent = this.squareMessages.get(squareChatMid)?.find((m) => m.id === sentMessageId);
      if (sent && !sent.unsent) {
        sent.readByCount = Math.max(sent.readByCount ?? 0, members.length);
        this.emit({ type: "message-updated", message: clone(sent) });
        for (const member of members) {
          this.emit({
            type: "message-read",
            chatMid: squareChatMid,
            messageId: sent.id,
            readerMid: member.mid,
            at: this.nowFn(),
          });
        }
      }
      const reply: MessageDto = {
        id: this.nextId("m"),
        chatMid: squareChatMid,
        fromMid,
        kind: "text",
        text: REPLY_TEXTS[this.replySeq++ % REPLY_TEXTS.length],
        createdAt: this.nowFn(),
        e2eeState: "plain",
      };
      this.squareMessages.get(squareChatMid)?.push(reply);
      const chat = this.squareChats.find((c) => c.mid === squareChatMid);
      if (chat) chat.unreadCount += 1;
      this.refreshSquareSummary(squareChatMid);
      this.emit({ type: "message", message: clone(reply) });
      this.emit({ type: "chat-updated", chatMid: squareChatMid });
    }, this.opts.replyDelayMs);
  }


  // ---- Announcements ------------------------------------------------------

  async listAnnouncements(
    chatMid: string,
    _square?: boolean,
  ): Promise<AnnouncementDto[]> {
    this.requireReady();
    return clone(this.announcements.get(chatMid) ?? []);
  }

  async createAnnouncement(
    chatMid: string,
    message: MessageDto,
    square?: boolean,
  ): Promise<AnnouncementDto> {
    this.requireReady();
    const text = message.text?.trim() ? message.text : "";
    if (!text) throw new Error("テキストメッセージのみアナウンスできます");
    const dto: AnnouncementDto = {
      seq: String(++this.announcementSeq),
      text,
      creatorMid: SELF.mid,
      createdAt: this.nowFn(),
      messageId: message.id,
    };
    this.announcements.set(chatMid, [
      ...(this.announcements.get(chatMid) ?? []),
      dto,
    ]);
    this.emit({
      type: "announcements",
      chatMid,
      square: square ?? (chatMid.startsWith("m") || chatMid.startsWith("t")),
    });
    return clone(dto);
  }

  async deleteAnnouncement(
    chatMid: string,
    seq: string,
    square?: boolean,
  ): Promise<void> {
    this.requireReady();
    const list = this.announcements.get(chatMid) ?? [];
    if (!list.some((a) => a.seq === seq)) {
      throw new Error(`announcement not found: ${seq} (mock)`);
    }
    this.announcements.set(chatMid, list.filter((a) => a.seq !== seq));
    this.emit({
      type: "announcements",
      chatMid,
      square: square ?? (chatMid.startsWith("m") || chatMid.startsWith("t")),
    });
  }

  // ---- Notes --------------------------------------------------------------

  async listNotes(scope: NoteScope, cursor?: NoteCursor): Promise<NoteDto[]> {
    this.requireReady();
    this.requireNoteScope(scope);
    const sorted = [...(this.notes.get(noteScopeKey(scope)) ?? [])].sort(
      (a, b) =>
        b.updatedAt - a.updatedAt ||
        b.createdAt - a.createdAt ||
        (a.postId < b.postId ? 1 : a.postId > b.postId ? -1 : 0),
    );
    // Page after the cursor note (older than it in list order, so
    // equal timestamps page without skips/dupes). A cursor whose
    // note is gone falls back to strictly-older-than updatedAt.
    let start = 0;
    if (cursor) {
      const index = sorted.findIndex((n) => n.postId === cursor.postId);
      start = index >= 0
        ? index + 1
        : sorted.findIndex((n) => n.updatedAt < cursor.updatedAt);
      if (start < 0) start = sorted.length;
    }
    return clone(sorted.slice(start, start + NOTE_PAGE_SIZE));
  }

  async getNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    this.requireReady();
    return clone(this.requireNote(scope, postId));
  }

  async createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto> {
    this.requireReady();
    this.requireNoteScope(scope);
    const { text } = validateNoteInput(input);
    const now = this.nowFn();
    const note: NoteDto = {
      postId: this.nextId("note"),
      chatMid: noteHomeId(scope),
      text,
      authorMid: SELF.mid,
      authorName: SELF.displayName,
      createdAt: now,
      updatedAt: now,
      likeCount: 0,
      likedByMe: false,
      commentCount: 0,
      comments: [],
      hasMedia: false,
    };
    const key = noteScopeKey(scope);
    this.notes.set(key, [...(this.notes.get(key) ?? []), note]);
    return clone(note);
  }

  async updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto> {
    this.requireReady();
    const note = this.requireNote(scope, postId);
    if (note.authorMid !== SELF.mid) throw new Error("自分のノート以外は編集できません (mock)");
    const { text } = validateNoteInput(input);
    note.text = text;
    note.updatedAt = this.nowFn();
    return clone(note);
  }

  async deleteNote(scope: NoteScope, postId: string): Promise<void> {
    this.requireReady();
    const note = this.requireNote(scope, postId);
    if (note.authorMid !== SELF.mid) throw new Error("自分のノート以外は削除できません (mock)");
    const key = noteScopeKey(scope);
    this.notes.set(key, (this.notes.get(key) ?? []).filter((n) => n.postId !== postId));
  }

  async createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto> {
    this.requireReady();
    const note = this.requireNote(scope, postId);
    const body = text.trim();
    if (!body) throw new Error("コメントを入力してください (mock)");
    const comment: NoteCommentDto = {
      commentId: this.nextId("comment"),
      postId,
      authorMid: SELF.mid,
      authorName: SELF.displayName,
      text: body,
      createdAt: this.nowFn(),
    };
    note.comments = [...note.comments, comment];
    note.commentCount = note.comments.length;
    return clone(comment);
  }

  async likeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    this.requireReady();
    const note = this.requireNote(scope, postId);
    if (!note.likedByMe) {
      note.likedByMe = true;
      note.likeCount += 1;
    }
    return clone(note);
  }

  async unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    this.requireReady();
    const note = this.requireNote(scope, postId);
    if (note.likedByMe) {
      note.likedByMe = false;
      note.likeCount = Math.max(0, note.likeCount - 1);
    }
    return clone(note);
  }

  private requireNoteScope(scope: NoteScope): void {
    if (scope.kind === "square") {
      // Notes belong to the Square (squareMid); the chat is only
      // context, but it must exist and belong to that Square.
      const chat = this.squareChats.find((c) => c.mid === scope.chatMid);
      if (!chat || chat.squareMid !== scope.squareMid
        || !this.squares.some((sq) => sq.mid === scope.squareMid)) {
        throw new Error(`square not found: ${scope.squareMid} (mock)`);
      }
      return;
    }
    const chat = this.chats.find((c) => c.mid === scope.chatMid);
    if (!chat || chat.type === "user") {
      throw new Error(`group chat not found: ${scope.chatMid} (mock)`);
    }
  }

  private requireNote(scope: NoteScope, postId: string): NoteDto {
    this.requireNoteScope(scope);
    const note = (this.notes.get(noteScopeKey(scope)) ?? []).find((n) => n.postId === postId);
    if (!note) throw new Error(`note not found: ${postId} (mock)`);
    return note;
  }

  // ---- Albums -------------------------------------------------------------
  // Group / 1:1 talk chats only (Square has no albums).

  async listAlbums(chatMid: string): Promise<AlbumDto[]> {
    this.requireReady();
    this.requireAlbumChat(chatMid);
    return clone(
      [...(this.albums.get(chatMid) ?? [])]
        .map((entry) => ({ ...entry.album, mediaCount: entry.media.length }))
        .sort((a, b) => b.createdAt - a.createdAt),
    );
  }

  async listAlbumMedia(chatMid: string, albumId: string): Promise<AlbumMediaDto[]> {
    this.requireReady();
    const entry = this.requireAlbum(chatMid, albumId);
    return clone([...entry.media].sort((a, b) => b.createdAt - a.createdAt));
  }

  async createAlbum(chatMid: string, input: AlbumInput): Promise<AlbumDto> {
    this.requireReady();
    this.requireAlbumChat(chatMid);
    const title = validateAlbumTitle(input.title);
    const now = this.nowFn();
    const album: AlbumDto = {
      albumId: this.nextId("album"),
      chatMid,
      title,
      mediaCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.albums.set(chatMid, [...(this.albums.get(chatMid) ?? []), { album, media: [] }]);
    return clone(album);
  }

  async renameAlbum(chatMid: string, albumId: string, title: string): Promise<AlbumDto> {
    this.requireReady();
    const entry = this.requireAlbum(chatMid, albumId);
    entry.album.title = validateAlbumTitle(title);
    entry.album.updatedAt = this.nowFn();
    return clone({ ...entry.album, mediaCount: entry.media.length });
  }

  async deleteAlbum(chatMid: string, albumId: string): Promise<void> {
    this.requireReady();
    const entry = this.requireAlbum(chatMid, albumId);
    for (const media of entry.media) this.albumMediaBlobs.delete(media.mediaId);
    this.albums.set(
      chatMid,
      (this.albums.get(chatMid) ?? []).filter((e) => e.album.albumId !== albumId),
    );
  }

  async addAlbumMedia(
    chatMid: string,
    albumId: string,
    files: File[],
    options?: MediaTransferOptions,
  ): Promise<AlbumMediaDto[]> {
    this.requireReady();
    const entry = this.requireAlbum(chatMid, albumId);
    if (this.settings.obsMode === "disabled") throw obsDisabledError();
    if (files.length === 0) throw new Error("追加するファイルを選んでください (mock)");
    let loaded = 0;
    const total = files.reduce((sum, f) => sum + f.size, 0);
    for (const file of files) {
      if (options?.signal?.aborted) throw mockAbortError();
      if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
        throw new Error(`アルバムに追加できるのは写真と動画だけです: ${file.name} (mock)`);
      }
      options?.onProgress?.({ phase: "uploading", loaded, total });
      const mediaId = this.nextId("album-media");
      this.albumMediaBlobs.set(mediaId, file);
      entry.media.push({
        mediaId,
        albumId,
        chatMid,
        kind: file.type.startsWith("video/") ? "video" : "image",
        oid: `mock-oid-${mediaId}`,
        createdAt: this.nowFn(),
        ownerMid: SELF.mid,
      });
      loaded += file.size;
      options?.onProgress?.({ phase: "uploading", loaded, total });
    }
    entry.album.updatedAt = this.nowFn();
    return this.listAlbumMedia(chatMid, albumId);
  }

  async deleteAlbumMedia(
    chatMid: string,
    albumId: string,
    mediaIds: string[],
  ): Promise<void> {
    this.requireReady();
    const entry = this.requireAlbum(chatMid, albumId);
    const removing = new Set(mediaIds);
    for (const mediaId of removing) this.albumMediaBlobs.delete(mediaId);
    entry.media = entry.media.filter((m) => !removing.has(m.mediaId));
    entry.album.updatedAt = this.nowFn();
  }

  async downloadAlbumMedia(
    chatMid: string,
    albumId: string,
    media: AlbumMediaDto,
    options?: MediaTransferOptions,
  ): Promise<Blob> {
    this.requireReady();
    const entry = this.requireAlbum(chatMid, albumId);
    if (this.settings.obsMode === "disabled") throw obsDisabledError();
    if (options?.signal?.aborted) throw mockAbortError();
    const found = entry.media.find((m) => m.mediaId === media.mediaId);
    if (!found) throw new Error(`album media not found: ${media.mediaId} (mock)`);
    options?.onProgress?.({ phase: "downloading", loaded: 0 });
    const blob =
      this.albumMediaBlobs.get(found.mediaId) ??
      new Blob([IMAGE_PLACEHOLDER], { type: "image/svg+xml" });
    options?.onProgress?.({ phase: "downloading", loaded: blob.size, total: blob.size });
    return blob;
  }

  private requireAlbumChat(chatMid: string): void {
    const chat = this.chats.find((c) => c.mid === chatMid);
    if (!chat || chat.type === "room") {
      throw new Error(`album chat not found: ${chatMid} (mock)`);
    }
  }

  private requireAlbum(
    chatMid: string,
    albumId: string,
  ): { album: AlbumDto; media: AlbumMediaDto[] } {
    this.requireAlbumChat(chatMid);
    const entry = (this.albums.get(chatMid) ?? []).find(
      (e) => e.album.albumId === albumId,
    );
    if (!entry) throw new Error(`album not found: ${albumId} (mock)`);
    return entry;
  }

  // ---- OBS media ----------------------------------------------------------

  async getChatapps(): Promise<ChatappDto[]> {
    return [
      {
        chatappId: "1477715170", name: "投票",
        url: "https://liff.line.me/1477715170-Pl2JnXpR",
        availableChatTypes: [2, 3, 4, 1],
      },
      {
        chatappId: "1655112642", name: "日程調整",
        url: "https://liff.line.me/1655112642-8v0aXBwM/event/chat/create",
        availableChatTypes: [1, 2, 3],
      },
    ];
  }

  async issueLiffView(liffId: string, chatMid?: string): Promise<LiffViewDto> {
    const endpoint = this.settings.endpoint;
    const base = endpoint.startsWith("http")
      ? endpoint.replace(/\/$/, "")
      : "http://127.0.0.1:8917";
    // JWT-shaped mock contextToken so getContext() expansion is
    // exercisable end to end (real token format is undocumented).
    const b64url = (v: unknown) =>
      btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const type = !chatMid ? "none"
      : chatMid.startsWith("u") ? "utou"
      : chatMid.startsWith("c") ? "group"
      : chatMid.startsWith("r") ? "room" : "squareChat";
    const claims: Record<string, unknown> = {
      type, viewType: "full", userId: SELF.mid, liffId,
      ...(type === "utou" ? { utouId: chatMid } : {}),
      ...(type === "group" ? { groupId: chatMid } : {}),
      ...(type === "room" ? { roomId: chatMid } : {}),
      ...(type === "squareChat" ? { squareChatId: chatMid } : {}),
    };
    return {
      liffId,
      url: `${base}/liff-app/${encodeURIComponent(liffId)}`,
      appName: "モックLIFF",
      accessToken: `mock-liff-access-${liffId}`,
      idToken: "mock-liff-id-token",
      contextToken: chatMid
        ? `${b64url({ alg: "none", typ: "JWT" })}.${b64url(claims)}.mock-signature`
        : undefined,
      featureToken: "mock-liff-feature-token",
      scopes: ["profile", "openid", "email", "chat_message.write"],
      features: [],
      channelId: "mock-channel",
      viewType: "full",
      accessTokenExpiresIn: 3600,
    };
  }

  /** Raw thrift-shaped structs for debug.raw (mock values, incl. Int64/binary/chunks). */
  async getRawData(target: RawTarget): Promise<unknown> {
    this.requireReady();
    switch (target.kind) {
      case "profile":
        return { mid: SELF.mid, displayName: SELF.displayName, statusMessage: SELF.statusMessage ?? "",
          createdTimeMillis: BigInt(this.nowFn()), profileType: "LINE" };
      case "user": {
        // Self is not in FRIENDS; userMenu on the own profile must still
        // resolve (linejs backend returns base.profile the same way).
        if (target.mid === SELF.mid) {
          return { mid: SELF.mid, displayName: SELF.displayName, statusMessage: SELF.statusMessage ?? "",
            createdTimeMillis: BigInt(this.nowFn()), profileType: "LINE" };
        }
        const f = FRIENDS.find((x) => x.mid === target.mid);
        if (!f) throw new Error(`user not found: ${target.mid} (mock)`);
        return { mid: f.mid, displayName: f.displayName, statusMessage: f.statusMessage ?? "",
          type: "FRIEND", status: "FRIEND", createdTime: BigInt(this.nowFn()) };
      }
      case "chat":
      case "group": {
        const c = this.chats.find((x) => x.mid === target.chatMid);
        if (!c) throw new Error(`chat not found: ${target.chatMid} (mock)`);
        return { chatMid: c.mid, type: c.type.toUpperCase(), chatName: c.name,
          createdTime: BigInt(this.nowFn()), notificationDisabled: Boolean(c.muted),
          extra: { groupExtra: { memberMids: Object.fromEntries(
            (this.chatPeers.get(c.mid) ?? []).map((m) => [m, BigInt(this.nowFn())])) } } };
      }
      case "square": {
        const sq = this.squares.find((x) => x.mid === target.squareMid);
        if (!sq) throw new Error(`square not found: ${target.squareMid} (mock)`);
        return { mid: sq.mid, name: sq.name, type: "OPEN", state: "ALIVE",
          revision: BigInt(42), memberCount: sq.memberCount ?? 0 };
      }
      case "squareChat": {
        const c = this.squareChats.find((x) => x.mid === target.squareChatMid);
        if (!c) throw new Error(`squareChat not found: ${target.squareChatMid} (mock)`);
        return { squareChatMid: c.mid, squareMid: c.squareMid, name: c.name, type: "OPEN",
          state: "ALIVE", squareChatRevision: BigInt(7), maxMemberCount: 5000 };
      }
      case "squareMember": {
        const members = this.squareMembers.get(target.squareChatMid) ?? [];
        const m = members.find((x) => x.mid === target.mid);
        if (!m) throw new Error(`square member not found: ${target.mid} (mock)`);
        return { squareMemberMid: m.mid, displayName: m.displayName, membershipState: "JOINED",
          role: "MEMBER", revision: BigInt(3) };
      }
      case "message": {
        const list = target.square
          ? (this.squareMessages.get(target.chatMid) ?? [])
          : (this.messages.get(target.chatMid) ?? []);
        const m = list.find((x) => x.id === target.messageId);
        if (!m) throw new Error(`message not found: ${target.messageId} (mock)`);
        const raw = {
          from: m.fromMid, to: m.chatMid, id: m.id,
          createdTime: BigInt(m.createdAt), deliveredTime: BigInt(m.createdAt),
          text: m.text ?? "", contentType: m.kind === "text" ? "NONE" : m.kind.toUpperCase(),
          contentMetadata: m.e2eeState === "decrypted" ? { e2eeVersion: "2" } : {},
          // Host must reduce chunks to lengths; binary shown hex/base64.
          chunks: m.e2eeState === "decrypted"
            ? [new Uint8Array([1, 2, 3, 4]), new Uint8Array(32).fill(7)] : [],
          rawBinarySample: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
          readCount: m.readByCount ?? 0,
        };
        return target.square
          ? { message: raw, fromType: "USER", squareMessageRevision: BigInt(9), state: "NORMAL" }
          : raw;
      }
    }
  }

  async downloadMedia(message: MessageDto, options?: MediaTransferOptions): Promise<Blob> {
    this.requireReady();
    const { obsMode, obsProxyUrl } = this.settings;
    if (obsMode === "disabled") throw obsDisabledError();
    if (options?.signal?.aborted) throw mockAbortError();
    options?.onProgress?.({ phase: "downloading", loaded: 0, total: message.media?.size });
    let blob: Blob;
    const local = this.localMedia.get(`${message.chatMid}:${message.id}`);
    if (local) {
      blob = local;
    } else if (obsMode === "proxy") {
      const base = requireProxyBase(obsProxyUrl);
      const url =
        `${base}/download?chatMid=${encodeURIComponent(message.chatMid)}` +
        `&messageId=${encodeURIComponent(message.id)}`;
      const res = await this.proxyFetch(url);
      blob = await res.blob();
    } else {
      // direct: placeholder media is fetchable as-is (data: / stickershop URL).
      const directUrl = message.media?.previewUrl ?? message.sticker?.imageUrl;
      if (directUrl) {
        const res = await this.fetchFn(directUrl);
        if (!res.ok) throw new Error(`OBS direct download failed: HTTP ${res.status} (mock)`);
        blob = await res.blob();
      } else {
        blob = new Blob([message.text ?? ""], { type: "text/plain" });
      }
    }
    if (options?.signal?.aborted) throw mockAbortError();
    options?.onProgress?.({ phase: "downloading", loaded: blob.size, total: blob.size });
    return blob;
  }

  async uploadMedia(chatMid: string, file: File, options?: MediaTransferOptions): Promise<MessageDto> {
    this.requireReady();
    const isSquare = this.squareMessages.has(chatMid);
    const chat = isSquare ? undefined : this.ensureUserChat(chatMid);
    const { obsMode, obsProxyUrl } = this.settings;
    if (obsMode === "disabled") throw obsDisabledError();
    if (options?.signal?.aborted) throw mockAbortError();
    if (file.size === 0) throw new Error("空のファイルは送信できません");
    // Talk 1:1/group is E2EE in the real backend; mirror the phases so
    // the UI progress display is exercised the same way.
    if (!isSquare && chat && chat.type !== "room") {
      options?.onProgress?.({ phase: "encrypting" });
    }
    options?.onProgress?.({ phase: "uploading", loaded: 0, total: file.size });
    if (obsMode === "proxy") {
      const base = requireProxyBase(obsProxyUrl);
      const form = new FormData();
      form.append("chatMid", chatMid);
      form.append("file", file, file.name);
      await this.proxyFetch(`${base}/upload`, { method: "POST", body: form });
    }
    if (options?.signal?.aborted) throw mockAbortError();
    options?.onProgress?.({ phase: "uploading", loaded: file.size, total: file.size });
    options?.onProgress?.({ phase: "sending" });
    const kind: MessageDto["kind"] = file.type.startsWith("image/")
      ? "image"
      : file.type.startsWith("video/")
        ? "video"
        : file.type.startsWith("audio/")
          ? "audio"
          : "file";
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid,
      fromMid: SELF.mid,
      kind,
      createdAt: this.nowFn(),
      e2eeState: chat?.type === "user" || chat?.type === "group" ? "decrypted" : "plain",
      media: { fileName: file.name, size: file.size },
      readByCount: 0,
    };
    this.localMedia.set(`${chatMid}:${message.id}`, file);
    if (isSquare) this.appendSquareMessage(chatMid, message);
    else {
      this.appendMessage(chatMid, message);
      this.scheduleReply(chatMid, message.id);
    }
    return clone(message);
  }

  // ---- events / lifecycle -------------------------------------------------

  async exportStorage(): Promise<Record<string, unknown>> {
    return this.storage.entries();
  }

  async importStorage(
    entries: Record<string, unknown>,
    mode: StorageImportMode,
  ): Promise<number> {
    return this.storage.importEntries(entries, mode);
  }

  subscribe(handler: (event: BackendEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  dispose(): void {
    this.disposed = true;
    this.loginGeneration++;
    this.cancelTimersAndLogins(new Error("login cancelled (mock disposed)"));
    this.handlers.clear();
  }

  // ---- internals ----------------------------------------------------------

  private makeSeedList(chatMid: string, list: SeedMessage[], now: number): MessageDto[] {
    const messages = list.map((s) => this.makeMessage(chatMid, s, now));
    list.forEach((s, i) => {
      if (s.replyToIndex !== undefined && messages[s.replyToIndex]) {
        messages[i].replyToId = messages[s.replyToIndex].id;
      } else if (s.replyToId) {
        messages[i].replyToId = s.replyToId;
      }
    });
    return messages;
  }

  private makeMessage(chatMid: string, seed: SeedMessage, now: number): MessageDto {
    const kind = seed.kind ?? "text";
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid,
      fromMid: seed.fromMid,
      kind,
      createdAt: now - seed.minutesAgo * 60_000,
      e2eeState: seed.e2eeState ?? "plain",
    };
    if (seed.text !== undefined) message.text = seed.text;
    if (kind === "sticker" && seed.stickerId) {
      message.sticker = {
        packageId: "1",
        stickerId: seed.stickerId,
        imageUrl: stickerUrl(seed.stickerId),
      };
    }
    if (kind === "image") {
      message.media = { fileName: "mock-image.svg", size: IMAGE_PLACEHOLDER.length, previewUrl: IMAGE_PLACEHOLDER };
    }
    if (seed.media) message.media = clone(seed.media);
    if (seed.unsent) message.unsent = true;
    if (seed.decorations) message.decorations = clone(seed.decorations);
    if (seed.flex) message.flex = clone(seed.flex);
    if (seed.note) message.note = clone(seed.note);
    if (seed.contact) message.contact = clone(seed.contact);
    if (seed.rich) message.rich = clone(seed.rich);
    if (seed.reactions) message.reactions = clone(seed.reactions);
    if (seed.readByCount !== undefined) message.readByCount = seed.readByCount;
    return message;
  }

  private page(all: MessageDto[], cursor?: string): MessagePage {
    // cursor = index (in the full oldest->newest list) one past the oldest
    // message of the previously returned page; absent = latest page.
    const end = cursor === undefined ? all.length : Math.min(Number(cursor), all.length);
    if (!Number.isFinite(end) || end < 0) throw new Error(`invalid cursor: ${cursor} (mock)`);
    const start = Math.max(0, end - this.opts.messagePageSize);
    return {
      messages: clone(all.slice(start, end)),
      ...(start > 0 ? { nextCursor: String(start) } : {}),
    };
  }

  private appendSquareMessage(squareChatMid: string, message: MessageDto): void {
    const all = this.squareMessages.get(squareChatMid);
    if (!all) throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    all.push(message);
    this.refreshSquareSummary(squareChatMid);
    this.emit({ type: "message", message: clone(message) });
    this.emit({ type: "chat-updated", chatMid: squareChatMid });
  }

  private appendMessage(chatMid: string, message: MessageDto): void {
    const all = this.messages.get(chatMid);
    if (!all) throw new Error(`chat not found: ${chatMid} (mock)`);
    all.push(message);
    this.refreshChatSummary(chatMid);
    this.emit({ type: "message", message: clone(message) });
    this.emit({ type: "chat-updated", chatMid });
  }

  private scheduleReply(chatMid: string, sentMessageId: string): void {
    const peers = this.chatPeers.get(chatMid) ?? [];
    if (peers.length === 0) return;
    const fromMid = peers[this.replySeq % peers.length];
    const chat = this.chats.find((c) => c.mid === chatMid);
    this.schedule(() => {
      if (this.session.status !== "ready") return;
      // Read receipt for the sent message, then the peer's reply.
      const sent = this.messages.get(chatMid)?.find((m) => m.id === sentMessageId);
      if (sent && !sent.unsent) {
        sent.readByCount = Math.max(sent.readByCount ?? 0, chat?.type === "user" ? 1 : peers.length);
        this.emit({ type: "message-updated", message: clone(sent) });
        for (const readerMid of peers) {
          this.emit({ type: "message-read", chatMid, messageId: sent.id, readerMid, at: this.nowFn() });
        }
      }
      const reply: MessageDto = {
        id: this.nextId("m"),
        chatMid,
        fromMid,
        kind: "text",
        text: REPLY_TEXTS[this.replySeq++ % REPLY_TEXTS.length],
        createdAt: this.nowFn(),
        e2eeState: chat?.type === "user" ? "decrypted" : "plain",
      };
      if (chat) chat.unreadCount += 1;
      this.appendMessage(chatMid, reply);
    }, this.opts.replyDelayMs);
  }

  private refreshChatSummary(chatMid: string): void {
    const chat = this.chats.find((c) => c.mid === chatMid);
    const last = this.messages.get(chatMid)?.at(-1);
    if (!chat || !last) return;
    chat.lastMessage = clone(last);
    chat.lastMessageText = summaryText(last);
    chat.lastMessageAt = last.createdAt;
    chat.mentioned = (this.messages.get(chatMid) ?? []).some((m) => m.decorations?.some((d) => d.mention?.self)) || undefined;
  }

  private refreshSquareSummary(squareChatMid: string): void {
    const chat = this.squareChats.find((c) => c.mid === squareChatMid);
    const last = this.squareMessages.get(squareChatMid)?.at(-1);
    if (!chat || !last) return;
    chat.lastMessage = clone(last);
    chat.lastMessageText = summaryText(last);
    chat.lastMessageAt = last.createdAt;
    chat.mentioned = (this.squareMessages.get(squareChatMid) ?? []).some((m) => m.decorations?.some((d) => d.mention?.self)) || undefined;
  }

  private beginLogin(): number {
    if (this.disposed) throw new Error("backend disposed (mock)");
    this.session = { status: "logging-in" };
    this.emit({ type: "session", state: clone(this.session) });
    return ++this.loginGeneration;
  }

  private finishLogin(
    events: LoginEvents,
    pinDelayMs: number | undefined,
    readyDelayMs: number,
    options: {
      signal?: AbortSignal;
      generation: number;
      /** QR expiry simulation: reject with the TimeoutError instead of ready. */
      expireAfterMs?: number;
    },
  ): Promise<SessionState> {
    const { signal, generation, expireAfterMs } = options;
    return new Promise<SessionState>((resolve, reject) => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      let settled = false;
      const cleanup = () => {
        for (const id of timers) {
          clearTimeout(id);
          this.timers.delete(id);
        }
        this.pendingLoginRejects.delete(cancel);
        signal?.removeEventListener("abort", onAbort);
      };
      const settleReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      // Abort / expiry return the session to logged-out (never error),
      // but only when this attempt is still the latest one.
      const backToLoggedOut = () => {
        if (generation !== this.loginGeneration) return;
        this.session = { status: "logged-out" };
        this.emit({ type: "session", state: clone(this.session) });
      };
      const onAbort = () => {
        backToLoggedOut();
        settleReject(createAbortError());
      };
      const cancel = (err: Error) => settleReject(err);
      this.pendingLoginRejects.add(cancel);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      if (pinDelayMs !== undefined) {
        timers.push(
          this.schedule(() => {
            if (!settled && generation === this.loginGeneration) {
              events.onPin?.(String(Math.floor(100000 + Math.random() * 900000)));
            }
          }, pinDelayMs),
        );
      }
      if (expireAfterMs !== undefined) {
        timers.push(
          this.schedule(() => {
            backToLoggedOut();
            settleReject(createQrCodeTimeoutError());
          }, expireAfterMs),
        );
        return;
      }
      timers.push(
        this.schedule(() => {
          if (settled) return;
          if (generation !== this.loginGeneration) {
            // Superseded by a newer attempt: never log in from a stale QR.
            settleReject(createAbortError());
            return;
          }
          settled = true;
          cleanup();
          this.session = { status: "ready", profile: clone(this.profile) };
          this.emit({ type: "session", state: clone(this.session) });
          this.emit({ type: "connection", connected: true });
          resolve(clone(this.session));
        }, readyDelayMs),
      );
    });
  }

  private schedule(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const id = setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  private cancelTimersAndLogins(err: Error): void {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    const rejects = [...this.pendingLoginRejects];
    this.pendingLoginRejects.clear();
    for (const reject of rejects) reject(err);
  }

  private async proxyFetch(url: string, init?: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(url, init);
    } catch (e) {
      throw new Error(`OBS proxy fetch failed (${url}): ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new Error(`OBS proxy fetch failed (${url}): HTTP ${res.status}`);
    return res;
  }

  private requireReady(): void {
    if (this.session.status !== "ready") throw new Error("not logged in (mock)");
  }

  private requireChat(chatMid: string): ChatDto {
    const chat = this.chats.find((c) => c.mid === chatMid);
    if (!chat) throw new Error(`chat not found: ${chatMid} (mock)`);
    return chat;
  }

  private requireMessage(chatMid: string, messageId: string): MessageDto {
    const message =
      this.messages.get(chatMid)?.find((m) => m.id === messageId) ??
      this.squareMessages.get(chatMid)?.find((m) => m.id === messageId);
    if (!message) throw new Error(`message not found: ${messageId} (mock)`);
    return message;
  }

  private nextId(prefix: string): string {
    return `${prefix}-${++this.seq}`;
  }

  private emit(event: BackendEvent): void {
    for (const handler of [...this.handlers]) {
      try {
        handler(event);
      } catch {
        // A broken UI handler must not break the backend.
      }
    }
  }
}

function summaryText(message: MessageDto): string {
  if (message.unsent) return "メッセージの送信を取り消しました";
  if (message.e2eeState === "failed") return "復号できませんでした";
  switch (message.kind) {
    case "sticker":
      return "[スタンプ]";
    case "image":
      return "[写真]";
    case "video":
      return "[動画]";
    case "audio":
      return "[ボイスメッセージ]";
    case "file":
      return `[ファイル] ${message.media?.fileName ?? ""}`.trim();
    case "location":
      return "[位置情報]";
    case "call":
      return "[通話]";
    default:
      return message.text ?? "";
  }
}

function mockAbortError(): Error {
  const error = new Error("メディア転送をキャンセルしました");
  error.name = "AbortError";
  return error;
}

function obsDisabledError(): Error {
  return new Error(
    "OBS が無効です (OBS disabled): 設定で obsMode を proxy / direct に変更してください",
  );
}

function requireProxyBase(obsProxyUrl: string): string {
  const base = obsProxyUrl.trim().replace(/\/+$/, "");
  if (!base) {
    throw new Error("OBS proxy URL が未設定です: 設定で自分の OBS proxy URL を入力してください");
  }
  return base;
}

function noteScopeKey(scope: NoteScope): string {
  return `${scope.kind}:${noteHomeId(scope)}`;
}

function validateAlbumTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) throw new Error("アルバム名を入力してください (mock)");
  return trimmed;
}

function validateNoteInput(input: NoteInput): NoteInput {
  const text = input.text.trim();
  if (!text) throw new Error("ノートの本文を入力してください (mock)");
  return { text };
}
