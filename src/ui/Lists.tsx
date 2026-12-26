import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  applyChatSort,
  chatLastMessageAt,
  chatLastMessageText,
  type AddFriendProvenance,
  type ChatDto,
  type ChatSortMode,
  type LineBackend,
  type ProfileDto,
  type SquareChatDto,
  type UserDto,
} from "../backend/types";
import { useVirtualList } from "./virtual";
import { Icon } from "./icons";
import type { ExtensionHost } from "../extensions/host";
import { toLineChat, toLineContact } from "../extensions/normalize";
import { Avatar, EmptyState, ErrorBox, ListNotice, ProfileModal, RowContextMenu, SearchBox, Spinner, UnreadBadge, searchPlaceholder, type ContextMenuItem, type ProfileModalUser } from "./components";
import { formatListTime, tt } from "./format";
import { handleLink, normalizePastedLineLink, OPEN_ADD_FRIEND_EVENT, PENDING_LINE_ID_KEY } from "./links";
import { MyQrCard } from "./MyQr";

interface FriendsProps {
  profile: ProfileDto;
  friends: UserDto[] | null;
  error: string;
  activeMid?: string;
  onRetry: () => void;
  onOpenChat: (mid: string) => void;
  extHost?: ExtensionHost | null;
  nameOverrides?: Map<string, string>;
}

