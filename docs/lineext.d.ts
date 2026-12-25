// Type definitions for the linejs-app extension API (globalThis.lineext).
//
// Usage (JavaScript + JSDoc, no build step):
//   /// <reference path="./lineext.d.ts" />
//   /** @type {LineExt.Api} */ const lineext = globalThis.lineext;
// or in TypeScript, include this file in "types"/"files" and use the
// global `lineext` / `LineExt` namespace directly.
//
// LINE object shapes (Message / SquareMessage / Profile / Contact /
// Chat / Square / SquareChat / SquareMember) follow
// @evex-dev/linejs-types. This file does not depend on that package:
// those objects are declared structurally with the fields the host
// guarantees plus an index signature. If you install
// @evex-dev/linejs-types, cast for the full shape, e.g.
//   const msg = /** @type {import("@evex-dev/linejs-types").Message} */
//     (/** @type {unknown} */ (payload.message));
// Host guarantees: E2EE text is decrypted; `chunks`, tokens and keys
// are never included; Int64 fields are numbers; unknown fields are
// filled with type-appropriate empty values.
//
// Specification: docs/EXTENSIONS.md (zip extensions) and
// docs/WEB-EXTENSIONS.md (web extensions via lineextweb.js; the web
// client adds lineext.init() and uses LineExt.WebManifest).

declare namespace LineExt {
  // ---------------------------------------------------------- manifest --
  type Scope =
    | "profile.read" | "friends.read"
    | "talk.read" | "talk.write" | "talk.events"
    | "talk.hook.send" | "talk.hook.read" | "uri.hook"
    | "square.read" | "square.write" | "square.events"
    | "note.read" | "note.write"
    | "storage"
    | "ui.button" | "ui.panel" | "ui.toast" | "ui.confirm"
    | "ui.theme" | "ui.themeImages" | "ui.tabs" | "ui.render" | "ui.customTab"
    | "clipboard.write" | "network" | "notifications"
    | "debug.raw" | "debug.logs" | "liff.token";

  /**
   * Theme image slots for ui.setThemeImages (ui.themeImages scope).
   * Values are PNG Blobs; unknown slot names are rejected by the host.
   */
  type ThemeImageSlot =
    // GNB / nav icons (normal + selected;
    // "nav-add-friend"[-selected] is accepted as an alias)
    | "gnb-bg" | "badge-bg" | "badge-new"
    | "nav-friends" | "nav-friends-selected"
    | "nav-chats" | "nav-chats-selected"
    | "nav-squares" | "nav-squares-selected"
    | "nav-addFriend" | "nav-addFriend-selected"
    | "nav-settings" | "nav-settings-selected"
    // header / talk room
    | "header-bg" | "room-bg" | "room-bg-top"
    | "bubble-own" | "bubble-other"
    | "bubble-own-notail" | "bubble-other-notail"
    | "date-bg"
    // composer
    | "composer-bg" | "composer-camera" | "composer-photo"
    | "composer-sticker" | "composer-keyboard"
    // lists / defaults / states
    | "search-icon" | "checkbox" | "checkbox-selected" | "new-badge"
    | "avatar-user" | "avatar-group"
    | "empty" | "error";

  type ButtonLocation =
    | "messageMenu"        // メッセージの操作メニュー
    | "chatHeader"         // トーク画面ヘッダー（上部バー）
    | "friendMenu"         // 友だち一覧の右クリックメニュー
    | "userMenu"           // ユーザープロフィール
    | "groupMenu"          // グループトークのメニュー
    | "chatMenu"           // トーク画面のメニュー（ヘッダー「…」）
    | "chatListItem"       // トーク一覧の右クリックメニュー
    | "squareMenu"         // オープンチャット一覧の右クリックメニュー
    | "squareChatMenu";    // オープンチャットのチャット一覧／トークのメニュー

  interface Button {
    id: string;
    location: ButtonLocation;
    label: string;
    /** Zip: path inside the package. Web: https icon URL. */
    icon?: string;
  }

  type OptionType = "boolean" | "string" | "number" | "select" | "stringList";
  interface Option {
    type: OptionType;
    label: string;
    description?: string;
    default?: unknown;
    /** For type="select". */
    choices?: { value: string; label: string }[];
    min?: number;
    max?: number;
  }

