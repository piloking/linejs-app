import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { BackendEvent, ChatDto, LineBackend, MessageDto, ProfileDto, UserDto } from "../backend/types";
import type { ConnectionSettings } from "../backend/types";
import type { UiSettings } from "../state/settings";
import { Avatar, ErrorBox, LockIcon, Spinner } from "./components";
import { errText, formatDateLabel, formatDuration, formatSize, formatTime, sameDay, tt } from "./format";
import type { ExtensionHost } from "../extensions/host";
import { renderMarkdown } from "../extensions/markdown";
import { toLineMessage, toSquareMessage } from "../extensions/normalize";
import type { RenderMessageResult } from "../extensions/types";
import { Picker } from "./Picker";
import { FlexMessageView } from "./FlexMessage";
import { Icon } from "./icons";
import { useVirtualList } from "./virtual";

export interface IncomingEvent { seq: number; event: BackendEvent }

interface Props {
  backend: LineBackend;
  chatMid: string;
  chat?: ChatDto;
  profile: ProfileDto;
  friends: UserDto[];
  /** "square" loads history via listSquareMessages and drops group-E2EE UI. */
  kind?: "talk" | "square";
  /** Square members for sender-name resolution (takes precedence over friends). */
  members?: UserDto[];
  /** Extra header subtitle (e.g. the Square name for a Square chat). */
  subtitle?: string;
  /** When set, a ノート button is shown in the header. */
  onOpenNotes?: () => void;
  ui: UiSettings;
  conn: ConnectionSettings;
  incoming: IncomingEvent[];
  onBack: () => void;
  onRead: (chatMid: string) => void;
  extHost?: ExtensionHost | null;
  extTick?: number;
  nameOverrides?: Map<string, string>;
}

const REACTIONS = ["❤️", "👍", "😂", "😮", "😢", "🙏"];


const KIND_LABEL: Record<string, string> = {
  image: "画像", video: "動画", audio: "音声", file: "ファイル",
  location: "位置情報", contact: "連絡先", call: "通話", unknown: "メッセージ",
};

