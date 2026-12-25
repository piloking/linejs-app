import {
  LiffConsentRequiredError,
  type BackendEvent,
  type LineBackend,
  type MessageDto,
  parseNoteScope,
  type RawTarget,
} from "../backend/types";
import { logEvent, logStore } from "../debug/log";
import {
  buildLiffContext,
  hasLiffGrant,
  LIFF_SCOPE_DESCRIPTIONS,
  rememberLiffGrant,
  type LiffContextRequest,
} from "./liff";
import { sanitizeRaw } from "./raw";
import { coerceOption, defaultOptions, parseManifest, validateWebManifest } from "./manifest";
import {
  toLineChat,
  toLineContact,
  toLineMessage,
  toLineProfile,
  toLineSquare,
  toLineSquareChat,
  toSquareMember,
  toSquareMessage,
} from "./normalize";
import type { ExtensionStore } from "./store";
import {
  EVENT_SCOPES,
  HOOK_SCOPES,
  ScopeError,
  type BeforeMarkReadResult,
  type BeforeOpenUriKind,
  type BeforeOpenUriPayload,
  type BeforeOpenUriResult,
  type BeforeSendResult,
  type ButtonContext,
  type DisplayNameResult,
  type ExtCustomTab,
  type ExtManifest,
  type ExtEventType,
  type GuestMessage,
  type GuestTransport,
  type HookName,
  type InstalledExtension,
  type RenderMessageResult,
  type Scope,
  THEME_ICON_SLOTS,
  type ThemeIconSet,
} from "./types";
import { parseWebExtensionUrl } from "./web";
import { readZip } from "./zip";
import {
  MAX_THEME_IMAGES_TOTAL_BYTES,
  MAX_THEME_ZIP_BYTES,
  convertThemeZip,
  themeImagesTotalBytes,
  validateThemeImagesInput,
  type ThemeImageSlot,
} from "../theme/convert";
import {
  resolveSavedThemeFont,
  validateThemeFontInput,
  type ThemeFont,
} from "../theme/font";

export interface LiffApprovalInput {
  extName: string;
  liffId: string;
  scopes: string[];
  contextMid?: string;
  contextKind?: string;
  includeContextToken: boolean;
  runtimeLabel: string;
  /** "token": hand tokens to the extension. "open": host overlay
   * display only. "api": host-side API proxy (liff.fetch); for both
   * "open" and "api" tokens never reach the extension. */
  purpose: "token" | "open" | "api";
}

export interface HostUi {
  toast(text: string, extName: string): void;
  confirm(input: { title: string; body?: string }, extName: string): Promise<boolean>;
  /** LIFF token approval dialog; falls back to confirm() when absent. */
  confirmLiff?(input: LiffApprovalInput): Promise<{ approved: boolean; remember: boolean }>;
  /** Open an external URL (LIFF consent page) after user approval. */
  openExternal?(url: string): void;
  /** Show the LIFF page in the host overlay (liff.open). The overlay
   * issues its own token; nothing is handed to the extension. */
  openLiff?(input: { liffId: string; contextMid?: string }): void;
  openPanel(extId: string): void;
  closePanel(extId: string): void;
  /**
   * 拡張着せ替えデータ（本体保持の単一データ）の現在値。
   * 表示に使うかどうかは設定（拡張着せ替え表示中のみ）で決まる。
   * null = 未設定（ライト（標準）へフォールバック）。
   */
  applyExtensionTheme(data: ExtensionThemeData | null): void;
  applyTabsVisibility(extId: string, visibility: Record<string, boolean>): void;
  clipboardWriteText(text: string): Promise<void>;
  clipboardWriteImage(mime: string, dataBase64: string): Promise<void>;
  notify(title: string, body?: string): Promise<void>;
}

/** 着せ替えパッケージ（theme.json変換結果 / スロット画像）。 */
export interface ThemePackage {
  variables: Record<string, string>;
  images: Partial<Record<ThemeImageSlot, Blob>>;
  name?: string;
  /** 互換候補で埋まったスロット名（拡張着せ替えの解決結果のみ）。 */
  compatSlots?: string[];
}

/**
 * 拡張着せ替えデータ。本体が単一保持し、拡張は ZIP 適用 /
 * setXX / clear で操作するだけ。ライト（標準）・ダーク
 * （ブラック）は本体所有で書き換え不能（このデータとは別）。
 * 拡張を無効化・削除しても消えない。
 */
export interface ExtensionThemeData {
  /** ZIP適用の解決結果（再変換用にZIP自体も保持）。 */
  zip?: Blob;
  name?: string;
  variables: Record<string, string>;
  images: Partial<Record<ThemeImageSlot, Blob>>;
  /** ui.setTheme の色変数。 */
  cssVariables: Record<string, string>;
  /** ui.setIcons のアイコン。 */
  icons: ThemeIconSet;
  /** 互換アイコン（VOOM→オープンチャット等）の流用許可。既定 false。 */
  compatIcons: boolean;
  /** 現在の画像のうち互換候補で埋まっているスロット名。 */
  compatSlots: string[];
  /**
   * ui.setThemeFont のフォント。ZIP・色変数・アイコンとは独立した
   * 要素で、applyThemeZip / clearThemeImages / clearTheme /
   * clearIcons では消えない（clearThemeFont と設定画面の解除のみ）。
   */
  font?: ThemeFont;
  updatedBy?: string;
  updatedAt?: number;
}

export function emptyExtensionThemeData(): ExtensionThemeData {
  return {
    variables: {}, images: {}, cssVariables: {}, icons: {},
    compatIcons: false, compatSlots: [],
  };
}

export function extensionThemeDataIsEmpty(data: ExtensionThemeData): boolean {
  // compatIcons=true のみ（ZIP無しで設定だけ保持）も永続化対象。
  return !data.compatIcons && !data.zip && !data.name && !data.font
    && !Object.keys(data.variables).length
    && !Object.keys(data.images).length
    && !Object.keys(data.cssVariables).length
    && !Object.keys(data.icons).length;
}

/** 本体保持データの kv 名前空間（拡張IDとしては使えない形）。 */
export const HOST_KV_ID = "__host__";
const EXTENSION_THEME_KV_KEY = "__extensionTheme";

export type TransportFactory = (record: InstalledExtension) => GuestTransport;

export interface HostOptions {
  backend: LineBackend;
  store: ExtensionStore;
  ui: HostUi;
  createTransport: TransportFactory;
  hookTimeoutMs?: number;
  /** Guest must announce guest-ready within this long or it is restarted. */
  guestReadyTimeoutMs?: number;
  /** Consecutive start/handshake failures before giving up (toast). */
  maxStartAttempts?: number;
  /** Base delay for start-failure retries (doubled per failure). */
  startRetryDelayMs?: number;
  /** Queued button click waits this long for guest-ready before restart. */
  clickTimeoutMs?: number;
  /** "Chrome拡張版" / "ブックマークレット版" for approval dialogs. */
  runtimeLabel?: string;
  /** fetch implementation for network scope / sticker images (tests). */
  fetchFn?: typeof fetch;
}

interface PendingClick {
  buttonId: string;
  context: ButtonContext;
  timer: ReturnType<typeof setTimeout> | null;
  /** Already restarted the guest once for this click. */
  retried: boolean;
}

interface Running {
  record: InstalledExtension;
  transport: GuestTransport;
  hooks: Set<HookName>;
  hookWaiters: Map<number, { resolve: (v: unknown) => void }>;
  /** Guest SDK accepted the port (guest-ready). False = still loading
   *  or the guest document never ran (e.g. CSP-blocked). */
  ready: boolean;
  startedAt: number;
  readyTimer: ReturnType<typeof setTimeout> | null;
  pendingClicks: PendingClick[];
}

const METHOD_SCOPES: Record<string, Scope | null> = {
  "profile.me": "profile.read",
  "friends.list": "friends.read",
  "friends.searchByMid": "friends.read",
  "friends.search": "friends.read",
  "talk.listChats": "talk.read",
  "talk.listMessages": "talk.read",
  "talk.listMembers": "talk.read",
  "talk.getStickerImage": "talk.read",
  "talk.sendText": "talk.write",
  "talk.sendSticker": "talk.write",
  "talk.markRead": "talk.write",
  "talk.react": "talk.write",
  "talk.unsend": "talk.write",
  "square.list": "square.read",
  "square.listChats": "square.read",
  "square.listMessages": "square.read",
  "square.listMembers": "square.read",
  "square.sendText": "square.write",
  "square.markRead": "square.write",
  "square.react": "square.write",
  "square.unsend": "square.write",
  "note.list": "note.read",
  "note.get": "note.read",
  "note.create": "note.write",
  "note.update": "note.write",
  "note.delete": "note.write",
  "note.createComment": "note.write",
  "note.like": "note.write",
  "note.unlike": "note.write",
  "storage.get": "storage",
  "storage.set": "storage",
  "storage.delete": "storage",
  "storage.keys": "storage",
  "options.getAll": null,
  "options.set": null,
  "assets.getDataUrl": null,
  "ui.toast": "ui.toast",
  "ui.confirm": "ui.confirm",
  "ui.openPanel": "ui.panel",
  "ui.closePanel": "ui.panel",
  "ui.setTheme": "ui.theme",
  "ui.clearTheme": "ui.theme",
  "ui.applyThemeZip": "ui.themeImages",
  "ui.setThemeCompatIcons": "ui.themeImages",
  "ui.setThemeImages": "ui.themeImages",
  "ui.clearThemeImages": "ui.themeImages",
  // フォントも拡張着せ替えデータへのバイナリ適用で、危険度・対象が
  // テーマ画像と同じため新スコープは作らず ui.themeImages に含める
  // （既存の承認で使え、再承認も不要）。
  "ui.setThemeFont": "ui.themeImages",
  "ui.getThemeFont": "ui.themeImages",
  "ui.clearThemeFont": "ui.themeImages",
  "ui.setIcons": "ui.theme",
  "ui.clearIcons": "ui.theme",
  "ui.setTabsVisibility": "ui.tabs",
  "clipboard.writeText": "clipboard.write",
  "clipboard.writeImage": "clipboard.write",
  "network.fetch": "network",
  "notifications.show": "notifications",
  "debug.getRaw": "debug.raw",
  "debug.getLogs": "debug.logs",
  "liff.requestToken": "liff.token",
  "liff.open": "liff.token",
  "liff.fetch": "liff.token",
  "ui.addTab": "ui.customTab",
  "ui.removeTab": "ui.customTab",
  "ui.setTabBadge": "ui.customTab",
};

const isSquareChatMid = (mid: string) => mid.startsWith("m") || mid.startsWith("t");
const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new Error(`parameter ${name} (string) is required`);
  return v;
};

// ------------------------------------------------------------ liff.fetch --

/**
 * Strict destination allowlist for the liff.fetch API proxy. The host
 * attaches the LIFF accessToken, so the extension may only reach the
 * two LINE API surfaces that accept it, on their known path prefixes:
 *   poll:   https://w.line.me/poll/ajax/*
 *   square: https://square-api.line.me/{smw,sm/api,smsm}/*
 * Anything else (other host/path, non-https, explicit port, userinfo,
 * encoded dot/slash/backslash that could escape the prefix after
 * server-side decoding) is rejected before approval/token issuance.
 */
function liffFetchTarget(url: URL): "poll" | "square" {
  const reject = (): never => {
    throw new Error(
      `liff.fetch destination not allowed: ${url.protocol}//${url.host}${url.pathname} ` +
      "(allowed: https://w.line.me/poll/ajax/*, " +
      "https://square-api.line.me/smw/*, /sm/api/*, /smsm/*)",
    );
  };
  if (url.protocol !== "https:" || url.port || url.username || url.password) reject();
  if (/%2[ef]|%5c/i.test(url.pathname)) reject();
  if (url.hostname === "w.line.me" && url.pathname.startsWith("/poll/ajax/")) return "poll";
  if (url.hostname === "square-api.line.me" &&
    ["/smw/", "/sm/api/", "/smsm/"].some((prefix) => url.pathname.startsWith(prefix))) {
    return "square";
  }
  return reject();
}

