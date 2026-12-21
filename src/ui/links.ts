// URI link handling for message text and Flex uri actions.
//
// Mapping basis: LINE Android 26.18.2 scheme router survey
// (~/workspace/line-apk-census/LINE-URI.md). line:// hosts that have a
// linejs-app surface become in-app routes; LIFF app/* (line://app/*
// and liff://app/*) opens the LIFF overlay (extension: in-app
// iframe + bridge; bookmarklet: external fallback dialog).
// Everything else (auth approval au/*, channel
// permission allowCh, pay, VOOM
// home/*, call, ...) is reported as unsupported and never opened —
// in particular a sender-supplied link must not be able to drive a
// login/channel approval or a payment. http/https opens in a new tab
// with noopener; javascript:/data:/etc. never open. Flex
// message/postback actions stay unsent (existing policy).

import { navigate } from "./router";
import { tt } from "./format";

export interface LiffLaunch {
  liffId: string;
  /** Extra path after the liffId (permanent-link style), if any. */
  path?: string;
  /** Query string (without "?") to carry to the endpoint, if any. */
  query?: string;
  /** LINE-provided LIFF resolved via API (getMyChatapps etc.):
   * opens without the confirm popup. Sender-supplied links never
   * set this. */
  trusted?: boolean;
}

export interface InviteLaunch {
  /** group: ti/g/<ticket>; square: ti/g2/<ticket> (open chat). */
  inviteKind: "group" | "square";
  ticket: string;
}

export type LinkAction =
  | { kind: "external"; href: string }
  | { kind: "liff"; launch: LiffLaunch }
  | { kind: "invite"; launch: InviteLaunch }
  | { kind: "route"; path: string; notice?: string; prefillLineId?: string }
  | { kind: "draft"; text: string }
  | { kind: "notice"; message: string };

export const PENDING_DRAFT_KEY = "linejs-app:pending-draft";
export const PENDING_LINE_ID_KEY = "linejs-app:pending-line-id";
/** window CustomEvent the app shell listens for to open the LIFF overlay. */
export const OPEN_LIFF_EVENT = "linejs-app:open-liff";
/** window CustomEvent the app shell listens for to open the invite
 * join confirmation dialog (group ti/g, open-chat ti/g2). Joining
 * always requires the confirmation screen; never automatic. */
export const OPEN_INVITE_EVENT = "linejs-app:open-invite";

const LIFF_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,}$/;

const MID_RE = /^[ucr][0-9a-f]{32}$/i;
const SQUARE_CHAT_MID_RE = /^m[0-9a-f]{32}$/i;
const SQUARE_MID_RE = /^s[0-9a-f]{32}$/i;

const notice = (message: string): LinkAction => ({ kind: "notice", message });
const unsupported = (what: string): LinkAction =>
  notice(`このリンク（${what}）はlinejs-appでは未対応です`);

/** Split message text into plain/link segments (http, https, line://, liff://). */
export function tokenizeLinks(
  text: string,
): { text: string; href?: string }[] {
  const re = /(?:https?:\/\/|lineb?:\/\/|liff:\/\/)[^\s<>"'。、，．・：；！？「」『』【】〈〉《》]+/gi;
  const out: { text: string; href?: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(re)) {
    let href = match[0];
    // Trim trailing sentence punctuation (incl. Japanese) and an
    // unbalanced closing paren/bracket.
    href = href.replace(/[。、，．・：；！？）」』】〉》]+$/u, "");
    href = href.replace(/[.,;:!?]+$/, "");
    while (/[)\]}]$/.test(href)) {
      const close = href[href.length - 1];
      const open = close === ")" ? "(" : close === "]" ? "[" : "{";
      if (href.split(open).length > href.split(close).length) break;
      href = href.slice(0, -1).replace(/[.,;:!?]+$/, "");
    }
    if (!href || href.endsWith("://")) continue;
    const start = match.index;
    if (start > last) out.push({ text: text.slice(last, start) });
    out.push({ text: href, href });
    last = start + href.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out.length ? out : [{ text }];
}