export function TalkRoom({ backend, chatMid, chat, profile, friends, kind = "talk", members, subtitle, onOpenNotes, ui, conn, incoming, onBack, onRead, extHost, extTick, nameOverrides }: Props) {
  const [messages, setMessages] = useState<MessageDto[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState<"none" | "sticker" | "emoji">("none");
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [selectedMentions, setSelectedMentions] = useState<{ mid: string; name: string }[]>([]);
  const [pendingLineEmojis, setPendingLineEmojis] = useState<{ productId: string; sticonId: string }[]>([]);
  const [cursorPos, setCursorPos] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stickBottomRef = useRef(true);
  const lastSeqRef = useRef(incoming[incoming.length - 1]?.seq ?? 0);

  const nameOf = useCallback((mid: string): string => {
    const override = nameOverrides?.get(mid);
    if (override) return override;
    if (mid === profile.mid) return profile.displayName;
    return members?.find((f) => f.mid === mid)?.displayName
      ?? friends.find((f) => f.mid === mid)?.displayName
      ?? (chat?.type === "user" && chat.mid === mid ? chat.name : mid.slice(0, 8));
  }, [members, friends, profile, chat, nameOverrides]);
  const avatarOf = useCallback((mid: string): string | undefined => {
    if (mid === profile.mid) return profile.pictureUrl;
    return members?.find((f) => f.mid === mid)?.pictureUrl
      ?? friends.find((f) => f.mid === mid)?.pictureUrl
      ?? (chat?.mid === mid ? chat.pictureUrl : undefined);
  }, [members, friends, profile, chat]);

  const title = chat?.name ?? friends.find((f) => f.mid === chatMid)?.displayName ?? (chatMid === profile.mid ? profile.displayName : chatMid.slice(0, 12));

  const markReadThroughHooks = useCallback((messageId: string) => {
    const send = extHost
      ? extHost.markRead(chatMid, messageId)
      : backend.markRead(chatMid, messageId);
    send.catch(() => { /* best effort */ });
  }, [backend, chatMid, extHost]);

  const markReadLatest = useCallback((list: MessageDto[]) => {
    const last = list[list.length - 1];
    if (last) {
      markReadThroughHooks(last.id);
      onRead(chatMid);
    }
  }, [chatMid, onRead, markReadThroughHooks]);

  const load = useCallback(async () => {
    setError("");
    setMessages(null);
    stickBottomRef.current = true;
    try {
      const page = kind === "square" ? await backend.listSquareMessages(chatMid) : await backend.listMessages(chatMid);
      setMessages(page.messages);
      setCursor(page.nextCursor);
      markReadLatest(page.messages);
    } catch (e) {
      setError(errText(e));
      setMessages([]);
    }
  }, [backend, chatMid, kind, markReadLatest]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setReplyTo(null); setMenuFor(null); setPicker("none"); }, [chatMid]);

  // Live events forwarded from App's single backend.subscribe() (queued:
  // synchronous event pairs must not overwrite each other).
  useEffect(() => {
    for (const item of incoming) {
      if (item.seq <= lastSeqRef.current) continue;
      lastSeqRef.current = item.seq;
      const ev = item.event;
      if (ev.type === "message" && ev.message.chatMid === chatMid) {
        setMessages((prev) => {
          if (!prev) return [ev.message];
          if (prev.some((m) => m.id === ev.message.id)) return prev;
          return [...prev, ev.message];
        });
        if (ev.message.fromMid !== profile.mid) {
          markReadThroughHooks(ev.message.id);
          onRead(chatMid);
        }
      } else if (ev.type === "message-updated" && ev.message.chatMid === chatMid) {
        setMessages((prev) => prev?.map((m) => (m.id === ev.message.id ? ev.message : m)) ?? prev);
      }
    }
  }, [incoming, chatMid, backend, onRead, profile.mid, markReadThroughHooks]);

  const loadOlder = useCallback(async () => {
    if (!cursor || loadingOlder) return;
    setLoadingOlder(true);
    setHistoryError("");
    try {
      const page = kind === "square" ? await backend.listSquareMessages(chatMid, cursor) : await backend.listMessages(chatMid, cursor);
      stickBottomRef.current = false;
      setMessages((prev) => {
        const seen = new Set((prev ?? []).map((m) => m.id));
        return [...page.messages.filter((m) => !seen.has(m.id)), ...(prev ?? [])];
      });
      setCursor(page.nextCursor);
    } catch (e) {
      setHistoryError(errText(e));
    } finally {
      setLoadingOlder(false);
    }
  }, [backend, chatMid, cursor, kind, loadingOlder]);
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;

  // Virtualized message list: only the visible window + overscan is in
  // the DOM. Heights are estimated by kind/text length, then measured.
  const messageKeys = useMemo(() => (messages ?? []).map((m) => m.id), [messages]);
  const estimateMessageHeight = useCallback((index: number) => {
    const m = (messages ?? [])[index];
    if (!m) return 64;
    const prev = (messages ?? [])[index - 1];
    const dateH = !prev || !sameDay(prev.createdAt, m.createdAt) ? 36 : 0;
    if (m.kind === "system") return dateH + 36;
    if (m.kind === "sticker") return dateH + 150;
    if (m.kind === "flex") return dateH + 280;
    if (["image", "video", "audio", "file"].includes(m.kind)) return dateH + 200;
    const len = (m.text ?? "").length;
    const lines = Math.max(1, Math.ceil(len / 28) + (m.text?.split("\n").length ?? 1) - 1);
    return dateH + 52 + lines * 22 + ((m.reactions?.length ?? 0) > 0 ? 30 : 0);
  }, [messages]);
  const virtual = useVirtualList({
    keys: messageKeys,
    estimateHeight: estimateMessageHeight,
    stickBottomRef,
    onNearTop: () => { void loadOlderRef.current(); },
    onScrollState: ({ atBottom }) => { stickBottomRef.current = atBottom; },
  });

  const appendOwn = (m: MessageDto) => {
    stickBottomRef.current = true;
    setMessages((prev) => (prev?.some((x) => x.id === m.id) ? prev : [...(prev ?? []), m]));
  };


  const send = async () => {
    let body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setNotice("");
    try {
      if (extHost) {
        const verdict = await extHost.beforeSend({
          chatMid,
          text: body,
          memberCount: chat?.memberCount ?? members?.length,
          square: kind === "square",
        });
        if (verdict.action === "cancel") {
          setNotice("拡張機能により送信がキャンセルされました");
          return;
        }
        if (verdict.action === "modify" && verdict.text !== undefined) body = verdict.text;
      }
      const mentions = selectedMentions.filter((mn) => body.includes(`@${mn.name}`));
      const m = kind === "square"
        ? await backend.sendSquareText(chatMid, body, {
            ...(replyTo ? { replyToId: replyTo.id } : {}),
            ...(mentions.length ? { mentions } : {}),
            ...(pendingLineEmojis.length ? { lineEmojis: pendingLineEmojis } : {}),
          })
        : await backend.sendText(chatMid, body, {
            ...(replyTo ? { replyToId: replyTo.id } : {}),
            ...(mentions.length ? { mentions } : {}),
            ...(pendingLineEmojis.length ? { lineEmojis: pendingLineEmojis } : {}),
          });
      appendOwn(m);
      setText("");
      setSelectedMentions([]);
      setPendingLineEmojis([]);
      setReplyTo(null);
      textareaRef.current?.focus();
    } catch (e) {
      setNotice(`送信できませんでした: ${errText(e)}`);
    } finally {
      setSending(false);
    }
  };

  const sendSticker = async (packageId: string, stickerId: string) => {
    setNotice("");
    try {
      appendOwn(await backend.sendSticker(chatMid, packageId, stickerId));
      setPicker("none");
    } catch (e) {
      setNotice(`スタンプを送信できませんでした: ${errText(e)}`);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.isComposing || (e as KeyboardEvent & { keyCode?: number }).keyCode === 229) return;
    const shouldSend = ui.sendKey === "enter" ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (shouldSend) { e.preventDefault(); void send(); }
  };

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    if (!el) { setText((v) => v + emoji); return; }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    setText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + emoji.length, start + emoji.length); });
  };

  const insertLineEmoji = (productId: string, sticonId: string) => {
    setPendingLineEmojis((prev) => [...prev, { productId, sticonId }]);
    insertEmoji("(emoji)");
  };

  // Mention completion: "@query" immediately before the cursor.
  const mentionQuery = useMemo(() => {
    const before = text.slice(0, cursorPos);
    const match = before.match(/@([^@\s]*)$/);
    return match ? match[1] : null;
  }, [text, cursorPos]);
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const pool = kind === "square" ? (members ?? []) : friends;
    const q = mentionQuery.toLowerCase();
    return pool
      .filter((u) => u.mid !== profile.mid && u.displayName.toLowerCase().includes(q))
      .slice(0, 8);
  }, [mentionQuery, kind, members, friends, profile.mid]);
  const applyMention = (user: UserDto) => {
    const before = text.slice(0, cursorPos).replace(/@([^@\s]*)$/, `@${user.displayName} `);
    const next = before + text.slice(cursorPos);
    setText(next);
    setSelectedMentions((prev) => [...prev.filter((m) => m.mid !== user.mid), { mid: user.mid, name: user.displayName }]);
    setCursorPos(before.length);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) { el.focus(); el.setSelectionRange(before.length, before.length); }
    });
  };

  const act = async (fn: () => Promise<void>, failLabel: string) => {
    setMenuFor(null);
    try { await fn(); } catch (e) { setNotice(`${failLabel}: ${errText(e)}`); }
  };

  const byId = useMemo(() => new Map((messages ?? []).map((m) => [m.id, m])), [messages]);

  // Extension render decorations (badges / markdown / preserved unsent text).
  const [decorations, setDecorations] = useState<Map<string, RenderMessageResult>>(new Map());
  useEffect(() => {
    if (!extHost || !extHost.hasRenderHooks() || !messages?.length) {
      setDecorations(new Map());
      return;
    }
    let cancelled = false;
    void Promise.all(messages.map(async (m) => [m.id, await extHost.renderMessage(m)] as const))
      .then((entries) => { if (!cancelled) setDecorations(new Map(entries)); })
      .catch(() => { /* decorations are best effort */ });
    return () => { cancelled = true; };
  }, [extHost, extTick, messages]);

  // Edge swipe-right to go back (mobile folded layout).
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0];
    touchStartRef.current = t && t.clientX < 32 ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (start && t && t.clientX - start.x > 70 && Math.abs(t.clientY - start.y) < 60) onBack();
  };

  const download = async (m: MessageDto) => {
    try {
      const blob = await backend.downloadMedia(m);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = m.media?.fileName ?? `media-${m.id}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      setNotice(`メディアを取得できませんでした: ${errText(e)}`);
    }
  };

  const renderBody = (m: MessageDto) => {
    const deco = decorations.get(m.id);
    const badges = deco?.badges?.length ? (
      <span class="ext-badges">{deco.badges.map((b) => <span key={b} class="ext-badge-chip">[{b}]</span>)}</span>
    ) : null;
    if (m.unsent) {
      if (deco?.text) {
        return (
          <span class="msg-text ext-unsent-kept">
            {badges}
            {deco.markdown
              ? <span class="md-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(deco.text) }} />
              : deco.text}
          </span>
        );
      }
      return <span class="unsent-text">{badges}送信を取り消しました</span>;
    }
    if (m.e2eeState === "failed" || m.e2eeState === "no-key") {
      return (
        <span class="e2ee-warning" role="alert">
          <Icon name="errorItem" size={16} /> {m.e2eeState === "no-key" ? "復号鍵がなく、このメッセージを表示できません。" : "このメッセージを復号できませんでした。"}
          {m.text ? <span class="e2ee-raw">{m.text}</span> : null}
        </span>
      );
    }
    if (m.kind === "flex" && m.flex) {
      return <FlexMessageView message={m} onNotice={setNotice} />;
    }
    if (m.kind === "sticker" && m.sticker) {
      return (
        <img class="sticker-img" src={m.sticker.imageUrl} alt="スタンプ" loading="lazy" referrerPolicy="no-referrer" />
      );
    }
    if (["image", "video", "audio", "file"].includes(m.kind)) {
      return (
        <span class="media-placeholder">
          {m.media?.previewUrl && m.kind === "image" && (
            <img class="media-preview" src={m.media.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
          )}
          <span class="media-kind">{KIND_LABEL[m.kind] ?? m.kind}</span>
          {m.media?.fileName && <span class="media-name">{m.media.fileName}</span>}
          <span class="media-meta">
            {[formatSize(m.media?.size), formatDuration(m.media?.durationSec)].filter(Boolean).join(" / ")}
          </span>
          {conn.obsMode === "disabled" ? (
            <span class="media-note">OBS無効のためメディア本体を取得できません（設定 &gt; 接続設定で変更できます）</span>
          ) : (
            <button type="button" class="btn btn-small btn-outline" onClick={() => void download(m)}>ダウンロード</button>
          )}
          {m.text && <span class="media-caption">{m.text}</span>}
        </span>
      );
    }
    if (m.text) {
      if (deco?.markdown) {
        return (
          <span class="msg-text">
            {badges}
            <span class="md-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(deco.text ?? m.text) }} />
          </span>
        );
      }
      if (!deco?.text && m.decorations?.length) {
        return (
          <span class="msg-text">
            {badges}
            {m.decorations.map((seg, i) => {
              if (seg.emoji) {
                return <img key={i} class="line-emoji-img" src={seg.emoji.url} alt={seg.text} loading="lazy" referrerPolicy="no-referrer" />;
              }
              if (seg.mention) {
                return (
                  <span
                    key={i}
                    class={`mention ${seg.mention.self ? "mention-self" : ""}`}
                    role="button"
                    tabIndex={0}
                    title={seg.mention.all ? "全員へのメンション" : nameOf(seg.mention.mid ?? "")}
                    onClick={() => setNotice(seg.mention?.all ? "@All（全員）" : nameOf(seg.mention?.mid ?? ""))}
                  >{seg.text}</span>
                );
              }
              return <span key={i}>{seg.text}</span>;
            })}
          </span>
        );
      }
      return <span class="msg-text">{badges}{deco?.text ?? m.text}</span>;
    }
    return <span class="msg-text muted">[{KIND_LABEL[m.kind] ?? m.kind}]</span>;
  };

  return (
    <section class="talk-room" aria-label={title} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <header class="room-header">
        <button type="button" class="btn btn-ghost room-back" onClick={onBack} aria-label="戻る"><Icon name="back" /></button>
        <Avatar name={title} pictureUrl={chat?.pictureUrl ?? avatarOf(chatMid)} size={36} />
        <div class="room-title">
          <span class="room-name">{title}</span>
          {subtitle && <span class="room-sub">{subtitle}</span>}
          {chat?.memberCount != null && chat.type !== "user" && <span class="room-sub">{chat.memberCount}人</span>}
          {kind === "talk" && chat?.type === "group" && <span class="room-sub">{tt("chat.group.msg.e2ee.guide", "Letter Sealingが適用されています").replace("\n", "")}</span>}
        </div>
        {(extHost?.buttonsFor("chatHeader") ?? []).map((b) => (
          <button key={`${b.extId}:${b.buttonId}`} type="button" class="btn btn-ghost btn-small ext-touch-btn"
            title={b.extName}
            onClick={() => extHost?.clickButton(b.extId, b.buttonId, { location: "chatHeader", chatMid, square: kind === "square" })}>
            {b.label}
          </button>
        ))}
        {onOpenNotes && (
          <button type="button" class="btn btn-ghost btn-small room-notes-btn" onClick={onOpenNotes}>
            <Icon name="note" size={16} /> ノート
          </button>
        )}
      </header>

      <div class="room-scroll" ref={virtual.scrollRef}>
        {error && <ErrorBox message={error} onRetry={() => void load()} />}
        {messages === null && <Spinner />}
        {cursor && (
          <div class="load-older">
            <button type="button" class="btn btn-ghost btn-small" disabled={loadingOlder} onClick={() => void loadOlder()}>
              {loadingOlder ? "読み込み中..." : tt("chat.label.showPrev", "以前のトークを表示")}
            </button>
          </div>
        )}
        {historyError && (
          <div class="history-error" role="alert">
            履歴を取得できませんでした: {historyError}{" "}
            <button type="button" class="btn btn-ghost btn-small" onClick={() => void loadOlder()}>再試行</button>
          </div>
        )}
        {!cursor && messages !== null && messages.length > 0 && (
          <div class="history-end">これ以上前の履歴はありません</div>
        )}
        {messages !== null && messages.length === 0 && !error && (
          <div class="empty-state">{tt("buddylist.chooseFriend.empty.desc", "トークを始めよう!")}</div>
        )}
        <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
          <div class="virtual-window" style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}>
        {(messages ?? []).slice(virtual.range.start, virtual.range.end).map((m, offset) => {
          const i = virtual.range.start + offset;
          const prev = (messages ?? [])[i - 1];
          const showDate = !prev || !sameDay(prev.createdAt, m.createdAt);
          const own = m.fromMid === profile.mid;
          const quoted = m.replyToId ? byId.get(m.replyToId) : undefined;
          const reactionCounts = new Map<string, number>();
          for (const r of m.reactions ?? []) reactionCounts.set(r.reaction, (reactionCounts.get(r.reaction) ?? 0) + 1);
          if (m.kind === "system") {
            return (
              <div key={m.id} ref={virtual.measureRef(m.id)} class="virtual-item">
                {showDate && <div class="date-separator"><span>{formatDateLabel(m.createdAt)}</span></div>}
                <div class="system-msg"><span>{m.text ?? ""}</span></div>
              </div>
            );
          }
          return (
            <div key={m.id} ref={virtual.measureRef(m.id)} class="virtual-item">
              {showDate && <div class="date-separator"><span>{formatDateLabel(m.createdAt)}</span></div>}
              <div class={`msg-row ${own ? "own" : "other"}`}>
                {!own && <Avatar name={nameOf(m.fromMid)} pictureUrl={avatarOf(m.fromMid)} size={36} />}
                <div class="msg-col">
                  {!own && (kind === "square" || chat?.type !== "user") && <div class="msg-sender">{nameOf(m.fromMid)}</div>}
                  <div class="msg-line">
                    {own && (
                      <span class="msg-meta">
                        {m.readByCount != null && m.readByCount > 0 && (
                          <span class="read-count">{tt("chat.msg.read", "既読")}{m.readByCount > 1 ? ` ${m.readByCount}` : ""}</span>
                        )}
                        <span class="msg-time">{formatTime(m.createdAt)}</span>
                        {m.e2eeState === "decrypted" && <LockIcon title="Letter Sealingで復号済み" />}
                      </span>
                    )}
                    <div class={`bubble ${own ? "bubble-own" : "bubble-other"} ${m.kind === "sticker" && !m.unsent ? "bubble-sticker" : ""} ${m.kind === "flex" && !m.unsent ? "bubble-flex" : ""}`}>
                      {m.replyToId && (
                        <div class="reply-quote">
                          <span class="reply-quote-name">{quoted ? nameOf(quoted.fromMid) : "返信先"}</span>
                          <span class="reply-quote-text">{quoted ? (quoted.text ?? `[${KIND_LABEL[quoted.kind] ?? quoted.kind}]`) : "返信先メッセージを表示できません"}</span>
                        </div>
                      )}
                      {renderBody(m)}
                    </div>
                    {!own && (
                      <span class="msg-meta">
                        <span class="msg-time">{formatTime(m.createdAt)}</span>
                        {m.e2eeState === "decrypted" && <LockIcon title="Letter Sealingで復号済み" />}
                      </span>
                    )}
                    <button
                      type="button"
                      class="msg-menu-btn"
                      aria-label="メッセージ操作"
                      aria-expanded={menuFor === m.id}
                      onClick={() => setMenuFor(menuFor === m.id ? null : m.id)}
                    ><Icon name="more" /></button>
                  </div>
                  {reactionCounts.size > 0 && (
                    <div class="reactions">
                      {[...reactionCounts.entries()].map(([reaction, count]) => (
                        <span key={reaction} class="reaction-chip">{reaction}{count > 1 ? ` ${count}` : ""}</span>
                      ))}
                    </div>
                  )}
                  {menuFor === m.id && (
                    <div class="msg-menu" role="menu">
                      <div class="msg-menu-reactions">
                        {REACTIONS.map((r) => (
                          <button key={r} type="button" aria-label={`リアクション ${r}`} onClick={() => void act(() => backend.react(chatMid, m.id, r), "リアクションできませんでした")}>{r}</button>
                        ))}
                      </div>
                      <button type="button" onClick={() => { setReplyTo(m); setMenuFor(null); textareaRef.current?.focus(); }}>返信</button>
                      {m.text && (
                        <button type="button" onClick={() => void act(async () => { await navigator.clipboard.writeText(m.text ?? ""); }, "コピーできませんでした")}>
                          {tt("chat.menu.copy", "コピー")}
                        </button>
                      )}
                      {own && !m.unsent && (
                        <button type="button" class="danger" onClick={() => void act(() => backend.unsend(chatMid, m.id), "送信を取り消せませんでした")}>
                          {tt("chat.menu.msg.unsend", "送信取消")}
                        </button>
                      )}
                      {(extHost?.buttonsFor("messageMenu") ?? []).map((b) => (
                        <button key={`${b.extId}:${b.buttonId}`} type="button" title={b.extName}
                          onClick={() => {
                            setMenuFor(null);
                            extHost?.clickButton(b.extId, b.buttonId, {
                              location: "messageMenu",
                              chatMid,
                              messageId: m.id,
                              userMid: m.fromMid,
                              square: kind === "square",
                              message: kind === "square" ? toSquareMessage(m).message : toLineMessage(m),
                            });
                          }}>
                          {b.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
          </div>
        </div>
      </div>

      {notice && <div class="room-notice" role="alert">{notice}<button type="button" aria-label="閉じる" onClick={() => setNotice("")}><Icon name="close" size={16} /></button></div>}

      {picker !== "none" && (
        <Picker
          backend={backend}
          mode={picker}
          onSendSticker={(packageId, stickerId) => void sendSticker(packageId, stickerId)}
          onInsertEmoji={insertEmoji}
          onInsertLineEmoji={insertLineEmoji}
        />
      )}

      {mentionCandidates.length > 0 && (
        <div class="mention-complete" role="listbox" aria-label="メンション候補">
          {mentionCandidates.map((u) => (
            <button key={u.mid} type="button" role="option" aria-selected="false" onClick={() => applyMention(u)}>
              <Avatar name={u.displayName} pictureUrl={u.pictureUrl} size={28} />
              <span>{u.displayName}</span>
            </button>
          ))}
        </div>
      )}

      {replyTo && (
        <div class="reply-banner">
          <span class="reply-banner-text">返信: {nameOf(replyTo.fromMid)}「{replyTo.text ?? `[${KIND_LABEL[replyTo.kind] ?? replyTo.kind}]`}」</span>
          <button type="button" aria-label="返信をキャンセル" onClick={() => setReplyTo(null)}><Icon name="close" size={16} /></button>
        </div>
      )}

      <div class="composer">
        <button type="button" class={`btn btn-ghost composer-btn ${picker === "sticker" ? "active" : ""}`}
          aria-label={tt("chat.btn.sticker", "スタンプ")} aria-expanded={picker === "sticker"}
          onClick={() => setPicker(picker === "sticker" ? "none" : "sticker")}><Icon name="sticker" /></button>
        <button type="button" class={`btn btn-ghost composer-btn ${picker === "emoji" ? "active" : ""}`}
          aria-label={tt("chat.btn.emoji", "絵文字")} aria-expanded={picker === "emoji"}
          onClick={() => setPicker(picker === "emoji" ? "none" : "emoji")}><Icon name="emoji" /></button>
        <textarea
          ref={textareaRef}
          class="composer-input"
          rows={1}
          value={text}
          placeholder={tt("chat.input.placeholder", "メッセージを入力")}
          onInput={(e) => {
            const el = e.currentTarget as HTMLTextAreaElement;
            setText(el.value);
            setCursorPos(el.selectionStart ?? el.value.length);
          }}
          onClick={(e) => setCursorPos((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyUp={(e) => setCursorPos((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          onFocus={(e) => {
            const el = e.currentTarget as HTMLTextAreaElement;
            setTimeout(() => el.scrollIntoView({ block: "nearest" }), 250);
          }}
        />
        <button type="button" class="btn btn-primary composer-send" disabled={!text.trim() || sending} onClick={() => void send()}>
          {sending ? "送信中" : <><Icon name="send" size={16} /> 送信</>}
        </button>
      </div>
      <div class="composer-hint">
        {ui.sendKey === "enter" ? "Enterで送信 / Shift+Enterで改行" : "Ctrl+Enterで送信 / Enterで改行"}
      </div>
    </section>
  );
}
