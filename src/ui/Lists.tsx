import { useCallback, useMemo, useState } from "preact/hooks";
import {
  applyChatSort,
  chatLastMessageAt,
  chatLastMessageText,
  type ChatDto,
  type ChatSortMode,
  type ProfileDto,
  type SquareChatDto,
  type UserDto,
} from "../backend/types";
import { useVirtualList } from "./virtual";
import { Icon } from "./icons";
import type { ExtensionHost } from "../extensions/host";
import { toLineChat, toLineContact } from "../extensions/normalize";
import { Avatar, EmptyState, ErrorBox, ListNotice, ProfileModal, RowContextMenu, SearchBox, Spinner, UnreadBadge, searchPlaceholder, toggleFavoriteFriend, useFavoriteFriends, type ContextMenuItem, type ProfileModalUser } from "./components";
import { formatListTime, tt } from "./format";
import { PENDING_LINE_ID_KEY } from "./links";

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
  const favorites = useFavoriteFriends();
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
        {
          label: favorites.has(f.mid) ? "お気に入りから外す" : tt("talk.menu.addfavorite", "お気に入りに追加"),
          onClick: () => { toggleFavoriteFriend(f.mid); },
        },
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
    return [...list].sort((a, b) => Number(favorites.has(b.mid)) - Number(favorites.has(a.mid)) || a.displayName.localeCompare(b.displayName, "ja"));
  }, [friends, query, favorites]);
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
        {favorites.size > 0 && <span class="category-fav">{tt("talk.label.favorite.title", "お気に入り")} {[...favorites].filter((mid) => friends?.some((f) => f.mid === mid)).length}</span>}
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
                  {favorites.has(f.mid) && <span class="fav-mark" role="img" aria-label={tt("talk.label.favorite.title", "お気に入り")} title={tt("talk.label.favorite.title", "お気に入り")}><Icon name="heart" size={13} /></span>}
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

export function ChatsList({ chats, error, activeMid, onRetry, onOpenChat, onMarkReadChat, onOpenNotes, extHost, officialMids, squareUnreadCount, squareChats, onOpenSquareChat, onMarkReadSquareChat }: ChatsProps) {
  const [menu, setMenu] = useState<{ title: string; x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [notice, setNotice] = useState("");
  const openChatMenu = (e: MouseEvent, c: ChatDto) => {
    e.preventDefault();
    const extButtons = extHost?.buttonsFor("chatListItem") ?? [];
    setMenu({
      title: c.name, x: e.clientX, y: e.clientY,
      items: [
        { label: tt("keep.label.open", "開く"), onClick: () => onOpenChat(c.mid) },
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
          const hasUnread = categoryHasUnread(chats, cat, officialMids, squareUnreadCount);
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

export function AddFriend() {
  // line://ti/p/<LINE ID> hands the ID over via sessionStorage.
  const [lineId, setLineId] = useState(() => {
    try {
      const pending = sessionStorage.getItem(PENDING_LINE_ID_KEY) ?? "";
      if (pending) sessionStorage.removeItem(PENDING_LINE_ID_KEY);
      return pending;
    } catch {
      return "";
    }
  });
  const [searched, setSearched] = useState("");
  return (
    <section class="list-pane add-friend" aria-label={tt("menu.menubar.friend.addFriend", "友だち追加")}>
      <header class="list-header"><h1>{tt("menu.menubar.friend.addFriend", "友だち追加")}</h1></header>
      <div class="list-scroll">
        <form
          class="add-friend-search"
          onSubmit={(e) => { e.preventDefault(); setSearched(lineId.trim()); }}
        >
          <label class="field">
            <span>LINE IDで検索</span>
            <input value={lineId} placeholder="LINE ID" autoComplete="off" onInput={(e) => setLineId((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <button type="submit" class="btn btn-primary btn-block" disabled={!lineId.trim()}>
            {searchPlaceholder()}
          </button>
        </form>
        {searched && (
          <div class="notice-box" role="status">
            「{searched}」の検索は未対応です（ID検索UIの骨格のみ）。バックエンドに友だち追加APIが追加され次第、ここに検索結果と
            「{tt("buddy.btn.addBuddy", "友だち追加")}」ボタンを表示します。
          </div>
        )}
        <div class="add-friend-cards">
          <div class="add-card">
            <div class="add-card-title">{tt("common.label.code", "QRコードをスキャン")}</div>
            <p>カメラによるQR読み取りは未対応です。</p>
          </div>
          <div class="add-card">
            <div class="add-card-title">招待リンク</div>
            <p>招待リンクの発行・受付は未対応です。</p>
          </div>
          <div class="add-card">
            <div class="add-card-title">{tt("talk.label.recommended.title", "知り合いかも？")}</div>
            <p>{tt("addfriends.label.norecommendation.description", "知り合いかもしれないユーザーはいません")}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