function resolveLineUri(url: URL): LinkAction {
  // URL lowercases the host; path segments keep their case.
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  const [a, b] = segments;
  const param = (name: string) => url.searchParams.get(name) ?? undefined;

  // Wrapper forms (line://<prefix>/...): msg/, au/, run/, home/, call...
  switch (host) {
    case "run":
      return { kind: "route", path: "#/chats" };
    case "msg": {
      if (a === "text") {
        const text = segments.slice(1).join("/") || param("text") || "";
        if (text) return { kind: "draft", text };
      }
      return unsupported("共有・送信");
    }
    case "share": {
      const text = param("text") ?? param("link");
      if (text) return { kind: "draft", text };
      return unsupported("共有");
    }
    case "au":
    case "allowch":
    case "logincallback":
    case "botuseagreement":
      return notice("認証・承認リンクはlinejs-appでは開きません");
    case "app": {
      if (a && LIFF_ID_RE.test(a)) {
        const targetUri = param("target_uri");
        return {
          kind: "liff",
          launch: {
            liffId: a,
            path: segments.length > 1 ? `/${segments.slice(1).join("/")}` : undefined,
            query: targetUri
              ? new URLSearchParams({ "liff.state": targetUri }).toString()
              : url.search.replace(/^\?/, "") || undefined,
          },
        };
      }
      return unsupported("LIFFアプリ");
    }
    case "liff":
    case "picker":
      return unsupported("LIFFアプリ");
    case "pay":
    case "oapayment":
    case "wallet":
    case "linecoin":
    case "premium":
    case "fin":
      return unsupported("決済・ウォレット");
    case "home":
    case "hometab":
    case "globalhome":
      return unsupported("ホーム/VOOM");
    case "call":
    case "calls":
    case "meeting":
    case "live":
      return unsupported("通話・ライブ");
    case "calendar":
    case "moa":
      return unsupported(host === "calendar" ? tt("access.chat.search.calendar", "カレンダー") : tt("chat.inputbar.msg.album", "アルバム"));
    case "ai":
    case "ai_common":
    case "ai-friends":
    case "lineai":
      return unsupported("LINE AI");
    case "oa":
    case "oc":
    case "lc":
    case "oamessage":
      return unsupported(tt("desktop.chatfolder.tab.officialaccounts", "公式アカウント"));
    case "friend":
      return { kind: "route", path: "#/friends" };
    case "chat":
      return { kind: "route", path: "#/chats" };
    case "more":
      return { kind: "route", path: "#/settings/basic" };
    case "addfriend":
    case "addfriends":
    case "friendrequests":
      return { kind: "route", path: "#/addFriend" };
    case "newchat":
      return { kind: "route", path: "#/chats" };
    case "nv": {
      switch (a) {
        case "friend": return { kind: "route", path: "#/friends" };
        case "chat": return { kind: "route", path: "#/chats" };
        case "addFriends": return { kind: "route", path: "#/addFriend" };
        case "more": return { kind: "route", path: "#/settings/basic" };
        case "call": return unsupported(tt("setting.tab.voip", "通話"));
        default: return unsupported(`nv/${a ?? ""}`);
      }
    }
    case "ti": {
      if (a === "p" && b) {
        if (MID_RE.test(b)) {
          return { kind: "route", path: `#/chats/${encodeURIComponent(b)}` };
        }
        return {
          kind: "route",
          path: "#/addFriend",
          prefillLineId: b,
          notice: "LINE ID検索は未対応です（IDを入力欄に入れました）",
        };
      }
      if ((a === "g" || a === "g2") && b) {
        if (a === "g" && MID_RE.test(b)) {
          return { kind: "route", path: `#/chats/${encodeURIComponent(b)}` };
        }
        // Invitation ticket: open the join confirmation dialog
        // (preview -> 参加する). Never joins automatically.
        return {
          kind: "invite",
          launch: { inviteKind: a === "g" ? "group" : "square", ticket: b },
        };
      }
      return unsupported(tt("menu.menubar.friend.addFriend", "友だち追加"));
    }
    case "square": {
      const chatMid = param("squareChatMid") ?? param("chatMid");
      if (a === "note" || a === "post") {
        // Square notes belong to the Square itself. squareMid
        // (home) + postId is enough to open the note (real
        // postEndUrl form); squareChatMid is only return context
        // and defaults to the squareMid segment when absent.
        // With only the chat mid the Square cannot be guessed.
        const squareMid = param("squareMid") ?? param("homeId");
        if (squareMid && SQUARE_MID_RE.test(squareMid)) {
          const postId = param("postId") ?? param("noteId");
          const ctx = chatMid && SQUARE_CHAT_MID_RE.test(chatMid) ? chatMid : squareMid;
          const base = `#/notes/square/${encodeURIComponent(squareMid)}/${encodeURIComponent(ctx)}`;
          return { kind: "route", path: postId ? `${base}/${encodeURIComponent(postId)}` : base };
        }
        return {
          kind: "route",
          path: "#/squares",
          notice: "オープンチャット本体が特定できないためノートを開けません",
        };
      }
      if (!a || a === "main" || a === "home") {
        return { kind: "route", path: "#/squares" };
      }
      // join / createSquare / livetalk / report / summary: joining a
      // Square from a sender link must not happen implicitly.
      return unsupported(`オープンチャット（${a}）`);
    }
    case "group": {
      const homeId = param("homeId") ?? param("groupId") ?? b;
      if (a === "posts" && homeId && MID_RE.test(homeId)) {
        const postId = param("postId") ?? param("noteId");
        const base = `#/notes/group/${encodeURIComponent(homeId)}`;
        return { kind: "route", path: postId ? `${base}/${encodeURIComponent(postId)}` : base };
      }
      if ((a === "home" || a === "member" || !a) && homeId && MID_RE.test(homeId)) {
        return { kind: "route", path: `#/chats/${encodeURIComponent(homeId)}` };
      }
      return unsupported("グループホーム");
    }
    case "ch": {
      const userMid = param("userMid");
      const homeId = param("homeId");
      if (userMid && MID_RE.test(userMid)) {
        return { kind: "route", path: `#/chats/${encodeURIComponent(userMid)}` };
      }
      if (homeId && MID_RE.test(homeId)) {
        return { kind: "route", path: `#/chats/${encodeURIComponent(homeId)}` };
      }
      return unsupported("チャネルホーム");
    }
    case "sticker":
    case "shop": {
      const id = param("id") ?? (a && /^\d+$/.test(a) ? a : b && /^\d+$/.test(b) ? b : undefined);
      if (id && /^\d+$/.test(id)) {
        // Official web shop page; user-initiated https navigation.
        return { kind: "external", href: `https://line.me/S/sticker/${id}` };
      }
      return unsupported(tt("sticker.btn.openWebStore", "スタンプショップ"));
    }
    case "emoji":
      return unsupported("絵文字ショップ");
    default:
      return unsupported(`line://${host}`);
  }
}

