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
  createAbortError,
  isAbortError,
  isQrCodeTimeoutError,
  LiffConsentRequiredError,
  normalizeTimestampMs,
  PROFILE_POPUP_NOT_FOUND,
  updateChatWithMessage,
} from "../types";
import type {
  AddFriendProvenance,
  AlbumDto,
  AlbumInput,
  AlbumMediaDto,
  AnnouncementDto,
  BackendEvent,
  ChatDto,
  ChatappDto,
  ConnectionSettings,
  LiffViewDto,
  LineBackend,
  LoginEvents,
  MediaTransferOptions,
  MessageDto,
  MessagePage,
  NoteCommentDto,
  NoteCursor,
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
  SquareCreateInput,
  SquareCreateResult,
  SquareDto,
  SquareJoinPreview,
  StickerPackageDto,
  StorageImportMode,
  UserDto,
  UserTicketDto,
} from "../types";
import {
  buildDecorationMetadata,
  chatRoomAnnouncementToDto,
  chatToDto,
  chatTypeOf,
  contactToUserDto,
  contactV3ToUserDto,
  EMOJI_REACTION,
  messageToDto,
  obsHashUrl,
  REACTION_EMOJI,
  pictureUrl,
  profileToDto,
  squareChatAnnouncementToDto,
  squareMemberToUserDto,
  squareMembershipStateName,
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
import { isUserscriptGmRuntime } from "../../state/runtime";
import { POLL_LISTEN, runPollLoop, runTalkPollRound } from "./poll-listen";
import { NoteAdapter } from "./note";
import { CoverAdapter } from "./cover";
import { AlbumAdapter, type MoaLike } from "./album";
import {
  applyFetchedSquare,
  applyFetchedSquareChat,
  applySquareEvent,
  createSquareSyncState,
  missingSquareIcons,
  restoreSquareSync,
  squareBotEventOf,
  squareSyncStateFromRecords,
  upsertJoinedSquare,
  upsertJoinedSquareChat,
  type SquareSyncState,
} from "./square-sync";
import {
  isBotMid,
  mergeMemberMidsForPersist,
  SquareBotResolver,
  synthesizeSquareMembers,
  type SquareBotApi,
} from "./square-bot";
import {
  CacheDb,
  deserializeRaw,
  isStale,
  jitteredDetailFetchedAt,
  mergeRetainedUnsent,
  type ChatRecord,
  type ContactRecord,
  type SquareChatRecord,
  type SquareRecord,
} from "./db";
import { clearMediaCache } from "../media-cache";
import { BrowserStorage } from "./storage";
import { logEvent } from "../../debug/log";

const AUTH_TOKEN_KEY = "authToken";
const PAGE_SIZE = 50;
const RAW_CACHE_LIMIT = 500;
/**
 * Chat-detail refresh (name/picture/pin/mute/memberCount).
 *
 * Primary path is event-driven (2026-12-21, CHAT-DETAIL-EVENTS.md):
 * Talk UPDATE_CHAT/NOTIFIED_UPDATE_CHAT (121/122) and friends force
 * a re-fetch of just that chat; Square detail arrives in the event
 * payloads. The TTL below is only a safety net for changes missed
 * while PUSH was down: it is long (24h) and checked when a room /
 * profile is opened (refreshChatOnOpen / refreshContactOnOpen),
 * never from list display -- opening fetches just that chat /
 * contact in the background. detailFetchedAt is jittered (backdated
 * by a per-mid hash over 6h) so simultaneous bootstrap stamps do
 * not all expire at once.
 */
export const CHAT_DETAIL_TTL_MS = 24 * 60 * 60 * 1000;
export const CHAT_DETAIL_JITTER_MS = 6 * 60 * 60 * 1000;
export const CHAT_DETAIL_BATCH_SIZE = 100;
const CONTACT_TTL_MS = 24 * 60 * 60 * 1000;

const isSquareChatMid = (mid: string): boolean => mid.startsWith("m") || mid.startsWith("t");

/**
 * SquareJoinMethodType (NONE=0 / APPROVAL=1 / CODE=2, §8.1).
 * Thrift enums arrive as the string name or the number depending on
 * the reader path, so both forms are accepted; anything unknown
 * reads as NONE (the pre-joinMethod default).
 */
function squareJoinMethodType(
  value: unknown,
): SquareJoinPreview["joinMethod"]["type"] {
  if (value === 1 || value === "APPROVAL") return "APPROVAL";
  if (value === 2 || value === "CODE") return "CODE";
  return "NONE";
}

/** BooleanState (NONE=0 / OFF=1 / ON=2) -> boolean, absent stays absent. */
function booleanStateValue(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  return value === 2 || value === "ON" || value === true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Thrift exception reason (TalkException/SquareException `reason`),
 * verbatim. linejs carries it in InternalError.data and in the
 * message JSON; the age-verification requirement for invite tickets
 * arrives only as this text, so surface it as-is instead of a
 * generic failure label.
 */
function thriftReason(error: unknown): string | undefined {
  const data = (error as { data?: { reason?: unknown } })?.data;
  if (typeof data?.reason === "string" && data.reason) return data.reason;
  return undefined;
}

/** Rethrow with the thrift reason as the message when present. */
function throwThriftReason(error: unknown): never {
  const reason = thriftReason(error);
  throw reason ? new Error(reason) : error;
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
  /**
   * Login attempt generation + its event sink. Only the latest attempt
   * may move the session or clear the sink, so an aborted/superseded
   * QR attempt finishing late cannot clobber a newer attempt.
   */
  #loginAttempt = 0;
  #loginEvents: { attempt: number; events: LoginEvents } | null = null;
  /** Incremented whenever the client/listen loops are replaced. */
  #generation = 0;
  #listening = false;
  #syncEnabled = true;
  /** Aborts the polling listen loops' sleeps on stop. */
  #listenAbort: AbortController | null = null;
  /** Last connection state emitted by the polling loops. */
  #pollConnected = true;
  /** fetchMyEvents drains currently running (poll skips if busy). */
  #squareDrainInFlight = 0;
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
  /** Talk read receipts already applied to readByCount. */
  #seenTalkReads = new Set<string>();
  /**
   * Joined Squares/SquareChats reconstructed from fetchMyEvents
   * (getJoinedSquareChats does not work on the real server).
   * See square-sync.ts.
   */
  #squareSync: SquareSyncState = createSquareSyncState();
  #squareSyncInFlight: Promise<void> | null = null;
  #squareSyncOwnerMid = "";
  #squareSyncLoaded = false;
  #squareDiffDone = false;
  #squarePersistQueue: Promise<unknown> = Promise.resolve();
  /** Icon backfill (getSquare/getSquareChat) in flight, deduped. */
  #squareIconBackfillInFlight: Promise<void> | null = null;
  /** Backfill fetches that failed this session; retried next launch. */
  #squareIconBackfillFailed = new Set<string>();
  /**
   * Persistent cache DB (db.ts): chats/messages/contacts/members/
   * squares/squareChats + meta. Design (2026-12-21, DB-CACHE.md
   * part 3): getMessageBoxes runs only when there is no DB yet
   * (meta.accountMid missing/mismatched, bootstrappedAt missing, or
   * corrupt); afterwards list* reads the DB immediately and events /
   * differential sync update it. Unread counts move only inside
   * CacheDb.applyMessageEvent (idempotent by message id), which is
   * the single source of truth -- the old parallel increments in
   * the box cache, the chats cache and the UI copy were the
   * transient double-counted unread.
   */
  #db: CacheDb | null = null;
  #dbPromise: Promise<CacheDb> | null = null;
  /** Account the DB bootstrap was verified for this session. */
  #dbOwnerMid = "";
  #talkBootstrapInFlight: Promise<void> | null = null;
  /** Lazy single-contact detail refresh dedupe (TTL, design 3.2). */
  #detailRefreshInFlight = new Set<string>();
  /** 1:1 chats whose official-account check was forced this session. */
  #officialCheckAttempted = new Set<string>();
  /**
   * Chat-detail refresh queue: chatMid -> force flag. Event-driven
   * refreshes force (no TTL gate); TTL safety-net refreshes do not.
   * A force request for a chat already queued/in flight upgrades it
   * and re-runs after the current pass, so an event landing during
   * a fetch is not lost.
   */
  #chatDetailQueue = new Map<string, boolean>();
  #chatDetailWorkerRunning = false;
  /** SquareChat icon force-refresh (event 31) dedupe. */
  #squareIconRefreshInFlight = new Set<string>();
  /**
   * Square bot (v…) profile/membership resolution (square-bot.ts).
   * The vendored linejs predates BaseClient.squareBot, so it is
   * received through an intersection type (album.ts pattern) and is
   * undefined at runtime until the vendor refresh lands.
   */
  #squareBots = new SquareBotResolver({
    api: () =>
      (this.#base as (BaseClient & { squareBot?: SquareBotApi }) | null)
        ?.squareBot,
    db: () => this.#cacheDb(),
    emitChatUpdated: (chatMid) => this.#emit({ type: "chat-updated", chatMid }),
    ttlMs: CONTACT_TTL_MS,
  });
  /** getSquareChatMembers background refresh dedupe + min interval. */
  #squareMembersInFlight = new Map<string, Promise<{ list: UserDto[]; changed: boolean }>>();
  #squareMembersFetchedAt = new Map<string, number>();
  /** Talk sync (/SYNC4) polling fallback revision; null = not baselined. */
  #noteApi: NoteAdapter | null = null;
  #albumApi: AlbumAdapter | null = null;
  /** User/group cover URLs (24h TTL, fetch-on-open; see cover.ts). */
  #coverApi: CoverAdapter | null = null;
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
    // KV only; the cache is excluded from import/export. If the
    // import changes the account, meta.accountMid will mismatch on
    // the next list* and the cache is rebuilt (design 3.4). Reset
    // the in-memory verification so that check actually runs.
    const count = await this.#storage.importEntries(entries, mode);
    this.#dbOwnerMid = "";
    this.#coverApi?.reset();
    this.#squareBots.reset();
    this.#squareSync = createSquareSyncState();
    this.#squareSyncOwnerMid = "";
    this.#squareSyncLoaded = false;
    this.#squareDiffDone = false;
    this.#seenEventMessages.clear();
    return count;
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
    if (isUserscriptGmRuntime()) {
      // Userscript GM form: pin the endpoint pool to the configured
      // host. Originally so PUSH stayed same-origin (GM has no
      // streaming request body); listen is polling now, but the pin
      // is kept so RPC stays on the launch origin as before. A
      // host:port mock endpoint is filtered out by EndpointPool
      // itself, which leaves rotation inert there as before.
      try {
        base.request.endpointPool.setCandidates([base.request.endpoint]);
      } catch { /* pool shape is linejs-internal; never block startup */ }
    }
    base.on("qrcall", (url: string) => this.#loginEvents?.events.onQrUrl?.(url));
    base.on("pincall", (pin: string) => this.#loginEvents?.events.onPin?.(pin));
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
      this.#albumApi?.clearTokens();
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
    // A login still waiting on the old client must not complete on the new one.
    this.#loginAttempt++;
    this.#loginEvents = null;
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
    this.#albumApi?.clearTokens();
    this.#base?.obs.clearEncryptedAccessTokens();
    this.#stopListen();
    this.#generation++;
    this.#loginAttempt++;
    this.#loginEvents = null;
    this.#handlers.clear();
    this.#base = null;
  }

  // -------------------------------------------------------------- session ---

  async #becomeReady(
    base: BaseClient,
    shouldContinue?: () => boolean,
  ): Promise<SessionState> {
    await base.loginProcess.ready();
    // Aborted/superseded while ready() was in flight: do not log in.
    if (shouldContinue && !shouldContinue()) throw createAbortError();
    // Persist the profile so a later launch with no network can still
    // enter the ready state and render lists/rooms from the cache DB
    // (design 3.2: DB-first display; sync catches up on reconnect).
    try {
      const db = await this.#cacheDb();
      await db.setMeta("profile", base.profile);
    } catch { /* cache write failure must not block login */ }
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
          // Network/transport failure: keep the stored token. When a
          // bootstrapped cache DB exists for the stored profile, enter
          // ready from the DB alone (lists/rooms render offline; the
          // listen loop retries and syncs on reconnect). No DB or no
          // stored profile keeps the previous error state.
          const offline = await this.#offlineReady(base).catch(() => null);
          if (offline) return offline;
          this.#setSession({ status: "error", message: errorMessage(firstError) });
        }
        return this.#session;
      }
    }
  }

  /**
   * Ready state from the cache DB alone (no network): only when the
   * stored profile matches the bootstrapped cache owner. The listen
   * loop is started so reconnect/sync happens automatically.
   */
  async #offlineReady(base: BaseClient): Promise<SessionState | null> {
    const db = await this.#cacheDb();
    const [profile, accountMid, bootstrappedAt] = await Promise.all([
      db.getMeta<LINETypes.Profile>("profile"),
      db.getMeta<string>("accountMid"),
      db.getMeta<number>("bootstrappedAt"),
    ]);
    if (!profile?.mid || accountMid !== profile.mid || !bootstrappedAt) return null;
    base.profile = profile;
    const state: SessionState = { status: "ready", profile: profileToDto(profile) };
    this.#setSession(state);
    this.#emit({ type: "connection", connected: false });
    this.#startListen();
    return state;
  }

  async loginWithQr(events: LoginEvents, signal?: AbortSignal): Promise<SessionState> {
    if (signal?.aborted) throw createAbortError();
    const base = this.#ensureClient();
    const attempt = ++this.#loginAttempt;
    const isCurrent = () => attempt === this.#loginAttempt;
    this.#loginEvents = { attempt, events };
    this.#setSession({ status: "logging-in" });
    try {
      // signal support is landing in linejs withQrCode({ v3, signal })
      // so aborting stops the polling itself. The race additionally
      // settles this call (and the session, below) at abort time even
      // while linejs is still unwinding its long-poll.
      const qrPromise = base.loginProcess.withQrCode({
        v3: this.#loginV3(),
        signal,
      });
      if (signal) {
        void qrPromise.catch(() => {});
        await Promise.race([
          qrPromise,
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(createAbortError()),
              { once: true },
            );
          }),
        ]);
      } else {
        await qrPromise;
      }
      if (signal?.aborted || !isCurrent()) throw createAbortError();
      return await this.#becomeReady(
        base,
        () => !signal?.aborted && isCurrent(),
      );
    } catch (error) {
      if (isCurrent()) {
        if (signal?.aborted || isAbortError(error) || isQrCodeTimeoutError(error)) {
          // Cancelled, or the QR code simply expired (UI reissues):
          // back to logged-out, never the error state.
          this.#setSession({ status: "logged-out" });
        } else {
          this.#setSession({ status: "error", message: errorMessage(error) });
        }
      }
      // Normalize any failure after an abort to the AbortError contract.
      if (signal?.aborted && !isAbortError(error)) throw createAbortError();
      throw error;
    } finally {
      if (this.#loginEvents?.attempt === attempt) this.#loginEvents = null;
    }
  }

  async loginWithPassword(
    email: string,
    password: string,
    events: LoginEvents,
  ): Promise<SessionState> {
    const base = this.#ensureClient();
    const attempt = ++this.#loginAttempt;
    const isCurrent = () => attempt === this.#loginAttempt;
    this.#loginEvents = { attempt, events };
    this.#setSession({ status: "logging-in" });
    try {
      await base.loginProcess.withPassword({ email, password, v3: this.#loginV3() });
      if (!isCurrent()) throw createAbortError();
      return await this.#becomeReady(base, isCurrent);
    } catch (error) {
      if (isCurrent()) {
        if (isAbortError(error)) this.#setSession({ status: "logged-out" });
        else this.#setSession({ status: "error", message: errorMessage(error) });
      }
      throw error;
    } finally {
      if (this.#loginEvents?.attempt === attempt) this.#loginEvents = null;
    }
  }

  async loginWithToken(token: string): Promise<SessionState> {
    const base = this.#ensureClient();
    const attempt = ++this.#loginAttempt;
    const isCurrent = () => attempt === this.#loginAttempt;
    this.#loginEvents = null;
    this.#setSession({ status: "logging-in" });
    try {
      // Accepts a bare token, access+refresh lines, or token JSON
      // (linejs parseAuthTokenInput); also validates via getProfile.
      await base.loginProcess.login({ authToken: token });
      if (!isCurrent()) throw createAbortError();
      const profile = profileToDto(base.profile!);
      const state: SessionState = { status: "ready", profile };
      this.#setSession(state);
      this.#startListen();
      return state;
    } catch (error) {
      if (isCurrent()) {
        if (isAbortError(error)) this.#setSession({ status: "logged-out" });
        else this.#setSession({ status: "error", message: errorMessage(error) });
      }
      throw error;
    }
  }

  async logout(): Promise<void> {
    this.#noteApi?.clearTokens();
    this.#albumApi?.clearTokens();
    this.#coverApi?.reset();
    this.#base?.obs.clearEncryptedAccessTokens();
    this.#stopListen();
    this.#generation++;
    this.#loginAttempt++;
    this.#loginEvents = null;
    // Drop tokens; keep certs/E2EE keys so the next login on this device
    // does not need a PIN again and old E2EE messages stay readable.
    await Promise.allSettled([
      this.#storage.delete(AUTH_TOKEN_KEY),
      this.#storage.delete("refreshToken"),
      this.#storage.delete("expire"),
    ]);
    const ownerMid = this.#base?.profile?.mid ?? this.#dbOwnerMid;
    this.#base = null;
    // Logout wipes every cache store plus the media Cache Storage
    // (design 3.2); the KV store keeps certs/E2EE keys as before.
    await Promise.allSettled([
      (async () => {
        const db = await this.#cacheDb();
        await db.clearCache();
      })(),
      clearMediaCache(),
      ...(ownerMid
        ? [this.#storage.delete(`squareSync:${ownerMid}`)]
        : []),
    ]);
    this.#dbOwnerMid = "";
    this.#squareBots.reset();
    this.#squareMembersFetchedAt.clear();
    this.#squareSync = createSquareSyncState();
    this.#squareSyncOwnerMid = "";
    this.#squareSyncLoaded = false;
    this.#squareDiffDone = false;
    this.#squareIconBackfillFailed.clear();
    this.#seenEventMessages.clear();
    this.#seenSquareReads.clear();
    this.#seenTalkReads.clear();
    this.#setSession({ status: "logged-out" });
    this.#emit({ type: "connection", connected: false });
  }

  async getProfile(): Promise<ProfileDto> {
    const base = this.#requireReady();
    if (!base.profile) await base.loginProcess.ready();
    return profileToDto(base.profile!);
  }

  /**
   * Re-fetch own profile (talk.getProfile) and fold it into
   * base.profile / session state / DB meta + own contact record.
   * Falls back to the locally patched profile when the fetch fails
   * (the update itself already succeeded server-side).
   */
  async #refreshOwnProfile(
    patch?: Partial<LINETypes.Profile>,
  ): Promise<ProfileDto> {
    const base = this.#requireReady();
    let profile = base.profile;
    try {
      const fetched = await base.talk.getProfile({ syncReason: "INTERNAL" });
      if (fetched?.mid) profile = fetched;
    } catch { /* keep local copy below */ }
    if (!profile) throw new Error("プロフィールを取得できませんでした");
    if (patch) profile = { ...profile, ...patch };
    base.profile = profile;
    const dto = profileToDto(profile);
    if (this.#session.status === "ready") {
      this.#setSession({ status: "ready", profile: dto });
    }
    try {
      const db = await this.#cacheDb();
      await db.setMeta("profile", profile);
      await db.putContact({ ...dto, isFriend: false, updatedAt: Date.now() });
    } catch { /* cache write failure must not fail the update */ }
    return dto;
  }

  /**
   * Own profile text update (PROFILE-SQUARE-ADMIN.md §1):
   * talk.updateProfileAttributes with a partial map
   * (DISPLAY_NAME=2 / STATUS_MESSAGE=16). The high-level
   * client.updateMyProfile helper lives on linejs' Client wrapper,
   * which this backend deliberately does not bundle (see header),
   * so the low-level talk wrapper is used directly.
   */
  async updateProfile(update: {
    displayName?: string;
    statusMessage?: string;
  }): Promise<ProfileDto> {
    const base = this.#requireReady();
    const profileAttributes: Record<number, { value: string; meta: Record<string, string> }> = {};
    if (update.displayName !== undefined) {
      profileAttributes[2] = { value: update.displayName, meta: {} };
    }
    if (update.statusMessage !== undefined) {
      profileAttributes[16] = { value: update.statusMessage, meta: {} };
    }
    if (!Object.keys(profileAttributes).length) return this.getProfile();
    await base.talk.updateProfileAttributes({
      reqSeq: await base.getReqseq(),
      request: { profileAttributes },
    });
    return this.#refreshOwnProfile({
      ...(update.displayName !== undefined
        ? { displayName: update.displayName } : {}),
      ...(update.statusMessage !== undefined
        ? { statusMessage: update.statusMessage } : {}),
    });
  }

  /**
   * Own profile image (§1.5): OBS POST talk/p/<mid> only -- the
   * upload itself commits, no follow-up RPC. The official app
   * sends JPEG quality 80 named profile_<millis>.jpg; conversion
   * is the caller's job, the name form is mirrored here.
   */
  async uploadProfileImage(file: Blob): Promise<ProfileDto> {
    const base = this.#requireReady();
    if (!base.profile) await base.loginProcess.ready();
    const mid = base.profile?.mid;
    if (!mid) throw new Error("プロフィールを取得できませんでした");
    if (!file.size) throw new Error("空のファイルは送信できません");
    await base.obs.uploadObjectForService({
      data: file,
      oType: "image",
      obsPath: `talk/p/${mid}`,
      filename: `profile_${Date.now()}.jpg`,
    });
    return this.#refreshOwnProfile();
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
  async #toDto(
    chatMid: string,
    raw: LINETypes.Message,
    opts: { unsent?: boolean } = {},
  ): Promise<MessageDto> {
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
    // Square history/events carry SquareMessage.state=UNSENT with
    // the body possibly still present: keep both (rendering hides
    // the body, renderMessage hooks receive it).
    if (opts.unsent) dto.unsent = true;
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

  // ------------------------------------------------------------ cache DB ---

  #cacheDb(): Promise<CacheDb> {
    if (this.#db) return Promise.resolve(this.#db);
    if (!this.#dbPromise) {
      this.#dbPromise = CacheDb.open().then((db) => {
        this.#db = db;
        return db;
      });
      this.#dbPromise.catch(() => {
        this.#dbPromise = null;
      });
    }
    return this.#dbPromise;
  }

  /**
   * Verify the cache DB belongs to the logged-in account, running
   * the one-time initial bootstrap when there is no DB (design 3.2:
   * meta.accountMid missing/mismatched, bootstrappedAt missing, or
   * corrupt -- the only states where getMessageBoxes may run).
   * Account mismatch / corruption discard the cache first; the KV
   * store (tokens/E2EE keys) is never touched here.
   */
  async #ensureDbReady(): Promise<CacheDb> {
    const base = this.#requireReady();
    if (!base.profile) await base.loginProcess.ready();
    const ownerMid = base.profile?.mid ?? "";
    const db = await this.#cacheDb();
    if (ownerMid && this.#dbOwnerMid === ownerMid) return db;
    if (!this.#talkBootstrapInFlight) {
      // Assigned synchronously (before any await inside) so
      // concurrent list* calls share one bootstrap -- and therefore
      // one getMessageBoxes -- instead of racing each other.
      const run = (async () => {
        const state = await db.bootstrapState(ownerMid);
        if (!state.needsBootstrap) {
          this.#dbOwnerMid = ownerMid;
          return;
        }
        logEvent("info", "db", `initial bootstrap (${state.reason ?? "unknown"})`);
        if (state.reason === "account-mismatch" || state.reason === "corrupt") {
          await db.clearCache();
          this.#squareSync = createSquareSyncState();
          this.#squareSyncOwnerMid = "";
          this.#squareSyncLoaded = false;
          this.#squareDiffDone = false;
        }
        await this.#bootstrapTalk(db, ownerMid);
        this.#dbOwnerMid = ownerMid;
      })();
      this.#talkBootstrapInFlight = run.finally(() => {
        if (this.#talkBootstrapInFlight === run) {
          this.#talkBootstrapInFlight = null;
        }
      });
    }
    await this.#talkBootstrapInFlight;
    return db;
  }

  /**
   * Initial sync (no DB): getAllChatMids + getMessageBoxes (this
   * once only) + getChats + contacts, persisted as chats / messages
   * (last message per chat) / contacts / members records. The box
   * unreadCount is the absolute starting value; from here on events
   * move it differentially and idempotently (applyMessageEvent).
   */
  async #bootstrapTalk(db: CacheDb, ownerMid: string): Promise<void> {
    const base = this.#requireReady();
    const [joined, boxes] = await Promise.all([
      base.talk.getAllChatMids({
        request: { withMemberChats: true },
        syncReason: "INTERNAL",
      }),
      base.talk.getMessageBoxes({
        messageBoxListRequest: {
          withUnreadCount: true,
          // Keep the real last-message object per box for list
          // preview/sort; without this the server default may omit it.
          lastMessagesPerMessageBoxCount: 1,
        },
      }),
    ]);
    const boxById = new Map<string, LINETypes.ExtendedMessageBox>();
    for (const box of boxes.messageBoxes ?? []) boxById.set(box.id, box);

    const groupMids = new Set<string>(
      (joined.memberChatMids ?? []).filter(
        (id: string) => id.startsWith("c") || id.startsWith("r"),
      ),
    );
    for (const id of boxById.keys()) {
      if (id.startsWith("c") || id.startsWith("r")) groupMids.add(id);
    }
    const userMids = [...boxById.keys()].filter((id) => id.startsWith("u"));
    const now = Date.now();
    const lastMessages: { dto: MessageDto; raw: LINETypes.Message }[] = [];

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
        const summary = await this.#lastMessageSummary(raw.chatMid, box);
        if (summary.lastMessage && box?.lastMessages?.[0]) {
          lastMessages.push({
            dto: summary.lastMessage,
            raw: box.lastMessages[0],
          });
        }
        const memberMids = raw.extra?.groupExtra?.memberMids
          ? Object.keys(raw.extra.groupExtra.memberMids)
          : undefined;
        await db.putChat({
          mid: raw.chatMid,
          type: chatTypeOf(raw.chatMid),
          name: raw.chatName ?? "",
          pictureUrl: pictureUrl(raw.picturePath),
          memberCount: memberMids?.length,
          unreadCount: toNumber(box?.unreadCount) ?? 0,
          pinned: (toNumber(raw.favoriteTimestamp) ?? 0) > 0 || undefined,
          muted: raw.notificationDisabled || undefined,
          // Bootstrap fetches withInvitees:false; keep whatever
          // invitation fields groupExtra still carries.
          inviteeMids: raw.extra?.groupExtra?.inviteeMids
            ? Object.keys(raw.extra.groupExtra.inviteeMids)
            : undefined,
          invitationTicket:
            raw.extra?.groupExtra?.invitationTicket || undefined,
          ...summary,
          lastDeliveredMessageId: box?.lastDeliveredMessageId
            ? {
                deliveredTime: String(box.lastDeliveredMessageId.deliveredTime),
                messageId: String(box.lastDeliveredMessageId.messageId),
              }
            : undefined,
          updatedAt: now,
          detailFetchedAt: jitteredDetailFetchedAt(raw.chatMid, now, CHAT_DETAIL_JITTER_MS),
        });
        if (memberMids) await db.putMembers(raw.chatMid, memberMids);
      }
    }

    // Friends (contacts store; failure must not fail the bootstrap).
    const friends = await this.#fetchFriends().catch(() => [] as UserDto[]);
    const friendMids = new Set(friends.map((f) => f.mid));
    await this.#persistFriends(db, friends);

    // 1:1 chats come from message boxes; names/pictures from contacts.
    if (userMids.length) {
      const nameByMid = await this.#fetchContacts(userMids);
      for (const user of nameByMid.values()) {
        if (!friendMids.has(user.mid)) {
          await db.putContact({ ...user, isFriend: false, updatedAt: now });
        }
      }
      for (const mid of userMids) {
        const box = boxById.get(mid);
        const user = nameByMid.get(mid);
        const summary = await this.#lastMessageSummary(mid, box);
        if (summary.lastMessage && box?.lastMessages?.[0]) {
          lastMessages.push({ dto: summary.lastMessage, raw: box.lastMessages[0] });
        }
        await db.putChat({
          mid,
          type: "user",
          name: chatDisplayName(mid, base.profile?.mid, user?.displayName ?? ""),
          pictureUrl: user?.pictureUrl,
          isOfficial: user?.isOfficial,
          unreadCount: toNumber(box?.unreadCount) ?? 0,
          ...summary,
          lastDeliveredMessageId: box?.lastDeliveredMessageId
            ? {
                deliveredTime: String(box.lastDeliveredMessageId.deliveredTime),
                messageId: String(box.lastDeliveredMessageId.messageId),
              }
            : undefined,
          updatedAt: now,
          detailFetchedAt: jitteredDetailFetchedAt(mid, now, CHAT_DETAIL_JITTER_MS),
        });
      }
    }

    // Storing each box's last message makes a later event replay of
    // that same message idempotent (no second unread increment).
    await db.putMessages(lastMessages);
    await db.setMeta("accountMid", ownerMid);
    await db.setMeta("bootstrappedAt", now);
    // Mirror the talk revision linejs persists in KV (syncData).
    const syncData = (await this.#storage.get("syncData").catch(() => undefined)) as
      | { talk?: { revision?: unknown } }
      | undefined;
    if (syncData?.talk?.revision !== undefined) {
      await db.setMeta("talkRevision", String(syncData.talk.revision));
    }
  }

  async #persistFriends(db: CacheDb, friends: UserDto[]): Promise<void> {
    const now = Date.now();
    const friendMids = new Set(friends.map((f) => f.mid));
    for (const friend of friends) {
      await db.putContact({ ...friend, isFriend: true, updatedAt: now });
    }
    for (const contact of await db.allContacts()) {
      if (contact.isFriend && !friendMids.has(contact.mid)) {
        await db.putContact({ ...contact, isFriend: false, updatedAt: now });
      }
    }
    await db.setMeta("friendsFetchedAt", now);
  }

  /**
   * Contacts by mid (batched). Existing contact-fetch chain
   * (getContactsV3, then getContacts) -- unchanged, not a new
   * fallback; see listFriends for the full friend-list chain.
   */
  /**
   * getContacts family is u… (normal users) only: p… resolves via
   * getSquareMembers, v… via getSquareBot, and c/r/s/m… are chats,
   * never contacts. Non-u mids are dropped here so no caller can
   * fetch or persist them through this path.
   */
  async #fetchContacts(mids: string[]): Promise<Map<string, UserDto>> {
    const base = this.#requireReady();
    const userMids = [...new Set(mids.filter((mid) => mid.startsWith("u")))];
    const out = new Map<string, UserDto>();
    for (let i = 0; i < userMids.length; i += 100) {
      const batch = userMids.slice(i, i + 100);
      try {
        const res = await base.relation.getContactsV3({ mids: batch });
        for (const raw of res.responses ?? []) {
          if (!raw.targetUserMid?.startsWith("u")) continue;
          out.set(raw.targetUserMid, contactV3ToUserDto(raw, false));
        }
      } catch {
        const contacts = await base.talk
          .getContacts({ mids: batch })
          .catch(() => []);
        for (const contact of contacts) {
          if (!contact.mid?.startsWith("u")) continue;
          out.set(contact.mid, contactToUserDto(contact, false));
        }
      }
    }
    return out;
  }

  /**
   * p… member profiles via getSquareMembers (never getContacts),
   * persisted into the contacts store like getSquareChatMembers
   * results. Used by the room-open TTL refresh for stale members.
   */
  async #fetchSquareMembers(mids: string[]): Promise<Map<string, UserDto>> {
    const base = this.#requireReady();
    const memberMids = [...new Set(mids.filter((mid) => mid.startsWith("p")))];
    const out = new Map<string, UserDto>();
    for (let i = 0; i < memberMids.length; i += 100) {
      const batch = memberMids.slice(i, i + 100);
      const res = await base.square.getSquareMembers({
        request: { mids: batch },
      }).catch(() => undefined);
      for (const raw of Object.values(res?.members ?? {})) {
        const user = squareMemberToUserDto(raw);
        if (user.mid.startsWith("p")) out.set(user.mid, user);
      }
    }
    return out;
  }

  /**
   * Differential DB update from a message event. Returns whether
   * the message was newly inserted; a replay of an already-stored
   * message must not emit again (the UI copy already counted it
   * via the list/DB), which together with the idempotent unread
   * increment removes the transient double count.
   */
  async #noteMessageEvent(
    chatMid: string,
    raw: LINETypes.Message,
    dto: MessageDto,
  ): Promise<{ inserted: boolean; unreadCount: number }> {
    const db = await this.#cacheDb();
    const result = await db.applyMessageEvent(dto, raw, {
      selfMid: this.#base?.profile?.mid ?? "",
    });
    if (result.inserted) {
      const chat = await db.getChat(chatMid);
      // A new message unhides a hidden/removed chat (the record and
      // its mute setting were kept, see SEND_CHAT_HIDDEN/REMOVED).
      if (chat?.hidden) {
        await db.putChat({ ...chat, hidden: undefined, updatedAt: Date.now() });
      }
      if (chat && (!chat.name || chat.detailFetchedAt === undefined)) {
        this.#scheduleChatDetailRefresh([chatMid]);
      }
    }
    return result;
  }

  /** Own read (room open / other device): clear DB unread. */
  async #noteOwnRead(
    chatMid: string,
    messageId?: string,
    square = false,
  ): Promise<void> {
    const db = await this.#cacheDb();
    await db.markRead(chatMid, messageId, square);
    if (square) {
      const chat = this.#squareSync.chats.get(chatMid);
      if (chat) chat.unreadCount = 0;
    }
  }

  /**
   * Queue chat-detail refreshes (pin / mute / name / picture /
   * member count). `force` is the event-driven path: Talk detail
   * operations (121/122 etc.) carry no new values, only the chatMid,
   * so that one chat is re-fetched unconditionally, exactly like
   * the APK. Without force this is the TTL safety net and fresh
   * records are skipped. Either way requests are batched: groups /
   * rooms go through getChats 100 at a time, 1:1 chats through
   * getContacts + getNotificationSettings 100 at a time -- never
   * one request per chat, never getMessageBoxes (unread is not
   * corrected from boxes). Emits chat-updated per chat whose
   * displayed detail actually changed.
   */
  #scheduleChatDetailRefresh(
    chatMids: string[],
    options?: { force?: boolean },
  ): void {
    for (const mid of chatMids) {
      if (!mid) continue;
      const queued = this.#chatDetailQueue.get(mid);
      this.#chatDetailQueue.set(mid, Boolean(queued || options?.force));
    }
    if (this.#chatDetailWorkerRunning || !this.#chatDetailQueue.size) return;
    this.#chatDetailWorkerRunning = true;
    void (async () => {
      try {
        while (this.#chatDetailQueue.size) {
          const batch = [...this.#chatDetailQueue.entries()];
          this.#chatDetailQueue.clear();
          await this.#refreshChatDetails(batch).catch(() => {});
        }
      } finally {
        this.#chatDetailWorkerRunning = false;
      }
    })();
  }

  /** One queue drain: TTL-gate, split group/room vs 1:1, batch-fetch. */
  async #refreshChatDetails(
    entries: [string, boolean][],
  ): Promise<void> {
    const base = this.#base;
    if (!base?.authToken) return;
    const db = await this.#cacheDb();
    const groupMids: string[] = [];
    const userMids: string[] = [];
    for (const [mid, force] of entries) {
      if (!force) {
        const prev = await db.getChat(mid);
        if (prev && !isStale(prev.detailFetchedAt, CHAT_DETAIL_TTL_MS)) {
          continue;
        }
      }
      if (mid.startsWith("c") || mid.startsWith("r")) groupMids.push(mid);
      else if (mid.startsWith("u")) userMids.push(mid);
    }
    for (let i = 0; i < groupMids.length; i += CHAT_DETAIL_BATCH_SIZE) {
      await this.#refreshGroupDetails(
        db,
        groupMids.slice(i, i + CHAT_DETAIL_BATCH_SIZE),
      ).catch(() => {});
    }
    for (let i = 0; i < userMids.length; i += CHAT_DETAIL_BATCH_SIZE) {
      await this.#refreshUserChatDetails(
        db,
        userMids.slice(i, i + CHAT_DETAIL_BATCH_SIZE),
      ).catch(() => {});
    }
  }

  /**
   * getChats for up to CHAT_DETAIL_BATCH_SIZE group/room chats.
   * withInvitees so invitee rows stay in sync with membership.
   * A chat the server no longer returns (left/kicked meanwhile) is
   * left as-is; the membership operations remove it explicitly.
   */
  async #refreshGroupDetails(db: CacheDb, chatMids: string[]): Promise<void> {
    const base = this.#base;
    if (!base?.authToken || !chatMids.length) return;
    const { chats: rawChats } = await base.talk.getChats({
      chatMids,
      withInvitees: true,
      withMembers: true,
    });
    const now = Date.now();
    const returned = new Set(
      (rawChats ?? []).map((raw: LINETypes.Chat) => raw.chatMid),
    );
    for (const chatMid of chatMids) {
      if (returned.has(chatMid)) continue;
      // The server answered without this chat (left/kicked while
      // offline): stamp the record so the TTL net does not refetch
      // it on every list load. Membership ops remove it explicitly;
      // a later detail event still force-refreshes.
      await db.updateChat(chatMid, (chat) => ({
        ...chat,
        detailFetchedAt: jitteredDetailFetchedAt(
          chatMid,
          now,
          CHAT_DETAIL_JITTER_MS,
        ),
      }));
    }
    for (const raw of rawChats ?? []) {
      const chatMid = raw.chatMid;
      const prev = await db.getChat(chatMid);
      const memberMids = raw.extra?.groupExtra?.memberMids
        ? Object.keys(raw.extra.groupExtra.memberMids)
        : undefined;
      const inviteeMids = raw.extra?.groupExtra?.inviteeMids
        ? Object.keys(raw.extra.groupExtra.inviteeMids)
        : undefined;
      const baseRecord: ChatRecord = prev ?? {
        mid: chatMid,
        type: chatTypeOf(chatMid),
        name: "",
        unreadCount: 0,
        updatedAt: now,
      };
      const next: ChatRecord = {
        ...baseRecord,
        name: raw.chatName ?? baseRecord.name,
        pictureUrl: pictureUrl(raw.picturePath) ?? baseRecord.pictureUrl,
        memberCount: memberMids?.length ?? baseRecord.memberCount,
        pinned: (toNumber(raw.favoriteTimestamp) ?? 0) > 0 || undefined,
        muted: raw.notificationDisabled || undefined,
        // Invitation state from groupExtra (withInvitees fetch):
        // invitee list + current ticket id ride on the record so
        // ChatDto carries them without another RPC.
        inviteeMids: inviteeMids?.length ? inviteeMids : undefined,
        invitationTicket:
          raw.extra?.groupExtra?.invitationTicket || undefined,
        updatedAt: now,
        detailFetchedAt: jitteredDetailFetchedAt(
          chatMid,
          now,
          CHAT_DETAIL_JITTER_MS,
        ),
      };
      await db.putChat(next);
      if (memberMids) await db.putMembers(chatMid, memberMids);
      if (inviteeMids) await db.putInvitees(chatMid, inviteeMids);
      if (!prev || chatDetailChanged(prev, next)) {
        this.#emit({ type: "chat-updated", chatMid });
      }
    }
  }

  /**
   * 1:1 chat detail: name/picture/pin from the contact
   * (displayNameOverridden / favoriteTime -- getContacts, because
   * the V3 contact shape carries neither) and mute from
   * getNotificationSettings. Both batched like getChats.
   */
  async #refreshUserChatDetails(
    db: CacheDb,
    chatMids: string[],
  ): Promise<void> {
    const base = this.#base;
    if (!base?.authToken || !chatMids.length) return;
    const [contacts, settings] = await Promise.all([
      base.talk
        .getContacts({ mids: chatMids })
        .catch(() => [] as LINETypes.Contact[]),
      base.talk
        .getNotificationSettings({
          request: { chatMids, syncReason: "INTERNAL" },
        })
        .catch(() => undefined),
    ]);
    const contactByMid = new Map(
      (contacts as LINETypes.Contact[]).map((c) => [c.mid, c] as const),
    );
    // Mids getContacts did not return (official accounts may be
    // absent there): resolve via getContactsV3 userType instead of
    // leaving isOfficial unknown forever.
    const missing = chatMids.filter((mid) => !contactByMid.has(mid));
    const fetchedByMid = missing.length
      ? await this.#fetchContacts(missing).catch(
          () => new Map<string, UserDto>(),
        )
      : new Map<string, UserDto>();
    const now = Date.now();
    for (const chatMid of chatMids) {
      const contact = contactByMid.get(chatMid);
      const mute =
        settings?.notificationSettingEntries?.[chatMid]?.notificationSetting
          ?.mute;
      if (!contact && !fetchedByMid.has(chatMid) && mute === undefined) continue;
      const prev = await db.getChat(chatMid);
      const baseRecord: ChatRecord = prev ?? {
        mid: chatMid,
        type: "user",
        name: "",
        unreadCount: 0,
        updatedAt: now,
      };
      let user: UserDto | undefined;
      if (contact) {
        user = contactToUserDto(contact, false);
      } else {
        user = fetchedByMid.get(chatMid);
      }
      if (user) {
        const existing = await db.getContact(chatMid);
        await db.putContact({
          ...user,
          isFriend: existing?.isFriend ?? false,
          updatedAt: now,
        });
      }
      const next: ChatRecord = {
        ...baseRecord,
        name: user
          ? chatDisplayName(chatMid, base.profile?.mid, user.displayName)
          : baseRecord.name,
        pictureUrl: user?.pictureUrl ?? baseRecord.pictureUrl,
        isOfficial: user?.isOfficial ?? baseRecord.isOfficial,
        pinned: contact
          ? (toNumber(contact.favoriteTime) ?? 0) > 0 || undefined
          : baseRecord.pinned,
        muted: mute === undefined ? baseRecord.muted : mute || undefined,
        updatedAt: now,
        detailFetchedAt: jitteredDetailFetchedAt(
          chatMid,
          now,
          CHAT_DETAIL_JITTER_MS,
        ),
      };
      await db.putChat(next);
      if (!prev || chatDetailChanged(prev, next)) {
        this.#emit({ type: "chat-updated", chatMid });
      }
    }
  }

  /**
   * Lazy single-contact refresh (name/picture, TTL 24h; design
   * 3.2). Background and deduped like the chat detail refresh.
   */
  #scheduleContactRefresh(mids: string[]): void {
    const pending = mids
      .map((mid) => `contact:${mid}`)
      .filter((key) => !this.#detailRefreshInFlight.has(key));
    if (!pending.length) return;
    for (const key of pending) this.#detailRefreshInFlight.add(key);
    void (async () => {
      try {
        const db = await this.#cacheDb();
        const stale: string[] = [];
        for (const key of pending) {
          const mid = key.slice("contact:".length);
          const contact = await db.getContact(mid);
          if (!contact || isStale(contact.updatedAt, CONTACT_TTL_MS)) {
            stale.push(mid);
          }
        }
        if (stale.length && this.#base?.authToken) {
          const fetched = await this.#fetchContacts(stale);
          const now = Date.now();
          for (const user of fetched.values()) {
            const existing = await db.getContact(user.mid);
            await db.putContact({
              ...user,
              isFriend: existing?.isFriend ?? user.isFriend,
              updatedAt: now,
            });
            const chat = await db.getChat(user.mid);
            if (chat?.type === "user") {
              await db.putChat({
                ...chat,
                name: chatDisplayName(
                  user.mid,
                  this.#base?.profile?.mid,
                  user.displayName,
                ),
                pictureUrl: user.pictureUrl ?? chat.pictureUrl,
                isOfficial: user.isOfficial ?? chat.isOfficial,
                updatedAt: now,
              });
              this.#emit({ type: "chat-updated", chatMid: user.mid });
            }
          }
        }
      } catch {
        // Best effort; the DB copy stays authoritative meanwhile.
      } finally {
        for (const key of pending) this.#detailRefreshInFlight.delete(key);
      }
    })();
  }

  /**
   * Room opened: TTL safety-net refresh for just this chat (detail
   * + stale member contacts), background and deduped; fresh records
   * fetch nothing. List display never calls this.
   */
  refreshChatOnOpen(chatMid: string): void {
    if (!chatMid) return;
    this.#scheduleChatDetailRefresh([chatMid]);
    void (async () => {
      try {
        const db = await this.#cacheDb();
        const memberMids = await db.getMembers(chatMid);
        if (!memberMids.length) return;
        const contacts = new Map(
          (await db.allContacts()).map((c) => [c.mid, c] as const),
        );
        this.#scheduleContactRefresh(
          memberMids.filter((mid) =>
            isStale(contacts.get(mid)?.updatedAt, CONTACT_TTL_MS),
          ),
        );
      } catch {
        // Best effort; the DB copy stays authoritative meanwhile.
      }
    })();
  }

  /**
   * Profile opened: TTL safety-net refresh for just this contact,
   * background and deduped; a fresh contact fetches nothing.
   */
  refreshContactOnOpen(mid: string): void {
    if (mid.startsWith("u")) this.#scheduleContactRefresh([mid]);
  }

  /**
   * Profile for one mid (friends.profilePopup; see LineBackend).
   * u… via the existing #fetchContacts chain (getContactsV3 ->
   * getContacts -- the same path that already resolves non-friend
   * group members and 1:1 peers), p… via #fetchSquareMembers
   * (getSquareMembers), v… via the bot resolver's direct-await
   * path. A fresh contacts record (24h TTL) is shown as-is
   * instead of refetching on every open; fetched profiles are
   * persisted like the other contact paths. isFriend comes from
   * the stored record, never from the fetch (which reports
   * isFriend:false); isSelf is added to the returned copy only.
   * A mid the server does not return (or returns nameless) throws
   * PROFILE_POPUP_NOT_FOUND so no popup opens.
   */
  async getProfileByMid(mid: string): Promise<UserDto> {
    this.#requireReady();
    const isUser = mid.startsWith("u");
    if (!isUser && !mid.startsWith("p") && !mid.startsWith("v")) {
      // The host rejects other prefixes before calling; keep the
      // backend contract total for direct callers.
      throw new Error("profilePopup: mid の形式が不正です");
    }
    if (isUser) {
      const profile = await this.getProfile();
      if (profile.mid === mid) {
        return { ...profile, isFriend: false, isSelf: true };
      }
    }
    // Account-verified DB for every kind, the bot resolver's
    // contacts reads included.
    const db = await this.#ensureDbReady();
    if (mid.startsWith("v")) return this.#squareBots.fetchBotProfile(mid);
    const existing = await db.getContact(mid);
    const markSelf = (user: UserDto): UserDto =>
      !isUser
        && [...this.#squareSync.selfMember.values()].includes(mid)
        ? { ...user, isSelf: true }
        : user;
    if (existing?.displayName && existing.displayName !== mid
      && !isStale(existing.updatedAt, CONTACT_TTL_MS)) {
      return markSelf(contactRecordToDto(existing));
    }
    const fetched = isUser
      ? (await this.#fetchContacts([mid])).get(mid)
      : (await this.#fetchSquareMembers([mid])).get(mid);
    const displayName = fetched?.displayName || existing?.displayName;
    if (!fetched || !displayName || displayName === mid) {
      throw new Error(
        PROFILE_POPUP_NOT_FOUND[isUser ? "user" : "squareMember"],
      );
    }
    const user: UserDto = {
      ...fetched,
      displayName,
      isFriend: isUser ? existing?.isFriend ?? false : false,
    };
    await db.putContact({ ...user, updatedAt: Date.now() });
    return markSelf(user);
  }

  /**
   * Resolve a LINE ID / user ticket to a user (Relation
   * findContactBySearchIdOrTicketV3, /RE4). The response is a
   * GetContactV3Response, mapped with contactV3ToUserDto like
   * getContactsV3. isFriend is reconciled from the contacts store
   * and the response friendDetail (user/bot detail present =
   * already a friend); isSelf marks the own mid. The resolved
   * profile is persisted like getProfileByMid's fetch (isFriend
   * never downgraded by the resolve). Resolving never adds.
   */
  async findUserBySearchIdOrTicket(
    query: { searchId: string } | { ticket: string },
  ): Promise<UserDto> {
    const base = this.#requireReady();
    const raw = await base.relation.findContactBySearchIdOrTicketV3(query);
    if (!raw.targetUserMid?.startsWith("u")) {
      throw new Error("ユーザーが見つかりませんでした");
    }
    const db = await this.#ensureDbReady();
    const existing = await db.getContact(raw.targetUserMid);
    const isFriend = Boolean(
      existing?.isFriend || raw.friendDetail?.user || raw.friendDetail?.bot,
    );
    const user: UserDto = {
      ...contactV3ToUserDto(raw, isFriend),
      displayName: raw.targetProfileDetail?.profileName
        || existing?.displayName || "",
      ...(raw.targetUserMid === base.profile?.mid ? { isSelf: true } : {}),
    };
    if (!user.isSelf) {
      const { isSelf: _self, ...record } = user;
      await db.putContact({ ...record, updatedAt: Date.now() });
    }
    return user;
  }

  /**
   * Add a u… user as a friend (Relation addFriendByMid).
   * Provenance maps to the official tracking metadata:
   * searchId -> type 3 (bySearchId, idSearch reference), ticket
   * -> type 4 (byUserTicket); without provenance the linejs
   * default tracking is used. On success the contact is
   * persisted with isFriend:true (the friend list is DB-backed,
   * so without this the new friend would not appear until a
   * full refetch) and the updated DTO returned.
   */
  async addFriend(
    mid: string,
    provenance?: AddFriendProvenance,
  ): Promise<UserDto> {
    const base = this.#requireReady();
    if (!mid.startsWith("u")) {
      throw new Error("友だち追加できるのは通常ユーザーのみです");
    }
    if (mid === base.profile?.mid) {
      throw new Error("自分自身は友だち追加できません");
    }
    await base.relation.addFriendByMid({
      mid,
      ...(provenance?.kind === "searchId"
        ? {
            reference: '{"screen":"friendAdd:idSearch","spec":"native"}',
            trackingMetaType: 3,
            trackingMetaHint: provenance.hint,
          }
        : provenance?.kind === "ticket"
          ? { trackingMetaType: 4, trackingMetaHint: provenance.hint }
          : {}),
    });
    const db = await this.#ensureDbReady();
    const existing = await db.getContact(mid);
    const fetched = existing?.displayName
      ? undefined
      : (await this.#fetchContacts([mid]).catch(() => new Map())).get(mid);
    const user: UserDto = {
      ...(fetched ?? (existing ? contactRecordToDto(existing) : { mid, displayName: "" })),
      mid,
      isFriend: true,
    };
    await db.putContact({ ...user, updatedAt: Date.now() });
    return user;
  }

  // -------------------------------------------------------------- friends ---

  /**
   * Friends from the contacts store, returned immediately. No TTL
   * refresh from list display: a stale contact refreshes when its
   * profile or 1:1 room is opened (refreshContactOnOpen).
   */
  async listFriends(): Promise<UserDto[]> {
    const db = await this.#ensureDbReady();
    const fetchedAt = await db.getMeta<number>("friendsFetchedAt");
    if (fetchedAt === undefined) {
      const friends = await this.#fetchFriends();
      await this.#persistFriends(db, friends);
      return friends;
    }
    return (await db.allContacts())
      .filter((c) => c.isFriend)
      .map(contactRecordToDto);
  }

  /** Full friend fetch (existing contact API chain, unchanged). */
  async #fetchFriends(): Promise<UserDto[]> {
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

  /**
   * Chat list from the DB, returned immediately (bootstrap first
   * when there is no DB). Detail fields (pin/mute/name/picture/
   * memberCount) are event-driven; the 24h TTL safety net runs
   * when a room is opened (refreshChatOnOpen), never from list
   * display. Hidden chats are excluded. Unread/last-message come
   * from event differential updates only.
   */
  async listChats(): Promise<ChatDto[]> {
    const db = await this.#ensureDbReady();
    const records = await db.allChats();
    // Official-account判定: records written before isOfficial
    // existed carry undefined (= unknown; known values are explicit
    // true/false) and the 24h TTL would leave the 公式アカウント
    // category empty until the room is opened. This is the one
    // list-display exception (category membership is display data,
    // unknown only on pre-isOfficial records): force one batched detail
    // refresh per such chat per session; the contacts store (which
    // may already know) fills the DTO immediately meanwhile.
    const unknownOfficial = records.filter(
      (chat) =>
        !chat.hidden && chat.type === "user" && chat.isOfficial === undefined
        && !this.#officialCheckAttempted.has(chat.mid),
    );
    let officialByMid: Map<string, boolean> | undefined;
    if (records.some((c) => c.type === "user" && c.isOfficial === undefined)) {
      officialByMid = new Map(
        (await db.allContacts())
          .filter((c) => c.isOfficial !== undefined)
          .map((c) => [c.mid, c.isOfficial!] as const),
      );
    }
    if (unknownOfficial.length) {
      for (const chat of unknownOfficial) {
        this.#officialCheckAttempted.add(chat.mid);
      }
      this.#scheduleChatDetailRefresh(
        unknownOfficial.map((chat) => chat.mid),
        { force: true },
      );
    }
    return records
      .filter((chat) => !chat.hidden)
      .map((chat) => {
        const dto = chatRecordToDto(chat);
        if (dto.isOfficial === undefined && officialByMid?.has(dto.mid)) {
          dto.isOfficial = officialByMid.get(dto.mid);
        }
        // Group cover fetched on cover-open (cover.ts cache) fills
        // the DTO; list display itself never fetches covers.
        const backgroundUrl = this.#coverApi?.peekGroupCover(dto.mid);
        if (backgroundUrl) dto.backgroundUrl = backgroundUrl;
        return dto;
      })
      .sort(compareChatsByUnread);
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

  /**
   * Members from the DB (members + contacts stores). A chat with no
   * stored members fetches that one chat singly (getChats) and
   * persists it; missing/stale contact names refresh lazily (24h).
   */
  async listChatMembers(chatMid: string): Promise<UserDto[]> {
    const base = this.#requireReady();
    const db = await this.#ensureDbReady();
    if (!chatMid.startsWith("c") && !chatMid.startsWith("r")) {
      // 1:1 chat: self + peer (peer mid == chatMid for user chats).
      const profile = base.profile ? profileToDto(base.profile) : await this.getProfile();
      const peer = await db.getContact(chatMid);
      if (!peer || isStale(peer.updatedAt, CONTACT_TTL_MS)) {
        this.#scheduleContactRefresh([chatMid]);
      }
      return [
        { ...profile, isFriend: false },
        peer
          ? contactRecordToDto(peer)
          : { mid: chatMid, displayName: chatMid, isFriend: false },
      ];
    }
    let memberMids = await db.getMembers(chatMid);
    if (!memberMids.length) {
      const { chats: rawChats } = await base.talk.getChats({
        chatMids: [chatMid],
        withInvitees: false,
        withMembers: true,
      });
      memberMids = Object.keys(rawChats?.[0]?.extra?.groupExtra?.memberMids ?? {});
      if (memberMids.length) await db.putMembers(chatMid, memberMids);
    }
    const contacts = new Map(
      (await db.allContacts()).map((c) => [c.mid, c] as const),
    );
    const missing = memberMids.filter((mid) => !contacts.has(mid));
    if (missing.length) {
      // Names for members who are not friends: one batched contact
      // fetch, persisted so the next open is DB-only.
      const fetched = await this.#fetchContacts(missing).catch(
        () => new Map<string, UserDto>(),
      );
      const now = Date.now();
      for (const user of fetched.values()) {
        const record: ContactRecord = { ...user, updatedAt: now };
        await db.putContact(record);
        contacts.set(user.mid, record);
      }
    }
    this.#scheduleContactRefresh(
      memberMids.filter((mid) =>
        isStale(contacts.get(mid)?.updatedAt, CONTACT_TTL_MS),
      ),
    );
    const selfMid = base.profile?.mid;
    return memberMids.map((mid) => {
      const contact = contacts.get(mid);
      if (contact) return contactRecordToDto(contact);
      return mid === selfMid && base.profile
        ? { ...profileToDto(base.profile), isFriend: false }
        : { mid, displayName: mid, isFriend: false };
    });
  }

  /**
   * Room history, DB first: the initial page comes from the
   * messages store when it reaches the chat's lastDeliveredMessageId
   * (and holds a full page or the complete history); only the
   * missing part is fetched with getPreviousMessagesV2WithRequest,
   * anchored at the DB lastDeliveredMessageId -- never
   * getMessageBoxes. Older pages (cursor) always fetch and persist.
   * A chat unknown to the DB (no lastDeliveredMessageId) opens via
   * getRecentMessagesV2, as before.
   */
  async listMessages(chatMid: string, cursor?: string): Promise<MessagePage> {
    const base = this.#requireReady();
    const db = await this.#ensureDbReady();
    const chat = await db.getChat(chatMid);
    const stored = await db.listMessages(chatMid, PAGE_SIZE);
    const storedDtos = stored.map((record) => record.dto);

    if (!cursor) {
      const newest = storedDtos.at(-1);
      const reachesTail =
        !chat?.lastDeliveredMessageId ||
        newest?.id === chat.lastDeliveredMessageId.messageId;
      if (
        storedDtos.length &&
        reachesTail &&
        (storedDtos.length >= PAGE_SIZE || chat?.historyComplete)
      ) {
        return {
          messages: storedDtos,
          nextCursor:
            storedDtos.length >= PAGE_SIZE && !chat?.historyComplete
              ? JSON.stringify({
                  d: String(storedDtos[0].createdAt),
                  m: storedDtos[0].id,
                })
              : undefined,
        };
      }
    }

    let endMessageId: { deliveredTime: bigint; messageId: bigint } | undefined;
    if (cursor) {
      const parsed = JSON.parse(cursor) as { d: string; m: string };
      endMessageId = { deliveredTime: BigInt(parsed.d), messageId: BigInt(parsed.m) };
    } else if (chat?.lastDeliveredMessageId) {
      endMessageId = {
        deliveredTime: BigInt(chat.lastDeliveredMessageId.deliveredTime),
        messageId: BigInt(chat.lastDeliveredMessageId.messageId),
      };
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

    const fetched = await Promise.all(
      (rawMessages ?? []).map(async (raw) => ({
        dto: await this.#toDto(chatMid, raw),
        raw,
      })),
    );
    await db.putMessages(fetched);
    if (!cursor && fetched.length < PAGE_SIZE && chat) {
      await db.updateChat(chatMid, (record) => ({
        ...record,
        historyComplete: true,
      }));
    }

    if (cursor) {
      const dtos = fetched
        .map((f) => f.dto)
        .sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id));
      const oldest = dtos[0];
      return {
        messages: dtos,
        nextCursor:
          dtos.length >= PAGE_SIZE && oldest
            ? JSON.stringify({ d: String(oldest.createdAt), m: oldest.id })
            : undefined,
      };
    }
    // Initial page: merge DB + fetched (fetched wins per id, except
    // a stored unsent flag/body, which history refetch must not undo).
    const byId = new Map<string, MessageDto>();
    for (const dto of storedDtos) byId.set(dto.id, dto);
    for (const { dto } of fetched) {
      byId.set(dto.id, mergeRetainedUnsent(byId.get(dto.id), dto));
    }
    const dtos = [...byId.values()]
      .sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id))
      .slice(-PAGE_SIZE);
    const oldest = dtos[0];
    return {
      messages: dtos,
      nextCursor:
        dtos.length >= PAGE_SIZE && fetched.length >= PAGE_SIZE && oldest
          ? JSON.stringify({ d: String(oldest.createdAt), m: oldest.id })
          : undefined,
    };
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

  /**
   * Combination sticker send (APK form): contentType=STICKER,
   * contentMetadata={CSSTKID: created id} only -- no
   * STKID/STKPKGID/STKVER (that normal-sticker form is wrong for
   * arranged stickers).
   */
  async sendCombinationSticker(
    chatMid: string,
    combinationId: string,
    options?: { replyToId?: string; imageUrl?: string },
  ): Promise<MessageDto> {
    const base = this.#requireReady();
    if (!combinationId) throw new Error("複合スタンプIDが空です");
    const contentMetadata = { CSSTKID: combinationId };
    let raw: LINETypes.Message;
    if (isSquareChatMid(chatMid)) {
      const res = await base.square.sendMessage({
        squareChatMid: chatMid,
        contentType: "STICKER",
        contentMetadata,
        relatedMessageId: options?.replyToId,
      });
      const created = res.createdSquareMessage?.message;
      if (!created) throw new Error("スタンプ送信の応答にメッセージが含まれていません");
      raw = created;
    } else {
      raw = await base.talk.sendMessage({
        to: chatMid,
        contentType: "STICKER",
        contentMetadata,
        relatedMessageId: options?.replyToId,
      });
    }
    // The server echo may drop contentMetadata; keep CSSTKID so
    // the DTO (and its DB copy) stays a combination sticker.
    const dto = await this.#sentToDto(
      chatMid,
      { ...raw, contentMetadata: { CSSTKID: combinationId, ...raw.contentMetadata } },
      { replyToId: options?.replyToId },
    );
    dto.sticker = {
      packageId: "",
      stickerId: "",
      imageUrl: options?.imageUrl ?? dto.sticker?.imageUrl ?? "",
      combinationId,
    };
    const db = await this.#cacheDb();
    await db.updateMessage(dto).catch(() => {});
    return dto;
  }

  // ------------------------------------------- talk invitation / leaving --
  // PROFILE-SQUARE-ADMIN.md §7. c… groups use the Chat RPCs, r…
  // rooms the legacy Room RPCs (inviteIntoRoom / leaveRoom); the
  // mid prefix decides. reqSeq is always attached (the linejs
  // inviteIntoChat wrapper omits it, so it is set here via the
  // same wrapper shape -- see inviteIntoChat below).

  async inviteIntoChat(chatMid: string, mids: string[]): Promise<void> {
    const base = this.#requireReady();
    if (!mids.length) return;
    if (chatMid.startsWith("r")) {
      await base.talk.inviteIntoRoom({
        reqSeq: await base.getReqseq(),
        roomId: chatMid,
        contactIds: mids,
      });
    } else {
      // linejs' inviteIntoChat wrapper builds the request without
      // reqSeq (InviteIntoChatRequest fid1) and drops unknown
      // options, so reqSeq currently does not reach the wire;
      // it is passed anyway so a wrapper that forwards it picks
      // it up without an app change. Server acceptance of the
      // missing reqSeq is unverified (§7.6).
      await base.talk.inviteIntoChat({
        chatMid,
        targetUserMids: mids,
        reqSeq: await base.getReqseq(),
      } as { chatMid: string; targetUserMids: string[] });
    }
    const db = await this.#ensureDbReady();
    await db.addInvitees(chatMid, mids);
    await this.#syncChatInvitees(db, chatMid);
    this.#emit({ type: "chat-updated", chatMid });
  }

  async cancelChatInvitation(chatMid: string, mids: string[]): Promise<void> {
    const base = this.#requireReady();
    if (!mids.length) return;
    await base.talk.cancelChatInvitation({
      request: { reqSeq: await base.getReqseq(), chatMid, targetUserMids: mids },
    });
    const db = await this.#ensureDbReady();
    await db.removeMembers(chatMid, mids);
    await this.#syncChatInvitees(db, chatMid);
    this.#emit({ type: "chat-updated", chatMid });
  }

  async acceptChatInvitation(chatMid: string): Promise<void> {
    const base = this.#requireReady();
    await base.talk.acceptChatInvitation({
      request: { reqSeq: await base.getReqseq(), chatMid },
    });
    const db = await this.#ensureDbReady();
    const selfMid = base.profile?.mid;
    if (selfMid) {
      await db.addMember(chatMid, selfMid);
      await this.#syncChatInvitees(db, chatMid);
    }
    // Name/picture/memberCount of the joined chat arrive via the
    // detail refresh (the record may not exist locally yet).
    this.#scheduleChatDetailRefresh([chatMid], { force: true });
    this.#emit({ type: "chat-updated", chatMid });
  }

  async rejectChatInvitation(chatMid: string): Promise<void> {
    const base = this.#requireReady();
    await base.talk.rejectChatInvitation({
      request: { reqSeq: await base.getReqseq(), chatMid },
    });
    const db = await this.#ensureDbReady();
    await db.deleteChatAndMembers(chatMid);
    this.#emit({ type: "chat-updated", chatMid });
  }

  async deleteSelfFromChat(chatMid: string): Promise<void> {
    const base = this.#requireReady();
    if (chatMid.startsWith("r")) {
      await base.talk.leaveRoom({
        reqSeq: await base.getReqseq(),
        roomId: chatMid,
      });
    } else {
      // lastSeen/lastMessage fields (fid 3-6) are read-position
      // hand-off; omitted (server acceptance unverified, §7.2).
      await base.talk.deleteSelfFromChat({
        request: { reqSeq: await base.getReqseq(), chatMid },
      });
    }
    const db = await this.#ensureDbReady();
    await db.deleteChatAndMembers(chatMid);
    this.#emit({ type: "chat-updated", chatMid });
  }

  async deleteOtherFromChat(chatMid: string, mids: string[]): Promise<void> {
    const base = this.#requireReady();
    if (!mids.length) return;
    await base.talk.deleteOtherFromChat({
      request: { reqSeq: await base.getReqseq(), chatMid, targetUserMids: mids },
    });
    const db = await this.#ensureDbReady();
    let removed = 0;
    for (const mid of mids) {
      if (await db.hasMember(chatMid, mid)) removed++;
    }
    await db.removeMembers(chatMid, mids);
    if (removed) await this.#adjustMemberCount(db, chatMid, -removed);
    await this.#syncChatInvitees(db, chatMid);
    for (const mid of mids) {
      this.#emit({ type: "member", chatMid, mid, joined: false });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }

  /**
   * Current invitation ticket: no dedicated RPC (§7.2) -- read
   * from the chat's groupExtra.invitationTicket, DB copy first,
   * then one getChats(withInvitees) fetch.
   */
  async getChatInvitationTicket(chatMid: string): Promise<string | null> {
    const base = this.#requireReady();
    const db = await this.#ensureDbReady();
    const stored = await db.getChat(chatMid);
    if (stored?.invitationTicket) return stored.invitationTicket;
    const { chats } = await base.talk.getChats({
      chatMids: [chatMid],
      withInvitees: true,
      withMembers: true,
    });
    const raw = chats?.[0];
    if (!raw) return null;
    const dto = chatToDto(raw);
    if (dto.inviteeMids) await db.putInvitees(chatMid, dto.inviteeMids);
    await db.updateChat(chatMid, (chat) => ({
      ...chat,
      inviteeMids: dto.inviteeMids ?? chat.inviteeMids,
      invitationTicket: dto.invitationTicket,
      updatedAt: Date.now(),
    }));
    return dto.invitationTicket ?? null;
  }

  async reissueChatTicket(chatMid: string): Promise<string> {
    const base = this.#requireReady();
    const res = await base.talk.reissueChatTicket({
      request: { reqSeq: await base.getReqseq(), groupMid: chatMid },
    });
    const ticketId = res.ticketId;
    if (!ticketId) throw new Error("招待チケットの再発行に失敗しました");
    const db = await this.#ensureDbReady();
    await db.updateChat(chatMid, (chat) => ({
      ...chat,
      invitationTicket: ticketId,
      updatedAt: Date.now(),
    }));
    this.#emit({ type: "chat-updated", chatMid });
    return ticketId;
  }

  async generateUserTicket(): Promise<UserTicketDto> {
    const base = this.#requireReady();
    // Fixed expirationTime/maxUseCount = 999999/999999 (the linejs
    // example values). UNVERIFIED against the real server: the unit of
    // expirationTime (epoch-ms absolute vs relative duration; 999999 is
    // ~16 min as ms, ~11.5 days as seconds), maxUseCount limits and
    // 0/negative semantics, whether reissue invalidates the old ticket,
    // and whether Ticket.id embeds into https://line.me/ti/p/<id> as-is
    // (tag suffix / /R/ti/p/ form unconfirmed) are all unknown. The
    // returned Ticket fields are surfaced as-is for the UI to display.
    let res;
    try {
      res = await base.talk.generateUserTicket({
        expirationTime: 999999,
        maxUseCount: 999999,
      });
    } catch (e) {
      const reason = thriftReason(e);
      if (reason) throw new Error(reason);
      throw e;
    }
    if (!res?.id) throw new Error("自分のQRコード（ticket）の発行に失敗しました");
    const expirationTime = res.expirationTime != null
      ? Number(res.expirationTime)
      : undefined;
    return {
      ticketId: res.id,
      expirationTime: expirationTime != null && Number.isFinite(expirationTime)
        ? expirationTime
        : undefined,
      maxUseCount: typeof res.maxUseCount === "number" ? res.maxUseCount : undefined,
    };
  }

  async findChatByTicket(ticket: string): Promise<ChatDto | null> {
    const base = this.#requireReady();
    if (!ticket) return null;
    try {
      const res = await base.talk.findChatByTicket({
        request: { ticketId: ticket },
      });
      if (!res.chat?.chatMid) return null;
      return chatToDto(res.chat);
    } catch (e) {
      // TalkException: its reason is the user-facing text (e.g. the
      // age-verification requirement) — show it verbatim. Only a
      // reason-less failure collapses to null (not found).
      const reason = thriftReason(e);
      if (reason) throw new Error(reason);
      return null;
    }
  }

  async acceptChatInvitationByTicket(
    chatMid: string,
    ticket: string,
  ): Promise<void> {
    const base = this.#requireReady();
    await base.talk.acceptChatInvitationByTicket({
      request: { reqSeq: await base.getReqseq(), chatMid, ticketId: ticket },
    });
    const db = await this.#ensureDbReady();
    const selfMid = base.profile?.mid;
    if (selfMid) await db.addMember(chatMid, selfMid);
    this.#scheduleChatDetailRefresh([chatMid], { force: true });
    this.#emit({ type: "chat-updated", chatMid });
  }

  /** Mirror the members-store invitee rows onto the chat record. */
  async #syncChatInvitees(db: CacheDb, chatMid: string): Promise<void> {
    const inviteeMids = await db.getInvitees(chatMid);
    await db.updateChat(chatMid, (chat) => ({
      ...chat,
      inviteeMids: inviteeMids.length ? inviteeMids : undefined,
      updatedAt: Date.now(),
    }));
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
    // Persist as the chat's last message (own send: unread does not
    // move). The echo event then finds the message already stored
    // and is suppressed as an idempotent replay.
    const db = await this.#cacheDb();
    await db.applyMessageEvent(dto, raw, {
      selfMid: self,
      square: isSquareChatMid(chatMid),
      squareMid: this.#squareSync.chats.get(chatMid)?.squareMid,
    });
    if (isSquareChatMid(chatMid)) {
      const chat = this.#squareSync.chats.get(chatMid);
      if (chat) {
        Object.assign(chat, updateChatWithMessage(chat, dto));
        void this.#persistSquareSync().catch(() => {});
      }
    }
    return dto;
  }

  async markRead(chatMid: string, messageId: string): Promise<void> {
    const base = this.#requireReady();
    if (isSquareChatMid(chatMid)) {
      await base.square.markAsRead({ request: { squareChatMid: chatMid, messageId } });
      await this.#noteOwnRead(chatMid, messageId, true);
      void this.#persistSquareSync().catch(() => {});
      return;
    }
    await base.talk.sendChatChecked({
      chatMid,
      lastMessageId: messageId,
      seq: await base.getReqseq(),
    });
    await this.#noteOwnRead(chatMid, messageId);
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
          ? { mid: self, reaction: "", atMillis: Date.now(), paid: {
              ...paid,
              imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${paid.productId}/android/${paid.emojiId}.png`,
            } }
          : { mid: self, reaction: reaction as string, atMillis: Date.now() }],
      };
      this.#dtoCache.set(key, updated);
      const db = await this.#cacheDb();
      await db.updateMessage(updated);
      const stateChat = this.#squareSync.chats.get(chatMid);
      if (stateChat?.lastMessage?.id === updated.id) {
        stateChat.lastMessage = updated;
      }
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
    // Send-content summary for error tracing (no secrets: package /
    // sticker ids and layout geometry only).
    const summary = JSON.stringify({
      canvas: [370, 320],
      stickers: layouts.map((l) => ({
        packageId: l.packageId, stickerId: l.stickerId,
        x: l.x, y: l.y, width: l.width, height: l.height,
        rotation: l.rotation,
      })),
    });
    let res;
    try {
      res = await shop.createCombinationSticker({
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
    } catch (e) {
      console.error("[combination] createCombinationSticker failed", summary, e);
      throw new Error(
        `複合スタンプの作成に失敗しました: ${e instanceof Error ? e.message : String(e)} / 送信内容 ${summary}`,
      );
    }
    if (!res.id) {
      console.error("[combination] createCombinationSticker: no id", summary, res);
      throw new Error(`複合スタンプの作成に失敗しました（idなし） / 送信内容 ${summary}`);
    }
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
      // Unsend only flips the flag: the body stays in the DTO/DB
      // (rendering hides it; renderMessage hooks receive it).
      const updated: MessageDto = { ...cached, unsent: true };
      this.#dtoCache.set(key, updated);
      const db = await this.#cacheDb();
      await db.updateMessage(updated);
      const stateChat = this.#squareSync.chats.get(chatMid);
      if (stateChat?.lastMessage?.id === updated.id) {
        stateChat.lastMessage = updated;
      }
      this.#emit({ type: "message-updated", message: updated });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }

  // ---------------------------------------------------------- announcements ---
  // Talk: getChatRoomAnnouncements / createChatRoomAnnouncement /
  // removeChatRoomAnnouncement (chatRoomMid = group/room mid).
  // Square: getSquareChatAnnouncements / createSquareChatAnnouncement
  // (linejs wrapper) / deleteSquareChatAnnouncement.
  // Wire shapes from line-26.18.2.thrift; real-server behavior
  // (incl. Talk contents.displayFields) is unverified.

  async listAnnouncements(
    chatMid: string,
    square?: boolean,
  ): Promise<AnnouncementDto[]> {
    const base = this.#requireReady();
    if (square ?? isSquareChatMid(chatMid)) {
      const res = await base.square.getSquareChatAnnouncements({
        getSquareChatAnnouncementsRequest: { squareChatMid: chatMid },
      });
      return (res.announcements ?? []).map(squareChatAnnouncementToDto);
    }
    const res = await base.talk.getChatRoomAnnouncements({
      chatRoomMid: chatMid,
    });
    return (res ?? []).map(chatRoomAnnouncementToDto);
  }

  async createAnnouncement(
    chatMid: string,
    message: MessageDto,
    square?: boolean,
  ): Promise<AnnouncementDto> {
    const base = this.#requireReady();
    const text = message.text?.trim() ? message.text : "";
    if (!text) throw new Error("テキストメッセージのみアナウンスできます");
    const isSquare = square ?? isSquareChatMid(chatMid);
    let dto: AnnouncementDto;
    if (isSquare) {
      // senderSquareMemberMid is the announced message's sender.
      // Own messages carry the profile mid in the DTO
      // (#normalizeSquareSender), so map it back to the
      // squareMemberMid; other senders already carry theirs.
      let senderMid = message.fromMid;
      if (senderMid === base.profile?.mid) {
        let squareMid = this.#squareSync.chats.get(chatMid)?.squareMid;
        if (!squareMid) {
          const res = await base.square.getSquareChat({
            squareChatMid: chatMid,
          });
          squareMid = res.squareChat?.squareMid;
        }
        if (!squareMid) {
          throw new Error("オープンチャットが見つかりません");
        }
        senderMid = await this.#ownSquareMemberMid(squareMid);
      }
      const res = await base.square.createSquareChatAnnouncement({
        squareChatMid: chatMid,
        senderMid,
        messageId: message.id,
        text,
        createdAt: message.createdAt,
      });
      dto = res.announcement
        ? squareChatAnnouncementToDto(res.announcement)
        : {
            seq: "",
            text,
            creatorMid: senderMid,
            createdAt: message.createdAt,
            messageId: message.id,
          };
    } else {
      // type 0 = MESSAGE (Pb1_X2). contents is text-only: the
      // thrift struct's displayFields/link/thumbnail/contentMetadata
      // are all optional on the wire, and no measured value for
      // displayFields exists yet, so none is invented here.
      const res = await base.talk.createChatRoomAnnouncement({
        reqSeq: await base.getReqseq(),
        chatRoomMid: chatMid,
        type: 0,
        contents: { text },
      });
      dto = res
        ? chatRoomAnnouncementToDto(res)
        : { seq: "", text, creatorMid: base.profile?.mid, createdAt: Date.now() };
    }
    this.#emit({ type: "announcements", chatMid, square: isSquare });
    return dto;
  }

  async deleteAnnouncement(
    chatMid: string,
    seq: string,
    square?: boolean,
  ): Promise<void> {
    const base = this.#requireReady();
    const isSquare = square ?? isSquareChatMid(chatMid);
    if (isSquare) {
      await base.square.deleteSquareChatAnnouncement({
        deleteSquareChatAnnouncementRequest: {
          squareChatMid: chatMid,
          announcementSeq: BigInt(seq),
        },
      });
    } else {
      await base.talk.removeChatRoomAnnouncement({
        reqSeq: await base.getReqseq(),
        chatRoomMid: chatMid,
        announcementSeq: BigInt(seq),
      });
    }
    this.#emit({ type: "announcements", chatMid, square: isSquare });
  }

  // --------------------------------------------------------------- squares ---

  /**
   * Squares from the DB, returned immediately when a syncToken is
   * stored; the differential fetchMyEvents runs in the background
   * and emits chat-updated when it lands. Token-less bootstrap
   * (full fetchMyEvents) runs only when the DB has no Square state.
   */
  async listSquares(): Promise<SquareDto[]> {
    this.#requireReady();
    const db = await this.#ensureDbReady();
    const token = await db.getMeta<string>("squareSyncToken");
    if (token) {
      this.#scheduleSquareDiff();
      return (await db.allSquares()).map(squareRecordToDto);
    }
    await this.#ensureSquareSync();
    await this.#backfillSquareIcons();
    return (await db.allSquares()).map(squareRecordToDto);
  }

  async listSquareChats(): Promise<SquareChatDto[]> {
    this.#requireReady();
    const db = await this.#ensureDbReady();
    const token = await db.getMeta<string>("squareSyncToken");
    if (!token) {
      await this.#ensureSquareSync();
      await this.#backfillSquareIcons();
    } else {
      this.#scheduleSquareDiff();
    }
    const localPins = new Set(
      await db.getMeta<string[]>("localPinnedSquareChats") ?? [],
    );
    const out = (await db.allSquareChats()).map((record) => ({
      ...squareChatRecordToDto(record),
      pinned: localPins.has(record.mid) || undefined,
    }));
    out.sort(compareSquareChats);
    return out;
  }

  /**
   * Pin/unpin a talk chat: server favorite state (APK form).
   * Group/room go through updateChat FAVORITE_TIMESTAMP with
   * favoriteTimestamp 1/0; 1:1 through updateContactSetting
   * CONTACT_SETTING_FAVORITE true/false. The UPDATE_CHAT /
   * UPDATE_CONTACT echo re-syncs detail; DB is updated immediately
   * so the list re-sorts without waiting for the event.
   */
  async setChatPinned(chatMid: string, pinned: boolean): Promise<void> {
    const base = this.#requireReady();
    const db = await this.#ensureDbReady();
    const chat = await db.getChat(chatMid);
    if (chat?.type === "user" || (!chat && chatMid.startsWith("u"))) {
      await base.talk.updateContactSetting({
        reqSeq: await base.getReqseq(),
        mid: chatMid,
        flag: "CONTACT_SETTING_FAVORITE",
        value: pinned ? "true" : "false",
      });
    } else {
      await base.talk.updateChat({
        request: {
          reqSeq: await base.getReqseq(),
          chat: { chatMid, favoriteTimestamp: pinned ? 1 : 0 },
          updatedAttribute: "FAVORITE_TIMESTAMP",
        },
      });
    }
    if (chat) {
      await db.putChat({
        ...chat,
        pinned: pinned || undefined,
        updatedAt: Date.now(),
      });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }

  /**
   * Pin/unpin an open chat: local only (SquareChat has no server
   * pin concept), persisted in DB meta so it survives reload.
   */
  async renameChat(chatMid: string, name: string): Promise<void> {
    const base = this.#requireReady();
    const trimmed = name.trim();
    if (!trimmed) throw new Error("グループ名を入力してください");
    await base.talk.updateChat({
      request: {
        reqSeq: await base.getReqseq(),
        chat: { chatMid, chatName: trimmed },
        updatedAttribute: "NAME",
      },
    }).catch(throwThriftReason);
    const db = await this.#ensureDbReady();
    const chat = await db.getChat(chatMid);
    if (chat) {
      await db.putChat({ ...chat, name: trimmed, updatedAt: Date.now() });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }

  async setSquareChatPinned(
    squareChatMid: string,
    pinned: boolean,
  ): Promise<void> {
    const db = await this.#ensureDbReady();
    const pins = new Set(
      await db.getMeta<string[]>("localPinnedSquareChats") ?? [],
    );
    if (pinned) pins.add(squareChatMid);
    else pins.delete(squareChatMid);
    await db.setMeta("localPinnedSquareChats", [...pins]);
    const chat = this.#squareSync.chats.get(squareChatMid);
    if (chat) chat.pinned = pinned || undefined;
    this.#emit({ type: "chat-updated", chatMid: squareChatMid });
  }

  /** Background differential Square sync, once per session. */
  #scheduleSquareDiff(): void {
    if (this.#squareDiffDone || this.#squareSyncInFlight) return;
    this.#squareDiffDone = true;
    void this.#ensureSquareSync()
      .then(async () => {
        await this.#backfillSquareIcons();
        // Lists already returned the DB copy; nudge a reload so the
        // differential result (and any icons) shows.
        for (const chat of this.#squareSync.chats.values()) {
          this.#emit({ type: "chat-updated", chatMid: chat.mid });
        }
      })
      .catch(() => {
        this.#squareDiffDone = false;
      });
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
      if (changed && generation === this.#generation) {
        await this.#persistSquareSync().catch(() => {});
      }
    })();
    this.#squareIconBackfillInFlight = run.finally(() => {
      if (this.#squareIconBackfillInFlight === run) this.#squareIconBackfillInFlight = null;
    });
    return this.#squareIconBackfillInFlight;
  }

  /**
   * Persist the folding state into the cache DB: squares /
   * squareChats records (merging DB-only fields: lastSyncToken,
   * readUp, memberCount, historyComplete) plus meta.squareSyncToken
   * and meta.squareSelfMember. Records for Squares/chats no longer
   * joined are deleted.
   */
  #persistSquareSync(): Promise<void> {
    const run = this.#squarePersistQueue.then(async () => {
      if (!this.#squareSyncLoaded && !this.#squareSync.bootstrapped) return;
      const db = await this.#cacheDb();
      const now = Date.now();
      const existingSquares = new Map(
        (await db.allSquares()).map((r) => [r.mid, r] as const),
      );
      for (const sq of this.#squareSync.squares.values()) {
        await db.putSquare({
          ...existingSquares.get(sq.mid),
          ...sq,
          iconBackfillAttempted:
            this.#squareSync.iconBackfillAttempted.has(sq.mid) || undefined,
          updatedAt: now,
        } satisfies SquareRecord);
        existingSquares.delete(sq.mid);
      }
      for (const mid of existingSquares.keys()) await db.deleteSquare(mid);

      const existingChats = new Map(
        (await db.allSquareChats()).map((r) => [r.mid, r] as const),
      );
      for (const chat of this.#squareSync.chats.values()) {
        const prev = existingChats.get(chat.mid);
        await db.putSquareChat({
          ...prev,
          ...chat,
          memberCount: chat.memberCount ?? prev?.memberCount,
          lastSyncToken: prev?.lastSyncToken,
          readUp: prev?.readUp,
          historyComplete: prev?.historyComplete,
          historyAnchor: prev?.historyAnchor,
          iconBackfillAttempted:
            this.#squareSync.iconBackfillAttempted.has(chat.mid) || undefined,
          updatedAt: now,
        } satisfies SquareChatRecord);
        existingChats.delete(chat.mid);
      }
      for (const mid of existingChats.keys()) await db.deleteSquareChat(mid);

      if (this.#squareSync.syncToken) {
        await db.setMeta("squareSyncToken", this.#squareSync.syncToken);
      }
      await db.setMeta(
        "squareSelfMember",
        [...this.#squareSync.selfMember.entries()],
      );
    });
    this.#squarePersistQueue = run.catch(() => {});
    return run;
  }

  /**
   * Load the folding state from the cache DB. Pre-DB state persisted
   * in the KV store (squareSync:<mid>) is migrated once into the DB
   * and the KV entry removed, so storage export stays KV-only
   * without carrying rebuildable Square state.
   */
  async #loadSquareSync(db: CacheDb, ownerMid: string): Promise<void> {
    if (this.#squareSyncLoaded && this.#squareSyncOwnerMid === ownerMid) return;
    this.#squareSyncOwnerMid = ownerMid;
    const [squares, chats, token, selfMember] = await Promise.all([
      db.allSquares(),
      db.allSquareChats(),
      db.getMeta<string>("squareSyncToken"),
      db.getMeta<[string, string][]>("squareSelfMember"),
    ]);
    if (token || squares.length || chats.length) {
      this.#squareSync = squareSyncStateFromRecords({
        squares,
        chats,
        selfMember: Array.isArray(selfMember) ? selfMember : [],
        syncToken: token,
      });
    } else {
      const legacy = restoreSquareSync(
        await this.#storage.get(`squareSync:${ownerMid}`).catch(() => undefined),
      );
      if (legacy?.syncToken) {
        this.#squareSync = legacy;
        this.#squareSyncLoaded = true;
        await this.#persistSquareSync().catch(() => {});
        await this.#storage.delete(`squareSync:${ownerMid}`).catch(() => {});
        return;
      }
      this.#squareSync = createSquareSyncState();
    }
    this.#squareSyncLoaded = true;
  }

  /**
   * Bootstrap (or resume) the fetchMyEvents Square sync.
   * Token-less fetchMyEvents returns create events for everything
   * joined and runs only when the DB has no syncToken; a stored
   * token resumes differentially. Events folded here are not
   * emitted as new messages -- the poll loop emits from then on --
   * but their messages are stored so a later replay is idempotent.
   */
  #ensureSquareSync(): Promise<void> {
    if (this.#squareSyncInFlight) return this.#squareSyncInFlight;
    const base = this.#requireReady();
    const generation = this.#generation;
    const run = (async () => {
      const db = await this.#ensureDbReady();
      const ownerMid = base.profile?.mid ?? "";
      await this.#loadSquareSync(db, ownerMid);
      if (this.#squareSync.syncToken) {
        try {
          await this.#drainSquareEvents(base, generation, false);
          this.#squareSync.bootstrapped = true;
          await this.#persistSquareSync();
          this.#squareDiffDone = true;
          return;
        } catch (error) {
          // Cursor too old/invalid to catch up differentially:
          // rebuild condition (design 3.2-4). Discard Square state
          // and re-bootstrap token-less; logged explicitly.
          logEvent("info", "db", "square syncToken unusable; rebuilding", {
            error: errorMessage(error),
          });
          this.#squareSync = createSquareSyncState();
          this.#squareSyncLoaded = true;
          await db.deleteMeta("squareSyncToken");
        }
      }
      await this.#drainSquareEvents(base, generation, false);
      this.#squareSync.bootstrapped = true;
      await this.#persistSquareSync();
      this.#squareDiffDone = true;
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
    this.#squareDrainInFlight++;
    try {
      await this.#drainSquareEventsInner(base, generation, emit);
    } finally {
      this.#squareDrainInFlight--;
    }
  }

  async #drainSquareEventsInner(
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
        if (emit) {
          await this.#onSquareEvent(event);
        } else {
          applySquareEvent(this.#squareSync, event);
          // Detail payloads (memberCount / mute / rename) fold the
          // same way; icon-change (31) fetches are live-only, a
          // replayed 31 is superseded by the following update (12).
          applySquareDetailEvent(this.#squareSync, event);
          // Bot membership/profile side of the fold (AddBot name is
          // saved immediately; icon fetch runs in the background).
          const botEvent = squareBotEventOf(event);
          if (botEvent) {
            await this.#squareBots.applyBotEvent(botEvent).catch(() => {});
          }
          const raw = squareEventMessage(event);
          if (raw) {
            const chatMid =
              event.payload?.receiveMessage?.squareChatMid ??
              event.payload?.sendMessage?.squareChatMid ??
              event.payload?.notificationMessage?.squareChatMid ??
              raw.to;
            if (chatMid) {
              const db = await this.#cacheDb();
              await db.putMessage(
                messageToDto(raw, {
                  chatMid,
                  e2eeState: "plain",
                  unsent: isUnsentSquareState(
                    squareEventSquareMessage(event)?.state,
                  ),
                }),
                raw,
              );
              if (raw.from && isBotMid(raw.from)) {
                await this.#squareBots
                  .noteBotSender(chatMid, raw.from)
                  .catch(() => {});
              }
            }
          }
        }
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
  /**
   * Owned sticker/emoji packages from the stickerPackages store
   * when present (background refresh for the next call); fetched
   * and persisted on first use.
   */
  async listStickerPackages(): Promise<StickerPackageDto[]> {
    this.#requireReady();
    const db = await this.#ensureDbReady();
    const stored = await db.allStickerPackages();
    const persist = async (packages: StickerPackageDto[]) => {
      if (!packages.length) return;
      const now = Date.now();
      await db.putStickerPackages(
        packages.map((pkg, orderNum) => ({ ...pkg, orderNum, updatedAt: now })),
      );
    };
    if (stored.length) {
      void this.#fetchStickerPackages().then(persist).catch(() => {});
      return stored.map(({ orderNum: _o, updatedAt: _u, ...dto }) => dto);
    }
    const packages = await this.#fetchStickerPackages();
    await persist(packages);
    return packages;
  }

  async #fetchStickerPackages(): Promise<StickerPackageDto[]> {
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

  /**
   * SquareChat members from the DB (members + contacts stores),
   * returned immediately with a background refresh; fetched and
   * persisted on first use. Also records memberCount on the
   * squareChats record. Known Square bots (v… in the members store,
   * learned from AddBot events / bot senders) are synthesized into
   * the list resolved via contacts -- getSquareChatMembers never
   * returns them -- and their profiles refresh in the background.
   * memberCount counts SquareMembers only (whether the server
   * counts bots is unconfirmed, so the display stays as before).
   */
  async listSquareMembers(squareChatMid: string): Promise<UserDto[]> {
    const base = this.#requireReady();
    const db = await this.#ensureDbReady();
    const fetchAndPersist = (): Promise<{ list: UserDto[]; changed: boolean }> => {
      const running = this.#squareMembersInFlight.get(squareChatMid);
      if (running) return running;
      const run = (async () => {
        const res = await continueRequest({
          handler: (arg: { squareChatMid: string; limit: number; continuationToken?: string }) =>
            base.square.getSquareChatMembers(arg),
          arg: { squareChatMid, limit: 100 },
        });
        const members: UserDto[] = (res.squareChatMembers ?? []).map(squareMemberToUserDto);
        const now = Date.now();
        const existingMids = await db.getMembers(squareChatMid);
        const contacts = new Map(
          (await db.allContacts()).map((c) => [c.mid, c] as const),
        );
        // putMembers replaces the list; bots are not in the fetch
        // result, so merge their known mids back in or the refresh
        // would wipe bot membership on every room open.
        const mergedMids = mergeMemberMidsForPersist(
          members.map((m) => m.mid),
          existingMids,
        );
        const changed =
          mergedMids.length !== existingMids.length ||
          mergedMids.some((mid) => !existingMids.includes(mid)) ||
          members.some((member) => {
            const prev = contacts.get(member.mid);
            return !prev ||
              prev.displayName !== member.displayName ||
              prev.pictureUrl !== member.pictureUrl;
          });
        await db.putMembers(squareChatMid, mergedMids);
        for (const member of members) {
          const record: ContactRecord = { ...member, updatedAt: now };
          await db.putContact(record);
          contacts.set(member.mid, record);
        }
        const memberCount = members.filter((m) => !isBotMid(m.mid)).length;
        await db.updateSquareChat(squareChatMid, (record) => ({
          ...record,
          memberCount,
          updatedAt: now,
        }));
        const chat = this.#squareSync.chats.get(squareChatMid);
        if (chat) chat.memberCount = memberCount;
        this.#squareMembersFetchedAt.set(squareChatMid, now);
        await db.setMeta(`squareMembersFetchedAt:${squareChatMid}`, now);
        return { list: synthesizeSquareMembers(mergedMids, contacts), changed };
      })();
      this.#squareMembersInFlight.set(squareChatMid, run);
      void run
        .catch(() => {})
        .finally(() => {
          if (this.#squareMembersInFlight.get(squareChatMid) === run) {
            this.#squareMembersInFlight.delete(squareChatMid);
          }
        });
      return run;
    };
    const memberMids = await db.getMembers(squareChatMid);
    if (memberMids.length) {
      // Room-open TTL refresh: fetch only when a member contact is
      // missing/stale (24h), throttled to 30s because SquareRoom
      // reloads members on chat-updated and an unthrottled
      // fetch+emit here would loop. The emit also fires only when
      // the member list actually changed.
      // Gate on the persisted members fetch stamp, not contact
      // updatedAt: bootstrap may hold fresh placeholder contacts
      // (mid-slice names) that only the members fetch resolves.
      const membersFetchedAt = await db.getMeta<number>(
        `squareMembersFetchedAt:${squareChatMid}`,
      );
      const anyStale = isStale(membersFetchedAt, CONTACT_TTL_MS);
      const fetchedAt = this.#squareMembersFetchedAt.get(squareChatMid) ?? 0;
      if (anyStale && Date.now() - fetchedAt >= 30_000) {
        void fetchAndPersist()
          .then(({ changed }) => {
            if (changed) this.#emit({ type: "chat-updated", chatMid: squareChatMid });
          })
          .catch(() => {});
      }
      for (const mid of memberMids) {
        if (isBotMid(mid)) this.#squareBots.scheduleFetch(mid, squareChatMid);
      }
      const contacts = new Map(
        (await db.allContacts()).map((c) => [c.mid, c] as const),
      );
      // Stale/missing p… profiles refresh via getSquareMembers
      // (room-open TTL path; never getContacts for p…).
      const staleMembers = memberMids.filter((mid) =>
        mid.startsWith("p")
        && isStale(contacts.get(mid)?.updatedAt, CONTACT_TTL_MS));
      if (staleMembers.length && !anyStale) {
        void this.#fetchSquareMembers(staleMembers)
          .then(async (fetched) => {
            if (!fetched.size) return;
            const now = Date.now();
            for (const user of fetched.values()) {
              await db.putContact({ ...user, updatedAt: now });
            }
            this.#emit({ type: "chat-updated", chatMid: squareChatMid });
          })
          .catch(() => {});
      }
      return this.#markSelfSquareMember(
        squareChatMid, synthesizeSquareMembers(memberMids, contacts));
    }
    const { list } = await fetchAndPersist();
    for (const member of list) {
      if (member.isBot) this.#squareBots.scheduleFetch(member.mid, squareChatMid);
    }
    return this.#markSelfSquareMember(squareChatMid, list);
  }

  /** Flag the own p… entry in a Square member list (isSelf). */
  #markSelfSquareMember(squareChatMid: string, list: UserDto[]): UserDto[] {
    const squareMid = this.#squareSync.chats.get(squareChatMid)?.squareMid;
    const selfMid = squareMid
      ? this.#squareSync.selfMember.get(squareMid)
      : undefined;
    if (!selfMid) return list;
    return list.map((m) => (m.mid === selfMid ? { ...m, isSelf: true } : m));
  }

  // ------------------------------------- square profile / administration --
  // PROFILE-SQUARE-ADMIN.md §2-§6, §8, §9. Member state/role are
  // Square-wide; every mutation folds the returned SquareMember
  // into the contacts store and emits chat-updated for the
  // Square's chats so member lists reload.

  /** SquareChat mids currently joined under one Square. */
  #squareChatMidsOf(squareMid: string): string[] {
    return [...this.#squareSync.chats.values()]
      .filter((chat) => chat.squareMid === squareMid)
      .map((chat) => chat.mid);
  }

  #emitSquareUpdated(squareMid: string): void {
    const mids = this.#squareChatMidsOf(squareMid);
    if (!mids.length) {
      this.#emit({ type: "chat-updated", chatMid: squareMid });
      return;
    }
    for (const chatMid of mids) {
      this.#emit({ type: "chat-updated", chatMid });
    }
  }

  /** Persist one SquareMember as a contact record; returns its DTO. */
  async #persistSquareMember(raw: LINETypes.SquareMember): Promise<UserDto> {
    const dto = squareMemberToUserDto(raw);
    const db = await this.#cacheDb();
    const prev = await db.getContact(dto.mid);
    await db.putContact({
      ...prev,
      ...dto,
      pictureUrl: dto.pictureUrl ?? prev?.pictureUrl,
      updatedAt: Date.now(),
    });
    return dto;
  }

  /** Own squareMemberMid for a Square (sync state, else getSquare). */
  async #ownSquareMemberMid(squareMid: string): Promise<string> {
    const known = this.#squareSync.selfMember.get(squareMid);
    if (known) return known;
    const base = this.#requireReady();
    const res = await base.square.getSquare({ squareMid });
    const mid = res.myMembership?.squareMemberMid;
    if (!mid) throw new Error("このオープンチャットのメンバーではありません");
    this.#squareSync.selfMember.set(squareMid, mid);
    void this.#persistSquareSync().catch(() => {});
    return mid;
  }

  /**
   * updateSquareMember in the official form: fetch the current
   * member, copy it whole, patch the changed fields, send with
   * updatedAttrs + empty updatedPreferenceAttrs (§2/§3/§6/§9).
   */
  async #patchSquareMember(
    squareMemberMid: string,
    updatedAttrs: string[],
    patch: Partial<LINETypes.SquareMember>,
  ): Promise<LINETypes.SquareMember> {
    const base = this.#requireReady();
    const current = await base.square.getSquareMember({ squareMemberMid });
    const member = current.squareMember;
    if (!member) throw new Error("メンバーが見つかりません");
    const res = await base.square.updateSquareMember({
      request: {
        updatedAttrs: updatedAttrs as never,
        updatedPreferenceAttrs: [],
        squareMember: { ...member, ...patch },
      },
    });
    return res.squareMember ?? { ...member, ...patch };
  }

  async updateSquareProfile(
    squareMid: string,
    update: { displayName?: string; image?: Blob },
  ): Promise<UserDto> {
    const base = this.#requireReady();
    const selfMid = await this.#ownSquareMemberMid(squareMid);
    let dto: UserDto | undefined;
    if (update.displayName !== undefined) {
      const member = await this.#patchSquareMember(
        selfMid,
        ["DISPLAY_NAME"],
        { displayName: update.displayName },
      );
      dto = await this.#persistSquareMember(member);
    }
    if (update.image) {
      if (!update.image.size) throw new Error("空のファイルは送信できません");
      if (!dto) {
        // Name/role/state for the returned DTO (image-only update).
        const res = await base.square.getSquareMember({
          squareMemberMid: selfMid,
        });
        if (res.squareMember) {
          dto = await this.#persistSquareMember(res.squareMember);
        }
      }
      // §2: icon change is OBS-only (g2/member/<squareMemberMid>);
      // no PROFILE_IMAGE RPC in the official path. The returned
      // hash is folded into the local contact record.
      const { objHash } = await base.obs.uploadObjectForService({
        data: update.image,
        oType: "image",
        obsPath: `g2/member/${selfMid}`,
        filename: `profile_${Date.now()}.jpg`,
      });
      const db = await this.#cacheDb();
      const prev = await db.getContact(selfMid);
      dto = {
        mid: selfMid,
        displayName: dto?.displayName ?? prev?.displayName ?? "",
        pictureUrl: obsHashUrl(objHash) ?? prev?.pictureUrl,
        isFriend: false,
        role: dto?.role ?? prev?.role,
        membershipState: dto?.membershipState ?? prev?.membershipState,
        isSelf: true,
      };
      await db.putContact({ ...dto, updatedAt: Date.now() });
    }
    if (!dto) {
      const res = await base.square.getSquareMember({
        squareMemberMid: selfMid,
      });
      if (!res.squareMember) throw new Error("メンバーが見つかりません");
      dto = await this.#persistSquareMember(res.squareMember);
    }
    this.#emitSquareUpdated(squareMid);
    return { ...dto, isSelf: true };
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
    const base = this.#requireReady();
    const res = await base.square.searchSquareMembers({
      request: {
        squareMid,
        searchOption: { membershipState: state as never },
        continuationToken: continuationToken ?? "",
        limit: 200,
      },
    });
    const members: UserDto[] = [];
    for (const raw of res.members ?? []) {
      members.push(await this.#persistSquareMember(raw));
    }
    return {
      members,
      continuationToken: res.continuationToken || undefined,
      totalCount: res.totalCount,
    };
  }

  async setSquareMemberState(
    squareMemberMid: string,
    state: "BANNED" | "KICK_OUT",
  ): Promise<void> {
    const member = await this.#patchSquareMember(
      squareMemberMid,
      ["MEMBERSHIP_STATE"],
      { membershipState: state },
    );
    await this.#persistSquareMember(member);
    // A banned/kicked member leaves every SquareChat member list
    // of that Square locally (the server state is Square-wide).
    const db = await this.#ensureDbReady();
    for (const chatMid of this.#squareChatMidsOf(member.squareMid)) {
      await db.removeMember(chatMid, squareMemberMid);
    }
    this.#emitSquareUpdated(member.squareMid);
  }

  async approveSquareMembers(
    squareMid: string,
    mids: string[],
  ): Promise<void> {
    if (!mids.length) return;
    const base = this.#requireReady();
    const res = await base.square.approveSquareMembers({
      request: { squareMid, requestedMemberMids: mids },
    });
    for (const raw of res.approvedMembers ?? []) {
      await this.#persistSquareMember(raw);
    }
    this.#emitSquareUpdated(squareMid);
  }

  async rejectSquareMembers(
    squareMid: string,
    mids: string[],
  ): Promise<void> {
    if (!mids.length) return;
    const base = this.#requireReady();
    const res = await base.square.rejectSquareMembers({
      request: { squareMid, requestedMemberMids: mids },
    });
    for (const raw of res.rejectedMembers ?? []) {
      await this.#persistSquareMember(raw);
    }
    this.#emitSquareUpdated(squareMid);
  }

  /** Drop one SquareChat from sync state + DB (leave/kick form). */
  async #removeSquareChatLocal(squareChatMid: string): Promise<void> {
    this.#squareSync.chats.delete(squareChatMid);
    this.#squareMembersFetchedAt.delete(squareChatMid);
    const db = await this.#cacheDb();
    await db.deleteSquareChat(squareChatMid);
    await db.deleteMeta(`squareMembersFetchedAt:${squareChatMid}`)
      .catch(() => {});
    // Member rows for the chat go too; messages are kept so a
    // rejoin restores local history (deleteChatAndMembers form).
    for (const mid of await db.getMembers(squareChatMid, { includeInvited: true })) {
      await db.removeMember(squareChatMid, mid);
    }
    await this.#persistSquareSync().catch(() => {});
  }

  async leaveSquare(squareMid: string): Promise<void> {
    const base = this.#requireReady();
    await base.square.leaveSquare({ request: { squareMid } });
    const chatMids = this.#squareChatMidsOf(squareMid);
    this.#squareSync.squares.delete(squareMid);
    this.#squareSync.selfMember.delete(squareMid);
    for (const chatMid of chatMids) {
      await this.#removeSquareChatLocal(chatMid);
    }
    const db = await this.#cacheDb();
    await db.deleteSquare(squareMid);
    await this.#persistSquareSync().catch(() => {});
    for (const chatMid of chatMids) {
      this.#emit({ type: "chat-updated", chatMid });
    }
    this.#emit({ type: "chat-updated", chatMid: squareMid });
  }

  async leaveSquareChat(squareChatMid: string): Promise<void> {
    const base = this.#requireReady();
    // squareChatMemberRevision: the app sends the real revision;
    // linejs' CLI sends 0 (§6.1). No revision is tracked locally,
    // so 0 is sent (server acceptance unverified).
    await base.square.leaveSquareChat({
      request: {
        squareChatMid,
        sayGoodbye: false,
        squareChatMemberRevision: 0,
      },
    });
    await this.#removeSquareChatLocal(squareChatMid);
    this.#emit({ type: "chat-updated", chatMid: squareChatMid });
  }

  async setSquareMemberRole(
    squareMemberMid: string,
    role: "CO_ADMIN" | "MEMBER",
  ): Promise<void> {
    // Single-member form for both directions (official popup /
    // remove-co-admin path, §9.3).
    const member = await this.#patchSquareMember(
      squareMemberMid,
      ["ROLE"],
      { role },
    );
    await this.#persistSquareMember(member);
    this.#emitSquareUpdated(member.squareMid);
  }

  async listSquareCoAdmins(squareMid: string): Promise<UserDto[]> {
    const base = this.#requireReady();
    const out: UserDto[] = [];
    let continuationToken: string | undefined;
    // JOINED + memberRoles=[CO_ADMIN], limit 200 (§9.5); page
    // through continuationToken so >200 co-admins still list.
    for (let page = 0; page < 50; page++) {
      const res = await base.square.searchSquareMembers({
        request: {
          squareMid,
          searchOption: {
            membershipState: "JOINED",
            memberRoles: ["CO_ADMIN"],
          },
          continuationToken: continuationToken ?? "",
          limit: 200,
        },
      });
      for (const raw of res.members ?? []) {
        out.push(await this.#persistSquareMember(raw));
      }
      continuationToken = res.continuationToken || undefined;
      if (!continuationToken) break;
    }
    return out;
  }

  async getSquareInvitationUrl(squareChatMid: string): Promise<string> {
    const base = this.#requireReady();
    // getInvitationTicketUrl's `mid` unit is unconfirmed (§8.2);
    // SquareChat.invitationUrl existing alongside Square's makes
    // the SquareChat mid the likely form, which is what the
    // contract passes. Unverified against the real server.
    const res = await base.square.getInvitationTicketUrl({
      request: { mid: squareChatMid },
    });
    if (!res.invitationURL) throw new Error("招待リンクを取得できませんでした");
    return res.invitationURL;
  }

  async inviteToSquare(
    squareMid: string,
    squareChatMid: string,
    mids: string[],
  ): Promise<void> {
    if (!mids.length) return;
    const base = this.#requireReady();
    await base.square.inviteToSquare({
      request: { squareMid, invitees: mids, squareChatMid },
    });
    this.#emit({ type: "chat-updated", chatMid: squareChatMid });
  }

  /**
   * Ticket -> Square + Chat + joinMethod (§8.2/§8.4):
   * findSquareByInvitationTicket (g2 resolver; not the V2 form).
   * Square.joinMethod.value.approvalValue.message is the admin's
   * approval question (not the applicant's answer).
   */
  async #findSquareByTicket(ticket: string) {
    const base = this.#requireReady();
    if (!ticket) throw new Error("招待チケットが空です");
    const found = await base.square
      .findSquareByInvitationTicket({
        request: { invitationTicket: ticket },
      })
      .catch(throwThriftReason);
    if (!found.square?.mid) throw new Error("招待リンクが無効です");
    return found;
  }

  #squareJoinPreview(
    found: Awaited<
      ReturnType<BaseClient["square"]["findSquareByInvitationTicket"]>
    >,
  ): SquareJoinPreview {
    const square = found.square;
    const type = squareJoinMethodType(square.joinMethod?.type);
    const question =
      square.joinMethod?.value?.approvalValue?.message || undefined;
    return {
      squareMid: square.mid,
      squareName: square.name || undefined,
      squareChatMid: found.chat?.squareChatMid || undefined,
      joinMethod: {
        type,
        ...(type === "APPROVAL" && question
          ? { approvalMessage: question }
          : {}),
      },
      adultOnly: booleanStateValue(square.adultOnly),
      myMembershipState: squareMembershipStateName(
        found.myMembership?.membershipState,
      ),
      description: square.desc || undefined,
      pictureUrl: obsHashUrl(square.profileImageObsHash),
      memberCount: found.squareStatus?.memberCount,
      noteCount: found.noteStatus?.noteCount,
      squareChatName: found.chat?.name || undefined,
    };
  }

  async getSquareCover(squareMid: string): Promise<SquareJoinPreview> {
    const base = this.#requireReady();
    const res = await base.square.getSquare({ squareMid })
      .catch(throwThriftReason);
    const square = res.square;
    if (!square?.mid) throw new Error("オープンチャットが見つかりません");
    const type = squareJoinMethodType(square.joinMethod?.type);
    return {
      squareMid: square.mid,
      squareName: square.name || undefined,
      joinMethod: { type },
      adultOnly: booleanStateValue(square.adultOnly),
      myMembershipState: "JOINED",
      description: square.desc || undefined,
      pictureUrl: obsHashUrl(square.profileImageObsHash),
      memberCount: res.squareStatus?.memberCount,
      noteCount: res.noteStatus?.noteCount,
    };
  }

  async previewSquareByTicket(
    ticket: string,
  ): Promise<SquareJoinPreview> {
    return this.#squareJoinPreview(await this.#findSquareByTicket(ticket));
  }

  /**
   * Join via ticket, dispatching on the Square's joinMethod (§8.4).
   * The preview lookup is re-run here so the method actually in
   * force at join time decides, not a stale UI preview:
   * - NONE: plain joinSquare.
   * - APPROVAL: options.approvalMessage (the applicant's answer)
   *   goes to joinValue.approvalValue.message via linejs'
   *   joinMessage; the member lands in JOIN_REQUESTED.
   * - CODE: checkJoinCode(squareMid, joinCode) first, and the
   *   returned joinToken is passed as codeValue.code (linejs
   *   passCode) -- the inferred official form, unverified live.
   * member is {squareMid, displayName} only, as in the app.
   */
  async joinSquareByTicket(
    ticket: string,
    displayName: string,
    options?: { approvalMessage?: string; joinCode?: string },
  ): Promise<{
    squareMid: string;
    squareChatMid?: string;
    membershipState?: string;
  }> {
    const base = this.#requireReady();
    if (!displayName.trim()) throw new Error("表示名を入力してください");
    const found = await this.#findSquareByTicket(ticket);
    const preview = this.#squareJoinPreview(found);
    const squareMid = preview.squareMid;
    const squareChatMid = preview.squareChatMid;
    let joinMessage: string | undefined;
    let passCode: string | undefined;
    if (preview.joinMethod.type === "APPROVAL") {
      joinMessage = options?.approvalMessage;
    } else if (preview.joinMethod.type === "CODE") {
      const joinCode = options?.joinCode?.trim();
      if (!joinCode) throw new Error("参加コードを入力してください");
      const checked = await base.square.checkJoinCode({
        request: { squareMid, joinCode },
      });
      if (!checked.joinToken) {
        throw new Error("参加コードが正しくありません");
      }
      passCode = checked.joinToken;
    }
    // squareChatMid rides through the cast until the vendored
    // linejs carries the option (added in linejs square/mod.ts;
    // vendor refresh is separate). Until then it is dropped
    // harmlessly and the join lands in the default chat.
    const joined = await base.square.joinSquare({
      squareMid,
      displayName,
      squareChatMid,
      joinMessage,
      passCode,
    } as {
      squareMid: string;
      displayName: string;
      joinMessage?: string;
      passCode?: string;
    });
    const joinedChatMid = joined.squareChat?.squareChatMid ?? squareChatMid;
    const membershipState = squareMembershipStateName(
      joined.squareMember?.membershipState,
    );
    if (joined.squareMember?.squareMemberMid) {
      // State-accurate contact record either way (JOIN_REQUESTED
      // included); it does not make the Square appear joined.
      await this.#persistSquareMember(joined.squareMember);
    }
    // A reported non-JOINED state (APPROVAL's JOIN_REQUESTED above
    // all) must not be folded into the joined sync state: no
    // selfMember mapping, no Square/chat upsert, no list update.
    // Approval arrives later via events / fetchMyEvents and joins
    // the lists then. An unreported state keeps the legacy
    // joined treatment (NONE/CODE responses may omit it).
    if (!membershipState || membershipState === "JOINED") {
      await this.#ensureSquareSync().catch(() => {});
      if (joined.squareMember?.squareMemberMid) {
        this.#squareSync.selfMember.set(
          squareMid,
          joined.squareMember.squareMemberMid,
        );
      }
      // Fold the joined Square/chat into sync state + DB so the
      // lists show it without waiting for fetchMyEvents.
      if (joined.square ?? found.square) {
        upsertJoinedSquare(
          this.#squareSync,
          (joined.square ?? found.square)!,
          joined.squareStatus?.memberCount ?? found.squareStatus?.memberCount,
        );
      }
      if (joined.squareChat) {
        upsertJoinedSquareChat(this.#squareSync, joined.squareChat);
      } else if (found.chat) {
        upsertJoinedSquareChat(this.#squareSync, found.chat);
      }
      await this.#persistSquareSync().catch(() => {});
      if (joinedChatMid) {
        this.#emit({ type: "chat-updated", chatMid: joinedChatMid });
      }
      this.#emitSquareUpdated(squareMid);
    }
    return { squareMid, squareChatMid: joinedChatMid, membershipState };
  }

  /**
   * Create an OpenChat via linejs SquareService.createSquare.
   * octid (line://square/createSquare?octid=...) is a referral id
   * with no field in CreateSquareRequest, so it is carried in the
   * input but not sent (and never logged).
   */
  async createSquare(input: SquareCreateInput): Promise<SquareCreateResult> {
    const base = this.#requireReady();
    const name = input.name.trim();
    const displayName = input.displayName.trim();
    if (!name) throw new Error("オープンチャット名を入力してください");
    if (!displayName) throw new Error("表示名を入力してください");
    if (input.joinMethodType === "CODE") {
      throw new Error("コード制での作成は未対応です（参加コードを設定できません）");
    }
    let created;
    try {
      created = await base.square.createSquare({
        squareName: name,
        displayName,
        description: input.description?.trim() || undefined,
        searchable: input.searchable ?? false,
        squareJoinMethodType: input.joinMethodType ?? "NONE",
      });
    } catch (e) {
      throwThriftReason(e);
    }
    const squareMid = created.square?.mid;
    if (!squareMid) throw new Error("作成結果にオープンチャットが含まれていません");
    // Load/bootstrap sync state before folding, or the persist
    // below is skipped and a later bootstrap overwrites the new
    // Square/chat out of the list.
    await this.#ensureSquareSync().catch(() => {});
    const squareChatMid = created.squareChat?.squareChatMid;
    if (created.creator?.squareMemberMid) {
      await this.#persistSquareMember(created.creator);
      this.#squareSync.selfMember.set(squareMid, created.creator.squareMemberMid);
    }
    upsertJoinedSquare(
      this.#squareSync,
      created.square,
      created.status?.memberCount,
    );
    if (created.squareChat) {
      upsertJoinedSquareChat(this.#squareSync, created.squareChat);
    }
    await this.#persistSquareSync().catch(() => {});
    if (squareChatMid) this.#emit({ type: "chat-updated", chatMid: squareChatMid });
    this.#emitSquareUpdated(squareMid);
    return { squareMid, squareChatMid };
  }

  /**
   * "Recently left members" LIFF scheme (§4): server-delivered
   * config, not in the APK. Null when the config has no value
   * (official app then does nothing on tap).
   */
  async getLeftMembersScheme(squareMid?: string): Promise<string | null> {
    const base = this.#requireReady();
    const res = await base.talk.getConfigurations({
      revision: 0,
      syncReason: "INTERNAL",
    });
    const scheme =
      res.configMap?.["function.square.left_square_members_webview.scheme"];
    if (!scheme) return null;
    if (!squareMid) return scheme;
    // Official launch form: <scheme>?to=leftSquareMember&squareEmid=
    const emid = await base.square.getSquareEmid({
      request: { squareMid },
    });
    const sep = scheme.includes("?") ? "&" : "?";
    const to = scheme.includes("to=") ? "" : "to=leftSquareMember&";
    return `${scheme}${sep}${to}squareEmid=${encodeURIComponent(emid.squareEmid)}`;
  }

  /** Register bot senders seen in a history page (membership + profile). */
  #noteBotSenders(chatMid: string, messages: MessageDto[]): void {
    for (const mid of new Set(messages.map((m) => m.fromMid))) {
      if (isBotMid(mid)) {
        void this.#squareBots.noteBotSender(chatMid, mid).catch(() => {});
      }
    }
  }

  async listSquareMessages(squareChatMid: string, cursor?: string): Promise<MessagePage> {
    const base = this.#requireReady();
    const db = await this.#ensureDbReady();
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
    // DB first (design 3.2): when the messages store reaches the
    // chat's held last message and holds a full page (or the whole
    // history), serve it without fetching; the stored historyAnchor
    // keeps older-page fetching possible. Only the missing part is
    // fetched, then persisted.
    // DB-held older pages page through a `db:<oldestId>` cursor; when
    // the DB runs out, the stored historyAnchor continues on the
    // server. (Bootstrap/drain may already hold more than one page.)
    if (cursor?.startsWith("db:")) {
      const beforeId = cursor.slice(3);
      const all = (await db.listMessages(squareChatMid, 0)).map((r) => r.dto);
      const older = all.filter((d) => compareIds(d.id, beforeId) < 0);
      const page = older.slice(-PAGE_SIZE);
      const record = await db.getSquareChat(squareChatMid);
      this.#noteBotSenders(squareChatMid, page);
      return {
        messages: page,
        nextCursor:
          older.length > PAGE_SIZE
            ? `db:${page[0].id}`
            : record?.historyComplete
              ? undefined
              : record?.historyAnchor,
      };
    }
    if (!cursor) {
      const record = await db.getSquareChat(squareChatMid);
      const total = await db.countMessages(squareChatMid);
      const stored = await db.listMessages(squareChatMid, PAGE_SIZE);
      const dtos = stored.map((r) => r.dto);
      const reachesTail =
        !record?.lastMessage || dtos.at(-1)?.id === record.lastMessage.id;
      if (
        dtos.length &&
        reachesTail &&
        (dtos.length >= PAGE_SIZE || record?.historyComplete) &&
        // A full DB page with no anchor and no older DB rows cannot
        // page further; fall through to the initial fetch for one.
        (total > dtos.length || record?.historyComplete || record?.historyAnchor)
      ) {
        this.#noteBotSenders(squareChatMid, dtos);
        return {
          messages: dtos,
          nextCursor:
            total > dtos.length
              ? `db:${dtos[0].id}`
              : record?.historyComplete
                ? undefined
                : record?.historyAnchor,
        };
      }
    }
    const res = await base.square.fetchSquareChatEvents({
      squareChatMid,
      limit: PAGE_SIZE,
      ...(cursor ? { direction: "BACKWARD" as const, syncToken: cursor } : {}),
    });
    const events = res.events ?? [];
    const byId = new Map<string, { raw: LINETypes.Message; unsent: boolean }>();
    for (const event of events) {
      const squareMessage = squareEventSquareMessage(event);
      const raw = squareMessage?.message;
      if (raw) {
        byId.set(String(raw.id), {
          raw,
          unsent: isUnsentSquareState(squareMessage.state),
        });
      }
    }
    const fetched = await Promise.all(
      [...byId.values()].map(async ({ raw, unsent }) => ({
        dto: await this.#toDto(squareChatMid, raw, { unsent }),
        raw,
      })),
    );
    await db.putMessages(fetched);
    const dtos = fetched.map((f) => f.dto);
    this.#noteBotSenders(squareChatMid, dtos);
    // BACKWARD pages arrive descending; normalize to ascending.
    dtos.sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id));
    const oldestEvent = cursor ? events[events.length - 1] : events[0];
    const anchor = oldestEvent?.syncToken;
    // End of history: a short page (fewer events than requested), or
    // no usable anchor / anchor not advancing past the input cursor.
    const nextCursor =
      events.length >= PAGE_SIZE && anchor && anchor !== cursor ? anchor : undefined;
    if (!(await db.getSquareChat(squareChatMid))) {
      const stateChat = this.#squareSync.chats.get(squareChatMid);
      await db.putSquareChat({
        mid: squareChatMid,
        squareMid: stateChat?.squareMid ?? "",
        name: stateChat?.name ?? "",
        unreadCount: stateChat?.unreadCount ?? 0,
        updatedAt: Date.now(),
      });
    }
    await db.updateSquareChat(squareChatMid, (record) => ({
      ...record,
      lastSyncToken: res.syncToken ?? record.lastSyncToken,
      historyAnchor: nextCursor ?? record.historyAnchor,
      historyComplete: nextCursor ? record.historyComplete : true,
      updatedAt: Date.now(),
    }));
    if (!cursor) {
      const stored = await db.listMessages(squareChatMid, PAGE_SIZE);
      const byDtoId = new Map<string, MessageDto>();
      for (const r of stored) byDtoId.set(r.dto.id, r.dto);
      for (const dto of dtos) {
        byDtoId.set(dto.id, mergeRetainedUnsent(byDtoId.get(dto.id), dto));
      }
      const merged = [...byDtoId.values()]
        .sort((a, b) => a.createdAt - b.createdAt || compareIds(a.id, b.id))
        .slice(-PAGE_SIZE);
      return { messages: merged, nextCursor };
    }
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


  // ---------------------------------------------------------------- covers --
  // User / group background images (home cover REST via linejs
  // Timeline; see cover.ts). Fetched only when a profile / group
  // cover opens, 24h TTL cache like the contact/chat-detail
  // refresh; null (unset/default/failure) keeps the previous
  // display. Until the vendored linejs carries getHomeCover /
  // getGroupCover these resolve null.

  #covers(): CoverAdapter {
    this.#requireReady();
    if (!this.#coverApi) {
      this.#coverApi = new CoverAdapter({
        timeline: () => this.#requireReady().timeline,
        onError: (kind, mid, error) =>
          logEvent("warn", "cover", `${kind} cover fetch failed for ${mid}`, {
            error: errorMessage(error),
          }),
      });
    }
    return this.#coverApi;
  }

  async getUserCover(mid: string): Promise<string | null> {
    return this.#covers().getUserCover(mid);
  }

  async getGroupCover(chatMid: string): Promise<string | null> {
    return this.#covers().getGroupCover(chatMid);
  }

  // ----------------------------------------------------------------- notes ---

  #notes(): NoteAdapter {
    this.#requireReady();
    if (!this.#noteApi) {
      // Wire details are linejs' Timeline note API; this is only the
      // NoteDto adapter over base.timeline (text + embedded
      // comments + hasMedia flag; media itself is not displayed).
      this.#noteApi = new NoteAdapter({
        timeline: () => this.#requireReady().timeline,
        profileMid: () => this.#base?.profile?.mid ?? "",
        profileName: () => this.#base?.profile?.displayName ?? "",
        selfSquareMemberMid: (squareMid) => this.#squareSync.selfMember.get(squareMid),
      });
    }
    return this.#noteApi;
  }

  async listNotes(scope: NoteScope, cursor?: NoteCursor): Promise<NoteDto[]> {
    return this.#notes().listNotes(scope, cursor);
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

  async createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto> {
    return this.#notes().createNoteComment(scope, postId, text);
  }

  async likeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#notes().likeNote(scope, postId);
  }

  async unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#notes().unlikeNote(scope, postId);
  }

  // ---------------------------------------------------------------- albums ---
  //
  // Talk chats only (group / 1:1); Square has no albums. Wire details
  // are linejs' Moa service; this is only the AlbumDto adapter over
  // base.moa (see album.ts). Media bodies go through album OBS, so
  // upload/download follow the same OBS-mode gate as message media.

  #albums(): AlbumAdapter {
    this.#requireReady();
    if (!this.#albumApi) {
      this.#albumApi = new AlbumAdapter({
        moa: () => this.#requireReady().moa as MoaLike,
      });
    }
    return this.#albumApi;
  }

  async listAlbums(chatMid: string): Promise<AlbumDto[]> {
    return this.#albums().listAlbums(chatMid);
  }

  async listAlbumMedia(chatMid: string, albumId: string): Promise<AlbumMediaDto[]> {
    return this.#albums().listAlbumMedia(chatMid, albumId);
  }

  async createAlbum(chatMid: string, input: AlbumInput): Promise<AlbumDto> {
    return this.#albums().createAlbum(chatMid, input);
  }

  async renameAlbum(chatMid: string, albumId: string, title: string): Promise<AlbumDto> {
    return this.#albums().renameAlbum(chatMid, albumId, title);
  }

  async deleteAlbum(chatMid: string, albumId: string): Promise<void> {
    return this.#albums().deleteAlbum(chatMid, albumId);
  }

  async addAlbumMedia(
    chatMid: string,
    albumId: string,
    files: File[],
    options?: MediaTransferOptions,
  ): Promise<AlbumMediaDto[]> {
    this.#requireObs();
    return this.#albums().addAlbumMedia(chatMid, albumId, files, options);
  }

  async deleteAlbumMedia(
    chatMid: string,
    albumId: string,
    mediaIds: string[],
  ): Promise<void> {
    return this.#albums().deleteAlbumMedia(chatMid, albumId, mediaIds);
  }

  async downloadAlbumMedia(
    chatMid: string,
    albumId: string,
    media: AlbumMediaDto,
    options?: MediaTransferOptions,
  ): Promise<Blob> {
    this.#requireObs();
    return this.#albums().downloadAlbumMedia(chatMid, albumId, media, options);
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

  async getChatapps(): Promise<ChatappDto[]> {
    const base = this.#requireReady();
    const res = await base.chatApp.getMyChatapps({
      request: { language: "ja" },
    });
    return (res.apps ?? []).map((m: { app?: { chatappId?: string; name?: string; icon?: string; url?: string; availableChatTypes?: number[] } }): ChatappDto => ({
      chatappId: String(m.app?.chatappId ?? ""),
      name: m.app?.name ?? "",
      icon: m.app?.icon || undefined,
      url: m.app?.url ?? "",
      availableChatTypes: (m.app?.availableChatTypes ?? []).map(Number),
    })).filter((a: ChatappDto) => a.url);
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
        if (target.mid.startsWith("p")) {
          const res = await base.square.getSquareMembers({
            request: { mids: [target.mid] },
          });
          const member = res.members?.[target.mid];
          if (!member) throw new Error(`square member not found: ${target.mid}`);
          return member;
        }
        if (!target.mid.startsWith("u")) {
          throw new Error(`not a user mid: ${target.mid}`);
        }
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
        // 1:1 chat: the DB chat record carries the messageBox
        // equivalent (unread, last message, lastDeliveredMessageId).
        const db = await this.#ensureDbReady();
        const record = await db.getChat(target.chatMid);
        if (!record) throw new Error(`chat not found: ${target.chatMid}`);
        return record;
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
        // Persisted raw (BigInt stringified in the DB, restored here).
        const db = await this.#cacheDb();
        const record = await db.getMessage(target.chatMid, target.messageId);
        if (record?.raw !== undefined) {
          const raw = deserializeRaw(record.raw);
          return target.square
            ? { message: raw, fromType: "USER", state: "NORMAL" }
            : raw;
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
    let raw = this.#rawCache.get(`${message.chatMid}:${message.id}`);
    if (!raw) {
      // Raw persisted in the messages store (chunks as Uint8Array)
      // keeps E2EE media downloadable across restarts.
      const db = await this.#cacheDb();
      const record = await db.getMessage(message.chatMid, message.id);
      if (record?.raw !== undefined) {
        raw = deserializeRaw(record.raw) as LINETypes.Message;
      }
    }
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
        this.#seenEventMessages.add(`${chatMid}:${dto.id}`);
        const db = await this.#cacheDb();
        await db.applyMessageEvent(dto, undefined, {
          selfMid: base.profile?.mid ?? "",
          square: true,
          squareMid: this.#squareSync.chats.get(chatMid)?.squareMid,
        });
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

  /** Popup 停止/再開: actually stops the listen loops. */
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
    this.#pollConnected = true;
    this.#emit({ type: "connection", connected: true });
    if (this.#pushFallbackEnabled()) {
      // Local mock endpoint: keep the linejs stream loops, whose
      // polling fallback is the working event path there.
      void this.#talkLoop(base, generation);
      void this.#squareLoop(base, generation);
    } else {
      // Real server: PUSH cannot deliver in the browser (fetch
      // duplex:"half" is half-duplex; a buffered sign-on body is
      // closed by the server after ~32ms), so poll talk sync and
      // square fetchMyEvents directly. See poll-listen.ts.
      const abort = new AbortController();
      this.#listenAbort = abort;
      void this.#talkPollLoop(base, generation, abort.signal);
      void this.#squarePollLoop(base, generation, abort.signal);
    }
    // One-time Square list bootstrap/resume via fetchMyEvents; the
    // square loop then keeps draining differentially.
    void this.#ensureSquareSync().catch(() => {
      // listSquares/listSquareChats surface the error on demand.
    });
  }

  #stopListen(): void {
    if (!this.#listening) return;
    this.#listening = false;
    this.#listenAbort?.abort();
    this.#listenAbort = null;
    try {
      this.#base?.poll.stopLegyPusher();
      this.#base?.push.opStream.close();
      this.#base?.push.sqStream.close();
    } catch {
      // Streams may already be closed/errored.
    }
  }

  /**
   * Whether the endpoint is a local mock (rewriteOrigin set). There
   * PUSH cannot work at all (plain HTTP; Chrome requires HTTP/2 for
   * streaming request bodies) and linejs' stream loops run with
   * their polling fallback, as before. Against the real server the
   * app polls itself instead (see #startListen): linejs' fallback
   * never engages there because PUSH initialize "succeeds" (300ms
   * race) while no event is ever delivered.
   */
  #pushFallbackEnabled(): boolean {
    return resolveEndpoint(this.#settings).rewriteOrigin !== null;
  }

  #pollActive(generation: number): boolean {
    return generation === this.#generation && this.#listening;
  }

  /**
   * Polling listen hit an auth rejection: stop both loops and drop
   * to the logged-out session so the login UI takes over. The
   * stored token is kept; restore may still refresh it.
   */
  #onPollAuthError(generation: number): "stop" {
    if (this.#pollActive(generation)) {
      logEvent("info", "listen", "poll auth rejection; stopping listen");
      this.#stopListen();
      this.#pollConnected = false;
      this.#emit({ type: "connection", connected: false });
      this.#setSession({ status: "logged-out" });
    }
    return "stop";
  }

  async #talkPollLoop(
    base: BaseClient,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    await runPollLoop({
      intervalMs: POLL_LISTEN.talkIntervalMs,
      hiddenIntervalMs: POLL_LISTEN.talkHiddenIntervalMs,
      signal,
      isActive: () => this.#pollActive(generation),
      // resyncTalk(1): one long-poll round at a time, applied as
      // soon as it returns. The default multi-round resyncTalk
      // would hold received operations hostage to the next
      // round's long poll. See runTalkPollRound.
      poll: () =>
        runTalkPollRound({
          resync: () => base.poll.resyncTalk(1),
          apply: (operation) => this.#onTalkOperation(operation),
          isActive: () => this.#pollActive(generation),
        }),
      onSuccess: () => {
        if (!this.#pollConnected && this.#pollActive(generation)) {
          this.#pollConnected = true;
          this.#emit({ type: "connection", connected: true });
        }
      },
      onError: (error, failures) => {
        if (isAuthRejection(error)) return this.#onPollAuthError(generation);
        logEvent("info", "listen", "talk poll failed", {
          failures,
          error: errorMessage(error),
        });
        if (
          failures >= POLL_LISTEN.disconnectAfterFailures &&
          this.#pollConnected &&
          this.#pollActive(generation)
        ) {
          this.#pollConnected = false;
          this.#emit({ type: "connection", connected: false });
        }
      },
    });
  }

  async #squarePollLoop(
    base: BaseClient,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    await runPollLoop({
      intervalMs: POLL_LISTEN.squareIntervalMs,
      hiddenIntervalMs: POLL_LISTEN.squareHiddenIntervalMs,
      signal,
      isActive: () => this.#pollActive(generation),
      poll: async () => {
        // Bootstrap/resume first (fold-only); differential drains
        // with emit start once it has completed. A drain already
        // running (bootstrap or list-triggered) makes this round a
        // no-op instead of fetching the same page twice.
        if (!this.#squareDiffDone) {
          await this.#ensureSquareSync();
          return;
        }
        if (this.#squareDrainInFlight > 0) return;
        await this.#drainSquareEvents(base, generation, true);
      },
      onError: (error, failures) => {
        if (isAuthRejection(error)) return this.#onPollAuthError(generation);
        logEvent("info", "listen", "square poll failed", {
          failures,
          error: errorMessage(error),
        });
      },
    });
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
      // DB differential update first (idempotent by message id).
      // A replay of an already-stored message -- bootstrap
      // lastMessage, history fetch, PUSH + sync double delivery --
      // is not emitted again, so neither the DB unread nor the UI
      // copy increments a second time (the old double count).
      const result = await this.#noteMessageEvent(chatMid, operation.message, dto);
      if (!result.inserted) return;
      this.#emit({ type: "message", message: dto });
      this.#emit({ type: "chat-updated", chatMid });
      return;
    }
    if ((type === "EDIT_MESSAGE" || type === "NOTIFIED_EDIT_MESSAGE") && operation.message) {
      const chatMid = this.#chatMidOf(operation.message);
      const dto = await this.#toDto(chatMid, operation.message);
      const db = await this.#cacheDb();
      await db.updateMessage(dto, operation.message);
      this.#emit({ type: "message-updated", message: dto });
      return;
    }
    if (type === "DESTROY_MESSAGE" || type === "NOTIFIED_DESTROY_MESSAGE") {
      const chatMid = operation.param1;
      const messageId = operation.param2;
      if (chatMid && messageId) await this.#emitUnsent(chatMid, messageId);
      else if (chatMid) this.#emit({ type: "chat-updated", chatMid });
      return;
    }
    if (type === "SEND_REACTION" || type === "NOTIFIED_SEND_REACTION") {
      // 139 = own (echo of react()/cancelReaction, also other
      // devices), 140 = someone else's. Format: see
      // parseTalkReactionOperation. Mid-keyed replacement makes
      // the optimistic update + this echo count once.
      const event = parseTalkReactionOperation(
        operation,
        this.#base?.profile?.mid,
      );
      if (event) {
        await this.#applyReactionUpdate(event.chatMid, event.messageId, (dto) =>
          applyReactionEntry(dto, event.actorMid, event.entry));
      }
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
        const self = operation.param2 === this.#base?.profile?.mid;
        if (self) {
          await this.#noteOwnRead(operation.param1, operation.param3 || undefined);
        } else if (operation.param3) {
          // Someone else read: bump the stored readByCount once per
          // (chat, message, reader) -- replays must not inflate it.
          const dedupeKey = `${operation.param1}:${operation.param3}:${operation.param2 ?? ""}`;
          if (!this.#seenTalkReads.has(dedupeKey)) {
            this.#seenTalkReads.add(dedupeKey);
            const db = await this.#cacheDb();
            const record = await db.getMessage(operation.param1, operation.param3);
            if (record) {
              await db.updateMessage({
                ...record.dto,
                readByCount: (record.dto.readByCount ?? 0) + 1,
              });
            }
          }
        }
        this.#emit({
          type: "message-read",
          chatMid: operation.param1,
          readerMid: operation.param2 || undefined,
          messageId: operation.param3 || undefined,
          at: Date.now(),
          self,
        });
        this.#emit({ type: "chat-updated", chatMid: operation.param1 });
      }
      return;
    }
    if (type === "NOTIFIED_JOIN_CHAT" || type === "NOTIFIED_LEAVE_CHAT") {
      // param1 = chatMid, param2 = member mid.
      if (operation.param1 && operation.param2) {
        const db = await this.#cacheDb();
        const joined = type === "NOTIFIED_JOIN_CHAT";
        const wasMember = await db.hasMember(operation.param1, operation.param2);
        if (joined) {
          await db.addMember(operation.param1, operation.param2);
          if (!wasMember) await this.#adjustMemberCount(db, operation.param1, 1);
        } else {
          await db.removeMember(operation.param1, operation.param2);
          if (wasMember) await this.#adjustMemberCount(db, operation.param1, -1);
        }
        // memberCount adjusted above from the payload itself;
        // name/picture detail refreshes on room open if TTL-stale.
        this.#emit({
          type: "member",
          chatMid: operation.param1,
          mid: operation.param2,
          joined,
        });
        this.#emit({ type: "chat-updated", chatMid: operation.param1 });
      }
      return;
    }
    if (type === "RECEIVE_ANNOUNCEMENT") {
      // 30: an announcement was created/removed in a chat.
      // param1 = chatMid (the chat-operation convention; param2/3
      // unverified, likely announcementSeq / actor). The payload
      // carries no announcement body, so the UI re-lists.
      if (operation.param1) {
        this.#emit({ type: "announcements", chatMid: operation.param1 });
      }
      return;
    }
    // ---- Chat-detail operations (CHAT-DETAIL-EVENTS.md) ----
    // Operation payloads carry no new values, only param1=chatMid
    // (plus target mids for membership ops): detail changes are
    // applied by re-fetching that one chat, membership changes
    // directly from the params, like the APK processors.
    const chatMid = operation.param1;
    const selfMid = this.#base?.profile?.mid;
    switch (type) {
      case "CREATE_CHAT": // 120
      case "UPDATE_CHAT": // 121: own pin/mute/rename/icon change
      case "NOTIFIED_UPDATE_CHAT": // 122: someone else's
      case "ACCEPT_CHAT_INVITATION": // 129: self joined
      case "UPDATE_ROOM": // 80: room mute etc. (param1 = roomMid)
        // Force: the event itself is the change signal, no TTL gate.
        if (chatMid) this.#scheduleChatDetailRefresh([chatMid], { force: true });
        return;
      case "NOTIFIED_INVITE_INTO_CHAT": { // 124
        // param2 = inviter, param3 = invitee mids. Full sync of the
        // chat (creates the record when self was invited).
        if (!chatMid) return;
        const db = await this.#cacheDb();
        await db.addInvitees(chatMid, parseMidList(operation.param3));
        this.#scheduleChatDetailRefresh([chatMid], { force: true });
        return;
      }
      case "INVITE_INTO_CHAT": { // 123: self invited others (param2 = invitees)
        if (!chatMid) return;
        const db = await this.#cacheDb();
        await db.addInvitees(chatMid, parseMidList(operation.param2));
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "NOTIFIED_ACCEPT_CHAT_INVITATION": { // 130: param2 joined
        if (!chatMid || !operation.param2) return;
        const db = await this.#cacheDb();
        const wasMember = await db.hasMember(chatMid, operation.param2);
        await db.addMember(chatMid, operation.param2);
        if (!wasMember) await this.#adjustMemberCount(db, chatMid, 1);
        this.#emit({
          type: "member",
          chatMid,
          mid: operation.param2,
          joined: true,
        });
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "CANCEL_CHAT_INVITATION": // 125: targets in param2
      case "NOTIFIED_CANCEL_CHAT_INVITATION": { // 126: targets in param3
        if (!chatMid) return;
        const targets = parseMidList(
          type === "CANCEL_CHAT_INVITATION" ? operation.param2 : operation.param3,
        );
        const db = await this.#cacheDb();
        if (selfMid && targets.includes(selfMid)) {
          await db.deleteChatAndMembers(chatMid);
        } else {
          await db.removeMembers(chatMid, targets);
        }
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "REJECT_CHAT_INVITATION": // 131: self declined
      case "DELETE_SELF_FROM_CHAT": { // 127: self left
        if (!chatMid) return;
        const db = await this.#cacheDb();
        await db.deleteChatAndMembers(chatMid);
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "NOTIFIED_DELETE_SELF_FROM_CHAT": { // 128: param2 left
        if (!chatMid || !operation.param2) return;
        const db = await this.#cacheDb();
        if (operation.param2 === selfMid) {
          await db.deleteChatAndMembers(chatMid);
        } else {
          const wasMember = await db.hasMember(chatMid, operation.param2);
          await db.removeMember(chatMid, operation.param2);
          if (wasMember) await this.#adjustMemberCount(db, chatMid, -1);
          this.#emit({
            type: "member",
            chatMid,
            mid: operation.param2,
            joined: false,
          });
        }
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "DELETE_OTHER_FROM_CHAT": // 132: kicked targets in param2
      case "NOTIFIED_DELETE_OTHER_FROM_CHAT": { // 133: targets in param3
        if (!chatMid) return;
        const targets = parseMidList(
          type === "DELETE_OTHER_FROM_CHAT" ? operation.param2 : operation.param3,
        );
        const db = await this.#cacheDb();
        if (selfMid && targets.includes(selfMid)) {
          // Kicked: the chat leaves the joined list (messages kept
          // locally, as with leaving).
          await db.deleteChatAndMembers(chatMid);
        } else {
          let removed = 0;
          for (const mid of targets) {
            if (await db.hasMember(chatMid, mid)) removed++;
          }
          await db.removeMembers(chatMid, targets);
          if (removed) await this.#adjustMemberCount(db, chatMid, -removed);
          for (const mid of targets) {
            this.#emit({ type: "member", chatMid, mid, joined: false });
          }
        }
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "SEND_CHAT_REMOVED": // 41: removed from list, mute kept
      case "SEND_CHAT_HIDDEN": { // 137: param3 = "1" hidden / "0" shown
        if (!chatMid) return;
        const hidden =
          type === "SEND_CHAT_REMOVED" ? true : operation.param3 === "1";
        const db = await this.#cacheDb();
        await db.updateChat(chatMid, (chat) => ({
          ...chat,
          hidden: hidden || undefined,
          updatedAt: Date.now(),
        }));
        this.#emit({ type: "chat-updated", chatMid });
        return;
      }
      case "UPDATE_CONTACT": // 49: 1:1 favorite/mute/display name
        // param1 = contactMid, param2 = attribute mask (unused:
        // the refresh re-reads name/pin/mute together).
        if (chatMid) this.#scheduleChatDetailRefresh([chatMid], { force: true });
        return;
      case "CHAT_META_SYNC_ALL": // 138: resync every group/room
        void this.#resyncAllChatMeta();
        return;
      default:
        return;
    }
  }

  /** memberCount delta from a membership payload (no fetch). */
  async #adjustMemberCount(
    db: CacheDb,
    chatMid: string,
    delta: number,
  ): Promise<void> {
    await db.updateChat(chatMid, (chat) =>
      chat.memberCount === undefined
        ? undefined
        : {
            ...chat,
            memberCount: Math.max(0, chat.memberCount + delta),
            updatedAt: Date.now(),
          },
    );
  }

  /**
   * CHAT_META_SYNC_ALL (138): full group/room detail resync,
   * batched through the same queue (100 per getChats). The joined
   * set comes from getAllChatMids so chats unknown locally are
   * picked up too; if that call fails the locally known chats are
   * still refreshed (error recovery for a safety-net resync, not
   * an API substitution).
   */
  async #resyncAllChatMeta(): Promise<void> {
    const base = this.#base;
    if (!base?.authToken) return;
    let mids: string[];
    try {
      const joined = await base.talk.getAllChatMids({
        request: { withMemberChats: true },
        syncReason: "INTERNAL",
      });
      mids = (joined.memberChatMids ?? []).filter(
        (id: string) => id.startsWith("c") || id.startsWith("r"),
      );
    } catch {
      const db = await this.#cacheDb();
      mids = (await db.allChats())
        .filter((chat) => chat.type !== "user")
        .map((chat) => chat.mid);
    }
    this.#scheduleChatDetailRefresh(mids, { force: true });
  }

  async #onSquareEvent(event: LINETypes.SquareEvent): Promise<void> {
    // Keep joined-list state current (rename/leave/delete/status...).
    const foldChanged = applySquareEvent(this.#squareSync, event);
    const detail = applySquareDetailEvent(this.#squareSync, event);
    const changed = foldChanged || detail.changed;
    const type = squareEventTypeName(event.type);
    const payload = event.payload ?? ({} as LINETypes.SquareEvent["payload"]);
    // Bot add/remove (33/34): membership + immediate display name in
    // the DB, icon via background getSquareBot (square-bot.ts).
    const botEvent = squareBotEventOf(event);
    if (botEvent) {
      await this.#squareBots.applyBotEvent(botEvent).catch(() => {});
      this.#emit({
        type: "member",
        chatMid: botEvent.squareChatMid,
        mid: botEvent.botMid,
        joined: botEvent.kind === "add",
      });
      this.#emit({ type: "chat-updated", chatMid: botEvent.squareChatMid });
      return;
    }
    if (type === "NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT" || type === "37") {
      // 37: announcement created/deleted in a SquareChat. Payload
      // { squareChatMid, announcementSeq } only; the UI re-lists.
      const chatMid = payload.notifiedUpdateSquareChatAnnouncement?.squareChatMid;
      if (chatMid) {
        this.#emit({ type: "announcements", chatMid, square: true });
      }
      return;
    }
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
      const dto = await this.#toDto(chatMid, raw, {
        unsent: isUnsentSquareState(squareEventSquareMessage(event)?.state),
      });
      // DB is the unread truth: idempotent relative increment. The
      // fold above may have set the server absolute count on the
      // in-memory state; overwrite it with the DB result so the
      // absolute value and a relative +1 never stack (double
      // count), then persist the state back to the DB records.
      const db = await this.#cacheDb();
      const squareMid =
        payload.receiveMessage?.squareMid ??
        this.#squareSync.chats.get(chatMid)?.squareMid;
      const selfMember = squareMid
        ? this.#squareSync.selfMember.get(squareMid)
        : undefined;
      const result = await db.applyMessageEvent(dto, raw, {
        // #toDto normalizes our own squareMemberMid to the profile
        // mid; accept both so own messages never count as unread.
        selfMid: this.#base?.profile?.mid ?? "",
        selfMids: selfMember ? [selfMember] : [],
        square: true,
        squareMid,
        absoluteUnreadIfNewChat:
          typeof payload.notificationMessage?.unreadCount === "number"
            ? payload.notificationMessage.unreadCount
            : undefined,
      });
      const stateChat = this.#squareSync.chats.get(chatMid);
      if (stateChat) {
        stateChat.unreadCount = result.unreadCount;
        Object.assign(stateChat, updateChatWithMessage(stateChat, dto));
        stateChat.unreadCount = result.unreadCount;
      }
      await this.#persistSquareSync().catch(() => {});
      // Unknown bot sender: register membership + resolve the
      // profile in the background (chat-updated on completion
      // reloads the room's members).
      if (isBotMid(dto.fromMid)) {
        void this.#squareBots.noteBotSender(chatMid, dto.fromMid).catch(() => {});
      }
      if (!result.inserted) return;
      this.#emit({ type: "message", message: dto });
      this.#emit({ type: "chat-updated", chatMid });
      return;
    }
    if (type === "NOTIFIED_DESTROY_MESSAGE" || type === "5") {
      const destroy = payload.notifiedDestroyMessage;
      if (destroy?.squareChatMid && destroy?.messageId) {
        await this.#emitUnsent(destroy.squareChatMid, destroy.messageId);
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
        const self = Boolean(read?.sMemberMid && read.sMemberMid === selfMember);
        if (self) {
          await this.#noteOwnRead(chatMid, read?.messageId || undefined, true);
        }
        await this.#persistSquareSync().catch(() => {});
        this.#emit({
          type: "message-read",
          chatMid,
          readerMid: read?.sMemberMid || undefined,
          messageId: read?.messageId || undefined,
          at: toNumber(event.createdTime) ?? Date.now(),
          self,
        });
        this.#emit({ type: "chat-updated", chatMid });
      }
      return;
    }
    if (type === "NOTIFIED_UPDATE_MESSAGE_STATUS" || type === "46") {
      // Reaction status sync: payload.notifiedUpdateMessageStatus
      // { squareChatMid, messageId, messageStatus { type:
      // MESSAGE_REACTION (1), contents.messageReactionStatus {
      // totalCount, countByReactionType, myReaction } } }.
      const update = payload.notifiedUpdateMessageStatus;
      const status = update?.messageStatus?.contents?.messageReactionStatus;
      if (update?.squareChatMid && update?.messageId && status) {
        const chatMid = update.squareChatMid;
        const squareMid = this.#squareSync.chats.get(chatMid)?.squareMid;
        const selfMember = squareMid
          ? this.#squareSync.selfMember.get(squareMid)
          : undefined;
        const ownMid = this.#base?.profile?.mid ?? "";
        await this.#applyReactionUpdate(chatMid, update.messageId, (dto) =>
          reconcileSquareReactionStatus(
            dto,
            status as SquareReactionStatusLike,
            selfMember ? [selfMember] : [],
            ownMid,
          ));
      }
      return;
    }
    if (type === "MUTATE_MESSAGE" || type === "41") {
      // Full SquareMessage snapshot (mock: react reflection).
      // Merge only reactions/text into the stored DTO; an unknown
      // message is not inserted (mutate is not a new-message
      // event) and read state is not clobbered.
      const mutate = payload.mutateMessage;
      const raw = mutate?.squareMessage?.message;
      const chatMid = mutate?.squareChatMid ?? raw?.to;
      if (raw && chatMid) {
        const fresh = messageToDto(raw, { chatMid, e2eeState: "plain" });
        await this.#applyReactionUpdate(chatMid, String(raw.id), (dto) => {
          const next: MessageDto = { ...dto };
          if (fresh.reactions?.length) next.reactions = fresh.reactions;
          else delete next.reactions;
          if (fresh.text !== undefined) next.text = fresh.text;
          if (isUnsentSquareState(mutate?.squareMessage?.state)) {
            next.unsent = true;
          }
          return next;
        });
      }
      return;
    }
    if (
      type === "NOTIFICATION_MESSAGE_REACTION" || type === "47"
      || type === "NOTIFICATION_THREAD_MESSAGE_REACTION" || type === "55"
    ) {
      // Notification payloads only (squareChatMid/messageId/
      // reactorName/type; 55 has no type, neither has a reactor
      // mid): the count update arrives as event 46 above, so
      // applying these too would double-count.
      return;
    }
    if (changed || detail.iconRefreshMid) {
      // Rename / icon / memberCount / mute / leave / delete folds
      // land in the DB records, then chat-updated reloads the lists
      // immediately (the UI coalesces bursts).
      await this.#persistSquareSync().catch(() => {});
      if (detail.chatMid) {
        this.#emit({ type: "chat-updated", chatMid: detail.chatMid });
      } else if (detail.squareMid) {
        // Square-level change: emit per chat of that Square (the
        // UI keys its Square-list reload off m/t chat mids). When
        // the Square is gone and no chats remain, emit for the
        // remaining Square chats so the list still reloads.
        const targets = [...this.#squareSync.chats.values()]
          .filter((chat) => chat.squareMid === detail.squareMid)
          .map((chat) => chat.mid);
        const emitMids = targets.length
          ? targets
          : [...this.#squareSync.chats.keys()];
        if (emitMids.length) {
          for (const chatMid of emitMids) {
            this.#emit({ type: "chat-updated", chatMid });
          }
        } else {
          this.#emit({ type: "chat-updated", chatMid: detail.squareMid });
        }
      }
    }
    if (detail.iconRefreshMid) {
      void this.#refreshSquareChatIcon(detail.iconRefreshMid);
    }
  }

  /**
   * NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_IMAGE (31) carries no new
   * hash (editor only); the APK waits for the full update (12).
   * Fetch just that chat so the icon changes immediately instead.
   */
  async #refreshSquareChatIcon(squareChatMid: string): Promise<void> {
    const base = this.#base;
    if (!base?.authToken) return;
    if (this.#squareIconRefreshInFlight.has(squareChatMid)) return;
    this.#squareIconRefreshInFlight.add(squareChatMid);
    try {
      const res = await base.square.getSquareChat({ squareChatMid });
      if (applyFetchedSquareChat(this.#squareSync, res.squareChat)) {
        await this.#persistSquareSync().catch(() => {});
        this.#emit({ type: "chat-updated", chatMid: squareChatMid });
      }
    } catch {
      // The following NOTIFIED_UPDATE_SQUARE_CHAT (12) carries the
      // new hash; a failed single fetch is not fatal.
    } finally {
      this.#squareIconRefreshInFlight.delete(squareChatMid);
    }
  }

  /**
   * Reaction event -> stored DTO + message-updated emit (the UI
   * chip path). Unknown messages are ignored, matching
   * CacheDb.updateMessage's design: there is no per-message fetch
   * to chase, and the next history fetch carries Message.reactions
   * (Talk) / the reaction status (Square) anyway. No emit when
   * the transform changes nothing (replay / optimistic echo).
   */
  async #applyReactionUpdate(
    chatMid: string,
    messageId: string,
    transform: (dto: MessageDto) => MessageDto,
  ): Promise<void> {
    const key = `${chatMid}:${messageId}`;
    let cached = this.#dtoCache.get(key);
    if (!cached) {
      const db = await this.#cacheDb();
      cached = (await db.getMessage(chatMid, messageId))?.dto;
    }
    if (!cached) return;
    const updated = transform(cached);
    if (JSON.stringify(updated.reactions ?? null)
      === JSON.stringify(cached.reactions ?? null)
      && updated.text === cached.text
      && Boolean(updated.unsent) === Boolean(cached.unsent)) {
      return;
    }
    this.#dtoCache.set(key, updated);
    const db = await this.#cacheDb();
    await db.updateMessage(updated);
    const stateChat = this.#squareSync.chats.get(chatMid);
    if (stateChat?.lastMessage?.id === updated.id) {
      stateChat.lastMessage = updated;
    }
    this.#emit({ type: "message-updated", message: updated });
  }

  async #emitUnsent(chatMid: string, messageId: string): Promise<void> {
    const key = `${chatMid}:${messageId}`;
    let cached = this.#dtoCache.get(key);
    if (!cached) {
      const db = await this.#cacheDb();
      cached = (await db.getMessage(chatMid, messageId))?.dto;
    }
    if (cached) {
      // Unsend only flips the flag: the body stays in the DTO/DB
      // (rendering hides it; renderMessage hooks receive it).
      const updated: MessageDto = { ...cached, unsent: true };
      this.#dtoCache.set(key, updated);
      const db = await this.#cacheDb();
      await db.updateMessage(updated);
      const stateChat = this.#squareSync.chats.get(chatMid);
      if (stateChat?.lastMessage?.id === updated.id) {
        stateChat.lastMessage = updated;
      }
      this.#emit({ type: "message-updated", message: updated });
    }
    this.#emit({ type: "chat-updated", chatMid });
  }
}

// ----------------------------------------------------------------- helpers ---

/** Strip DB-only fields before handing a chat record to the UI. */
function chatRecordToDto(record: ChatRecord): ChatDto {
  const {
    lastDeliveredMessageId: _delivered,
    lastReadMessageId: _read,
    inputText: _input,
    updatedAt: _updated,
    detailFetchedAt: _detail,
    historyComplete: _history,
    ...dto
  } = record;
  return dto;
}

function contactRecordToDto(record: ContactRecord): UserDto {
  const { updatedAt: _updated, ...dto } = record;
  return dto;
}

function squareRecordToDto(record: SquareRecord): SquareDto {
  const { updatedAt: _updated, iconBackfillAttempted: _icon, ...dto } = record;
  return dto;
}

function squareChatRecordToDto(record: SquareChatRecord): SquareChatDto {
  const {
    lastSyncToken: _token,
    readUp: _readUp,
    updatedAt: _updated,
    iconBackfillAttempted: _icon,
    historyComplete: _history,
    historyAnchor: _anchor,
    ...dto
  } = record;
  return dto;
}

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
  return squareEventSquareMessage(event)?.message;
}

function squareEventSquareMessage(
  event: LINETypes.SquareEvent,
): LINETypes.SquareMessage | undefined {
  const payload = event.payload;
  return (
    payload?.receiveMessage?.squareMessage ??
    payload?.sendMessage?.squareMessage ??
    payload?.notificationMessage?.squareMessage
  );
}

/** SquareMessageState UNSENT (4); DELETED/FORBIDDEN are not unsend. */
function isUnsentSquareState(state: unknown): boolean {
  return state === 4 || state === "UNSENT";
}

/**
 * Numeric OpType -> name, for operations that arrive with a numeric
 * type (the thrift layer usually renames them, but not on every
 * path: JOIN/LEAVE 60/61 were missing here and silently dropped).
 * Covers every type #onTalkOperation handles.
 */
const OPERATION_TYPE_BY_NUMBER: Record<number, string> = {
  25: "SEND_MESSAGE",
  26: "RECEIVE_MESSAGE",
  27: "SEND_MESSAGE_RECEIPT",
  28: "RECEIVE_MESSAGE_RECEIPT",
  30: "RECEIVE_ANNOUNCEMENT",
  40: "SEND_CHAT_CHECKED",
  41: "SEND_CHAT_REMOVED",
  49: "UPDATE_CONTACT",
  55: "NOTIFIED_READ_MESSAGE",
  60: "NOTIFIED_JOIN_CHAT",
  61: "NOTIFIED_LEAVE_CHAT",
  64: "DESTROY_MESSAGE",
  65: "NOTIFIED_DESTROY_MESSAGE",
  80: "UPDATE_ROOM",
  120: "CREATE_CHAT",
  121: "UPDATE_CHAT",
  122: "NOTIFIED_UPDATE_CHAT",
  123: "INVITE_INTO_CHAT",
  124: "NOTIFIED_INVITE_INTO_CHAT",
  125: "CANCEL_CHAT_INVITATION",
  126: "NOTIFIED_CANCEL_CHAT_INVITATION",
  127: "DELETE_SELF_FROM_CHAT",
  128: "NOTIFIED_DELETE_SELF_FROM_CHAT",
  129: "ACCEPT_CHAT_INVITATION",
  130: "NOTIFIED_ACCEPT_CHAT_INVITATION",
  131: "REJECT_CHAT_INVITATION",
  132: "DELETE_OTHER_FROM_CHAT",
  133: "NOTIFIED_DELETE_OTHER_FROM_CHAT",
  137: "SEND_CHAT_HIDDEN",
  138: "CHAT_META_SYNC_ALL",
  139: "SEND_REACTION",
  140: "NOTIFIED_SEND_REACTION",
  158: "EDIT_MESSAGE",
  159: "NOTIFIED_EDIT_MESSAGE",
};

export function operationTypeName(type: LINETypes.Operation["type"]): string {
  return typeof type === "number" ? (OPERATION_TYPE_BY_NUMBER[type] ?? String(type)) : String(type);
}

/** Operation param mid list: multiple mids are \x1e-separated. */
export function parseMidList(param: string | undefined): string[] {
  if (!param) return [];
  return param.split("\x1e").map((mid) => mid.trim()).filter(Boolean);
}

// ------------------------------------------------------------- reactions ---
// Talk SEND_REACTION (139, own) / NOTIFIED_SEND_REACTION (140, other)
// operation format, from the APK 26.18.2 processors is8/m4 (139) and
// is8/l2 (140) plus their shared parser ms8/b$a:
//   param1 = messageId (decimal string)
//   param2 = JSON string {"chatMid": "...", "curr": {...}}
//            curr absent/null = reaction cancelled.
//            curr.predefinedReactionType = MessageReactionType int
//              (2 NICE .. 7 OMG; the APK map im8/g3 has only these 6)
//            curr.paidReactionType = {productId, emojiId,
//              resourceType: "STATIC"|"ANIMATION", version}
//              (sj3/f$a serializer field names)
//   param3 = reactor mid (140 only; 139's actor is the profile)
//   createdTime = reaction time
// Square has no per-reactor sync event: NOTIFIED_UPDATE_MESSAGE_
// STATUS (46) carries SquareMessageReactionStatus {totalCount,
// countByReactionType, myReaction} (aggregate + own), while
// NOTIFICATION_MESSAGE_REACTION (47) / _THREAD_ (55) are
// notification payloads (reactorName only, 55 not even the type),
// so counts are applied from 46 only -- applying 47 too would
// double-count. MUTATE_MESSAGE (41) carries the full SquareMessage
// (mock emits it on react; real-server use unverified), so its
// reactions list replaces the stored one when present.

export type ReactionEntry = NonNullable<MessageDto["reactions"]>[number];

const REACTION_NAME_BY_NUMBER: Record<number, string> = {
  2: "NICE", 3: "LOVE", 4: "FUN", 5: "AMAZING", 6: "SAD", 7: "OMG",
};

/** MessageReactionType (name, number or numeric string) -> UI emoji. */
export function reactionEmojiOf(type: unknown): string | undefined {
  if (typeof type === "number") {
    const name = REACTION_NAME_BY_NUMBER[type];
    return name ? REACTION_EMOJI[name] : undefined;
  }
  if (typeof type === "string") {
    if (type in REACTION_EMOJI) return REACTION_EMOJI[type];
    const num = Number(type);
    if (Number.isInteger(num)) return reactionEmojiOf(num);
  }
  return undefined;
}

export interface TalkReactionEvent {
  chatMid: string;
  messageId: string;
  actorMid: string;
  /** New reaction entry, or null when cancelled. */
  entry: ReactionEntry | null;
}

/**
 * Parse a 139/140 operation. Returns null for anything that does
 * not match the APK format (missing ids, unparseable JSON, unknown
 * reaction kind) so the caller drops it instead of guessing.
 */
export function parseTalkReactionOperation(
  operation: LINETypes.Operation,
  selfMid: string | undefined,
): TalkReactionEvent | null {
  const type = operationTypeName(operation.type);
  if (type !== "SEND_REACTION" && type !== "NOTIFIED_SEND_REACTION") return null;
  const messageId = operation.param1;
  const actorMid = type === "SEND_REACTION" ? selfMid : operation.param3;
  if (!messageId || !actorMid || !operation.param2) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(operation.param2);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { chatMid, curr } = parsed as { chatMid?: unknown; curr?: unknown };
  if (typeof chatMid !== "string" || !chatMid) return null;
  // Operation.createdTime is the reaction time (APK processors);
  // normalizeTimestampMs handles bigint/string/second forms.
  const atMillis = normalizeTimestampMs(operation.createdTime) || undefined;
  if (curr === undefined || curr === null) {
    return { chatMid, messageId, actorMid, entry: null };
  }
  if (typeof curr !== "object") return null;
  const currObj = curr as Record<string, unknown>;
  const paid = currObj.paidReactionType as Record<string, unknown> | undefined;
  if (paid && typeof paid === "object" && paid.productId && paid.emojiId) {
    const productId = String(paid.productId);
    const emojiId = String(paid.emojiId);
    return {
      chatMid,
      messageId,
      actorMid,
      entry: {
        mid: actorMid,
        reaction: "",
        atMillis,
        paid: {
          productId,
          emojiId,
          resourceType: paid.resourceType ? String(paid.resourceType) : undefined,
          version: paid.version !== undefined ? Number(paid.version) : undefined,
          imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${productId}/android/${emojiId}.png`,
        },
      },
    };
  }
  const predefined = currObj.predefinedReactionType;
  if (predefined !== undefined) {
    // ALL (0) / UNDO (1) never appear in curr per the APK map;
    // treat them as a cancel rather than inventing a chip.
    if (predefined === 0 || predefined === 1 || predefined === "0" || predefined === "1"
      || predefined === "ALL" || predefined === "UNDO") {
      return { chatMid, messageId, actorMid, entry: null };
    }
    const emoji = reactionEmojiOf(predefined);
    if (!emoji) return null;
    return { chatMid, messageId, actorMid, entry: { mid: actorMid, reaction: emoji, atMillis } };
  }
  return null;
}