  interface CustomTab {
    id: string;
    label: string;
    /** Optional https icon URL; absent = label-initial fallback. */
    iconUrl?: string;
  }

  interface Manifest {
    manifestVersion: 1;
    id: string;
    name: string;
    version: string;
    description?: string;
    author?: string;
    icon?: string;
    /** Worker entry. Required when ui.panel is absent. */
    main?: string;
    ui?: {
      panel?: { entry: string; title: string; width?: number; height?: number };
      buttons?: Button[];
      /** Custom tabs in the rail / mobile bottom bar (ui.customTab). */
      customTabs?: CustomTab[];
    };
    scopes: Scope[];
    /**
     * LIFF apps this extension may use (liff.token scope).
     * liffId may be "*" (any id; per-id runtime approval still applies).
     */
    liff?: { apps: { liffId: string; scopes: string[] }[] };
    /** Allowed hosts for network.fetch (exact host or "*.example.com"). */
    networkHosts?: string[];
    options?: Record<string, Option>;
  }

  // ---------------------------------------------------- web extension --
  /**
   * Manifest declared via lineext.init() by a web extension page
   * (installed into linejs-app from its URL). Same as Manifest —
   * panel/buttons/customTabs and every scope work — minus the
   * package fields: no main (the page itself is the entry), no
   * ui.panel.entry (the page itself is the panel), and icon /
   * button icons are https URLs instead of package paths.
   */
  interface WebManifest {
    manifestVersion: 1;
    id: string;
    name: string;
    version: string;
    description?: string;
    author?: string;
    /** https icon URL. */
    icon?: string;
    ui?: {
      panel?: { title: string; width?: number; height?: number };
      buttons?: Button[];
      customTabs?: CustomTab[];
    };
    scopes: Scope[];
    /** LIFF apps this extension may use (liff.token scope). */
    liff?: { apps: { liffId: string; scopes: string[] }[] };
    /** Allowed hosts for network.fetch (exact host or "*.example.com"). */
    networkHosts?: string[];
    options?: Record<string, Option>;
  }

  interface InitOptions {
    /**
     * Extra origins allowed to act as the linejs-app host (self-hosted
     * linejs-app, bookmarklet host page, dev). The Pages origin, the
     * Chrome extension origin, and http://localhost / 127.0.0.1 are
     * always allowed.
     */
    hostOrigins?: string[];
  }

  // ------------------------------------------------------ LINE objects --
  // Structural subsets of @evex-dev/linejs-types shapes (see header).
  interface LineObject { [key: string]: unknown }

  interface Profile extends LineObject {
    mid: string;
    displayName: string;
    pictureUrl?: string;
    statusMessage?: string;
  }
  interface Contact extends LineObject {
    mid: string;
    displayName: string;
    pictureUrl?: string;
    statusMessage?: string;
  }
  interface Chat extends LineObject {
    chatMid: string;
    type: string;
    name?: string;
  }
  interface Message extends LineObject {
    id: string;
    from: string;
    to: string;
    toType: string;
    createdTime: number;
    /** Decrypted text ("" when decryption failed / non-text). */
    text: string;
    contentType: string;
    contentMetadata: Record<string, string>;
    relatedMessageId: string;
    readCount: number;
    reactions?: unknown[];
  }
  interface SquareMessage extends LineObject {
    squareMessageId?: string;
    message?: Message;
    [key: string]: unknown;
  }
  interface Square extends LineObject {
    squareMid: string;
    name: string;
  }
  interface SquareChat extends LineObject {
    squareChatMid: string;
    squareMid: string;
    name?: string;
  }
  interface SquareMember extends LineObject {
    squareMemberMid: string;
    displayName: string;
  }

  interface MessagePage<T> {
    messages: T[];
    nextCursor?: string;
  }

  // -------------------------------------------------------------- note --
  type NoteScope =
    | { kind: "group"; chatMid: string }
    | { kind: "square"; chatMid: string; squareMid: string };

