// LinejsBackend: LineBackend adapter over linejs' BaseClient.
//
// Why BaseClient and not the Client wrapper / loginWithQR helpers:
// client/client.ts statically imports the call feature (UDP/Opus), which
// must not enter the browser bundle. BaseClient (base/mod.ts) plus the
// talk/relation/square services, E2EE, OBS and polling cover everything
// the adapter needs, and loginProcess.withQrCode/withPassword accept the
// v3 option the helpers cannot pass through.
//
// Tokens and QR URLs are never logged. E2EE is linejs' responsibility;
// decryption failures surface as MessageDto.e2eeState.

import { BaseClient, continueRequest, type Device } from "@evex-dev/linejs/base";
import { ShopService } from "@evex-dev/linejs/service";
import type * as LINETypes from "@evex-dev/linejs-types";
import {
  chatDisplayName,
  compareChatsByUnread,
  compareSquareChats,
  LiffConsentRequiredError,
  normalizeTimestampMs,
  updateChatWithMessage,
} from "../types";
import type {
  BackendEvent,
  ChatDto,
  ConnectionSettings,
  LiffViewDto,
  LineBackend,
  LoginEvents,
  MediaTransferOptions,
  MessageDto,
  MessagePage,
  NoteCommentDto,
  NoteDto,
  NoteInput,
  NoteScope,
  ProfileDto,
  CombinationLayout,
  RawTarget,
  ReactionInput,
  SendOptions,
  SessionState,
  SquareChatDto,
  SquareDto,
  StickerPackageDto,
  StorageImportMode,
  UserDto,
} from "../types";
import {
  buildDecorationMetadata,
  chatTypeOf,
  contactToUserDto,
  contactV3ToUserDto,
  EMOJI_REACTION,
  messageToDto,
  pictureUrl,
  profileToDto,
  squareMemberToUserDto,
  stickerImageUrl,
  toNumber,
} from "./dto";
import {
  createLineFetch,
  createObsTransferControl,
  ObsDisabledError,
  resolveEndpoint,
  type ObsTransferControl,
} from "./fetch";
import { NoteAdapter } from "./note";
import {
  applyFetchedSquare,
  applyFetchedSquareChat,
  applySquareEvent,
  createSquareSyncState,
  missingSquareIcons,
  restoreSquareSync,
  serializeSquareSync,
  type SquareSyncState,
} from "./square-sync";
import { BrowserStorage } from "./storage";
import { logEvent } from "../../debug/log";

const AUTH_TOKEN_KEY = "authToken";
const PAGE_SIZE = 50;
const RAW_CACHE_LIMIT = 500;

const isSquareChatMid = (mid: string): boolean => mid.startsWith("m") || mid.startsWith("t");

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAuthRejection(error: unknown): boolean {
  const text = `${(error as { name?: string })?.name ?? ""} ${errorMessage(error)}`;
  return /NOT_AUTHORIZED|NotAuthorized|MUST_REFRESH|INVALID_TOKEN|AUTHENTICATION_FAILED|401|403/i.test(text);
}

export class LinejsBackend implements LineBackend {
  readonly kind = "linejs" as const;

  #settings: ConnectionSettings;
  #storage = new BrowserStorage();
  #base: BaseClient | null = null;
  #session: SessionState = { status: "logged-out" };
  #handlers = new Set<(event: BackendEvent) => void>();
  #loginEvents: LoginEvents | null = null;
  /** Incremented whenever the client/listen loops are replaced. */
  #generation = 0;
  #listening = false;
  #syncEnabled = true;
  /** Talk stream restart delay; doubles on repeated failure (cap 60s). */
  #restartDelayMs = 5000;
  /** `${chatMid}:${messageId}` -> raw message (for OBS/E2EE media download). */
  #rawCache = new Map<string, LINETypes.Message>();
  /** `${chatMid}:${messageId}` -> last DTO we handed out (unsend/react updates). */
  #dtoCache = new Map<string, MessageDto>();
  /** Message ids already emitted via listen, for duplicate suppression. */
  #seenEventMessages = new Set<string>();
  /** Square read receipts already emitted (push + polling may both deliver). */
  #seenSquareReads = new Set<string>();
  /**
   * Joined Squares/SquareChats reconstructed from fetchMyEvents
   * (getJoinedSquareChats does not work on the real server).
   * See square-sync.ts.
   */
  #squareSync: SquareSyncState = createSquareSyncState();
  #squareSyncInFlight: Promise<void> | null = null;
  #squareSyncOwnerMid = "";
  /** Icon backfill (getSquare/getSquareChat) in flight, deduped. */
  #squareIconBackfillInFlight: Promise<void> | null = null;
  /** Backfill fetches that failed this session; retried next launch. */
  #squareIconBackfillFailed = new Set<string>();
  /**
   * MessageBox cache (unread counts, last messages,
   * lastDeliveredMessageId). Design (2026-12-21): getMessageBoxes
   * runs only when there is no local DB/cache yet (initial sync);
   * afterwards events update entries differentially and the full
   * list is never refetched in the normal path (room open, list
   * redisplay, event receipt). It is also a full-list RPC with no
   * single-box form (MessageBoxListRequest only has a min/maxChatId
   * range). A chat absent from the loaded cache opens via
   * getRecentMessagesV2 instead of refetching boxes.
   */
  #boxesCache = new Map<string, LINETypes.ExtendedMessageBox>();
  #boxesLoaded = false;
  #boxesOwnerMid = "";
  #boxesInFlight: Promise<Map<string, LINETypes.ExtendedMessageBox>> | null = null;
  /** listChats result cache; events patch entries, TTL bounds staleness. */
  #chatsCache: ChatDto[] | null = null;
  #chatsFetchedAt = 0;
  #chatsDirty = true;
  /** Talk sync (/SYNC4) polling fallback revision; null = not baselined. */
  #noteApi: NoteAdapter | null = null;
  /** Progress/cancel plumbing for the OBS transfer in flight (fetch.ts). */
  #obsControl: ObsTransferControl = createObsTransferControl();
  // OBS encrypted access tokens live in linejs (base.obs): issuance,
  // ttl-margin pre-renewal and 401 renew+retry are handled there, so
  // fetch.ts only does OBS gating/routing/progress.

  constructor(settings: ConnectionSettings) {
    this.#settings = settings;
  }

  // ------------------------------------------------------------- plumbing ---

  async exportStorage(): Promise<Record<string, unknown>> {
    return this.#storage.entries();
  }

  async importStorage(
    entries: Record<string, unknown>,
    mode: StorageImportMode,
  ): Promise<number> {
    return this.#storage.importEntries(entries, mode);
  }

  subscribe(handler: (event: BackendEvent) => void): () => void {
    this.#handlers.add(handler);
    return () => {
      this.#handlers.delete(handler);
    };
  }

  #emit(event: BackendEvent): void {
    if (event.type === "message") {
      logEvent("info", "push", `message ${event.message.chatMid} ${event.message.id}`,
        { from: event.message.fromMid, kind: event.message.kind, text: event.message.text });
    } else if (event.type !== "session") {
      logEvent("debug", "push", event.type, event);
    }
    for (const handler of [...this.#handlers]) {
      try {
        handler(event);
      } catch {
        // A broken UI handler must not break the listen loop.
      }
    }
  }