/**
 * Replace one actor's reaction (1 message = 1 reaction per user):
 * the optimistic own update and the 139 echo, or a replayed 140,
 * therefore never double-count. entry null removes the actor.
 */
export function applyReactionEntry(
  dto: MessageDto,
  actorMid: string,
  entry: ReactionEntry | null,
): MessageDto {
  const others = (dto.reactions ?? []).filter((r) => r.mid !== actorMid);
  const reactions = entry ? [...others, entry] : others;
  const next: MessageDto = { ...dto };
  if (reactions.length) next.reactions = reactions;
  else delete next.reactions;
  return next;
}

/** Placeholder mid for a Square reactor the aggregate status cannot name. */
export const SQUARE_REACTION_PLACEHOLDER_PREFIX = "square-reaction:";

export interface SquareReactionStatusLike {
  totalCount?: number;
  countByReactionType?: Record<string, number> | Map<unknown, number>;
  myReaction?: {
    type?: unknown;
    reactor?: { squareMemberMid?: string };
    createdAt?: unknown;
    updatedAt?: unknown;
  } | null;
  // Fid-keyed shape: linejs' MessageStatusContents union decoded
  // messageReactionStatus as _any (raw {1: total, 2: counts,
  // 3: myReaction {1: type, 2: reactor {1: squareMemberMid}}})
  // until the type table named SquareMessageReactionStatus.
  // Accept both so either vendor snapshot works.
  1?: number;
  2?: Record<string, number>;
  3?: Record<string, unknown> | null;
}

