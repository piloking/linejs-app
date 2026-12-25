// Extension system types. See docs/EXTENSIONS.md for the full specification.
//
// Data handed to extensions uses @evex-dev/linejs-types shapes wherever a
// linejs type exists (Message / SquareMessage / Profile / Contact / Chat /
// Square / SquareChat). Only the event envelope and ui/storage IO are
// linejs-app original formats. E2EE text is decrypted; `chunks`, tokens and
// keys are never included.

export const SCOPES = [
  "profile.read",
  "friends.read",
  "talk.read",
  "talk.write",
  "talk.events",
  "talk.hook.send",
  "talk.hook.read",
  "uri.hook",
  "square.read",
  "square.write",
  "square.events",
  "note.read",
  "note.write",
  "storage",
  "ui.button",
  "ui.panel",
  "ui.toast",
  "ui.confirm",
  "ui.profilePopup",
  "ui.theme",
  "ui.themeImages",
  "ui.tabs",
  "ui.render",
  "clipboard.write",
  "network",
  "notifications",
  "debug.raw",
  "debug.logs",
  "liff.token",
  "ui.customTab",
] as const;

export type Scope = (typeof SCOPES)[number];

export const SCOPE_DESCRIPTIONS: Record<Scope, string> = {
  "profile.read": "自分のプロフィールを取得する",
  "friends.read": "友だち一覧・友だち検索（midを含む）",
  "talk.read": "トーク一覧・履歴・メンバーを取得する",
  "talk.write": "メッセージ送信・既読・リアクション・送信取り消し",
  "talk.events": "新着・既読・取り消し等のトークイベントを受け取る",
  "talk.hook.send": "送信前に割り込み、変更・キャンセルできる",
  "talk.hook.read": "既読送信前に割り込み、抑止できる",
  "uri.hook": "line://・liff://・line.me/R/・liff.line.me リンクを開く前に割り込み、抑止・自パネル表示に切り替えできる",
  "square.read": "オープンチャット一覧・履歴・メンバーを取得する",
  "square.write": "オープンチャットへ送信・既読・リアクション・送信取り消し",
  "square.events": "オープンチャットのイベントを受け取る",
  "note.read": "ノート一覧・閲覧",
  "note.write": "ノート作成・編集・削除・コメント・いいね",
  storage: "拡張専用の保存領域を使う",
  "ui.button": "画面に独自ボタンを追加する",
  "ui.panel": "独自パネルを表示する",
  "ui.toast": "トースト通知を表示する",
  "ui.confirm": "確認ダイアログを表示する",
  "ui.profilePopup": "本体のプロフィールポップアップを表示する（友だちでないユーザー・オープンチャットメンバー・Bot 含む）",
  "ui.theme": "テーマ（色・アイコン画像）を変更する",
  "ui.themeImages": "テーマ画像・フォント・着せ替えZIPを適用する（背景・吹き出し・アイコン等の画像差し替え、フォント変更）",
  "ui.tabs": "タブの表示/非表示を変更する",
  "ui.render": "メッセージ描画・表示名を装飾する",
  "clipboard.write": "クリップボードへ書き込む",
  network: "外部サーバーへ通信する（許可hostのみ）",
  notifications: "ブラウザ通知を表示する",
  "debug.raw": "生thriftデータ（linejs-types構造体）を取得する（chunksは長さのみ）",
  "debug.logs": "デバッグログを購読する（秘密情報はマスク済み、本文・mid含む）",
  "liff.token": "LIFFトークンを要求する（manifest宣言のliffId/スコープ内、実行時承認あり）",
  "ui.customTab": "サイドバー／下部タブに独自アイコンタブを追加する（アイコンはhttps URL）",
};

/** Scopes highlighted on the approval screen. */
export const DANGEROUS_SCOPES: ReadonlySet<Scope> = new Set([
  "talk.write",
  "square.write",
  "note.write",
  "talk.hook.send",
  "talk.hook.read",
  "uri.hook",
  "network",
  "clipboard.write",
  "debug.raw",
  "debug.logs",
  "liff.token",
  // 画像差し替えは画面全体の見た目を変えられる（偽装UIの余地）ため要注意扱い。
  "ui.themeImages",
]);

export type ButtonLocation =
  | "messageMenu"
  | "chatHeader"
  | "friendMenu"
  | "userMenu"
  | "groupMenu"
  | "chatMenu"
  | "chatListItem"
  | "squareMenu"
  | "squareChatMenu";