  #setSession(state: SessionState): void {
    this.#session = state;
    this.#emit({ type: "session", state });
  }

  #legyEncrypted(): boolean | "auto" {
    switch (this.#settings.legyMode) {
      case "always":
        return true;
      case "never":
        return false;
      default:
        return "auto";
    }
  }

  #loginV3(): boolean | undefined {
    switch (this.#settings.loginV3) {
      case "on":
        return true;
      case "off":
        return false;
      default:
        return undefined; // linejs decides from the device
    }
  }

  #createClient(): BaseClient {
    const settings = this.#settings;
    const base = new BaseClient({
      device: settings.device as Device,
      endpoint: resolveEndpoint(settings).host,
      storage: this.#storage,
      fetch: createLineFetch(settings, this.#obsControl),
      legy: {
        encrypted: this.#legyEncrypted(),
        endpoint: settings.legyEndpoint.trim() || undefined,
      },
    });
    base.on("qrcall", (url: string) => this.#loginEvents?.onQrUrl?.(url));
    base.on("pincall", (pin: string) => this.#loginEvents?.onPin?.(pin));
    base.on("update:authtoken", (token: string) => {
      // linejs emits this for login, x-line-next-access rotation and token
      // refresh, but does not always assign it (request/mod.ts only emits).
      base.authToken = token;
      void this.#storage.set(AUTH_TOKEN_KEY, token).catch(() => {});
    });
    base.on("end", () => {
      // NOT_AUTHORIZED_DEVICE: the session is gone server-side.
      if (this.#base === base) {
        base.obs.clearEncryptedAccessTokens();
        this.#stopListen();
        void this.#storage.delete(AUTH_TOKEN_KEY).catch(() => {});
        this.#setSession({ status: "logged-out" });
      }
    });
    // linejs internal logger -> debug log store. Payloads can contain
    // request headers/tokens/QR URLs; the store masks secrets at
    // capture time (debug/log.ts), and QR URLs are dropped here.
    base.on("log", (entry: { type?: string; data?: unknown }) => {
      const type = entry?.type ?? "log";
      if (/qr/i.test(type)) return;
      logEvent("debug", "linejs", type, entry?.data);
    });
    return base;
  }

  #ensureClient(): BaseClient {
    if (!this.#base) this.#base = this.#createClient();
    return this.#base;
  }

  #requireReady(): BaseClient {
    const base = this.#ensureClient();
    if (!base.authToken) throw new Error("ログインしていません");
    return base;
  }

  async applySettings(settings: ConnectionSettings): Promise<void> {
    const prev = this.#settings;
    const transportChanged =
      prev.endpoint !== settings.endpoint ||
      prev.launchHost !== settings.launchHost ||
      prev.legyMode !== settings.legyMode ||
      prev.legyEndpoint !== settings.legyEndpoint ||
      prev.device !== settings.device ||
      prev.obsMode !== settings.obsMode ||
      prev.obsProxyUrl !== settings.obsProxyUrl;
    this.#settings = settings;
    if (transportChanged) {
      this.#noteApi?.clearTokens();
      this.#base?.obs.clearEncryptedAccessTokens();
    }
    if (!transportChanged || !this.#base) return;
    // Endpoint/device/legy/OBS-fetch are constructor-time in linejs, so the
    // client is rebuilt and listen is re-established on the new transport.
    const wasReady = this.#session.status === "ready";
    const authToken = this.#base.authToken;
    const profile = this.#base.profile;
    this.#stopListen();
    this.#generation++;
    this.#base = this.#createClient();
    if (authToken) this.#base.authToken = authToken;
    if (profile) this.#base.profile = profile;
    if (wasReady && authToken) {
      this.#startListen();
      this.#emit({ type: "connection", connected: true });
    }
  }

  dispose(): void {
    this.#noteApi?.clearTokens();
    this.#base?.obs.clearEncryptedAccessTokens();
    this.#stopListen();
    this.#generation++;
    this.#handlers.clear();
    this.#base = null;
  }

  // -------------------------------------------------------------- session ---

  async #becomeReady(base: BaseClient): Promise<SessionState> {
    await base.loginProcess.ready();
    const profile = profileToDto(base.profile!);
    const state: SessionState = { status: "ready", profile };
    this.#setSession(state);
    this.#startListen();
    return state;
  }

  async restoreSession(): Promise<SessionState> {
    const base = this.#ensureClient();
    if (base.authToken && base.profile) {
      return { status: "ready", profile: profileToDto(base.profile) };
    }
    const stored = await this.#storage.get(AUTH_TOKEN_KEY).catch(() => undefined);
    if (typeof stored === "string" && stored) base.authToken = stored;
    if (!base.authToken) {
      // No access token; a lone refresh token can still revive the session.
      const refresh = await this.#storage.get("refreshToken").catch(() => undefined);
      if (typeof refresh !== "string" || !refresh) {
        this.#setSession({ status: "logged-out" });
        return this.#session;
      }
      try {
        await base.auth.tryRefreshToken();
      } catch {
        this.#setSession({ status: "logged-out" });
        return this.#session;
      }
    }
    try {
      return await this.#becomeReady(base);
    } catch (firstError) {
      // Expired access token is the common case: one refresh attempt.
      try {
        await base.auth.tryRefreshToken();
        return await this.#becomeReady(base);
      } catch {
        if (isAuthRejection(firstError)) {
          await this.#storage.delete(AUTH_TOKEN_KEY).catch(() => {});
          base.authToken = undefined;
          this.#setSession({ status: "logged-out" });
        } else {
          // Network/transport failure: keep the stored token for next time.
          this.#setSession({ status: "error", message: errorMessage(firstError) });
        }
        return this.#session;
      }
    }
  }

  async loginWithQr(events: LoginEvents): Promise<SessionState> {
    const base = this.#ensureClient();
    this.#loginEvents = events;
    this.#setSession({ status: "logging-in" });
    try {
      await base.loginProcess.withQrCode({ v3: this.#loginV3() });
      return await this.#becomeReady(base);
    } catch (error) {
      this.#setSession({ status: "error", message: errorMessage(error) });
      throw error;
    } finally {
      this.#loginEvents = null;
    }
  }

  async loginWithPassword(
    email: string,
    password: string,
    events: LoginEvents,
  ): Promise<SessionState> {
    const base = this.#ensureClient();
    this.#loginEvents = events;
    this.#setSession({ status: "logging-in" });
    try {
      await base.loginProcess.withPassword({ email, password, v3: this.#loginV3() });
      return await this.#becomeReady(base);
    } catch (error) {
      this.#setSession({ status: "error", message: errorMessage(error) });
      throw error;
    } finally {
      this.#loginEvents = null;
    }
  }

  async loginWithToken(token: string): Promise<SessionState> {
    const base = this.#ensureClient();
    this.#setSession({ status: "logging-in" });
    try {
      // Accepts a bare token, access+refresh lines, or token JSON
      // (linejs parseAuthTokenInput); also validates via getProfile.
      await base.loginProcess.login({ authToken: token });
      const profile = profileToDto(base.profile!);
      const state: SessionState = { status: "ready", profile };
      this.#setSession(state);
      this.#startListen();
      return state;
    } catch (error) {
      this.#setSession({ status: "error", message: errorMessage(error) });
      throw error;
    }
  }

  async logout(): Promise<void> {
    this.#noteApi?.clearTokens();
    this.#base?.obs.clearEncryptedAccessTokens();
    this.#stopListen();
    this.#generation++;
    // Drop tokens; keep certs/E2EE keys so the next login on this device
    // does not need a PIN again and old E2EE messages stay readable.
    await Promise.allSettled([
      this.#storage.delete(AUTH_TOKEN_KEY),
      this.#storage.delete("refreshToken"),
      this.#storage.delete("expire"),
    ]);
    this.#base = null;
    this.#boxesCache = new Map();
    this.#boxesLoaded = false;
    this.#boxesOwnerMid = "";
    this.#chatsCache = null;
    this.#chatsDirty = true;
    this.#squareSync = createSquareSyncState();
    this.#squareSyncOwnerMid = "";
    this.#squareIconBackfillFailed.clear();
    this.#seenEventMessages.clear();
    this.#setSession({ status: "logged-out" });
    this.#emit({ type: "connection", connected: false });
  }

  async getProfile(): Promise<ProfileDto> {
    const base = this.#requireReady();
    if (!base.profile) await base.loginProcess.ready();
    return profileToDto(base.profile!);
  }

  // -------------------------------------------------------- DTO conversion ---

  #cacheRaw(chatMid: string, raw: LINETypes.Message, dto?: MessageDto): void {
    const key = `${chatMid}:${raw.id}`;
    this.#rawCache.set(key, raw);
    if (dto) this.#dtoCache.set(key, dto);
    if (this.#rawCache.size > RAW_CACHE_LIMIT) {
      const oldest = this.#rawCache.keys().next().value;
      if (oldest) {
        this.#rawCache.delete(oldest);
        this.#dtoCache.delete(oldest);
      }
    }
  }

  /**
   * Decrypts (via linejs) and converts one raw message. The raw object is
   * cloned first because decryptE2EEMessage mutates it; the cached original
   * keeps its chunks for E2EE media download.
   */
  async #toDto(chatMid: string, raw: LINETypes.Message): Promise<MessageDto> {
    const base = this.#ensureClient();
    const encrypted = Boolean(raw.chunks?.length || raw.contentMetadata?.e2eeVersion);
    const squareMid = this.#squareSync.chats.get(chatMid)?.squareMid;
    const selfMids = [
      this.#base?.profile?.mid ?? "",
      ...(squareMid ? [this.#squareSync.selfMember.get(squareMid) ?? ""] : []),
    ].filter(Boolean);
    let dto: MessageDto;
    if (!encrypted) {
      dto = messageToDto(raw, { chatMid, e2eeState: "plain", selfMids });
    } else {
      try {
        const decrypted = await base.e2ee.decryptE2EEMessage({
          ...raw,
          contentMetadata: { ...raw.contentMetadata },
        });
        dto = messageToDto(decrypted, { chatMid, e2eeState: "decrypted", selfMids });
      } catch (error) {
        const name = (error as { name?: string })?.name ?? "";
        const noKey = name === "NoE2EEKey" || /NoE2EEKey|key.*absent|keychain is empty/i.test(errorMessage(error));
        dto = messageToDto(raw, { chatMid, e2eeState: noKey ? "no-key" : "failed", selfMids });
        // Never surface ciphertext-derived text on failure.
        delete dto.text;
      }
    }
    dto = this.#normalizeSquareSender(chatMid, dto);
    this.#cacheRaw(chatMid, raw, dto);
    return dto;
  }

  /** Square senders are squareMemberMids; map our own back to profile mid. */
  #normalizeSquareSender(chatMid: string, dto: MessageDto): MessageDto {
    if (!isSquareChatMid(chatMid)) return dto;
    const profileMid = this.#base?.profile?.mid;
    if (!profileMid || dto.fromMid === profileMid) return dto;
    const squareMid = this.#squareSync.chats.get(chatMid)?.squareMid;
    const selfMember = squareMid ? this.#squareSync.selfMember.get(squareMid) : undefined;
    if (selfMember && dto.fromMid === selfMember) return { ...dto, fromMid: profileMid };
    return dto;
  }

  #chatMidOf(raw: LINETypes.Message): string {
    const toType = String(raw.toType);
    if (toType === "GROUP" || toType === "ROOM" || toType === "2" || toType === "1") return raw.to;
    if (toType === "SQUARE_CHAT" || toType === "4") return raw.to;
    const self = this.#base?.profile?.mid;
    return raw.from === self ? raw.to : raw.from;
  }

  /**
   * Message boxes: fetched once at initial sync (no cache yet),
   * then served from cache and patched by events only.
   * Single-flight; a failed initial fetch stays unloaded so the
   * next initial-sync attempt can retry.
   */
  async #getBoxes(): Promise<Map<string, LINETypes.ExtendedMessageBox>> {
    const ownerMid = this.#base?.profile?.mid ?? "";
    if (this.#boxesLoaded && this.#boxesOwnerMid === ownerMid) {
      return this.#boxesCache;
    }
    if (this.#boxesInFlight) return this.#boxesInFlight;
    const base = this.#requireReady();
    this.#boxesInFlight = (async () => {
      const boxes = await base.talk.getMessageBoxes({
        messageBoxListRequest: {
          withUnreadCount: true,
          // Keep the real last-message object per box for list
          // preview/sort; without this the server default may omit it.
          lastMessagesPerMessageBoxCount: 1,
        },
      });
      const map = new Map<string, LINETypes.ExtendedMessageBox>();
      for (const box of boxes.messageBoxes ?? []) map.set(box.id, box);
      this.#boxesCache = map;
      this.#boxesLoaded = true;
      this.#boxesOwnerMid = ownerMid;
      return map;
    })();
    try {
      return await this.#boxesInFlight;
    } finally {
      this.#boxesInFlight = null;
    }
  }

  /** Differential box/chat-cache update from a message event. */
  #noteMessageEvent(chatMid: string, raw: LINETypes.Message, dto: MessageDto): void {
    const self = this.#base?.profile?.mid;
    let box = this.#boxesCache.get(chatMid);
    if (!box && this.#boxesLoaded) {
      // Chat unknown to the initial sync: track it from events only.
      box = { id: chatMid, unreadCount: 0 } as LINETypes.ExtendedMessageBox;
      this.#boxesCache.set(chatMid, box);
    }
    if (box) {
      box.lastMessages = [raw];
      box.lastDeliveredMessageId = {
        deliveredTime: raw.createdTime,
        messageId: raw.id,
      } as LINETypes.ExtendedMessageBox["lastDeliveredMessageId"];
      if (dto.fromMid !== self) {
        box.unreadCount = ((toNumber(box.unreadCount) ?? 0) + 1) as typeof box.unreadCount;
      }
    }
    const chatIndex = this.#chatsCache?.findIndex((c) => c.mid === chatMid) ?? -1;
    if (this.#chatsCache && chatIndex >= 0) {
      // Replace the held last-message object with the event's message
      // object; preview/timestamp/order derive from it.
      const chat = { ...updateChatWithMessage(this.#chatsCache[chatIndex], dto) };
      if (dto.fromMid !== self) chat.unreadCount += 1;
      chat.mentioned = dto.decorations?.some((d) => d.mention?.self) || chat.mentioned;
      this.#chatsCache[chatIndex] = chat;
    } else if (this.#chatsCache) {
      this.#chatsDirty = true; // unknown chat: next listChats refetches
    }
  }

  /** Own read (room open / other device): clear cached unread. */
  #noteOwnRead(chatMid: string): void {
    const box = this.#boxesCache.get(chatMid);
    if (box) box.unreadCount = 0 as typeof box.unreadCount;
    const chat = this.#chatsCache?.find((c) => c.mid === chatMid);
    if (chat) chat.unreadCount = 0;
  }

  // -------------------------------------------------------------- friends ---

  async listFriends(): Promise<UserDto[]> {
    const base = this.#requireReady();
    const { userFriendMids } = await base.relation.getUserFriendIds({
      request: { blockStatus: "ALL" },
    });
    const mids = userFriendMids ?? [];
    if (!mids.length) return [];
    const batches: string[][] = [];
    for (let i = 0; i < mids.length; i += 100) batches.push(mids.slice(i, i + 100));
    try {
      const out: UserDto[] = [];
      for (const batch of batches) {
        const res = await base.relation.getContactsV3({ mids: batch });
        out.push(...(res.responses ?? []).map((raw: LINETypes.GetContactV3Response) => contactV3ToUserDto(raw, true)));
      }
      return out;
    } catch {
      // Older device/API combinations reject getContactsV3; fall back to V2.
    }
    try {
      const out: UserDto[] = [];
      for (const batch of batches) {
        const res = await base.talk.getContactsV2({ mids: batch });
        for (const [mid, entry] of Object.entries(res.contacts ?? {})) {
          const contact = (entry as { contact?: LINETypes.Contact }).contact;
          if (contact) out.push(contactToUserDto({ ...contact, mid }, true));
        }
      }
      if (out.length) return out;
    } catch {
      // fall through to per-contact fetch
    }
    const out: UserDto[] = [];
    for (const batch of batches) {
      const contacts = await base.talk.getContacts({ mids: batch });
      out.push(...contacts.map((contact: LINETypes.Contact) => contactToUserDto(contact, true)));
    }
    return out;
  }

  // ---------------------------------------------------------------- chats ---

  async listChats(): Promise<ChatDto[]> {
    const base = this.#requireReady();
    // Cached result (patched by events) avoids getAllChatMids +
    // getMessageBoxes + getChats + contacts on every chat-updated.
    if (this.#chatsCache && !this.#chatsDirty && Date.now() - this.#chatsFetchedAt < 15_000) {
      return [...this.#chatsCache].sort(compareChatsByUnread);
    }
    const [joined, boxById] = await Promise.all([
      base.talk.getAllChatMids({ request: { withMemberChats: true }, syncReason: "INTERNAL" }),
      this.#getBoxes(),
    ]);

    const groupMids = new Set<string>((joined.memberChatMids ?? []).filter((id: string) => id.startsWith("c") || id.startsWith("r")));
    for (const id of boxById.keys()) {
      if (id.startsWith("c") || id.startsWith("r")) groupMids.add(id);
    }
    const userMids = [...boxById.keys()].filter((id) => id.startsWith("u"));

    const chats: ChatDto[] = [];

    // Groups / rooms.
    const groupList = [...groupMids];
    for (let i = 0; i < groupList.length; i += 100) {
      const { chats: rawChats } = await base.talk.getChats({
        chatMids: groupList.slice(i, i + 100),
        withInvitees: false,
        withMembers: true,
      });
      for (const raw of rawChats ?? []) {
        const box = boxById.get(raw.chatMid);
        chats.push({
          mid: raw.chatMid,
          type: chatTypeOf(raw.chatMid),
          name: raw.chatName ?? "",
          pictureUrl: pictureUrl(raw.picturePath),
          memberCount: raw.extra?.groupExtra?.memberMids
            ? Object.keys(raw.extra.groupExtra.memberMids).length
            : undefined,
          unreadCount: toNumber(box?.unreadCount) ?? 0,
          pinned: (toNumber(raw.favoriteTimestamp) ?? 0) > 0 || undefined,
          muted: raw.notificationDisabled || undefined,
          ...(await this.#lastMessageSummary(raw.chatMid, box)),
        });
      }
    }

    // 1:1 chats come from message boxes; names/pictures from contacts.
    if (userMids.length) {
      const nameByMid = new Map<string, UserDto>();
      for (let i = 0; i < userMids.length; i += 100) {
        const batch = userMids.slice(i, i + 100);
        try {
          const res = await base.relation.getContactsV3({ mids: batch });
          for (const raw of res.responses ?? []) {
            nameByMid.set(raw.targetUserMid, contactV3ToUserDto(raw, false));
          }
        } catch {
          const contacts = await base.talk.getContacts({ mids: batch }).catch(() => []);
          for (const contact of contacts) nameByMid.set(contact.mid, contactToUserDto(contact, false));
        }
      }
      for (const mid of userMids) {
        const box = boxById.get(mid);
        const user = nameByMid.get(mid);
        chats.push({
          mid,
          type: "user",
          name: chatDisplayName(mid, base.profile?.mid, user?.displayName ?? ""),
          pictureUrl: user?.pictureUrl,
          unreadCount: toNumber(box?.unreadCount) ?? 0,
          ...(await this.#lastMessageSummary(mid, box)),
        });
      }
    }

    const deduped = [...new Map(chats.map((c) => [c.mid, c])).values()];
    deduped.sort(compareChatsByUnread);
    this.#chatsCache = deduped;
    this.#chatsFetchedAt = Date.now();
    this.#chatsDirty = false;
    // Copy: callers must not alias (and reorder/mutate) the cache array.
    return [...deduped];
  }

  /**
   * Last-message fields for a chat-list entry, from the actual
   * message object in the box (box.lastMessages[0], DTO-ified and
   * held on the ChatDto). Preview/timestamp are derived from that
   * object. When the box carries no message object, fall back to
   * lastDeliveredMessageId.deliveredTime so ordering still works.
   */
  async #lastMessageSummary(
    chatMid: string,
    box: LINETypes.ExtendedMessageBox | undefined,
  ): Promise<{
    lastMessage?: MessageDto;
    lastMessageText?: string;
    lastMessageAt?: number;
    mentioned?: boolean;
  }> {
    const last = box?.lastMessages?.[0];
    if (!last) {
      const deliveredAt = normalizeTimestampMs(box?.lastDeliveredMessageId?.deliveredTime);
      return deliveredAt ? { lastMessageAt: deliveredAt } : {};
    }
    let dto: MessageDto;
    try {
      dto = await this.#toDto(chatMid, last);
    } catch {
      // Keep the message object even when decryption/DTO conversion
      // fails; never surface ciphertext-derived text.
      dto = messageToDto(last, {
        chatMid,
        e2eeState: last.chunks?.length ? "failed" : "plain",
      });
      if (last.chunks?.length) delete dto.text;
    }
    return {
      lastMessage: dto,
      lastMessageText: summarizeMessage(dto),
      lastMessageAt: normalizeTimestampMs(dto.createdAt) || undefined,
      mentioned: dto.decorations?.some((d) => d.mention?.self) || undefined,
    };
  }

  // ------------------------------------------------------------- messages ---

  async listChatMembers(chatMid: string): Promise<UserDto[]> {
    const base = this.#requireReady();
    if (!chatMid.startsWith("c") && !chatMid.startsWith("r")) {
      // 1:1 chat: self + peer (peer mid == chatMid for user chats).
      const profile = base.profile ? profileToDto(base.profile) : await this.getProfile();
      const friends = await this.listFriends().catch(() => [] as UserDto[]);
      const peer = friends.find((f) => f.mid === chatMid);
      return [
        { ...profile, isFriend: false },
        peer ?? { mid: chatMid, displayName: chatMid.slice(0, 12), isFriend: false },
      ];
    }
    const { chats: rawChats } = await base.talk.getChats({
      chatMids: [chatMid],
      withInvitees: false,
      withMembers: true,
    });
    const memberMids = Object.keys(rawChats?.[0]?.extra?.groupExtra?.memberMids ?? {});
    const friends = await this.listFriends().catch(() => [] as UserDto[]);
    const byMid = new Map(friends.map((f) => [f.mid, f]));
    const selfMid = base.profile?.mid;
    return memberMids.map((mid) =>
      byMid.get(mid) ??
      (mid === selfMid && base.profile
        ? { ...profileToDto(base.profile), isFriend: false }
        : { mid, displayName: mid.slice(0, 12), isFriend: false }),
    );
  }

  async listMessages(chatMid: string, cursor?: string): Promise<MessagePage> {
    const base = this.#requireReady();
    let endMessageId: { deliveredTime: bigint; messageId: bigint } | undefined;
    if (cursor) {
      const parsed = JSON.parse(cursor) as { d: string; m: string };
      endMessageId = { deliveredTime: BigInt(parsed.d), messageId: BigInt(parsed.m) };
    } else {
      // lastDeliveredMessageId from the cache (initial sync +
      // event patches). Chat absent from the loaded cache falls
      // through to getRecentMessagesV2 below; boxes are not refetched.
      const box = (await this.#getBoxes()).get(chatMid);
      if (box?.lastDeliveredMessageId) {
        endMessageId = {
          deliveredTime: BigInt(box.lastDeliveredMessageId.deliveredTime),
          messageId: BigInt(box.lastDeliveredMessageId.messageId),
        };
      }
    }

    let rawMessages: LINETypes.Message[];
    if (endMessageId) {
      rawMessages = await base.talk.getPreviousMessagesV2WithRequest({
        request: {
          messageBoxId: chatMid,
          endMessageId,
          messagesCount: PAGE_SIZE,
          withReadCount: true,
        },
      });
    } else {
      rawMessages = await base.talk.getRecentMessagesV2({
        messageBoxId: chatMid,
        messagesCount: PAGE_SIZE,
      });
    }

    const dtos = await Promise.all((rawMessages ?? []).map((raw) => this.#toDto(chatMid, raw)));
    dtos.sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id));
    const oldest = dtos[0];
    const nextCursor =
      dtos.length >= PAGE_SIZE && oldest
        ? JSON.stringify({ d: String(oldest.createdAt), m: oldest.id })
        : undefined;
    return { messages: dtos, nextCursor };
  }

  async sendText(chatMid: string, text: string, options?: SendOptions): Promise<MessageDto> {
    const base = this.#requireReady();
    if (!text.trim()) throw new Error("空のメッセージは送信できません");
    if (isSquareChatMid(chatMid)) return this.sendSquareText(chatMid, text, options);
    const contentMetadata = buildDecorationMetadata(text, options?.mentions, options?.lineEmojis);
    const sent = await base.talk.sendMessage({
      to: chatMid,
      text,
      ...(Object.keys(contentMetadata).length ? { contentMetadata } : {}),
      relatedMessageId: options?.replyToId,
      // e2ee left undefined: linejs retries encrypted when the chat requires it.
    });
    return this.#sentToDto(chatMid, sent, { text, replyToId: options?.replyToId });
  }

  async sendSticker(chatMid: string, packageId: string, stickerId: string, options?: { replyToId?: string }): Promise<MessageDto> {
    const base = this.#requireReady();
    const contentMetadata = { STKPKGID: packageId, STKID: stickerId, STKVER: "100" };
    if (isSquareChatMid(chatMid)) {
      const res = await base.square.sendMessage({
        squareChatMid: chatMid,
        contentType: "STICKER",
        contentMetadata,
        // linejs square.sendMessage fills messageRelationType="REPLY" /
        // relatedMessageServiceCode="SQUARE" from relatedMessageId.
        relatedMessageId: options?.replyToId,
      });
      const raw = res.createdSquareMessage?.message;
      if (!raw) throw new Error("スタンプ送信の応答にメッセージが含まれていません");
      return this.#sentToDto(chatMid, raw, { replyToId: options?.replyToId });
    }
    const sent = await base.talk.sendMessage({
      to: chatMid,
      contentType: "STICKER",
      contentMetadata,
      // linejs talk.sendMessage fills messageRelationType="REPLY" /
      // relatedMessageServiceCode="TALK" from relatedMessageId, for any
      // contentType (sticker included); no linejs API change needed.
      relatedMessageId: options?.replyToId,
    });
    const dto = await this.#sentToDto(chatMid, sent, { replyToId: options?.replyToId });
    if (!dto.sticker) {
      dto.sticker = { packageId, stickerId, imageUrl: stickerImageUrl(stickerId) };
    }
    return dto;
  }

  async #sentToDto(
    chatMid: string,
    sent: LINETypes.Message,
    fallback: { text?: string; replyToId?: string },
  ): Promise<MessageDto> {
    const self = this.#base?.profile?.mid ?? "";
    const raw: LINETypes.Message = {
      ...sent,
      from: sent.from || self,
      to: sent.to || chatMid,
      text: sent.text || fallback.text || "",
      createdTime: sent.createdTime || Date.now(),
      contentMetadata: sent.contentMetadata ?? {},
    };
    const dto = messageToDto(raw, {
      chatMid,
      e2eeState: raw.chunks?.length ? "decrypted" : "plain",
    });
    if (fallback.replyToId && !dto.replyToId) dto.replyToId = fallback.replyToId;
    if (dto.fromMid !== self && isSquareChatMid(chatMid)) dto.fromMid = self;
    this.#cacheRaw(chatMid, raw, dto);
    // The listen stream will also deliver our own message; suppress the echo.
    this.#seenEventMessages.add(`${chatMid}:${dto.id}`);
    return dto;
  }

  async markRead(chatMid: string, messageId: string): Promise<void> {
    const base = this.#requireReady();
    if (isSquareChatMid(chatMid)) {
      await base.square.markAsRead({ request: { squareChatMid: chatMid, messageId } });
      return;
    }
    await base.talk.sendChatChecked({
      chatMid,
      lastMessageId: messageId,
      seq: await base.getReqseq(),
    });
    this.#noteOwnRead(chatMid);
  }

  async react(chatMid: string, messageId: string, reaction: ReactionInput): Promise<void> {
    const base = this.#requireReady();
    const self = base.profile?.mid ?? "";
    const key = `${chatMid}:${messageId}`;
    const cached = this.#dtoCache.get(key);
    const own = cached?.reactions?.find((entry) => entry.mid === self);
    const paid = typeof reaction === "object" && "paid" in reaction ? reaction.paid : null;
    const cancel = typeof reaction === "object" && "cancel" in reaction;
    // Same reaction again toggles it off.
    const toggleOff = cancel || Boolean(own && (
      paid
        ? own.paid?.productId === paid.productId && own.paid?.emojiId === paid.emojiId
        : own.reaction === reaction
    ));
    if (isSquareChatMid(chatMid)) {
      if (paid) throw new Error("拡張リアクションはオープンチャットでは使えません");
      const type = toggleOff ? "UNDO"
        : (EMOJI_REACTION[reaction as string] ?? (reaction as LINETypes.MessageReactionType));
      await base.square.reactToMessage({
        request: {
          reqSeq: await base.getReqseq("sq"),
          squareChatMid: chatMid,
          messageId,
          reactionType: type,
        },
      });
    } else if (toggleOff) {
      await base.talk.cancelReaction({
        cancelReactionRequest: { reqSeq: await base.getReqseq(), messageId: BigInt(messageId) },
      });
    } else if (paid) {
      await base.talk.react({
        id: BigInt(messageId),
        paidReaction: {
          productId: paid.productId,
          emojiId: paid.emojiId,
          resourceType: paid.resourceType ?? "STATIC",
          version: BigInt(paid.version ?? 1),
        },
      });
    } else {
      const type = EMOJI_REACTION[reaction as string]
        ?? (reaction as LINETypes.MessageReactionType);
      await base.talk.react({ id: BigInt(messageId), reaction: type });
    }
    if (cached) {
      const others = (cached.reactions ?? []).filter((entry) => entry.mid !== self);
      const updated: MessageDto = {
        ...cached,
        reactions: toggleOff ? others : [...others, paid
          ? { mid: self, reaction: "", paid: {
              ...paid,
              imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${paid.productId}/android/${paid.emojiId}.png`,
            } }
          : { mid: self, reaction: reaction as string }],
      };
      this.#dtoCache.set(key, updated);
      this.#emit({ type: "message-updated", message: updated });
    }
  }

  async canCreateCombinationSticker(packageIds: string[]) {
    const base = this.#requireReady();
    const shop = new ShopService(base);
    const res = await shop.canCreateCombinationSticker({
      request: { packageIds },
    });
    return { canCreate: Boolean(res.canCreate), usablePackageIds: res.usablePackageIds ?? [] };
  }

  async createCombinationSticker(layouts: CombinationLayout[]) {
    const base = this.#requireReady();
    if (!layouts.length || layouts.length > 6) {
      throw new Error("複合スタンプは1〜6個で作成してください");
    }
    const shop = new ShopService(base);
    const res = await shop.createCombinationSticker({
      request: {
        metadata: {
          version: 1n,
          canvasWidth: 370,
          canvasHeight: 320,
          stickerLayouts: layouts.map((l) => ({
            layoutInfo: {
              width: l.width, height: l.height, rotation: l.rotation, x: l.x, y: l.y,
            },
            stickerInfo: {
              stickerId: BigInt(l.stickerId),
              productId: BigInt(l.packageId),
              stickerHash: "",
              stickerOptions: "",
              stickerVersion: 1n,
            },
          })),
        },
        stickers: layouts.map((l) => ({
          packageId: l.packageId, stickerId: l.stickerId, version: 1n,
        })),
        idOfPreviousVersionOfCombinationSticker: "",
      },
    });
    if (!res.id) throw new Error("複合スタンプの作成に失敗しました（idなし）");
    return { id: res.id, packageId: layouts[0].packageId };
  }

  async unsend(chatMid: string, messageId: string): Promise<void> {
    const base = this.#requireReady();
    if (isSquareChatMid(chatMid)) {
      // linejs SquareService.unsendMessage takes a flat options object
      // (unlike markAsRead/reactToMessage which wrap in { request }).
      await base.square.unsendMessage({ squareChatMid: chatMid, messageId });
    } else {
      await base.talk.unsendMessage({ seq: await base.getReqseq(), messageId });
    }
    const key = `${chatMid}:${messageId}`;
    const cached = this.#dtoCache.get(key);
    if (cached) {
      const updated: MessageDto = { ...cached, unsent: true };
      delete updated.text;
      delete updated.sticker;
      delete updated.media;
      this.#dtoCache.set(key, updated);
      this.#emit({ type: "message-updated", message: updated });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }

  // --------------------------------------------------------------- squares ---

  async listSquares(): Promise<SquareDto[]> {
    this.#requireReady();
    await this.#ensureSquareSync();
    await this.#backfillSquareIcons();
    return [...this.#squareSync.squares.values()].map((sq) => ({ ...sq }));
  }

  async listSquareChats(): Promise<SquareChatDto[]> {
    this.#requireReady();
    await this.#ensureSquareSync();
    await this.#backfillSquareIcons();
    const out = [...this.#squareSync.chats.values()].map((chat) => ({ ...chat }));
    out.sort(compareSquareChats);
    return out;
  }

  /**
   * Fill icons the fetchMyEvents reconstruction never delivered.
   * Create events are the only place profileImageObsHash /
   * chatImageObsHash arrive, and they do not replay when a persisted
   * state resumes from its syncToken (states persisted before icons
   * existed, hash-less create payloads, chats first seen via a
   * message event) -- the icon then stays unset forever. Fetch just
   * those Squares/SquareChats singly (getSquare / getSquareChat);
   * getJoinedSquareChats stays unused (broken on the real server).
   * Best effort: a failure leaves the initial-letter avatar and is
   * retried next launch, a hash-less success is recorded in the
   * persisted state so it is not refetched every launch.
   */
  #backfillSquareIcons(): Promise<void> {
    if (this.#squareIconBackfillInFlight) return this.#squareIconBackfillInFlight;
    const base = this.#base;
    if (!base) return Promise.resolve();
    const missing = missingSquareIcons(this.#squareSync);
    const squares = missing.squares.filter((mid) => !this.#squareIconBackfillFailed.has(mid));
    const chats = missing.chats.filter((mid) => !this.#squareIconBackfillFailed.has(mid));
    if (!squares.length && !chats.length) return Promise.resolve();
    const generation = this.#generation;
    const jobs: (() => Promise<boolean>)[] = [
      ...squares.map((squareMid) => async () => {
        try {
          const res = await base.square.getSquare({ squareMid });
          return generation === this.#generation &&
            applyFetchedSquare(this.#squareSync, res.square, res.squareStatus?.memberCount);
        } catch {
          this.#squareIconBackfillFailed.add(squareMid);
          return false;
        }
      }),
      ...chats.map((squareChatMid) => async () => {
        try {
          const res = await base.square.getSquareChat({ squareChatMid });
          return generation === this.#generation &&
            applyFetchedSquareChat(this.#squareSync, res.squareChat);
        } catch {
          this.#squareIconBackfillFailed.add(squareChatMid);
          return false;
        }
      }),
    ];
    const run = (async () => {
      let changed = false;
      // Small batches: one RPC per icon-less Square/chat, but never
      // a burst proportional to the joined count.
      for (let i = 0; i < jobs.length; i += 4) {
        const results = await Promise.all(jobs.slice(i, i + 4).map((job) => job()));
        changed = results.some(Boolean) || changed;
      }
      if (changed && generation === this.#generation) this.#persistSquareSync();
    })();
    this.#squareIconBackfillInFlight = run.finally(() => {
      if (this.#squareIconBackfillInFlight === run) this.#squareIconBackfillInFlight = null;
    });
    return this.#squareIconBackfillInFlight;
  }

  #squareSyncStorageKey(): string {
    const mid = this.#base?.profile?.mid ?? "";
    return `squareSync:${mid}`;
  }

  #persistSquareSync(): void {
    if (!this.#squareSync.bootstrapped) return;
    void this.#storage
      .set(this.#squareSyncStorageKey(), serializeSquareSync(this.#squareSync))
      .catch(() => {});
  }

  /**
   * Bootstrap (or resume) the fetchMyEvents Square sync exactly once.
   * Token-less fetchMyEvents returns create events for everything
   * joined; a persisted state resumes from its syncToken and folds
   * only what arrived since. Events folded here are not emitted as
   * new messages -- the poll loop emits from then on.
   */
  #ensureSquareSync(): Promise<void> {
    if (this.#squareSync.bootstrapped) return Promise.resolve();
    if (this.#squareSyncInFlight) return this.#squareSyncInFlight;
    const base = this.#requireReady();
    const generation = this.#generation;
    const run = (async () => {
      const ownerMid = base.profile?.mid ?? "";
      if (this.#squareSyncOwnerMid !== ownerMid) {
        this.#squareSync = createSquareSyncState();
        this.#squareSyncOwnerMid = ownerMid;
      }
      const persisted = restoreSquareSync(
        await this.#storage.get(this.#squareSyncStorageKey()).catch(() => undefined),
      );
      if (persisted?.syncToken) {
        this.#squareSync = persisted;
        try {
          await this.#drainSquareEvents(base, generation, false);
          this.#squareSync.bootstrapped = true;
          this.#persistSquareSync();
          return;
        } catch {
          // Stale/invalid cursor: fall through to a full bootstrap.
          this.#squareSync = createSquareSyncState();
        }
      }
      await this.#drainSquareEvents(base, generation, false);
      this.#squareSync.bootstrapped = true;
      this.#persistSquareSync();
    })();
    this.#squareSyncInFlight = run.finally(() => {
      if (this.#squareSyncInFlight === run) this.#squareSyncInFlight = null;
    });
    return this.#squareSyncInFlight;
  }

  /**
   * Drain fetchMyEvents pages from the state's cursor (undefined =
   * bootstrap) until no continuationToken remains. With emit=true
   * each event also goes through #onSquareEvent (message/read
   * backend events); folding happens exactly once either way.
   */
  async #drainSquareEvents(
    base: BaseClient,
    generation: number,
    emit: boolean,
  ): Promise<void> {
    let continuationToken: string | undefined;
    for (let page = 0; page < 100; page++) {
      const res = await base.square.fetchMyEvents({
        syncToken: this.#squareSync.syncToken,
        continuationToken,
        limit: 200,
      });
      if (generation !== this.#generation) return;
      for (const event of res.events ?? []) {
        if (emit) await this.#onSquareEvent(event);
        else applySquareEvent(this.#squareSync, event);
      }
      if (res.syncToken) this.#squareSync.syncToken = res.syncToken;
      continuationToken = res.continuationToken || undefined;
      if (!continuationToken) break;
    }
  }

  /**
   * Owned sticker/emoji packages via the shop service
   * (getOwnedProductSummaries + getProductByVersion).
   * Real-server verified 2026-12-20: shopId is "stickershop"
   * (emoji: "sticonshop") — "sticker" fails with RequestError.
   * Response {productList, offset, totalSize}, elements {id,
   * validUntil}; linejs returns them numeric-keyed, so parsing
   * accepts both shapes. Any failure yields an empty list (picker
   * falls back to recent/favorites and manual package-id entry).
   */
  async listStickerPackages(): Promise<StickerPackageDto[]> {
    const base = this.#requireReady();
    try {
      // BaseClient does not expose the shop service; instantiate it
      // directly (same request client / auth as talk/square).
      const shop = new ShopService(base) as unknown as {
        getOwnedProductSummaries: (arg: unknown) => Promise<unknown>;
        getProductByVersion: (arg: unknown) => Promise<unknown>;
      };
      const locale = {
        language: (globalThis.navigator?.language ?? "ja").slice(0, 2) || "ja",
        country: base.profile?.regionCode || "JP",
      };
      const out: StickerPackageDto[] = [];
      for (const shopId of ["stickershop", "sticonshop"] as const) {
        const emojiShop = shopId === "sticonshop";
        // Offset paging in steps of 1000 (official extension shape).
        for (let offset = 0; ; offset += 1000) {
          const summaries = await shop.getOwnedProductSummaries({
            shopId, offset, limit: 1000, locale,
          }) as Record<string, unknown>;
          const list = (summaries.productList ?? summaries[1] ?? []) as Record<string, unknown>[];
          const total = Number(summaries.totalSize ?? summaries[3] ?? 0);
          for (const summary of Array.isArray(list) ? list : []) {
            const packageId = String(summary.id ?? summary[1] ?? "");
            if (!packageId) continue;
            const summaryName = summary.name ?? summary[11];
            const latestVersion = summary.latestVersion ?? summary[21] ?? 1;
            let stickerIds: string[] = [];
            let emoji = emojiShop;
            let combination: Partial<ParsedProductProperty> = {};
            try {
              const product = await shop.getProductByVersion({
                shopId, productId: packageId,
                productVersion: latestVersion, locale,
              });
              const parsed = parseProductProperty(product);
              stickerIds = parsed.stickerIds;
              emoji = emojiShop || parsed.emoji;
              combination = parsed;
            } catch { /* summary-only package; picker shows empty reason */ }
            out.push({
              packageId,
              name: String(summaryName ?? packageId),
              ...(emoji ? { emoji: true } : {}),
              ...(combination.availableForCombinationSticker !== undefined
                ? { availableForCombinationSticker: combination.availableForCombinationSticker } : {}),
              ...(combination.combinationUseType
                ? { combinationUseType: combination.combinationUseType } : {}),
              stickers: stickerIds.map((stickerId) => ({
                stickerId,
                imageUrl: emoji
                  ? `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${packageId}/android/${stickerId}.png`
                  : stickerImageUrl(stickerId),
              })),
            });
          }
          if (!Array.isArray(list) || list.length < 1000 || (total > 0 && offset + list.length >= total)) break;
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  async listSquareMembers(squareChatMid: string): Promise<UserDto[]> {
    const base = this.#requireReady();
    const res = await continueRequest({
      handler: (arg: { squareChatMid: string; limit: number; continuationToken?: string }) =>
        base.square.getSquareChatMembers(arg),
      arg: { squareChatMid, limit: 100 },
    });
    return (res.squareChatMembers ?? []).map(squareMemberToUserDto);
  }

  async listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage> {
    const base = this.#requireReady();
    // オープンチャット has no message-box API; history comes from
    // fetchSquareChatEvents. Measured on the real server (2026-12-21):
    // - Initial page: omit `direction` and `syncToken` -> latest
    //   PAGE_SIZE events ascending (+ syncToken/continuationToken).
    //   `direction: "BACKWARD"` without a syncToken returns 0 events.
    // - Older pages: `direction: "BACKWARD"` with the oldest fetched
    //   event's syncToken as the anchor -> older page descending.
    // The cursor is therefore that oldest event's syncToken (first
    // event of the ascending initial page, last event of a descending
    // BACKWARD page), not the response-level syncToken.
    const res = await base.square.fetchSquareChatEvents({
      squareChatMid,
      limit: PAGE_SIZE,
      ...(cursor ? { direction: "BACKWARD" as const, syncToken: cursor } : {}),
    });
    const events = res.events ?? [];
    const byId = new Map<string, LINETypes.Message>();
    for (const event of events) {
      const raw = squareEventMessage(event);
      if (raw) byId.set(String(raw.id), raw);
    }
    const dtos = await Promise.all(
      [...byId.values()].map((raw) => this.#toDto(squareChatMid, raw)),
    );
    // BACKWARD pages arrive descending; normalize to ascending.
    dtos.sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id));
    const oldestEvent = cursor ? events[events.length - 1] : events[0];
    const anchor = oldestEvent?.syncToken;
    // End of history: a short page (fewer events than requested), or
    // no usable anchor / anchor not advancing past the input cursor.
    const nextCursor =
      events.length >= PAGE_SIZE && anchor && anchor !== cursor ? anchor : undefined;
    return { messages: dtos, nextCursor };
  }

  async sendSquareText(
    squareChatMid: string,
    text: string,
    options?: SendOptions,
  ): Promise<MessageDto> {
    const base = this.#requireReady();
    if (!text.trim()) throw new Error("空のメッセージは送信できません");
    const contentMetadata = buildDecorationMetadata(text, options?.mentions, options?.lineEmojis);
    const res = await base.square.sendMessage({
      squareChatMid,
      text,
      ...(Object.keys(contentMetadata).length ? { contentMetadata } : {}),
      ...(options?.replyToId ? { relatedMessageId: options.replyToId } : {}),
    });
    const raw = res.createdSquareMessage?.message;
    if (!raw) throw new Error("送信応答にメッセージが含まれていません");
    return this.#sentToDto(squareChatMid, raw, { text });
  }


  // ----------------------------------------------------------------- notes ---

  #notes(): NoteAdapter {
    this.#requireReady();
    if (!this.#noteApi) {
      // Wire details are linejs' Timeline note API; this is only the
      // NoteDto (text only) adapter over base.timeline.
      this.#noteApi = new NoteAdapter({
        timeline: () => this.#requireReady().timeline,
        profileMid: () => this.#base?.profile?.mid ?? "",
        profileName: () => this.#base?.profile?.displayName ?? "",
      });
    }
    return this.#noteApi;
  }

  async listNotes(scope: NoteScope): Promise<NoteDto[]> {
    return this.#notes().listNotes(scope);
  }

  async getNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#notes().getNote(scope, postId);
  }

  async createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto> {
    return this.#notes().createNote(scope, input);
  }

  async updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto> {
    return this.#notes().updateNote(scope, postId, input);
  }

  async deleteNote(scope: NoteScope, postId: string): Promise<void> {
    return this.#notes().deleteNote(scope, postId);
  }

  async listNoteComments(scope: NoteScope, postId: string): Promise<NoteCommentDto[]> {
    return this.#notes().listNoteComments(scope, postId);
  }

  async createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto> {
    return this.#notes().createNoteComment(scope, postId, text);
  }

  async likeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#notes().likeNote(scope, postId);
  }

  async unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#notes().unlikeNote(scope, postId);
  }

  // ----------------------------------------------------------------- media --
  //
  // OBS transport itself is linejs (base.obs): uploadObjTalk (plain,
  // reqseq-mode for Square / reserved-id for rooms), uploadMediaByE2EE
  // (Talk 1:1/group: keyMaterial encryption, ciphertext + preview/hash
  // sidecars to OBS, keyMaterial inside the E2EE message chunks),
  // downloadMessageData (plain) and downloadMediaByE2EE (keyMaterial
  // decrypt after download). This adapter only gates the mode, plumbs
  // progress/cancel through fetch.ts, and probes media duration.
  // Plaintext of an E2EE chat never reaches OBS: linejs encrypts before
  // the OBS POST (verified against legy-mock-proxy in QA).

  #requireObs(): void {
    if (this.#settings.obsMode === "disabled") throw new ObsDisabledError();
    if (this.#settings.obsMode === "proxy" && !this.#settings.obsProxyUrl.trim()) {
      throw new Error(
        "OBS モードが proxy ですが、OBS プロキシ URL が設定されていません。設定画面で自前のプロキシ URL を入力してください。",
      );
    }
  }

  /** Install progress/cancel for one transfer; returns a restore fn. */
  #beginTransfer(options?: MediaTransferOptions): () => void {
    const prevSignal = this.#obsControl.signal;
    const prevProgress = this.#obsControl.onProgress;
    this.#obsControl.signal = options?.signal ?? null;
    this.#obsControl.onProgress = options?.onProgress ?? null;
    return () => {
      this.#obsControl.signal = prevSignal;
      this.#obsControl.onProgress = prevProgress;
    };
  }

  async issueLiffView(liffId: string, chatMid?: string): Promise<LiffViewDto> {
    const base = this.#requireReady();
    try {
      const res = await base.liff.issueLiffView({ liffId, chatMid });
      return {
        liffId: res.liffId || liffId,
        url: res.view.url,
        appName: res.view.appName || undefined,
        accessToken: res.accessToken,
        idToken: res.idToken || undefined,
        contextToken: res.contextToken || undefined,
        featureToken: res.featureToken || undefined,
        scopes: res.scopes ?? [],
        features: (res.features ?? []).map(Number),
        channelId: res.channelId || undefined,
        viewType: res.view.type || undefined,
        accessTokenExpiresIn: res.accessTokenExpiresIn
          ? Number(res.accessTokenExpiresIn) : undefined,
      };
    } catch (e) {
      // Consent is never performed silently: surface it so the UI can
      // ask the user and open the consent page explicitly.
      const data = (e as { data?: { liffException?: { code?: string; payload?: { consentRequired?: { channelId?: string; consentUrl?: string } } } } }).data;
      const ex = data?.liffException;
      if (ex?.code === "CONSENT_REQUIRED") {
        throw new LiffConsentRequiredError(
          ex.payload?.consentRequired?.consentUrl,
          ex.payload?.consentRequired?.channelId,
        );
      }
      throw e;
    }
  }


  /** Raw thrift structs for debug.raw; host sanitizes (chunks -> lengths). */
  async getRawData(target: RawTarget): Promise<unknown> {
    const base = this.#requireReady();
    switch (target.kind) {
      case "profile": {
        if (!base.profile) await base.loginProcess.ready();
        return base.profile;
      }
      case "user": {
        if (base.profile?.mid === target.mid) return base.profile;
        try {
          const res = await base.relation.getContactsV3({ mids: [target.mid] });
          if (res.responses?.[0]) return res.responses[0];
        } catch { /* fall through */ }
        const contacts = await base.talk.getContacts({ mids: [target.mid] });
        if (!contacts[0]) throw new Error(`user not found: ${target.mid}`);
        return contacts[0];
      }
      case "chat":
      case "group": {
        if (target.chatMid.startsWith("c") || target.chatMid.startsWith("r")) {
          const { chats } = await base.talk.getChats({
            chatMids: [target.chatMid], withInvitees: false, withMembers: true,
          });
          if (!chats?.[0]) throw new Error(`chat not found: ${target.chatMid}`);
          return chats[0];
        }
        const box = (await this.#getBoxes()).get(target.chatMid);
        if (!box) throw new Error(`chat not found: ${target.chatMid}`);
        return box;
      }
      case "square": {
        const res = await base.square.getSquare({ squareMid: target.squareMid });
        return res.square ?? res;
      }
      case "squareChat": {
        await this.#ensureSquareSync();
        const chat = this.#squareSync.chats.get(target.squareChatMid);
        const squareMid = target.squareMid ?? chat?.squareMid;
        if (squareMid) {
          try {
            const res = await base.square.getJoinableSquareChats({ squareMid });
            const found = (res.squareChats ?? []).find(
              (c: LINETypes.SquareChat) => c.squareChatMid === target.squareChatMid);
            if (found) return found;
          } catch { /* fall through to sync state */ }
        }
        if (!chat) throw new Error(`squareChat not found: ${target.squareChatMid}`);
        return { ...chat, squareChatMid: chat.mid };
      }
      case "squareMember": {
        const res = await base.square.getSquareChatMember({
          squareChatMid: target.squareChatMid, squareMemberMid: target.mid,
        });
        return res.squareChatMember ?? res;
      }
      case "message": {
        const cached = this.#rawCache.get(`${target.chatMid}:${target.messageId}`);
        if (cached) {
          return target.square
            ? { message: cached, fromType: "USER", state: "NORMAL" }
            : cached;
        }
        const page = target.square
          ? await this.listSquareMessages(target.chatMid)
          : await this.listMessages(target.chatMid);
        void page;
        const raw = this.#rawCache.get(`${target.chatMid}:${target.messageId}`);
        if (!raw) throw new Error(`message not in cache: ${target.messageId}`);
        return target.square ? { message: raw, fromType: "USER", state: "NORMAL" } : raw;
      }
    }
  }

  async downloadMedia(message: MessageDto, options?: MediaTransferOptions): Promise<Blob> {
    const base = this.#requireReady();
    this.#requireObs();
    if (options?.signal?.aborted) throw abortError();
    const raw = this.#rawCache.get(`${message.chatMid}:${message.id}`);
    const done = this.#beginTransfer(options);
    try {
      options?.onProgress?.({ phase: "downloading" });
      if (raw?.chunks?.length) {
        // E2EE media: linejs fetches the ciphertext from OBS and decrypts
        // with the keyMaterial from the message chunks.
        const file = await base.obs.downloadMediaByE2EE(raw);
        if (!file) throw new Error("E2EE メディアのダウンロードに失敗しました");
        options?.onProgress?.({ phase: "decrypting" });
        return withMediaType(file, message);
      }
      if (!raw && (message.e2eeState === "decrypted" || message.e2eeState === "failed" || message.e2eeState === "no-key")) {
        throw new Error(
          "E2EE メディアの復号情報がありません。チャットを開き直してから再度ダウンロードしてください。",
        );
      }
      const file = await base.obs.downloadMessageData({
        messageId: message.id,
        isSquare: isSquareChatMid(message.chatMid),
      });
      return withMediaType(file, message);
    } finally {
      done();
    }
  }

  async uploadMedia(chatMid: string, file: File, options?: MediaTransferOptions): Promise<MessageDto> {
    const base = this.#requireReady();
    this.#requireObs();
    if (options?.signal?.aborted) throw abortError();
    if (file.size === 0) throw new Error("空のファイルは送信できません");
    const type = obsObjType(file);
    const contentType = (
      { image: "IMAGE", gif: "IMAGE", video: "VIDEO", audio: "AUDIO", file: "FILE" } as const
    )[type];
    const kind: MessageDto["kind"] = type === "file" ? "file" : type === "gif" ? "image" : type;
    const durationMs = await probeMediaDurationMs(file, type);
    const done = this.#beginTransfer(options);
    try {
      if (isSquareChatMid(chatMid)) {
        // Square media is not E2EE: reqseq-mode OBS upload makes the
        // server create the message.
        options?.onProgress?.({ phase: "uploading", loaded: 0, total: file.size });
        const { objId } = await base.obs.uploadObjTalk(chatMid, type, file, undefined, file.name, durationMs);
        const dto: MessageDto = {
          id: objId,
          chatMid,
          fromMid: base.profile?.mid ?? "",
          kind,
          createdAt: Date.now(),
          e2eeState: "plain",
          media: {
            fileName: file.name,
            size: file.size,
            ...(durationMs ? { durationSec: durationMs / 1000 } : {}),
          },
        };
        this.#dtoCache.set(`${chatMid}:${dto.id}`, dto);
        return dto;
      }

      if (chatMid.startsWith("u") || chatMid.startsWith("c")) {
        // Talk 1:1/group media is E2EE; linejs encrypts with a fresh
        // keyMaterial and uploads only ciphertext to OBS.
        options?.onProgress?.({ phase: "encrypting" });
        const sent = await base.obs.uploadMediaByE2EE({
          data: file,
          oType: type,
          to: chatMid,
          filename: file.name,
          ...(durationMs ? { durationMs } : {}),
        });
        const dto = await this.#sentToDto(chatMid, sent, {});
        dto.kind = kind;
        dto.media = {
          ...dto.media,
          fileName: dto.media?.fileName ?? file.name,
          size: dto.media?.size ?? file.size,
          ...(durationMs && !dto.media?.durationSec
            ? { durationSec: durationMs / 1000 }
            : {}),
        };
        return dto;
      }

      // Room: reserve a message id, then attach the OBS object to it.
      options?.onProgress?.({ phase: "uploading", loaded: 0, total: file.size });
      const reserved = await base.talk.sendMessage({ to: chatMid, contentType });
      await base.obs.uploadObjTalk(chatMid, type, file, reserved.id, file.name, durationMs);
      const dto = await this.#sentToDto(chatMid, reserved, {});
      dto.kind = kind;
      dto.media = {
        fileName: file.name,
        size: file.size,
        ...(durationMs ? { durationSec: durationMs / 1000 } : {}),
      };
      return dto;
    } finally {
      done();
    }
  }

  // ---------------------------------------------------------------- listen ---

  get syncEnabled(): boolean {
    return this.#syncEnabled;
  }

  /** Popup 停止/再開: actually drops the PUSH subscription and poll. */
  setSyncEnabled(enabled: boolean): void {
    if (this.#syncEnabled === enabled) return;
    this.#syncEnabled = enabled;
    if (!enabled) {
      this.#stopListen();
      this.#emit({ type: "connection", connected: false });
    } else if (this.#session.status === "ready") {
      this.#restartDelayMs = 4000;
      this.#startListen();
    }
  }

  #startListen(): void {
    if (this.#listening || !this.#syncEnabled || !this.#base?.authToken) return;
    this.#listening = true;
    const generation = this.#generation;
    const base = this.#base;
    this.#emit({ type: "connection", connected: true });
    void this.#talkLoop(base, generation);
    void this.#squareLoop(base, generation);
    // One-time Square list bootstrap/resume via fetchMyEvents. After
    // that, Square events arrive over PUSH like Talk; there is no
    // constant fetchMyEvents poll (see #pushFallbackEnabled).
    void this.#ensureSquareSync().catch(() => {
      // listSquares/listSquareChats surface the error on demand.
    });
  }

  #stopListen(): void {
    if (!this.#listening) return;
    this.#listening = false;
    try {
      this.#base?.poll.stopLegyPusher();
      this.#base?.push.opStream.close();
      this.#base?.push.sqStream.close();
    } catch {
      // Streams may already be closed/errored.
    }
  }

  /**
   * Whether linejs' polling fallback may run. PUSH is the primary
   * (and, against the real server, only) event path, matching the
   * original linejs/APK design: reconnect + sign-on sync fills gaps,
   * with no constant SYNC4 / fetchMyEvents polling. The fallback is
   * enabled only for a local mock endpoint, where PUSH cannot work
   * at all (plain HTTP; Chrome requires HTTP/2 for streaming request
   * bodies), and even there it polls only while push is down.
   */
  #pushFallbackEnabled(): boolean {
    return resolveEndpoint(this.#settings).rewriteOrigin !== null;
  }

  async #talkLoop(base: BaseClient, generation: number): Promise<void> {
    try {
      for await (const operation of base.poll.listenTalkEvents({
        fallbackToPolling: this.#pushFallbackEnabled(),
      })) {
        if (generation !== this.#generation || !this.#listening) return;
        try {
          await this.#onTalkOperation(operation);
        } catch {
          // One bad operation must not kill the stream.
        }
      }
    } catch {
      // Stream errored (push connection failure etc.).
    }
    if (generation === this.#generation && this.#listening) {
      this.#emit({ type: "connection", connected: false });
      this.#listening = false;
      // Delayed restart with exponential backoff: when push cannot
      // connect in this environment the stream errors immediately,
      // and a fixed short restart hammered /PUSH/1/subs + /SYNC4.
      // linejs' pusher also backs off internally now.
      const delay = this.#restartDelayMs;
      this.#restartDelayMs = Math.min(60000, this.#restartDelayMs * 2);
      setTimeout(() => {
        if (generation === this.#generation && this.#syncEnabled && this.#session.status === "ready") {
          this.#startListen();
        }
      }, delay);
    }
  }

  async #squareLoop(base: BaseClient, generation: number): Promise<void> {
    try {
      for await (const event of base.poll.listenSquareEvents({
        fallbackToPolling: this.#pushFallbackEnabled(),
      })) {
        if (generation !== this.#generation || !this.#listening) return;
        try {
          await this.#onSquareEvent(event);
        } catch {
          // Keep listening.
        }
      }
    } catch {
      // Talk loop owns connection state/restart.
    }
  }

  async #onTalkOperation(operation: LINETypes.Operation): Promise<void> {
    this.#restartDelayMs = 5000; // push delivered: stream is healthy
    const type = operationTypeName(operation.type);
    if ((type === "SEND_MESSAGE" || type === "RECEIVE_MESSAGE") && operation.message) {
      const chatMid = this.#chatMidOf(operation.message);
      const key = `${chatMid}:${operation.message.id}`;
      if (this.#seenEventMessages.has(key)) return;
      this.#seenEventMessages.add(key);
      const dto = await this.#toDto(chatMid, operation.message);
      this.#noteMessageEvent(chatMid, operation.message, dto);
      this.#emit({ type: "message", message: dto });
      this.#emit({ type: "chat-updated", chatMid });
      return;
    }
    if ((type === "EDIT_MESSAGE" || type === "NOTIFIED_EDIT_MESSAGE") && operation.message) {
      const chatMid = this.#chatMidOf(operation.message);
      const dto = await this.#toDto(chatMid, operation.message);
      this.#emit({ type: "message-updated", message: dto });
      return;
    }
    if (type === "DESTROY_MESSAGE" || type === "NOTIFIED_DESTROY_MESSAGE") {
      const chatMid = operation.param1;
      const messageId = operation.param2;
      if (chatMid && messageId) this.#emitUnsent(chatMid, messageId);
      else if (chatMid) this.#emit({ type: "chat-updated", chatMid });
      return;
    }
    if (
      type === "SEND_CHAT_CHECKED" ||
      type === "NOTIFIED_READ_MESSAGE" ||
      type === "RECEIVE_MESSAGE_RECEIPT" ||
      type === "SEND_MESSAGE_RECEIPT"
    ) {
      // param1 = chatMid, param2 = reader mid, param3 = message id
      // (best-effort mapping; unverified against the real server).
      if (operation.param1) {
        if (operation.param2 === this.#base?.profile?.mid) {
          this.#noteOwnRead(operation.param1);
        }
        this.#emit({
          type: "message-read",
          chatMid: operation.param1,
          readerMid: operation.param2 || undefined,
          messageId: operation.param3 || undefined,
          at: Date.now(),
          self: operation.param2 === this.#base?.profile?.mid,
        });
        this.#emit({ type: "chat-updated", chatMid: operation.param1 });
      }
      return;
    }
    if (type === "NOTIFIED_JOIN_CHAT" || type === "NOTIFIED_LEAVE_CHAT") {
      this.#chatsDirty = true;
      // param1 = chatMid, param2 = member mid (best-effort).
      if (operation.param1 && operation.param2) {
        this.#emit({
          type: "member",
          chatMid: operation.param1,
          mid: operation.param2,
          joined: type === "NOTIFIED_JOIN_CHAT",
        });
        this.#emit({ type: "chat-updated", chatMid: operation.param1 });
      }
    }
  }

  async #onSquareEvent(event: LINETypes.SquareEvent): Promise<void> {
    // Keep joined-list state current (rename/leave/delete/status...).
    applySquareEvent(this.#squareSync, event);
    const type = String(event.type);
    const payload = event.payload ?? ({} as LINETypes.SquareEvent["payload"]);
    if (type === "RECEIVE_MESSAGE" || type === "SEND_MESSAGE" || type === "NOTIFICATION_MESSAGE" || type === "29" || type === "0" || type === "1") {
      const raw = squareEventMessage(event);
      const chatMid =
        payload.receiveMessage?.squareChatMid ??
        payload.sendMessage?.squareChatMid ??
        payload.notificationMessage?.squareChatMid ??
        raw?.to;
      if (!raw || !chatMid) return;
      const key = `${chatMid}:${raw.id}`;
      if (this.#seenEventMessages.has(key)) return;
      this.#seenEventMessages.add(key);
      const dto = await this.#toDto(chatMid, raw);
      this.#emit({ type: "message", message: dto });
      this.#emit({ type: "chat-updated", chatMid });
      return;
    }
    if (type === "NOTIFIED_DESTROY_MESSAGE" || type === "5") {
      const destroy = payload.notifiedDestroyMessage;
      if (destroy?.squareChatMid && destroy?.messageId) {
        this.#emitUnsent(destroy.squareChatMid, destroy.messageId);
      }
      return;
    }
    if (type === "NOTIFIED_MARK_AS_READ" || type === "6") {
      // SquareEventNotifiedMarkAsRead { squareChatMid, sMemberMid,
      // messageId }: sMemberMid read up to messageId. This drives the
      // square.message.read extension event (read-users panel).
      const read = payload.notifiedMarkAsRead;
      const chatMid = read?.squareChatMid;
      if (chatMid) {
        const squareMid = this.#squareSync.chats.get(chatMid)?.squareMid;
        const selfMember = squareMid ? this.#squareSync.selfMember.get(squareMid) : undefined;
        const dedupeKey = `${chatMid}:${read?.messageId ?? ""}:${read?.sMemberMid ?? ""}:${toNumber(event.createdTime) ?? ""}`;
        if (this.#seenSquareReads.has(dedupeKey)) return;
        this.#seenSquareReads.add(dedupeKey);
        this.#emit({
          type: "message-read",
          chatMid,
          readerMid: read?.sMemberMid || undefined,
          messageId: read?.messageId || undefined,
          at: toNumber(event.createdTime) ?? Date.now(),
          self: Boolean(read?.sMemberMid && read.sMemberMid === selfMember),
        });
        this.#emit({ type: "chat-updated", chatMid });
      }
    }
  }

  #emitUnsent(chatMid: string, messageId: string): void {
    const key = `${chatMid}:${messageId}`;
    const cached = this.#dtoCache.get(key);
    if (cached) {
      const updated: MessageDto = { ...cached, unsent: true };
      delete updated.text;
      delete updated.sticker;
      delete updated.media;
      this.#dtoCache.set(key, updated);
      this.#emit({ type: "message-updated", message: updated });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }
}

// ----------------------------------------------------------------- helpers ---

function compareIds(a: string, b: string): number {
  try {
    const diff = BigInt(a) - BigInt(b);
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  } catch {
    return a < b ? -1 : a > b ? 1 : 0;
  }
}

function summarizeMessage(dto: MessageDto): string | undefined {
  if (dto.unsent) return "送信を取り消しました";
  if (dto.text) return dto.text;
  switch (dto.kind) {
    case "sticker":
      return "[スタンプ]";
    case "image":
      return "[画像]";
    case "video":
      return "[動画]";
    case "audio":
      return "[音声]";
    case "file":
      return "[ファイル]";
    case "location":
      return "[位置情報]";
    case "contact":
      return "[連絡先]";
    case "call":
      return "[通話]";
    default:
      return dto.e2eeState === "failed" || dto.e2eeState === "no-key"
        ? "[復号できませんでした]"
        : undefined;
  }
}

function abortError(): Error {
  const error = new Error("メディア転送をキャンセルしました");
  error.name = "AbortError";
  return error;
}

/**
 * OBS downloads often come back as application/octet-stream (and E2EE
 * decrypts to a typeless File); restore a usable MIME type from the
 * message kind / file name so <img>/<video>/<audio> can play the blob.
 */
function withMediaType(file: File, message: MessageDto): Blob {
  if (file.type && file.type !== "application/octet-stream") return file;
  const name = (file.name || message.media?.fileName || "").toLowerCase();
  const byExt: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", heic: "image/heic", mp4: "video/mp4", mov: "video/quicktime",
    webm: "video/webm", m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav",
    ogg: "audio/ogg", pdf: "application/pdf", txt: "text/plain",
  };
  const ext = name.split(".").at(-1) ?? "";
  const type = byExt[ext] ??
    ({ image: "image/jpeg", video: "video/mp4", audio: "audio/mp4" } as Record<string, string>)[message.kind] ??
    file.type;
  return type && type !== file.type ? new File([file], file.name, { type }) : file;
}

/**
 * Best-effort clip duration for video/audio uploads. LINE displays the
 * OBS `duration` param / DURATION metadata verbatim, so a real value
 * matters; failure just omits it (linejs falls back to its default).
 */
async function probeMediaDurationMs(
  file: File,
  type: "image" | "gif" | "video" | "audio" | "file",
): Promise<number | undefined> {
  if (type !== "video" && type !== "audio") return undefined;
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return undefined;
  const url = URL.createObjectURL(file);
  try {
    const el = document.createElement(type === "video" ? "video" : "audio");
    el.preload = "metadata";
    const duration = await new Promise<number | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), 3000);
      el.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : undefined);
      };
      el.onerror = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
      el.src = url;
    });
    return duration;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function obsObjType(file: File): "image" | "gif" | "video" | "audio" | "file" {
  if (file.type === "image/gif") return "gif";
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  return "file";
}

function squareEventMessage(event: LINETypes.SquareEvent): LINETypes.Message | undefined {
  const payload = event.payload;
  return (
    payload?.receiveMessage?.squareMessage?.message ??
    payload?.sendMessage?.squareMessage?.message ??
    payload?.notificationMessage?.squareMessage?.message
  );
}

const OPERATION_TYPE_BY_NUMBER: Record<number, string> = {
  25: "SEND_MESSAGE",
  26: "RECEIVE_MESSAGE",
  27: "SEND_MESSAGE_RECEIPT",
  28: "RECEIVE_MESSAGE_RECEIPT",
  40: "SEND_CHAT_CHECKED",
  55: "NOTIFIED_READ_MESSAGE",
  64: "DESTROY_MESSAGE",
  65: "NOTIFIED_DESTROY_MESSAGE",
  158: "EDIT_MESSAGE",
  159: "NOTIFIED_EDIT_MESSAGE",
};

function operationTypeName(type: LINETypes.Operation["type"]): string {
  return typeof type === "number" ? (OPERATION_TYPE_BY_NUMBER[type] ?? String(type)) : String(type);
}

export interface ParsedProductProperty {
  stickerIds: string[];
  emoji: boolean;
  availableForCombinationSticker?: boolean;
  combinationUseType?: string;
}

const COMBINATION_USE_TYPE: Record<number, string> = {
  0: "FORBIDDEN", 1: "ALLOWED", 2: "SAME_PACKAGE",
};

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v) => typeof v === "string" || typeof v === "number" || typeof v === "bigint")
    .map(String)
    .filter(Boolean);
}

/**
 * Parse a shop getProductByVersion result (ProductDetail).
 * Real shape (APK thrift 26.18.2): fid 95 productProperty is the
 * ProductProperty union {1: stickerProperty, 3: sticonProperty};
 * StickerProperty fid 9 stickerIds (list<string>), fid 16
 * availableForCombinationSticker, fid 17 combinationStickerProperty
 * {1: useType}; SticonProperty fid 2 sticonIds. linejs thrift defs
 * type the union members as struct "any", so the inner structs stay
 * numeric-keyed after renaming ({stickerProperty: {9: [...]}}).
 * Named keys are accepted too, in case the defs gain real structs.
 * (Before 2026-12-21 only stickerIdRanges/sticonIds/{1:[...]} were
 * read — none of which the real ProductDetail carries — so owned
 * packages listed but their detail grids were empty.)
 */
export function parseProductProperty(product: unknown): ParsedProductProperty {
  const root = (product ?? {}) as Record<string, unknown>;
  const prop = (root.productProperty ?? root[95] ?? root) as Record<string, unknown>;
  const sticker = (prop.stickerProperty ?? prop[1]) as Record<string, unknown> | undefined;
  const sticon = (prop.sticonProperty ?? prop[3]) as Record<string, unknown> | undefined;
  const out: ParsedProductProperty = { stickerIds: [], emoji: false };
  if (sticon && typeof sticon === "object") {
    out.emoji = true;
    out.stickerIds = idList(sticon.sticonIds ?? sticon[2]);
  }
  if (sticker && typeof sticker === "object") {
    const ids = idList(sticker.stickerIds ?? sticker[9]);
    if (ids.length) out.stickerIds = ids;
    const available = sticker.availableForCombinationSticker ?? sticker[16];
    if (typeof available === "boolean") out.availableForCombinationSticker = available;
    const combination = (sticker.combinationStickerProperty ?? sticker[17]) as
      Record<string, unknown> | undefined;
    const useType = combination?.useType ?? combination?.[1];
    if (typeof useType === "string") out.combinationUseType = useType;
    else if (typeof useType === "number" && COMBINATION_USE_TYPE[useType]) {
      out.combinationUseType = COMBINATION_USE_TYPE[useType];
    }
  }
  if (!out.stickerIds.length) {
    // Named-shape fallback anywhere in the tree (StickerSummary
    // stickerIdRanges, or named stickerIds/sticonIds if the thrift
    // defs are completed later).
    const seen = new Set<unknown>();
    const walk = (value: unknown): void => {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      const obj = value as Record<string, unknown>;
      out.stickerIds.push(...idList(obj.stickerIds), ...idList(obj.sticonIds));
      if (Array.isArray(obj.sticonIds) && obj.sticonIds.length) out.emoji = true;
      if (Array.isArray(obj.stickerIdRanges)) {
        for (const range of obj.stickerIdRanges as { start?: unknown; size?: unknown }[]) {
          const start = Number(range.start);
          const size = Number(range.size);
          if (Number.isFinite(start) && Number.isFinite(size)) {
            for (let i = 0; i < Math.min(size, 200); i++) out.stickerIds.push(String(start + i));
          }
        }
      }
      for (const child of Object.values(obj)) walk(child);
    };
    walk(product);
  }
  out.stickerIds = [...new Set(out.stickerIds)];
  return out;
}
