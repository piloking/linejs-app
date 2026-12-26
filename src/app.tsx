import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  compareChatsByUnread,
  compareSquareChats,
  updateChatWithMessage,
  type ChatDto,
  type ConnectionSettings,
  type LineBackend,
  type SessionState,
  type SquareChatDto,
  type SquareDto,
  type UserDto,
} from "./backend/types";
import { loadSettings, loadUi, saveUi, type UiSettings } from "./state/settings";
import { loadLocalMutedChats, toggleLocalMutedChat, useLocalMutedChats } from "./state/local-mute";
import { setLocale } from "./i18n";
import { albumsPath, chatPath, navigate, notesPath, squareChatPath, squarePath, useRoute, type MainTab } from "./ui/router";
import { Login } from "./ui/Login";
import { AddFriend, ChatsList, FriendsList } from "./ui/Lists";
import { Icon, type IconName } from "./ui/icons";
import { TalkRoom, type IncomingEvent } from "./ui/TalkRoom";
import { SquareRoom, SquaresList } from "./ui/Square";
import { SquareCreatePage } from "./ui/SquareCreate";
import { SquareCoverPage } from "./ui/SquareCover";
import { NotesPage } from "./ui/Notes";
import { AlbumsPage } from "./ui/Albums";
import { Settings } from "./ui/Settings";
import { ProfileEditDialog } from "./ui/ProfileEdit";
import { LiffOverlay } from "./ui/Liff";
import { OPEN_INVITE_EVENT, OPEN_LIFF_EVENT, setUriHookRunner, type InviteLaunch, type LiffLaunch } from "./ui/links";
import { GroupJoinByTicketDialog } from "./ui/GroupAdmin";
import { JoinSquareByTicketDialog } from "./ui/SquareAdmin";
import {
  PopupShell,
  ProfileModal,
  Spinner,
  UnreadBadge,
  setProfileAddFriendHandler,
  setProfileChatOpener,
  setProfileCoverFetcher,
  setProfileRefreshHandler,
  type ProfileModalUser,
} from "./ui/components";
import { errText, tt } from "./ui/format";
import {
  ExtensionHost,
  HOST_KV_ID,
  type ExtensionThemeData,
  type LiffApprovalInput,
  type ThemePackage,
} from "./extensions/host";
import {
  THEME_IMAGE_SLOTS,
  convertThemeZip,
  sliceVariablesForSlots,
  slotCssVars,
  type ThemeImageSlot,
} from "./theme/convert";
import type { ThemeIconSet, ThemeIconSlot } from "./extensions/types";
import {
  DEFAULT_FONT_STACK,
  THEME_FONT_FAMILY,
  themeFontCssFormat,
  type ThemeFont,
} from "./theme/font";
import { LIFF_SCOPE_DESCRIPTIONS } from "./extensions/liff";
import { isExtensionRuntime, runtimeLabel } from "./state/runtime";
import { appFetch } from "./fetch-router";
import { logEvent } from "./debug/log";
import { createExtensionStore, type ExtensionStore } from "./extensions/store";
import { createBrowserTransportFactory, setPanelVisible } from "./extensions/runtime";
import { BUNDLED_EXTENSIONS } from "./extensions/bundled";
import { badgeUnreadTotal, notificationTitle, unreadSourceOf, unreadTitle } from "./ui/unread";

/** Nav icon: extension-supplied image (ui.setIcons) or the builtin SVG. */
function NavIcon({ icon, custom, active }: { icon: IconName; custom?: { off: string; on?: string }; active: boolean }) {
  const [broken, setBroken] = useState(false);
  const src = custom ? (active && custom.on ? custom.on : custom.off) : undefined;
  if (!src || broken) return <Icon name={icon} size={24} />;
  return <img class="rail-icon-img" src={src} alt="" width={24} height={24} onError={() => setBroken(true)} />;
}

function CustomTabIcon({ iconUrl, label }: { iconUrl?: string; label: string }) {
  const [broken, setBroken] = useState(false);
  if (!iconUrl || broken) {
    return <span class="custom-tab-icon-fallback" aria-hidden="true">{label.charAt(0)}</span>;
  }
  return (
    <img class="custom-tab-icon" src={iconUrl} alt="" width={24} height={24}
      referrerPolicy="no-referrer" onError={() => setBroken(true)} />
  );
}

/**
 * ライト（標準）/ ダーク（ブラック）は本体所有・書き換え不能。
 * 起動時に両方を github.io キャッシュ（base64入りJS）から取得し、
 * 本体領域（拡張kvとは別の名前空間）にZIPを保持する。取得失敗時は
 * 保持済みZIP、無ければ内蔵CSS配色で表示し次回起動で再試行する。
 */
const BUILTIN_THEMES = [
  { mode: "light", id: "basic", url: "https://piloking.github.io/linejs-app/theme-basic.js" },
  { mode: "dark", id: "black", url: "https://piloking.github.io/linejs-app/theme-black.js" },
] as const;

