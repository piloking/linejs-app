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

import { chatFocusPath, currentRouteContext, navigate, squareChatFocusPath, squareCoverPath, squareCreatePath, type RouteContext } from "./router";
import { tt } from "./format";

export interface LiffLaunch {
  liffId: string;
  /** Extra path after the liffId (permanent-link style), if any. */
  path?: string;
  /** Query string (without "?") to carry to the endpoint, if any. */
  query?: string;
  /** LINE-provided LIFF: resolved via API (getMyChatapps etc.) or a
   * known LINE channel (see isLineProvidedLiffId). Opens without
   * the confirm popup, including from a Flex/message link. */
  trusted?: boolean;
  /** Room context inferred from the route at click time. Present
   * (possibly empty) when the launcher fixed it; the app shell
   * then does not re-infer from whatever route is current when
   * the overlay opens. URI query ids (e.g. poll ?chatId=) are
   * encrypted values, never context mids. */
  context?: RouteContext;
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
/** window CustomEvent the AddFriend screen listens for to auto-search
 * a ti/p identifier (LINE ID, or ticket on searchId failure) when it
 * is already mounted; the sessionStorage pending id covers the
 * not-yet-mounted case. Searching never adds the friend. */
export const OPEN_ADD_FRIEND_EVENT = "linejs-app:open-add-friend";

const LIFF_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,}$/;

/**
 * Channels of LINE-provided LIFF apps (poll / Square main /
 * schedule / amidakuji from getMyChatapps; Square bot / app
 * permission / statistics / group event / sticker shop from
 * ServiceConfiguration). A liffId is "<channelId>-<suffix>", and
 * only LINE can publish apps under its own channels, so a
 * sender-supplied Flex/message link carrying one of these ids is
 * still the LINE-provided app and opens without the confirm
 * popup. Unknown channels keep the confirm.
 */
const LINE_LIFF_CHANNELS = new Set([
  "1477715170", // poll
  "1573545970", // Square main / cover / recently-left / AI summary
  "1655112642", // schedule
  "1505962409", // amidakuji
  "1555378934", // Square bot settings
  "1552858468", // app permission
  "1657909707", // open-chat statistics
  "1506931000", // group event
  "1359301715", // sticker / theme shop
]);

/** True for a known LINE-provided LIFF (by channel prefix). */
export function isLineProvidedLiffId(liffId: string): boolean {
  const channel = liffId.split("-", 1)[0];
  return LINE_LIFF_CHANNELS.has(channel);
}