export function FriendsList({ profile, friends, error, activeMid, onRetry, onOpenChat, extHost, nameOverrides }: FriendsProps) {
  const [query, setQuery] = useState("");
  const [profileUser, setProfileUser] = useState<ProfileModalUser | null>(null);
  const [menu, setMenu] = useState<{ title: string; x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [notice, setNotice] = useState("");
  const extItems = (
    location: "friendMenu" | "userMenu",
    user: UserDto,
  ): ContextMenuItem[] => {
    const buttons = extHost?.buttonsFor(location) ?? [];
    if (!buttons.length) return [];
    return [
      { separator: true },
      ...buttons.map((b): ContextMenuItem => ({
        label: b.label,
        title: b.extName,
        onClick: () => extHost?.clickButton(b.extId, b.buttonId, {
          location, userMid: user.mid,
          user: toLineContact(user), target: { kind: "user", data: toLineContact(user) },
        }),
      })),
    ];
  };
  const openFriendMenu = (e: MouseEvent, f: UserDto) => {
    e.preventDefault();
    const name = nameOverrides?.get(f.mid) ?? f.displayName;
    setMenu({
      title: name, x: e.clientX, y: e.clientY,
      items: [
        { label: tt("buddy.btn.chat", "トークを開く"), onClick: () => onOpenChat(f.mid) },
        { label: "プロフィール表示", onClick: () => setProfileUser({ ...f, displayName: name }) },
        ...extItems("friendMenu", f),
      ],
    });
  };
  const openSelfMenu = (e: MouseEvent) => {
    e.preventDefault();
    const self: UserDto = { ...profile, isFriend: false };
    setMenu({
      title: profile.displayName, x: e.clientX, y: e.clientY,
      items: [
        { label: tt("Keep.info.from.keepmemo", "Keepメモ"), onClick: () => onOpenChat(profile.mid) },
        { label: "プロフィール表示", onClick: () => setProfileUser({ ...profile, isSelf: true }) },
        ...extItems("userMenu", self),
      ],
    });
  };
  const filtered = useMemo(() => {
    if (!friends) return [];
    const q = query.trim().toLowerCase();
    const list = q
      ? friends.filter((f) => f.displayName.toLowerCase().includes(q) || (f.statusMessage ?? "").toLowerCase().includes(q))
      : friends;
    return [...list].sort((a, b) => a.displayName.localeCompare(b.displayName, "ja"));
  }, [friends, query]);
  const friendKeys = useMemo(() => filtered.map((f) => f.mid), [filtered]);
  const estimateFriend = useCallback(() => 72, []);
  const virtual = useVirtualList({ keys: friendKeys, estimateHeight: estimateFriend, anchorPrepend: false });

  return (
    <section class="list-pane" aria-label={tt("menu.menubar.view.friend", "友だち")}>
      <header class="list-header"><h1>{tt("menu.menubar.view.friend", "友だち")}</h1></header>
      <ListNotice text={notice} onClose={() => setNotice("")} />
      <SearchBox value={query} onInput={setQuery} placeholder={tt("desktop.friendssearch.title.friendssearch", "友だち検索")} />
      <button type="button" class={`list-row profile-row friendlist-item ${activeMid === profile.mid ? "active" : ""}`}
        data-mid={profile.mid} aria-label={`${profile.displayName}のプロフィール`}
        onClick={() => setProfileUser({ ...profile, isSelf: true })}
        onContextMenu={openSelfMenu}>
        <Avatar name={profile.displayName} pictureUrl={profile.pictureUrl} size={52} mid={profile.mid} />
        <span class="list-row-main info">
          <span class="list-row-name name-box"><strong>{profile.displayName}</strong></span>
          {profile.statusMessage && <span class="list-row-sub description"><span class="list-row-preview">{profile.statusMessage}</span></span>}
        </span>
      </button>
      <div class="list-section-label category-wrap">
        <span class="category-title">{tt("menu.menubar.view.friend", "友だち")}</span>
        {friends && <span class="category-count count">{friends.length}</span>}
      </div>
      <div class="list-scroll" ref={virtual.scrollRef}>
        {error && <ErrorBox message={error} onRetry={onRetry} />}
        {!friends && !error && <Spinner />}
        {friends && filtered.length === 0 && <EmptyState text={query ? tt("chat.msg.search.result.noResult", "検索結果がありません") : "友だちがいません"} />}
        <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
          <div class="virtual-window" style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}>
        {filtered.slice(virtual.range.start, virtual.range.end).map((f) => (
          <div key={f.mid} ref={virtual.measureRef(f.mid)} data-mid={f.mid} class={`list-row friendlist-item item ${activeMid === f.mid ? "active" : ""}`}
            onContextMenu={(e: MouseEvent) => openFriendMenu(e, f)}>
            <button type="button" class="list-row-button button-friendlist-item" aria-label={`${nameOverrides?.get(f.mid) ?? f.displayName}のプロフィール`}
              onClick={() => setProfileUser({ ...f, displayName: nameOverrides?.get(f.mid) ?? f.displayName })}>
              <Avatar name={f.displayName} pictureUrl={f.pictureUrl} size={48} mid={f.mid} />
              <span class="list-row-main info">
                <span class="list-row-name name-box">
                  <strong>{nameOverrides?.get(f.mid) ?? f.displayName}</strong>
                </span>
                {f.statusMessage && <span class="list-row-sub description"><span class="list-row-preview">{f.statusMessage}</span></span>}
              </span>
            </button>
            <button type="button" class="btn btn-small btn-outline" onClick={() => onOpenChat(f.mid)}>
              {tt("buddy.btn.chat", "トーク")}
            </button>
          </div>
        ))}
          </div>
        </div>
      </div>
      {menu && <RowContextMenu {...menu} onClose={() => setMenu(null)} />}
      {profileUser && (
        <ProfileModal user={profileUser} onClose={() => setProfileUser(null)} onOpenChat={onOpenChat} extHost={extHost} />
      )}
    </section>
  );
}

