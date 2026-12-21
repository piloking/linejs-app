// Square UI — a linejs-app addition. The official LINE Chrome extension
// has no Square surface; this reuses TalkRoom for the room itself
// (history / send / read / reactions branch on squareChatMid in both
// backends) and only adds the Square -> SquareChat list navigation.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  ChatDto,
  ConnectionSettings,
  LineBackend,
  ProfileDto,
  SquareChatDto,
  SquareDto,
  UserDto,
} from "../backend/types";
import type { UiSettings } from "../state/settings";
import { Avatar, EmptyState, ErrorBox, ListNotice, RowContextMenu, SearchBox, Spinner, UnreadBadge, type ContextMenuItem } from "./components";
import { formatListTime, tt } from "./format";
import {
  chatLastMessageAt,
  chatLastMessageText,
  compareSquareChats,
} from "../backend/types";
import { notesPath, navigate, squareChatPath, squareCreatePath, squarePath, squaresPath } from "./router";
import { handleLink, normalizePastedLineLink } from "./links";
import { Icon } from "./icons";
import { TalkRoom, type IncomingEvent } from "./TalkRoom";
import {
  SquareAdminDialog,
  SquareProfileEditDialog,
} from "./SquareAdmin";
import type { ExtensionHost } from "../extensions/host";
import { toLineSquare, toLineSquareChat } from "../extensions/normalize";

interface SquaresListProps {
  /** For v0.9.7 admin / join-by-link entries (optional). */
  backend?: LineBackend;
  profile?: ProfileDto;
  squares: SquareDto[] | null;
  squareChats: SquareChatDto[] | null;
  error: string;
  /** Selected Square, when drilling into its chats. */
  squareMid?: string;
  activeChatMid?: string;
  onRetry: () => void;
  /** Mark a SquareChat read up to its latest message (right-click menu). */
  onMarkReadChat?: (chat: SquareChatDto) => Promise<void>;
  /** Pin/unpin an open chat (right-click menu, local pin). */
  onTogglePinChat?: (chat: SquareChatDto) => Promise<void>;
  /** Local notification-off mids (this device only). */
  localMutedMids?: ReadonlySet<string>;
  onToggleLocalMute?: (mid: string) => void;
  extHost?: ExtensionHost | null;
}

