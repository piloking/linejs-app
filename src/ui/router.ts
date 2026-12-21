import { useEffect, useState } from "preact/hooks";
import type { NoteScope } from "../backend/types";

export type MainTab = "friends" | "chats" | "squares" | "addFriend" | "settings" | "notes" | "albums";
export type SettingsTab = "basic" | "chats" | "friends" | "notifications" | "shortcuts" | "about_line" | "connection" | "extensions" | "debug" | "storage";

export interface Route {
  tab: MainTab;
  /** Open talk room (messageBoxId / chatMid), under friends or chats. */
  chatMid?: string;
  /** Selected Square (tab="squares"), when drilling into its chats. */
  squareMid?: string;
  /** Square view within the tab; "create" is the createSquare form. */
  squareView?: "list" | "create" | "cover";
  /** Invitation ticket for the native cover (#/squares/cover?ticket=). */
  squareCoverTicket?: string;
  /** Referral id from line://square/createSquare?octid=... (never logged). */
  squareCreateOctid?: string;
  /** Open Square chat room (tab="squares"). */
  squareChatMid?: string;
  /** Note scope (tab="notes"). */
  noteScope?: NoteScope;
  /** Note view within the scope; "list" when absent. */
  noteView?: "list" | "new" | "detail" | "edit";
  notePostId?: string;
  /** Album chat (tab="albums"): group / 1:1 talk chatMid. */
  albumChatMid?: string;
  /** Album view within the chat; "list" when absent. */
  albumView?: "list" | "detail";
  albumId?: string;
  settingsTab: SettingsTab;
  /** Message to scroll to + highlight on room open (nv/chatMsg). */
  focusMessageId?: string;
}

const SETTINGS_TABS: SettingsTab[] = ["basic", "chats", "friends", "notifications", "shortcuts", "about_line", "connection", "extensions", "debug", "storage"];

/**
 * Hash routing:
 *   #/friends, #/chats, #/addFriend, #/chats/:messageBoxId, #/friends/:mid,
 *   #/settings/:tab,
 *   #/squares, #/squares/create[?octid=...] (createSquare form),
 *   #/squares/:squareMid, #/squares/:squareMid/:squareChatMid,
 *   #/notes/group/:chatMid[/new|/:postId[/edit]]
 *   #/notes/square/:squareMid/:squareChatMid[/new|/:postId[/edit]]
 * Square notes belong to the Square (squareMid); the chat segment is
 * only the return context. The old #/notes/square/:squareChatMid
 * form has no squareMid and cannot open notes (lands on #/squares).
 *   #/albums/:chatMid[/:albumId]   (group / 1:1 talk only)
 * Square / note routes are linejs-app additions (the official extension
 * has neither).
 */