interface ChatsProps {
  chats: ChatDto[] | null;
  error: string;
  activeMid?: string;
  onRetry: () => void;
  onOpenChat: (mid: string) => void;
  /** Mark the chat read up to its latest message (right-click menu). */
  onMarkReadChat?: (chat: ChatDto) => Promise<void>;
  /** Open group notes (right-click menu, group chats only). */
  onOpenNotes?: (chat: ChatDto) => void;
  extHost?: ExtensionHost | null;
  /**
   * Mids of official-account (PROMOTION_BOT) 1:1 chats. ChatDto carries
   * no official flag (the raw Contact.type is dropped by the DTO layer),
   * so the caller/backend must supply the set; without it the
   * 公式アカウント tab matches nothing and 友だち includes official chats.
   */
  officialMids?: ReadonlySet<string>;
  /** Total open-chat (Square) unread count, for the tab's unread dot. */
  squareUnreadCount?: number;
  /**
   * Open chats (m… SquareChats) for the オープンチャット category: listed
   * in the same row form as talk chats, not the Square (s…) list.
   */
  squareChats?: SquareChatDto[] | null;
  /** Open an open-chat room from the オープンチャット category. */
  onOpenSquareChat?: (chat: SquareChatDto) => void;
  /** Mark an open chat read (right-click menu in the category). */
  onMarkReadSquareChat?: (chat: SquareChatDto) => Promise<void>;
  /** Pin/unpin a talk chat (right-click menu, server favorite). */
  onTogglePinChat?: (chat: ChatDto) => Promise<void>;
  /** Pin/unpin an open chat (right-click menu, local pin). */
  onTogglePinSquareChat?: (chat: SquareChatDto) => Promise<void>;
  /** Local notification-off mids (this device only). */
  localMutedMids?: ReadonlySet<string>;
  onToggleLocalMute?: (mid: string) => void;
}

/** Chat-list category tabs (desktop.chatfolder.tab.*). */
export type ChatCategory = "all" | "friends" | "groups" | "official" | "openchats";

const CHAT_CATEGORY_KEY = "linejs-app:chatCategory";
export function loadChatCategory(): ChatCategory {
  try {
    const v = localStorage.getItem(CHAT_CATEGORY_KEY);
    if (v === "all" || v === "friends" || v === "groups" || v === "official" || v === "openchats") return v;
  } catch { /* ignore */ }
  return "all";
}

/**
 * Category membership. 友だち is every 1:1 chat that is not an official
 * account — including Keepメモ (the self chat is type "user"), so it stays
 * reachable outside すべて. オープンチャット (m… SquareChats) are not in
 * `chats`; that category lists `squareChats` instead, so nothing here
 * matches it.
 */
export function chatInCategory(
  chat: ChatDto,
  category: ChatCategory,
  officialMids?: ReadonlySet<string>,
): boolean {
  switch (category) {
    case "all": return true;
    case "friends": return chat.type === "user" && !chat.isOfficial && !officialMids?.has(chat.mid);
    case "groups": return chat.type === "group" || chat.type === "room";
    case "official": return chat.type === "user" && (!!chat.isOfficial || !!officialMids?.has(chat.mid));
    case "openchats": return false;
  }
}

/** Whether the category tab shows the green unread dot. */
export function categoryHasUnread(
  chats: ChatDto[] | null,
  category: ChatCategory,
  officialMids?: ReadonlySet<string>,
  squareUnreadCount?: number,
): boolean {
  if (category === "openchats") return (squareUnreadCount ?? 0) > 0;
  return !!chats?.some((c) => c.unreadCount > 0 && chatInCategory(c, category, officialMids));
}

const SORT_MODE_KEY = "linejs-app:chatSortMode";
export function loadChatSortMode(): ChatSortMode {
  try {
    const v = localStorage.getItem(SORT_MODE_KEY);
    if (v === "unread" || v === "recent" || v === "unreadOnly") return v;
  } catch { /* ignore */ }
  return "unread";
}