  interface Note {
    postId: string;
    /** Note home id: group chatMid ("c...") or squareMid ("s..."). */
    chatMid: string;
    /** Note text only; notes have no title. May be empty. */
    text: string;
    authorMid: string;
    authorName: string;
    createdAt: number;
    updatedAt: number;
    likeCount: number;
    likedByMe: boolean;
    commentCount: number;
    comments: NoteComment[];
    hasMedia: boolean;
    linkPreview?: { url: string; title?: string; description?: string; siteName?: string };
  }
  interface NoteComment {
    commentId: string;
    postId: string;
    authorMid: string;
    authorName: string;
    text: string;
    createdAt: number;
  }
  interface NoteInput { text: string }

  // -------------------------------------------------------------- liff --
  interface LiffContextRequest {
    /** Talk context (chat). Omit both for none context. */
    chatMid?: string;
    /** Open-chat context (squareChat). */
    squareChatMid?: string;
  }
  /** LIFF SDK getContext()-shaped JSON. */
  interface LiffContext {
    type: "utou" | "group" | "room" | "squareChat" | "external" | "none";
    viewType: string;
    userId?: string;
    utouId?: string;
    groupId?: string;
    roomId?: string;
    squareChatId?: string;
    chatMid?: string;
    squareChatMid?: string;
    liffId: string;
  }
  interface LiffTokenOptions {
    /** Must be declared in manifest liff.apps (or covered by "*"). */
    liffId?: string;
    /** Subset of the declared scopes. */
    scopes?: string[];
    context?: LiffContextRequest;
    includeContextToken?: boolean;
  }
  interface LiffTokenResult {
    liffId: string;
    accessToken: string;
    idToken?: string;
    contextToken?: string;
    scopes: string[];
    requestedScopes: string[];
    context: LiffContext;
    endpointUrl: string;
    appName?: string;
    channelId?: string;
    accessTokenExpiresIn?: number;
  }
  interface LiffOpenOptions {
    liffId?: string;
    scopes?: string[];
    context?: LiffContextRequest;
  }
  interface LiffFetchOptions {
    /** Must be declared in manifest liff.apps (or covered by "*"). */
    liffId: string;
    /** Subset of the declared scopes. */
    scopes?: string[];
    context?: {
      /** Talk context (chat). */
      chatMid?: string;
      /** Open-chat context (squareChat). */
      squareChatMid?: string;
      /** Open-chat (Square) context. */
      squareMid?: string;
    };
    /**
     * Destination URL. Only w.line.me/poll/ajax/* and
     * square-api.line.me (/smw/*, /sm/api/*, /smsm/*) are allowed.
     */
    url: string;
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
    headers?: Record<string, string>;
    body?: string;
  }
  interface LiffFetchResult {
    status: number;
    ok: boolean;
    headers: Record<string, string>;
    bodyText: string;
  }

  // ------------------------------------------------------------ events --
  interface ButtonContext {
    location: ButtonLocation;
    chatMid?: string;
    messageId?: string;
    userMid?: string;
    squareMid?: string;
    squareChatMid?: string;
    /** True when the room is a Square chat (chatMid is a squareChatMid). */
    square?: boolean;
    message?: Message;
    target?: {
      kind: "message" | "user" | "chat" | "group" | "square" | "squareChat";
      data: unknown;
    };
    user?: Contact;
    chat?: Chat;
    squareData?: Square;
    squareChat?: SquareChat;
  }

  interface LogEntry {
    id: number;
    ts: number;
    level: "debug" | "info" | "warn" | "error";
    source: string;
    message: string;
    detail?: string;
  }

  /** Event type -> payload. Scope gating per docs/EXTENSIONS.md. */
  interface EventMap {
    "message.received": { chatMid: string; message: Message };
    "message.read": {
      chatMid: string; messageId: string; readerMid?: string;
      at?: number; self?: boolean;
    };
    "message.unsent": { chatMid: string; messageId: string };
    "message.reacted": { chatMid: string; messageId: string; reactions: unknown[] };
    "message.updated": { chatMid: string; message?: Message; squareMessage?: SquareMessage };
    "chat.updated": { chatMid: string };
    "member.joined": { chatMid: string; mid: string };
    "member.left": { chatMid: string; mid: string };
    "square.message.received": { chatMid: string; squareMessage: SquareMessage };
    "square.message.read": {
      chatMid: string; messageId: string; readerMid?: string;
      at?: number; self?: boolean;
    };
    "square.message.unsent": { chatMid: string; messageId: string };
    "square.chat.updated": { chatMid: string };
    "button.clicked": { buttonId: string; context: ButtonContext };
    "options.changed": { options: Record<string, unknown> };
    "panel.opened": Record<string, never>;
    "panel.closed": Record<string, never>;
    "log.entry": LogEntry;
    "tab.clicked": { tabId: string };
  }
  type EventType = keyof EventMap;