async function loadBuiltinTheme(
  store: ExtensionStore,
  builtin: (typeof BUILTIN_THEMES)[number],
): Promise<ThemePackage | null> {
  const kvKey = `__builtinTheme:${builtin.id}`;
  try {
    const res = await appFetch(builtin.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const match = /"zipBase64":"([A-Za-z0-9+/=]+)"/.exec(text);
    if (!match) throw new Error("zipBase64 not found in theme cache");
    const binary = atob(match[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const converted = await convertThemeZip(bytes);
    await store.kvSet(HOST_KV_ID, kvKey,
      new Blob([bytes as BlobPart], { type: "application/zip" })).catch(() => {});
    return {
      variables: converted.variables,
      images: converted.images,
      ...(converted.name ? { name: converted.name } : {}),
    };
  } catch (e) {
    logEvent("warn", "theme",
      `builtin theme ${builtin.id} fetch failed: ${e instanceof Error ? e.message : String(e)}`);
    try {
      const saved = await store.kvGet(HOST_KV_ID, kvKey);
      if (saved instanceof Blob) {
        const converted = await convertThemeZip(
          new Uint8Array(await saved.arrayBuffer()));
        return {
          variables: converted.variables,
          images: converted.images,
          ...(converted.name ? { name: converted.name } : {}),
        };
      }
    } catch { /* fall through to builtin CSS */ }
    return null;
  }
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
  const [themeIcons, setThemeIcons] = useState<ThemeIconSet>({});
  const [ownProfileOpen, setOwnProfileOpen] = useState(false);
  // Extension-requested profile popup (friends.profilePopup): one
  // app-level ProfileModal, replaced by a later call. seq remounts
  // it per open so cover/refresh effects rerun for the same mid.
  const [profilePopup, setProfilePopup] =
    useState<{ user: UserDto; seq: number } | null>(null);
  const [customTabsOpen, setCustomTabsOpen] = useState(false);
  const [profileEditOpen, setProfileEditOpen] = useState(false);
  const [liffLaunch, setLiffLaunch] = useState<{ launch: LiffLaunch; chatMid?: string; seq: number; autoIssue?: boolean } | null>(null);
  const [inviteLaunch, setInviteLaunch] = useState<{ launch: InviteLaunch; seq: number } | null>(null);
  const [nameOverrides, setNameOverrides] = useState<Map<string, string>>(new Map());
  const panelContainerRef = useRef<HTMLDivElement>(null);
  // ライト（標準）/ ダーク（ブラック）: 本体所有・書き換え不能。
  const builtinThemeRef = useRef<Partial<Record<"light" | "dark", ThemePackage>>>({});
  // 拡張着せ替えデータ（本体保持の単一データ、hostが操作を受ける）。
  const extensionThemeRef = useRef<ExtensionThemeData | null>(null);
  const applyThemeRef = useRef<(() => void) | null>(null);
  const themeImageUrlBySlotRef = useRef(
    new Map<ThemeImageSlot, { blob: Blob; url: string }>(),
  );
  // 拡張着せ替えフォントの @font-face（拡張表示中のみ存在する）。
  const themeFontRef = useRef<{ font: ThemeFont; url: string } | null>(null);
  const themeFontStyleRef = useRef<HTMLStyleElement | null>(null);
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
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const friendsRef = useRef(friends);
  friendsRef.current = friends;
  const squaresRef = useRef(squares);
  squaresRef.current = squares;
  const squareChatsRef = useRef(squareChats);
  squareChatsRef.current = squareChats;

  // Profile modal "トーク" button (shared component, incl. TalkRoom's
  // sender/member profiles): resolve to the existing 1:1 chat when
  // one is known, otherwise open the not-yet-created 1:1 room for the
  // user mid (the chat is created on first send, as with the friends
  // list). Self goes to Keepメモ (the chat with oneself).
  useEffect(() => {
    const opener = (user: ProfileModalUser) => {
      const me = sessionRef.current?.status === "ready"
        ? sessionRef.current.profile.mid
        : null;
      if (user.isSelf || (me && user.mid === me)) {
        navigate(chatPath("chats", me ?? user.mid));
        return;
      }
      const known = chatsRef.current ?? [];
      const friend = friendsRef.current?.find((f) => f.mid === user.mid);
      const existing =
        known.find((c) => c.type === "user" && c.mid === user.mid) ??
        (friend
          ? known.find((c) => c.type === "user" && c.name === friend.displayName)
          : undefined) ??
        known.find((c) => c.type === "user" && c.name === user.displayName);
      navigate(chatPath("chats", existing?.mid ?? user.mid));
    };
    setProfileChatOpener(opener);
    return () => setProfileChatOpener(null);
  }, []);

  // Profile opened: TTL-expired contact refreshes in the background.
  useEffect(() => {
    setProfileRefreshHandler((mid) => backend.refreshContactOnOpen?.(mid));
    return () => setProfileRefreshHandler(null);
  }, [backend]);

  // Profile opened: cover (背景画像) fetched for the modal background
  // (backend 24h TTL cache; null keeps the icon backdrop).
  useEffect(() => {
    setProfileCoverFetcher(
      (mid) => backend.getUserCover?.(mid) ?? Promise.resolve(null),
    );
    return () => setProfileCoverFetcher(null);
  }, [backend]);

  // LIFF links (message/Flex) dispatch OPEN_LIFF_EVENT; one LIFF at a
  // time, a new launch replaces the current overlay.
  useEffect(() => {
    const onOpenLiff = (e: Event) => {
      const launch = (e as CustomEvent<LiffLaunch>).detail;
      if (!launch?.liffId) return;
      setLiffLaunch({
        launch,
        // Context fixed at click time (route inference) wins; only
        // launches without one fall back to the current route.
        chatMid: launch.context
          ? launch.context.squareChatMid ?? launch.context.chatMid
          : routeRef.current.chatMid ?? routeRef.current.squareChatMid,
        seq: Date.now(),
        // LINE-provided LIFF (API-resolved): no confirm popup.
        autoIssue: launch.trusted === true,
      });
    };
    window.addEventListener(OPEN_LIFF_EVENT, onOpenLiff);
    return () => window.removeEventListener(OPEN_LIFF_EVENT, onOpenLiff);
  }, []);

  // Invitation links (ti/g group, ti/g2 open chat) from paste/QR/
  // message links dispatch OPEN_INVITE_EVENT; the confirmation
  // dialog previews and joins only on 参加する.
  useEffect(() => {
    const onOpenInvite = (e: Event) => {
      const launch = (e as CustomEvent<InviteLaunch>).detail;
      if (!launch?.ticket) return;
      setInviteLaunch({ launch, seq: Date.now() });
    };
    window.addEventListener(OPEN_INVITE_EVENT, onOpenInvite);
    return () => window.removeEventListener(OPEN_INVITE_EVENT, onOpenInvite);
  }, []);

  const profile = session?.status === "ready" ? session.profile : null;
  // Talk and Square （オープンチャット) unread are tracked and shown
  // separately everywhere (tab badges, title, extension badge/popup,
  // notifications); never summed into one displayed number.
  // Local notification-off + server-muted chats never count toward
  // badges/title/popup (their row unread still shows in the list).
  const localMuted = useLocalMutedChats();
  const talkUnreadTotal = useMemo(
    () => badgeUnreadTotal(chats ?? [], localMuted),
    [chats, localMuted],
  );
  const squareUnreadTotal = useMemo(
    () => badgeUnreadTotal(squareChats ?? [], localMuted),
    [squareChats, localMuted],
  );

  // Theme + title (unread breakdown).
  useEffect(() => {
    document.documentElement.dataset.theme = ui.theme;
    // モード切替＝対応する着せ替えパッケージへの切替。
    applyThemeRef.current?.();
  }, [ui.theme]);
  useEffect(() => {
    document.title = unreadTitle(talkUnreadTotal, squareUnreadTotal);
  }, [talkUnreadTotal, squareUnreadTotal]);

  // Extension host: created once per backend. Panel iframes live in a
  // container appended to document.body, OUTSIDE the Preact tree: the
  // boot (session restoring) / login / settings / main branches have
  // different root elements, so a container inside the tree is
  // unmounted and remounted on every branch change — destroying every
  // guest iframe while the host still thinks they are running and
  // ready. That was "リロード後、拡張機能が応答せず手動再起動が必要":
  // when host.start() won the race against session restore, guests
  // were created in the boot tree and killed by the ready transition.
  useEffect(() => {
    const panelContainer = document.createElement("div");
    panelContainer.className = "ext-panel-root";
    document.body.append(panelContainer);
    panelContainerRef.current = panelContainer;
    const showToast = (text: string, extName: string) => {
      const id = ++toastSeqRef.current;
      setToasts((prev) => [...prev.slice(-4), { id, text, extName }]);
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
    };
    // 表示は設定だけで決まる:
    //   light:     内蔵CSS ＜ ライト（標準）
    //   dark:      内蔵CSS（dark上書き含む）＜ ダーク（ブラック）
    //   extension: 内蔵CSS ＜ ライト（標準） ＜ 拡張着せ替えデータ
    // 拡張データに無い変数・画像・アイコンはライト（標準）のもので埋まる
    // （部分フォールバック）。拡張がデータを操作しても light/dark
    // 表示中は変わらず、extension 表示中のみ即時反映される。
    // 画像は --img-<slot> に blob: URL を入れ、存在するスロット一覧を
    // documentElement の data-line-theme-images（空白区切り）に出す
    // （CSS側は [data-line-theme-images~="bubble-own"] 等で判定できる）。
    const applyTheme = () => {
      const rootEl = document.documentElement;
      const mode = uiRef.current.theme;
      const layers: ThemePackage[] = [];
      if (mode === "dark") {
        if (builtinThemeRef.current.dark) layers.push(builtinThemeRef.current.dark);
      } else {
        if (builtinThemeRef.current.light) layers.push(builtinThemeRef.current.light);
        if (mode === "extension" && extensionThemeRef.current) {
          layers.push(extensionThemeRef.current);
        }
      }
      const packageImages = new Map<ThemeImageSlot, Blob>();
      const merged: Record<string, string> = {};
      for (const pkg of layers) {
        Object.assign(merged, pkg.variables);
        for (const [slot, blob] of Object.entries(pkg.images)) {
          if (blob) packageImages.set(slot as ThemeImageSlot, blob);
        }
      }
      // slice/width/border-width/padding は画像を供給した層の値を使う（ライト
      // 標準の9-patchマーカー実測値を、拡張が差し替えた画像へ
      // 流用しない。供給層に値が無ければ slice/width は割合近似で
      // 埋め、padding は消してCSS既定へ落とす）。
      const genericSlice = sliceVariablesForSlots(packageImages.keys());
      for (const slot of packageImages.keys()) {
        const provider = [...layers].reverse()
          .find((pkg) => pkg.images[slot]);
        for (const suffix of ["slice", "width", "border-width", "padding"] as const) {
          const key = `--${slot}-${suffix}`;
          const value = provider?.variables[key] ?? genericSlice[key];
          if (value) merged[key] = value;
          else delete merged[key];
        }
      }
      if (mode === "extension" && extensionThemeRef.current) {
        Object.assign(merged, extensionThemeRef.current.cssVariables);
      }
      // フォント: 拡張着せ替え表示中のみ @font-face を登録し
      // --font-family を差し替える（setTheme の --font-family より
      // フォント要素が優先）。ライト/ダークでは @font-face 自体を
      // 外すので、既定フォントへ完全に戻る。
      const themeFont = mode === "extension"
        ? extensionThemeRef.current?.font
        : undefined;
      if (themeFont) {
        merged["--font-family"] = `"${THEME_FONT_FAMILY}", ${DEFAULT_FONT_STACK}`;
        if (themeFontRef.current?.font.blob !== themeFont.blob) {
          if (themeFontRef.current) URL.revokeObjectURL(themeFontRef.current.url);
          const url = URL.createObjectURL(themeFont.blob);
          themeFontRef.current = { font: themeFont, url };
          const style = themeFontStyleRef.current
            ?? document.createElement("style");
          style.dataset.lineThemeFont = themeFont.format;
          style.textContent =
            `@font-face { font-family: "${THEME_FONT_FAMILY}"; ` +
            `src: url("${url}") format("${themeFontCssFormat(themeFont.format)}"); ` +
            `font-display: swap; }`;
          if (!style.isConnected) document.head.append(style);
          themeFontStyleRef.current = style;
        }
        rootEl.dataset.lineThemeFont = themeFont.format;
      } else {
        if (themeFontRef.current) {
          URL.revokeObjectURL(themeFontRef.current.url);
          themeFontRef.current = null;
        }
        themeFontStyleRef.current?.remove();
        themeFontStyleRef.current = null;
        delete rootEl.dataset.lineThemeFont;
      }
      setThemeIcons(mode === "extension"
        ? extensionThemeRef.current?.icons ?? {}
        : {});
      for (const key of appliedThemeKeysRef.current) {
        if (!(key in merged)) rootEl.style.removeProperty(key);
      }
      for (const [key, value] of Object.entries(merged)) rootEl.style.setProperty(key, value);
      appliedThemeKeysRef.current = new Set(Object.keys(merged));
      for (const slot of THEME_IMAGE_SLOTS) {
        const blob = packageImages.get(slot);
        const current = themeImageUrlBySlotRef.current.get(slot);
        if (blob && current?.blob === blob) continue;
        if (current) {
          URL.revokeObjectURL(current.url);
          themeImageUrlBySlotRef.current.delete(slot);
          for (const cssVar of slotCssVars(slot)) rootEl.style.removeProperty(cssVar);
        }
        if (blob) {
          const url = URL.createObjectURL(blob);
          themeImageUrlBySlotRef.current.set(slot, { blob, url });
          for (const cssVar of slotCssVars(slot)) {
            rootEl.style.setProperty(cssVar, `url("${url}")`);
          }
        }
      }
      const activeSlots = THEME_IMAGE_SLOTS.filter((slot) => packageImages.has(slot));
      if (activeSlots.length) {
        // nav-addFriend はケバブ表記も併記し、どちらの ~= 判定でも当たるようにする。
        const tokens = activeSlots.flatMap((slot) =>
          slot === "nav-addFriend"
            ? [slot, "nav-add-friend"]
            : slot === "nav-addFriend-selected"
              ? [slot, "nav-add-friend-selected"]
              : [slot]);
        rootEl.dataset.lineThemeImages = tokens.join(" ");
        // styles.css / icons.tsx 側の判定用（icons の走査でも同じ値が入る）。
        rootEl.dataset.themeImages = tokens.join(" ");
      } else {
        delete rootEl.dataset.lineThemeImages;
        delete rootEl.dataset.themeImages;
      }
    };
    applyThemeRef.current = applyTheme;
    const extStore = createExtensionStore();
    // ライト（標準）/ダーク（ブラック）は起動時に両方取得する（切替を即時にするため）。
    void Promise.all(BUILTIN_THEMES.map(async (builtin) => {
      const pkg = await loadBuiltinTheme(extStore, builtin);
      if (pkg) {
        builtinThemeRef.current[builtin.mode] = pkg;
        applyTheme();
      }
    }));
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
      runtimeLabel: runtimeLabel(),
      store: extStore,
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
      }, {
        // MV3 extension pages block srcdoc inline scripts / blob
        // Workers; route extension documents via the sandbox page.
        sandboxUrl: (() => {
          const runtime = (globalThis as {
            chrome?: { runtime?: { id?: string; getURL?: (p: string) => string } };
          }).chrome?.runtime;
          if (!runtime?.getURL || !runtime.id) return undefined;
          return runtime.getURL("ext-sandbox.html");
        })(),
      }),
      ui: {
        toast: showToast,
        confirm: (input, extName) =>
          new Promise<boolean>((resolve) => setConfirmReq({ ...input, extName, resolve })),
        confirmLiff: (input) =>
          new Promise((resolve) => { setLiffRemember(false); setLiffReq({ input, resolve }); }),
        openExternal: (url) => { window.open(url, "_blank", "noopener,noreferrer"); },
        // lineext.liff.open: host overlay display (panel-nested
        // iframe would inherit the opaque-origin sandbox and the
        // LIFF page JS would die on storage access).
        openLiff: ({ liffId, contextMid }) => setLiffLaunch({
          launch: { liffId },
          chatMid: contextMid,
          seq: Date.now(),
          autoIssue: true,
        }),
        // lineext.friends.profilePopup: the profile is already
        // fetched by the host; show it over any open panel (the
        // panel stays mounted underneath, input intact).
        openProfile: (user) =>
          setProfilePopup((prev) => ({ user, seq: (prev?.seq ?? 0) + 1 })),
        openPanel: (extId) => setPanelVisible(panelContainerRef.current, extId),
        closePanel: () => setPanelVisible(panelContainerRef.current, null),
        applyExtensionTheme: (data) => {
          extensionThemeRef.current = data;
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
          const raw = new Blob([bytes], { type: mime });
          // Chrome's ClipboardItem only accepts image/png on write
          // (gif/jpeg/webp throw "Type ... not supported on write"), and
          // it strictly decodes the PNG (APNG / odd PNGs can fail with
          // "Failed to read or decode ClipboardItemData"). Normalize
          // everything except GIF through canvas to a plain PNG; GIF is
          // attempted as-is so callers (sticker-gif) can fall back to
          // PNG themselves instead of silently copying a still frame.
          if (mime !== "image/gif") {
            try {
              const bitmap = await createImageBitmap(raw);
              try {
                const canvas = document.createElement("canvas");
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const ctx = canvas.getContext("2d");
                if (!ctx) throw new Error("canvas 2d context unavailable");
                ctx.drawImage(bitmap, 0, 0);
                const png = await new Promise<Blob | null>((resolve) =>
                  canvas.toBlob(resolve, "image/png"));
                if (!png) throw new Error("canvas PNG encode failed");
                await navigator.clipboard.write([
                  new ClipboardItem({ "image/png": png }),
                ]);
                return;
              } finally {
                bitmap.close();
              }
            } catch {
              // Fall through to the raw write: another browser may accept
              // the original bytes/type, and its error is the one the
              // caller should surface in a toast.
            }
          }
          await navigator.clipboard.write([
            new ClipboardItem({ [mime]: raw }),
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
    // beforeOpenUri hooks (uri.hook) intercept line:// / liff:// /
    // line.me/R/ / liff.line.me link clicks in handleLink.
    setUriHookRunner({
      hasUriHooks: () => host.hasUriHooks(),
      beforeOpenUri: (uri, kind, context) => {
        // #/squares/m... carries no squareMid; resolve it from the
        // loaded Square chat list so poll API headers can use it.
        const enriched = context?.squareChatMid && !context.squareMid
          ? {
              ...context,
              squareMid: squareChatsRef.current
                ?.find((c) => c.mid === context.squareChatMid)?.squareMid,
            }
          : context;
        return host.beforeOpenUri(uri, kind, enriched);
      },
    });
    (window as unknown as { __lineextHost?: ExtensionHost }).__lineextHost = host;
    const unsubscribe = host.subscribe(() => setExtTick((v) => v + 1));
    // Each step is isolated: a bundled-update failure must not skip
    // restoreUiState, and failures surface as toasts, not only console.
    void (async () => {
      try {
        await host.start();
      } catch (e) {
        console.error("[lineext] host start failed", e);
        logEvent("error", "ext", `host start failed: ${e instanceof Error ? e.message : String(e)}`);
        showToast(`拡張機能を起動できませんでした: ${e instanceof Error ? e.message : String(e)}`, "拡張機能");
        return;
      }
      try {
        await host.updateBundled(BUNDLED_EXTENSIONS);
      } catch (e) {
        console.error("[lineext] updateBundled failed", e);
        logEvent("error", "ext", `updateBundled failed: ${e instanceof Error ? e.message : String(e)}`);
        showToast(`同梱拡張機能の更新に失敗しました: ${e instanceof Error ? e.message : String(e)}`, "拡張機能");
      }
      try {
        await host.restoreUiState();
      } catch (e) {
        console.error("[lineext] restoreUiState failed", e);
        logEvent("error", "ext", `restoreUiState failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    })();
    return () => {
      unsubscribe();
      setUriHookRunner(null);
      host.dispose();
      // テーマ変数・画像blob URL・data属性を残さない。
      const rootEl = document.documentElement;
      for (const key of appliedThemeKeysRef.current) rootEl.style.removeProperty(key);
      appliedThemeKeysRef.current = new Set();
      for (const [slot, entry] of themeImageUrlBySlotRef.current) {
        URL.revokeObjectURL(entry.url);
        for (const cssVar of slotCssVars(slot)) rootEl.style.removeProperty(cssVar);
      }
      themeImageUrlBySlotRef.current.clear();
      if (themeFontRef.current) URL.revokeObjectURL(themeFontRef.current.url);
      themeFontRef.current = null;
      themeFontStyleRef.current?.remove();
      themeFontStyleRef.current = null;
      delete rootEl.dataset.lineThemeFont;
      builtinThemeRef.current = {};
      extensionThemeRef.current = null;
      applyThemeRef.current = null;
      delete rootEl.dataset.lineThemeImages;
      delete rootEl.dataset.themeImages;
      panelContainer.remove();
      if (panelContainerRef.current === panelContainer) panelContainerRef.current = null;
      setExtHost(null);
    };
  }, [backend]);

  // Session ready = UI tree settled: revive any enabled extension that
  // failed to start during boot/login (disabled ones stay stopped).
  useEffect(() => {
    if (session?.status === "ready") extHost?.ensureRunning();
  }, [extHost, session?.status]);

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

  // Profile modal 友だち追加 (every non-friend u… profile, incl.
  // TalkRoom members / profile popup): add, then reload friends.
  // Search/ticket provenance rides the AddFriend screen's own
  // onAddFriend prop instead of this handler.
  useEffect(() => {
    setProfileAddFriendHandler(async (user) => {
      if (!backend.addFriend) {
        throw new Error("このビルドでは友だち追加は未対応です");
      }
      await backend.addFriend(user.mid);
      await loadFriends();
    });
    return () => setProfileAddFriendHandler(null);
  }, [backend, loadFriends]);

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

  // A Square chat route whose chat is not in the loaded list yet
  // (just created/joined, sync still landing): reload the list a
  // few times instead of sticking on "見つかりません".
  const squareChatRetryRef = useRef<{ mid: string; tries: number }>({ mid: "", tries: 0 });
  useEffect(() => {
    const mid = route.squareChatMid;
    if (!mid || !squareChats || squareChats.some((c) => c.mid === mid)) return;
    if (squareChatRetryRef.current.mid !== mid) {
      squareChatRetryRef.current = { mid, tries: 0 };
    }
    if (squareChatRetryRef.current.tries >= 5) return;
    squareChatRetryRef.current.tries++;
    const timer = setTimeout(() => void loadSquares(), 1200);
    return () => clearTimeout(timer);
  }, [route.squareChatMid, squareChats, loadSquares]);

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

  const lastMessageEventAtRef = useRef(new Map<string, number>());
  const listReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listReloadSquareRef = useRef(false);
  // Coalesce list reloads from chat-updated / message-updated bursts.
  const scheduleListReload = useCallback((chatMid: string) => {
    if (chatMid.startsWith("m") || chatMid.startsWith("t")) listReloadSquareRef.current = true;
    if (listReloadTimerRef.current) return;
    listReloadTimerRef.current = setTimeout(() => {
      listReloadTimerRef.current = null;
      const square = listReloadSquareRef.current;
      listReloadSquareRef.current = false;
      void loadChats();
      if (square) void loadSquares();
    }, 1500);
  }, [loadChats, loadSquares]);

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
      // A message event for the same chat just updated the list
      // differentially below; reloading the whole list (getMessageBoxes
      // etc.) on every message is wasteful. Other chat-updated causes
      // (read receipts, member changes, unsend) still reload, coalesced.
      const lastMsgAt = lastMessageEventAtRef.current.get(event.chatMid) ?? 0;
      if (Date.now() - lastMsgAt < 2000) return;
      scheduleListReload(event.chatMid);
      return;
    }
    if (event.type === "message") {
      const m = event.message;
      lastMessageEventAtRef.current.set(m.chatMid, Date.now());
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
          // Replace the held last-message object with the event's
          // message object, then re-sort descending by it.
          const chat = { ...updateChatWithMessage(next[idx], m) };
          if (m.fromMid !== me && !isOpen) chat.unreadCount += 1;
          next[idx] = chat;
          next.sort(compareSquareChats);
          return next;
        });
      }
      setChats((prev) => {
        if (!prev) return prev;
        const idx = prev.findIndex((c) => c.mid === m.chatMid);
        if (idx < 0) { void loadChats(); return prev; }
        const next = [...prev];
        const chat = { ...updateChatWithMessage(next[idx], m) };
        if (m.fromMid !== me && !isOpen) chat.unreadCount += 1;
        next[idx] = chat;
        // Canonical descending order (pinned/mentioned/unread, then
        // the held message object's createdTime/id); the list UI
        // re-sorts per its mode from the same objects.
        next.sort(compareChatsByUnread);
        return next;
      });
      const notifyChat = m.chatMid.startsWith("m") || m.chatMid.startsWith("t")
        ? squareChatsRef.current?.find((c) => c.mid === m.chatMid)
        : chatsRef.current?.find((c) => c.mid === m.chatMid);
      if (
        uiRef.current.notifications && m.fromMid !== me && !isOpen && document.hidden
        && !notifyChat?.muted && !loadLocalMutedChats().has(m.chatMid)
        && "Notification" in window && Notification.permission === "granted"
      ) {
        const source = unreadSourceOf(m.chatMid);
        const squareChat = source === "square"
          ? squareChatsRef.current?.find((c) => c.mid === m.chatMid)
          : undefined;
        const chatName = source === "square"
          ? squareChat?.name
          : chatsRef.current?.find((c) => c.mid === m.chatMid)?.name;
        const squareName = squareChat
          ? squaresRef.current?.find((sq) => sq.mid === squareChat.squareMid)?.name
          : undefined;
        try {
          new Notification(notificationTitle(source, chatName, squareName), {
            body: m.text ?? "新しいメッセージ",
            // One notification per chat; Talk/Square never collapse
            // into each other.
            tag: `linejs:${source}:${m.chatMid}`,
          });
        } catch { /* ignore */ }
      }
    }
    if (event.type === "message-updated") {
      scheduleListReload(event.message.chatMid);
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

  // Right-click menu "既読にする": mark read up to the latest message
  // (through extension hooks when a host is running, like TalkRoom).
  const markChatReadFromList = useCallback(async (chatMid: string, square: boolean) => {
    const page = square
      ? await backend.listSquareMessages(chatMid)
      : await backend.listMessages(chatMid);
    const last = page.messages[page.messages.length - 1];
    if (!last) throw new Error("メッセージがありません");
    if (extHost) await extHost.markRead(chatMid, last.id);
    else await backend.markRead(chatMid, last.id);
    onRead(chatMid);
  }, [backend, extHost, onRead]);

  // Extension popup bridge: report unread/login/sync state to the
  // service worker (badge + popup), answer its state queries, and run
  // popup actions (talk/settings/stop/resume/logout/login).
  const unreadRef = useRef({ talk: 0, square: 0 });
  unreadRef.current = { talk: talkUnreadTotal, square: squareUnreadTotal };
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
        unreadTalk: unreadRef.current.talk,
        unreadSquare: unreadRef.current.square,
        // Legacy total for older workers/popups; not displayed alone.
        unread: unreadRef.current.talk + unreadRef.current.square,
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
            unreadTalk: unreadRef.current.talk,
            unreadSquare: unreadRef.current.square,
            unread: unreadRef.current.talk + unreadRef.current.square,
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
        else if (action === "square") navigate("#/squares");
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
      unreadTalk: talkUnreadTotal,
      unreadSquare: squareUnreadTotal,
      unread: talkUnreadTotal + squareUnreadTotal,
      loggedIn: session?.status === "ready",
      syncStopped,
    }).catch(() => {});
  }, [talkUnreadTotal, squareUnreadTotal, session, syncStopped]);

  // Panel iframes are NOT here: their container lives on document.body
  // (see the host effect) so branch changes cannot destroy them.
  const extOverlay = (
    <>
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
                
                {tt("common.btn.cancel", "キャンセル")}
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
          title={liffReq.input.purpose === "open" ? "LIFFページの表示" : "LIFFトークンの要求"}
          onClose={() => { liffReq.resolve({ approved: false, remember: false }); setLiffReq(null); }}
          footer={(
            <>
              <button type="button" class="btn btn-outline ext-touch-btn button-cancel"
                onClick={() => { liffReq.resolve({ approved: false, remember: false }); setLiffReq(null); }}>
                
                {tt("desktop.chat.warning.btn.decline", "拒否")}
              </button>
              <button type="button" class="btn btn-primary ext-touch-btn button-confirm"
                onClick={() => { liffReq.resolve({ approved: true, remember: liffRemember }); setLiffReq(null); }}>
                {liffReq.input.purpose === "open" ? "承認して表示" : "承認して渡す"}
              </button>
            </>
          )}
        >
          <p>拡張機能「<strong>{liffReq.input.extName}</strong>」が{liffReq.input.purpose === "open" ? "LIFFページの表示" : "LIFFトークン"}を要求しています（{liffReq.input.runtimeLabel}）。</p>
          <dl class="profile-meta">
            <dt>liffId</dt><dd class="mono">{liffReq.input.liffId}</dd>
            <dt>スコープ</dt>
            <dd>{liffReq.input.scopes.map((sc) => `${sc}（${LIFF_SCOPE_DESCRIPTIONS[sc] ?? sc}）`).join("、")}</dd>
            <dt>文脈</dt>
            <dd>{liffReq.input.contextMid ? `${liffReq.input.contextKind} ${liffReq.input.contextMid}` : tt("square.create.default.category", "なし")}</dd>
            {liffReq.input.purpose === "open" ? (
              <>
                <dt>表示方法</dt>
                <dd>
                  本体側オーバーレイで表示します。トークンは拡張機能に渡しません。
                  トークンは保存・ログ記録されません。
                </dd>
              </>
            ) : (
              <>
                <dt>渡す情報</dt>
                <dd>
                  accessToken{liffReq.input.scopes.includes("openid") ? "、idToken" : ""}、
                  context JSON（type / viewType / userId / トークID等）
                  {liffReq.input.includeContextToken ? "、contextToken生文字列" : ""}
                  。featureTokenは渡しません。トークンは保存・ログ記録されません。
                </dd>
              </>
            )}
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
      onProfileUpdated={(next) =>
        setSession((prev) =>
          prev?.status === "ready" ? { status: "ready", profile: next } : prev)}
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
  // Notes highlight the tab they were opened from.
  const activeTab: MainTab =
    route.tab === "notes"
      ? route.noteScope?.kind === "square"
        ? "squares"
        : "chats"
      : route.tab === "albums"
        ? "chats"
        : route.tab;
  const roomOpen = Boolean(route.chatMid || route.squareChatMid);

  const noteTitle = route.noteScope
    ? route.noteScope.kind === "square"
      ? squares?.find((sq) => sq.mid === (route.noteScope as { squareMid: string }).squareMid)?.name
        ?? squareChats?.find((c) => c.mid === route.noteScope!.chatMid)?.name
      : chats?.find((c) => c.mid === route.noteScope!.chatMid)?.name
    : undefined;
  const albumTitle = route.albumChatMid
    ? chats?.find((c) => c.mid === route.albumChatMid)?.name
    : undefined;
  const backFromAlbums = () => {
    if (!route.albumChatMid) { navigate("#/chats"); return; }
    navigate(chatPath("chats", route.albumChatMid));
  };
  const backFromNotes = () => {
    const scope = route.noteScope;
    if (!scope) { navigate("#/chats"); return; }
    if (scope.kind === "group") { navigate(chatPath("chats", scope.chatMid)); return; }
    // No return chat context (note opened from squareMid+postId
    // alone): back to the Square itself.
    if (scope.chatMid === scope.squareMid) { navigate(squarePath(scope.squareMid)); return; }
    navigate(squareChatPath(scope.squareMid, scope.chatMid));
  };

  const allTabs: { id: MainTab; label: string; icon: IconName; badge?: number }[] = [
    { id: "friends", label: tt("menu.menubar.view.friend", "友だち"), icon: "friends" },
    { id: "chats", label: tt("menu.menubar.view.chat", "トーク"), icon: "chats", badge: talkUnreadTotal },
    // Square is a linejs-app addition (not in the official extension).
    { id: "squares", label: tt("menu.menubar.view.openchat", "オープンチャット"), icon: "squares", badge: squareUnreadTotal },
    { id: "addFriend", label: tt("menu.menubar.friend.addFriend", "友だち追加"), icon: "addFriend" },
    { id: "settings", label: tt("chat.menu.settings", "設定"), icon: "settings" },
  ];
  // Extension tab-manager: settings can never be hidden.
  const tabs = allTabs.filter((t) => t.id === "settings" || !hiddenTabs.has(t.id));
  const customTabs = extHost?.customTabs() ?? [];
  const customTabsBadge = customTabs.reduce((sum, t) => sum + (t.badge || 0), 0);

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
                <span class="rail-icon icon" aria-hidden="true"><NavIcon icon={t.icon} custom={themeIcons[t.id as ThemeIconSlot]} active={activeTab === t.id} /></span>
                <span class="rail-label">{t.label}</span>
                {t.badge ? <UnreadBadge count={t.badge} /> : null}
              </button>
            </li>
          ))}
        </ul>
        {customTabs.length > 0 && (
          <ul class="nav-list nav-custom-list" aria-label="拡張タブ">
            {customTabs.map((t) => (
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
        {customTabs.length > 0 && (
          <ul class="nav-list nav-more-list">
            <li class="nav-list-item">
              <button
                type="button"
                class={`rail-tab rail-more-tab button-action ${customTabsOpen ? "active" : ""}`}
                aria-label={customTabsBadge ? `拡張タブ（未読${customTabsBadge}件）` : "拡張タブ"}
                aria-haspopup="menu"
                aria-expanded={customTabsOpen}
                onClick={() => setCustomTabsOpen((open) => !open)}
              >
                <span class="rail-icon icon" aria-hidden="true"><Icon name="more" size={24} /></span>
                <span class="rail-label">拡張</span>
                {customTabsBadge ? <UnreadBadge count={customTabsBadge} /> : null}
              </button>
            </li>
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
                <span class="rail-icon icon" aria-hidden="true"><NavIcon icon={t.icon} custom={themeIcons[t.id as ThemeIconSlot]} active={activeTab === t.id} /></span>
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
      {customTabsOpen && customTabs.length > 0 && (
        <>
          <div class="menu-backdrop nav-custom-backdrop" onClick={() => setCustomTabsOpen(false)} />
          <ul class="nav-custom-menu" role="menu" aria-label="拡張タブ">
            {customTabs.map((t) => (
              <li key={`${t.extId}:${t.tabId}`}>
                <button
                  type="button"
                  role="menuitem"
                  class="nav-custom-menu-item button-action"
                  aria-label={`${t.label}（拡張機能 ${t.extName}）${t.badge ? `、未読${t.badge}件` : ""}`}
                  onClick={() => {
                    setCustomTabsOpen(false);
                    extHost?.clickTab(t.extId, t.tabId);
                  }}
                >
                  <span class="rail-icon icon" aria-hidden="true">
                    <CustomTabIcon iconUrl={t.iconUrl} label={t.label} />
                  </span>
                  <span class="nav-custom-menu-label">{t.label}</span>
                  {t.badge ? <UnreadBadge count={t.badge} /> : null}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {ownProfileOpen && (
        <ProfileModal
          user={{ ...profile, isSelf: true }}
          onClose={() => setOwnProfileOpen(false)}
          extHost={extHost}
          onEditProfile={() => setProfileEditOpen(true)}
        />
      )}
      {profilePopup && (
        <ProfileModal
          key={profilePopup.seq}
          user={{
            ...profilePopup.user,
            displayName: nameOverrides.get(profilePopup.user.mid)
              ?? profilePopup.user.displayName,
          }}
          onClose={() => setProfilePopup(null)}
          extHost={extHost}
          // Own u… profile only, matching the own-profile modal;
          // an own p… member profile gets no edit button.
          onEditProfile={profilePopup.user.mid === profile.mid
            ? () => setProfileEditOpen(true)
            : undefined}
        />
      )}
      {profileEditOpen && (
        <ProfileEditDialog
          backend={backend}
          profile={profile}
          onClose={() => setProfileEditOpen(false)}
          onUpdated={(next) =>
            setSession((prev) =>
              prev?.status === "ready" ? { status: "ready", profile: next } : prev)}
        />
      )}

      <div class="main-area">
        {!connected && <div class="connection-banner" role="alert">接続が切れています。再接続を待っています…</div>}
        {route.tab === "settings" ? settingsEl : route.tab === "albums" && route.albumChatMid ? (
          <AlbumsPage
            key={`${route.albumChatMid}:${route.albumView}:${route.albumId ?? ""}`}
            backend={backend}
            chatMid={route.albumChatMid}
            view={route.albumView ?? "list"}
            albumId={route.albumId}
            profile={profile}
            title={albumTitle}
            obsEnabled={conn.obsMode !== "disabled"}
            nameOf={(mid) => friends?.find((f) => f.mid === mid)?.displayName ?? mid}
            onBack={backFromAlbums}
          />
        ) : route.tab === "notes" && route.noteScope ? (
          <NotesPage
            key={`${route.noteScope.kind}:${route.noteScope.kind === "square" ? route.noteScope.squareMid : route.noteScope.chatMid}:${route.noteView}:${route.notePostId ?? ""}`}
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
              <ChatsList chats={chats} error={chatsError} activeMid={route.chatMid} onRetry={() => void loadChats()} onOpenChat={openChat("chats")}
                onMarkReadChat={(c) => markChatReadFromList(c.mid, false)}
                onOpenNotes={(c) => navigate(notesPath({ kind: "group", chatMid: c.mid }))}
                squareUnreadCount={squareUnreadTotal}
                squareChats={squareChats}
                onOpenSquareChat={(c) => navigate(squareChatPath(c.squareMid, c.mid))}
                onMarkReadSquareChat={(c) => markChatReadFromList(c.mid, true)}
                onTogglePinChat={async (c) => {
                  await backend.setChatPinned?.(c.mid, !c.pinned);
                  await loadChats();
                }}
                onTogglePinSquareChat={async (c) => {
                  await backend.setSquareChatPinned?.(c.mid, !c.pinned);
                  await loadSquares();
                }}
                localMutedMids={localMuted}
                onToggleLocalMute={(mid) => { toggleLocalMutedChat(mid); }}
                extHost={extHost} />
            )}
            {route.tab === "squares" && (
              <SquaresList
                backend={backend}
                profile={profile}
                squares={squares}
                squareChats={squareChats}
                error={squaresError}
                squareMid={route.squareMid}
                activeChatMid={route.squareChatMid}
                onRetry={() => void loadSquares()}
                onMarkReadChat={(c) => markChatReadFromList(c.mid, true)}
                onTogglePinChat={async (c) => {
                  await backend.setSquareChatPinned?.(c.mid, !c.pinned);
                  await loadSquares();
                }}
                localMutedMids={localMuted}
                onToggleLocalMute={(mid) => { toggleLocalMutedChat(mid); }}
                extHost={extHost}
              />
            )}
            {route.tab === "addFriend" && (
              <AddFriend backend={backend} onFriendAdded={() => void loadFriends()} />
            )}
            {route.tab === "squares" && route.squareView === "cover" &&
            route.squareCoverTicket && profile ? (
              <SquareCoverPage
                key={route.squareCoverTicket}
                backend={backend}
                profile={profile}
                ticket={route.squareCoverTicket}
                onJoined={() => void loadSquares()}
              />
            ) : route.tab === "squares" && route.squareView === "create" && profile ? (
              <SquareCreatePage
                backend={backend}
                profile={profile}
                octid={route.squareCreateOctid}
                onCreated={() => void loadSquares()}
              />
            ) : route.tab === "squares" && route.squareChatMid ? (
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
                  focusMessageId={route.focusMessageId}
                />
              ) : (
                <div class="room-placeholder">
                  {squaresError || (squareChats && !activeSquareChat)
                    ? "オープンチャットのチャットが見つかりません"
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
                onOpenAlbums={
                  activeChat?.type !== "room"
                    ? () => navigate(albumsPath(route.chatMid!))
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
                focusMessageId={route.focusMessageId}
              />
            ) : (
              route.tab !== "addFriend" && (
                <div class="room-placeholder">
                  {route.tab === "squares"
                    ? route.squareMid
                      ? "オープンチャットのチャットを選んでください"
                      : "オープンチャットを選んでください"
                    : tt("buddylist.chooseFriend.empty.desc", "トークを始めよう!")}
                </div>
              )
            )}
          </div>
        )}
      </div>
      {extOverlay}
      {inviteLaunch && profile && inviteLaunch.launch.inviteKind === "group" && (
        <GroupJoinByTicketDialog
          key={inviteLaunch.seq}
          backend={backend}
          ticket={inviteLaunch.launch.ticket}
          onClose={() => setInviteLaunch(null)}
          onJoined={(chatMid) => {
            setInviteLaunch(null);
            navigate(chatPath("chats", chatMid));
          }}
        />
      )}
      {inviteLaunch && profile && inviteLaunch.launch.inviteKind === "square" && (
        <JoinSquareByTicketDialog
          key={inviteLaunch.seq}
          backend={backend}
          profile={profile}
          initialTicket={inviteLaunch.launch.ticket}
          onClose={() => setInviteLaunch(null)}
          onJoined={() => {
            setInviteLaunch(null);
            navigate("#/squares");
          }}
        />
      )}
      {liffLaunch && profile && (
        <LiffOverlay
          key={liffLaunch.seq}
          backend={backend}
          launch={liffLaunch.launch}
          chatMid={liffLaunch.chatMid}
          autoIssue={liffLaunch.autoIssue}
          onClose={() => setLiffLaunch(null)}
          onNotice={(text) => {
            const id = ++toastSeqRef.current;
            setToasts((prev) => [...prev.slice(-4), { id, text, extName: "LIFF" }]);
            setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
          }}
        />
      )}
    </div>
  );
}
