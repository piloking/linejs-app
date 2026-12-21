// Unread counts are kept separate for Talk and Square
// (オープンチャット) everywhere they are shown: GNB / bottom-tab
// badges, the document title, the extension icon badge + tooltip,
// the extension popup, and browser notifications. They are never
// summed into a single number for display; the only place a total
// still exists is the legacy `unread` field of the extension state
// protocol (kept for compatibility, not displayed on its own).
//
// extension/service-worker.js and extension/popup.js are plain JS
// and cannot import this module; they mirror unreadBadgeText /
// unreadTooltip / the popup breakdown format. Keep them in sync
// (tests/unread.test.ts + tests/extension.test.ts pin both sides).

import { tt } from "./format";

export type UnreadSource = "talk" | "square";

/** Display label for a source. Square is shown as オープンチャット. */
export function unreadSourceLabel(source: UnreadSource): string {
  return source === "square" ? tt("menu.menubar.view.openchat", "オープンチャット") : tt("menu.menubar.view.chat", "トーク");
}

/**
 * Square chat mids start with "m" / "t" (Talk mids never do); this
 * is the same convention the message fan-out in app.tsx uses to
 * route events to the Talk list vs the Square chat list.
 */
export function isSquareChatMid(mid: string): boolean {
  return mid.startsWith("m") || mid.startsWith("t");
}

/**
 * Badge unread total for one side: server-muted and locally
 * notification-off chats are excluded (row unread still shows).
 */
export function badgeUnreadTotal(
  chats: readonly { mid: string; unreadCount: number; muted?: boolean }[],
  localMuted: ReadonlySet<string>,
): number {
  return chats.reduce(
    (sum, c) => sum + (c.muted || localMuted.has(c.mid) ? 0 : c.unreadCount),
    0,
  );
}

export function unreadSourceOf(chatMid: string): UnreadSource {
  return isSquareChatMid(chatMid) ? "square" : "talk";
}

const cap = (n: number, max: number) => (n > max ? `${max}+` : String(n));

/**
 * Document title with the breakdown, e.g.
 * "(トーク6・オープンチャット4) LINE (linejs)". A zero side is
 * omitted; both zero is the plain title.
 */
export function unreadTitle(talk: number, square: number): string {
  const parts: string[] = [];
  if (talk > 0) parts.push(`トーク${cap(talk, 999)}`);
  if (square > 0) parts.push(`オープンチャット${cap(square, 999)}`);
  return parts.length ? `(${parts.join("・")}) LINE (linejs)` : "LINE (linejs)";
}

/**
 * Extension action badge text. The badge is a single short string,
 * so when both sides have unread it shows "talk/square" (each
 * capped at 99; exact counts are in the tooltip and the popup)
 * instead of a summed total. One side only: that side's count.
 * Neither: empty.
 */
export function unreadBadgeText(talk: number, square: number): string {
  if (talk > 0 && square > 0) {
    return `${Math.min(talk, 99)}/${Math.min(square, 99)}`;
  }
  const n = talk > 0 ? talk : square;
  return n > 0 ? String(Math.min(n, 999)) : "";
}

/** Extension action tooltip: the exact breakdown behind the badge. */
export function unreadTooltip(talk: number, square: number): string {
  if (talk === 0 && square === 0) return "LINE (linejs)";
  return `LINE (linejs)\nトーク未読 ${talk}件 / オープンチャット未読 ${square}件`;
}

/**
 * Browser-notification title naming the source, e.g.
 * "LINE トーク「佐藤 葵」" / "LINE オープンチャット「趣味広場 / 雑談」".
 */
export function notificationTitle(
  source: UnreadSource,
  chatName?: string,
  squareName?: string,
): string {
  const label = unreadSourceLabel(source);
  const where = source === "square" && squareName && chatName
    ? `${squareName} / ${chatName}`
    : chatName;
  return where ? `LINE ${label}「${where}」` : `LINE ${label}`;
}
