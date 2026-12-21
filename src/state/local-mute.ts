// Local notification-off (この端末の通知オフ): per-chat, stored on
// this device only. It never touches the server notification
// setting; it only suppresses browser notifications and excludes
// the chat's unread from badges (tab / title / extension icon /
// popup). Server-muted chats (chat.muted) are respected the same
// way in app.tsx.

import { useEffect, useState } from "preact/hooks";

const KEY = "linejs-app:localMutedChats";
const EVENT = "linejs-app:local-mute-changed";

export function loadLocalMutedChats(): Set<string> {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    const out = new Set(
      Array.isArray(list)
        ? list.filter((v): v is string => typeof v === "string")
        : [],
    );
    // Legacy per-chat keys (TalkRoom header toggle before v0.9.6).
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith("linejs-app:muted:")
        && localStorage.getItem(key) === "1") {
        out.add(key.slice("linejs-app:muted:".length));
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

export function toggleLocalMutedChat(mid: string): Set<string> {
  const next = loadLocalMutedChats();
  if (next.has(mid)) next.delete(mid);
  else next.add(mid);
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch { /* ignore */ }
  window.dispatchEvent(new Event(EVENT));
  return next;
}

export function useLocalMutedChats(): Set<string> {
  const [muted, setMuted] = useState<Set<string>>(() => loadLocalMutedChats());
  useEffect(() => {
    const update = () => setMuted(loadLocalMutedChats());
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  return muted;
}
