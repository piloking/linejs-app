import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { tt } from "./format";
import { Icon } from "./icons";
import { chatPath, navigate } from "./router";
import type { ExtensionHost } from "../extensions/host";
import { toLineContact } from "../extensions/normalize";
import { profileCacheKey, useCachedImageUrl } from "../backend/media-cache";

export function Avatar({ name, pictureUrl, size = 44, mid }: { name: string; pictureUrl?: string; size?: number; mid?: string }) {
  // Remember which URL failed, not just that one did: when a later
  // sync/backfill supplies a (different) icon URL for the same row,
  // it must be tried instead of staying on the initial forever.
  const [brokenUrl, setBrokenUrl] = useState<string | undefined>(undefined);
  const cachedUrl = useCachedImageUrl(
    pictureUrl ? profileCacheKey(pictureUrl) : null, pictureUrl, "profile",
  );
  const initial = (name || "?").trim().charAt(0).toUpperCase() || "?";
  if (pictureUrl && pictureUrl !== brokenUrl) {
    return (
      <img
        class="avatar thumbnail"
        data-mid={mid}
        style={{ width: size, height: size }}
        src={cachedUrl ?? pictureUrl}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBrokenUrl(pictureUrl)}
      />
    );
  }
  // Group/room mids (c.../r...) take the avatar-group theme slot,
  // everything else avatar-user (styles.css, data-theme-images).
  const groupFallback = mid?.startsWith("c") || mid?.startsWith("r");
  return (
    <span class={`avatar avatar-fallback thumbnail${groupFallback ? " avatar-fallback-group" : ""}`} data-mid={mid} style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">
      {initial}
    </span>
  );
}

