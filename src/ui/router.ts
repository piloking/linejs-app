import { useEffect, useState } from "preact/hooks";

export type MainTab = "friends" | "chats" | "addFriend" | "settings";
export type SettingsTab = "basic" | "chats" | "friends" | "notifications" | "shortcuts" | "about_line" | "connection";

export interface Route {
  tab: MainTab;
  /** Open talk room (messageBoxId / chatMid), under friends or chats. */
  chatMid?: string;
  settingsTab: SettingsTab;
}

const SETTINGS_TABS: SettingsTab[] = ["basic", "chats", "friends", "notifications", "shortcuts", "about_line", "connection"];

/** Hash routing: #/friends, #/chats, #/addFriend, #/chats/:messageBoxId, #/friends/:mid, #/settings/:tab */
export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const [head, rest] = parts;
  if (head === "chats") return { tab: "chats", chatMid: rest, settingsTab: "basic" };
  if (head === "friends") return { tab: "friends", chatMid: rest, settingsTab: "basic" };
  if (head === "addFriend") return { tab: "addFriend", settingsTab: "basic" };
  if (head === "settings") {
    const tab = SETTINGS_TABS.includes(rest as SettingsTab) ? (rest as SettingsTab) : "basic";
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

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
