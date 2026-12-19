// MockBackend: in-memory LineBackend for UI development / display checks.
// No network except OBS proxy mode, which really fetches the configured
// proxy URL (so a misconfigured proxy surfaces as an error, like the real
// backend). All data is fictional and deterministic apart from timestamps
// (relative to construction time) and the login PIN.
import {
  DEFAULT_SETTINGS,
  type BackendEvent,
  type ChatDto,
  type ConnectionSettings,
  type LineBackend,
  type LoginEvents,
  type MessageDto,
  type MessagePage,
  type ProfileDto,
  type SendOptions,
  type SessionState,
  type SquareChatDto,
  type SquareDto,
  type UserDto,
} from "./types";

export interface MockBackendOptions {
  /** Delay before the QR login PIN is shown. Default 1200ms. */
  qrPinDelayMs?: number;
  /** Delay before QR login completes. Default 3000ms. */
  qrReadyDelayMs?: number;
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

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface SeedMessage {
  fromMid: string;
  kind?: MessageDto["kind"];
  text?: string;
  minutesAgo: number;
  e2eeState?: MessageDto["e2eeState"];
  stickerId?: string;
  reactions?: MessageDto["reactions"];
  readByCount?: number;
}

export class MockBackend implements LineBackend {
  readonly kind = "mock" as const;

  private settings: ConnectionSettings;
  private readonly opts: Required<Omit<MockBackendOptions, "now" | "fetchFn">>;
  private readonly nowFn: () => number;
  private readonly fetchFn: typeof fetch;

