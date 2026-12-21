// Note (ノート) UI for group chats and Square chats — a linejs-app
// addition (the official extension has no note surface either).
// Routes: #/notes/group/:chatMid[...] and
// #/notes/square/:squareMid/:squareChatMid[...] (see router.ts).
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import {
  NOTE_PAGE_SIZE,
  type LineBackend,
  type NoteDto,
  type NoteLinkPreviewDto,
  type NoteScope,
  type ProfileDto,
} from "../backend/types";
import { Icon } from "./icons";
import {
  Avatar,
  EmptyState,
  ErrorBox,
  ProfileModal,
  Spinner,
  type ProfileModalUser,
} from "./components";
import { errText, formatDateLabel, formatTime, tt } from "./format";
import { navigate, noteEditPath, noteNewPath, notePath, notesPath } from "./router";
import { invalidateNotesCache, loadNotesCache, saveNotesCache } from "./ui-cache";

interface Props {
  backend: LineBackend;
  scope: NoteScope;
  view: "list" | "new" | "detail" | "edit";
  postId?: string;
  profile: ProfileDto;
  /** Chat / Square-chat name for the header, when known. */
  title?: string;
  /** Back to the originating room. */
  onBack: () => void;
}

const formatWhen = (ts: number) => (ts ? `${formatDateLabel(ts)} ${formatTime(ts)}` : "");

/**
 * Placeholder for a note with no text (media-only etc.). Note media
 * itself is never displayed; hasMedia only picks this label.
 */
const emptyNoteLabel = (note: NoteDto) => (note.hasMedia ? "（メディア）" : "（本文なし）");

/** List-card title/body: first non-empty line, then the rest. */
function noteCardText(note: NoteDto): { title: string; body: string } {
  if (!note.text.trim()) return { title: emptyNoteLabel(note), body: "" };
  const lines = note.text.split("\n");
  const titleIndex = lines.findIndex((line) => line.trim());
  return {
    title: lines[titleIndex],
    body: lines.slice(titleIndex + 1).join("\n").trim(),
  };
}


/**
 * URL preview card (additionalContents). Only http/https links
 * open, in a new tab with noopener; other schemes render as a
 * plain (non-link) card. In the list the card sits inside the
 * note-card <button>, so it must not be an <a> there.
 */
function NoteLinkPreview({ preview, asLink }: { preview: NoteLinkPreviewDto; asLink: boolean }) {
  let host = preview.siteName ?? "";
  let safeUrl = "";
  try {
    const u = new URL(preview.url);
    if (u.protocol === "http:" || u.protocol === "https:") safeUrl = u.href;
    if (!host) host = u.hostname;
  } catch { /* keep host from siteName, no link */ }
  const inner = (
    <>
      {preview.title && <span class="note-link-title">{preview.title}</span>}
      {preview.description && <span class="note-link-desc">{preview.description}</span>}
      <span class="note-link-host">{host || preview.url}</span>
    </>
  );
  if (asLink && safeUrl) {
    return (
      <a class="note-link-preview" href={safeUrl} target="_blank" rel="noopener noreferrer">
        {inner}
      </a>
    );
  }
  return <span class="note-link-preview">{inner}</span>;
}