  // ------------------------------------------------------------- hooks --
  // renderMessage / displayName need the ui.render scope.
  // beforeSend / beforeMarkRead only intercept sends/read-marks
  // made from the host UI;
  // extension API calls bypass hooks (see docs/EXTENSIONS.md).
  // beforeOpenUri needs the uri.hook scope and only intercepts
  // line:// (incl. lineb://), liff://, https://line.me/R/... and
  // LIFF permanent links https://liff.line.me/<liffId>...
  // (incl. miniapp.line.me, kind "liff") link clicks; ordinary
  // http(s) links are never hooked.
  interface HookMap {
    beforeSend: {
      payload: { chatMid: string; text: string; memberCount?: number; square?: boolean };
      result: { action: "allow" | "cancel" | "modify"; text?: string };
    };
    beforeMarkRead: {
      payload: { chatMid: string; messageId: string };
      result: { action: "allow" | "suppress" };
    };
    renderMessage: {
      payload: {
        chatMid: string; unsent: boolean;
        message?: Message; squareMessage?: SquareMessage;
      };
      result: { badges?: string[]; markdown?: boolean; text?: string };
    };
    displayName: {
      payload: { kind: "user" | "chat" | "squareMember"; mid: string; name: string };
      result: { name?: string };
    };
    beforeOpenUri: {
      payload: {
        /** The URI as clicked (trimmed), before normalization. */
        uri: string;
        kind: "line" | "liff" | "lineMe";
        /**
         * Room context inferred from the current route at click
         * time (#/chats/c... -> chatMid, #/squares/s.../m... ->
         * squareMid + squareChatMid; empty/absent outside a talk).
         * URI query values are never context (e.g. the poll
         * LIFF's ?chatId= is encrypted, not a chatMid).
         */
        context?: {
          chatMid?: string;
          squareMid?: string;
          squareChatMid?: string;
        };
      };
      result: {
        /**
         * "pass" (also undefined / timeout / throw / unknown
         * action): next hook, then default handling. "block":
         * do not open. "panel": do not open, show this
         * extension's panel instead (block only when no panel
         * is declared). block/panel short-circuit later hooks.
         * The handler may call host APIs (e.g.
         * lineext.ui.openPanel()) while deciding.
         */
        action: "pass" | "block" | "panel";
      };
    };
  }
  type HookName = keyof HookMap;

  // --------------------------------------------------------------- api --
  type RawTarget =
    | { kind: "message"; chatMid: string; messageId: string; square?: boolean }
    | { kind: "user"; mid: string }
    | { kind: "profile" }
    | { kind: "chat" | "group"; chatMid: string }
    | { kind: "square"; squareMid: string }
    | { kind: "squareChat"; squareChatMid: string };

  interface NetworkFetchInit {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
    headers?: Record<string, string>;
    body?: string;
    /**
     * Response body encoding. Default "text" (bodyText, up to 2MB);
     * "base64" returns the raw body as bodyBase64 instead (binary
     * downloads such as images/archives, up to 8MB).
     */
    responseType?: "text" | "base64";
  }
  interface NetworkFetchResult {
    status: number;
    ok: boolean;
    headers: Record<string, string>;
    /** Present for responseType "text" (the default). */
    bodyText: string;
    /** Present instead of bodyText for responseType "base64". */
    bodyBase64?: string;
  }