/**
 * Extension-supplied headers that never reach the wire: credential
 * headers (the host injects its own token; an extension must not
 * smuggle another one or cookies) and every host-managed header name,
 * so a differently-cased duplicate cannot merge with the host value
 * when fetch builds the Headers object.
 */
const LIFF_FETCH_STRIPPED_HEADERS = new Set([
  "authorization", "x-liff-token", "x-line-channeltoken", "cookie",
  "x-line-chat-id", "x-line-square-id", "region", "x-line-accept-language",
]);

export class ExtensionHost {
  #backend: LineBackend;
  #store: ExtensionStore;
  #ui: HostUi;
  #createTransport: TransportFactory;
  #hookTimeoutMs: number;
  #guestReadyTimeoutMs: number;
  #maxStartAttempts: number;
  #startRetryDelayMs: number;
  #clickTimeoutMs: number;
  #disposed = false;
  #started = false;
  /** Consecutive start/handshake failures per extension (reset on ready). */
  #failures = new Map<string, number>();
  #retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** guest-lost restart timestamps, to cap reload loops. */
  #lostRestarts = new Map<string, number[]>();
  #fetchFn: typeof fetch;
  #runtimeLabel: string;
  #unsubscribeLog: (() => void) | null = null;
  #records = new Map<string, InstalledExtension>();
  #running = new Map<string, Running>();
  #listeners = new Set<() => void>();
  #nextHookId = 1;
  #unsubscribe: (() => void) | null = null;
  #nameCache = new Map<string, string>();
  #renderCache = new Map<string, RenderMessageResult>();
  openPanelId: string | null = null;
  #dynamicTabs = new Map<string, ExtCustomTab[]>();
  #tabBadges = new Map<string, number>();
  /** 拡張着せ替えデータ（本体保持の単一データ）。未読込は null。 */
  #extensionTheme: ExtensionThemeData | null = null;
  #extensionThemeLoad: Promise<ExtensionThemeData> | null = null;