/** LiffLaunch, marked trusted when LINE-provided. */
function liffLaunch(
  liffId: string, path?: string, query?: string,
): LiffLaunch {
  return {
    liffId, path, query,
    ...(isLineProvidedLiffId(liffId) ? { trusted: true } : {}),
  };
}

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
      if (a === "image") return notice("画像の共有はlinejs-appでは未対応です（送信は実行しません）");
      if (a === "inAppCamera") return notice("カメラ撮影・送信はlinejs-appでは未対応です");
      return unsupported("共有・送信");
    }
    case "share": {
      const text = param("text") ?? param("link");
      if (text) return { kind: "draft", text };
      return notice("テキスト以外の共有はlinejs-appでは未対応です（送信は実行しません）");
    }
    case "au":
    case "allowch":
    case "logincallback":
    case "botuseagreement":
    case "jpki":
    case "pnp":
      return notice("認証・承認・同意リンクはlinejs-appでは開きません");
    case "app": {
      if (a && LIFF_ID_RE.test(a)) {
        const targetUri = param("target_uri");
        return {
          kind: "liff",
          launch: liffLaunch(
            a,
            segments.length > 1 ? `/${segments.slice(1).join("/")}` : undefined,
            targetUri
              ? new URLSearchParams({ "liff.state": targetUri }).toString()
              : url.search.replace(/^\?/, "") || undefined,
          ),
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
    case "home": {
      if (a === "profile") {
        return { kind: "route", path: "#/friends", notice: "VOOMプロフィールは未対応です。友だち一覧を開きました" };
      }
      return notice("ホーム/VOOMはlinejs-appでは未対応です");
    }
    case "hometab": {
      if (a === "birthdaylist") {
        return { kind: "route", path: "#/friends", notice: "誕生日リストは未対応です。友だち一覧を開きました" };
      }
      return notice("ホームタブ（VOOM/ライブ/予定）はlinejs-appでは未対応です");
    }
    case "globalhome":
      return notice("占い等のホーム機能はlinejs-appでは未対応です");
    case "call":
    case "calls": {
      if (a === "contacts") {
        return { kind: "route", path: "#/friends", notice: "通話は未対応です。友だち一覧を開きました" };
      }
      if (a === "recent") {
        return { kind: "route", path: "#/chats", notice: "通話履歴は未対応です。トーク一覧を開きました" };
      }
      return notice("通話はlinejs-appでは未対応です");
    }
    case "meeting":
      return notice("ミーティングはlinejs-appでは未対応です");
    case "live":
      return notice("ライブ再生はlinejs-appでは未対応です");
    case "calendar": {
      const chatMid = param("chatMid") ?? param("homeId") ?? param("groupId");
      if (a === "chat" && chatMid && MID_RE.test(chatMid)) {
        return { kind: "route", path: `#/chats/${encodeURIComponent(chatMid)}`, notice: "カレンダーは未対応です。トークを開きました" };
      }
      return notice("カレンダーはlinejs-appでは未対応です");
    }
    case "moa": {
      const chatMid = param("chatMid") ?? param("homeId") ?? param("groupId");
      const albumId = param("albumId");
      if (chatMid && MID_RE.test(chatMid)) {
        const base = `#/albums/${encodeURIComponent(chatMid)}`;
        return { kind: "route", path: albumId ? `${base}/${encodeURIComponent(albumId)}` : base };
      }
      return notice("アルバムの対象トークが特定できないため開けません");
    }
    case "ai":
    case "ai_common":
    case "ai-friends":
    case "lineai":
      return notice("LINE AIはlinejs-appでは未対応です");
    case "oa":
    case "oc":
    case "lc":
    case "oamessage": {
      const squareMid = param("squareMid");
      if (host === "oc" && squareMid && SQUARE_MID_RE.test(squareMid)) {
        return { kind: "route", path: `#/squares/${encodeURIComponent(squareMid)}` };
      }
      const mid = param("userMid") ?? param("homeId") ?? param("mid") ?? param("chatMid");
      if (mid && MID_RE.test(mid)) {
        return { kind: "route", path: `#/chats/${encodeURIComponent(mid)}` };
      }
      return notice("公式アカウントの対象が特定できないため開けません");
    }
    case "nearby":
      return { kind: "route", path: "#/addFriend", notice: "近くの友だちは未対応です。友だち追加を開きました" };
    case "birthdaylist":
      return { kind: "route", path: "#/friends", notice: "誕生日リストは未対応です。友だち一覧を開きました" };
    case "manualrepair":
      return { kind: "route", path: "#/settings/debug", notice: "手動修復は実行しません。デバッグ画面を開きました" };
    case "newssearch":
      return notice("ニュース検索はlinejs-appでは未対応です");
    case "servicelist":
      return notice("サービス一覧はlinejs-appでは未対応です");
    case "browserhistory":
      return notice("ブラウザ履歴はlinejs-appでは未対応です");
    case "registration":
      return { kind: "route", path: "#/chats", notice: "登録手続はlinejs-appでは実行しません" };
    case "friend":
      return { kind: "route", path: "#/friends" };
    case "chat":
      return { kind: "route", path: "#/chats" };
    case "more":
      return { kind: "route", path: "#/settings/basic" };
    case "addfriend":
    case "addfriends":
      return { kind: "route", path: "#/addFriend" };
    case "friendrequests":
      return { kind: "route", path: "#/addFriend", notice: "友だちリクエスト一覧は未対応です。友だち追加を開きました" };
    case "newchat":
      return { kind: "route", path: "#/chats", notice: "新規トーク作成画面は未対応です。トーク一覧を開きました" };
    case "nv": {
      switch ((a ?? "").toLowerCase()) {
        case "friend": return { kind: "route", path: "#/friends" };
        case "chat": return { kind: "route", path: "#/chats" };
        case "chatmsg": {
          // Message focus link: open the talk and scroll to +
          // highlight the target message.
          const chatId = param("chatId") ?? param("chatMid");
          const messageId = param("messageId") ?? param("msgId");
          if (chatId && MID_RE.test(chatId)) {
            return { kind: "route", path: chatFocusPath(chatId, messageId ?? undefined) };
          }
          if (chatId && SQUARE_CHAT_MID_RE.test(chatId)) {
            return { kind: "route", path: squareChatFocusPath(chatId, messageId ?? undefined) };
          }
          return notice("対象トークが特定できないためメッセージを開けません");
        }
        case "addfriends": return { kind: "route", path: "#/addFriend" };
        case "more": return { kind: "route", path: "#/settings/basic" };
        case "account":
          return { kind: "route", path: "#/friends", notice: "アカウント画面は未対応です。友だち一覧を開きました" };
        case "call": return notice("通話はlinejs-appでは未対応です");
        case "news": return notice("ニュースはlinejs-appでは未対応です");
        case "wallet": return notice("ウォレットはlinejs-appでは開きません");
        case "miniapphome":
        case "minitab": return notice("ミニアプリ一覧はlinejs-appでは未対応です");
        default: return unsupported(`nv/${a ?? ""}`);
      }
    }
    case "ti": {
      if (a === "p" && b) {
        if (MID_RE.test(b)) {
          return { kind: "route", path: `#/chats/${encodeURIComponent(b)}` };
        }
        // LINE ID or user ticket: AddFriend auto-searches it
        // (searchId first, ticket on failure) and shows the
        // profile; adding stays a manual button press.
        return {
          kind: "route",
          path: "#/addFriend",
          prefillLineId: b,
        };
      }
      if ((a === "g" || a === "g2") && b) {
        if (a === "g" && MID_RE.test(b)) {
          return { kind: "route", path: `#/chats/${encodeURIComponent(b)}` };
        }
        // Invitation ticket: group opens the join confirmation
        // dialog; open chat opens the native cover screen
        // (preview -> 参加ボタン -> 参加ポップアップ). Neither
        // joins automatically.
        if (a === "g2") return { kind: "route", path: squareCoverPath(b) };
        return {
          kind: "invite",
          launch: { inviteKind: "group", ticket: b },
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
      if (a === "createSquare" || a === "createsquare") {
        // octid is a referral id carried into the create form /
        // backend input (no wire field; never logged).
        return { kind: "route", path: squareCreatePath(param("octid")) };
      }
      if (a === "join") {
        const ticket = param("ticket");
        if (ticket) {
          // Native cover screen, same as ti/g2; never auto-joins.
          return { kind: "route", path: squareCoverPath(ticket) };
        }
        if (param("emid")) {
          return notice("この参加リンク（emid形式）はlinejs-appでは開けません");
        }
        return notice("参加リンクのチケットが無いため開けません");
      }
      if (!a || a === "main" || a === "home") {
        const squareMid = param("squareMid") ?? param("homeId");
        if (squareMid && SQUARE_MID_RE.test(squareMid)) {
          if (chatMid && SQUARE_CHAT_MID_RE.test(chatMid)) {
            return {
              kind: "route",
              path: `#/squares/${encodeURIComponent(squareMid)}/${encodeURIComponent(chatMid)}`,
            };
          }
          return { kind: "route", path: `#/squares/${encodeURIComponent(squareMid)}` };
        }
        return { kind: "route", path: "#/squares" };
      }
      if (a === "livetalk") return notice("ボイストークはlinejs-appでは未対応です");
      if (a === "report" || (a === "summary" && b === "report")) {
        return notice("通報はlinejs-appでは未対応です（送信は実行しません）");
      }
      if (a === "summary") return notice("オープンチャットの要約はlinejs-appでは未対応です");
      return unsupported(`オープンチャット（${a}）`);
    }
    case "group": {
      if (a === "create") return notice("グループ作成はlinejs-appでは未対応です");
      const homeId = param("homeId") ?? param("groupId") ?? param("chatMid") ?? b;
      if (homeId && MID_RE.test(homeId)) {
        if (a === "posts") {
          const postId = param("postId") ?? param("noteId");
          const base = `#/notes/group/${encodeURIComponent(homeId)}`;
          return { kind: "route", path: postId ? `${base}/${encodeURIComponent(postId)}` : base };
        }
        if (a === "albums" || a === "album") {
          const albumId = param("albumId");
          const base = `#/albums/${encodeURIComponent(homeId)}`;
          return { kind: "route", path: albumId ? `${base}/${encodeURIComponent(albumId)}` : base };
        }
        if (a === "member" || a === "invitationlist") {
          return {
            kind: "route",
            path: `#/chats/${encodeURIComponent(homeId)}`,
            notice: "メンバー・招待中はトーク画面のメニューから確認できます",
          };
        }
        if (a === "home" || !a) {
          return { kind: "route", path: `#/chats/${encodeURIComponent(homeId)}` };
        }
      }
      return notice("グループの対象が特定できないため開けません");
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
      return notice("チャネルの対象が特定できないため開けません");
    }
    case "sticker":
    case "shop": {
      const id = param("id") ?? (a && /^\d+$/.test(a) ? a : b && /^\d+$/.test(b) ? b : undefined);
      if (id && /^\d+$/.test(id)) {
        // Official web shop page; user-initiated https navigation.
        return { kind: "external", href: `https://line.me/S/sticker/${id}` };
      }
      if (a === "download") return notice("スタンプのダウンロードは自動実行しません");
      return notice("スタンプ/着せかえショップはlinejs-appでは未対応です");
    }
    case "emoji":
      return notice("絵文字ショップはlinejs-appでは未対応です");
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
      launch: liffLaunch(
        a,
        segments.length > 1 ? `/${segments.slice(1).join("/")}` : undefined,
        url.search.replace(/^\?/, "") || undefined,
      ),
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
  // Auth/account https entrances and short URLs whose destination
  // cannot be verified are never opened from a message/Flex link.
  if (
    url.hostname === "access.line.me" ||
    url.hostname === "business-account.line.me" ||
    url.hostname === "touch.line.me" ||
    url.hostname === "oa-membership.line-apps.com"
  ) {
    return notice("認証・アカウントリンクはlinejs-appでは開きません");
  }
  if (url.hostname === "lin.ee" || url.hostname === "u.lin.ee") {
    return notice("短縮URLは遷移先を確認できないためlinejs-appでは開きません");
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
        launch: liffLaunch(
          segments[0],
          segments.length > 1 ? `/${segments.slice(1).join("/")}` : undefined,
          url.search.replace(/^\?/, "") || undefined,
        ),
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
    uri: string, kind: UriHookKind, context?: RouteContext,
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
      // Context comes from the route the link was opened in
      // (#/chats/c..., #/squares/s.../m...), never from URI query
      // values: e.g. the poll LIFF's ?chatId= is encrypted.
      verdict = await runner.beforeOpenUri(
        raw.trim(), kind, currentRouteContext(),
      );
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
        // Already-mounted AddFriend (paste / QR / message link
        // while on the tab) does not remount on the same hash;
        // the event makes it search now. When not mounted yet,
        // nobody listens and the pending id drives the mount.
        window.dispatchEvent(
          new CustomEvent<string>(OPEN_ADD_FRIEND_EVENT, {
            detail: action.prefillLineId,
          }),
        );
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
        new CustomEvent<LiffLaunch>(OPEN_LIFF_EVENT, {
          detail: { ...action.launch, context: currentRouteContext() },
        }),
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