/**
 * Reconcile a Square message's reactions with the aggregate
 * SquareMessageReactionStatus from event 46: counts per type are
 * exact, own reaction comes from myReaction, known reactor mids
 * are kept up to the count, and any remainder (reactors never
 * seen individually) becomes placeholder entries so the chips
 * show the server count. A later history fetch / MUTATE_MESSAGE
 * with the real list replaces the placeholders. Paid entries
 * (Talk-only; should not occur here) are left untouched.
 */
export function reconcileSquareReactionStatus(
  dto: MessageDto,
  status: SquareReactionStatusLike,
  selfMids: string[],
  ownMid: string,
): MessageDto {
  const totalCount = status.totalCount ?? status[1];
  const rawMyReaction = status.myReaction ?? (status[3]
    ? {
        type: status[3][1],
        createdAt: status[3][3],
        updatedAt: status[3][4],
        reactor: {
          squareMemberMid: (status[3][2] as Record<string, unknown> | undefined)
            ?.squareMemberMid as string | undefined
            ?? (status[3][2] as Record<string, unknown> | undefined)?.[1] as
              string | undefined,
        },
      }
    : undefined);
  const counts = new Map<string, number>();
  const rawCounts = status.countByReactionType ?? status[2];
  const entries: [unknown, unknown][] = rawCounts instanceof Map
    ? [...rawCounts.entries()]
    : Object.entries(rawCounts ?? {});
  for (const [key, value] of entries) {
    const emoji = reactionEmojiOf(key);
    const count = Number(value);
    if (emoji && Number.isFinite(count) && count > 0) {
      counts.set(emoji, (counts.get(emoji) ?? 0) + count);
    }
  }
  if (!counts.size) {
    // No per-type breakdown: only a zero total is unambiguous.
    if (totalCount === 0 && !rawMyReaction) {
      const next: MessageDto = { ...dto };
      delete next.reactions;
      return next;
    }
    return dto;
  }
  const myEmoji = rawMyReaction ? reactionEmojiOf(rawMyReaction.type) : undefined;
  const ownMids = new Set([...selfMids, ownMid].filter(Boolean));
  if (rawMyReaction?.reactor?.squareMemberMid) {
    ownMids.add(rawMyReaction.reactor.squareMemberMid);
  }
  const existing = dto.reactions ?? [];
  const paid = existing.filter((r) => r.paid);
  const known = existing.filter(
    (r) => !r.paid && !ownMids.has(r.mid)
      && !r.mid.startsWith(SQUARE_REACTION_PLACEHOLDER_PREFIX),
  );
  const reactions: ReactionEntry[] = [...paid];
  if (myEmoji && ownMid) {
    // Keep the optimistic entry's time when the status carries none.
    const ownExisting = existing.find((r) => ownMids.has(r.mid) && !r.paid);
    const atMillis = normalizeTimestampMs(
      rawMyReaction?.updatedAt ?? rawMyReaction?.createdAt,
    ) || ownExisting?.atMillis;
    reactions.push({ mid: ownMid, reaction: myEmoji, atMillis });
  }
  for (const [emoji, count] of counts) {
    let remaining = count - (myEmoji === emoji && ownMid ? 1 : 0);
    for (const entry of known) {
      if (remaining <= 0) break;
      if (entry.reaction !== emoji) continue;
      reactions.push(entry);
      remaining--;
    }
    for (let i = 0; remaining > 0; i++, remaining--) {
      reactions.push({
        mid: `${SQUARE_REACTION_PLACEHOLDER_PREFIX}${emoji}:${i}`,
        reaction: emoji,
      });
    }
  }
  const next: MessageDto = { ...dto };
  if (reactions.length) next.reactions = reactions;
  else delete next.reactions;
  return next;
}