  constructor(options: HostOptions) {
    this.#backend = options.backend;
    this.#store = options.store;
    this.#ui = options.ui;
    this.#createTransport = options.createTransport;
    this.#hookTimeoutMs = options.hookTimeoutMs ?? 2000;
    this.#guestReadyTimeoutMs = options.guestReadyTimeoutMs ?? 10000;
    this.#maxStartAttempts = options.maxStartAttempts ?? 5;
    this.#startRetryDelayMs = options.startRetryDelayMs ?? 1000;
    this.#clickTimeoutMs = options.clickTimeoutMs ?? 5000;
    this.#fetchFn = options.fetchFn ?? ((...args) => fetch(...args));
    this.#runtimeLabel = options.runtimeLabel ?? "linejs-app";
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #changed() {
    this.#nameCache.clear();
    this.#renderCache.clear();
    for (const fn of [...this.#listeners]) { try { fn(); } catch { /* ignore */ } }
  }

  /**
   * A guest storage write may change its displayName hook output (e.g.
   * display-name aliases, saved from the panel): the host caches hook
   * results in #nameCache and the UI only re-runs the hook on a change
   * notification, so without this a saved alias never appears until
   * some unrelated change. Scoped to displayName hook owners so
   * high-frequency writers (read-users, hide-read, unsend-keep) do not
   * force a UI re-render on every event.
   */
  #storageChanged(extId: string): void {
    if (this.#running.get(extId)?.hooks.has("displayName")) this.#changed();
  }

  /** Installed extensions (zip, bundled, web) in install order. */
  records(): InstalledExtension[] {
    return [...this.#records.values()].sort((a, b) => a.order - b.order);
  }
  isRunning(id: string): boolean { return this.#running.has(id); }

  async start(): Promise<void> {
    if (this.#started || this.#disposed) return;
    this.#started = true;
    try {
      // The store list can transiently fail (IndexedDB opening during
      // reload); retry instead of leaving every extension dead until a
      // manual restart.
      let records: InstalledExtension[] | null = null;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= this.#maxStartAttempts; attempt++) {
        try {
          records = await this.#store.list();
          break;
        } catch (e) {
          lastError = e;
          console.error(`[lineext] store list failed (attempt ${attempt})`, e);
          logEvent("error", "ext", `store list failed (attempt ${attempt}): ${e instanceof Error ? e.message : String(e)}`);
          if (attempt < this.#maxStartAttempts) {
            await new Promise((resolve) =>
              setTimeout(resolve, this.#startRetryDelayMs * 2 ** (attempt - 1)));
          }
          if (this.#disposed) return;
        }
      }
      if (!records) throw lastError ?? new Error("extension store list failed");
      // dispose() raced the await above (backend swap): do not start
      // guests on a dead host; the new host owns them.
      if (this.#disposed) return;
      for (const record of records) this.#records.set(record.id, record);
      this.#ensureSubscribed();
      for (const record of this.records()) {
        if (record.enabled) this.#startOne(record);
      }
      this.#changed();
    } catch (e) {
      this.#started = false; // allow a later start() retry
      throw e;
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#unsubscribeLog?.();
    this.#unsubscribeLog = null;
    for (const timer of this.#retryTimers.values()) clearTimeout(timer);
    this.#retryTimers.clear();
    for (const id of [...this.#running.keys()]) this.#stopOne(id);
  }

  /** Backend-event and log subscriptions. Idempotent. */
  #ensureSubscribed(): void {
    if (this.#disposed || this.#unsubscribe) return;
    this.#unsubscribe = this.#backend.subscribe((event) => this.#onBackendEvent(event));
    // Log subscription for debug.logs extensions (entries are masked
    // at capture time in debug/log.ts).
    this.#unsubscribeLog = logStore.subscribe((entry) => {
      this.broadcastEvent("log.entry", entry);
    });
  }

  /**
   * Auto-recovery sweep: start enabled extensions that are not running
   * (start failed earlier, e.g. the panel container was not mounted yet
   * at host start) and restart guests stuck before guest-ready.
   * Disabled extensions are never started. Called by the app when the
   * session becomes ready (panel container settled in its final tree).
   */
  ensureRunning(): void {
    if (this.#disposed) return;
    let changed = false;
    for (const record of this.records()) {
      if (!record.enabled) continue;
      const running = this.#running.get(record.id);
      if (!running) {
        this.#resetFailures(record.id);
        this.#startOne(record);
        changed = true;
      } else if (!running.ready && Date.now() - running.startedAt > this.#guestReadyTimeoutMs) {
        logEvent("warn", "ext", `${record.id} stuck before guest-ready; restarting`);
        const pending = this.#stopOne(record.id, true);
        this.#resetFailures(record.id);
        this.#startOne(record, pending);
        changed = true;
      }
    }
    if (changed) this.#changed();
  }

  #resetFailures(id: string): void {
    this.#failures.delete(id);
    this.#lostRestarts.delete(id);
    const timer = this.#retryTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.#retryTimers.delete(id);
    }
  }

  // ---------------------------------------------------------- install ----

  /** Parse + validate a zip without installing (for the approval screen). */
  async inspectZip(zipBytes: Uint8Array): Promise<{ manifest: InstalledExtension["manifest"]; files: Record<string, Uint8Array>; existing?: InstalledExtension }> {
    const files = await readZip(zipBytes);
    const manifest = parseManifest(files);
    return { manifest, files, existing: this.#records.get(manifest.id) };
  }

  /** Install after user approval of the manifest scopes. Same id = update. */
  async install(
    files: Record<string, Uint8Array>,
    opts: { bundled?: boolean } = {},
  ): Promise<InstalledExtension> {
    const manifest = parseManifest(files);
    const existing = this.#records.get(manifest.id);
    const options = { ...defaultOptions(manifest), ...(existing?.options ?? {}) };
    // Drop option values that no longer validate against the new manifest.
    for (const key of Object.keys(options)) {
      try { options[key] = coerceOption(manifest, key, options[key]); }
      catch { delete options[key]; }
    }
    const record: InstalledExtension = {
      id: manifest.id,
      manifest,
      files,
      enabled: existing?.enabled ?? true,
      options: { ...defaultOptions(manifest), ...options },
      installedAt: existing?.installedAt ?? Date.now(),
      updatedAt: Date.now(),
      order: existing?.order ?? Math.max(0, ...[...this.#records.values()].map((r) => r.order + 1)),
      bundled: opts.bundled ?? existing?.bundled,
    };
    await this.#store.put(record);
    this.#records.set(record.id, record);
    this.#stopOne(record.id);
    this.#resetFailures(record.id);
    if (record.enabled) this.#startOne(record);
    this.#renderCache.clear();
    this.#nameCache.clear();
    this.#changed();
    return record;
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const record = this.#records.get(id);
    if (!record) throw new Error(`extension not installed: ${id}`);
    record.enabled = enabled;
    await this.#store.put(record);
    this.#resetFailures(id);
    if (enabled) {
      this.#startOne(record);
      // 永続化されたテーマ/着せ替えを再適用する（無効化で外した分）。
      await this.#restoreUiFor(record);
    } else {
      this.#dynamicTabs.delete(id);
      for (const key of [...this.#tabBadges.keys()]) {
        if (key.startsWith(`${id}:`)) this.#tabBadges.delete(key);
      }
      this.#stopOne(id);
      // 拡張着せ替えデータは本体のものなので無効化でも残す。
      this.#ui.applyTabsVisibility(id, {});
      if (this.openPanelId === id) { this.openPanelId = null; this.#ui.closePanel(id); }
    }
    // Render/name decorations must reflect the new enabled set
    // immediately (e.g. disabling unsend-keep reverts to the plain
    // unsent rendering).
    this.#renderCache.clear();
    this.#nameCache.clear();
    this.#changed();
  }

  async uninstall(id: string): Promise<void> {
    this.#dynamicTabs.delete(id);
    for (const key of [...this.#tabBadges.keys()]) {
      if (key.startsWith(`${id}:`)) this.#tabBadges.delete(key);
    }
    this.#stopOne(id);
    this.#resetFailures(id);
    // 拡張着せ替えデータは本体のものなので削除でも残す
    // （解除は clear 操作と設定画面から）。
    this.#ui.applyTabsVisibility(id, {});
    if (this.openPanelId === id) { this.openPanelId = null; this.#ui.closePanel(id); }
    this.#records.delete(id);
    await this.#store.remove(id);
    this.#renderCache.clear();
    this.#nameCache.clear();
    this.#changed();
  }

  async setOption(id: string, key: string, value: unknown): Promise<void> {
    const record = this.#records.get(id);
    if (!record) throw new Error(`extension not installed: ${id}`);
    record.options[key] = coerceOption(record.manifest, key, value);
    await this.#store.put(record);
    this.#sendEvent(id, "options.changed", { options: record.options });
    this.#changed();
  }

  // ---------------------------------------------------- web install ----

  /**
   * Install (or update) a web extension from its URL after user
   * approval of the presented manifest. The record persists the URL
   * and the approved manifest and then behaves like any other
   * installed extension: resident iframe, panel/buttons/customTabs,
   * enable/disable/uninstall/restart/options. Same id = update
   * (options and enabled state carry over).
   */
  async installWeb(input: {
    url: string;
    manifest: unknown;
  }): Promise<InstalledExtension> {
    const { url, origin } = parseWebExtensionUrl(input.url);
    const manifest = validateWebManifest(input.manifest);
    const existing = this.#records.get(manifest.id);
    const options = { ...defaultOptions(manifest), ...(existing?.options ?? {}) };
    for (const key of Object.keys(options)) {
      try { options[key] = coerceOption(manifest, key, options[key]); }
      catch { delete options[key]; }
    }
    const record: InstalledExtension = {
      id: manifest.id,
      manifest,
      files: {},
      enabled: existing?.enabled ?? true,
      options: { ...defaultOptions(manifest), ...options },
      installedAt: existing?.installedAt ?? Date.now(),
      updatedAt: Date.now(),
      order: existing?.order
        ?? Math.max(0, ...[...this.#records.values()].map((r) => r.order + 1)),
      web: { url, origin },
    };
    await this.#store.put(record);
    this.#records.set(record.id, record);
    this.#stopOne(record.id);
    this.#resetFailures(record.id);
    if (record.enabled) this.#startOne(record);
    this.#renderCache.clear();
    this.#nameCache.clear();
    this.#changed();
    logEvent("info", "ext",
      `${record.id} web extension installed from ${url} (scopes: ${manifest.scopes.join(",")})`);
    return record;
  }

  // ---------------------------------------------------------- runtime ----

  #startOne(record: InstalledExtension, pendingClicks: PendingClick[] = []): void {
    if (this.#disposed || !record.enabled || this.#running.has(record.id)) return;
    let transport: GuestTransport;
    try {
      transport = this.#createTransport(record);
    } catch (e) {
      // Transient causes (panel container not mounted yet during the
      // boot/login tree, sandbox page not ready) must not leave the
      // extension dead until a manual restart: retry with backoff.
      console.error(`[lineext] failed to start ${record.id}`, e);
      this.#noteFailure(record, `起動に失敗しました: ${e instanceof Error ? e.message : String(e)}`, pendingClicks);
      return;
    }
    const running: Running = {
      record, transport, hooks: new Set(), hookWaiters: new Map(),
      ready: false, startedAt: Date.now(), readyTimer: null, pendingClicks,
    };
    this.#running.set(record.id, running);
    transport.onMessage((msg) => { void this.#onGuestMessage(record.id, msg); });
    transport.post({ kind: "init", manifest: record.manifest, options: record.options });
    // Handshake watchdog: a guest whose document never ran (sandbox
    // page load lost on extension reload, CSP block, iframe destroyed
    // by a container remount) otherwise stays "running" forever and
    // every click/event silently goes to a dead port.
    running.readyTimer = setTimeout(() => {
      if (this.#running.get(record.id) !== running || running.ready) return;
      console.error(`[lineext] ${record.id} did not announce guest-ready; restarting`);
      const pending = this.#stopOne(record.id, true);
      this.#noteFailure(record, "応答がありません（guest-ready未受信）", pending);
      this.#changed();
    }, record.web ? Math.max(this.#guestReadyTimeoutMs, 30000) : this.#guestReadyTimeoutMs);
  }

  /**
   * Record a start/handshake failure: schedule a backoff retry, or give
   * up with a toast after maxStartAttempts consecutive failures. The
   * extension is left not-running then, so a click / ensureRunning /
   * manual restart starts a fresh attempt cycle. Disabled extensions
   * are never retried.
   */
  #noteFailure(record: InstalledExtension, reason: string, pendingClicks: PendingClick[] = []): void {
    const failures = (this.#failures.get(record.id) ?? 0) + 1;
    this.#failures.set(record.id, failures);
    logEvent("error", "ext", `${record.id} ${reason} (failure ${failures}/${this.#maxStartAttempts})`);
    if (this.#disposed || !record.enabled || this.#records.get(record.id) !== record) {
      for (const pending of pendingClicks) {
        if (pending.timer) clearTimeout(pending.timer);
      }
      return;
    }
    if (failures >= this.#maxStartAttempts) {
      for (const pending of pendingClicks) {
        if (pending.timer) clearTimeout(pending.timer);
      }
      this.#ui.toast(
        `拡張機能「${record.manifest.name}」が応答しません（${reason}）。自動再起動を${failures}回試みましたが回復しませんでした。設定 > 拡張機能で再起動・再インストールしてください`,
        record.manifest.name,
      );
      return;
    }
    const delay = Math.min(this.#startRetryDelayMs * 2 ** (failures - 1), 15000);
    const existing = this.#retryTimers.get(record.id);
    if (existing) clearTimeout(existing);
    this.#retryTimers.set(record.id, setTimeout(() => {
      this.#retryTimers.delete(record.id);
      // Re-check at fire time: disabled/uninstalled/disposed meanwhile
      // must not resurrect the guest.
      if (this.#disposed || !record.enabled || this.#records.get(record.id) !== record) {
        for (const pending of pendingClicks) {
          if (pending.timer) clearTimeout(pending.timer);
        }
        return;
      }
      this.#startOne(record, pendingClicks);
      this.#changed();
    }, delay));
  }

  /** Stop a guest. With keepPending, queued clicks survive for the
   *  replacement guest (their timers keep running). */
  #stopOne(id: string, keepPending = false): PendingClick[] {
    const running = this.#running.get(id);
    if (!running) return [];
    if (running.readyTimer) clearTimeout(running.readyTimer);
    const pending = keepPending ? running.pendingClicks : [];
    if (!keepPending) {
      for (const p of running.pendingClicks) {
        if (p.timer) clearTimeout(p.timer);
      }
    }
    this.#running.delete(id);
    try { running.transport.terminate(); } catch { /* ignore */ }
    return pending;
  }

  /** Restart a running extension (e.g. after option change that needs it). */
  restart(id: string): void {
    const record = this.#records.get(id);
    if (!record?.enabled) return;
    this.#stopOne(id);
    this.#resetFailures(id);
    this.#startOne(record);
    this.#changed();
  }

  async #onGuestMessage(extId: string, msg: GuestMessage): Promise<void> {
    const running = this.#running.get(extId);
    if (!running) return;
    if ((msg as { kind: string }).kind === "guest-failed") {
      // Synthetic transport signal: the guest can never connect as
      // installed (web page presented a manifest outside the
      // approval, or an invalid one). Stop without restarting and
      // tell the user to reinstall; the iframe is removed by
      // transport.terminate().
      const reason = (msg as { reason?: string }).reason ?? "接続できませんでした";
      console.error(`[lineext] ${extId} guest failed: ${reason}`);
      logEvent("error", "ext", `${extId} ${reason}`);
      this.#stopOne(extId);
      this.#ui.toast(
        `拡張機能「${running.record.manifest.name}」を接続できませんでした（${reason}）。設定 > 拡張機能でURLから再インストールして承認し直してください`,
        running.record.manifest.name,
      );
      this.#changed();
      return;
    }
    if ((msg as { kind: string }).kind === "guest-lost") {
      // Synthetic transport signal (runtime.ts): the guest document is
      // gone — its iframe was removed from the DOM (container remount
      // across the boot/login/main trees) or reloaded (extension page
      // reload), so the transferred port is dead and cannot be reused.
      // Restart the guest instead of leaving a zombie "running" entry.
      const record = running.record;
      if (!record.enabled || this.#disposed) return;
      const now = Date.now();
      const recent = (this.#lostRestarts.get(extId) ?? []).filter((t) => now - t < 60000);
      recent.push(now);
      this.#lostRestarts.set(extId, recent);
      console.error(`[lineext] ${extId} guest document lost; restarting (${recent.length} in 60s)`);
      logEvent("error", "ext", `${extId} guest document lost; restarting (${recent.length} in 60s)`);
      const pending = this.#stopOne(extId, true);
      if (recent.length > 3) {
        for (const p of pending) {
          if (p.timer) clearTimeout(p.timer);
        }
        this.#ui.toast(
          `拡張機能「${record.manifest.name}」が繰り返し停止するため自動再起動を止めました。設定 > 拡張機能で再起動してください`,
          record.manifest.name,
        );
      } else {
        this.#startOne(record, pending);
      }
      this.#changed();
      return;
    }
    if (msg.kind === "guest-ready") {
      running.ready = true;
      if (running.readyTimer) {
        clearTimeout(running.readyTimer);
        running.readyTimer = null;
      }
      this.#failures.delete(extId);
      for (const pending of running.pendingClicks.splice(0)) {
        if (pending.timer) clearTimeout(pending.timer);
        this.#sendEvent(extId, "button.clicked", {
          buttonId: pending.buttonId, context: pending.context,
        });
      }
      this.#changed();
      return;
    }
    if (msg.kind === "register-hook") {
      const scope = HOOK_SCOPES[msg.name];
      if (scope && running.record.manifest.scopes.includes(scope)) {
        if (!running.hooks.has(msg.name)) {
          running.hooks.add(msg.name);
          // UI may have rendered before the guest finished loading
          // (panel iframe); notify so names/decorations/buttons refresh.
          this.#changed();
        }
      } else console.warn(`[lineext] ${extId}: hook ${msg.name} rejected (missing scope ${scope})`);
      return;
    }
    if (msg.kind === "hook-result") {
      const waiter = running.hookWaiters.get(msg.id);
      if (waiter) {
        running.hookWaiters.delete(msg.id);
        waiter.resolve(msg.error ? undefined : msg.value);
      }
      return;
    }
    if (msg.kind === "call") {
      try {
        const value = await this.callApi(extId, msg.method, msg.params);
        running.transport.post({ kind: "result", id: msg.id, ok: true, value });
      } catch (e) {
        running.transport.post({
          kind: "result", id: msg.id, ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  // -------------------------------------------------------------- API ----

  async callApi(extId: string, method: string, params: unknown): Promise<unknown> {
    const record = this.#records.get(extId);
    if (!record || !record.enabled) throw new Error(`extension not running: ${extId}`);
    if (!(method in METHOD_SCOPES)) throw new Error(`unknown method: ${method}`);
    const scope = METHOD_SCOPES[method];
    if (scope && !record.manifest.scopes.includes(scope)) throw new ScopeError(scope, method);
    const p = (params ?? {}) as Record<string, unknown>;
    const backend = this.#backend;
    logEvent("debug", "ext", `${extId} ${method}`);

    switch (method) {
      case "profile.me": return toLineProfile(await backend.getProfile());
      case "friends.list": return (await backend.listFriends()).map(toLineContact);
      case "friends.searchByMid": {
        const mid = str(p.mid, "mid");
        const found = (await backend.listFriends()).find((f) => f.mid === mid);
        if (found) return toLineContact(found);
        const profile = await backend.getProfile().catch(() => null);
        if (profile?.mid === mid) return toLineContact({ ...profile, isFriend: false });
        return null;
      }
      case "friends.search": {
        const query = str(p.query, "query").toLowerCase();
        return (await backend.listFriends())
          .filter((f) => f.displayName.toLowerCase().includes(query) || f.mid === query)
          .map(toLineContact);
      }
      case "talk.listChats": return (await backend.listChats()).map(toLineChat);
      case "talk.listMessages": {
        const page = await backend.listMessages(str(p.chatMid, "chatMid"), p.cursor as string | undefined);
        return { messages: page.messages.map(toLineMessage), nextCursor: page.nextCursor };
      }
      case "talk.listMembers": {
        if (!backend.listChatMembers) throw new Error("listMembers is not supported by this backend");
        return (await backend.listChatMembers(str(p.chatMid, "chatMid"))).map(toLineContact);
      }
      case "talk.getStickerImage": return this.#stickerImage(str(p.stickerId, "stickerId"), Boolean(p.animated));
      case "talk.sendText":
        return toLineMessage(await backend.sendText(str(p.chatMid, "chatMid"), str(p.text, "text"),
          p.replyToId ? { replyToId: String(p.replyToId) } : undefined));
      case "talk.sendSticker":
        return toLineMessage(await backend.sendSticker(str(p.chatMid, "chatMid"), str(p.packageId, "packageId"), str(p.stickerId, "stickerId")));
      case "talk.markRead":
        // Extension-initiated markRead bypasses beforeMarkRead hooks
        // (otherwise hide-read could never flush). Documented.
        await backend.markRead(str(p.chatMid, "chatMid"), str(p.messageId, "messageId"));
        return null;
      case "talk.react":
        await backend.react(str(p.chatMid, "chatMid"), str(p.messageId, "messageId"), str(p.reaction, "reaction"));
        return null;
      case "talk.unsend":
        await backend.unsend(str(p.chatMid, "chatMid"), str(p.messageId, "messageId"));
        return null;
      case "square.list": return (await backend.listSquares()).map(toLineSquare);
      case "square.listChats": return (await backend.listSquareChats()).map(toLineSquareChat);
      case "square.listMessages": {
        const page = await backend.listSquareMessages(str(p.chatMid, "chatMid"), p.cursor as string | undefined);
        return { messages: page.messages.map(toSquareMessage), nextCursor: page.nextCursor };
      }
      case "square.listMembers":
        return (await backend.listSquareMembers(str(p.chatMid, "chatMid"))).map((m) => toSquareMember(m));
      case "square.sendText":
        return toSquareMessage(await backend.sendSquareText(str(p.chatMid, "chatMid"), str(p.text, "text")));
      case "square.markRead":
        await backend.markRead(str(p.chatMid, "chatMid"), str(p.messageId, "messageId"));
        return null;
      case "square.react":
        await backend.react(str(p.chatMid, "chatMid"), str(p.messageId, "messageId"), str(p.reaction, "reaction"));
        return null;
      case "square.unsend":
        await backend.unsend(str(p.chatMid, "chatMid"), str(p.messageId, "messageId"));
        return null;
      case "note.list": return backend.listNotes(parseNoteScope(p.scope));
      case "note.get": return backend.getNote(parseNoteScope(p.scope), str(p.postId, "postId"));
      case "note.create": return backend.createNote(parseNoteScope(p.scope), p.input as { text: string });
      case "note.update": return backend.updateNote(parseNoteScope(p.scope), str(p.postId, "postId"), p.input as { text: string });
      case "note.delete": await backend.deleteNote(parseNoteScope(p.scope), str(p.postId, "postId")); return null;
      case "note.createComment": return backend.createNoteComment(parseNoteScope(p.scope), str(p.postId, "postId"), str(p.text, "text"));
      case "note.like": return backend.likeNote(parseNoteScope(p.scope), str(p.postId, "postId"));
      case "note.unlike": return backend.unlikeNote(parseNoteScope(p.scope), str(p.postId, "postId"));
      case "storage.get": return (await this.#store.kvGet(extId, str(p.key, "key"))) ?? null;
      case "storage.set": {
        const key = str(p.key, "key");
        if (key.length > 256) throw new Error("storage key too long");
        const serialized = JSON.stringify(p.value ?? null);
        if (serialized.length > 1024 * 1024) throw new Error("storage value too large (>1MB)");
        await this.#store.kvSet(extId, key, p.value ?? null);
        this.#storageChanged(extId);
        return null;
      }
      case "storage.delete": {
        await this.#store.kvDelete(extId, str(p.key, "key"));
        this.#storageChanged(extId);
        return null;
      }
      case "storage.keys": return this.#store.kvKeys(extId);
      case "options.getAll": return record.options;
      case "options.set": await this.setOption(extId, str(p.key, "key"), p.value); return record.options;
      case "assets.getDataUrl": {
        const path = str(p.path, "path");
        const data = record.files[path];
        if (!data) throw new Error(`asset not found: ${path}`);
        return `data:${mimeOf(path)};base64,${base64Encode(data)}`;
      }
      case "ui.toast": this.#ui.toast(str(p.text, "text").slice(0, 500), record.manifest.name); return null;
      case "ui.confirm":
        return this.#ui.confirm(
          { title: str(p.title, "title").slice(0, 200), body: typeof p.body === "string" ? p.body.slice(0, 2000) : undefined },
          record.manifest.name,
        );
      case "ui.openPanel":
        if (!record.manifest.ui?.panel) throw new Error("this extension has no panel");
        if (!this.#running.has(extId)) {
          // Settings "パネルを開く" reaches here even when the guest
          // failed to start; retry, and surface failure as an error
          // instead of opening a non-existent panel wrapper.
          this.#resetFailures(extId);
          this.#startOne(record);
          if (!this.#running.has(extId)) {
            throw new Error(`拡張機能「${record.manifest.name}」を起動できませんでした`);
          }
        }
        this.openPanelId = extId;
        this.#ui.openPanel(extId);
        this.#sendEvent(extId, "panel.opened", {});
        this.#changed();
        return null;
      case "ui.closePanel":
        if (this.openPanelId === extId) this.openPanelId = null;
        this.#ui.closePanel(extId);
        this.#sendEvent(extId, "panel.closed", {});
        this.#changed();
        return null;
      case "ui.setTheme": {
        assertExtensionThemeTarget(p);
        const variables = validateThemeVariables(p.variables);
        const data = await this.#loadExtensionTheme();
        data.cssVariables = variables;
        await this.#saveExtensionTheme(extId);
        return null;
      }
      case "ui.clearTheme": {
        assertExtensionThemeTarget(p);
        const data = await this.#loadExtensionTheme();
        data.cssVariables = {};
        await this.#saveExtensionTheme(extId);
        return null;
      }
      case "ui.applyThemeZip": {
        assertExtensionThemeTarget(p);
        // 省略時は false（保持中の設定値を既定にしない）。
        const compatIcons = parseCompatIcons(p.compatIcons, false);
        const bytes = await themeZipBytes(p.blob);
        const converted = await convertThemeZip(bytes, { compatIcons });
        const data = await this.#loadExtensionTheme();
        // ZIP由来部分（色＋画像＋名前）を全置換する。setTheme /
        // setIcons 分は同じデータの別要素として残す。
        // ZIP自体を保存し、起動時に再変換する（対応表更新に追随）。
        data.zip = new Blob([bytes as BlobPart], { type: "application/zip" });
        data.variables = converted.variables;
        data.images = converted.images;
        data.compatIcons = compatIcons;
        data.compatSlots = [...converted.compatSlots];
        if (converted.name) data.name = converted.name;
        else delete data.name;
        await this.#saveExtensionTheme(extId);
        return {
          name: data.name ?? null,
          slots: Object.keys(data.images),
          variables: Object.keys(data.variables).length,
          compatIcons: data.compatIcons,
          compatSlots: [...data.compatSlots],
        };
      }
      case "ui.setThemeCompatIcons": {
        assertExtensionThemeTarget(p);
        const compatIcons = parseCompatIcons(p.compatIcons, true);
        const data = await this.#loadExtensionTheme();
        if (data.zip) {
          // 保存ZIPを新設定で再変換し、ZIP由来部分を差し替える
          // （setTheme / setIcons 分は残す）。失敗時は設定も表示も
          // 変えないため、成功するまで data を変更しない。
          const converted = await convertThemeZip(
            new Uint8Array(await data.zip.arrayBuffer()), { compatIcons });
          data.variables = converted.variables;
          data.images = converted.images;
          data.compatSlots = [...converted.compatSlots];
          if (converted.name) data.name = converted.name;
          else delete data.name;
        }
        // ZIP無しは設定値だけ保持し表示は変えない。次回
        // applyThemeZip の省略時既定にはしない（省略時は false）。
        data.compatIcons = compatIcons;
        await this.#saveExtensionTheme(extId);
        return {
          compatIcons: data.compatIcons,
          slots: Object.keys(data.images),
          compatSlots: [...data.compatSlots],
        };
      }
      case "ui.setThemeImages": {
        assertExtensionThemeTarget(p);
        const added = await validateThemeImagesInput(p.images);
        const data = await this.#loadExtensionTheme();
        const images = { ...data.images, ...added };
        if (themeImagesTotalBytes(images) > MAX_THEME_IMAGES_TOTAL_BYTES) {
          throw new Error(
            `theme images total too large (>${MAX_THEME_IMAGES_TOTAL_BYTES} bytes)`,
          );
        }
        data.images = images;
        // 直接指定で上書きされたスロットは互換由来でなくなる
        // （compatIcons 自体は変えない）。
        const overwritten = new Set(Object.keys(added));
        data.compatSlots = data.compatSlots.filter((slot) => !overwritten.has(slot));
        // マージ後はZIP再変換と一致しないため、解決済み結果を保存する。
        delete data.zip;
        await this.#saveExtensionTheme(extId);
        return { slots: Object.keys(data.images) };
      }
      case "ui.clearThemeImages": {
        assertExtensionThemeTarget(p);
        const data = await this.#loadExtensionTheme();
        // ZIP由来の色＋画像を解除する（setTheme / setIcons / フォントは残す）。
        // 互換アイコン設定もZIPと一緒に解除する。
        delete data.zip;
        delete data.name;
        data.variables = {};
        data.images = {};
        data.compatIcons = false;
        data.compatSlots = [];
        await this.#saveExtensionTheme(extId);
        return null;
      }
      case "ui.setThemeFont": {
        assertExtensionThemeTarget(p);
        const font = await validateThemeFontInput(p.blob, p.name);
        const data = await this.#loadExtensionTheme();
        data.font = font;
        await this.#saveExtensionTheme(extId);
        return {
          name: font.name ?? null,
          format: font.format,
          size: font.blob.size,
        };
      }
      case "ui.getThemeFont": {
        assertExtensionThemeTarget(p);
        const data = await this.#loadExtensionTheme();
        // 本体（Blob）は返さない。現在状態の表示用メタデータのみ。
        return data.font
          ? {
            name: data.font.name ?? null,
            format: data.font.format,
            size: data.font.blob.size,
          }
          : null;
      }
      case "ui.clearThemeFont": {
        assertExtensionThemeTarget(p);
        const data = await this.#loadExtensionTheme();
        delete data.font;
        await this.#saveExtensionTheme(extId);
        return null;
      }
      case "ui.setIcons": {
        assertExtensionThemeTarget(p);
        const icons = validateThemeIcons(p.icons);
        const data = await this.#loadExtensionTheme();
        data.icons = icons;
        await this.#saveExtensionTheme(extId);
        return null;
      }
      case "ui.clearIcons": {
        assertExtensionThemeTarget(p);
        const data = await this.#loadExtensionTheme();
        data.icons = {};
        await this.#saveExtensionTheme(extId);
        return null;
      }
      case "ui.setTabsVisibility": {
        const visibility = validateTabsVisibility(p.visibility);
        await this.#store.kvSet(extId, "__tabs", visibility);
        this.#ui.applyTabsVisibility(extId, visibility);
        return null;
      }
      case "clipboard.writeText": await this.#ui.clipboardWriteText(str(p.text, "text")); return null;
      case "clipboard.writeImage": {
        const mime = str(p.mime, "mime");
        if (!/^image\/(png|gif|jpeg|webp)$/.test(mime)) throw new Error(`unsupported clipboard image type: ${mime}`);
        const data = str(p.dataBase64, "dataBase64");
        if (data.length > 8 * 1024 * 1024) throw new Error("clipboard image too large");
        await this.#ui.clipboardWriteImage(mime, data);
        return null;
      }
      case "network.fetch": return this.#networkFetch(record, p);
      case "notifications.show":
        await this.#ui.notify(str(p.title, "title").slice(0, 200), typeof p.body === "string" ? p.body.slice(0, 1000) : undefined);
        return null;
      case "ui.addTab": {
        const tab = validateCustomTab(p.tab);
        const list = this.#dynamicTabs.get(extId) ?? [];
        const next = [...list.filter((t) => t.id !== tab.id), tab].slice(0, 4);
        this.#dynamicTabs.set(extId, next);
        this.#changed();
        return null;
      }
      case "ui.removeTab": {
        const tabId = str(p.tabId, "tabId");
        this.#dynamicTabs.set(extId,
          (this.#dynamicTabs.get(extId) ?? []).filter((t) => t.id !== tabId));
        this.#tabBadges.delete(`${extId}:${tabId}`);
        this.#changed();
        return null;
      }
      case "ui.setTabBadge": {
        const tabId = str(p.tabId, "tabId");
        const count = typeof p.count === "number" ? Math.max(0, Math.floor(p.count)) : 0;
        if (count) this.#tabBadges.set(`${extId}:${tabId}`, count);
        else this.#tabBadges.delete(`${extId}:${tabId}`);
        this.#changed();
        return null;
      }
      case "debug.getRaw": return this.#getRaw(p.target as RawTarget);
      case "debug.getLogs": {
        const limit = typeof p.limit === "number" ? Math.min(1000, Math.max(1, p.limit)) : 200;
        return logStore.entries().slice(-limit);
      }
      case "liff.requestToken": return this.#requestLiffToken(record, p);
      case "liff.open": return this.#openLiff(record, p);
      case "liff.fetch": return this.#liffFetch(record, p);
      default: throw new Error(`unknown method: ${method}`);
    }
  }


  async #getRaw(target: RawTarget): Promise<unknown> {
    if (!target || typeof target !== "object" || typeof target.kind !== "string") {
      throw new Error("parameter target (RawTarget) is required");
    }
    const backend = this.#backend;
    if (backend.getRawData) {
      return sanitizeRaw(await backend.getRawData(target));
    }
    // Fallback: normalized linejs-types shape from DTOs.
    switch (target.kind) {
      case "profile": return sanitizeRaw(toLineProfile(await backend.getProfile()));
      case "user": {
        const found = (await backend.listFriends()).find((f) => f.mid === target.mid);
        if (found) return sanitizeRaw(toLineContact(found));
        // Own profile is not a friend entry (same as friends.searchByMid).
        const profile = await backend.getProfile().catch(() => null);
        if (profile?.mid === target.mid) {
          return sanitizeRaw(toLineContact({ ...profile, isFriend: false }));
        }
        throw new Error(`user not found: ${target.mid}`);
      }
      case "chat":
      case "group": {
        const found = (await backend.listChats()).find((c) => c.mid === target.chatMid);
        if (!found) throw new Error(`chat not found: ${target.chatMid}`);
        return sanitizeRaw(toLineChat(found));
      }
      case "square": {
        const found = (await backend.listSquares()).find((sq) => sq.mid === target.squareMid);
        if (!found) throw new Error(`square not found: ${target.squareMid}`);
        return sanitizeRaw(toLineSquare(found));
      }
      case "squareChat": {
        const found = (await backend.listSquareChats()).find((c) => c.mid === target.squareChatMid);
        if (!found) throw new Error(`squareChat not found: ${target.squareChatMid}`);
        return sanitizeRaw(toLineSquareChat(found));
      }
      case "message": {
        const page = target.square
          ? await backend.listSquareMessages(target.chatMid)
          : await backend.listMessages(target.chatMid);
        const found = page.messages.find((m) => m.id === target.messageId);
        if (!found) throw new Error(`message not found: ${target.messageId}`);
        return sanitizeRaw(target.square ? toSquareMessage(found) : toLineMessage(found));
      }
      default: throw new Error(`unsupported raw target: ${(target as { kind: string }).kind}`);
    }
  }

  /**
   * Validate a LIFF request against the manifest declaration and run
   * the per-id runtime approval (remembered grants skip the dialog).
   * Shared by liff.requestToken (tokens to the extension), liff.open
   * (host overlay display) and liff.fetch (host API proxy); for the
   * latter two tokens stay in the host.
   */
  async #approveLiff(
    record: InstalledExtension,
    p: Record<string, unknown>,
    purpose: "token" | "open" | "api",
  ): Promise<{
    liffId: string;
    requestedScopes: string[];
    contextReq: LiffContextRequest & { squareMid?: string };
    contextMid?: string;
    includeContextToken: boolean;
  }> {
    const apps = record.manifest.liff?.apps ?? [];
    // "*" declaration: any liffId, scopes capped by the declaration;
    // the actual id goes through the per-request approval below.
    const declared = typeof p.liffId === "string"
      ? apps.find((a) => a.liffId === p.liffId) ??
        apps.find((a) => a.liffId === "*")
      : apps.length === 1 && apps[0].liffId !== "*" ? apps[0] : undefined;
    if (!declared) {
      throw new Error(
        typeof p.liffId === "string"
          ? `liffId not declared in manifest: ${p.liffId}`
          : "liffId is required (multiple apps declared)",
      );
    }
    const liffId = declared.liffId === "*" ? String(p.liffId) : declared.liffId;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(liffId)) {
      throw new Error(`invalid liffId: ${liffId}`);
    }
    const requestedScopes = Array.isArray(p.scopes) && p.scopes.length
      ? p.scopes.map(String)
      : [...declared.scopes];
    for (const scope of requestedScopes) {
      if (!declared.scopes.includes(scope)) {
        throw new Error(`liff scope not declared in manifest: ${scope}`);
      }
    }
    const contextReq = (p.context ?? {}) as LiffContextRequest & { squareMid?: string };
    const contextMid = contextReq.squareChatMid ?? contextReq.chatMid;
    if (contextMid !== undefined && !/^[ucrmt][A-Za-z0-9_-]{2,127}$/.test(contextMid)) {
      throw new Error(`invalid context mid: ${contextMid}`);
    }
    if (contextReq.squareMid !== undefined &&
      !/^s[A-Za-z0-9_-]{2,127}$/.test(contextReq.squareMid)) {
      throw new Error(`invalid context squareMid: ${contextReq.squareMid}`);
    }
    const includeContextToken = purpose === "open" ||
      (purpose === "token" && p.includeContextToken === true);
    const contextKind = !contextMid ? undefined
      : contextMid.startsWith("u") ? "1:1トーク"
      : contextMid.startsWith("c") ? "グループ"
      : contextMid.startsWith("r") ? "複数人トーク"
      : "オープンチャット";
    // Remembered "api" approvals are namespaced apart from token
    // grants: approving the proxy (token never handed over) must not
    // silently authorize a later liff.requestToken for the same
    // liffId/scopes/context, and vice versa.
    const grantContextMid = purpose === "api" ? `${contextMid ?? ""}#api` : (contextMid ?? "");
    const remembered = hasLiffGrant(record.id, liffId, requestedScopes, grantContextMid);
    if (!remembered) {
      const input: LiffApprovalInput = {
        extName: record.manifest.name,
        liffId: liffId,
        scopes: requestedScopes,
        contextMid,
        contextKind,
        includeContextToken,
        runtimeLabel: this.#runtimeLabel,
        purpose,
      };
      let approved = false;
      let remember = false;
      if (this.#ui.confirmLiff) {
        ({ approved, remember } = await this.#ui.confirmLiff(input));
      } else {
        approved = await this.#ui.confirm(
          {
            title: purpose === "open" ? "LIFFページの表示"
              : purpose === "api" ? "LIFF APIプロキシの利用"
              : "LIFFトークンの要求",
            body: [
              purpose === "open"
                ? `拡張機能「${record.manifest.name}」がLIFFページの表示を要求しています。表示は本体側オーバーレイで行い、トークンは拡張機能に渡しません。`
                : purpose === "api"
                ? `拡張機能「${record.manifest.name}」がLIFF APIプロキシの利用を要求しています。本体がトークンを付けてLINEのAPI（許可された宛先のみ）へ中継し、トークンは拡張機能に渡しません。`
                : `拡張機能「${record.manifest.name}」がLIFFトークンを要求しています。`,
              `liffId: ${liffId}`,
              `スコープ: ${requestedScopes.map((sc) => `${sc}（${LIFF_SCOPE_DESCRIPTIONS[sc] ?? sc}）`).join(", ")}`,
              contextMid ? `文脈: ${contextKind} ${contextMid}` : "文脈: なし",
              ...(purpose === "token" ? [
                `渡す情報: accessToken${requestedScopes.includes("openid") ? "、idToken" : ""}、context JSON（type/userId/トークID等）${includeContextToken ? "、contextToken生文字列" : ""}`,
              ] : []),
              `実行形態: ${this.#runtimeLabel}`,
            ].join("\n"),
          },
          record.manifest.name,
        );
      }
      if (!approved) throw new Error("liff request denied by user");
      if (remember) {
        rememberLiffGrant({
          extId: record.id,
          liffId: liffId,
          scopes: requestedScopes,
          contextMid: grantContextMid,
          grantedAt: Date.now(),
        });
      }
    }
    return { liffId, requestedScopes, contextReq, contextMid, includeContextToken };
  }

  /**
   * liff.open: show the LIFF page in the host overlay. The panel is a
   * sandbox iframe without allow-same-origin, so a LIFF page nested
   * inside it inherits the opaque origin and its JS dies on
   * localStorage/sessionStorage/cookie access (SecurityError). The
   * host overlay iframe carries allow-same-origin, so the real LIFF
   * SDK runs there; the overlay issues its own token and the
   * extension receives none.
   */
  async #openLiff(
    record: InstalledExtension,
    p: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.#ui.openLiff) throw new Error("liff.open is not available in this runtime");
    const { liffId, contextMid } = await this.#approveLiff(record, p, "open");
    this.#ui.openLiff({ liffId, contextMid });
    logEvent("info", "liff", `${record.id} liff open liffId=${liffId}`);
    return { liffId, opened: true };
  }

  async #requestLiffToken(
    record: InstalledExtension,
    p: Record<string, unknown>,
  ): Promise<unknown> {
    const { liffId, requestedScopes, contextReq, contextMid, includeContextToken } =
      await this.#approveLiff(record, p, "token");
    const view = await this.#issueLiffView(record, liffId, contextMid);
    const ownMid = await this.#backend.getProfile().then((pr) => pr.mid).catch(() => undefined);
    const context = buildLiffContext({ view, requested: contextReq, ownMid });
    logEvent("info", "liff",
      `${record.id} liff token issued liffId=${liffId} scopes=${requestedScopes.join(",")} context=${context.type}`);
    return {
      liffId: liffId,
      accessToken: view.accessToken,
      // idToken only when openid was requested (minimum disclosure).
      ...(requestedScopes.includes("openid") && view.idToken ? { idToken: view.idToken } : {}),
      scopes: view.scopes.length ? view.scopes : requestedScopes,
      requestedScopes,
      context,
      // Raw contextToken only on explicit request (dialog discloses it);
      // featureToken is never handed to extensions.
      ...(includeContextToken && view.contextToken ? { contextToken: view.contextToken } : {}),
      endpointUrl: view.url,
      appName: view.appName,
      channelId: view.channelId,
      accessTokenExpiresIn: view.accessTokenExpiresIn,
    };
  }

  /**
   * Issue a LIFF view, translating CONSENT_REQUIRED into the
   * ask-then-open-consent-page flow. Never consent silently; the
   * extension retries after the user completes consent.
   */
  async #issueLiffView(record: InstalledExtension, liffId: string, contextMid?: string) {
    try {
      return await this.#backend.issueLiffView(liffId, contextMid);
    } catch (e) {
      if (e instanceof LiffConsentRequiredError) {
        if (e.consentUrl && this.#ui.openExternal) {
          const open = await this.#ui.confirm(
            {
              title: "LIFFアプリの同意が必要です",
              body: `「${record.manifest.name}」のLIFFアプリ（${liffId}）はLINE側の同意が必要です。同意ページを開きますか？同意後に拡張が再要求します。`,
            },
            record.manifest.name,
          );
          if (open) this.#ui.openExternal(e.consentUrl);
        }
        throw new Error(
          `CONSENT_REQUIRED: LIFFアプリの同意が必要です${e.channelId ? ` (channelId: ${e.channelId})` : ""}${e.consentUrl ? ` consentUrl: ${e.consentUrl}` : ""}`,
        );
      }
      throw e;
    }
  }

  /**
   * liff.fetch: host-side API proxy. The accessToken is issued and
   * attached inside the host and never returned to the extension;
   * destinations are restricted to liffFetchTarget's allowlist.
   * params: {liffId?, scopes?, context?: {chatMid?, squareChatMid?,
   * squareMid?}, url, method?, headers?, body?}
   * Resolves {status, ok, headers, bodyText} like network.fetch.
   */
  async #liffFetch(
    record: InstalledExtension,
    p: Record<string, unknown>,
  ): Promise<unknown> {
    // Validate everything extension-controlled before approval and
    // token issuance, so a disallowed request never prompts the user
    // or mints a token.
    let url: URL;
    try {
      url = new URL(str(p.url, "url"));
    } catch {
      throw new Error(`invalid url: ${String(p.url)}`);
    }
    const target = liffFetchTarget(url);
    if (p.method !== undefined && typeof p.method !== "string") {
      throw new Error("parameter method (string) is invalid");
    }
    const method = (p.method ?? "GET").toUpperCase();
    if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) {
      throw new Error(`method not allowed: ${method}`);
    }
    if (p.body !== undefined && typeof p.body !== "string") {
      throw new Error("parameter body (string) is invalid");
    }
    const body = p.body as string | undefined;
    if (body !== undefined && body.length > 2 * 1024 * 1024) {
      throw new Error("liff.fetch request body too large (>2MB)");
    }
    const headers: Record<string, string> = {};
    if (p.headers !== undefined) {
      if (!p.headers || typeof p.headers !== "object" || Array.isArray(p.headers)) {
        throw new Error("parameter headers (object) is invalid");
      }
      for (const [name, value] of Object.entries(p.headers as Record<string, unknown>)) {
        if (typeof value !== "string") {
          throw new Error(`header value must be a string: ${name}`);
        }
        if (LIFF_FETCH_STRIPPED_HEADERS.has(name.toLowerCase())) continue;
        headers[name] = value;
      }
    }

    const { liffId, contextReq, contextMid } = await this.#approveLiff(record, p, "api");
    const view = await this.#issueLiffView(record, liffId, contextMid);
    const accessToken = view.accessToken;

    if (target === "poll") {
      headers["X-Liff-Token"] = `Bearer ${accessToken}`;
      const chatId = contextReq.chatMid ?? contextReq.squareChatMid;
      if (chatId) headers["X-LINE-Chat-ID"] = chatId;
      if (contextReq.squareMid) headers["X-LINE-Square-ID"] = contextReq.squareMid;
      headers["Region"] = "JP";
      headers["X-LINE-Accept-Language"] = "ja";
    } else {
      headers["x-line-channeltoken"] = accessToken;
    }

    const res = await this.#fetchFn(url.toString(), {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : body,
      credentials: "omit",
      // A redirect must not carry the token headers to another
      // origin (fetch only strips Authorization cross-origin).
      redirect: "error",
    });
    const text = await res.text();
    if (text.length > 2 * 1024 * 1024) throw new Error("liff.fetch response too large (>2MB)");
    // The token must not reach the extension even if the API echoes
    // it back in a header or body.
    const scrub = (s: string) => accessToken ? s.split(accessToken).join("[redacted]") : s;
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => { responseHeaders[k] = scrub(v); });
    logEvent("info", "liff",
      `${record.id} liff fetch ${method} ${url.hostname}${url.pathname} -> ${res.status}`);
    return { status: res.status, ok: res.ok, headers: responseHeaders, bodyText: scrub(text) };
  }

  async #stickerImage(stickerId: string, animated: boolean): Promise<{ mime: string; dataBase64: string; animated: boolean }> {
    if (!/^\d+$/.test(stickerId)) throw new Error("stickerId must be numeric");
    const file = animated ? "sticker_animation.png" : "sticker.png";
    const url = `https://stickershop.line-scdn.net/stickershop/v1/sticker/${stickerId}/android/${file}`;
    const res = await this.#fetchFn(url);
    if (!res.ok) throw new Error(`sticker image fetch failed: HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > 4 * 1024 * 1024) throw new Error("sticker image too large");
    return { mime: "image/png", dataBase64: base64Encode(buf), animated };
  }

  async #networkFetch(record: InstalledExtension, p: Record<string, unknown>): Promise<unknown> {
    const url = new URL(str(p.url, "url"));
    const isLocalhost = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    // dl.shop.line.naver.jp は https の証明書エラー回避のため http を許可する
    // （テーマZIP取得用。networkHosts 宣言は別途必須）。
    const isHttpAllowedHost = url.hostname === "dl.shop.line.naver.jp";
    if (url.protocol !== "https:" && !((isLocalhost || isHttpAllowedHost) && url.protocol === "http:")) {
      throw new Error("network.fetch requires https (http only for localhost / dl.shop.line.naver.jp)");
    }
    const hosts = record.manifest.networkHosts ?? [];
    const allowed = hosts.some((h) =>
      h.startsWith("*.") ? url.hostname.endsWith(h.slice(1)) && url.hostname !== h.slice(2) : url.hostname === h);
    if (!allowed) throw new Error(`host not in networkHosts: ${url.hostname}`);
    const init = (p.init ?? {}) as {
      method?: string; headers?: Record<string, string>; body?: string; responseType?: string;
    };
    const method = (init.method ?? "GET").toUpperCase();
    if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) throw new Error(`method not allowed: ${method}`);
    const responseType = init.responseType ?? "text";
    if (responseType !== "text" && responseType !== "base64") {
      throw new Error(`responseType not allowed: ${responseType}`);
    }
    const res = await this.#fetchFn(url.toString(), {
      method,
      headers: init.headers,
      body: method === "GET" || method === "HEAD" ? undefined : init.body,
      credentials: "omit",
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    if (responseType === "base64") {
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > 8 * 1024 * 1024) throw new Error("network response too large (>8MB)");
      return { status: res.status, ok: res.ok, headers, bodyBase64: base64Encode(buf) };
    }
    const text = await res.text();
    if (text.length > 2 * 1024 * 1024) throw new Error("network response too large (>2MB)");
    return { status: res.status, ok: res.ok, headers, bodyText: text };
  }

  // ----------------------------------------------------------- events ----

  #sendEvent(extId: string, type: ExtEventType, payload: unknown): void {
    const running = this.#running.get(extId);
    if (!running) return;
    const scope = EVENT_SCOPES[type];
    if (scope && !running.record.manifest.scopes.includes(scope)) return;
    running.transport.post({ kind: "event", type, payload });
  }

  broadcastEvent(type: ExtEventType, payload: unknown): void {
    for (const id of this.#running.keys()) this.#sendEvent(id, type, payload);
  }

  clickButton(extId: string, buttonId: string, context: ButtonContext): void {
    const record = this.#records.get(extId);
    const button = record?.manifest.ui?.buttons?.find((b) => b.id === buttonId);
    if (!record || !button) {
      this.#ui.toast("拡張機能のボタンが見つかりません（再インストールしてください）", extId);
      return;
    }
    if (!record.manifest.scopes.includes("ui.button")) {
      this.#ui.toast(
        `拡張機能「${record.manifest.name}」に ui.button スコープがありません`,
        record.manifest.name,
      );
      return;
    }
    let running = this.#running.get(extId);
    if (!running) {
      if (!record.enabled) {
        this.#ui.toast(`拡張機能「${record.manifest.name}」は無効です`, record.manifest.name);
        return;
      }
      // Start failed earlier or was stopped: retry, queue the click.
      this.#resetFailures(extId);
      this.#startOne(record);
      running = this.#running.get(extId);
      if (!running) {
        // Start failed again; a backoff retry is scheduled, but this
        // click cannot wait for it silently.
        this.#ui.toast(
          `拡張機能「${record.manifest.name}」を起動できませんでした。自動で再試行します`,
          record.manifest.name,
        );
        return;
      }
    }
    if (running.ready) {
      this.#sendEvent(extId, "button.clicked", { buttonId, context });
      return;
    }
    // Guest document still loading (or never ran): queue briefly. On
    // timeout restart the guest once and re-queue the click instead of
    // only telling the user to restart manually.
    const pending: PendingClick = { buttonId, context, timer: null, retried: false };
    pending.timer = setTimeout(() => this.#clickTimedOut(record, pending), this.#clickTimeoutMs);
    running.pendingClicks.push(pending);
  }

  #clickTimedOut(record: InstalledExtension, pending: PendingClick): void {
    const extId = record.id;
    const current = this.#running.get(extId);
    if (current) {
      current.pendingClicks = current.pendingClicks.filter((p) => p !== pending);
    }
    if (this.#disposed || !record.enabled) return;
    if (!pending.retried) {
      pending.retried = true;
      console.error(`[lineext] ${extId} did not answer a button click; restarting guest`);
      logEvent("error", "ext", `${extId} button click unanswered; restarting guest`);
      const carried = current ? this.#stopOne(extId, true) : [];
      this.#resetFailures(extId);
      pending.timer = setTimeout(() => this.#clickTimedOut(record, pending), this.#clickTimeoutMs);
      this.#startOne(record, [...carried, pending]);
      if (!this.#running.has(extId)) {
        // Restart failed to even create a transport; the scheduled
        // start retry carries the click, but tell the user now.
        this.#ui.toast(
          `拡張機能「${record.manifest.name}」が応答しません。自動で再起動を試みています`,
          record.manifest.name,
        );
      }
      this.#changed();
      return;
    }
    this.#ui.toast(
      `拡張機能「${record.manifest.name}」が応答しません。設定 > 拡張機能で再起動・再インストールしてください`,
      record.manifest.name,
    );
  }

  /** Whether the guest document of an extension accepted its port. */
  isGuestReady(id: string): boolean {
    return this.#running.get(id)?.ready ?? false;
  }

  /**
   * Update installed bundled extensions to the shipped versions.
   * Only records installed from the bundled set, only when the shipped
   * manifest is newer and its scopes are a subset of the approved
   * scopes (no silent scope expansion); enabled state and options are
   * preserved by install(). Returns the updated extension ids.
   */
  async updateBundled(
    bundled: { id: string; files: Record<string, string> }[],
  ): Promise<string[]> {
    const encoder = new TextEncoder();
    const updated: string[] = [];
    for (const entry of bundled) {
      const existing = this.#records.get(entry.id);
      if (!existing?.bundled) continue;
      const files = Object.fromEntries(
        Object.entries(entry.files).map(([path, text]) => [path, encoder.encode(text)]),
      );
      let manifest;
      try {
        manifest = parseManifest(files);
      } catch (e) {
        console.error(`[lineext] bundled ${entry.id} manifest invalid; skipping update`, e);
        logEvent("error", "ext", `bundled ${entry.id} manifest invalid: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      if (compareVersions(manifest.version, existing.manifest.version) <= 0) continue;
      if (!manifest.scopes.every((scope) => existing.manifest.scopes.includes(scope))) {
        logEvent("warn", "ext", `bundled ${entry.id} update skipped: scope expansion needs re-approval`);
        continue; // scope expansion needs manual re-approval
      }
      try {
        await this.install(files, { bundled: true });
        updated.push(entry.id);
      } catch (e) {
        // One failing bundled update must not abort the rest (or the
        // caller's restoreUiState chain).
        console.error(`[lineext] bundled ${entry.id} update failed`, e);
        logEvent("error", "ext", `bundled ${entry.id} update failed: ${e instanceof Error ? e.message : String(e)}`);
        this.#ui.toast(
          `同梱拡張機能「${existing.manifest.name}」の更新に失敗しました: ${e instanceof Error ? e.message : String(e)}`,
          existing.manifest.name,
        );
      }
    }
    return updated;
  }

  /** Buttons declared by enabled extensions for a location. */
  buttonsFor(location: ButtonContext["location"]): { extId: string; extName: string; buttonId: string; label: string }[] {
    const out: { extId: string; extName: string; buttonId: string; label: string }[] = [];
    for (const record of this.records()) {
      if (!record.enabled || !this.#running.has(record.id)) continue;
      for (const button of record.manifest.ui?.buttons ?? []) {
        if (button.location === location) {
          out.push({ extId: record.id, extName: record.manifest.name, buttonId: button.id, label: button.label });
        }
      }
    }
    return out;
  }

  /** Custom tabs from enabled extensions (manifest + API-added), install order. */
  customTabs(): { extId: string; extName: string; tabId: string; label: string; iconUrl?: string; badge: number }[] {
    const out: ReturnType<ExtensionHost["customTabs"]> = [];
    for (const record of this.records()) {
      if (!record.enabled) continue;
      const tabs = [
        ...(record.manifest.ui?.customTabs ?? []),
        ...(this.#dynamicTabs.get(record.id) ?? []),
      ];
      const seen = new Set<string>();
      for (const tab of tabs) {
        if (seen.has(tab.id)) continue;
        seen.add(tab.id);
        out.push({
          extId: record.id, extName: record.manifest.name, tabId: tab.id,
          label: tab.label, iconUrl: tab.iconUrl,
          badge: this.#tabBadges.get(`${record.id}:${tab.id}`) ?? 0,
        });
      }
    }
    return out;
  }

  clickTab(extId: string, tabId: string): void {
    const record = this.#records.get(extId);
    if (!record?.enabled) return;
    if (!this.#running.has(extId)) {
      // Guest start failed earlier (e.g. panel container not mounted yet
      // at host start) or was stopped: retry once like clickButton does,
      // otherwise the panel wrapper does not exist and the click is a
      // silent no-op ("LIFFが開かない").
      this.#resetFailures(extId);
      this.#startOne(record);
      if (!this.#running.has(extId)) {
        this.#ui.toast(
          `拡張機能「${record.manifest.name}」を起動できませんでした。自動で再試行します`,
          record.manifest.name,
        );
        return;
      }
    }
    this.#sendEvent(extId, "tab.clicked", { tabId });
    if (record.manifest.ui?.panel) {
      this.openPanelId = extId;
      this.#ui.openPanel(extId);
      this.#sendEvent(extId, "panel.opened", {});
      this.#changed();
    }
  }

  #onBackendEvent(event: BackendEvent): void {
    if (event.type === "message") {
      const m = event.message;
      if (isSquareChatMid(m.chatMid)) {
        this.broadcastEvent("square.message.received", { chatMid: m.chatMid, squareMessage: toSquareMessage(m) });
      } else {
        this.broadcastEvent("message.received", { chatMid: m.chatMid, message: toLineMessage(m) });
      }
      this.#renderCache.clear();
    } else if (event.type === "message-updated") {
      const m = event.message;
      const square = isSquareChatMid(m.chatMid);
      if (m.unsent) {
        this.broadcastEvent(square ? "square.message.unsent" : "message.unsent",
          { chatMid: m.chatMid, messageId: m.id });
      } else if (m.reactions?.length) {
        this.broadcastEvent("message.reacted", {
          chatMid: m.chatMid, messageId: m.id,
          reactions: toLineMessage(m).reactions,
        });
      }
      this.broadcastEvent("message.updated", {
        chatMid: m.chatMid,
        ...(square ? { squareMessage: toSquareMessage(m) } : { message: toLineMessage(m) }),
      });
      this.#renderCache.clear();
      this.#changed();
    } else if (event.type === "message-read") {
      const square = isSquareChatMid(event.chatMid);
      this.broadcastEvent(square ? "square.message.read" : "message.read", {
        chatMid: event.chatMid, messageId: event.messageId, readerMid: event.readerMid, at: event.at,
        ...(event.self ? { self: true } : {}),
      });
    } else if (event.type === "member") {
      this.broadcastEvent(event.joined ? "member.joined" : "member.left",
        { chatMid: event.chatMid, mid: event.mid });
    } else if (event.type === "chat-updated") {
      this.broadcastEvent(isSquareChatMid(event.chatMid) ? "square.chat.updated" : "chat.updated",
        { chatMid: event.chatMid });
    }
  }

  // ------------------------------------------------------------ hooks ----

  async #invokeHook<T>(running: Running, name: HookName, payload: unknown): Promise<T | undefined> {
    if (!running.hooks.has(name)) return undefined;
    const id = this.#nextHookId++;
    const result = new Promise<unknown>((resolve) => {
      running.hookWaiters.set(id, { resolve });
      setTimeout(() => {
        if (running.hookWaiters.delete(id)) resolve(undefined); // timeout = allow
      }, this.#hookTimeoutMs);
    });
    running.transport.post({ kind: "hook", id, name, payload });
    return (await result) as T | undefined;
  }

  #hookRunners(name: HookName): Running[] {
    // Running-based (not records()) so web guests' beforeSend /
    // beforeMarkRead hooks apply too; install order via record.order.
    return [...this.#running.values()]
      .filter((r) => r.hooks.has(name))
      .sort((a, b) => a.record.order - b.record.order);
  }

  /** Run beforeSend hooks in install order. */
  async beforeSend(input: { chatMid: string; text: string; memberCount?: number; square?: boolean }): Promise<BeforeSendResult> {
    let text = input.text;
    for (const running of this.#hookRunners("beforeSend")) {
      const result = await this.#invokeHook<BeforeSendResult>(running, "beforeSend", { ...input, text });
      if (!result) continue;
      if (result.action === "cancel") return { action: "cancel" };
      if (result.action === "modify" && typeof result.text === "string") text = result.text;
    }
    return text === input.text ? { action: "allow" } : { action: "modify", text };
  }

  async beforeMarkRead(input: { chatMid: string; messageId: string }): Promise<BeforeMarkReadResult> {
    for (const running of this.#hookRunners("beforeMarkRead")) {
      const result = await this.#invokeHook<BeforeMarkReadResult>(running, "beforeMarkRead", input);
      if (result?.action === "suppress") return { action: "suppress" };
    }
    return { action: "allow" };
  }

  /** markRead through hooks (UI path). Returns whether it was sent. */
  async markRead(chatMid: string, messageId: string): Promise<boolean> {
    const verdict = await this.beforeMarkRead({ chatMid, messageId });
    if (verdict.action === "suppress") return false;
    await this.#backend.markRead(chatMid, messageId);
    return true;
  }

  hasUriHooks(): boolean { return this.#hookRunners("beforeOpenUri").length > 0; }

  /**
   * Run beforeOpenUri hooks (uri.hook scope) in install order for a
   * line:// / liff:// / https://line.me/R/... /
   * https://liff.line.me/<liffId>... link about to open.
   * "pass" — including undefined, timeout, handler error and unknown
   * actions — continues to the next hook; "block" and "panel"
   * short-circuit. "panel" also opens that extension's panel (block
   * only when it declares none). Handlers may call host APIs (e.g.
   * lineext.ui.openPanel()) while the hook is pending: guest calls
   * are processed independently of hook waiters.
   */
  async beforeOpenUri(
    uri: string, kind: BeforeOpenUriKind,
    context?: BeforeOpenUriPayload["context"],
  ): Promise<"pass" | "block" | "panel"> {
    for (const running of this.#hookRunners("beforeOpenUri")) {
      const result = await this.#invokeHook<BeforeOpenUriResult>(
        running, "beforeOpenUri",
        { uri, kind, ...(context ? { context } : {}) },
      );
      if (result?.action === "block") return "block";
      if (result?.action === "panel") {
        const extId = running.record.id;
        if (running.record.manifest.ui?.panel) {
          this.openPanelId = extId;
          this.#ui.openPanel(extId);
          this.#sendEvent(extId, "panel.opened", {});
          this.#changed();
        }
        return "panel";
      }
    }
    return "pass";
  }

  hasRenderHooks(): boolean { return this.#hookRunners("renderMessage").length > 0; }
  hasDisplayNameHooks(): boolean { return this.#hookRunners("displayName").length > 0; }

  async renderMessage(dto: MessageDto): Promise<RenderMessageResult> {
    const cacheKey = `${dto.chatMid}:${dto.id}:${dto.unsent ? "u" : ""}:${dto.text ?? ""}`;
    const cached = this.#renderCache.get(cacheKey);
    if (cached) return cached;
    const merged: RenderMessageResult = { badges: [] };
    const square = isSquareChatMid(dto.chatMid);
    for (const running of this.#hookRunners("renderMessage")) {
      const result = await this.#invokeHook<RenderMessageResult>(running, "renderMessage", {
        chatMid: dto.chatMid,
        unsent: Boolean(dto.unsent),
        ...(square ? { squareMessage: toSquareMessage(dto) } : { message: toLineMessage(dto) }),
      });
      if (!result) continue;
      if (Array.isArray(result.badges)) {
        merged.badges!.push(...result.badges.filter((b) => typeof b === "string").slice(0, 4).map((b) => b.slice(0, 24)));
      }
      if (result.markdown) merged.markdown = true;
      if (typeof result.text === "string" && merged.text === undefined) merged.text = result.text.slice(0, 10000);
    }
    this.#renderCache.set(cacheKey, merged);
    return merged;
  }

  async displayName(kind: "user" | "chat" | "squareMember", mid: string, name: string): Promise<string> {
    const cacheKey = `${kind}:${mid}:${name}`;
    const cached = this.#nameCache.get(cacheKey);
    if (cached !== undefined) return cached;
    let current = name;
    for (const running of this.#hookRunners("displayName")) {
      const result = await this.#invokeHook<DisplayNameResult>(running, "displayName", { kind, mid, name: current });
      if (result && typeof result.name === "string" && result.name) current = result.name.slice(0, 100);
    }
    this.#nameCache.set(cacheKey, current);
    return current;
  }

  /** Re-apply persisted UI state (extension theme data + tabs). */
  async restoreUiState(): Promise<void> {
    await this.#loadExtensionTheme();
    for (const record of this.records()) {
      if (!record.enabled) continue;
      await this.#restoreUiFor(record);
    }
  }

  /** 設定画面表示用: 現在の拡張着せ替えデータの概要。 */
  extensionThemeInfo(): {
    name: string | null;
    updatedBy: string | null;
    updatedAt: number | null;
    hasData: boolean;
    compatIcons: boolean;
    compatSlots: string[];
    font: { name: string | null; format: string; size: number } | null;
  } {
    const data = this.#extensionTheme;
    return {
      name: data?.name ?? null,
      updatedBy: data?.updatedBy ?? null,
      updatedAt: data?.updatedAt ?? null,
      hasData: !!data && !extensionThemeDataIsEmpty(data),
      compatIcons: data?.compatIcons ?? false,
      compatSlots: [...(data?.compatSlots ?? [])],
      font: data?.font
        ? {
          name: data.font.name ?? null,
          format: data.font.format,
          size: data.font.blob.size,
        }
        : null,
    };
  }

  /** 設定画面からの解除（本体データなので拡張の有無によらない）。 */
  async clearExtensionTheme(): Promise<void> {
    await this.#loadExtensionTheme();
    this.#extensionTheme = emptyExtensionThemeData();
    await this.#store.kvDelete(HOST_KV_ID, EXTENSION_THEME_KV_KEY);
    this.#ui.applyExtensionTheme(null);
    this.#changed();
  }

  async #restoreUiFor(record: InstalledExtension): Promise<void> {
    try {
      const tabs = await this.#store.kvGet(record.id, "__tabs");
      if (tabs && typeof tabs === "object") this.#ui.applyTabsVisibility(record.id, tabs as Record<string, boolean>);
    } catch (e) {
      console.error(`[lineext] restoreUiState failed for ${record.id}`, e);
      logEvent("error", "ext", `restoreUiState failed for ${record.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * 拡張着せ替えデータを本体領域から読む（初回のみ）。無ければ
   * 旧形式（拡張ごとの __themePackage の extension 分、__theme、
   * __icons）から移行し、light/dark 分は破棄する。
   */
  async #loadExtensionTheme(): Promise<ExtensionThemeData> {
    if (this.#extensionTheme) return this.#extensionTheme;
    this.#extensionThemeLoad ??= (async () => {
      const saved = await this.#store.kvGet(HOST_KV_ID, EXTENSION_THEME_KV_KEY);
      let data: ExtensionThemeData;
      if (saved && typeof saved === "object") {
        data = await this.#resolveSavedExtensionTheme(saved as Record<string, unknown>);
      } else {
        data = await this.#migrateExtensionTheme();
        if (!extensionThemeDataIsEmpty(data)) {
          await this.#store.kvSet(HOST_KV_ID, EXTENSION_THEME_KV_KEY,
            serializeExtensionThemeData(data));
        }
      }
      this.#extensionTheme = data;
      this.#ui.applyExtensionTheme(
        extensionThemeDataIsEmpty(data) ? null : data);
      return data;
    })();
    try {
      return await this.#extensionThemeLoad;
    } catch (e) {
      this.#extensionThemeLoad = null;
      throw e;
    }
  }

  async #saveExtensionTheme(updatedBy: string): Promise<void> {
    const data = this.#extensionTheme ?? emptyExtensionThemeData();
    data.updatedBy = updatedBy;
    data.updatedAt = Date.now();
    this.#extensionTheme = data;
    if (extensionThemeDataIsEmpty(data)) {
      await this.#store.kvDelete(HOST_KV_ID, EXTENSION_THEME_KV_KEY);
      this.#ui.applyExtensionTheme(null);
    } else {
      await this.#store.kvSet(HOST_KV_ID, EXTENSION_THEME_KV_KEY,
        serializeExtensionThemeData(data));
      this.#ui.applyExtensionTheme(data);
    }
    this.#changed();
  }

  async #resolveSavedExtensionTheme(
    saved: Record<string, unknown>,
  ): Promise<ExtensionThemeData> {
    const data = emptyExtensionThemeData();
    // 既存保存データに無ければ false（移行）。
    data.compatIcons = saved.compatIcons === true;
    const pkg = await this.#resolveSavedThemePackage(
      HOST_KV_ID, saved, data.compatIcons);
    if (pkg) {
      data.variables = pkg.variables;
      data.images = pkg.images;
      data.compatSlots = [...(pkg.compatSlots ?? [])];
      if (pkg.name) data.name = pkg.name;
      if (saved.zip instanceof Blob) data.zip = saved.zip;
    }
    if (saved.cssVariables && typeof saved.cssVariables === "object") {
      try {
        data.cssVariables = validateThemeVariables(saved.cssVariables);
      } catch { /* stale */ }
    }
    if (saved.icons && typeof saved.icons === "object"
      && Object.keys(saved.icons as object).length) {
      try { data.icons = validateThemeIcons(saved.icons); } catch { /* stale */ }
    }
    const font = await resolveSavedThemeFont(saved.font);
    if (font) data.font = font;
    if (typeof saved.updatedBy === "string") data.updatedBy = saved.updatedBy;
    if (typeof saved.updatedAt === "number") data.updatedAt = saved.updatedAt;
    return data;
  }

  /**
   * 旧形式からの移行。拡張ごとの保存分のうち extension 分だけを
   * 本体データへ取り込み、light/dark 分は破棄する。複数拡張分は
   * 更新順に後勝ち、同梱 theme 拡張を最後（優先）にする。
   * 移行後は旧キーを消す。
   */
  async #migrateExtensionTheme(): Promise<ExtensionThemeData> {
    const data = emptyExtensionThemeData();
    const records = [...this.records()].sort((a, b) => {
      const rank = (r: InstalledExtension) => (r.id === "theme" ? 1 : 0);
      return rank(a) - rank(b) || a.updatedAt - b.updatedAt;
    });
    for (const record of records) {
      let touched = false;
      if (record.manifest.scopes.includes("ui.themeImages")) {
        const saved = await this.#store.kvGet(record.id, "__themePackage");
        const entry = savedExtensionThemeEntry(saved);
        if (entry) {
          // 旧形式に互換アイコン設定は無いため false で再変換する。
          const pkg = await this.#resolveSavedThemePackage(record.id, entry, false);
          if (pkg) {
            data.variables = pkg.variables;
            data.images = pkg.images;
            data.compatIcons = false;
            data.compatSlots = [...(pkg.compatSlots ?? [])];
            if (pkg.name) data.name = pkg.name;
            else delete data.name;
            if (entry.zip instanceof Blob) data.zip = entry.zip;
            else delete data.zip;
            touched = true;
          }
        }
      }
      const theme = await this.#store.kvGet(record.id, "__theme");
      if (theme && typeof theme === "object") {
        try {
          data.cssVariables = validateThemeVariables(theme);
          touched = true;
        } catch { /* stale */ }
      }
      const icons = await this.#store.kvGet(record.id, "__icons");
      if (icons && typeof icons === "object"
        && Object.keys(icons as object).length) {
        try {
          data.icons = validateThemeIcons(icons);
          touched = true;
        } catch { /* stale */ }
      }
      if (touched) {
        data.updatedBy = record.id;
        data.updatedAt = record.updatedAt;
      }
      await this.#store.kvDelete(record.id, "__themePackage");
      await this.#store.kvDelete(record.id, "__theme");
      await this.#store.kvDelete(record.id, "__icons");
    }
    return data;
  }

  /**
   * 永続化されたパッケージを解決する。ZIPがあれば再変換し
   * （対応表更新に追随）、失敗時は保存済み解決結果を使う。
   */
  async #resolveSavedThemePackage(
    extId: string,
    data: Record<string, unknown>,
    compatIcons = false,
  ): Promise<ThemePackage | null> {
    if (data.zip instanceof Blob && data.zip.size <= MAX_THEME_ZIP_BYTES) {
      try {
        // 保存時の互換アイコン設定で再変換し、compatSlots も復元する。
        const converted = await convertThemeZip(
          new Uint8Array(await data.zip.arrayBuffer()), { compatIcons },
        );
        return {
          variables: converted.variables,
          images: converted.images,
          compatSlots: [...converted.compatSlots],
          ...(converted.name ? { name: converted.name } : {}),
        };
      } catch (e) {
        logEvent("warn", "ext", `theme zip reconvert failed for ${extId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const variables = sanitizeThemePackageVariables(data.variables);
    let images: Partial<Record<ThemeImageSlot, Blob>> = {};
    if (data.images && typeof data.images === "object"
      && Object.keys(data.images as object).length) {
      try {
        images = await validateThemeImagesInput(data.images);
      } catch {
        images = {};
      }
    }
    if (!Object.keys(variables).length && !Object.keys(images).length) return null;
    return {
      variables,
      images,
      // 再変換できなかった場合は保存済み compatSlots を復元する。
      compatSlots: sanitizeCompatSlots(data.compatSlots, images),
      ...(typeof data.name === "string" && data.name
        ? { name: data.name.slice(0, 100) }
        : {}),
    };
  }

}

// -------------------------------------------------------------- helpers ----

export function base64Encode(data: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < data.length; i += chunk) {
    binary += String.fromCharCode(...data.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function mimeOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  return {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    svg: "image/svg+xml", webp: "image/webp", css: "text/css", js: "text/javascript",
    html: "text/html", json: "application/json", txt: "text/plain", md: "text/markdown",
  }[ext ?? ""] ?? "application/octet-stream";
}

export function validateCustomTab(value: unknown): ExtCustomTab {
  const t = value as Record<string, unknown> | null;
  if (!t || typeof t !== "object") throw new Error("tab is required");
  if (typeof t.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(t.id)) {
    throw new Error("tab.id is invalid");
  }
  if (typeof t.label !== "string" || !t.label || t.label.length > 20) {
    throw new Error("tab.label is required (<=20 chars)");
  }
  if (t.iconUrl !== undefined
    && (typeof t.iconUrl !== "string" || !/^https:\/\/[^\s]+$/.test(t.iconUrl))) {
    throw new Error("tab.iconUrl must be an https URL");
  }
  return { id: t.id, label: t.label, iconUrl: t.iconUrl as string | undefined };
}

const THEME_VAR_RE = /^--[a-z][a-z0-9-]{0,63}$/;
export function validateThemeVariables(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("theme variables must be an object");
  }
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!THEME_VAR_RE.test(key)) throw new Error(`invalid CSS variable name: ${key}`);
    if (typeof raw !== "string" || raw.length > 200) throw new Error(`invalid theme value for ${key}`);
    if (/url\s*\(|expression\s*\(|[;{}<>\\]/.test(raw)) throw new Error(`unsafe theme value for ${key}`);
    out[key] = raw;
  }
  if (Object.keys(out).length > 64) throw new Error("too many theme variables");
  return out;
}

/**
 * 着せ替え操作の対象は拡張着せ替えデータのみ。旧APIの
 * {mode:"light"|"dark"} は書き換え不能なライト（標準）/ダーク（ブラック）を指すため
 * エラーにする（黙って無視しない）。省略と "extension" は受理。
 */
export function assertExtensionThemeTarget(p: Record<string, unknown>): void {
  const mode = p.mode;
  if (mode === undefined || mode === null || mode === "extension") return;
  if (mode === "light" || mode === "dark") {
    throw new Error(
      `theme mode "${mode}" is read-only (light=standard, dark=black); ` +
      "extension theme operations only target the extension theme data",
    );
  }
  throw new Error(`invalid theme mode: ${String(mode)} (expected "extension")`);
}

/** 拡張着せ替えデータの永続化形式（ZIP再変換用にZIP自体も含む）。 */
export function serializeExtensionThemeData(
  data: ExtensionThemeData,
): Record<string, unknown> {
  return {
    ...(data.zip ? { zip: data.zip } : {}),
    ...(data.name ? { name: data.name } : {}),
    variables: data.variables,
    images: data.images,
    cssVariables: data.cssVariables,
    icons: data.icons,
    compatIcons: data.compatIcons,
    compatSlots: [...data.compatSlots],
    ...(data.font ? { font: data.font } : {}),
    ...(data.updatedBy ? { updatedBy: data.updatedBy } : {}),
    ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
  };
}

/**
 * 旧形式の保存済み着せ替えから extension 分を取り出す。
 * モード別形式は extension のみ、旧単一パッケージ形式はそのまま
 * （当時は拡張着せ替えそのものだったため）。light/dark は破棄。
 */
export function savedExtensionThemeEntry(
  saved: unknown,
): Record<string, unknown> | null {
  if (!saved || typeof saved !== "object") return null;
  const data = saved as Record<string, unknown>;
  const entry = data.extension;
  if (entry && typeof entry === "object") {
    return entry as Record<string, unknown>;
  }
  if ("light" in data || "dark" in data) return null;
  if ("zip" in data || "variables" in data || "images" in data) return data;
  return null;
}

/**
 * 互換アイコン設定の検証。applyThemeZip は省略時 false、
 * setThemeCompatIcons は boolean 必須。boolean 以外はエラー。
 */
export function parseCompatIcons(value: unknown, required: boolean): boolean {
  if (value === undefined && !required) return false;
  if (typeof value !== "boolean") {
    throw new Error("compatIcons must be a boolean");
  }
  return value;
}

/** 保存済み compatSlots の検証（実在する画像スロットのみ残す）。 */
export function sanitizeCompatSlots(
  value: unknown,
  images: Partial<Record<ThemeImageSlot, Blob>>,
): string[] {
  if (!Array.isArray(value)) return [];
  const slots = new Set(Object.keys(images));
  return [...new Set(value.filter(
    (slot): slot is string => typeof slot === "string" && slots.has(slot)))];
}

/** ui.applyThemeZip の入力（Blob / ArrayBuffer / Uint8Array）を bytes 化。 */
export async function themeZipBytes(value: unknown): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (value instanceof Blob) bytes = new Uint8Array(await value.arrayBuffer());
  else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
  else if (value instanceof Uint8Array) bytes = value;
  else throw new Error("theme zip must be a Blob");
  if (!bytes.length) throw new Error("theme zip is empty");
  if (bytes.length > MAX_THEME_ZIP_BYTES) {
    throw new Error(`theme zip too large (>${MAX_THEME_ZIP_BYTES} bytes)`);
  }
  return bytes;
}

/**
 * 永続化されたパッケージ変数の検証。変換結果は64件上限の
 * validateThemeVariables を超えるため、件数上限だけ緩めた同等検証。
 */
export function sanitizeThemePackageVariables(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= 256) break;
    if (!THEME_VAR_RE.test(key)) continue;
    if (typeof raw !== "string" || raw.length > 200) continue;
    if (/url\s*\(|expression\s*\(|[;{}<>\\]/.test(raw)) continue;
    out[key] = raw;
  }
  return out;
}

const ICON_DATA_URL_RE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export function validateThemeIcons(value: unknown): ThemeIconSet {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("icons must be an object");
  }
  const out: ThemeIconSet = {};
  let total = 0;
  for (const [slot, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!(THEME_ICON_SLOTS as readonly string[]).includes(slot)) {
      throw new Error(`unknown icon slot: ${slot}`);
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error(`icon ${slot} must be {off, on?}`);
    }
    const { off, on } = raw as Record<string, unknown>;
    for (const [k, v] of [["off", off], ["on", on]] as const) {
      if (v === undefined && k === "on") continue;
      if (typeof v !== "string" || !ICON_DATA_URL_RE.test(v)) {
        throw new Error(`icon ${slot}.${k} must be a data:image/(png|jpeg|gif|webp);base64 URL`);
      }
      if (v.length > 512 * 1024) throw new Error(`icon ${slot}.${k} too large (>512KB)`);
      total += v.length;
    }
    out[slot as keyof ThemeIconSet] = on ? { off: off as string, on: on as string } : { off: off as string };
  }
  if (!Object.keys(out).length) throw new Error("icons is empty");
  if (total > 2 * 1024 * 1024) throw new Error("icons total too large (>2MB)");
  return out;
}

const TAB_IDS = ["friends", "chats", "squares", "addFriend"];
export function validateTabsVisibility(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("tabs visibility must be an object");
  }
  const out: Record<string, boolean> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    // "settings" can never be hidden (recovery path); unknown ids rejected.
    if (!TAB_IDS.includes(key)) throw new Error(`unknown or protected tab: ${key}`);
    if (typeof raw !== "boolean") throw new Error(`tab visibility must be boolean: ${key}`);
    out[key] = raw;
  }
  return out;
}

/** Numeric dotted-version compare: >0 when a is newer than b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((v) => Number.parseInt(v, 10) || 0);
  const pb = b.split(".").map((v) => Number.parseInt(v, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}