export function SearchBox({ value, onInput, placeholder }: { value: string; onInput: (v: string) => void; placeholder: string }) {
  return (
    <div class="search-box search-input">
      <label class="search-input-label">
        <Icon name="search" size={16} />
        <span class="blind">{placeholder}</span>
        <input
          class="input"
          type="search"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          onInput={(e) => onInput((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      {value && (
        <button type="button" class="search-clear button-reset" aria-label="検索をクリア" onClick={() => onInput("")}><Icon name="close" size={14} /></button>
      )}
    </div>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;
  return <span class="badge" aria-label={`未読 ${count}件`}>{count > 999 ? "999+" : count}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div class="spinner-wrap" role="status">
      <span class="spinner" aria-hidden="true" />
      {label && <span>{label}</span>}
    </div>
  );
}

export function EmptyState({ text }: { text: string }) {
  return (
    <div class="empty-state">
      <Icon name="mediaDefault" />
      {text}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div class="error-box" role="alert">
      <Icon name="errorItem" />
      <p>{message}</p>
      {onRetry && <button type="button" class="btn btn-ghost" onClick={onRetry}>{tt("common.btn.retry", "再試行")}</button>}
    </div>
  );
}

export function LockIcon({ title }: { title: string }) {
  return (
    <span class="lock-icon" role="img" aria-label={title} title={title}>
      <Icon name="lock" size={12} />
    </span>
  );
}

export const searchPlaceholder = () => tt("desktop.addchatpopup.placeholder.search", "検索");

/* ---- Row right-click overlay (user / chat / Square lists) ----
   Same overlay form as the message menu: fixed at the pointer point,
   clamped into the viewport, backdrop click / right-click / Esc
   closes, selecting an item closes. Extension buttons for the row
   location are appended by the caller as items after a separator. */
export type ContextMenuItem =
  | { separator: true }
  | {
      separator?: false;
      label: string;
      title?: string;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    };

export function RowContextMenu({ title, x, y, items, onClose }: {
  title: string;
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  // Register once: callers pass a fresh onClose closure per render,
  // and re-registering on every render can drop an Esc that lands
  // between cleanup and re-registration.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCloseRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const estHeight = Math.min(520, 44 + items.length * 42);
  return (
    <div class="menu-backdrop" onClick={onClose}
      onContextMenu={(e: MouseEvent) => { e.preventDefault(); onClose(); }}>
      <div class="msg-menu msg-menu-overlay list-menu-overlay" role="menu" aria-label={`${title}の操作`}
        style={{
          left: Math.max(8, Math.min(x, window.innerWidth - 288)),
          top: Math.max(8, Math.min(y, window.innerHeight - estHeight - 8)),
        }}
        onClick={(e: MouseEvent) => e.stopPropagation()}>
        <div class="list-menu-header" title={title}>{title}</div>
        {items.map((item, i) => item.separator ? (
          <div key={`sep-${i}`} class="list-menu-separator" role="separator" />
        ) : (
          <button key={`${item.label}-${i}`} type="button" role="menuitem"
            class={item.danger ? "danger" : undefined}
            title={item.title} disabled={item.disabled}
            onClick={() => { onClose(); item.onClick(); }}>
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Inline notice bar for list panes (copy / mark-read results). */
export function ListNotice({ text, onClose }: { text: string; onClose: () => void }) {
  if (!text) return null;
  return (
    <div class="list-notice" role="status">
      <span>{text}</span>
      <button type="button" aria-label={tt("chat.btn.close.tooltip", "閉じる")} onClick={onClose}><Icon name="close" size={16} /></button>
    </div>
  );
}

/** Copy text; resolves false when the clipboard is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/* ---- Official-style popup skeleton (modal: header / content / footer,
   footerButtonGroup button_cancel + button_confirm) ---- */
export function PopupShell({ title, onClose, children, footer, wide, className, style }: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
  footer?: ComponentChildren;
  wide?: boolean;
  className?: string;
  style?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div class="popup-backdrop modal-wrap" onClick={onClose}>
      <div
        class={`popup modal ${wide ? "popup-wide" : ""} ${className ?? ""}`}
        style={style}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header class="popup-header header">
          <h2 class="popup-title title">{title}</h2>
          <button type="button" class="popup-close button-close" aria-label={tt("chat.btn.close.tooltip", "閉じる")} onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </header>
        <div class="popup-content content">{children}</div>
        {footer && <footer class="popup-footer footer"><div class="button-group">{footer}</div></footer>}
      </div>
    </div>
  );
}

/* Friend favorites were removed (v0.9.6); drop the stored key. */
try { localStorage.removeItem("linejs-app:favoriteFriends"); } catch { /* ignore */ }

export interface ProfileModalUser {
  mid: string;
  displayName: string;
  statusMessage?: string;
  pictureUrl?: string;
  /** Cover (背景画像) URL when already known; fetched on open otherwise. */
  backgroundUrl?: string;
  isFriend?: boolean;
  isSelf?: boolean;
  /** Square bot (v… mid). */
  isBot?: boolean;
}

/**
 * App-level resolver for the profile "トーク" button, registered by
 * App (it knows the chat/friend lists, so it can open the existing
 * 1:1 chat). This is how profile modals rendered deep inside
 * TalkRoom (message sender / group & Square members) get the button
 * without TalkRoom itself wiring a callback. Without a registered
 * opener the button navigates straight to the user-mid room.
 */
let profileChatOpener: ((user: ProfileModalUser) => void) | null = null;
export function setProfileChatOpener(
  opener: ((user: ProfileModalUser) => void) | null,
): void {
  profileChatOpener = opener;
}

/** App-registered TTL refresh fired when a profile opens. */
let profileRefreshHandler: ((mid: string) => void) | null = null;
export function setProfileRefreshHandler(
  handler: ((mid: string) => void) | null,
): void {
  profileRefreshHandler = handler;
}

/**
 * App-registered cover (背景画像) fetcher fired when a profile
 * opens (backend.getUserCover; 24h TTL cache lives in the backend).
 * Resolves the cover display URL, or null when unset/unavailable.
 */
let profileCoverFetcher: ((mid: string) => Promise<string | null>) | null = null;
export function setProfileCoverFetcher(
  fetcher: ((mid: string) => Promise<string | null>) | null,
): void {
  profileCoverFetcher = fetcher;
}

/**
 * App-registered friend-add handler (backend.addFriend + friend
 * list reload), so every ProfileModal -- TalkRoom members, notes,
 * profile popup -- offers 友だち追加 for a non-friend u… user
 * without each call site wiring a callback (same pattern as the
 * chat opener above). An explicit onAddFriend prop (search /
 * ticket provenance) wins over this handler.
 */
let profileAddFriendHandler:
  ((user: ProfileModalUser) => Promise<void>) | null = null;
export function setProfileAddFriendHandler(
  handler: ((user: ProfileModalUser) => Promise<void>) | null,
): void {
  profileAddFriendHandler = handler;
}

/**
 * Whether a 1:1 talk can be opened for this profile: only a normal
 * user mid (u…) identifies a Talk peer. Square members carry a
 * Square-only member mid (p…) with no mapping to a user mid in the
 * DTOs, so no button is shown for them. Self opens Keepメモ.
 */
export function profileChatTarget(user: ProfileModalUser): "chat" | "keepMemo" | null {
  if (user.isSelf) return "keepMemo";
  // Square bots (v…) have no 1:1 Talk peer either; the u… check
  // already excludes them, isBot is belt-and-braces.
  if (user.isBot) return null;
  return user.mid.startsWith("u") ? "chat" : null;
}

/* profileModal-style profile: background_area / info_area (name_box,
   description_box) / action_area / bottom_box. The background area
   shows the cover image (背景画像) fetched on open; without one it
   falls back to the icon backdrop. Region / birthday are not shown
   (the DTOs do not carry them). */
export function ProfileModal({ user, onClose, onOpenChat, extHost, onEditProfile, onAddFriend }: {
  user: ProfileModalUser;
  onClose: () => void;
  onOpenChat?: (mid: string) => void;
  extHost?: ExtensionHost | null;
  /** Own profile only: opens the profile edit dialog. */
  onEditProfile?: () => void;
  /**
   * Add this user as a friend. Shown only for a non-friend,
   * non-self u… user; falls back to the app-registered handler
   * (setProfileAddFriendHandler) when omitted. Resolving flips
   * the modal to 友だちになりました + トーク; rejecting shows
   * the error in the modal and keeps the button.
   */
  onAddFriend?: (user: ProfileModalUser) => Promise<void>;
}) {
  // Profile opened: TTL-expired contact refreshes in the background
  // (list display never fetches); the modal keeps showing DB data.
  useEffect(() => {
    if (!user.isSelf && !user.isBot && user.mid.startsWith("u")) {
      profileRefreshHandler?.(user.mid);
    }
  }, [user.mid, user.isSelf, user.isBot]);
  // Cover image: fetched on open (backend TTL cache), incl. own
  // profile. Square members (p…) / bots (v…) have no home cover.
  // Null or failure keeps the icon backdrop, never breaks the modal.
  const [coverUrl, setCoverUrl] = useState<string | undefined>(user.backgroundUrl);
  useEffect(() => {
    setCoverUrl(user.backgroundUrl);
    if (user.isBot || !user.mid.startsWith("u") || !profileCoverFetcher) return;
    let alive = true;
    profileCoverFetcher(user.mid)
      .then((url) => { if (alive && url) setCoverUrl(url); })
      .catch(() => { /* keep previous display */ });
    return () => { alive = false; };
  }, [user.mid, user.isBot, user.backgroundUrl]);
  const backgroundUrl = coverUrl ?? user.pictureUrl;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Friend add: idle -> adding -> added / error (retryable).
  const [addState, setAddState] =
    useState<"idle" | "adding" | "added">("idle");
  const [addError, setAddError] = useState("");
  useEffect(() => { setAddState("idle"); setAddError(""); }, [user.mid]);
  const addFriendHandler = onAddFriend ?? profileAddFriendHandler;
  const canAddFriend = !!addFriendHandler && !user.isFriend && !user.isSelf
    && !user.isBot && user.mid.startsWith("u");
  const runAddFriend = async () => {
    if (!addFriendHandler || addState === "adding") return;
    setAddState("adding");
    setAddError("");
    try {
      await addFriendHandler(user);
      setAddState("added");
    } catch (e) {
      setAddState("idle");
      setAddError(
        `友だち追加できませんでした: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };
  return (
    <div class="popup-backdrop modal-wrap" onClick={onClose}>
      <div
        class="profile-modal modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${user.displayName}のプロフィール`}
        data-mid={user.mid}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          class={`profile-background background-area${coverUrl ? " has-cover" : ""}`}
          style={backgroundUrl ? { backgroundImage: `url("${backgroundUrl.replace(/"/g, "%22")}")` } : undefined}
          aria-hidden="true"
        />
        <button type="button" class="popup-close button-close profile-close" aria-label={tt("chat.btn.close.tooltip", "閉じる")} onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
        <div class="profile-content content">
          <div class="profile-info info-area">
            <Avatar name={user.displayName} pictureUrl={user.pictureUrl} size={88} mid={user.mid} />
            <div class="profile-name-box name-box">
              <strong class="profile-name">{user.displayName}</strong>
              {user.isSelf && <span class="profile-self-badge">自分</span>}
              {user.isBot && <span class="profile-self-badge">Bot</span>}
            </div>
            {/* p… (open-chat member) profiles have no status message
                or friend-list row; cut both lines for them. */}
            {!user.mid.startsWith("p") && (
              <div class="profile-description-box description-box">
                {user.statusMessage
                  ? <p class="profile-status description">{user.statusMessage}</p>
                  : <p class="profile-status description muted">ステータスメッセージはありません</p>}
              </div>
            )}
          </div>
          <div class="profile-actions action-area">
            {canAddFriend && addState !== "added" && (
              <button
                type="button"
                class="btn btn-primary profile-action button-action profile-add-friend-button"
                disabled={addState === "adding"}
                onClick={() => void runAddFriend()}
              >
                {addState === "adding"
                  ? "追加中…"
                  : tt("buddy.btn.addBuddy", "友だち追加")}
              </button>
            )}
            {profileChatTarget(user) && (
              <button
                type="button"
                class="btn btn-primary profile-action button-action profile-chat-button"
                onClick={() => {
                  onClose();
                  if (onOpenChat) onOpenChat(user.mid);
                  else if (profileChatOpener) profileChatOpener(user);
                  else navigate(chatPath("chats", user.mid));
                }}
              >
                <Icon name="chats" size={18} />{" "}
                {profileChatTarget(user) === "keepMemo"
                  ? tt("Keep.info.from.keepmemo", "Keepメモ")
                  : tt("buddy.btn.chat", "トーク")}
              </button>
            )}
            {user.isSelf && onEditProfile && (
              <button
                type="button"
                class="btn btn-outline profile-action button-action profile-edit-button"
                onClick={() => { onClose(); onEditProfile(); }}
              >
                プロフィール編集
              </button>
            )}
            {(extHost?.buttonsFor("userMenu") ?? []).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button"
                class="btn btn-outline profile-action button-action ext-touch-btn"
                title={b.extName}
                onClick={() => extHost?.clickButton(b.extId, b.buttonId, {
                  location: "userMenu",
                  userMid: user.mid,
                  user: toLineContact({
                    mid: user.mid, displayName: user.displayName,
                    statusMessage: user.statusMessage, pictureUrl: user.pictureUrl,
                    isFriend: Boolean(user.isFriend),
                  }),
                  target: { kind: "user", data: toLineContact({
                    mid: user.mid, displayName: user.displayName,
                    statusMessage: user.statusMessage, pictureUrl: user.pictureUrl,
                    isFriend: Boolean(user.isFriend),
                  }) },
                })}>
                {b.label}
              </button>
            ))}
          </div>
          {addState === "added" && (
            <p class="profile-add-friend-done" role="status">友だちになりました</p>
          )}
          {addError && (
            <p class="profile-add-friend-error" role="alert">{addError}</p>
          )}
          <div class="profile-bottom bottom-box">
            <dl class="profile-meta">
              <dt>mid</dt>
              <dd class="mono">{user.mid}</dd>
              {!user.isSelf && !user.isBot && !user.mid.startsWith("p") && (
                <>
                  <dt>{tt("menu.menubar.view.friend", "友だち")}</dt>
                  <dd>{user.isFriend || addState === "added" ? tt("menu.menubar.view.friend", "友だち") : "友だち一覧にいません"}</dd>
                </>
              )}
              {user.isBot && (
                <>
                  <dt>種別</dt>
                  <dd>オープンチャット Bot</dd>
                </>
              )}
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
}
