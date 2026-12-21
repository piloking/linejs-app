// Group room-name cover (official group profile screen form),
// shown in the same overlay frame as the Square cover and the
// user profile modal (popup-backdrop + modal, backdrop click /
// Esc closes; not a full-screen page):
// background image when known, otherwise the default teal
// gradient; centered circular icon + group name with edit pencil;
// overlapping member icons + member-count button; bottom
// トーク / ノート / アルバム; top-right star (favorite) /
// settings / close.
import { useEffect, useState } from "preact/hooks";
import type { ChatDto, LineBackend, UserDto } from "../backend/types";
import { Avatar } from "./components";
import { errText } from "./format";
import { Icon } from "./icons";

export function GroupCoverOverlay({ backend, chat, members, onClose, onMembers, onNotes, onAlbums, onSettings, onNotice }: {
  backend: LineBackend;
  chat: ChatDto;
  members?: UserDto[];
  onClose: () => void;
  onMembers: () => void;
  onNotes?: () => void;
  onAlbums?: () => void;
  onSettings: () => void;
  onNotice: (text: string) => void;
}) {
  const [loadedMembers, setLoadedMembers] = useState<UserDto[] | undefined>(members);
  const [pinned, setPinned] = useState(Boolean(chat.pinned));
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(chat.name);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (members?.length) { setLoadedMembers(members); return; }
    let alive = true;
    backend.listChatMembers?.(chat.mid)
      .then((list) => { if (alive) setLoadedMembers(list); })
      .catch(() => { if (alive) setLoadedMembers([]); });
    return () => { alive = false; };
  }, [backend, chat.mid, members]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const memberCount = chat.memberCount ?? loadedMembers?.filter((m) => !m.isBot).length;
  const shownMembers = (loadedMembers ?? []).filter((m) => !m.isBot).slice(0, 3);

  const toggleStar = () => {
    if (!backend.setChatPinned) {
      onNotice("お気に入りはこのバックエンドで未対応です");
      return;
    }
    const next = !pinned;
    setPinned(next);
    backend.setChatPinned(chat.mid, next).catch((e: unknown) => {
      setPinned(!next);
      onNotice(`お気に入りを変更できませんでした: ${errText(e)}`);
    });
  };

  const saveName = () => {
    if (!backend.renameChat) {
      onNotice("グループ名の変更はこのバックエンドで未対応です");
      return;
    }
    if (!name.trim() || busy) return;
    setBusy(true);
    backend.renameChat(chat.mid, name.trim())
      .then(() => setEditing(false))
      .catch((e: unknown) => onNotice(`グループ名を変更できませんでした: ${errText(e)}`))
      .finally(() => setBusy(false));
  };

  return (
    <div class="popup-backdrop modal-wrap" onClick={onClose}>
    <div
      class="group-cover modal"
      role="dialog"
      aria-modal="true"
      aria-label={`${chat.name}のプロフィール`}
      style={chat.backgroundUrl
        ? `background-image:url(${JSON.stringify(chat.backgroundUrl)})`
        : undefined}
      onClick={(e) => e.stopPropagation()}
    >
      <div class="group-cover-top">
        <button
          type="button"
          class={`group-cover-icon-btn${pinned ? " active" : ""}`}
          aria-label="お気に入り"
          aria-pressed={pinned}
          onClick={toggleStar}
        >
          {pinned ? "★" : "☆"}
        </button>
        <button
          type="button"
          class="group-cover-icon-btn"
          aria-label="設定"
          onClick={onSettings}
        >
          <Icon name="settings" size={24} />
        </button>
        <button
          type="button"
          class="group-cover-icon-btn"
          aria-label="閉じる"
          onClick={onClose}
        >
          <Icon name="close" size={24} />
        </button>
      </div>
      <div class="group-cover-center">
        <Avatar name={chat.name} pictureUrl={chat.pictureUrl} size={150} mid={chat.mid} />
        {editing ? (
          <form
            class="group-cover-edit"
            onSubmit={(e) => { e.preventDefault(); saveName(); }}
          >
            <input
              value={name}
              aria-label="グループ名"
              autoFocus
              disabled={busy}
              onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
            />
            <button type="submit" class="btn btn-primary btn-small" disabled={busy || !name.trim()}>
              保存
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-small"
              disabled={busy}
              onClick={() => { setName(chat.name); setEditing(false); }}
            >
              キャンセル
            </button>
          </form>
        ) : (
          <h2 class="group-cover-name">
            <span>{chat.name}</span>
            <button
              type="button"
              class="group-cover-pencil"
              aria-label="グループ名を編集"
              onClick={() => setEditing(true)}
            >
              ✎
            </button>
          </h2>
        )}
        <button
          type="button"
          class="group-cover-members"
          aria-label="メンバー一覧"
          onClick={onMembers}
        >
          <span class="group-cover-member-icons">
            {shownMembers.map((member) => (
              <Avatar
                key={member.mid}
                name={member.displayName}
                pictureUrl={member.pictureUrl}
                size={64}
                mid={member.mid}
              />
            ))}
          </span>
          {memberCount != null && (
            <span class="group-cover-member-count">{memberCount} ›</span>
          )}
        </button>
      </div>
      <div class="group-cover-bottom">
        <button type="button" class="group-cover-action" onClick={onClose}>
          <Icon name="chats" size={28} />
          <span>トーク</span>
        </button>
        {onNotes && (
          <button type="button" class="group-cover-action" onClick={onNotes}>
            <Icon name="note" size={28} />
            <span>ノート</span>
          </button>
        )}
        {onAlbums && (
          <button type="button" class="group-cover-action" onClick={onAlbums}>
            <Icon name="mediaDefault" size={28} />
            <span>アルバム</span>
          </button>
        )}
      </div>
    </div>
    </div>
  );
}