  interface Api {
    /**
     * Web extensions only (lineextweb.js): declare the manifest and
     * wait for linejs-app. The page is installed from its URL in
     * linejs-app (設定 > 拡張機能); linejs-app loads it in a hidden
     * iframe (shown as the panel when ui.panel is declared), checks
     * the presented manifest against the approved one, and connects
     * a MessagePort. Resolves with the same {manifest, options} as
     * ready() once connected; rejects when the manifest is invalid
     * or outside the approval (reinstall to re-approve). Opened
     * standalone (not embedded by linejs-app) it never resolves.
     * One init per page: same manifest returns the same promise, a
     * different one rejects. API calls / subscriptions / hooks made
     * before init completes are queued. Not present in zip guests.
     */
    init(
      manifest: WebManifest, options?: InitOptions,
    ): Promise<{ manifest: Manifest; options: Record<string, unknown> }>;
    /** Own manifest; null until ready() resolves. */
    readonly manifest: Manifest | null;
    /** Current option values ({} until ready). */
    readonly options: Record<string, unknown>;
    ready(): Promise<{ manifest: Manifest; options: Record<string, unknown> }>;
    /** Subscribe to an event; returns an unsubscribe function. */
    on<T extends EventType>(
      type: T, handler: (payload: EventMap[T]) => void,
    ): () => void;
    hook<T extends HookName>(
      name: T,
      handler: (
        payload: HookMap[T]["payload"],
      ) => HookMap[T]["result"] | undefined | Promise<HookMap[T]["result"] | undefined>,
    ): void;