/**
 * liff://app/<liffId>[/path][?query] opens the LIFF overlay, same as
 * line://app/<liffId>. The whole query string is carried over as-is
 * (raw url.search, so parameter order and duplicate keys survive —
 * feature_token and everything else). Any other liff:// host, or a
 * missing/invalid liffId, is unsupported.
 */
function resolveLiffUri(url: URL): LinkAction {
  const host = url.hostname.toLowerCase();
  if (host !== "app") return unsupported(`liff://${host}`);
  const segments = url.pathname.split("/").filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  const [a] = segments;
  if (a && LIFF_ID_RE.test(a)) {
    return {
      kind: "liff",
      launch: {
        liffId: a,
        path: segments.length > 1 ? `/${segments.slice(1).join("/")}` : undefined,
        query: url.search.replace(/^\?/, "") || undefined,
      },
    };
  }
  return unsupported("LIFFアプリ");
}

/** Resolve a raw URI (message link or Flex uri action) to an action. */
export function resolveLink(raw: string): LinkAction {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return notice("このリンクは開けません（不正なURL）");
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol === "line:" || protocol === "lineb:") {
    // Old forms line://friend etc. are hosts already; the router
    // survey's rewrites (friend->nv/friend ...) are covered by the
    // host switch in resolveLineUri.
    return resolveLineUri(url);
  }
  if (protocol === "liff:") {
    return resolveLiffUri(url);
  }
  if (protocol === "tel:" || protocol === "mailto:" || protocol === "sms:") {
    return { kind: "external", href: url.href };
  }
  if (protocol !== "http:" && protocol !== "https:") {
    return notice("このリンクは開けません（http/https/line/liff以外）");
  }
  // line.me app links normalize to the internal line:// form
  // (survey: line.me/R/*, /S/sticker/*, /S/shop/*, /ti/p|g|g2/*).
  if (url.hostname === "line.me" || url.hostname === "line.naver.jp"
    || url.hostname.endsWith(".line.naver.jp")) {
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] === "R" && segments.length > 1) {
      return resolveLineUri(new URL(`line://${segments.slice(1).join("/")}${url.search}`));
    }
    if (segments[0] === "S" && segments[1] === "sticker" && segments[2]) {
      return resolveLineUri(new URL(`line://sticker/${segments[2]}`));
    }
    if (segments[0] === "S" && segments[1] === "shop") {
      return resolveLineUri(new URL(`line://shop/${segments.slice(2).join("/")}${url.search}`));
    }
    if (segments[0] === "ti" && segments.length > 2) {
      return resolveLineUri(new URL(`line://ti/${segments.slice(1).join("/")}`));
    }
  }
  if (url.hostname === "liff.line.me" || url.hostname === "miniapp.line.me") {
    const segments = url.pathname.split("/").filter(Boolean).map((seg) => {
      try { return decodeURIComponent(seg); } catch { return seg; }
    });
    if (segments[0] && LIFF_ID_RE.test(segments[0])) {
      return {
        kind: "liff",
        launch: {
          liffId: segments[0],
          path: segments.length > 1 ? `/${segments.slice(1).join("/")}` : undefined,
          query: url.search.replace(/^\?/, "") || undefined,
        },
      };
    }
  }
  return { kind: "external", href: url.href };
}

