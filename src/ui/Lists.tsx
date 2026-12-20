import { useCallback, useMemo, useState } from "preact/hooks";
import { applyChatSort, type ChatDto, type ChatSortMode, type ProfileDto, type UserDto } from "../backend/types";
import { useVirtualList } from "./virtual";
import { Icon } from "./icons";
import type { ExtensionHost } from "../extensions/host";
import { toLineChat, toLineContact } from "../extensions/normalize";
import { Avatar, EmptyState, ErrorBox, ProfileModal, SearchBox, Spinner, UnreadBadge, searchPlaceholder, useFavoriteFriends, type ProfileModalUser } from "./components";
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
  const favorites = useFavoriteFriends();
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
  const virtual = useVirtualList({ keys: friendKeys, estimateHeight: estimateFriend });

  return (
    <section class="list-pane" aria-label={tt("menu.menubar.view.friend", "友だち")}>
      <header class="list-header"><h1>{tt("menu.menubar.view.friend", "友だち")}</h1></header>
      <SearchBox value={query} onInput={setQuery} placeholder={tt("desktop.friendssearch.title.friendssearch", "友だち検索")} />
      <button type="button" class={`list-row profile-row friendlist-item ${activeMid === profile.mid ? "active" : ""}`}
        data-mid={profile.mid} aria-label={`${profile.displayName}のプロフィール`}
        onClick={() => setProfileUser({ ...profile, isSelf: true })}>
        <Avatar name={profile.displayName} pictureUrl={profile.pictureUrl} size={52} mid={profile.mid} />
        <span class="list-row-main info">
          <span class="list-row-name name-box"><strong>{profile.displayName}</strong></span>
          {profile.statusMessage && <span class="list-row-sub description">{profile.statusMessage}</span>}
        </span>
      </button>
      <div class="list-section-label category-wrap">
        <span class="category-title">{tt("menu.menubar.view.friend", "友だち")}</span>
        {friends && <span class="category-count count">{friends.length}</span>}
        {favorites.size > 0 && <span class="category-fav">お気に入り {[...favorites].filter((mid) => friends?.some((f) => f.mid === mid)).length}</span>}
      </div>
      <div class="list-scroll" ref={virtual.scrollRef}>
        {error && <ErrorBox message={error} onRetry={onRetry} />}
        {!friends && !error && <Spinner />}
        {friends && filtered.length === 0 && <EmptyState text={query ? tt("chat.msg.search.result.noResult", "検索結果がありません") : "友だちがいません"} />}
        <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
          <div class="virtual-window" style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}>
        {filtered.slice(virtual.range.start, virtual.range.end).map((f) => (
          <div key={f.mid} ref={virtual.measureRef(f.mid)} data-mid={f.mid} class={`list-row friendlist-item item ${activeMid === f.mid ? "active" : ""}`}>
            <button type="button" class="list-row-button button-friendlist-item" aria-label={`${nameOverrides?.get(f.mid) ?? f.displayName}のプロフィール`}
              onClick={() => setProfileUser({ ...f, displayName: nameOverrides?.get(f.mid) ?? f.displayName })}>
              <Avatar name={f.displayName} pictureUrl={f.pictureUrl} size={48} mid={f.mid} />
              <span class="list-row-main info">
                <span class="list-row-name name-box">
                  <strong>{nameOverrides?.get(f.mid) ?? f.displayName}</strong>
                  {favorites.has(f.mid) && <span class="fav-mark" role="img" aria-label="お気に入り" title="お気に入り"><Icon name="heart" size={13} /></span>}
                </span>
                {f.statusMessage && <span class="list-row-sub description">{f.statusMessage}</span>}
              </span>
            </button>
            {(extHost?.buttonsFor("friendMenu") ?? []).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button" class="btn btn-small btn-outline ext-touch-btn"
                title={b.extName}
                onClick={() => extHost?.clickButton(b.extId, b.buttonId, {
                  location: "friendMenu", userMid: f.mid,
                  user: toLineContact(f), target: { kind: "user", data: toLineContact(f) },
                })}>
                {b.label}
              </button>
            ))}
            <button type="button" class="btn btn-small btn-outline" onClick={() => onOpenChat(f.mid)}>
              {tt("buddy.btn.chat", "トーク")}
            </button>
          </div>
        ))}
          </div>
        </div>
      </div>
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
  extHost?: ExtensionHost | null;
}

const SORT_MODE_KEY = "linejs-app:chatSortMode";
export function loadChatSortMode(): ChatSortMode {
  try {
    const v = localStorage.getItem(SORT_MODE_KEY);
    if (v === "unread" || v === "recent" || v === "unreadOnly") return v;
  } catch { /* ignore */ }
  return "unread";
}