/** Displayed chat-detail fields differ (drives chat-updated emit). */
function chatDetailChanged(prev: ChatRecord, next: ChatRecord): boolean {
  return (
    prev.name !== next.name ||
    prev.pictureUrl !== next.pictureUrl ||
    prev.memberCount !== next.memberCount ||
    prev.pinned !== next.pinned ||
    prev.muted !== next.muted ||
    prev.hidden !== next.hidden ||
    prev.isOfficial !== next.isOfficial
  );
}

/**
 * Numeric SquareEventType -> name for the types handled here.
 * square-sync.ts has its own table for the fold; it lacks 31
 * (profile image), so the backend keeps this complete-for-its-use
 * copy instead of editing the fold module.
 */
const SQUARE_EVENT_TYPE_BY_NUMBER: Record<number, string> = {
  0: "RECEIVE_MESSAGE",
  1: "SEND_MESSAGE",
  2: "NOTIFIED_JOIN_SQUARE_CHAT",
  3: "NOTIFIED_INVITE_INTO_SQUARE_CHAT",
  4: "NOTIFIED_LEAVE_SQUARE_CHAT",
  5: "NOTIFIED_DESTROY_MESSAGE",
  6: "NOTIFIED_MARK_AS_READ",
  8: "NOTIFIED_UPDATE_SQUARE",
  9: "NOTIFIED_UPDATE_SQUARE_STATUS",
  11: "NOTIFIED_UPDATE_SQUARE_MEMBER",
  12: "NOTIFIED_UPDATE_SQUARE_CHAT",
  13: "NOTIFIED_UPDATE_SQUARE_CHAT_STATUS",
  14: "NOTIFIED_UPDATE_SQUARE_CHAT_MEMBER",
  15: "NOTIFIED_CREATE_SQUARE_MEMBER",
  16: "NOTIFIED_CREATE_SQUARE_CHAT_MEMBER",
  18: "NOTIFIED_SHUTDOWN_SQUARE",
  19: "NOTIFIED_KICKOUT_FROM_SQUARE",
  20: "NOTIFIED_DELETE_SQUARE_CHAT",
  26: "NOTIFICATION_KICKED_OUT",
  27: "NOTIFICATION_SQUARE_DELETE",
  28: "NOTIFICATION_SQUARE_CHAT_DELETE",
  29: "NOTIFICATION_MESSAGE",
  30: "NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_NAME",
  31: "NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_IMAGE",
  33: "NOTIFIED_ADD_BOT",
  34: "NOTIFIED_REMOVE_BOT",
  37: "NOTIFIED_UPDATE_SQUARE_CHAT_ANNOUNCEMENT",
  38: "NOTIFIED_UPDATE_SQUARE_CHAT_MAX_MEMBER_COUNT",
  41: "MUTATE_MESSAGE",
  46: "NOTIFIED_UPDATE_MESSAGE_STATUS",
  47: "NOTIFICATION_MESSAGE_REACTION",
  55: "NOTIFICATION_THREAD_MESSAGE_REACTION",
};