export function SquaresList({ backend, profile, squares, squareChats, error, squareMid, activeChatMid, onRetry, onMarkReadChat, onTogglePinChat, localMutedMids, onToggleLocalMute, extHost }: SquaresListProps) {
  const [query, setQuery] = useState("");
  const [adminSquare, setAdminSquare] = useState<SquareDto | null>(null);
  const [profileSquare, setProfileSquare] = useState<SquareDto | null>(null);
  const [menu, setMenu] = useState<{ title: string; x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const [notice, setNotice] = useState("");
  const [pasteUrl, setPasteUrl] = useState("");
  const openSquareMenu = (e: MouseEvent, square: SquareDto) => {
    e.preventDefault();
    const extButtons = extHost?.buttonsFor("squareMenu") ?? [];
    setMenu({
      title: square.name, x: e.clientX, y: e.clientY,
      items: [
        { label: tt("keep.label.open", "開く"), onClick: () => navigate(squarePath(square.mid)) },
        ...(backend ? [
          { label: "このオープンチャットでのプロフィール", onClick: () => setProfileSquare(square) } as ContextMenuItem,
          { label: "オープンチャット管理", onClick: () => setAdminSquare(square) } as ContextMenuItem,
        ] : []),
        ...(extButtons.length ? [
          { separator: true } as ContextMenuItem,
          ...extButtons.map((b): ContextMenuItem => ({
            label: b.label,
            title: b.extName,
            onClick: () => extHost?.clickButton(b.extId, b.buttonId, {
              location: "squareMenu", squareMid: square.mid,
              squareData: toLineSquare(square),
              target: { kind: "square", data: toLineSquare(square) },
            }),
          })),
        ] : []),
      ],
    });
  };
  const openSquareChatMenu = (e: MouseEvent, chat: SquareChatDto) => {
    e.preventDefault();
    const extButtons = extHost?.buttonsFor("squareChatMenu") ?? [];
    setMenu({
      title: chat.name, x: e.clientX, y: e.clientY,
      items: [
        { label: tt("keep.label.open", "開く"), onClick: () => navigate(squareChatPath(chat.squareMid, chat.mid)) },
        ...(onTogglePinChat ? [{
          label: chat.pinned ? "ピン留め解除" : tt("keep.label.pin", "ピン留め"),
          onClick: () => {
            void onTogglePinChat(chat).catch((err: unknown) => setNotice(
              `ピン留めを変更できませんでした: ${err instanceof Error ? err.message : String(err)}`));
          },
        } as ContextMenuItem] : []),
        ...(onToggleLocalMute ? [{
          label: localMutedMids?.has(chat.mid)
            ? "この端末の通知オフ解除" : "この端末で通知オフ",
          title: "この端末の通知・バッジにのみ反映します（サーバー設定は変更しません）",
          onClick: () => {
            onToggleLocalMute(chat.mid);
            setNotice(localMutedMids?.has(chat.mid)
              ? `「${chat.name}」のこの端末の通知オフを解除しました`
              : `「${chat.name}」をこの端末で通知オフにしました。この端末の通知・バッジにのみ反映します（サーバー設定は変更しません）`);
          },
        } as ContextMenuItem] : []),
        ...(chat.unreadCount > 0 && onMarkReadChat ? [{
          label: "既読にする",
          onClick: () => {
            void onMarkReadChat(chat)
              .then(() => setNotice(`「${chat.name}」を既読にしました`))
              .catch((err: unknown) => setNotice(
                `既読にできませんでした: ${err instanceof Error ? err.message : String(err)}`));
          },
        } as ContextMenuItem] : []),
        // Notes belong to the Square; without its mid there is no
        // note entry (never guess it from the squareChatMid).
        ...(chat.squareMid ? [{
          label: tt("setting.shortcut.open.note", "ノートを開く"),
          onClick: () => navigate(notesPath({
            kind: "square", chatMid: chat.mid, squareMid: chat.squareMid,
          })),
        } as ContextMenuItem] : []),
        ...(extButtons.length ? [
          { separator: true } as ContextMenuItem,
          ...extButtons.map((b): ContextMenuItem => ({
            label: b.label,
            title: b.extName,
            onClick: () => extHost?.clickButton(b.extId, b.buttonId, {
              location: "squareChatMenu", squareMid: chat.squareMid,
              squareChatMid: chat.mid, chatMid: chat.mid, square: true,
              squareChat: toLineSquareChat(chat),
              target: { kind: "squareChat", data: toLineSquareChat(chat) },
            }),
          })),
        ] : []),
      ],
    });
  };
  const selected = squares?.find((s) => s.mid === squareMid);
  const chatsOf = useMemo(() => {
    const map = new Map<string, SquareChatDto[]>();
    for (const chat of squareChats ?? []) {
      map.set(chat.squareMid, [...(map.get(chat.squareMid) ?? []), chat]);
    }
    for (const list of map.values()) {
      list.sort(compareSquareChats);
    }
    return map;
  }, [squareChats]);

  const q = query.trim().toLowerCase();
  // Latest activity of a Square = newest held last-message object
  // among its chats (not chats[0]: pinned chats sort first there).
  const newestChatOf = (mid: string) =>
    (chatsOf.get(mid) ?? []).reduce<SquareChatDto | undefined>(
      (best, c) =>
        !best || chatLastMessageAt(c) > chatLastMessageAt(best) ? c : best,
      undefined,
    );
  const visibleSquares = (squares ?? [])
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    // Square list follows latest chat activity, newest first.
    .sort((a, b) =>
      chatLastMessageAt(newestChatOf(b.mid) ?? {}) -
      chatLastMessageAt(newestChatOf(a.mid) ?? {}));
  const visibleChats = (squareMid ? (chatsOf.get(squareMid) ?? []) : []).filter(
    (c) => !q || c.name.toLowerCase().includes(q) || chatLastMessageText(c).toLowerCase().includes(q),
  );

  return (
    <section class="list-pane" aria-label={tt("menu.menubar.view.openchat", "オープンチャット")}>
      <header class="list-header">
        {squareMid ? (
          <>
            <button type="button" class="btn btn-ghost btn-small" onClick={() => navigate(squaresPath())}>
              <Icon name="back" size={16} /> オープンチャット一覧
            </button>
            <h1>{selected?.name ?? tt("menu.menubar.view.openchat", "オープンチャット")}</h1>
            {selected?.memberCount != null && <div class="list-row-sub">{tt("group.title.members", "メンバー")} {selected.memberCount}人</div>}
          </>
        ) : (
          <>
            <h1>{tt("menu.menubar.view.openchat", "オープンチャット")}</h1>
            <button
              type="button"
              class="btn btn-outline btn-small"
              onClick={() => navigate(squareCreatePath())}
            >
              オープンチャットを作成
            </button>
          </>
        )}
      </header>
      <SearchBox
        value={query}
        onInput={setQuery}
        placeholder={squareMid ? "オープンチャットのチャット検索" : tt("square.access.search", "オープンチャットを検索")}
      />
      {!squareMid && (
        <form
          class="square-paste-form"
          onSubmit={(e) => {
            e.preventDefault();
            const normalized = normalizePastedLineLink(pasteUrl);
            if (!normalized) {
              setNotice("このリンクは実行できません");
              return;
            }
            handleLink(normalized, setNotice);
          }}
        >
          <input
            value={pasteUrl}
            placeholder="招待リンクを貼り付け"
            aria-label="招待リンクを貼り付け"
            onInput={(e) => setPasteUrl((e.currentTarget as HTMLInputElement).value)}
          />
          <button type="submit" class="btn btn-outline btn-small" disabled={!pasteUrl.trim()}>
            開く
          </button>
        </form>
      )}
      <ListNotice text={notice} onClose={() => setNotice("")} />
      <div class="list-scroll">
        {error && <ErrorBox message={error} onRetry={onRetry} />}
        {!squares && !error && <Spinner />}
        {squares && !squareMid && visibleSquares.length === 0 && (
          <EmptyState text={q ? tt("chat.msg.search.result.noResult", "検索結果がありません") : "参加中のオープンチャットがありません"} />
        )}
        {squares && squareMid && visibleChats.length === 0 && (
          <EmptyState text={q ? tt("chat.msg.search.result.noResult", "検索結果がありません") : "このオープンチャットのチャットがありません"} />
        )}
        {!squareMid &&
          visibleSquares.map((square) => {
            const chats = chatsOf.get(square.mid) ?? [];
            const unread = chats.reduce((sum, c) => sum + c.unreadCount, 0);
            const last = newestChatOf(square.mid);
            return (
              <div key={square.mid} class="chat-row-wrap">
              <button
                type="button"
                data-mid={square.mid}
                class="list-row list-row-button chat-row chatlist-item"
                aria-label={`${square.name}${unread ? `、未読${unread}件` : ""}`}
                onClick={() => navigate(squarePath(square.mid))}
                onContextMenu={(e: MouseEvent) => openSquareMenu(e, square)}
              >
                <Avatar name={square.name} pictureUrl={square.pictureUrl} size={52} mid={square.mid} />
                <span class="list-row-main info">
                  <span class="list-row-name title-box">
                    <strong>{square.name}</strong>
                    {square.memberCount != null && <span class="member-count">{square.memberCount}</span>}
                  </span>
                  <span class="list-row-sub description">
                    {chats.some((c) => c.mentioned) && <span class="mention-mark mention" aria-hidden="true">@</span>}
                    <span class="list-row-preview">{last ? `${last.name}: ${chatLastMessageText(last)}` : "チャットがありません"}</span>
                  </span>
                </span>
                <span class="list-row-side">
                  <time class="list-row-time date" dateTime={last && chatLastMessageAt(last) ? new Date(chatLastMessageAt(last)).toISOString() : undefined}>{formatListTime(last ? chatLastMessageAt(last) || undefined : undefined)}</time>
                  <span class="message-count"><UnreadBadge count={unread} /></span>
                </span>
              </button>
              </div>
            );
          })}
        {squareMid &&
          visibleChats.map((chat) => (
            <div key={chat.mid} class="chat-row-wrap">
            <button
              type="button"
              data-mid={chat.mid}
              class={`list-row list-row-button chat-row chatlist-item ${activeChatMid === chat.mid ? "active" : ""}`}
              aria-label={`${chat.name}${chat.unreadCount ? `、未読${chat.unreadCount}件` : ""}${chat.mentioned ? "、メンションあり" : ""}`}
              onClick={() => navigate(squareChatPath(squareMid, chat.mid))}
              onContextMenu={(e: MouseEvent) => openSquareChatMenu(e, chat)}
            >
              <Avatar name={chat.name} pictureUrl={chat.pictureUrl} size={52} mid={chat.mid} />
              <span class="list-row-main info">
                <span class="list-row-name title-box">
                  {chat.pinned && <span class="pin-mark" role="img" aria-label={tt("keep.label.pin", "ピン留め")} title={tt("keep.label.pin", "ピン留め")}><Icon name="pin" size={14} /></span>}
                  <strong>{chat.name}</strong>
                  {chat.muted && <span class="mute-mark icon-mute" role="img" aria-label={tt("menu.toast.allNotification.on", "通知オフ")} title={tt("menu.toast.allNotification.on", "通知オフ")}><Icon name="mute" size={14} /></span>}
                  {!chat.muted && localMutedMids?.has(chat.mid) && <span class="mute-mark icon-mute local-mute-mark" role="img" aria-label="この端末で通知オフ" title="この端末で通知オフ"><Icon name="mute" size={14} /></span>}
                </span>
                <span class="list-row-sub description">
                  {chat.mentioned && <span class="mention-mark mention" aria-hidden="true">@</span>}
                  <span class="list-row-preview">{chatLastMessageText(chat)}</span>
                </span>
              </span>
              <span class="list-row-side">
                <time class="list-row-time date" dateTime={chatLastMessageAt(chat) ? new Date(chatLastMessageAt(chat)).toISOString() : undefined}>{formatListTime(chatLastMessageAt(chat) || undefined)}</time>
                <span class="message-count"><UnreadBadge count={chat.unreadCount} /></span>
              </span>
            </button>
            </div>
          ))}
      </div>
      {menu && <RowContextMenu {...menu} onClose={() => setMenu(null)} />}
      {adminSquare && backend && (
        <SquareAdminDialog
          backend={backend}
          squareMid={adminSquare.mid}
          squareName={adminSquare.name}
          onClose={() => setAdminSquare(null)}
        />
      )}
      {profileSquare && backend && (
        <SquareProfileEditDialog
          backend={backend}
          squareMid={profileSquare.mid}
          squareName={profileSquare.name}
          onClose={() => setProfileSquare(null)}
        />
      )}
    </section>
  );
}

interface SquareRoomProps {
  backend: LineBackend;
  square?: SquareDto;
  squareChat: SquareChatDto;
  profile: ProfileDto;
  friends: UserDto[];
  ui: UiSettings;
  conn: ConnectionSettings;
  incoming: IncomingEvent[];
  onBack: () => void;
  onRead: (chatMid: string) => void;
  extHost?: ExtensionHost | null;
  extTick?: number;
  nameOverrides?: Map<string, string>;
  focusMessageId?: string;
}

/** TalkRoom bound to a Square chat, with member-name resolution. */
export function SquareRoom({ backend, square, squareChat, profile, friends, ui, conn, incoming, onBack, onRead, extHost, extTick, nameOverrides, focusMessageId }: SquareRoomProps) {
  const [members, setMembers] = useState<UserDto[] | undefined>(undefined);
  const membersJsonRef = useRef("");
  useEffect(() => {
    let cancelled = false;
    setMembers(undefined);
    membersJsonRef.current = "";
    backend
      .listSquareMembers(squareChat.mid)
      .then((list) => {
        if (cancelled) return;
        membersJsonRef.current = JSON.stringify(list);
        setMembers(list);
      })
      .catch(() => { if (!cancelled) setMembers([]); });
    return () => { cancelled = true; };
  }, [backend, squareChat.mid]);

  // Members resolve after the first load too: a bot profile landing
  // (getSquareBot), an AddBot/RemoveBot event, or a member refresh
  // all surface as chat-updated / member for this chat. Reload
  // debounced and only re-render when the list actually changed;
  // the backend throttles its member RPC and emits chat-updated
  // only on change, so this cannot loop.
  const lastSeqRef = useRef(0);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    let relevant = false;
    for (const item of incoming) {
      if (item.seq <= lastSeqRef.current) continue;
      lastSeqRef.current = item.seq;
      const ev = item.event;
      if (
        (ev.type === "chat-updated" || ev.type === "member") &&
        ev.chatMid === squareChat.mid
      ) {
        relevant = true;
      }
    }
    if (!relevant) return;
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      backend
        .listSquareMembers(squareChat.mid)
        .then((list) => {
          const json = JSON.stringify(list);
          if (json !== membersJsonRef.current) {
            membersJsonRef.current = json;
            setMembers(list);
          }
        })
        .catch(() => {});
    }, 300);
  }, [backend, squareChat.mid, incoming]);
  useEffect(() => () => {
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
  }, []);

  const chat: ChatDto = {
    mid: squareChat.mid,
    type: "group",
    name: squareChat.name,
    pictureUrl: squareChat.pictureUrl ?? square?.pictureUrl,
    // Bots ride in members for name/icon resolution but are not
    // counted in the member-count display (server counting is
    // unconfirmed; keep the previous count).
    memberCount: members?.filter((m) => !m.isBot).length,
    unreadCount: squareChat.unreadCount,
    lastMessage: squareChat.lastMessage,
    lastMessageText: squareChat.lastMessageText,
    lastMessageAt: squareChat.lastMessageAt,
  };
  return (
    <TalkRoom
      key={squareChat.mid}
      backend={backend}
      chatMid={squareChat.mid}
      chat={chat}
      profile={profile}
      friends={friends}
      kind="square"
      members={members}
      subtitle={square?.name}
      onOpenNotes={squareChat.squareMid
        ? () => navigate(notesPath({
            kind: "square", chatMid: squareChat.mid, squareMid: squareChat.squareMid,
          }))
        : undefined}
      ui={ui}
      conn={conn}
      incoming={incoming}
      onBack={onBack}
      onRead={onRead}
      extHost={extHost}
      extTick={extTick}
      nameOverrides={nameOverrides}
      squareMid={squareChat.squareMid}
      focusMessageId={focusMessageId}
    />
  );
}

