import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ChatDto, ConnectionSettings, LineBackend, SessionState, UserDto } from "./backend/types";
import { loadSettings, loadUi, saveUi, type UiSettings } from "./state/settings";
import { setLocale } from "./i18n";
import { chatPath, navigate, useRoute, type MainTab } from "./ui/router";
import { Login } from "./ui/Login";
import { AddFriend, ChatsList, FriendsList } from "./ui/Lists";
import { TalkRoom, type IncomingEvent } from "./ui/TalkRoom";
import { Settings } from "./ui/Settings";
import { Spinner, UnreadBadge } from "./ui/components";
import { errText, tt } from "./ui/format";

export function App({ backend }: { backend: LineBackend }) {
  const route = useRoute();
  const [session, setSession] = useState<SessionState | null>(null); // null = restoring
  const [ui, setUi] = useState<UiSettings>(() => loadUi());
  const [conn, setConn] = useState<ConnectionSettings>(() => loadSettings());
  const [friends, setFriends] = useState<UserDto[] | null>(null);
  const [chats, setChats] = useState<ChatDto[] | null>(null);
  const [friendsError, setFriendsError] = useState("");
  const [chatsError, setChatsError] = useState("");
  const [incoming, setIncoming] = useState<IncomingEvent | null>(null);
  const [connected, setConnected] = useState(true);
  const [localeTick, setLocaleTick] = useState(0);
  const seqRef = useRef(0);
  const routeRef = useRef(route);
  routeRef.current = route;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const uiRef = useRef(ui);
  uiRef.current = ui;

  const profile = session?.status === "ready" ? session.profile : null;
  const unreadTotal = useMemo(() => (chats ?? []).reduce((sum, c) => sum + c.unreadCount, 0), [chats]);

  // Theme + title (unread total).
  useEffect(() => {
    document.documentElement.dataset.theme = ui.theme;
  }, [ui.theme]);
  useEffect(() => {
    document.title = unreadTotal > 0 ? `(${unreadTotal > 999 ? "999+" : unreadTotal}) LINE (linejs)` : "LINE (linejs)";
  }, [unreadTotal]);

  const loadFriends = useCallback(async () => {
    setFriendsError("");
    try { setFriends(await backend.listFriends()); }
    catch (e) { setFriendsError(errText(e)); setFriends((prev) => prev ?? []); }
  }, [backend]);

  const loadChats = useCallback(async () => {
    setChatsError("");
    try { setChats(await backend.listChats()); }
    catch (e) { setChatsError(errText(e)); setChats((prev) => prev ?? []); }
  }, [backend]);

  // Startup: restore session.
  useEffect(() => {
    let cancelled = false;
    backend.restoreSession()
      .then((state) => { if (!cancelled) setSession(state); })
      .catch((e) => { if (!cancelled) setSession({ status: "error", message: errText(e) }); });
    return () => { cancelled = true; };
  }, [backend]);

  useEffect(() => {
    if (session?.status === "ready") {
      void loadFriends();
      void loadChats();
      if (!location.hash || location.hash === "#/") navigate("#/chats");
    }
  }, [session?.status, loadFriends, loadChats]);

  // Single subscription: session / connection / message fan-out to lists + open room.
  useEffect(() => backend.subscribe((event) => {
    if (event.type === "session") {
      setSession(event.state);
      return;
    }
    if (event.type === "connection") {
      setConnected(event.connected);
      return;
    }
    seqRef.current += 1;
    setIncoming({ seq: seqRef.current, event });

    if (event.type === "chat-updated") {
      void loadChats();
      return;
    }
    if (event.type === "message") {
      const m = event.message;
      const me = sessionRef.current?.status === "ready" ? sessionRef.current.profile.mid : null;
      const openMid = routeRef.current.chatMid;
      const isOpen = openMid === m.chatMid && (routeRef.current.tab === "chats" || routeRef.current.tab === "friends");
      setChats((prev) => {
        if (!prev) return prev;
        const idx = prev.findIndex((c) => c.mid === m.chatMid);
        if (idx < 0) { void loadChats(); return prev; }
        const next = [...prev];
        const chat = { ...next[idx] };
        chat.lastMessageText = m.text ?? (m.kind === "sticker" ? "スタンプを送信しました" : `[${m.kind}]`);
        chat.lastMessageAt = m.createdAt;
        if (m.fromMid !== me && !isOpen) chat.unreadCount += 1;
        next.splice(idx, 1);
        next.unshift(chat);
        return next;
      });
      if (
        uiRef.current.notifications && m.fromMid !== me && !isOpen && document.hidden
        && "Notification" in window && Notification.permission === "granted"
      ) {
        try { new Notification("LINE", { body: m.text ?? "新しいメッセージ" }); } catch { /* ignore */ }
      }
    }
    if (event.type === "message-updated") {
      void loadChats();
    }
  }), [backend, loadChats]);

  const onUiChange = useCallback((next: UiSettings) => {
    setUi(next);
    saveUi(next);
    if (next.locale !== uiRef.current.locale) {
      void setLocale(next.locale).then(() => setLocaleTick((v) => v + 1));
    }
  }, []);

  const onRead = useCallback((chatMid: string) => {
    setChats((prev) => prev?.map((c) => (c.mid === chatMid && c.unreadCount ? { ...c, unreadCount: 0 } : c)) ?? prev);
  }, []);

  const onLogout = useCallback(async () => {
    try { await backend.logout(); } catch { /* still drop to login */ }
    setSession({ status: "logged-out" });
    setFriends(null);
    setChats(null);
    navigate("#/chats");
  }, [backend]);

  if (session === null) {
    return <main class="boot-page"><Spinner label="セッションを確認中..." /></main>;
  }

  const settingsEl = (
    <Settings
      backend={backend}
      profile={profile}
      tab={route.settingsTab}
      ui={ui}
      conn={conn}
      onUiChange={onUiChange}
      onConnChange={setConn}
      onLogout={() => void onLogout()}
    />
  );

  if (!profile) {
    if (route.tab === "settings") {
      return (
        <div class="app-shell" data-theme={ui.theme} data-locale-tick={localeTick}>
          <div class="settings-standalone">
            <button type="button" class="btn btn-ghost" onClick={() => navigate("#/chats")}>← ログインに戻る</button>
            {settingsEl}
          </div>
        </div>
      );
    }
    return (
      <div data-theme={ui.theme} data-locale-tick={localeTick}>
        <Login
          backend={backend}
          initialError={session.status === "error" ? session.message : undefined}
          onLoggedIn={setSession}
          onOpenSettings={() => navigate("#/settings/connection")}
        />
      </div>
    );
  }

  const openChat = (tab: "friends" | "chats") => (mid: string) => {
    // A friend's mid and their 1:1 chat mid may differ (mock does); prefer an
    // existing user chat for that friend when one is known.
    if (tab === "friends") {
      const friend = friends?.find((f) => f.mid === mid);
      const existing = friend && chats?.find((c) => c.type === "user" && c.name === friend.displayName);
      if (existing) { navigate(chatPath(tab, existing.mid)); return; }
    }
    navigate(chatPath(tab, mid));
  };
  const activeChat = route.chatMid ? chats?.find((c) => c.mid === route.chatMid) : undefined;

  const tabs: { id: MainTab; label: string; icon: string; badge?: number }[] = [
    { id: "friends", label: tt("menu.menubar.view.friend", "友だち"), icon: "👤" },
    { id: "chats", label: tt("menu.menubar.view.chat", "トーク"), icon: "💬", badge: unreadTotal },
    { id: "addFriend", label: tt("menu.menubar.friend.addFriend", "友だち追加"), icon: "➕" },
    { id: "settings", label: tt("chat.menu.settings", "設定"), icon: "⚙" },
  ];

  return (
    <div class={`app-shell ${route.chatMid ? "room-open" : ""}`} data-theme={ui.theme} data-locale-tick={localeTick}>
      <nav class="rail" aria-label="メインタブ">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            class={`rail-tab ${route.tab === t.id ? "active" : ""}`}
            aria-current={route.tab === t.id ? "page" : undefined}
            onClick={() => navigate(`#/${t.id}`)}
          >
            <span class="rail-icon" aria-hidden="true">{t.icon}</span>
            <span class="rail-label">{t.label}</span>
            {t.badge ? <UnreadBadge count={t.badge} /> : null}
          </button>
        ))}
        <div class="rail-spacer" />
        <div class="rail-profile" title={profile.displayName}>
          {profile.pictureUrl
            ? <img class="avatar" src={profile.pictureUrl} alt="" width={36} height={36} referrerPolicy="no-referrer" />
            : <span class="avatar avatar-fallback" style={{ width: 36, height: 36 }}>{profile.displayName.charAt(0)}</span>}
        </div>
      </nav>

      <div class="main-area">
        {!connected && <div class="connection-banner" role="alert">接続が切れています。再接続を待っています…</div>}
        {route.tab === "settings" ? settingsEl : (
          <div class="split">
            {route.tab === "friends" && (
              <FriendsList profile={profile} friends={friends} error={friendsError} activeMid={route.chatMid} onRetry={() => void loadFriends()} onOpenChat={openChat("friends")} />
            )}
            {route.tab === "chats" && (
              <ChatsList chats={chats} error={chatsError} activeMid={route.chatMid} onRetry={() => void loadChats()} onOpenChat={openChat("chats")} />
            )}
            {route.tab === "addFriend" && <AddFriend />}
            {route.chatMid ? (
              <TalkRoom
                key={route.chatMid}
                backend={backend}
                chatMid={route.chatMid}
                chat={activeChat}
                profile={profile}
                friends={friends ?? []}
                ui={ui}
                conn={conn}
                incoming={incoming}
                onBack={() => navigate(`#/${route.tab === "friends" ? "friends" : "chats"}`)}
                onRead={onRead}
              />
            ) : (
              route.tab !== "addFriend" && <div class="room-placeholder">{tt("buddylist.chooseFriend.empty.desc", "トークを始めよう!")}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