    profile: {
      /** profile.read */
      me(): Promise<Profile>;
    };
    friends: {
      /** friends.read */
      list(): Promise<Contact[]>;
      searchByMid(mid: string): Promise<Contact | null>;
      search(query: string): Promise<Contact[]>;
    };
    talk: {
      /** talk.read */
      listChats(): Promise<Chat[]>;
      listMessages(chatMid: string, cursor?: string): Promise<MessagePage<Message>>;
      listMembers(chatMid: string): Promise<Contact[]>;
      getStickerImage(
        stickerId: string, animated?: boolean,
      ): Promise<{ mime: string; dataBase64: string; animated: boolean }>;
      /** talk.write */
      sendText(
        chatMid: string, text: string, options?: { replyToId?: string },
      ): Promise<Message>;
      sendSticker(
        chatMid: string, packageId: string, stickerId: string,
      ): Promise<Message>;
      /** Extension-initiated markRead bypasses beforeMarkRead hooks. */
      markRead(chatMid: string, messageId: string): Promise<null>;
      react(chatMid: string, messageId: string, reaction: string): Promise<null>;
      unsend(chatMid: string, messageId: string): Promise<null>;
    };
    square: {
      /** square.read */
      list(): Promise<Square[]>;
      listChats(): Promise<SquareChat[]>;
      listMessages(
        chatMid: string, cursor?: string,
      ): Promise<MessagePage<SquareMessage>>;
      listMembers(chatMid: string): Promise<SquareMember[]>;
      /** square.write */
      sendText(chatMid: string, text: string): Promise<SquareMessage>;
      markRead(chatMid: string, messageId: string): Promise<null>;
      react(chatMid: string, messageId: string, reaction: string): Promise<null>;
      unsend(chatMid: string, messageId: string): Promise<null>;
    };
    note: {
      /** note.read */
      list(scope: NoteScope): Promise<Note[]>;
      get(scope: NoteScope, postId: string): Promise<Note>;
      /** note.write */
      create(scope: NoteScope, input: NoteInput): Promise<Note>;
      update(scope: NoteScope, postId: string, input: NoteInput): Promise<Note>;
      delete(scope: NoteScope, postId: string): Promise<null>;
      createComment(
        scope: NoteScope, postId: string, text: string,
      ): Promise<NoteComment>;
      like(scope: NoteScope, postId: string): Promise<Note>;
      unlike(scope: NoteScope, postId: string): Promise<Note>;
    };
    storage: {
      /** storage; per-extension KV. Values must be structured-cloneable. */
      get<T = unknown>(key: string): Promise<T | null>;
      set(key: string, value: unknown): Promise<null>;
      delete(key: string): Promise<null>;
      keys(): Promise<string[]>;
    };
    optionsApi: {
      getAll(): Promise<Record<string, unknown>>;
      set(key: string, value: unknown): Promise<Record<string, unknown>>;
    };
    ui: {
      /** ui.toast (web: shown in the host overlay) */
      toast(text: string): Promise<null>;
      /** ui.confirm; resolves true when the user accepts. (web: host overlay) */
      confirm(input: { title: string; body?: string }): Promise<boolean>;
      /** ui.panel scope. */
      openPanel(): Promise<null>;
      closePanel(): Promise<null>;
      /**
       * ui.theme. Replace the CSS variables of the extension theme
       * data (a single host-held record that extensions operate on;
       * not per-extension, and it survives disable/uninstall).
       * Effective only while the extension theme is displayed:
       * light (standard theme) and dark (black theme) are
       * host-owned and never affected. Not on the web.
       */
      setTheme(variables: Record<string, string>): Promise<null>;
      clearTheme(): Promise<null>;
      /**
       * ui.themeImages. Apply an official theme ZIP (theme.json +
       * images/) to the extension theme data: the host converts
       * it and fully replaces the ZIP-derived colors and PNG
       * images of that single host-held record, persisting it
       * across restarts (it also survives disable/uninstall;
       * multiple extensions operating on it are last-wins).
       * ZIP up to 5MB / 512 files; unsupported theme.json keys
       * are ignored. Resolves the theme name (null when unnamed),
       * the applied image slots, and the number of color
       * variables.
       *
       * options.compatIcons (default false; non-boolean is an
       * error) allows compat icon reuse: when the theme lacks
       * the semantically matching nav image, the VOOM image
       * fills the open-chat tab, the wallet image fills the
       * settings tab, and the newsrow (preferred) or
       * invite/contacts image fills the add-friend tab.
       * Compat candidates only fill missing
       * slots (a semantic match always wins). The setting is
       * stored with the extension theme data and reused when
       * the ZIP is reconverted at startup; clearThemeImages
       * resets it to false. The result's compatSlots lists the
       * slots actually filled by compat reuse.
       *
       * There is no mode selection: the only target is the
       * extension theme data. For compatibility options.mode
       * accepts only "extension" (or omission); "light" / "dark"
       * are rejected with an error at runtime, because light
       * (standard theme) and dark (black theme) are host-owned
       * and cannot be rewritten by extensions. Display follows
       * the app setting's three states; while the extension
       * theme is displayed, anything the extension theme data
       * does not set falls back to the standard theme.
       */
      applyThemeZip(
        blob: Blob,
        options?: { mode?: "extension"; compatIcons?: boolean },
      ): Promise<{
        name: string | null;
        slots: string[];
        variables: number;
        compatIcons: boolean;
        compatSlots: string[];
      }>;
      /**
       * ui.themeImages. Change the compat-icons setting of the
       * extension theme data (see applyThemeZip). When a theme
       * ZIP is stored, the host reconverts it with the new
       * setting and swaps colors/images/name (setTheme/setIcons
       * parts are kept); if reconversion fails, nothing changes
       * and the call rejects. With no stored ZIP only the
       * setting value is kept (the display does not change, and
       * the next applyThemeZip still defaults to false when the
       * option is omitted). Effective immediately only while
       * the extension theme is displayed. Resolves the setting,
       * all slots, and the compat-filled slots.
       */
      setThemeCompatIcons(
        compatIcons: boolean,
      ): Promise<{
        compatIcons: boolean;
        slots: string[];
        compatSlots: string[];
      }>;
      /**
       * ui.themeImages. Merge theme images into the extension
       * theme data per slot (ThemeImageSlot name -> PNG Blob;
       * PNG only, 2MB per image / 8MB total). Persisted across
       * restarts. options.mode as in applyThemeZip (only
       * "extension" or omission; "light" / "dark" error).
       * Resolves all slots in the extension theme data.
       */
      setThemeImages(
        images: Record<string, Blob>,
        options?: { mode?: "extension" },
      ): Promise<{ slots: string[] }>;
      /**
       * ui.themeImages. Remove the ZIP-derived colors and images
       * from the extension theme data (setTheme variables and
       * setIcons icons are separate; clear them with clearTheme /
       * clearIcons). options.mode as in applyThemeZip (only
       * "extension" or omission; "light" / "dark" error).
       */
      clearThemeImages(
        options?: { mode?: "extension" },
      ): Promise<null>;
      /**
       * ui.themeImages (same scope as theme images: a binary
       * applied to the same host-held extension theme data, so no
       * new approval is needed). Set the theme font from a font
       * file Blob: woff2 / woff / ttf / otf only, up to 10MB,
       * verified by magic bytes (extension and Blob.type are not
       * trusted). options.name is a display name (defaults to
       * File.name when the Blob is a File); it is not used as the
       * CSS font-family. Resolves {name, format, size}.
       *
       * The font is an independent element of the extension
       * theme data: applyThemeZip / clearThemeImages / clearTheme
       * / clearIcons keep it; only clearThemeFont (or clearing
       * the extension theme in settings) removes it. It persists
       * across restarts and survives disable/uninstall. While
       * the extension theme is displayed the host registers it
       * with @font-face and points --font-family at it (taking
       * precedence over a setTheme --font-family); in light
       * (standard) / dark (black) it has no effect.
       * options.mode as in applyThemeZip (only "extension" or
       * omission; "light" / "dark" error).
       */
      setThemeFont(
        blob: Blob,
        options?: { name?: string; mode?: "extension" },
      ): Promise<{
        name: string | null;
        format: "woff2" | "woff" | "ttf" | "otf";
        size: number;
      }>;
      /**
       * ui.themeImages. Current theme font metadata, or null
       * when unset. The font bytes themselves are not returned.
       */
      getThemeFont(): Promise<{
        name: string | null;
        format: "woff2" | "woff" | "ttf" | "otf";
        size: number;
      } | null>;
      /** ui.themeImages. Remove the theme font only (colors, images and icons are kept). */
      clearThemeFont(
        options?: { mode?: "extension" },
      ): Promise<null>;
      /** ui.theme; replace the nav icons of the extension theme data. Values are data:image/(png|jpeg|gif|webp);base64 URLs (<=512KB each, <=2MB total). `on` is the active-tab image (defaults to `off`). Effective only while the extension theme is displayed (light/dark are never affected). Persisted in the host-held extension theme data; survives disable/uninstall. */
      setIcons(icons: Partial<Record<"friends" | "chats" | "squares" | "addFriend" | "settings", { off: string; on?: string }>>): Promise<null>;
      clearIcons(): Promise<null>;
      /** ui.tabs scope. */
      setTabsVisibility(
        visibility: Record<string, boolean>,
      ): Promise<null>;
      /** ui.customTab scope. */
      addTab(tab: CustomTab): Promise<null>;
      removeTab(tabId: string): Promise<null>;
      setTabBadge(tabId: string, count: number): Promise<null>;
    };
    clipboard: {
      /** clipboard.write */
      writeText(text: string): Promise<null>;
      writeImage(
        mime: "image/png" | "image/gif" | "image/jpeg" | "image/webp",
        dataBase64: string,
      ): Promise<null>;
    };
    network: {
      /** network; https only (http for localhost), manifest hosts only. */
      fetch(url: string, init?: NetworkFetchInit): Promise<NetworkFetchResult>;
    };
    notifications: {
      /** notifications */
      show(title: string, body?: string): Promise<null>;
    };
    assets: {
      /**
       * File inside the extension zip as a data: URL.
       * Web extensions have no package, so this always fails there.
       */
      getDataUrl(path: string): Promise<string>;
    };
    debug: {
      /** debug.raw; raw thrift struct (chunks = length only). */
      getRaw(target: RawTarget): Promise<unknown>;
      /** debug.logs; masked entries, newest last. */
      getLogs(limit?: number): Promise<LogEntry[]>;
    };
    liff: {
      /**
       * liff.token. Runtime approval per liffId+scopes+context.
       * Context: chatMid = chat, squareChatMid = squareChat,
       * neither = none.
       */
      requestToken(options?: LiffTokenOptions): Promise<LiffTokenResult>;
      /**
       * liff.token. Show the LIFF page in the host overlay (bridge +
       * Line UA + feature_token). Do not nest the page in a panel
       * iframe: the panel sandbox has no allow-same-origin, so the
       * page gets an opaque origin and its JS dies on storage access.
       * Tokens are not returned.
       */
      open(options?: LiffOpenOptions): Promise<{ liffId: string; opened: true }>;
      /**
       * liff.token (shared scope; manifest liff.apps declaration
       * required; runtime approval applies). The host issues a
       * LIFF token for liffId/scopes/context, injects the auth
       * header itself and performs the request; the token is
       * never handed to the extension.
       * Allowed destinations only: w.line.me/poll/ajax/* and
       * square-api.line.me (/smw/*, /sm/api/*, /smsm/*).
       */
      fetch(options: LiffFetchOptions): Promise<LiffFetchResult>;
    };
  }
}

declare const lineext: LineExt.Api;

interface Window {
  lineext: LineExt.Api;
}