export function ChatsList({ chats, error, activeMid, onRetry, onOpenChat, extHost }: ChatsProps) {
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<ChatSortMode>(() => loadChatSortMode());
  const changeSort = (mode: ChatSortMode) => {
    setSortMode(mode);
    try { localStorage.setItem(SORT_MODE_KEY, mode); } catch { /* ignore */ }
  };
  const filtered = useMemo(() => {
    if (!chats) return [];
    const q = query.trim().toLowerCase();
    const list = q
      ? chats.filter((c) => c.name.toLowerCase().includes(q) || (c.lastMessageText ?? "").toLowerCase().includes(q))
      : chats;
    return applyChatSort(list, sortMode);
  }, [chats, query, sortMode]);
  const chatKeys = useMemo(() => filtered.map((c) => c.mid), [filtered]);
  const estimateChat = useCallback(() => 76, []);
  const virtual = useVirtualList({ keys: chatKeys, estimateHeight: estimateChat });

  return (
    <section class="list-pane" aria-label={tt("menu.menubar.view.chat", "トーク")}>
      <header class="list-header"><h1>{tt("menu.menubar.view.chat", "トーク")}</h1></header>
      <SearchBox value={query} onInput={setQuery} placeholder={tt("chatlist.search.hint.chatList", "トークルーム検索")} />
      <div class="sort-switch" role="tablist" aria-label="並び順">
        {([
          ["unread", "未読順"],
          ["recent", "最終更新順"],
          ["unreadOnly", "未読のみ"],
        ] as [ChatSortMode, string][]).map(([mode, label]) => (
          <button key={mode} type="button" role="tab" aria-selected={sortMode === mode}
            class={sortMode === mode ? "active" : ""} onClick={() => changeSort(mode)}>{label}</button>
        ))}
      </div>
      <div class="list-scroll" ref={virtual.scrollRef}>
        {error && <ErrorBox message={error} onRetry={onRetry} />}
        {!chats && !error && <Spinner />}
        {chats && filtered.length === 0 && <EmptyState text={query ? tt("chat.msg.search.result.noResult", "検索結果がありません") : sortMode === "unreadOnly" ? "未読のトークはありません" : "トークがありません"} />}
        <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
          <div class="virtual-window" style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}>
        {filtered.slice(virtual.range.start, virtual.range.end).map((c) => (
          <div key={c.mid} ref={virtual.measureRef(c.mid)} class="virtual-item chat-row-wrap">
          <button type="button" data-mid={c.mid}
            class={`list-row list-row-button chat-row chatlist-item ${activeMid === c.mid ? "active" : ""}`}
            aria-label={`${c.name}${c.unreadCount ? `、未読${c.unreadCount}件` : ""}${c.muted ? "、通知オフ" : ""}${c.mentioned ? "、メンションあり" : ""}`}
            onClick={() => onOpenChat(c.mid)}>
            <Avatar name={c.name} pictureUrl={c.pictureUrl} size={48} mid={c.mid} />
            <span class="list-row-main info">
              <span class="list-row-name title-box">
                {c.pinned && <span class="pin-mark" role="img" aria-label="ピン留め" title="ピン留め"><Icon name="pin" size={14} /></span>}
                <strong>{c.name}</strong>
                {c.memberCount != null && c.type !== "user" && <span class="member-count">{c.memberCount}</span>}
                {c.muted && <span class="mute-mark icon-mute" role="img" aria-label="通知オフ" title="通知オフ"><Icon name="mute" size={14} /></span>}
              </span>
              <span class="list-row-sub description">
                {c.mentioned && <span class="mention-mark mention" aria-hidden="true">@</span>}
                {c.lastMessageText ?? ""}
              </span>
            </span>
            <span class="list-row-side">
              <time class="list-row-time date" dateTime={c.lastMessageAt ? new Date(c.lastMessageAt).toISOString() : undefined}>{formatListTime(c.lastMessageAt)}</time>
              <span class="message-count"><UnreadBadge count={c.unreadCount} /></span>
            </span>
          </button>
          {(extHost?.buttonsFor("chatListItem") ?? []).map((b) => (
            <button key={`${b.extId}:${b.buttonId}`} type="button"
              class="btn btn-small btn-outline ext-touch-btn chat-list-ext-btn"
              title={b.extName}
              onClick={() => extHost?.clickButton(b.extId, b.buttonId, {
                location: "chatListItem", chatMid: c.mid,
                chat: toLineChat(c),
                target: { kind: c.type === "group" ? "group" : "chat", data: toLineChat(c) },
              })}>
              {b.label}
            </button>
          ))}
          </div>
        ))}
          </div>
        </div>
      </div>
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
            <div class="add-card-title">知り合いかも？</div>
            <p>{tt("addfriends.label.norecommendation.description", "知り合いかもしれないユーザーはいません")}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
