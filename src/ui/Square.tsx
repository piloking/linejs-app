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
import { notesPath, navigate, squareChatPath, squarePath, squaresPath } from "./router";
import { Icon } from "./icons";
import { TalkRoom, type IncomingEvent } from "./TalkRoom";
import type { ExtensionHost } from "../extensions/host";

interface SquaresListProps {
  squares: SquareDto[] | null;
  squareChats: SquareChatDto[] | null;
  error: string;
  /** Selected Square, when drilling into its chats. */
  squareMid?: string;
  activeChatMid?: string;
  onRetry: () => void;
}

export function SquaresList({ squares, squareChats, error, squareMid, activeChatMid, onRetry }: SquaresListProps) {
  const [query, setQuery] = useState("");
  const selected = squares?.find((s) => s.mid === squareMid);
  const chatsOf = useMemo(() => {
    const map = new Map<string, SquareChatDto[]>();
    for (const chat of squareChats ?? []) {
      map.set(chat.squareMid, [...(map.get(chat.squareMid) ?? []), chat]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
    }
    return map;
  }, [squareChats]);

  const q = query.trim().toLowerCase();
  const visibleSquares = (squares ?? []).filter(
    (s) => !q || s.name.toLowerCase().includes(q),
  );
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
              <button
                key={square.mid}
                type="button"
                class="list-row list-row-button chat-row"
                onClick={() => navigate(squarePath(square.mid))}
              >
                <Avatar name={square.name} pictureUrl={square.pictureUrl} size={52} />
                <span class="list-row-main">
                  <span class="list-row-name">
                    {square.name}
                    {square.memberCount != null && <span class="member-count">{square.memberCount}</span>}
                  </span>
                  <span class="list-row-sub">
                    {last ? `${last.name}: ${last.lastMessageText ?? ""}` : "チャットがありません"}
                  </span>
                </span>
                <span class="list-row-side">
                  <span class="list-row-time">{formatListTime(last?.lastMessageAt)}</span>
                  <UnreadBadge count={unread} />
                </span>
              </button>
            );
          })}
        {squareMid &&
          visibleChats.map((chat) => (
            <button
              key={chat.mid}
              type="button"
              class={`list-row list-row-button chat-row ${activeChatMid === chat.mid ? "active" : ""}`}
              onClick={() => navigate(squareChatPath(squareMid, chat.mid))}
            >
              <Avatar name={chat.name} size={52} />
              <span class="list-row-main">
                <span class="list-row-name">{chat.name}</span>
                {chat.lastMessageText && <span class="list-row-sub">{chat.lastMessageText}</span>}
              </span>
              <span class="list-row-side">
                <span class="list-row-time">{formatListTime(chat.lastMessageAt)}</span>
                <UnreadBadge count={chat.unreadCount} />
              </span>
            </button>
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
    />
  );
}