export function ChatsList({ chats, error, activeMid, onRetry, onOpenChat, onMarkReadChat, onOpenNotes, extHost, officialMids, squareUnreadCount, squareChats, onOpenSquareChat, onMarkReadSquareChat, onTogglePinChat, onTogglePinSquareChat, localMutedMids, onToggleLocalMute }: ChatsProps) {
  const [menu, setMenu] = useState<{ title: string; x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [notice, setNotice] = useState("");
  const openChatMenu = (e: MouseEvent, c: ChatDto) => {
    e.preventDefault();
    const extButtons = extHost?.buttonsFor("chatListItem") ?? [];
    setMenu({
      title: c.name, x: e.clientX, y: e.clientY,
      items: [
        { label: tt("keep.label.open", "開く"), onClick: () => onOpenChat(c.mid) },
        ...(onTogglePinChat ? [{
          label: c.pinned ? "ピン留め解除" : tt("keep.label.pin", "ピン留め"),
          onClick: () => {
            void onTogglePinChat(c).catch((err: unknown) => setNotice(
              `ピン留めを変更できませんでした: ${err instanceof Error ? err.message : String(err)}`));
          },
        } as ContextMenuItem] : []),
        ...(onToggleLocalMute ? [{
          label: localMutedMids?.has(c.mid)
            ? "この端末の通知オフ解除" : "この端末で通知オフ",
          title: "この端末の通知・バッジにのみ反映します（サーバー設定は変更しません）",
          onClick: () => {
            onToggleLocalMute(c.mid);
            setNotice(localMutedMids?.has(c.mid)
              ? `「${c.name}」のこの端末の通知オフを解除しました`
              : `「${c.name}」をこの端末で通知オフにしました。この端末の通知・バッジにのみ反映します（サーバー設定は変更しません）`);
          },
        } as ContextMenuItem] : []),
        ...(c.unreadCount > 0 && onMarkReadChat ? [{
          label: "既読にする",
          onClick: () => {
            void onMarkReadChat(c)
              .then(() => setNotice(`「${c.name}」を既読にしました`))
              .catch((err: unknown) => setNotice(
                `既読にできませんでした: ${err instanceof Error ? err.message : String(err)}`));
          },
        } as ContextMenuItem] : []),
        ...(c.type === "group" && onOpenNotes ? [{
          label: tt("setting.shortcut.open.note", "ノートを開く"),
          onClick: () => onOpenNotes(c),
        } as ContextMenuItem] : []),
        ...(extButtons.length ? [
          { separator: true } as ContextMenuItem,
          ...extButtons.map((b): ContextMenuItem => ({
            label: b.label,
            title: b.extName,
            onClick: () => extHost?.clickButton(b.extId, b.buttonId, {
              location: "chatListItem", chatMid: c.mid,
              chat: toLineChat(c),
              target: { kind: c.type === "group" ? "group" : "chat", data: toLineChat(c) },
            }),
          })),
        ] : []),
      ],
    });
  };
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<ChatSortMode>(() => loadChatSortMode());
  const changeSort = (mode: ChatSortMode) => {
    setSortMode(mode);
    try { localStorage.setItem(SORT_MODE_KEY, mode); } catch { /* ignore */ }
  };
  const [category, setCategory] = useState<ChatCategory>(() => loadChatCategory());
  const changeCategory = (next: ChatCategory) => {
    setCategory(next);
    try { localStorage.setItem(CHAT_CATEGORY_KEY, next); } catch { /* ignore */ }
  };
  // Open-chat category rows: SquareChats in talk-row form. The original
  // DTO is kept alongside for open/mark-read.
  const squareByMid = useMemo(
    () => new Map((squareChats ?? []).map((c) => [c.mid, c] as const)),
    [squareChats],
  );
  const filtered = useMemo(() => {
    if (category === "openchats") {
      const rows: ChatDto[] = (squareChats ?? []).map((c) => ({
        mid: c.mid, type: "group", name: c.name, pictureUrl: c.pictureUrl,
        memberCount: c.memberCount, unreadCount: c.unreadCount,
        lastMessage: c.lastMessage, lastMessageText: c.lastMessageText,
        lastMessageAt: c.lastMessageAt, pinned: c.pinned, muted: c.muted,
        mentioned: c.mentioned,
      }));
      const q = query.trim().normalize("NFKC").toLowerCase();
      const list = q
        ? rows.filter((c) =>
            c.name.normalize("NFKC").toLowerCase().includes(q)
            || chatLastMessageText(c).normalize("NFKC").toLowerCase().includes(q))
        : rows;
      return applyChatSort(list, sortMode);
    }
    if (!chats) return [];
    const inCategory = chats.filter((c) => chatInCategory(c, category, officialMids));
    // Name / last-message preview substring, case/width-insensitive.
    const q = query.trim().normalize("NFKC").toLowerCase();
    const list = q
      ? inCategory.filter((c) =>
          c.name.normalize("NFKC").toLowerCase().includes(q)
          || chatLastMessageText(c).normalize("NFKC").toLowerCase().includes(q))
      : inCategory;
    return applyChatSort(list, sortMode);
  }, [chats, squareChats, query, sortMode, category, officialMids]);
  const chatKeys = useMemo(() => filtered.map((c) => c.mid), [filtered]);
  const estimateChat = useCallback(() => 76, []);
  const virtual = useVirtualList({ keys: chatKeys, estimateHeight: estimateChat, anchorPrepend: false });

  return (
    <section class="list-pane" aria-label={tt("menu.menubar.view.chat", "トーク")}>
      <header class="list-header"><h1>{tt("menu.menubar.view.chat", "トーク")}</h1></header>
      <ListNotice text={notice} onClose={() => setNotice("")} />
      <SearchBox value={query} onInput={setQuery} placeholder={tt("chatlist.search.hint.chatList", "トークルーム検索")} />
      <div class="chat-category-tabs" role="tablist" aria-label="カテゴリ">
        {([
          ["all", tt("desktop.chatfolder.tab.all", "すべて")],
          ["friends", tt("desktop.chatfolder.tab.friends", "友だち")],
          ["groups", tt("desktop.chatfolder.tab.groups", "グループ")],
          ["official", tt("desktop.chatfolder.tab.officialaccounts", "公式アカウント")],
          ["openchats", tt("desktop.chatfolder.tab.openchats", "オープンチャット")],
        ] as [ChatCategory, string][]).map(([cat, label]) => {
          const hasUnread = categoryHasUnread(
            chats?.filter((c) => !c.muted && !localMutedMids?.has(c.mid)) ?? null,
            cat, officialMids, squareUnreadCount);
          return (
            <button key={cat} type="button" role="tab" data-category={cat}
              aria-selected={category === cat}
              aria-label={hasUnread ? `${label}（未読あり）` : label}
              class={category === cat ? "active" : ""} onClick={() => changeCategory(cat)}>
              {label}
              {hasUnread && <span class="category-unread-dot" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      <div class="sort-switch" role="tablist" aria-label="並び順">
        {([
          ["unread", "未読順"],
          ["recent", tt("square.main.mylist.sortbyupdate", "最終更新順")],
          ["unreadOnly", "未読のみ"],
        ] as [ChatSortMode, string][]).map(([mode, label]) => (
          <button key={mode} type="button" role="tab" aria-selected={sortMode === mode}
            class={sortMode === mode ? "active" : ""} onClick={() => changeSort(mode)}>{label}</button>
        ))}
      </div>
      <div class="list-scroll" ref={virtual.scrollRef}>
        {error && <ErrorBox message={error} onRetry={onRetry} />}
        {category === "openchats"
          ? (!squareChats && !error && <Spinner />)
          : (!chats && !error && <Spinner />)}
        {(category === "openchats" ? !!squareChats : !!chats) && filtered.length === 0 && <EmptyState text={query ? tt("chat.msg.search.result.noResult", "検索結果がありません") : sortMode === "unreadOnly" ? "未読のトークはありません" : category === "friends" ? "友だちとのトークはありません" : category === "groups" ? "グループのトークはありません" : category === "official" ? "公式アカウントのトークはありません" : category === "openchats" ? "オープンチャットのトークはありません" : "トークがありません"} />}
        <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
          <div class="virtual-window" style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}>
        {filtered.slice(virtual.range.start, virtual.range.end).map((c) => (
          <div key={c.mid} ref={virtual.measureRef(c.mid)} class="virtual-item chat-row-wrap">
          <button type="button" data-mid={c.mid}
            class={`list-row list-row-button chat-row chatlist-item ${activeMid === c.mid ? "active" : ""}`}
            aria-label={`${c.name}${c.unreadCount ? `、未読${c.unreadCount}件` : ""}${c.muted ? "、通知オフ" : ""}${c.mentioned ? "、メンションあり" : ""}`}
            onClick={() => {
              if (category === "openchats") {
                const sc = squareByMid.get(c.mid);
                if (sc) onOpenSquareChat?.(sc);
              } else onOpenChat(c.mid);
            }}
            onContextMenu={(e: MouseEvent) => {
              if (category !== "openchats") { openChatMenu(e, c); return; }
              e.preventDefault();
              const sc = squareByMid.get(c.mid);
              if (!sc) return;
              setMenu({
                title: sc.name, x: e.clientX, y: e.clientY,
                items: [
                  { label: tt("keep.label.open", "開く"), onClick: () => onOpenSquareChat?.(sc) },
                  ...(onTogglePinSquareChat ? [{
                    label: sc.pinned ? "ピン留め解除" : tt("keep.label.pin", "ピン留め"),
                    onClick: () => {
                      void onTogglePinSquareChat(sc).catch((err: unknown) => setNotice(
                        `ピン留めを変更できませんでした: ${err instanceof Error ? err.message : String(err)}`));
                    },
                  } as ContextMenuItem] : []),
                  ...(onToggleLocalMute ? [{
                    label: localMutedMids?.has(sc.mid)
                      ? "この端末の通知オフ解除" : "この端末で通知オフ",
                    title: "この端末の通知・バッジにのみ反映します（サーバー設定は変更しません）",
                    onClick: () => {
                      onToggleLocalMute(sc.mid);
                      setNotice(localMutedMids?.has(sc.mid)
                        ? `「${sc.name}」のこの端末の通知オフを解除しました`
                        : `「${sc.name}」をこの端末で通知オフにしました。この端末の通知・バッジにのみ反映します（サーバー設定は変更しません）`);
                    },
                  } as ContextMenuItem] : []),
                  ...(sc.unreadCount > 0 && onMarkReadSquareChat ? [{
                    label: "既読にする",
                    onClick: () => {
                      void onMarkReadSquareChat(sc)
                        .then(() => setNotice(`「${sc.name}」を既読にしました`))
                        .catch((err: unknown) => setNotice(
                          `既読にできませんでした: ${err instanceof Error ? err.message : String(err)}`));
                    },
                  } as ContextMenuItem] : []),
                ],
              });
            }}>
            <Avatar name={c.name} pictureUrl={c.pictureUrl} size={48} mid={c.mid} />
            <span class="list-row-main info">
              <span class="list-row-name title-box">
                {c.pinned && <span class="pin-mark" role="img" aria-label={tt("keep.label.pin", "ピン留め")} title={tt("keep.label.pin", "ピン留め")}><Icon name="pin" size={14} /></span>}
                <strong>{c.name}</strong>
                {c.memberCount != null && c.type !== "user" && <span class="member-count">{c.memberCount}</span>}
                {c.muted && <span class="mute-mark icon-mute" role="img" aria-label={tt("menu.toast.allNotification.on", "通知オフ")} title={tt("menu.toast.allNotification.on", "通知オフ")}><Icon name="mute" size={14} /></span>}
                {!c.muted && localMutedMids?.has(c.mid) && <span class="mute-mark icon-mute local-mute-mark" role="img" aria-label="この端末で通知オフ" title="この端末で通知オフ"><Icon name="mute" size={14} /></span>}
              </span>
              <span class="list-row-sub description">
                {c.mentioned && <span class="mention-mark mention" aria-hidden="true">@</span>}
                <span class="list-row-preview">{chatLastMessageText(c)}</span>
              </span>
            </span>
            <span class="list-row-side">
              <time class="list-row-time date" dateTime={chatLastMessageAt(c) ? new Date(chatLastMessageAt(c)).toISOString() : undefined}>{formatListTime(chatLastMessageAt(c) || undefined)}</time>
              <span class="message-count"><UnreadBadge count={c.unreadCount} /></span>
            </span>
          </button>
          </div>
        ))}
          </div>
        </div>
      </div>
      {menu && <RowContextMenu {...menu} onClose={() => setMenu(null)} />}
    </section>
  );
}

export function AddFriend({ backend, onFriendAdded }: {
  backend?: LineBackend;
  /** Friend added from a search result: reload the friend list. */
  onFriendAdded?: () => void;
} = {}) {
  // line://ti/p/<id> hands the identifier over via sessionStorage
  // (not yet mounted) or OPEN_ADD_FRIEND_EVENT (already mounted);
  // either way it is auto-searched, never auto-added.
  const [lineId, setLineId] = useState(() => {
    try {
      const pending = sessionStorage.getItem(PENDING_LINE_ID_KEY) ?? "";
      if (pending) sessionStorage.removeItem(PENDING_LINE_ID_KEY);
      return pending;
    } catch {
      return "";
    }
  });
  const [paste, setPaste] = useState("");
  const [notice, setNotice] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [result, setResult] = useState<{
    user: UserDto;
    provenance: AddFriendProvenance;
  } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const autoSearchedRef = useRef(false);

  const search = useCallback(async (
    query: { searchId: string } | { ticket: string },
  ): Promise<boolean> => {
    if (!backend?.findUserBySearchIdOrTicket) return false;
    setSearching(true);
    setSearchError("");
    try {
      const user = await backend.findUserBySearchIdOrTicket(query);
      setResult({
        user,
        provenance: "searchId" in query
          ? { kind: "searchId", hint: query.searchId }
          : { kind: "ticket", hint: query.ticket },
      });
      return true;
    } catch {
      return false;
    } finally {
      setSearching(false);
    }
  }, [backend]);

  const searchFailed = () => setSearchError(
    backend?.findUserBySearchIdOrTicket
      ? "ユーザーが見つかりませんでした（LINE ID・ticketを確認してください）"
      : "このビルドではID・ticket検索は未対応です",
  );

  // ti/p identifier: LINE ID first, ticket on failure (the
  // identifier form is not distinguishable from the link alone).
  const searchTiP = useCallback(async (identifier: string) => {
    const id = identifier.trim();
    if (!id) return;
    if (await search({ searchId: id })) return;
    if (await search({ ticket: id })) return;
    searchFailed();
  }, [search]);

  useEffect(() => {
    if (autoSearchedRef.current || !lineId.trim()) return;
    autoSearchedRef.current = true;
    void searchTiP(lineId);
    // Mount-only: the pending ti/p identifier.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const identifier = (e as CustomEvent<string>).detail;
      if (!identifier) return;
      try { sessionStorage.removeItem(PENDING_LINE_ID_KEY); } catch { /* ignore */ }
      setLineId(identifier);
      void searchTiP(identifier);
    };
    window.addEventListener(OPEN_ADD_FRIEND_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ADD_FRIEND_EVENT, onOpen);
  }, [searchTiP]);

  const execute = (raw: string) => {
    const normalized = normalizePastedLineLink(raw);
    if (!normalized) {
      // Raw user ticket pasted/scanned without a link wrapper.
      const ticket = raw.trim();
      if (!ticket) return false;
      setNotice("");
      void search({ ticket }).then((ok) => { if (!ok) searchFailed(); });
      return true;
    }
    setNotice("");
    handleLink(normalized, setNotice);
    return true;
  };

  const stopScan = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScanning(false);
  }, []);
  useEffect(() => stopScan, [stopScan]);

  const startScan = async () => {
    setScanError("");
    setNotice("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setScanError("カメラを利用できません（getUserMedia未対応）");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
    } catch (e) {
      setScanError(`カメラを開始できませんでした: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    streamRef.current = stream;
    setScanning(true);
    // Wait a tick for the <video> to mount.
    await new Promise((r) => setTimeout(r, 50));
    const video = videoRef.current;
    if (!video) { stopScan(); return; }
    video.srcObject = stream;
    await video.play().catch(() => {});
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    // Native BarcodeDetector when present; jsQR (dynamically
    // imported, separate chunk) otherwise.
    const Detector = (window as { BarcodeDetector?: new (o: { formats: string[] }) => {
      detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
    } }).BarcodeDetector;
    const detector = Detector ? new Detector({ formats: ["qr_code"] }) : null;
    let jsqr: ((data: Uint8ClampedArray, w: number, h: number) => { data: string } | null) | null = null;
    if (!detector) {
      try {
        jsqr = (await import("jsqr")).default;
      } catch {
        setScanError("QRデコーダを読み込めませんでした");
        stopScan();
        return;
      }
    }
    scanTimerRef.current = window.setInterval(async () => {
      if (!video.videoWidth || !ctx) return;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      let text: string | null = null;
      try {
        if (detector) {
          const found = await detector.detect(canvas);
          text = found[0]?.rawValue ?? null;
        } else if (jsqr) {
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          text = jsqr(img.data, img.width, img.height)?.data ?? null;
        }
      } catch { /* keep scanning */ }
      if (text) {
        stopScan();
        if (!execute(text)) {
          setScanError(`読み取った内容はline://リンクではありません: ${text.slice(0, 80)}`);
        }
      }
    }, 300);
  };

  return (
    <section class="list-pane add-friend" aria-label={tt("menu.menubar.friend.addFriend", "友だち追加")}>
      <header class="list-header"><h1>{tt("menu.menubar.friend.addFriend", "友だち追加")}</h1></header>
      <div class="list-scroll">
        <form
          class="add-friend-search"
          onSubmit={(e) => {
            e.preventDefault();
            const id = lineId.trim();
            if (id) void search({ searchId: id }).then((ok) => { if (!ok) searchFailed(); });
          }}
        >
          <label class="field">
            <span>LINE IDで検索</span>
            <input value={lineId} placeholder="LINE ID" autoComplete="off" onInput={(e) => setLineId((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <button type="submit" class="btn btn-primary btn-block" disabled={!lineId.trim() || searching}>
            {searching ? "検索中…" : searchPlaceholder()}
          </button>
        </form>
        {searchError && <div class="notice-box" role="alert">{searchError}</div>}
        <form
          class="add-friend-search"
          onSubmit={(e) => { e.preventDefault(); execute(paste); }}
        >
          <label class="field">
            <span>リンク・ticketを貼り付けて実行</span>
            <input
              value={paste}
              placeholder="line://... / line.me/ti/... / ticket"
              autoComplete="off"
              aria-label="リンク・ticketを貼り付けて実行"
              onInput={(e) => setPaste((e.currentTarget as HTMLInputElement).value)}
            />
          </label>
          <button type="submit" class="btn btn-primary btn-block" disabled={!paste.trim() || searching}>
            {searching ? "検索中…" : "実行"}
          </button>
        </form>
        {notice && <div class="notice-box" role="status">{notice}</div>}
        <div class="add-friend-cards">
          <MyQrCard backend={backend} />
          <div class="add-card">
            <div class="add-card-title">{tt("common.label.code", "QRコードをスキャン")}</div>
            {scanning ? (
              <>
                <video ref={videoRef} class="qr-scan-video" playsInline muted />
                <button type="button" class="btn btn-outline btn-block" onClick={stopScan}>
                  スキャンを停止
                </button>
              </>
            ) : (
              <>
                <p>カメラでQRコードを読み取り、line://リンクなら実行します。</p>
                <button type="button" class="btn btn-primary btn-block" onClick={() => void startScan()}>
                  QRコードをスキャン
                </button>
              </>
            )}
            {scanError && <p class="qr-scan-error" role="alert">{scanError}</p>}
          </div>
          <div class="add-card">
            <div class="add-card-title">招待リンク</div>
            <p>受け取ったグループ（ti/g）・オープンチャット（ti/g2）招待リンクは上の貼り付け欄・QRスキャンで実行すると参加確認画面が開きます（自動参加はしません）。</p>
          </div>
          <div class="add-card">
            <div class="add-card-title">{tt("talk.label.recommended.title", "知り合いかも？")}</div>
            <p>{tt("addfriends.label.norecommendation.description", "知り合いかもしれないユーザーはいません")}</p>
          </div>
        </div>
      </div>
      {result && (
        <ProfileModal
          user={result.user}
          onClose={() => setResult(null)}
          onAddFriend={async (user) => {
            if (!backend?.addFriend) {
              throw new Error("このビルドでは友だち追加は未対応です");
            }
            const added = await backend.addFriend(user.mid, result.provenance);
            setResult({ ...result, user: added });
            onFriendAdded?.();
          }}
        />
      )}
    </section>
  );
}