export function NotesPage({ backend, scope, view, postId, profile, title, onBack }: Props) {
  const [notes, setNotes] = useState<NoteDto[] | null>(null);
  // List paging: a full first page (NOTE_PAGE_SIZE) may have an
  // older page, appended on scroll to the bottom. Only the first
  // page is cached; appended pages are refetched per visit.
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState("");
  const loadingMoreRef = useRef(false);
  const listGenRef = useRef(0);
  const listBodyRef = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState<NoteDto | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [formText, setFormText] = useState("");
  const [commentText, setCommentText] = useState("");
  const [profileUser, setProfileUser] = useState<ProfileModalUser | null>(null);
  const openAuthor = (mid: string, name: string) =>
    setProfileUser({
      mid,
      displayName: name,
      isSelf: mid === profile.mid,
      isFriend: false,
    });

  const loadList = useCallback(async () => {
    // Invalidate any in-flight load-more from a previous list.
    listGenRef.current++;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setMoreError("");
    setHasMore(false);
    setError("");
    // Within the cache TTL the list is served without a refetch;
    // mutations below invalidate the scope first. The cache holds
    // only the first page; a full cached page can still page on.
    const cached = await loadNotesCache(profile.mid, scope);
    if (cached) {
      setNotes(cached);
      setHasMore(cached.length === NOTE_PAGE_SIZE);
      return;
    }
    setNotes(null);
    try {
      const loaded = await backend.listNotes(scope);
      setNotes(loaded);
      setHasMore(loaded.length === NOTE_PAGE_SIZE);
      void saveNotesCache(profile.mid, scope, loaded);
    } catch (e) {
      setError(errText(e));
      setNotes([]);
    }
  }, [backend, profile.mid, scope.kind, scope.chatMid]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || !notes?.length) return;
    const last = notes[notes.length - 1];
    const gen = listGenRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setMoreError("");
    try {
      const page = await backend.listNotes(scope, {
        postId: last.postId,
        updatedAt: last.updatedAt,
      });
      if (gen !== listGenRef.current) return;
      const seen = new Set(notes.map((n) => n.postId));
      const fresh = page.filter((n) => !seen.has(n.postId));
      if (fresh.length) setNotes([...notes, ...fresh]);
      // End of list: a short page, or a page with nothing new
      // (cursor not advancing server-side) — stop either way.
      setHasMore(page.length === NOTE_PAGE_SIZE && fresh.length > 0);
    } catch (e) {
      if (gen !== listGenRef.current) return;
      // Keep the loaded list; surface the failure with a retry.
      setMoreError(`ノートを追加取得できませんでした: ${errText(e)}`);
    } finally {
      if (gen === listGenRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [backend, scope.kind, scope.chatMid, hasMore, notes]);

  const onListScroll = (e: Event) => {
    const el = e.currentTarget as HTMLDivElement;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) void loadMore();
  };

  // A full page that does not overflow the viewport never scrolls;
  // fetch the next page until it does (or the list ends).
  useEffect(() => {
    if (view !== "list" || !hasMore || loadingMore || moreError) return;
    const el = listBodyRef.current;
    if (el && el.clientHeight > 0 && el.scrollHeight - el.clientHeight < 240) {
      void loadMore();
    }
  }, [view, hasMore, loadingMore, moreError, notes, loadMore]);

  const loadDetail = useCallback(async () => {
    if (!postId) return;
    setError("");
    setNote(null);
    try {
      // Comments are embedded in the note; no comment-list fetch.
      const loaded = await backend.getNote(scope, postId);
      setNote(loaded);
      setFormText(loaded.text);
    } catch (e) {
      setError(errText(e));
    }
  }, [backend, scope.kind, scope.chatMid, postId]);

  useEffect(() => {
    setNotice("");
    if (view === "list") void loadList();
    else if (view === "detail" || view === "edit") void loadDetail();
    else {
      setFormText("");
    }
  }, [view, loadList, loadDetail]);

  const run = async (fn: () => Promise<void>, failLabel: string) => {
    setBusy(true);
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setNotice(`${failLabel}: ${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const input = { text: formText };
      if (view === "new") {
        const created = await backend.createNote(scope, input);
        await invalidateNotesCache(profile.mid, scope);
        navigate(notePath(scope, created.postId));
      } else if (postId) {
        await backend.updateNote(scope, postId, input);
        await invalidateNotesCache(profile.mid, scope);
        navigate(notePath(scope, postId));
      }
    }, "ノートを保存できませんでした");

  const remove = () => {
    if (!postId || !window.confirm("このノートを削除しますか？")) return;
    void run(async () => {
      await backend.deleteNote(scope, postId);
      await invalidateNotesCache(profile.mid, scope);
      navigate(notesPath(scope));
    }, "ノートを削除できませんでした");
  };

  const toggleLike = () => {
    if (!note || !postId) return;
    void run(async () => {
      const updated = note.likedByMe
        ? await backend.unlikeNote(scope, postId)
        : await backend.likeNote(scope, postId);
      setNote(updated);
      void invalidateNotesCache(profile.mid, scope);
    }, "いいねできませんでした");
  };

  const submitComment = () => {
    if (!postId || !commentText.trim()) return;
    void run(async () => {
      const created = await backend.createNoteComment(scope, postId, commentText);
      void invalidateNotesCache(profile.mid, scope);
      setNote((prev) =>
        prev
          ? { ...prev, comments: [...prev.comments, created], commentCount: prev.commentCount + 1 }
          : prev,
      );
      setCommentText("");
    }, "コメントできませんでした");
  };

  const header = (backLabel: string, back: () => void) => (
    <header class="notes-header">
      <button type="button" class="btn btn-ghost" onClick={back} aria-label={tt("common.btn.back", "戻る")}>
        <Icon name="back" size={16} /> {backLabel}
      </button>
      <div class="room-title">
        <span class="room-name"><Icon name="note" size={18} />  {tt("talk.menu.notes", "ノート")}</span>
        {title && <span class="room-sub">{title}</span>}
      </div>
      {view === "list" && (
        <button type="button" class="btn btn-primary btn-small" onClick={() => navigate(noteNewPath(scope))}>
          新規作成
        </button>
      )}
    </header>
  );

  if (view === "new" || view === "edit") {
    const back = () => navigate(view === "new" || !postId ? notesPath(scope) : notePath(scope, postId));
    return (
      <section class="notes-page" aria-label={tt("talk.menu.notes", "ノート")}>
        {header(view === "new" ? "ノート一覧" : tt("talk.menu.notes", "ノート"), back)}
        <div class="notes-body">
          {error && <ErrorBox message={error} onRetry={() => void loadDetail()} />}
          {view === "edit" && !note && !error && <Spinner />}
          {(view === "new" || note) && (
            <form
              class="note-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label class="field">
                <span>本文</span>
                <textarea
                  rows={10}
                  value={formText}
                  placeholder="ノートの本文"
                  onInput={(e) => setFormText((e.currentTarget as HTMLTextAreaElement).value)}
                />
              </label>
              {notice && <div class="error-box" role="alert">{notice}</div>}
              <footer class="settings-footer footer">
                <div class="button-group">
                  <button type="button" class="btn btn-outline button-cancel" disabled={busy} onClick={back}>
                    
                    {tt("common.btn.cancel", "キャンセル")}
                  </button>
                  <button type="submit" class="btn btn-primary button-confirm" disabled={busy || !formText.trim()}>
                    {busy ? tt("keep.desc.saving", "保存中...") : tt("common.btn.save", "保存")}
                  </button>
                </div>
              </footer>
            </form>
          )}
        </div>
      </section>
    );
  }

  if (view === "detail") {
    const own = note?.authorMid === profile.mid;
    return (
      <section class="notes-page" aria-label={tt("talk.menu.notes", "ノート")}>
        {header("ノート一覧", () => navigate(notesPath(scope)))}
        {profileUser && (
          <ProfileModal user={profileUser} onClose={() => setProfileUser(null)} />
        )}
        <div class="notes-body">
          {error && <ErrorBox message={error} onRetry={() => void loadDetail()} />}
          {!note && !error && <Spinner />}
          {note && (
            <article class="note-detail">
              <div class="note-meta">
                <button
                  type="button"
                  class="note-author-button"
                  aria-label={`${note.authorName}のプロフィール`}
                  onClick={() => openAuthor(note.authorMid, note.authorName)}
                >
                  <Avatar name={note.authorName} pictureUrl={note.authorPictureUrl} size={28} mid={note.authorMid} />
                  <span>{note.authorName}</span>
                </button>
                <span class="muted">{formatWhen(note.createdAt)}</span>
                {note.updatedAt > note.createdAt && (
                  <span class="muted">（更新 {formatWhen(note.updatedAt)}）</span>
                )}
              </div>
              <div class={`note-body-text${note.text.trim() ? "" : " muted"}`}>
                {note.text.trim() ? note.text : emptyNoteLabel(note)}
              </div>
              {note.linkPreview && <NoteLinkPreview preview={note.linkPreview} asLink />}
              <div class="note-actions">
                <button
                  type="button"
                  class={`btn btn-outline btn-small ${note.likedByMe ? "note-liked" : ""}`}
                  aria-pressed={note.likedByMe}
                  disabled={busy}
                  onClick={toggleLike}
                >
                  <Icon name="heart" size={14} />  {tt("timeline.footer.like", "いいね")} {note.likeCount}
                </button>
                <span class="muted"><Icon name="comment" size={14} /> コメント {note.commentCount}</span>
                {own && postId && (
                  <>
                    <button type="button" class="btn btn-ghost btn-small" onClick={() => navigate(noteEditPath(scope, postId))}>
                      
                      {tt("keep.label.edit", "編集")}
                    </button>
                    <button type="button" class="btn btn-ghost btn-small note-delete" disabled={busy} onClick={remove}>
                      
                      {tt("common.menu.delete", "削除")}
                    </button>
                  </>
                )}
              </div>
              {notice && <div class="error-box" role="alert">{notice}</div>}
              <section class="note-comments" aria-label="コメント">
                <h3>コメント</h3>
                {note.comments.length === 0 && <EmptyState text="コメントはまだありません" />}
                {note.comments.map((comment) => (
                  <div key={comment.commentId} class="note-comment">
                    <button
                      type="button"
                      class="note-author-button"
                      aria-label={`${comment.authorName}のプロフィール`}
                      onClick={() => openAuthor(comment.authorMid, comment.authorName)}
                    >
                      <Avatar name={comment.authorName} pictureUrl={comment.authorPictureUrl} size={32} mid={comment.authorMid} />
                    </button>
                    <div class="note-comment-main">
                      <div class="note-meta">
                        <button
                          type="button"
                          class="note-author-name"
                          onClick={() => openAuthor(comment.authorMid, comment.authorName)}
                        >
                          {comment.authorName}
                        </button>
                        <span class="muted">{formatWhen(comment.createdAt)}</span>
                      </div>
                      <div class="note-comment-text">{comment.text}</div>
                    </div>
                  </div>
                ))}
                <form
                  class="note-comment-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitComment();
                  }}
                >
                  <input
                    value={commentText}
                    placeholder={tt("timeline.comment.hint", "コメントを入力")}
                    aria-label={tt("timeline.comment.hint", "コメントを入力")}
                    onInput={(e) => setCommentText((e.currentTarget as HTMLInputElement).value)}
                  />
                  <button type="submit" class="btn btn-primary btn-small" disabled={busy || !commentText.trim()}>
                    
                    {tt("msgbox.btn.send", "送信")}
                  </button>
                </form>
              </section>
            </article>
          )}
        </div>
      </section>
    );
  }

  return (
    <section class="notes-page" aria-label={tt("talk.menu.notes", "ノート")}>
      {header("トークに戻る", onBack)}
      <div class="notes-body" ref={listBodyRef} onScroll={onListScroll}>
        {error && <ErrorBox message={error} onRetry={() => void loadList()} />}
        {notes === null && !error && <Spinner />}
        {notes !== null && notes.length === 0 && !error && (
          <EmptyState text="ノートはまだありません。「新規作成」から書けます。" />
        )}
        <div class="note-list">
          {(notes ?? []).map((item) => {
            const card = noteCardText(item);
            return (
              <button
                key={item.postId}
                type="button"
                class="note-card"
                onClick={() => navigate(notePath(scope, item.postId))}
              >
                <span class="note-card-title">{card.title}</span>
                {card.body && <span class="note-card-body">{card.body}</span>}
                {item.linkPreview && <NoteLinkPreview preview={item.linkPreview} asLink={false} />}
                <span class="note-card-meta">
                  {item.authorName} ・ {formatWhen(item.updatedAt)} ・ <Icon name="heart" size={12} /> {item.likeCount} ・ <Icon name="comment" size={12} /> {item.commentCount}
                </span>
              </button>
            );
          })}
        </div>
        {loadingMore && <div class="muted note-list-more">読み込み中...</div>}
        {moreError && (
          <div class="error-box" role="alert">
            {moreError}{" "}
            <button
              type="button"
              class="btn btn-outline btn-small"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              再試行
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
