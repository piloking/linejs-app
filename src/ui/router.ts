import { useEffect, useState } from "preact/hooks";
import type { NoteScope } from "../backend/types";

export type MainTab = "friends" | "chats" | "squares" | "addFriend" | "settings" | "notes";
export type SettingsTab = "basic" | "chats" | "friends" | "notifications" | "shortcuts" | "about_line" | "connection" | "extensions" | "debug" | "storage";

export interface Route {
  tab: MainTab;
  /** Open talk room (messageBoxId / chatMid), under friends or chats. */
  chatMid?: string;
  /** Selected Square (tab="squares"), when drilling into its chats. */
  squareMid?: string;
  /** Open Square chat room (tab="squares"). */
  squareChatMid?: string;
  /** Note scope (tab="notes"). */
  noteScope?: NoteScope;
  /** Note view within the scope; "list" when absent. */
  noteView?: "list" | "new" | "detail" | "edit";
  notePostId?: string;
  settingsTab: SettingsTab;
}

const SETTINGS_TABS: SettingsTab[] = ["basic", "chats", "friends", "notifications", "shortcuts", "about_line", "connection", "extensions", "debug", "storage"];

/**
 * Hash routing:
 *   #/friends, #/chats, #/addFriend, #/chats/:messageBoxId, #/friends/:mid,
 *   #/settings/:tab,
 *   #/squares, #/squares/:squareMid, #/squares/:squareMid/:squareChatMid,
 *   #/notes/:kind/:chatMid[/new|/:postId[/edit]]   (kind = group|square)
 * Square / note routes are linejs-app additions (the official extension
 * has neither).
 */
export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [head, a, b, c, d] = parts;
  if (head === "chats") return { tab: "chats", chatMid: a, settingsTab: "basic" };
  if (head === "friends") return { tab: "friends", chatMid: a, settingsTab: "basic" };
  if (head === "addFriend") return { tab: "addFriend", settingsTab: "basic" };
  if (head === "squares") {
    return { tab: "squares", squareMid: a, squareChatMid: b, settingsTab: "basic" };
  }
  if (head === "notes" && (a === "group" || a === "square") && b) {
    const noteScope: NoteScope = { kind: a, chatMid: b };
    if (!c) return { tab: "notes", noteScope, noteView: "list", settingsTab: "basic" };
    if (c === "new") return { tab: "notes", noteScope, noteView: "new", settingsTab: "basic" };
    if (d === "edit") {
      return { tab: "notes", noteScope, noteView: "edit", notePostId: c, settingsTab: "basic" };
    }
    return { tab: "notes", noteScope, noteView: "detail", notePostId: c, settingsTab: "basic" };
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

export const squaresPath = () => "#/squares";
export const squarePath = (squareMid: string) => `#/squares/${encodeURIComponent(squareMid)}`;
export const squareChatPath = (squareMid: string, squareChatMid: string) =>
  `#/squares/${encodeURIComponent(squareMid)}/${encodeURIComponent(squareChatMid)}`;

export const notesPath = (scope: NoteScope) =>
  `#/notes/${scope.kind}/${encodeURIComponent(scope.chatMid)}`;
export const noteNewPath = (scope: NoteScope) => `${notesPath(scope)}/new`;
export const notePath = (scope: NoteScope, postId: string) =>
  `${notesPath(scope)}/${encodeURIComponent(postId)}`;
export const noteEditPath = (scope: NoteScope, postId: string) =>
  `${notePath(scope, postId)}/edit`;

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