export function squareEventTypeName(
  type: LINETypes.SquareEvent["type"],
): string {
  return typeof type === "number"
    ? (SQUARE_EVENT_TYPE_BY_NUMBER[type] ?? String(type))
    : String(type);
}

export interface SquareDetailResult {
  /** Detail fields on the state changed (persist + emit). */
  changed: boolean;
  /** Affected SquareChat, for the chat-updated emit target. */
  chatMid?: string;
  /** Affected Square (square-level change), emit target fallback. */
  squareMid?: string;
  /** Icon changed without a hash in the payload (31): refetch it. */
  iconRefreshMid?: string;
}

/**
 * Square chat-detail fold for payloads applySquareEvent
 * (square-sync.ts) does not cover: memberCount (13, and the create
 * status in 16), own mute (14, and the create member in 16),
 * profile-name rename (30; the fold reads a `name` field the real
 * payload does not carry -- it is `updatedChatName`), and the
 * icon-change signal (31, no hash: caller refetches that chat).
 * Also reports the emit target for every list-changing event so
 * fold changes reload the UI immediately. Runs after
 * applySquareEvent; never resurrects a chat the fold removed.
 */
export function applySquareDetailEvent(
  state: SquareSyncState,
  event: LINETypes.SquareEvent,
): SquareDetailResult {
  const type = squareEventTypeName(event.type);
  const payload = event.payload ?? ({} as LINETypes.SquareEvent["payload"]);
  const applyMute = (
    chat: SquareChatDto,
    notificationForMessage: boolean | undefined,
  ): boolean => {
    if (notificationForMessage === undefined) return false;
    const muted = notificationForMessage ? undefined : true;
    if (chat.muted === muted) return false;
    chat.muted = muted;
    return true;
  };
  switch (type) {
    case "NOTIFIED_UPDATE_SQUARE_CHAT_STATUS": { // 13
      const p = payload.notifiedUpdateSquareChatStatus;
      const chat = p?.squareChatMid ? state.chats.get(p.squareChatMid) : undefined;
      if (!chat) return { changed: false, chatMid: p?.squareChatMid };
      const memberCount = p?.statusWithoutMessage?.memberCount;
      const changed =
        typeof memberCount === "number" && chat.memberCount !== memberCount;
      if (changed) chat.memberCount = memberCount;
      return { changed, chatMid: chat.mid };
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT_MEMBER": { // 14
      const p = payload.notifiedUpdateSquareChatMember;
      const chatMid = p?.squareChatMid ?? p?.squareChatMember?.squareChatMid;
      const chat = chatMid ? state.chats.get(chatMid) : undefined;
      // No chat: LEFT already removed it in the fold; the caller
      // still emits so the list drops it immediately.
      if (!chat) return { changed: false, chatMid };
      const member = p?.squareChatMember;
      const self = state.selfMember.get(chat.squareMid);
      if (self && member?.squareMemberMid && member.squareMemberMid !== self) {
        return { changed: false, chatMid };
      }
      return {
        changed: applyMute(chat, member?.notificationForMessage),
        chatMid,
      };
    }
    case "NOTIFIED_CREATE_SQUARE_CHAT_MEMBER": { // 16
      const p = payload.notifiedCreateSquareChatMember;
      const chatMid = p?.chat?.squareChatMid;
      const chat = chatMid ? state.chats.get(chatMid) : undefined;
      if (!chat) return { changed: false, chatMid };
      let changed = applyMute(chat, p?.chatMember?.notificationForMessage);
      const memberCount = p?.chatStatus?.otherStatus?.memberCount;
      if (typeof memberCount === "number" && chat.memberCount !== memberCount) {
        chat.memberCount = memberCount;
        changed = true;
      }
      return { changed, chatMid };
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_NAME": { // 30
      const p = payload.notifiedUpdateSquareChatProfileName;
      const chat = p?.squareChatMid ? state.chats.get(p.squareChatMid) : undefined;
      if (!chat || !p?.updatedChatName) {
        return { changed: false, chatMid: p?.squareChatMid };
      }
      const changed = chat.name !== p.updatedChatName;
      chat.name = p.updatedChatName;
      return { changed, chatMid: chat.mid };
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT_PROFILE_IMAGE": { // 31
      const p = payload.notifiedUpdateSquareChatProfileImage;
      const chatMid = p?.squareChatMid;
      return {
        changed: false,
        chatMid,
        iconRefreshMid: chatMid && state.chats.has(chatMid) ? chatMid : undefined,
      };
    }
    case "NOTIFIED_UPDATE_SQUARE_CHAT": // 12: rename/icon, fold-applied
      return {
        changed: false,
        chatMid: payload.notifiedUpdateSquareChat?.squareChat?.squareChatMid,
      };
    case "NOTIFIED_DELETE_SQUARE_CHAT": // 20
      return {
        changed: false,
        chatMid: payload.notifiedDeleteSquareChat?.squareChat?.squareChatMid,
      };
    case "NOTIFICATION_SQUARE_CHAT_DELETE": // 28
      return {
        changed: false,
        chatMid: payload.notificationSquareChatDelete?.squareChatMid,
      };
    case "NOTIFIED_LEAVE_SQUARE_CHAT": // 4
      return {
        changed: false,
        chatMid: payload.notifiedLeaveSquareChat?.squareChatMid,
      };
    case "NOTIFIED_KICKOUT_FROM_SQUARE": // 19
      return {
        changed: false,
        chatMid: payload.notifiedKickoutFromSquare?.squareChatMid,
      };
    case "NOTIFIED_UPDATE_SQUARE": // 8
      return {
        changed: false,
        squareMid: payload.notifiedUpdateSquare?.square?.mid,
      };
    case "NOTIFIED_UPDATE_SQUARE_STATUS": // 9
      return {
        changed: false,
        squareMid: payload.notifiedUpdateSquareStatus?.squareMid,
      };
    case "NOTIFIED_UPDATE_SQUARE_MEMBER": // 11
      return {
        changed: false,
        squareMid: payload.notifiedUpdateSquareMember?.squareMid,
      };
    case "NOTIFIED_CREATE_SQUARE_MEMBER": // 15
      return {
        changed: false,
        squareMid: payload.notifiedCreateSquareMember?.square?.mid,
      };
    case "NOTIFIED_SHUTDOWN_SQUARE": // 18
      return {
        changed: false,
        squareMid: payload.notifiedShutdownSquare?.square?.mid,
      };
    case "NOTIFICATION_SQUARE_DELETE": // 27
      return {
        changed: false,
        squareMid: payload.notificationSquareDelete?.squareMid,
      };
    case "NOTIFICATION_KICKED_OUT": // 26
      return {
        changed: false,
        squareMid: payload.notificationKickedOut?.squareMid,
      };
    default:
      return { changed: false };
  }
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