export function parseHash(hash: string): Route {
  const [pathPart, queryPart] = hash.split("?", 2);
  const parts = pathPart.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [head, a, b, c, d, e] = parts;
  const focusMessageId = queryPart
    ? new URLSearchParams(queryPart).get("messageId") ?? undefined
    : undefined;
  if (head === "chats") return { tab: "chats", chatMid: a, settingsTab: "basic", focusMessageId: focusMessageId || undefined };
  if (head === "friends") return { tab: "friends", chatMid: a, settingsTab: "basic", focusMessageId: focusMessageId || undefined };
  if (head === "addFriend") return { tab: "addFriend", settingsTab: "basic" };
  if (head === "squares") {
    if (a === "cover") {
      const ticket = queryPart
        ? new URLSearchParams(queryPart).get("ticket") ?? undefined
        : undefined;
      return {
        tab: "squares",
        squareView: "cover",
        squareCoverTicket: ticket || undefined,
        settingsTab: "basic",
      };
    }
    if (a === "create") {
      const octid = queryPart
        ? new URLSearchParams(queryPart).get("octid") ?? undefined
        : undefined;
      return {
        tab: "squares",
        squareView: "create",
        squareCreateOctid: octid || undefined,
        settingsTab: "basic",
      };
    }
    // Chat-only form (#/squares/<squareChatMid>): squareMid is
    // resolved from the loaded Square chat list in the app shell.
    if (a && !b && /^m[0-9a-f]{32}$/i.test(a)) {
      return { tab: "squares", squareChatMid: a, settingsTab: "basic", focusMessageId: focusMessageId || undefined };
    }
    return { tab: "squares", squareMid: a, squareChatMid: b, settingsTab: "basic", focusMessageId: focusMessageId || undefined };
  }
  if (head === "notes" && a === "group" && b) {
    const noteScope: NoteScope = { kind: "group", chatMid: b };
    if (!c) return { tab: "notes", noteScope, noteView: "list", settingsTab: "basic" };
    if (c === "new") return { tab: "notes", noteScope, noteView: "new", settingsTab: "basic" };
    if (d === "edit") {
      return { tab: "notes", noteScope, noteView: "edit", notePostId: c, settingsTab: "basic" };
    }
    return { tab: "notes", noteScope, noteView: "detail", notePostId: c, settingsTab: "basic" };
  }
  if (head === "notes" && a === "square") {
    // b = squareMid, c = squareChatMid (return context only). A
    // missing chat segment is the old chat-only form: the Square
    // cannot be guessed from it, so land on the Square list.
    if (!b || !c) return { tab: "squares", settingsTab: "basic" };
    const noteScope: NoteScope = { kind: "square", squareMid: b, chatMid: c };
    if (!d) return { tab: "notes", noteScope, noteView: "list", settingsTab: "basic" };
    if (d === "new") return { tab: "notes", noteScope, noteView: "new", settingsTab: "basic" };
    if (e === "edit") {
      return { tab: "notes", noteScope, noteView: "edit", notePostId: d, settingsTab: "basic" };
    }
    return { tab: "notes", noteScope, noteView: "detail", notePostId: d, settingsTab: "basic" };
  }
  if (head === "albums" && a) {
    if (!b) return { tab: "albums", albumChatMid: a, albumView: "list", settingsTab: "basic" };
    return { tab: "albums", albumChatMid: a, albumView: "detail", albumId: b, settingsTab: "basic" };
  }
  if (head === "settings") {
    const tab = SETTINGS_TABS.includes(a as SettingsTab) ? (a as SettingsTab) : "basic";
    return { tab: "settings", settingsTab: tab };
  }
  return { tab: "chats", settingsTab: "basic" };
}

export function navigate(path: string): void {
  const target = path.startsWith("#") ? path : `#/${path.replace(/^\//, "")}`;
  if (location.hash === target) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = target;
}

export const chatPath = (tab: "friends" | "chats", chatMid: string) => `#/${tab}/${encodeURIComponent(chatMid)}`;
export const chatFocusPath = (chatMid: string, messageId?: string) =>
  messageId
    ? `#/chats/${encodeURIComponent(chatMid)}?messageId=${encodeURIComponent(messageId)}`
    : chatPath("chats", chatMid);
export const squareChatFocusPath = (squareChatMid: string, messageId?: string) =>
  messageId
    ? `#/squares/${encodeURIComponent(squareChatMid)}?messageId=${encodeURIComponent(messageId)}`
    : `#/squares/${encodeURIComponent(squareChatMid)}`;

export const squaresPath = () => "#/squares";
export const squareCoverPath = (ticket: string) =>
  `#/squares/cover?ticket=${encodeURIComponent(ticket)}`;
export const squareCreatePath = (octid?: string) =>
  octid ? `#/squares/create?octid=${encodeURIComponent(octid)}` : "#/squares/create";
export const squarePath = (squareMid: string) => `#/squares/${encodeURIComponent(squareMid)}`;
export const squareChatPath = (squareMid: string, squareChatMid: string) =>
  `#/squares/${encodeURIComponent(squareMid)}/${encodeURIComponent(squareChatMid)}`;

export const notesPath = (scope: NoteScope) =>
  scope.kind === "square"
    ? `#/notes/square/${encodeURIComponent(scope.squareMid)}/${encodeURIComponent(scope.chatMid)}`
    : `#/notes/group/${encodeURIComponent(scope.chatMid)}`;
export const noteNewPath = (scope: NoteScope) => `${notesPath(scope)}/new`;
export const notePath = (scope: NoteScope, postId: string) =>
  `${notesPath(scope)}/${encodeURIComponent(postId)}`;
export const noteEditPath = (scope: NoteScope, postId: string) =>
  `${notePath(scope, postId)}/edit`;

export const albumsPath = (chatMid: string) => `#/albums/${encodeURIComponent(chatMid)}`;
export const albumPath = (chatMid: string, albumId: string) =>
  `${albumsPath(chatMid)}/${encodeURIComponent(albumId)}`;

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