  private session: SessionState = { status: "logged-out" };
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
    this.nowFn = options.now ?? (() => Date.now());
    this.fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));

    const now = this.nowFn();
    this.chats = [
      { mid: "c-aoi", type: "user", name: "佐藤 葵", unreadCount: 2, pinned: true },
      { mid: "c-ken", type: "user", name: "鈴木 健", unreadCount: 0 },
      { mid: "c-misaki", type: "user", name: "高橋 美咲", unreadCount: 1 },
      { mid: "c-group-dev", type: "group", name: "開発チーム", memberCount: 5, unreadCount: 3 },
      { mid: "c-group-family", type: "group", name: "家族", memberCount: 4, unreadCount: 0 },
      { mid: "c-room-lunch", type: "room", name: "ランチ調整", memberCount: 3, unreadCount: 0 },
    ];
    this.chatPeers.set("c-aoi", ["u-aoi"]);
    this.chatPeers.set("c-ken", ["u-ken"]);
    this.chatPeers.set("c-misaki", ["u-misaki"]);
    this.chatPeers.set("c-group-dev", ["u-ken", "u-misaki", "u-sho", "u-rin"]);
    this.chatPeers.set("c-group-family", ["u-yui", "u-yuma", "u-aoi"]);
    this.chatPeers.set("c-room-lunch", ["u-ken", "u-aoi"]);

    const seed = (chatMid: string, list: SeedMessage[]) => {
      this.messages.set(
        chatMid,
        list.map((s) => this.makeMessage(chatMid, s, now)),
      );
    };
    seed("c-aoi", [
      { fromMid: "u-aoi", text: "おはよう！今日の予定どうする？", minutesAgo: 180, e2eeState: "decrypted" },
      { fromMid: SELF.mid, text: "昼からなら空いてるよ", minutesAgo: 175, e2eeState: "decrypted", readByCount: 1 },
      { fromMid: "u-aoi", kind: "sticker", stickerId: "1", minutesAgo: 170, e2eeState: "decrypted" },
      { fromMid: "u-aoi", text: "じゃあ13時に駅前で！", minutesAgo: 12, e2eeState: "decrypted" },
      { fromMid: "u-aoi", text: "遅れそうだったら連絡してね", minutesAgo: 10, e2eeState: "decrypted" },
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
      { fromMid: "u-sho", text: "大丈夫です", minutesAgo: 235, reactions: [{ mid: "u-misaki", reaction: "👍" }] },
      { fromMid: SELF.mid, text: "資料は共有ドライブに上げました", minutesAgo: 230, readByCount: 3 },
      { fromMid: "u-rin", text: "ありがとうございます！", minutesAgo: 45, e2eeState: "no-key" },
      { fromMid: "u-ken", text: "では明日よろしくお願いします", minutesAgo: 40 },
      { fromMid: "u-misaki", kind: "sticker", stickerId: "2", minutesAgo: 38 },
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

    this.squares = [
      { mid: "sq-hobby", name: "趣味の広場（モック）", memberCount: 128 },
      { mid: "sq-dev", name: "開発コミュニティ（モック）", memberCount: 512 },
    ];
    this.squareChats = [
      { mid: "sqc-hobby-talk", squareMid: "sq-hobby", name: "雑談", unreadCount: 5 },
      { mid: "sqc-hobby-photo", squareMid: "sq-hobby", name: "写真共有", unreadCount: 0 },
      { mid: "sqc-dev-qa", squareMid: "sq-dev", name: "質問部屋", unreadCount: 2 },
    ];
    const byMid = (mid: string) => FRIENDS.find((f) => f.mid === mid)!;
    this.squareMembers.set("sqc-hobby-talk", [byMid("u-aoi"), byMid("u-sho"), byMid("u-yui")]);
    this.squareMembers.set("sqc-hobby-photo", [byMid("u-misaki"), byMid("u-rin")]);
    this.squareMembers.set("sqc-dev-qa", [byMid("u-ken"), byMid("u-daisuke"), byMid("u-yuma")]);
    const seedSquare = (chatMid: string, list: SeedMessage[]) => {
      this.squareMessages.set(chatMid, list.map((s) => this.makeMessage(chatMid, s, now)));
      this.refreshSquareSummary(chatMid);
    };
    seedSquare("sqc-hobby-talk", [
      { fromMid: "u-sho", text: "週末の予定は？", minutesAgo: 120 },
      { fromMid: "u-aoi", text: "山に登る予定です", minutesAgo: 110 },
    ]);
    seedSquare("sqc-hobby-photo", [
      { fromMid: "u-misaki", kind: "image", minutesAgo: 900 },
      { fromMid: "u-rin", text: "きれい！", minutesAgo: 890 },
    ]);
    seedSquare("sqc-dev-qa", [
      { fromMid: "u-ken", text: "ビルドが通らない件、誰か分かりますか？", minutesAgo: 200 },
      { fromMid: "u-daisuke", text: "キャッシュを消すと直ることがあります", minutesAgo: 190 },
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

  loginWithQr(events: LoginEvents): Promise<SessionState> {
    this.beginLogin();
    // Dummy QR payload; the UI renders it as a QR code. Not a real LINE URL.
    events.onQrUrl?.(`line://au/q/mock-${this.nowFn().toString(36)}-${++this.seq}`);
    return this.finishLogin(events, this.opts.qrPinDelayMs, this.opts.qrReadyDelayMs);
  }

  loginWithPassword(email: string, password: string, events: LoginEvents): Promise<SessionState> {
    if (!email.includes("@") || !password) {
      return Promise.reject(new Error("メールアドレスとパスワードを入力してください (mock)"));
    }
    this.beginLogin();
    return this.finishLogin(events, this.opts.passwordPinDelayMs, this.opts.passwordReadyDelayMs);
  }

  loginWithToken(token: string): Promise<SessionState> {
    if (!token.trim()) return Promise.reject(new Error("トークンが空です (mock)"));
    this.beginLogin();
    return this.finishLogin({}, undefined, this.opts.tokenReadyDelayMs);
  }

  async logout(): Promise<void> {
    this.cancelTimersAndLogins(new Error("login cancelled (mock logout)"));
    this.session = { status: "logged-out" };
    this.emit({ type: "session", state: clone(this.session) });
    this.emit({ type: "connection", connected: false });
  }

  async getProfile(): Promise<ProfileDto> {
    this.requireReady();
    return clone(SELF);
  }

  // ---- friends / chats / messages ----------------------------------------

  async listFriends(): Promise<UserDto[]> {
    this.requireReady();
    return clone(FRIENDS);
  }

  async listChats(): Promise<ChatDto[]> {
    this.requireReady();
    return clone(
      [...this.chats].sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0)),
    );
  }

  async listMessages(chatMid: string, cursor?: string): Promise<MessagePage> {
    this.requireReady();
    const all = this.messages.get(chatMid);
    if (!all) throw new Error(`chat not found: ${chatMid} (mock)`);
    return this.page(all, cursor);
  }

  async sendText(chatMid: string, text: string, options?: SendOptions): Promise<MessageDto> {
    this.requireReady();
    if (!text.trim()) throw new Error("空のメッセージは送信できません (mock)");
    const chat = this.requireChat(chatMid);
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
    this.appendMessage(chatMid, message);
    this.scheduleReply(chatMid, message.id);
    return clone(message);
  }

  async sendSticker(chatMid: string, packageId: string, stickerId: string): Promise<MessageDto> {
    this.requireReady();
    const chat = this.requireChat(chatMid);
    const message: MessageDto = {
      id: this.nextId("m"),
      chatMid,
      fromMid: SELF.mid,
      kind: "sticker",
      createdAt: this.nowFn(),
      e2eeState: chat.type === "user" ? "decrypted" : "plain",
      sticker: { packageId, stickerId, imageUrl: stickerUrl(stickerId) },
      readByCount: 0,
    };
    this.appendMessage(chatMid, message);
    this.scheduleReply(chatMid, message.id);
    return clone(message);
  }

  async markRead(chatMid: string, _messageId: string): Promise<void> {
    this.requireReady();
    const chat = this.requireChat(chatMid);
    if (chat.unreadCount !== 0) {
      chat.unreadCount = 0;
      this.emit({ type: "chat-updated", chatMid });
    }
  }

  async react(chatMid: string, messageId: string, reaction: string): Promise<void> {
    this.requireReady();
    const message = this.requireMessage(chatMid, messageId);
    const reactions = (message.reactions ?? []).filter((r) => r.mid !== SELF.mid);
    // Same reaction again toggles it off.
    const had = (message.reactions ?? []).some(
      (r) => r.mid === SELF.mid && r.reaction === reaction,
    );
    message.reactions = had ? reactions : [...reactions, { mid: SELF.mid, reaction }];
    this.emit({ type: "message-updated", message: clone(message) });
  }

  async unsend(chatMid: string, messageId: string): Promise<void> {
    this.requireReady();
    const message = this.requireMessage(chatMid, messageId);
    if (message.fromMid !== SELF.mid) {
      throw new Error("自分のメッセージ以外は送信取消できません (mock)");
    }
    message.unsent = true;
    delete message.text;
    delete message.sticker;
    delete message.media;
    this.refreshChatSummary(chatMid);
    this.emit({ type: "message-updated", message: clone(message) });
    this.emit({ type: "chat-updated", chatMid });
  }

  // ---- Square -------------------------------------------------------------

  async listSquares(): Promise<SquareDto[]> {
    this.requireReady();
    return clone(this.squares);
  }

  async listSquareChats(): Promise<SquareChatDto[]> {
    this.requireReady();
    return clone(this.squareChats);
  }

  async listSquareMembers(squareChatMid: string): Promise<UserDto[]> {
    this.requireReady();
    const members = this.squareMembers.get(squareChatMid);
    if (!members) throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    return clone(members);
  }

  async listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage> {
    this.requireReady();
    const all = this.squareMessages.get(squareChatMid);
    if (!all) throw new Error(`square chat not found: ${squareChatMid} (mock)`);
    return this.page(all, cursor);
  }

  async sendSquareText(squareChatMid: string, text: string): Promise<MessageDto> {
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
    };
    all.push(message);
    this.refreshSquareSummary(squareChatMid);
    this.emit({ type: "message", message: clone(message) });
    this.emit({ type: "chat-updated", chatMid: squareChatMid });
    const members = this.squareMembers.get(squareChatMid) ?? [];
    if (members.length > 0) {
      const fromMid = members[this.replySeq % members.length].mid;
      this.schedule(() => {
        if (this.session.status !== "ready") return;
        const reply: MessageDto = {
          id: this.nextId("m"),
          chatMid: squareChatMid,
          fromMid,
          kind: "text",
          text: REPLY_TEXTS[this.replySeq++ % REPLY_TEXTS.length],
          createdAt: this.nowFn(),
          e2eeState: "plain",
        };
        all.push(reply);
        const chat = this.squareChats.find((c) => c.mid === squareChatMid);
        if (chat) chat.unreadCount += 1;
        this.refreshSquareSummary(squareChatMid);
        this.emit({ type: "message", message: clone(reply) });
        this.emit({ type: "chat-updated", chatMid: squareChatMid });
      }, this.opts.replyDelayMs);
    }
    return clone(message);
  }

  // ---- OBS media ----------------------------------------------------------

  async downloadMedia(message: MessageDto): Promise<Blob> {
    this.requireReady();
    const { obsMode, obsProxyUrl } = this.settings;
    if (obsMode === "disabled") throw obsDisabledError();
    if (obsMode === "proxy") {
      const base = requireProxyBase(obsProxyUrl);
      const url =
        `${base}/download?chatMid=${encodeURIComponent(message.chatMid)}` +
        `&messageId=${encodeURIComponent(message.id)}`;
      const res = await this.proxyFetch(url);
      return res.blob();
    }
    // direct: placeholder media is fetchable as-is (data: / stickershop URL).
    const directUrl = message.media?.previewUrl ?? message.sticker?.imageUrl;
    if (directUrl) {
      const res = await this.fetchFn(directUrl);
      if (!res.ok) throw new Error(`OBS direct download failed: HTTP ${res.status} (mock)`);
      return res.blob();
    }
    return new Blob([message.text ?? ""], { type: "text/plain" });
  }

  async uploadMedia(chatMid: string, file: File): Promise<MessageDto> {
    this.requireReady();
    const chat = this.requireChat(chatMid);
    const { obsMode, obsProxyUrl } = this.settings;
    if (obsMode === "disabled") throw obsDisabledError();
    if (obsMode === "proxy") {
      const base = requireProxyBase(obsProxyUrl);
      const form = new FormData();
      form.append("chatMid", chatMid);
      form.append("file", file, file.name);
      await this.proxyFetch(`${base}/upload`, { method: "POST", body: form });
    }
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
      e2eeState: chat.type === "user" ? "decrypted" : "plain",
      media: { fileName: file.name, size: file.size },
      readByCount: 0,
    };
    this.appendMessage(chatMid, message);
    this.scheduleReply(chatMid, message.id);
    return clone(message);
  }

  // ---- events / lifecycle -------------------------------------------------

  subscribe(handler: (event: BackendEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimersAndLogins(new Error("login cancelled (mock disposed)"));
    this.handlers.clear();
  }

  // ---- internals ----------------------------------------------------------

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
    chat.lastMessageText = summaryText(last);
    chat.lastMessageAt = last.createdAt;
  }

  private refreshSquareSummary(squareChatMid: string): void {
    const chat = this.squareChats.find((c) => c.mid === squareChatMid);
    const last = this.squareMessages.get(squareChatMid)?.at(-1);
    if (!chat || !last) return;
    chat.lastMessageText = summaryText(last);
    chat.lastMessageAt = last.createdAt;
  }

  private beginLogin(): void {
    if (this.disposed) throw new Error("backend disposed (mock)");
    this.session = { status: "logging-in" };
    this.emit({ type: "session", state: clone(this.session) });
  }

  private finishLogin(
    events: LoginEvents,
    pinDelayMs: number | undefined,
    readyDelayMs: number,
  ): Promise<SessionState> {
    return new Promise<SessionState>((resolve, reject) => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      const cancel = (err: Error) => {
        for (const id of timers) {
          clearTimeout(id);
          this.timers.delete(id);
        }
        this.pendingLoginRejects.delete(cancel);
        reject(err);
      };
      this.pendingLoginRejects.add(cancel);
      if (pinDelayMs !== undefined) {
        timers.push(
          this.schedule(() => {
            events.onPin?.(String(Math.floor(100000 + Math.random() * 900000)));
          }, pinDelayMs),
        );
      }
      timers.push(
        this.schedule(() => {
          this.pendingLoginRejects.delete(cancel);
          this.session = { status: "ready", profile: clone(SELF) };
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
    const message = this.messages.get(chatMid)?.find((m) => m.id === messageId);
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