/**
 * Normalize a pasted/scanned link for execution: line:// and
 * liff:// as-is;
 * line.me/R/... , line.me/ti/... and (*.)line.naver.jp/R|ti|S/...
 * (scheme and www optional; APK treats line.naver.jp as the same
 * host set as line.me) to
 * https://line.me/... so resolveLink converts them. Unknown
 * line.me paths and anything else return null (no guessed
 * conversion; caller shows an error).
 */
export function normalizePastedLineLink(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^lineb?:\/\//i.test(text)) return text;
  if (/^liff:\/\//i.test(text)) return text;
  const m = text.match(
    /^(?:https?:\/\/)?(?:www\.)?(?:line\.me|(?:[a-z0-9-]+\.)?line\.naver\.jp)\/(R|ti|S)\/(\S+)$/i,
  );
  if (m) return `https://line.me/${m[1]}/${m[2]}`;
  const liff = text.match(
    /^(?:https?:\/\/)?liff\.line\.me\/(\S+)$/i,
  );
  if (liff) return `https://liff.line.me/${liff[1]}`;
  return null;
}

/**
 * Form of a URI subject to the beforeOpenUri extension hook
 * (uri.hook scope): line:// (incl. lineb://), liff://,
 * https://line.me/R/... app links and LIFF permanent links
 * https://liff.line.me/<liffId>... (incl. miniapp.line.me, kind
 * "liff"). Ordinary http(s) links and every other scheme are
 * never hooked.
 */
export type UriHookKind = "line" | "liff" | "lineMe";

/** Hook kind for a raw URI, or null when the URI is not hookable. */
export function uriHookKind(raw: string): UriHookKind | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol === "line:" || protocol === "lineb:") return "line";
  if (protocol === "liff:") return "liff";
  if (protocol === "https:" || protocol === "http:") {
    const host = url.hostname.toLowerCase();
    const segments = url.pathname.split("/").filter(Boolean);
    if (host === "line.me"
      && segments[0] === "R" && segments.length > 1) return "lineMe";
    if ((host === "liff.line.me" || host === "miniapp.line.me")
      && segments[0] && LIFF_ID_RE.test(segments[0])) return "liff";
  }
  return null;
}