export const BUTTON_LOCATIONS: ButtonLocation[] = [
  "messageMenu", "chatHeader", "friendMenu", "userMenu", "groupMenu",
  "chatMenu", "chatListItem", "squareMenu", "squareChatMenu",
];

export const BUTTON_LOCATION_DESCRIPTIONS: Record<ButtonLocation, string> = {
  messageMenu: "メッセージの操作メニュー",
  chatHeader: "トーク画面ヘッダー",
  friendMenu: "友だち一覧の右クリックメニュー",
  userMenu: "ユーザープロフィール",
  groupMenu: "グループトークのメニュー",
  chatMenu: "トーク画面のメニュー（ヘッダー「…」）",
  chatListItem: "トーク一覧の右クリックメニュー",
  squareMenu: "オープンチャット一覧の右クリックメニュー",
  squareChatMenu: "オープンチャットのチャット一覧の右クリックメニュー／オープンチャットのトークのメニュー",
};

/** Nav icon slots an extension may replace via ui.setIcons (ui.theme). */
export const THEME_ICON_SLOTS = ["friends", "chats", "squares", "addFriend", "settings"] as const;
export type ThemeIconSlot = (typeof THEME_ICON_SLOTS)[number];
/** data:image/...;base64 URLs. `on` = active tab; falls back to `off`. */
export interface ThemeIcon { off: string; on?: string }
export type ThemeIconSet = Partial<Record<ThemeIconSlot, ThemeIcon>>;

export interface ExtButton {
  id: string;
  location: ButtonLocation;
  label: string;
  /** Path of an image file inside the zip (optional). */
  icon?: string;
}

export type OptionType = "boolean" | "string" | "number" | "select" | "stringList";
export interface ExtOption {
  type: OptionType;
  label: string;
  description?: string;
  default?: unknown;
  /** For type="select". */
  choices?: { value: string; label: string }[];
  min?: number;
  max?: number;
}

export interface ExtCustomTab {
  id: string;
  label: string;
  /** https icon URL (referrerpolicy=no-referrer; fallback on error). */
  /** Optional https icon; absent = label initial fallback. */
  iconUrl?: string;
}

export interface ExtManifest {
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
    /** entry: zip package path. Web extensions omit it (the page itself is the panel). */
    panel?: { entry?: string; title: string; width?: number; height?: number };
    buttons?: ExtButton[];
    /** Custom tabs in the GNB rail / mobile bottom bar (ui.customTab). */
    customTabs?: ExtCustomTab[];
  };
  scopes: Scope[];
  /** LIFF apps this extension may request tokens for (liff.token scope). */
  liff?: { apps: { liffId: string; scopes: string[] }[] };
  /** Allowed hosts for the `network` scope (exact host or "*.example.com"). */
  networkHosts?: string[];
  options?: Record<string, ExtOption>;
}

export interface InstalledExtension {
  id: string;
  manifest: ExtManifest;
  /** path -> bytes */
  files: Record<string, Uint8Array>;
  enabled: boolean;
  options: Record<string, unknown>;
  installedAt: number;
  updatedAt: number;
  /** Install order (hook chaining order). */
  order: number;
  /** Bundled extension id when installed from the bundled set. */
  bundled?: boolean;
  /**
   * Web extension installed from a URL (.html page loading
   * lineextweb.js). Persisted like a zip extension (URL + approved
   * manifest + options); `files` is empty and the guest runs in an
   * iframe of `url` (hidden, or shown as the panel). The manifest
   * stored here is the approved one: at start the page must present
   * a manifest within this approval or it is not connected.
   */
  web?: { url: string; origin: string };
}

export type HookName =
  | "beforeSend" | "beforeMarkRead" | "renderMessage" | "displayName"
  | "beforeOpenUri";

export const HOOK_SCOPES: Record<HookName, Scope> = {
  beforeSend: "talk.hook.send",
  beforeMarkRead: "talk.hook.read",
  renderMessage: "ui.render",
  displayName: "ui.render",
  beforeOpenUri: "uri.hook",
};

export interface BeforeSendResult {
  action: "allow" | "cancel" | "modify";
  text?: string;
}
export interface BeforeMarkReadResult {
  action: "allow" | "suppress";
}
export interface RenderMessageResult {
  badges?: string[];
  markdown?: boolean;
  /** Replacement body text (e.g. preserved text of an unsent message). */
  text?: string;
}
export interface DisplayNameResult {
  name?: string;
}

