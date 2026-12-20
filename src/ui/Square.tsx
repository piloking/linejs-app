// Square UI — a linejs-app addition. The official LINE Chrome extension
// has no Square surface; this reuses TalkRoom for the room itself
// (history / send / read / reactions branch on squareChatMid in both
// backends) and only adds the Square -> SquareChat list navigation.
import { useEffect, useMemo, useState } from "preact/hooks";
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
import { Avatar, EmptyState, ErrorBox, SearchBox, Spinner, UnreadBadge } from "./components";
import { formatListTime } from "./format";
import { compareSquareChats } from "../backend/types";
import { notesPath, navigate, squareChatPath, squarePath, squaresPath } from "./router";
import { Icon } from "./icons";
import { TalkRoom, type IncomingEvent } from "./TalkRoom";
import type { ExtensionHost } from "../extensions/host";
import { toLineSquare, toLineSquareChat } from "../extensions/normalize";

interface SquaresListProps {
  squares: SquareDto[] | null;
  squareChats: SquareChatDto[] | null;
  error: string;
  /** Selected Square, when drilling into its chats. */
  squareMid?: string;
  activeChatMid?: string;
  onRetry: () => void;
  extHost?: ExtensionHost | null;
}

export function SquaresList({ squares, squareChats, error, squareMid, activeChatMid, onRetry, extHost }: SquaresListProps) {
  const [query, setQuery] = useState("");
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
  const visibleSquares = (squares ?? [])
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    // Square list follows latest chat activity (APK chat order).
    .sort((a, b) =>
      ((chatsOf.get(b.mid)?.[0]?.lastMessageAt ?? 0) -
        (chatsOf.get(a.mid)?.[0]?.lastMessageAt ?? 0)));
  const visibleChats = (squareMid ? (chatsOf.get(squareMid) ?? []) : []).filter(
    (c) => !q || c.name.toLowerCase().includes(q) || (c.lastMessageText ?? "").toLowerCase().includes(q),
  );

  return (
    <section class="list-pane" aria-label="Square">
      <header class="list-header">
        {squareMid ? (
          <>
            <button type="button" class="btn btn-ghost btn-small" onClick={() => navigate(squaresPath())}>
              <Icon name="back" size={16} /> Square一覧
            </button>
            <h1>{selected?.name ?? "Square"}</h1>
            {selected?.memberCount != null && <div class="list-row-sub">メンバー {selected.memberCount}人</div>}
          </>
        ) : (
          <h1>Square</h1>
        )}
      </header>
      <SearchBox
        value={query}
        onInput={setQuery}
        placeholder={squareMid ? "Squareチャット検索" : "Square検索"}
      />
      <div class="list-scroll">
        {error && <ErrorBox message={error} onRetry={onRetry} />}
        {!squares && !error && <Spinner />}
        {squares && !squareMid && visibleSquares.length === 0 && (
          <EmptyState text={q ? "検索結果がありません" : "参加中のSquareがありません"} />
        )}
        {squares && squareMid && visibleChats.length === 0 && (
          <EmptyState text={q ? "検索結果がありません" : "このSquareのチャットがありません"} />
        )}
        {!squareMid &&
          visibleSquares.map((square) => {
            const chats = chatsOf.get(square.mid) ?? [];
            const unread = chats.reduce((sum, c) => sum + c.unreadCount, 0);
            const last = chats[0];
            return (
              <div key={square.mid} class="chat-row-wrap">
              <button
                type="button"
                data-mid={square.mid}
                class="list-row list-row-button chat-row chatlist-item"
                aria-label={`${square.name}${unread ? `、未読${unread}件` : ""}`}
                onClick={() => navigate(squarePath(square.mid))}
              >
                <Avatar name={square.name} pictureUrl={square.pictureUrl} size={52} mid={square.mid} />
                <span class="list-row-main info">
                  <span class="list-row-name title-box">
                    <strong>{square.name}</strong>
                    {square.memberCount != null && <span class="member-count">{square.memberCount}</span>}
                  </span>
                  <span class="list-row-sub description">
                    {chats.some((c) => c.mentioned) && <span class="mention-mark mention" aria-hidden="true">@</span>}
                    {last ? `${last.name}: ${last.lastMessageText ?? ""}` : "チャットがありません"}
                  </span>
                </span>
                <span class="list-row-side">
                  <time class="list-row-time date" dateTime={last?.lastMessageAt ? new Date(last.lastMessageAt).toISOString() : undefined}>{formatListTime(last?.lastMessageAt)}</time>
                  <span class="message-count"><UnreadBadge count={unread} /></span>
                </span>
              </button>
              {(extHost?.buttonsFor("squareMenu") ?? []).map((b) => (
                <button key={`${b.extId}:${b.buttonId}`} type="button"
                  class="btn btn-small btn-outline ext-touch-btn chat-list-ext-btn" title={b.extName}
                  onClick={() => extHost?.clickButton(b.extId, b.buttonId, {
                    location: "squareMenu", squareMid: square.mid,
                    squareData: toLineSquare(square),
                    target: { kind: "square", data: toLineSquare(square) },
                  })}>{b.label}</button>
              ))}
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
            >
              <Avatar name={chat.name} pictureUrl={chat.pictureUrl} size={52} mid={chat.mid} />
              <span class="list-row-main info">
                <span class="list-row-name title-box"><strong>{chat.name}</strong></span>
                <span class="list-row-sub description">
                  {chat.mentioned && <span class="mention-mark mention" aria-hidden="true">@</span>}
                  {chat.lastMessageText ?? ""}
                </span>
              </span>
              <span class="list-row-side">
                <time class="list-row-time date" dateTime={chat.lastMessageAt ? new Date(chat.lastMessageAt).toISOString() : undefined}>{formatListTime(chat.lastMessageAt)}</time>
                <span class="message-count"><UnreadBadge count={chat.unreadCount} /></span>
              </span>
            </button>
            {(extHost?.buttonsFor("squareChatMenu") ?? []).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button"
                class="btn btn-small btn-outline ext-touch-btn chat-list-ext-btn" title={b.extName}
                onClick={() => extHost?.clickButton(b.extId, b.buttonId, {
                  location: "squareChatMenu", squareMid: chat.squareMid,
                  squareChatMid: chat.mid, chatMid: chat.mid, square: true,
                  squareChat: toLineSquareChat(chat),
                  target: { kind: "squareChat", data: toLineSquareChat(chat) },
                })}>{b.label}</button>
            ))}
            </div>
          ))}
      </div>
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
}

/** TalkRoom bound to a Square chat, with member-name resolution. */
export function SquareRoom({ backend, square, squareChat, profile, friends, ui, conn, incoming, onBack, onRead, extHost, extTick, nameOverrides }: SquareRoomProps) {
  const [members, setMembers] = useState<UserDto[] | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    setMembers(undefined);
    backend
      .listSquareMembers(squareChat.mid)
      .then((list) => { if (!cancelled) setMembers(list); })
      .catch(() => { if (!cancelled) setMembers([]); });
    return () => { cancelled = true; };
  }, [backend, squareChat.mid]);

  const chat: ChatDto = {
    mid: squareChat.mid,
    type: "group",
    name: squareChat.name,
    pictureUrl: squareChat.pictureUrl ?? square?.pictureUrl,
    memberCount: members?.length,
    unreadCount: squareChat.unreadCount,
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
      onOpenNotes={() => navigate(notesPath({ kind: "square", chatMid: squareChat.mid }))}
      ui={ui}
      conn={conn}
      incoming={incoming}
      onBack={onBack}
      onRead={onRead}
      extHost={extHost}
      extTick={extTick}
      nameOverrides={nameOverrides}
      squareMid={squareChat.squareMid}
    />
  );
}