/**
 * Extension beforeOpenUri hook runner, registered by the app shell
 * (the ExtensionHost). "pass" continues to the default handling;
 * "block" / "panel" short-circuit it (panel opening is host-side).
 */
export interface UriHookRunner {
  hasUriHooks(): boolean;
  beforeOpenUri(
    uri: string, kind: UriHookKind,
  ): Promise<"pass" | "block" | "panel">;
}

let uriHookRunner: UriHookRunner | null = null;

export function setUriHookRunner(runner: UriHookRunner | null): void {
  uriHookRunner = runner;
}

/**
 * Open a clicked URI. Hookable URIs (see uriHookKind) first go
 * through the registered beforeOpenUri hooks when any extension
 * has one; otherwise — and for every non-hookable URI — the
 * default handling runs synchronously as before. Callers do not
 * need to await the returned promise.
 */
export function handleLink(
  raw: string, onNotice?: (text: string) => void,
): void | Promise<void> {
  const kind = uriHookKind(raw);
  const runner = uriHookRunner;
  let hooked = false;
  if (kind && runner) {
    try { hooked = runner.hasUriHooks(); } catch { hooked = false; }
  }
  if (!kind || !runner || !hooked) {
    executeLink(raw, onNotice);
    return;
  }
  return (async () => {
    let verdict: "pass" | "block" | "panel" = "pass";
    try {
      verdict = await runner.beforeOpenUri(raw.trim(), kind);
    } catch {
      verdict = "pass"; // a broken runner must not swallow the link
    }
    if (verdict === "block" || verdict === "panel") return;
    executeLink(raw, onNotice);
  })();
}

/** Execute a resolved link action (default handling). */
function executeLink(raw: string, onNotice?: (text: string) => void): void {
  const action = resolveLink(raw);
  switch (action.kind) {
    case "external": {
      if (/^(tel|mailto|sms):/.test(action.href)) {
        location.href = action.href;
      } else {
        window.open(action.href, "_blank", "noopener,noreferrer");
      }
      return;
    }
    case "route": {
      if (action.prefillLineId) {
        try { sessionStorage.setItem(PENDING_LINE_ID_KEY, action.prefillLineId); } catch { /* ignore */ }
      }
      navigate(action.path);
      if (action.notice) onNotice?.(action.notice);
      return;
    }
    case "draft": {
      try { sessionStorage.setItem(PENDING_DRAFT_KEY, action.text); } catch { /* ignore */ }
      navigate("#/chats");
      onNotice?.("送信テキストを保持しました。トークを開くと入力欄に入ります（送信は手動）");
      return;
    }
    case "liff": {
      window.dispatchEvent(
        new CustomEvent<LiffLaunch>(OPEN_LIFF_EVENT, { detail: action.launch }),
      );
      return;
    }
    case "invite": {
      window.dispatchEvent(
        new CustomEvent<InviteLaunch>(OPEN_INVITE_EVENT, { detail: action.launch }),
      );
      return;
    }
    case "notice":
      onNotice?.(action.message);
      return;
  }
}