/**
 * Form of a URI handed to the beforeOpenUri hook (uri.hook scope).
 * Only line:// (incl. lineb://), liff://, https://line.me/R/...
 * and https://liff.line.me/<liffId>... (incl. miniapp.line.me,
 * kind "liff") links are hooked; ordinary http(s) links never
 * reach the hook.
 */
export type BeforeOpenUriKind = "line" | "liff" | "lineMe";
export interface BeforeOpenUriPayload {
  /** The URI as clicked (trimmed), before any normalization. */
  uri: string;
  kind: BeforeOpenUriKind;
  /**
   * Room context inferred from the current route at click time
   * (#/chats/c... -> chatMid, #/squares/s.../m... -> squareMid +
   * squareChatMid). Absent/empty outside a talk. URI query values
   * are not context: e.g. the poll LIFF's ?chatId= is an
   * encrypted value, not a chatMid.
   */
  context?: {
    chatMid?: string;
    squareMid?: string;
    squareChatMid?: string;
  };
}
export interface BeforeOpenUriResult {
  /**
   * "pass" (also undefined / timeout / error / unknown action):
   * continue to the next hook, then the default handling.
   * "block": do not open the link. "panel": do not open the link
   * and show this extension's panel instead (block only when the
   * extension declares no panel). block/panel short-circuit the
   * remaining hooks.
   */
  action: "pass" | "block" | "panel";
}

/** Normalized events delivered to extensions (envelope is original format). */
export type ExtEventType =
  | "message.received"
  | "message.read"
  | "message.unsent"
  | "message.reacted"
  | "message.updated"
  | "chat.updated"
  | "member.joined"
  | "member.left"
  | "square.message.received"
  | "square.message.read"
  | "square.message.unsent"
  | "square.chat.updated"
  | "button.clicked"
  | "options.changed"
  | "panel.opened"
  | "panel.closed"
  | "log.entry"
  | "tab.clicked";

/** Scope required to receive each event type (null = always delivered). */
export const EVENT_SCOPES: Record<ExtEventType, Scope | null> = {
  "message.received": "talk.events",
  "message.read": "talk.events",
  "message.unsent": "talk.events",
  "message.reacted": "talk.events",
  "message.updated": "talk.events",
  "chat.updated": "talk.events",
  "member.joined": "talk.events",
  "member.left": "talk.events",
  "square.message.received": "square.events",
  "square.message.read": "square.events",
  "square.message.unsent": "square.events",
  "square.chat.updated": "square.events",
  "button.clicked": "ui.button",
  "options.changed": null,
  "panel.opened": null,
  "panel.closed": null,
  "log.entry": "debug.logs",
  "tab.clicked": "ui.customTab",
};

export interface ButtonContext {
  location: ButtonLocation;
  chatMid?: string;
  messageId?: string;
  userMid?: string;
  squareMid?: string;
  squareChatMid?: string;
  /** True when the room is a Square chat (chatMid is a squareChatMid). */
  square?: boolean;
  /** Normalized Message (linejs-types shape) for messageMenu. */
  message?: unknown;
  /** Normalized target data (linejs-types shape) for the location. */
  target?: {
    kind: "message" | "user" | "chat" | "group" | "square" | "squareChat";
    data: unknown;
  };
  user?: unknown;
  chat?: unknown;
  squareData?: unknown;
  squareChat?: unknown;
}

/** Guest <-> host wire messages (MessageChannel). */
export type GuestMessage =
  | { kind: "guest-ready" }
  | { kind: "call"; id: number; method: string; params?: unknown }
  | { kind: "register-hook"; name: HookName }
  | { kind: "hook-result"; id: number; value?: unknown; error?: string };

export type HostMessage =
  | { kind: "init"; manifest: ExtManifest; options: Record<string, unknown> }
  | { kind: "result"; id: number; ok: boolean; value?: unknown; error?: string }
  | { kind: "event"; type: ExtEventType; payload: unknown }
  | { kind: "hook"; id: number; name: HookName; payload: unknown };

export interface GuestTransport {
  post(message: HostMessage): void;
  onMessage(handler: (message: GuestMessage) => void): void;
  terminate(): void;
}

export class ScopeError extends Error {
  constructor(scope: Scope, method: string) {
    super(`scope not granted: ${scope} (required for ${method})`);
    this.name = "ScopeError";
  }
}
