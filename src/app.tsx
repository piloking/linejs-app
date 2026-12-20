import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ChatDto, ConnectionSettings, LineBackend, SessionState, SquareChatDto, SquareDto, UserDto } from "./backend/types";
import { loadSettings, loadUi, saveUi, type UiSettings } from "./state/settings";
import { setLocale } from "./i18n";
import { chatPath, navigate, notesPath, squareChatPath, useRoute, type MainTab } from "./ui/router";
import { Login } from "./ui/Login";
import { AddFriend, ChatsList, FriendsList } from "./ui/Lists";
import { Icon, type IconName } from "./ui/icons";
import { TalkRoom, type IncomingEvent } from "./ui/TalkRoom";
import { SquareRoom, SquaresList } from "./ui/Square";
import { NotesPage } from "./ui/Notes";
import { Settings } from "./ui/Settings";
import { LiffOverlay } from "./ui/Liff";
import { OPEN_LIFF_EVENT, type LiffLaunch } from "./ui/links";
import { PopupShell, ProfileModal, Spinner, UnreadBadge } from "./ui/components";
import { errText, tt } from "./ui/format";
import { ExtensionHost, type LiffApprovalInput } from "./extensions/host";
import { LIFF_SCOPE_DESCRIPTIONS } from "./extensions/liff";
import { isExtensionRuntime } from "./state/runtime";
import { logEvent } from "./debug/log";
import { createExtensionStore } from "./extensions/store";
import { createBrowserTransportFactory, setPanelVisible } from "./extensions/runtime";

function CustomTabIcon({ iconUrl, label }: { iconUrl: string; label: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return <span class="custom-tab-icon-fallback" aria-hidden="true">{label.charAt(0)}</span>;
  }
  return (
    <img class="custom-tab-icon" src={iconUrl} alt="" width={24} height={24}
      referrerPolicy="no-referrer" onError={() => setBroken(true)} />
  );
}

