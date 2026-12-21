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
    | "talk.hook.send" | "talk.hook.read"
    | "square.read" | "square.write" | "square.events"
    | "note.read" | "note.write"
    | "storage"
    | "ui.button" | "ui.panel" | "ui.toast" | "ui.confirm"
    | "ui.theme" | "ui.tabs" | "ui.render" | "ui.customTab"
    | "clipboard.write" | "network" | "notifications"
    | "debug.raw" | "debug.logs" | "liff.token";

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
    /** Path of an image file inside the zip. */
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
   * Scopes usable from a web extension (lineextweb.js). The linejs-app
   * UI scopes ui.panel / ui.button / ui.customTab / ui.theme / ui.tabs /
   * ui.render are not available on the web (no panel, buttons, custom
   * tabs, theme, tab control, or message rendering to decorate).
   * ui.toast / ui.confirm do work: the host shows them in its overlay.
   */
  type WebScope = Exclude<
    Scope,
    "ui.panel" | "ui.button" | "ui.customTab"
    | "ui.theme" | "ui.tabs" | "ui.render"
  >;

  /**
   * Manifest passed to lineext.init() by a web extension. Same shape
   * as Manifest minus the package/UI fields: main, icon, ui.panel,
   * ui.buttons and ui.customTabs cannot be used on the web (init
   * rejects a manifest that carries them). The page itself is the UI.
   */
  interface WebManifest {
    manifestVersion: 1;
    id: string;
    name: string;
    version: string;
    description?: string;
    author?: string;
    scopes: WebScope[];
    /** LIFF apps this extension may use (liff.token scope). */
    liff?: { apps: { liffId: string; scopes: string[] }[] };
    /** Allowed hosts for network.fetch (exact host or "*.example.com"). */
    networkHosts?: string[];
    options?: Record<string, Option>;
  }

  interface InitOptions {
    /**
     * Host page URL. Default: host.html in the same directory as the
     * loaded lineextweb.js script.
     */
    hostUrl?: string;
    /**
     * Overall init budget in ms (host load + approval dialog + login
     * when needed). Default 300000 (5 minutes). 0 or Infinity waits
     * indefinitely for approval; a host page that never loads is
     * still reported after 30s.
     */
    timeoutMs?: number;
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

  /**
   * Event type -> payload. Scope gating per docs/EXTENSIONS.md.
   * Web extensions never receive button.clicked / panel.opened /
   * panel.closed / tab.clicked (no buttons, panel, or custom tabs).
   */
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
  // renderMessage / displayName need the ui.render scope and are not
  // available to web extensions. beforeSend / beforeMarkRead are, but
  // they only intercept sends/read-marks made from the host UI;
  // extension API calls bypass hooks (see docs/EXTENSIONS.md).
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
  }
  interface NetworkFetchResult {
    status: number;
    ok: boolean;
    headers: Record<string, string>;
    bodyText: string;
  }

  interface Api {
    /**
     * Web extensions only (lineextweb.js): connect to linejs-app.
     * Embeds the host page in a hidden iframe; the host shows an
     * approval dialog (caller origin, extension name, scopes) and,
     * when needed, a login screen, in a full-screen overlay.
     * Resolves with the same {manifest, options} as ready() once
     * approved; rejects on invalid manifest, host load failure, or
     * timeout. Every failure removes the host iframe (a client-side
     * manifest error is detected before embedding, so no iframe is
     * created at all); a useless iframe is never left behind. If
     * the user denies approval, the host iframe is likewise
     * removed and this promise never settles (nor do queued or
     * later API calls / ready()). One init per page: calling again
     * with the same manifest returns the same promise, a different
     * manifest rejects (reload the page to retry, including after
     * a denial). API calls, event subscriptions and hook
     * registrations made before init completes are queued; if init
     * rejects, queued calls reject with it. Not present in
     * zip-extension guests.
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
      /** ui.panel; not available to web extensions. */
      openPanel(): Promise<null>;
      closePanel(): Promise<null>;
      /** ui.theme; CSS variables applied to the app root. Not on the web. */
      setTheme(variables: Record<string, string>): Promise<null>;
      clearTheme(): Promise<null>;
      /** ui.tabs; not available to web extensions. */
      setTabsVisibility(
        visibility: Record<string, boolean>,
      ): Promise<null>;
      /** ui.customTab; not available to web extensions. */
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
    };
  }
}

declare const lineext: LineExt.Api;

interface Window {
  lineext: LineExt.Api;
}