export function App({ backend }: { backend: LineBackend }) {
  const route = useRoute();
  const [session, setSession] = useState<SessionState | null>(null); // null = restoring
  const [ui, setUi] = useState<UiSettings>(() => loadUi());
  const [conn, setConn] = useState<ConnectionSettings>(() => loadSettings());
  const [friends, setFriends] = useState<UserDto[] | null>(null);
  const [chats, setChats] = useState<ChatDto[] | null>(null);
  const [friendsError, setFriendsError] = useState("");
  const [chatsError, setChatsError] = useState("");
  const [squares, setSquares] = useState<SquareDto[] | null>(null);
  const [squareChats, setSquareChats] = useState<SquareChatDto[] | null>(null);
  const [squaresError, setSquaresError] = useState("");
  // Queue, not a single slot: backends emit e.g. message-updated +
  // chat-updated synchronously, and a single slot would drop the first.
  const [incoming, setIncoming] = useState<IncomingEvent[]>([]);
  const [connected, setConnected] = useState(true);
  const [syncStopped, setSyncStopped] = useState(false);
  const [localeTick, setLocaleTick] = useState(0);
  const [extHost, setExtHost] = useState<ExtensionHost | null>(null);
  const [extTick, setExtTick] = useState(0);
  const [toasts, setToasts] = useState<{ id: number; text: string; extName: string }[]>([]);
  const [confirmReq, setConfirmReq] = useState<{
    title: string; body?: string; extName: string; resolve: (ok: boolean) => void;
  } | null>(null);
  const [liffReq, setLiffReq] = useState<{
    input: LiffApprovalInput;
    resolve: (v: { approved: boolean; remember: boolean }) => void;
  } | null>(null);
  const [liffRemember, setLiffRemember] = useState(false);
  const [hiddenTabs, setHiddenTabs] = useState<Set<string>>(new Set());
  const [ownProfileOpen, setOwnProfileOpen] = useState(false);
  const [liffLaunch, setLiffLaunch] = useState<{ launch: LiffLaunch; chatMid?: string; seq: number } | null>(null);
  const [nameOverrides, setNameOverrides] = useState<Map<string, string>>(new Map());
  const panelContainerRef = useRef<HTMLDivElement>(null);
  const themeByExtRef = useRef(new Map<string, Record<string, string>>());
  const tabsByExtRef = useRef(new Map<string, Record<string, boolean>>());
  const appliedThemeKeysRef = useRef(new Set<string>());
  const toastSeqRef = useRef(0);
  const seqRef = useRef(0);
  const routeRef = useRef(route);
  routeRef.current = route;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const uiRef = useRef(ui);
  uiRef.current = ui;

  // LIFF links (message/Flex) dispatch OPEN_LIFF_EVENT; one LIFF at a
  // time, a new launch replaces the current overlay.
  useEffect(() => {
    const onOpenLiff = (e: Event) => {
      const launch = (e as CustomEvent<LiffLaunch>).detail;
      if (!launch?.liffId) return;
      setLiffLaunch({
        launch,
        chatMid: routeRef.current.chatMid ?? routeRef.current.squareChatMid,
        seq: Date.now(),
      });
    };
    window.addEventListener(OPEN_LIFF_EVENT, onOpenLiff);
    return () => window.removeEventListener(OPEN_LIFF_EVENT, onOpenLiff);
  }, []);

  const profile = session?.status === "ready" ? session.profile : null;
  const squareUnreadTotal = useMemo(
    () => (squareChats ?? []).reduce((sum, c) => sum + c.unreadCount, 0),
    [squareChats],
  );
  const unreadTotal = useMemo(
    () => (chats ?? []).reduce((sum, c) => sum + c.unreadCount, 0) + squareUnreadTotal,
    [chats, squareUnreadTotal],
  );

  // Theme + title (unread total).
  useEffect(() => {
    document.documentElement.dataset.theme = ui.theme;
  }, [ui.theme]);
  useEffect(() => {
    document.title = unreadTotal > 0 ? `(${unreadTotal > 999 ? "999+" : unreadTotal}) LINE (linejs)` : "LINE (linejs)";
  }, [unreadTotal]);

  // Extension host: created once per backend. Panel iframes live in
  // panelContainerRef (always mounted, hidden while closed).
  useEffect(() => {
    const applyTheme = () => {
      const merged: Record<string, string> = {};
      for (const vars of themeByExtRef.current.values()) Object.assign(merged, vars);
      const rootEl = document.documentElement;
      for (const key of appliedThemeKeysRef.current) {
        if (!(key in merged)) rootEl.style.removeProperty(key);
      }
      for (const [key, value] of Object.entries(merged)) rootEl.style.setProperty(key, value);
      appliedThemeKeysRef.current = new Set(Object.keys(merged));
    };
    const applyTabs = () => {
      const hidden = new Set<string>();
      for (const visibility of tabsByExtRef.current.values()) {
        for (const [tab, visible] of Object.entries(visibility)) {
          if (!visible) hidden.add(tab);
        }
      }
      setHiddenTabs(hidden);
    };
    const host = new ExtensionHost({
      backend,
      runtimeLabel: isExtensionRuntime() ? "Chrome拡張版" : "ブックマークレット版",
      store: createExtensionStore(),
      createTransport: createBrowserTransportFactory(() => {
        const container = panelContainerRef.current;
        if (!container) return null;
        return {
          container,
          onCloseRequest: (extId) => {
            void host.callApi(extId, "ui.closePanel", {}).catch(() => {
              setPanelVisible(container, null);
            });
          },
        };
      }),
      ui: {
        toast: (text, extName) => {
          const id = ++toastSeqRef.current;
          setToasts((prev) => [...prev.slice(-4), { id, text, extName }]);
          setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
        },
        confirm: (input, extName) =>
          new Promise<boolean>((resolve) => setConfirmReq({ ...input, extName, resolve })),
        confirmLiff: (input) =>
          new Promise((resolve) => { setLiffRemember(false); setLiffReq({ input, resolve }); }),
        openExternal: (url) => { window.open(url, "_blank", "noopener,noreferrer"); },
        openPanel: (extId) => setPanelVisible(panelContainerRef.current, extId),
        closePanel: () => setPanelVisible(panelContainerRef.current, null),
        applyTheme: (extId, variables) => {
          if (variables) themeByExtRef.current.set(extId, variables);
          else themeByExtRef.current.delete(extId);
          applyTheme();
        },
        applyTabsVisibility: (extId, visibility) => {
          if (Object.keys(visibility).length) tabsByExtRef.current.set(extId, visibility);
          else tabsByExtRef.current.delete(extId);
          applyTabs();
        },
        clipboardWriteText: async (text) => { await navigator.clipboard.writeText(text); },
        clipboardWriteImage: async (mime, dataBase64) => {
          const binary = atob(dataBase64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          await navigator.clipboard.write([
            new ClipboardItem({ [mime]: new Blob([bytes], { type: mime }) }),
          ]);
        },
        notify: async (title, body) => {
          if (!("Notification" in window)) throw new Error("Notification API is not available");
          if (Notification.permission === "default") await Notification.requestPermission();
          if (Notification.permission !== "granted") throw new Error("notification permission not granted");
          new Notification(title, { body });
        },
      },
    });
    setExtHost(host);
    (window as unknown as { __lineextHost?: ExtensionHost }).__lineextHost = host;
    const unsubscribe = host.subscribe(() => setExtTick((v) => v + 1));
    void host.start().then(() => host.restoreUiState());
    return () => {
      unsubscribe();
      host.dispose();
      setExtHost(null);
    };
  }, [backend]);

  // Software-keyboard tracking: shrink the shell to the visual viewport.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      document.documentElement.style.setProperty("--app-height", `${vv.height}px`);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      document.documentElement.style.removeProperty("--app-height");
    };
  }, []);

  // Display-name overrides from extensions (friends + self).
  useEffect(() => {
    if (!extHost || !extHost.hasDisplayNameHooks()) {
      setNameOverrides(new Map());
      return;
    }
    let cancelled = false;
    const targets = [
      ...(profile ? [{ mid: profile.mid, name: profile.displayName }] : []),
      ...(friends ?? []).map((f) => ({ mid: f.mid, name: f.displayName })),
    ];
    void Promise.all(targets.map(async (t) => [t.mid, await extHost.displayName("user", t.mid, t.name)] as const))
      .then((entries) => {
        if (cancelled) return;
        const map = new Map<string, string>();
        for (const [mid, name] of entries) {
          const original = targets.find((t) => t.mid === mid)?.name;
          if (name !== original) map.set(mid, name);
        }
        setNameOverrides(map);
      })
      .catch(() => { /* best effort */ });
    return () => { cancelled = true; };
    // profile/friends identity changes are covered via extTick + lists
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extHost, extTick, friends, profile?.mid]);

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

  const loadSquares = useCallback(async () => {
    setSquaresError("");
    try {
      const [squareList, chatList] = await Promise.all([
        backend.listSquares(),
        backend.listSquareChats(),
      ]);
      setSquares(squareList);
      setSquareChats(chatList);
    } catch (e) {
      setSquaresError(errText(e));
      setSquares((prev) => prev ?? []);
      setSquareChats((prev) => prev ?? []);
    }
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
      void loadSquares();
      if (!location.hash || location.hash === "#/") navigate("#/chats");
    }
  }, [session?.status, loadFriends, loadChats, loadSquares]);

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
    if (backend.kind === "mock" && event.type === "message") {
      logEvent("info", "push", `message ${event.message.chatMid} ${event.message.id}`,
        { from: event.message.fromMid, text: event.message.text });
    }
    seqRef.current += 1;
    setIncoming((prev) => [...prev.slice(-99), { seq: seqRef.current, event }]);

    if (event.type === "chat-updated") {
      // Square chat mids start with m/t (see LinejsBackend branching).
      if (event.chatMid.startsWith("m") || event.chatMid.startsWith("t")) void loadSquares();
      else void loadChats();
      return;
    }
    if (event.type === "message") {
      const m = event.message;
      const me = sessionRef.current?.status === "ready" ? sessionRef.current.profile.mid : null;
      const isOpen =
        (routeRef.current.chatMid === m.chatMid &&
          (routeRef.current.tab === "chats" || routeRef.current.tab === "friends")) ||
        (routeRef.current.tab === "squares" && routeRef.current.squareChatMid === m.chatMid);
      if (m.chatMid.startsWith("m") || m.chatMid.startsWith("t")) {
        setSquareChats((prev) => {
          if (!prev) return prev;
          const idx = prev.findIndex((c) => c.mid === m.chatMid);
          if (idx < 0) { void loadSquares(); return prev; }
          const next = [...prev];
          const chat = { ...next[idx] };
          chat.lastMessageText = m.text ?? (m.kind === "sticker" ? "スタンプを送信しました" : `[${m.kind}]`);
          chat.lastMessageAt = m.createdAt;
          if (m.fromMid !== me && !isOpen) chat.unreadCount += 1;
          next[idx] = chat;
          return next;
        });
      }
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
      const mid = event.message.chatMid;
      if (mid.startsWith("m") || mid.startsWith("t")) void loadSquares();
      else void loadChats();
    }
  }), [backend, loadChats, loadSquares]);

  const onUiChange = useCallback((next: UiSettings) => {
    setUi(next);
    saveUi(next);
    if (next.locale !== uiRef.current.locale) {
      void setLocale(next.locale).then(() => setLocaleTick((v) => v + 1));
    }
  }, []);

  const onRead = useCallback((chatMid: string) => {
    setChats((prev) => prev?.map((c) => (c.mid === chatMid && c.unreadCount ? { ...c, unreadCount: 0 } : c)) ?? prev);
    setSquareChats((prev) => prev?.map((c) => (c.mid === chatMid && c.unreadCount ? { ...c, unreadCount: 0 } : c)) ?? prev);
  }, []);

  // Extension popup bridge: report unread/login/sync state to the
  // service worker (badge + popup), answer its state queries, and run
  // popup actions (talk/settings/stop/resume/logout/login).
  const unreadRef = useRef(0);
  unreadRef.current = unreadTotal;
  const syncStoppedRef = useRef(false);
  syncStoppedRef.current = syncStopped;
  const applySync = useCallback((stopped: boolean) => {
    setSyncStopped(stopped);
    backend.setSyncEnabled?.(!stopped);
  }, [backend]);

  const onLogout = useCallback(async () => {
    try { await backend.logout(); } catch { /* still drop to login */ }
    setSession({ status: "logged-out" });
    setFriends(null);
    setChats(null);
    setSquares(null);
    setSquareChats(null);
    navigate("#/chats");
  }, [backend]);

  useEffect(() => {
    if (!isExtensionRuntime()) return;
    const chromeLike = (globalThis as {
      chrome?: { runtime?: {
        sendMessage?: (m: unknown) => Promise<unknown>;
        onMessage?: { addListener: (fn: never) => void; removeListener: (fn: never) => void };
      } };
    }).chrome;
    const runtime = chromeLike?.runtime;
    if (!runtime?.sendMessage) return;
    const report = () => {
      void runtime.sendMessage!({
        type: "linejs-app:state",
        unread: unreadRef.current,
        loggedIn: sessionRef.current?.status === "ready",
        syncStopped: syncStoppedRef.current,
      }).catch(() => {});
    };
    report();
    const listener = (
      message: { type?: string; action?: string; hash?: string },
      _sender: unknown,
      sendResponse: (r: unknown) => void,
    ) => {
      if (message?.type === "linejs-app:get-state") {
        sendResponse({
          ok: true,
          state: {
            unread: unreadRef.current,
            loggedIn: sessionRef.current?.status === "ready",
            syncStopped: syncStoppedRef.current,
          },
        });
        return false;
      }
      if (message?.type === "linejs-app:action") {
        const action = message.action;
        if (action === "stop") applySync(true);
        else if (action === "resume") applySync(false);
        else if (action === "logout") void onLogout();
        else if (message.hash) navigate(message.hash);
        else if (action === "settings") navigate("#/settings/basic");
        else navigate("#/chats");
        sendResponse({ ok: true });
        return false;
      }
      return false;
    };
    runtime.onMessage?.addListener(listener as never);
    // Initial: a persisted 停止 from the popup (set while no app tab was
    // open) and a popupAction carried by a freshly opened tab.
    void (async () => {
      try {
        const res = await runtime.sendMessage!({ type: "linejs-app:popup-state" }) as
          { ok?: boolean; state?: { syncStopped?: boolean } } | undefined;
        if (res?.state?.syncStopped) applySync(true);
      } catch { /* ignore */ }
      const action = new URLSearchParams(location.search).get("popupAction");
      if (action) {
        history.replaceState(null, "", location.pathname + location.hash);
        if (action === "logout") void onLogout();
        else if (action === "settings") navigate("#/settings/basic");
        else navigate("#/chats");
      }
    })();
    return () => runtime.onMessage?.removeListener(listener as never);
  }, [applySync, onLogout]);

  useEffect(() => {
    if (!isExtensionRuntime()) return;
    const chromeLike = (globalThis as {
      chrome?: { runtime?: { sendMessage?: (m: unknown) => Promise<unknown> } };
    }).chrome;
    void chromeLike?.runtime?.sendMessage?.({
      type: "linejs-app:state",
      unread: unreadTotal,
      loggedIn: session?.status === "ready",
      syncStopped,
    }).catch(() => {});
  }, [unreadTotal, session, syncStopped]);

  const extOverlay = (
    <>
      <div class="ext-panel-root" ref={panelContainerRef} />
      <div class="ext-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} class="ext-toast">
            <span class="ext-toast-name">{t.extName}</span> {t.text}
          </div>
        ))}
      </div>
      {confirmReq && (
        <PopupShell
          title={confirmReq.title}
          onClose={() => { confirmReq.resolve(false); setConfirmReq(null); }}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel"
                onClick={() => { confirmReq.resolve(false); setConfirmReq(null); }}>
                キャンセル
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm"
                onClick={() => { confirmReq.resolve(true); setConfirmReq(null); }}>
                OK
              </button>
            </>
          )}
        >
          {confirmReq.body && <p class="ext-confirm-body">{confirmReq.body}</p>}
          <p class="muted">拡張機能「{confirmReq.extName}」からの確認です。</p>
        </PopupShell>
      )}
      {liffReq && (
        <PopupShell
          title="LIFFトークンの要求"
          onClose={() => { liffReq.resolve({ approved: false, remember: false }); setLiffReq(null); }}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel"
                onClick={() => { liffReq.resolve({ approved: false, remember: false }); setLiffReq(null); }}>
                拒否
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm"
                onClick={() => { liffReq.resolve({ approved: true, remember: liffRemember }); setLiffReq(null); }}>
                承認して渡す
              </button>
            </>
          )}
        >
          <p>拡張機能「<strong>{liffReq.input.extName}</strong>」がLIFFトークンを要求しています（{liffReq.input.runtimeLabel}）。</p>
          <dl class="profile-meta">
            <dt>liffId</dt><dd class="mono">{liffReq.input.liffId}</dd>
            <dt>スコープ</dt>
            <dd>{liffReq.input.scopes.map((sc) => `${sc}（${LIFF_SCOPE_DESCRIPTIONS[sc] ?? sc}）`).join("、")}</dd>
            <dt>文脈</dt>
            <dd>{liffReq.input.contextMid ? `${liffReq.input.contextKind} ${liffReq.input.contextMid}` : "なし"}</dd>
            <dt>渡す情報</dt>
            <dd>
              accessToken{liffReq.input.scopes.includes("openid") ? "、idToken" : ""}、
              context JSON（type / viewType / userId / トークID等）
              {liffReq.input.includeContextToken ? "、contextToken生文字列" : ""}
              。featureTokenは渡しません。トークンは保存・ログ記録されません。
            </dd>
          </dl>
          <label class="check-row">
            <input type="checkbox" checked={liffRemember} aria-label="次回から確認しない"
              onChange={(e) => setLiffRemember((e.currentTarget as HTMLInputElement).checked)} />
            次回から確認しない（設定 &gt; ログで取り消し可能）
          </label>
        </PopupShell>
      )}
    </>
  );

  if (session === null) {
    return (
      <>
        <main class="boot-page"><Spinner label="セッションを確認中..." /></main>
        {extOverlay}
      </>
    );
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
      extHost={extHost}
    />
  );

  if (!profile) {
    if (route.tab === "settings") {
      return (
        <div class="app-shell" data-theme={ui.theme} data-locale-tick={localeTick}>
          <div class="settings-standalone">
            <button type="button" class="btn btn-ghost" onClick={() => navigate("#/chats")}><Icon name="back" size={16} /> ログインに戻る</button>
            {settingsEl}
          </div>
          {extOverlay}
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
        {extOverlay}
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
  const activeSquare = route.squareMid ? squares?.find((sq) => sq.mid === route.squareMid) : undefined;
  const activeSquareChat = route.squareChatMid
    ? squareChats?.find((c) => c.mid === route.squareChatMid)
    : undefined;
  const chatUnreadTotal = unreadTotal - squareUnreadTotal;
  // Notes highlight the tab they were opened from.
  const activeTab: MainTab =
    route.tab === "notes"
      ? route.noteScope?.kind === "square"
        ? "squares"
        : "chats"
      : route.tab;
  const roomOpen = Boolean(route.chatMid || route.squareChatMid);

  const noteTitle = route.noteScope
    ? route.noteScope.kind === "square"
      ? squareChats?.find((c) => c.mid === route.noteScope!.chatMid)?.name
      : chats?.find((c) => c.mid === route.noteScope!.chatMid)?.name
    : undefined;
  const backFromNotes = () => {
    const scope = route.noteScope;
    if (!scope) { navigate("#/chats"); return; }
    if (scope.kind === "group") { navigate(chatPath("chats", scope.chatMid)); return; }
    const squareChat = squareChats?.find((c) => c.mid === scope.chatMid);
    navigate(squareChat ? squareChatPath(squareChat.squareMid, squareChat.mid) : "#/squares");
  };

  const allTabs: { id: MainTab; label: string; icon: IconName; badge?: number }[] = [
    { id: "friends", label: tt("menu.menubar.view.friend", "友だち"), icon: "friends" },
    { id: "chats", label: tt("menu.menubar.view.chat", "トーク"), icon: "chats", badge: chatUnreadTotal },
    // Square is a linejs-app addition (not in the official extension).
    { id: "squares", label: "Square", icon: "squares", badge: squareUnreadTotal },
    { id: "addFriend", label: tt("menu.menubar.friend.addFriend", "友だち追加"), icon: "addFriend" },
    { id: "settings", label: tt("chat.menu.settings", "設定"), icon: "settings" },
  ];
  // Extension tab-manager: settings can never be hidden.
  const tabs = allTabs.filter((t) => t.id === "settings" || !hiddenTabs.has(t.id));

  return (
    <div class={`app-shell ${roomOpen ? "room-open" : ""}`} data-theme={ui.theme} data-locale-tick={localeTick}>
      <nav class="rail gnb" aria-label="メインナビゲーション">
        <ul class="nav-list">
          {tabs.filter((t) => t.id !== "settings").map((t) => (
            <li key={t.id} class="nav-list-item">
              <button
                type="button"
                class={`rail-tab button-action ${activeTab === t.id ? "active" : ""}`}
                data-tooltip={t.label}
                aria-label={t.badge ? `${t.label}（未読${t.badge}件）` : t.label}
                aria-current={activeTab === t.id ? "page" : undefined}
                onClick={() => navigate(`#/${t.id}`)}
              >
                <span class="rail-icon icon" aria-hidden="true"><Icon name={t.icon} size={24} /></span>
                <span class="rail-label">{t.label}</span>
                {t.badge ? <UnreadBadge count={t.badge} /> : null}
              </button>
            </li>
          ))}
        </ul>
        {(extHost?.customTabs() ?? []).length > 0 && (
          <ul class="nav-list nav-custom-list" aria-label="拡張タブ">
            {(extHost?.customTabs() ?? []).map((t) => (
              <li key={`${t.extId}:${t.tabId}`} class="nav-list-item">
                <button
                  type="button"
                  class="rail-tab rail-custom-tab button-action"
                  data-tooltip={t.label}
                  aria-label={`${t.label}（拡張機能 ${t.extName}）${t.badge ? `、未読${t.badge}件` : ""}`}
                  onClick={() => extHost?.clickTab(t.extId, t.tabId)}
                >
                  <span class="rail-icon icon" aria-hidden="true">
                    <CustomTabIcon iconUrl={t.iconUrl} label={t.label} />
                  </span>
                  <span class="rail-label">{t.label}</span>
                  {t.badge ? <UnreadBadge count={t.badge} /> : null}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div class="rail-spacer" />
        <ul class="nav-bottom-list">
          {tabs.filter((t) => t.id === "settings").map((t) => (
            <li key={t.id} class="nav-list-item">
              <button
                type="button"
                class={`rail-tab button-action ${activeTab === t.id ? "active" : ""}`}
                data-tooltip={t.label}
                aria-label={t.label}
                aria-current={activeTab === t.id ? "page" : undefined}
                onClick={() => navigate(`#/${t.id}`)}
              >
                <span class="rail-icon icon" aria-hidden="true"><Icon name={t.icon} size={24} /></span>
                <span class="rail-label">{t.label}</span>
              </button>
            </li>
          ))}
          <li class="nav-list-item rail-profile-item">
            <button
              type="button"
              class="rail-profile button-action"
              data-tooltip={profile.displayName}
              data-mid={profile.mid}
              aria-label={`${profile.displayName}のプロフィール`}
              onClick={() => setOwnProfileOpen(true)}
            >
              {profile.pictureUrl
                ? <img class="avatar thumbnail" src={profile.pictureUrl} alt="" width={36} height={36} referrerPolicy="no-referrer" />
                : <span class="avatar avatar-fallback thumbnail" style={{ width: 36, height: 36 }} aria-hidden="true">{profile.displayName.charAt(0)}</span>}
              <span class="rail-label">{profile.displayName}</span>
            </button>
          </li>
        </ul>
      </nav>
      {ownProfileOpen && (
        <ProfileModal
          user={{ ...profile, isSelf: true }}
          onClose={() => setOwnProfileOpen(false)}
          extHost={extHost}
        />
      )}

      <div class="main-area">
        {!connected && <div class="connection-banner" role="alert">接続が切れています。再接続を待っています…</div>}
        {route.tab === "settings" ? settingsEl : route.tab === "notes" && route.noteScope ? (
          <NotesPage
            key={`${route.noteScope.kind}:${route.noteScope.chatMid}:${route.noteView}:${route.notePostId ?? ""}`}
            backend={backend}
            scope={route.noteScope}
            view={route.noteView ?? "list"}
            postId={route.notePostId}
            profile={profile}
            title={noteTitle}
            onBack={backFromNotes}
          />
        ) : (
          <div class="split">
            {route.tab === "friends" && (
              <FriendsList profile={profile} friends={friends} error={friendsError} activeMid={route.chatMid} onRetry={() => void loadFriends()} onOpenChat={openChat("friends")} extHost={extHost} nameOverrides={nameOverrides} />
            )}
            {route.tab === "chats" && (
              <ChatsList chats={chats} error={chatsError} activeMid={route.chatMid} onRetry={() => void loadChats()} onOpenChat={openChat("chats")} extHost={extHost} />
            )}
            {route.tab === "squares" && (
              <SquaresList
                squares={squares}
                squareChats={squareChats}
                error={squaresError}
                squareMid={route.squareMid}
                activeChatMid={route.squareChatMid}
                onRetry={() => void loadSquares()}
                extHost={extHost}
              />
            )}
            {route.tab === "addFriend" && <AddFriend />}
            {route.tab === "squares" && route.squareChatMid ? (
              activeSquareChat ? (
                <SquareRoom
                  key={route.squareChatMid}
                  backend={backend}
                  square={activeSquare ?? squares?.find((sq) => sq.mid === activeSquareChat.squareMid)}
                  squareChat={activeSquareChat}
                  profile={profile}
                  friends={friends ?? []}
                  ui={ui}
                  conn={conn}
                  incoming={incoming}
                  onBack={() => navigate(route.squareMid ? `#/squares/${encodeURIComponent(route.squareMid)}` : "#/squares")}
                  onRead={onRead}
                  extHost={extHost}
                  extTick={extTick}
                  nameOverrides={nameOverrides}
                />
              ) : (
                <div class="room-placeholder">
                  {squaresError || (squareChats && !activeSquareChat)
                    ? "Squareチャットが見つかりません"
                    : <Spinner />}
                </div>
              )
            ) : route.chatMid ? (
              <TalkRoom
                key={route.chatMid}
                backend={backend}
                chatMid={route.chatMid}
                chat={activeChat}
                profile={profile}
                friends={friends ?? []}
                onOpenNotes={
                  activeChat?.type === "group" || route.chatMid.startsWith("c")
                    ? () => navigate(notesPath({ kind: "group", chatMid: route.chatMid! }))
                    : undefined
                }
                ui={ui}
                conn={conn}
                incoming={incoming}
                onBack={() => navigate(`#/${route.tab === "friends" ? "friends" : "chats"}`)}
                onRead={onRead}
                extHost={extHost}
                extTick={extTick}
                nameOverrides={nameOverrides}
              />
            ) : (
              route.tab !== "addFriend" && (
                <div class="room-placeholder">
                  {route.tab === "squares"
                    ? route.squareMid
                      ? "Squareチャットを選んでください"
                      : "Squareを選んでください"
                    : tt("buddylist.chooseFriend.empty.desc", "トークを始めよう!")}
                </div>
              )
            )}
          </div>
        )}
      </div>
      {extOverlay}
      {liffLaunch && profile && (
        <LiffOverlay
          key={liffLaunch.seq}
          backend={backend}
          launch={liffLaunch.launch}
          chatMid={liffLaunch.chatMid}
          onClose={() => setLiffLaunch(null)}
        />
      )}
    </div>
  );
}
