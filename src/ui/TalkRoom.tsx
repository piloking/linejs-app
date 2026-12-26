import type { ComponentChild } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AnnouncementDto, BackendEvent, ChatDto, LineBackend, MediaTransferProgress, MessageDto, ProfileDto, TextDecoration, UserDto } from "../backend/types";
import type { ConnectionSettings } from "../backend/types";
import type { UiSettings } from "../state/settings";
import { Avatar, copyText, ErrorBox, LockIcon, PopupShell, ProfileModal, SearchBox, Spinner, type ProfileModalUser } from "./components";
import { errText, formatDateLabel, formatDuration, formatSize, formatTime, sameDay, tt } from "./format";
import type { ExtensionHost } from "../extensions/host";
import { renderMarkdown } from "../extensions/markdown";
import { toLineChat, toLineMessage, toLineSquareChat, toSquareMessage } from "../extensions/normalize";
import type { RenderMessageResult } from "../extensions/types";
import { Picker, VirtualPickerGrid } from "./Picker";
import {
  buildMessageRows, defaultMediaFileName, ForwardDialog, forwardMedia,
  hasSaveFilePicker, ImageGroup, loadMediaBlob, MEDIA_KINDS, MediaViewer,
  MessageMedia, SaveAsDialog, saveMedia, saveMediaAs, seedLocalMedia,
  type MediaActions, type MediaSelection,
} from "./Media";
import { hasCrossOriginFetch } from "../state/runtime";
import { loadLocalMutedChats, toggleLocalMutedChat } from "../state/local-mute";
import { FlexMessageView } from "./FlexMessage";
import { RichMessageView, richMessageHeight } from "./RichMessage";
import { navigate, notePath, notesPath } from "./router";
import type { NoteScope } from "../backend/types";
import { handleLink, PENDING_DRAFT_KEY, tokenizeLinks } from "./links";
import { Icon, useThemeImages } from "./icons";
import { SquareCoverOverlay } from "./SquareCover";
import { GroupCoverOverlay } from "./GroupCover";
import { ReactionIcons, ReactionImage, ReactionListPopup, STANDARD_REACTIONS } from "./reactions";
import { logScrollDebug, useVirtualList } from "./virtual";
import { VirtualRows } from "./virtual-rows";
import { clearDraft, loadDraft, saveDraft } from "./ui-cache";
import { ConfirmDialog, v097, type AdminChat } from "./admin-common";
import {
  SquareAdminDialog,
  SquareInviteDialog,
  SquareProfileEditDialog,
} from "./SquareAdmin";
import { GroupAdminDialog } from "./GroupAdmin";
import { openPollLiff } from "./poll-liff";
import { UrlPreviewList } from "./UrlPreview";
import {
  downloadTextFile, exportFileName, fetchAllMessagesForExport,
  formatTalkTxt, formatThriftJson,
} from "./talk-export";

export interface IncomingEvent { seq: number; event: BackendEvent }

type ExtMenuButton = { extId: string; extName: string; buttonId: string; label: string };

/**
 * Drop buttons already shown in this menu under another location.
 * The header … menu merges chatMenu with groupMenu (group) or
 * squareChatMenu (open chat); an extension declaring the same
 * label in both (raw-thrift 生データ in chatMenu + squareChatMenu)
 * would otherwise appear twice.
 */
export function dedupeExtMenuButtons(
  shown: readonly ExtMenuButton[],
  extra: readonly ExtMenuButton[],
): ExtMenuButton[] {
  const seen = new Set(shown.map((b) => `${b.extId}\0${b.label}`));
  return extra.filter((b) => !seen.has(`${b.extId}\0${b.label}`));
}

/* ---- Announcements (アナウンス) --------------------------------------
 * Contract in src/backend/types.ts (AnnouncementDto, the
 * "announcements" BackendEvent, list/create/deleteAnnouncement).
 * The backend methods are optional and existence-checked; an absent
 * method shows 「未対応」 instead of failing. */

/** Announcement eligibility: plain text messages only (not unsent,
 *  not still sending, not undecryptable E2EE ciphertext). */
export function canAnnounceMessage(m: MessageDto): boolean {
  return m.kind === "text" && !!m.text?.trim() && !m.unsent
    && m.e2eeState !== "failed" && m.e2eeState !== "no-key"
    && !m.id.startsWith("local-");
}

/* ---- Composer (contenteditable) LINE emoji ---------------------------
 * The composer is a contenteditable div so inserted LINE emoji render
 * as images inline. The DOM is the source of truth while editing:
 * each emoji is an <img data-product-id data-sticon-id> and
 * serializeComposer walks the DOM in order, emitting the "(emoji)"
 * placeholder plus the matching lineEmojis entry, so body order and
 * REPLACE metadata order always correspond (deletion, mid-text
 * insertion and multiple emoji included). The `text` /
 * `pendingLineEmojis` states are mirrors of that serialization
 * (draft save, mention query, send-button state read them). */

export interface ComposerLineEmoji { productId: string; sticonId: string }

export const LINE_EMOJI_PLACEHOLDER = "(emoji)";

/** Same sticonshop URL pattern the backend/Picker use for emoji images. */
export function lineEmojiImageUrl(productId: string, sticonId: string): string {
  return `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${productId}/android/${sticonId}.png`;
}

export function createComposerEmojiImg(doc: Document, emoji: ComposerLineEmoji): HTMLImageElement {
  const img = doc.createElement("img");
  img.className = "composer-line-emoji line-emoji-img";
  img.src = lineEmojiImageUrl(emoji.productId, emoji.sticonId);
  img.alt = LINE_EMOJI_PLACEHOLDER;
  img.draggable = false;
  img.referrerPolicy = "no-referrer";
  img.dataset.productId = emoji.productId;
  img.dataset.sticonId = emoji.sticonId;
  return img;
}

function composerEmojiOf(node: Node): ComposerLineEmoji | null {
  if (node.nodeType !== 1) return null;
  const el = node as HTMLElement;
  if (el.tagName !== "IMG") return null;
  const { productId, sticonId } = el.dataset;
  return productId && sticonId ? { productId, sticonId } : null;
}

/**
 * DOM -> { text, lineEmojis }. Text nodes verbatim (nbsp normalized to
 * space), emoji imgs become "(emoji)" in DOM order, <br> and block
 * boundaries become "\n". Unknown elements are recursed into (rich
 * paste is intercepted, but drag-drop / IME may still produce them).
 */
export function serializeComposer(root: Node): { text: string; lineEmojis: ComposerLineEmoji[] } {
  const lineEmojis: ComposerLineEmoji[] = [];
  let text = "";
  const walk = (node: Node, isRoot: boolean) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        text += (child.textContent ?? "").replace(/\u00a0/g, " ");
        return;
      }
      if (child.nodeType !== 1) return;
      const emoji = composerEmojiOf(child);
      if (emoji) {
        text += LINE_EMOJI_PLACEHOLDER;
        lineEmojis.push(emoji);
        return;
      }
      const tag = (child as HTMLElement).tagName;
      if (tag === "BR") { text += "\n"; return; }
      const block = tag === "DIV" || tag === "P" || tag === "LI";
      if (block && !isRoot && text && !text.endsWith("\n")) text += "\n";
      walk(child, false);
    });
  };
  walk(root, true);
  return { text, lineEmojis };
}

/**
 * Rebuild composer DOM from serialized text + emoji list (draft
 * restore, line:// prefill, clear). Placeholders are matched to
 * lineEmojis in order; surplus placeholders stay literal text and
 * surplus emoji entries are dropped.
 */
export function renderComposerContent(
  root: HTMLElement,
  text: string,
  lineEmojis: ComposerLineEmoji[],
): void {
  const doc = root.ownerDocument;
  root.replaceChildren();
  let emojiIndex = 0;
  const parts = text.split(LINE_EMOJI_PLACEHOLDER);
  parts.forEach((part, i) => {
    if (part) {
      part.split("\n").forEach((line, j) => {
        if (j > 0) root.appendChild(doc.createElement("br"));
        if (line) root.appendChild(doc.createTextNode(line));
      });
    }
    if (i < parts.length - 1) {
      const emoji = lineEmojis[emojiIndex++];
      if (emoji) root.appendChild(createComposerEmojiImg(doc, emoji));
      else root.appendChild(doc.createTextNode(LINE_EMOJI_PLACEHOLDER));
    }
  });
}

/**
 * Map a serialized-text offset to a DOM position (for mention
 * replacement). Emoji count as placeholder length, <br>/block
 * boundaries as one "\n". Offsets inside a placeholder clamp to
 * before/after the img.
 */
export function composerPositionAt(
  root: HTMLElement,
  offset: number,
): { node: Node; offset: number } {
  let remaining = Math.max(0, offset);
  let result: { node: Node; offset: number } | null = null;
  const walk = (parent: Node, isRoot: boolean): boolean => {
    const children = [...parent.childNodes];
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType === 3) {
        const len = (child.textContent ?? "").length;
        if (remaining <= len) { result = { node: child, offset: remaining }; return true; }
        remaining -= len;
        continue;
      }
      if (child.nodeType !== 1) continue;
      if (composerEmojiOf(child)) {
        if (remaining < LINE_EMOJI_PLACEHOLDER.length) {
          result = remaining === 0
            ? { node: parent, offset: i }
            : { node: parent, offset: i + 1 };
          return true;
        }
        remaining -= LINE_EMOJI_PLACEHOLDER.length;
        continue;
      }
      const tag = (child as HTMLElement).tagName;
      if (tag === "BR") {
        if (remaining === 0) { result = { node: parent, offset: i }; return true; }
        remaining -= 1;
        continue;
      }
      const block = tag === "DIV" || tag === "P" || tag === "LI";
      if (block && !isRoot && i > 0) {
        if (remaining === 0) { result = { node: parent, offset: i }; return true; }
        remaining -= 1;
      }
      if (walk(child, false)) return true;
    }
    return false;
  };
  if (!walk(root, true) || !result) {
    return { node: root, offset: root.childNodes.length };
  }
  return result;
}

/** Caret offset in serialized-text coordinates, or null if outside. */
export function composerCaretOffset(root: HTMLElement): number | null {
  const sel = root.ownerDocument.getSelection?.();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return null;
  const prefix = range.cloneRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(range.startContainer, range.startOffset);
  return serializeComposer(prefix.cloneContents()).text.length;
}

/* Draft emoji metadata: the draft text itself stays plain
 * ("(emoji)" placeholders, ui-cache) and the product/sticon list is
 * kept beside it in localStorage so a restored draft renders images
 * again and sends with REPLACE metadata. Count-validated on restore;
 * a mismatch (literal "(emoji)" typed by hand, stale entry) drops
 * the metadata and the placeholders stay literal text. */
const draftEmojisKey = (chatMid: string) => `linejs-app:draft-emojis:${chatMid}`;

export function loadDraftEmojis(chatMid: string, draftText: string): ComposerLineEmoji[] {
  try {
    const raw = localStorage.getItem(draftEmojisKey(chatMid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const emojis = parsed.filter((e): e is ComposerLineEmoji =>
      !!e && typeof e === "object"
      && typeof (e as ComposerLineEmoji).productId === "string"
      && typeof (e as ComposerLineEmoji).sticonId === "string");
    const placeholders = draftText.split(LINE_EMOJI_PLACEHOLDER).length - 1;
    return emojis.length === placeholders ? emojis : [];
  } catch {
    return [];
  }
}

function saveDraftEmojis(chatMid: string, emojis: ComposerLineEmoji[]): void {
  try {
    if (emojis.length) localStorage.setItem(draftEmojisKey(chatMid), JSON.stringify(emojis));
    else localStorage.removeItem(draftEmojisKey(chatMid));
  } catch { /* storage unavailable: draft text still saved */ }
}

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
  /** When set, an アルバム button is shown in the header (talk only; Square has no albums). */
  onOpenAlbums?: () => void;
  ui: UiSettings;
  conn: ConnectionSettings;
  incoming: IncomingEvent[];
  onBack: () => void;
  onRead: (chatMid: string) => void;
  extHost?: ExtensionHost | null;
  extTick?: number;
  nameOverrides?: Map<string, string>;
  squareMid?: string;
  /** nv/chatMsg focus target: scroll to + highlight on open. */
  focusMessageId?: string;
}



const KIND_LABEL = (): Record<string, string> => ({
  image: tt("chat.popup.btn.pasteAsImage", "画像"), video: tt("chat.video.tooltip", "動画"), audio: tt("chat.audio.tooltip", "音声"), file: tt("common.label.file", "ファイル"),
  location: tt("chat.save.location", "位置情報"), contact: tt("chat.contact.label", "連絡先"), call: tt("setting.tab.voip", "通話"), note: tt("talk.menu.notes", "ノート"), rich: "リッチメッセージ", unknown: tt("talk.chatlist.msgsSearchHeader.title", "メッセージ"),
});

/**
 * Reply eligibility, official-extension form (UI-STRUCTURE.md リプライ表示):
 * contentType NONE/IMAGE/VIDEO/STICKER only, and not an E2EE ciphertext.
 * The official gate is "no chunks"; in DTO terms failed/no-key are still
 * ciphertext (不可), while decrypted has plaintext in hand — the same
 * state the official store holds after LTSM decryption — so it is 可.
 * Official-account (PROMOTION_BOT) and blocked/not-joined chats cannot be
 * judged from the DTO (no such fields), so they are not excluded here.
 * Sending (local- id) and unsent messages are excluded.
 */
export function canReplyToMessage(m: MessageDto): boolean {
  return (m.kind === "text" || m.kind === "image" || m.kind === "video" || m.kind === "sticker")
    && !m.unsent
    && m.e2eeState !== "failed" && m.e2eeState !== "no-key"
    && !m.id.startsWith("local-");
}

export interface ReplyQuotePreview {
  /** Preview line; only generated when the quoted message has text. */
  text?: string;
  thumbUrl?: string;
  thumbKind?: "image" | "video" | "sticker";
}

/**
 * Quoted-original preview, official rules: the preview line exists only
 * when the original has text; its wording switches by kind
 * (common.content.* / ALT_TEXT / unsupported). Image/video/sticker (and a
 * lone LINE emoji) carry a thumbnail; audio/file/location do not.
 */
export function replyQuotePreview(quoted: MessageDto, senderName: string, isMine: boolean): ReplyQuotePreview {
  const deco = quoted.decorations;
  if (deco?.length === 1 && deco[0].emoji && (quoted.text ?? "").trim() === deco[0].text.trim()) {
    // A single sticon occupying the whole text is treated as a sticker.
    return { thumbUrl: deco[0].emoji.url, thumbKind: "sticker" };
  }
  const preview: ReplyQuotePreview = {};
  if (quoted.kind === "image" || quoted.kind === "video") {
    preview.thumbKind = quoted.kind;
    preview.thumbUrl = quoted.media?.previewUrl;
  } else if (quoted.kind === "sticker") {
    preview.thumbKind = "sticker";
    preview.thumbUrl = quoted.sticker?.imageUrl;
  }
  if (!quoted.text && !(quoted.kind === "rich" && quoted.rich?.altText)) return preview;
  const kindText = (key: string, fallback: string) =>
    tt(isMine ? `${key}.mine` : key, fallback, { 1: senderName });
  switch (quoted.kind) {
    case "text":
      preview.text = quoted.text;
      break;
    case "image":
      preview.text = kindText("common.content.image", isMine ? "画像を送信しました。" : `${senderName}が画像を送信しました`);
      break;
    case "video":
      preview.text = kindText("common.content.video", isMine ? "動画ファイルを送信しました。" : `${senderName}が動画ファイルを送信しました。`);
      break;
    case "audio":
      preview.text = kindText("common.content.audio", isMine ? "音声ファイルを送信しました。" : `${senderName}が音声ファイルを送信しました。`);
      break;
    case "sticker":
      preview.text = kindText("common.content.sticker", isMine ? "スタンプを送信しました" : `${senderName}がスタンプを送信しました。`);
      break;
    case "contact":
      preview.text = tt(
        isMine ? "common.content.address.share.from.me" : "common.content.address.share.from.buddy",
        isMine ? "連絡先を送信しました。" : `${senderName}が連絡先をシェアしました。`,
        { 1: senderName },
      );
      break;
    case "file":
      // No common.content.file key in the packs; KIND_LABEL wording.
      preview.text = `[${KIND_LABEL().file}]`;
      break;
    case "flex":
      preview.text = quoted.flex?.altText ?? quoted.text;
      break;
    case "note":
      preview.text = quoted.text ?? `[${KIND_LABEL().note}]`;
      break;
    case "rich":
      preview.text = quoted.rich?.altText || quoted.text || `[${KIND_LABEL().rich}]`;
      break;
    case "system":
      break; // CHATEVENT: no preview line.
    default:
      preview.text = tt(
        "linechrome.chat.desc.unsupportedmessage",
        "このメッセージは、Chrome版LINEでは表示できません。スマートフォン版LINEでご確認ください。",
      );
  }
  return preview;
}

const VCARD_LABEL: Record<string, string> = {
  FN: "名前", N: "氏名", TEL: "電話", EMAIL: "メール", ORG: "組織",
  TITLE: "役職", ADR: "住所", URL: "URL", NOTE: "メモ", BDAY: "誕生日",
};

/** vCard body -> display rows (FN/TEL/...); BEGIN/VERSION/END dropped. */
export function vCardRows(vCard: string): { label: string; value: string }[] {
  const lines: string[] = [];
  for (const line of vCard.split(/\r\n|\r|\n/)) {
    // Folded continuation lines start with a space/tab.
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
    else if (line.trim()) lines.push(line);
  }
  const rows: { label: string; value: string }[] = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).split(";")[0].trim().toUpperCase();
    if (key === "BEGIN" || key === "END" || key === "VERSION") continue;
    const value = line.slice(colon + 1)
      .replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";")
      .replace(/;/g, " ").trim();
    if (value) rows.push({ label: VCARD_LABEL[key] ?? key, value });
  }
  return rows;
}

/** Quoted-original header + preview (bubble quote and composer band). */
function ReplyQuoteContent({ quoted, name, avatarUrl, isMine }: {
  quoted: MessageDto;
  name: string;
  avatarUrl?: string;
  isMine: boolean;
}) {
  const preview = replyQuotePreview(quoted, name, isMine);
  return (
    <>
      <span class="reply-origin-head">
        <Avatar name={name} pictureUrl={avatarUrl} size={22} mid={quoted.fromMid} />
        <span class="reply-origin-name">{name}</span>
      </span>
      {(preview.text || preview.thumbKind) && (
        <span class={`reply-origin-content ${preview.thumbKind ? "has-thumb" : ""}`}>
          {preview.text && <span class="reply-origin-text">{preview.text}</span>}
          {preview.thumbKind && (
            <span class="reply-origin-thumb" data-thumb-kind={preview.thumbKind}>
              {preview.thumbUrl
                ? <img src={preview.thumbUrl} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" />
                : <span class="reply-origin-thumb-empty" aria-hidden="true" />}
              {preview.thumbKind === "video" && (
                <span class="reply-origin-video-overlay" aria-hidden="true">
                  <span class="reply-origin-video-play" />
                </span>
              )}
            </span>
          )}
        </span>
      )}
    </>
  );
}

function PendingThumb({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file.type.startsWith("image/")) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  if (!url) return <span class="upload-thumb upload-thumb-icon"><Icon name="mediaDefault" size={28} /></span>;
  return <img class="upload-thumb" src={url} alt="" />;
}

/** Message text with clickable http/https/line:// links (links.ts). */
function LinkifiedText({ text, onNotice }: { text: string; onNotice: (t: string) => void }) {
  return (
    <>
      {tokenizeLinks(text).map((seg, i) =>
        seg.href ? (
          <a
            key={i}
            class="msg-link"
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleLink(seg.href!, onNotice);
            }}
          >{seg.text}</a>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

/**
 * Long-message truncation: no official-extension precedent for
 * collapsing long bodies (only quote previews clamp), so the
 * threshold is ours -- over 1000 chars or 20 lines the bubble
 * shows the first 1000 chars / 20 lines plus a 続きを読む button
 * opening the full text in a popup. The truncated height is
 * deterministic, so the virtual list measurement stays stable.
 */
export const LONG_MESSAGE_MAX_CHARS = 1000;
export const LONG_MESSAGE_MAX_LINES = 20;

export function isLongMessageText(text: string): boolean {
  return text.length > LONG_MESSAGE_MAX_CHARS
    || text.split("\n").length > LONG_MESSAGE_MAX_LINES;
}

export function truncateLongMessageText(text: string): string {
  const byLines = text.split("\n").slice(0, LONG_MESSAGE_MAX_LINES).join("\n");
  return byLines.length > LONG_MESSAGE_MAX_CHARS
    ? byLines.slice(0, LONG_MESSAGE_MAX_CHARS)
    : byLines;
}

/** Decoration runs cut at the same budget; mention/emoji runs that
 * start inside the budget are kept whole so they never break. */
export function truncateDecorations(segs: TextDecoration[]): TextDecoration[] {
  const out: TextDecoration[] = [];
  let chars = 0;
  let lines = 1;
  for (const seg of segs) {
    if (chars >= LONG_MESSAGE_MAX_CHARS || lines > LONG_MESSAGE_MAX_LINES) break;
    if (seg.mention || seg.emoji) {
      out.push(seg);
      chars += seg.text.length;
      continue;
    }
    const room = LONG_MESSAGE_MAX_CHARS - chars;
    let text = seg.text.slice(0, room);
    const segLines = text.split("\n");
    if (lines + segLines.length - 1 > LONG_MESSAGE_MAX_LINES) {
      text = segLines.slice(0, LONG_MESSAGE_MAX_LINES - lines + 1).join("\n");
    }
    if (text) out.push({ text });
    chars += text.length;
    lines += text.split("\n").length - 1;
    if (text.length < seg.text.length) break;
  }
  return out;
}

/**
 * Message-menu overlay width. Keep in sync with .msg-menu-overlay in
 * styles.css: 280px on desktop, 320px on phones (<=760px, where the
 * 7-button reaction row needs the extra room), always leaving an 8px
 * margin on both sides of the viewport.
 */
export function msgMenuWidth(viewportWidth: number): number {
  return Math.min(viewportWidth <= 760 ? 320 : 280, Math.max(0, viewportWidth - 16));
}

/** Clamp a menu opened at (x, y) fully inside the viewport (8px margin). */
export function clampMsgMenuPosition(
  x: number, y: number, menuWidth: number, menuHeight: number,
  viewportWidth: number, viewportHeight: number,
): { left: number; top: number } {
  return {
    left: Math.max(8, Math.min(x, viewportWidth - menuWidth - 8)),
    top: Math.max(8, Math.min(y, viewportHeight - menuHeight - 8)),
  };
}

/**
 * Paid (LINE emoji) reaction picker inside the message menu. All owned
 * emoji packages are flattened into one virtualized grid (40px cells,
 * 44px rows); the scrollport height is capped in CSS
 * (.paid-reaction-picker) instead of growing with the package count.
 */
export function PaidReactionPicker({ packages, onPick }: {
  packages: { packageId: string; stickers: { stickerId: string; imageUrl: string }[] }[];
  onPick: (packageId: string, stickerId: string) => void;
}) {
  const items = useMemo(
    () => packages.flatMap((pkg) => pkg.stickers.map((st) => ({
      key: `${pkg.packageId}:${st.stickerId}`,
      packageId: pkg.packageId,
      stickerId: st.stickerId,
      imageUrl: st.imageUrl,
    }))),
    [packages],
  );
  if (!items.length) {
    return (
      <div class="paid-reaction-picker paid-reaction-empty" aria-label="LINE絵文字リアクション">
        <span class="muted">保有LINE絵文字がありません</span>
      </div>
    );
  }
  return (
    <VirtualPickerGrid
      class="paid-reaction-picker"
      ariaLabel="LINE絵文字リアクション"
      items={items}
      minCellWidth={40}
      gap={4}
      rowHeight={44}
      fallbackColumns={6}
      contentInset={12}
      renderItem={(item) => (
        <button key={item.key} type="button"
          aria-label={`絵文字リアクション ${item.stickerId}`}
          onClick={() => onPick(item.packageId, item.stickerId)}>
          <img src={item.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
        </button>
      )}
    />
  );
}

export function TalkRoom({ backend, chatMid, chat, profile, friends, kind = "talk", members, subtitle, onOpenNotes, onOpenAlbums, ui, conn, incoming, onBack, onRead, extHost, extTick, nameOverrides, squareMid, focusMessageId }: Props) {
  const themeImages = useThemeImages();
  const [messages, setMessages] = useState<MessageDto[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [text, setText] = useState("");
  // Draft persistence (ui-cache): restore once on open, then save
  // edits per chatMid. Edits made before the restore resolves win
  // over the stored draft.
  const [draftReady, setDraftReady] = useState(false);
  const draftReadyRef = useRef(false);
  const draftDirtyRef = useRef(false);
  const textRef = useRef("");
  textRef.current = text;
  // In-room message search: substring match over loaded messages,
  // prev/next jumps through the virtual list (jumpToMessage).
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(-1);
  const searchBarRef = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState<"none" | "sticker" | "emoji" | "combination">("none");
  const [paidPickerFor, setPaidPickerFor] = useState<string | null>(null);
  const [emojiPackages, setEmojiPackages] = useState<{ packageId: string; name: string; stickers: { stickerId: string; imageUrl: string }[] }[]>([]);
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  // Reply jump: return-target stack (reply message ids) + shake target.
  const [jumpStack, setJumpStack] = useState<string[]>([]);
  const [shakeId, setShakeId] = useState<string | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const scrollElRef = useRef<HTMLDivElement | null>(null);
  // Message menu: right-click (contextmenu) / long-press overlay.
  // Position is the pointer point; rendering clamps it into the
  // viewport and a backdrop closes it (overlay, never in-flow).
  const [menuFor, setMenuFor] = useState<{ id: string; x: number; y: number } | null>(null);
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => { setMenuFor(null); setPaidPickerFor(null); }, []);
  const [notice, setNotice] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [selectedMentions, setSelectedMentions] = useState<{ mid: string; name: string }[]>([]);
  const [pendingLineEmojis, setPendingLineEmojis] = useState<ComposerLineEmoji[]>([]);
  const pendingLineEmojisRef = useRef<ComposerLineEmoji[]>([]);
  pendingLineEmojisRef.current = pendingLineEmojis;
  const [cursorPos, setCursorPos] = useState(0);
  const [profileUser, setProfileUser] = useState<ProfileModalUser | null>(null);
  // vCard-form CONTACT popup target (message holding the vCard).
  const [vCardFor, setVCardFor] = useState<MessageDto | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  // v0.9.7 admin dialogs (Square profile/admin/invite, group admin).
  const [adminOpen, setAdminOpen] = useState<
    "squareProfile" | "squareAdmin" | "squareInvite" | "groupAdmin" | null
  >(null);
  const [inviteBannerDone, setInviteBannerDone] = useState(false);
  const [rejectInviteConfirm, setRejectInviteConfirm] = useState(false);
  // Announcements pinned under the header (announce bar).
  const [announcements, setAnnouncements] = useState<AnnouncementDto[]>([]);
  const [announceExpanded, setAnnounceExpanded] = useState(false);
  const [announceDeleteFor, setAnnounceDeleteFor] = useState<AnnouncementDto | null>(null);
  const [announceBusy, setAnnounceBusy] = useState(false);
  const announceSeqRef = useRef(0);
  const [memberList, setMemberList] = useState<UserDto[] | null>(null);
  const [headerMenu, setHeaderMenu] = useState(false);
  // History download (txt / thrift JSON) in progress.
  const [exporting, setExporting] = useState<"txt" | "json" | null>(null);
  const [squareCoverOpen, setSquareCoverOpen] = useState(false);
  const [groupCoverOpen, setGroupCoverOpen] = useState(false);
  const [mediaId, setMediaId] = useState<string | null>(null);
  // Long-message full-text popup (message id; body from messages).
  const [longTextFor, setLongTextFor] = useState<string | null>(null);
  // Reactor list popup: message ids of the row (image groups merge
  // their messages' reactions, as the icon row does).
  const [reactionListFor, setReactionListFor] = useState<string[] | null>(null);
  // Media selection mode (checkbox + dim overlay, bulk download).
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDownloading, setBulkDownloading] = useState(false);
  // 保存 | 名前を付けて保存 | 転送 action-row dialogs.
  const [forwardFor, setForwardFor] = useState<MessageDto[] | null>(null);
  const [saveAsFor, setSaveAsFor] = useState<MessageDto[] | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [pendingNew, setPendingNew] = useState(0);
  const [mutedLocal, setMutedLocal] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [uploadState, setUploadState] = useState<{
    index: number;
    progress: MediaTransferProgress | null;
    error: string;
  } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const dragDepthRef = useRef(0);
  const editorRef = useRef<HTMLDivElement>(null);
  // Last caret/selection inside the composer, kept across blur so the
  // emoji picker (which steals focus on click) inserts at the caret,
  // like textarea selectionStart did.
  const savedRangeRef = useRef<Range | null>(null);
  const cursorPosRef = useRef(0);
  const stickBottomRef = useRef(true);
  const lastSeqRef = useRef(incoming[incoming.length - 1]?.seq ?? 0);

  /* Composer state mirrors: DOM is the truth while editing, these
   * keep text/pendingLineEmojis/cursorPos in serialized coordinates. */
  const syncComposerFromDom = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const { text: next, lineEmojis } = serializeComposer(el);
    draftDirtyRef.current = true;
    setText(next);
    setPendingLineEmojis(lineEmojis);
    const caret = composerCaretOffset(el);
    if (caret !== null && caret !== cursorPosRef.current) {
      cursorPosRef.current = caret;
      setCursorPos(caret);
    }
  }, []);

  /** External write (draft restore / prefill / clear): rebuild DOM. */
  const setComposerContent = useCallback((
    nextText: string,
    lineEmojis: ComposerLineEmoji[],
    dirty: boolean,
  ) => {
    const el = editorRef.current;
    if (el) renderComposerContent(el, nextText, lineEmojis);
    savedRangeRef.current = null;
    if (dirty) draftDirtyRef.current = true;
    setText(nextText);
    // Only placeholders that actually rendered as images stay pending.
    const placeholders = nextText.split(LINE_EMOJI_PLACEHOLDER).length - 1;
    setPendingLineEmojis(lineEmojis.slice(0, placeholders));
    cursorPosRef.current = nextText.length;
    setCursorPos(nextText.length);
  }, []);

  // Track the caret while it is inside the composer (mention query +
  // picker insertion point). selectionchange covers arrows, mouse
  // drags and IME commits that keyup/click miss.
  useEffect(() => {
    const onSelectionChange = () => {
      const el = editorRef.current;
      const sel = document.getSelection?.();
      if (!el || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer)) return;
      savedRangeRef.current = range.cloneRange();
      const caret = composerCaretOffset(el);
      if (caret !== null && caret !== cursorPosRef.current) {
        cursorPosRef.current = caret;
        setCursorPos(caret);
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  // line://msg/text draft handed over by links.ts: prefill, never send.
  useEffect(() => {
    try {
      const pending = sessionStorage.getItem(PENDING_DRAFT_KEY);
      if (pending) {
        sessionStorage.removeItem(PENDING_DRAFT_KEY);
        setComposerContent(pending, [], true);
        setNotice("リンクのテキストを入力欄に入れました（送信は手動）");
      }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadDraft(chatMid)
      .then((draft) => {
        if (cancelled) return;
        if (draft && !draftDirtyRef.current) {
          setComposerContent(draft, loadDraftEmojis(chatMid, draft), false);
        }
        draftReadyRef.current = true;
        setDraftReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        draftReadyRef.current = true;
        setDraftReady(true);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatMid]);

  useEffect(() => {
    if (!draftReady) return;
    const timer = setTimeout(() => {
      void saveDraft(chatMid, text);
      saveDraftEmojis(chatMid, text ? pendingLineEmojis : []);
    }, 200);
    return () => clearTimeout(timer);
  }, [chatMid, text, pendingLineEmojis, draftReady]);

  // Flush on room close / page hide so the last keystrokes survive
  // even inside the debounce window. Before the restore resolves,
  // only flush real edits, never the initial empty text.
  useEffect(() => {
    const flush = () => {
      if (draftReadyRef.current || draftDirtyRef.current) {
        void saveDraft(chatMid, textRef.current);
        saveDraftEmojis(chatMid, textRef.current ? pendingLineEmojisRef.current : []);
      }
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [chatMid]);

  const nameOf = useCallback((mid: string): string => {
    const override = nameOverrides?.get(mid);
    if (override) return override;
    if (mid === profile.mid) return profile.displayName;
    return members?.find((f) => f.mid === mid)?.displayName
      ?? memberList?.find((f) => f.mid === mid)?.displayName
      ?? friends.find((f) => f.mid === mid)?.displayName
      ?? (chat?.type === "user" && chat.mid === mid ? chat.name : mid);
  }, [members, memberList, friends, profile, chat, nameOverrides]);
  const avatarOf = useCallback((mid: string): string | undefined => {
    if (mid === profile.mid) return profile.pictureUrl;
    return members?.find((f) => f.mid === mid)?.pictureUrl
      ?? memberList?.find((f) => f.mid === mid)?.pictureUrl
      ?? friends.find((f) => f.mid === mid)?.pictureUrl
      ?? (chat?.mid === mid ? chat.pictureUrl : undefined);
  }, [members, memberList, friends, profile, chat]);

  // A 1:1 chat with oneself is Keepメモ (DTO name already says so when
  // the chat DTO is present; this is the no-DTO fallback).
  // Open-chat composer: "{own display name}としてメッセージを入力"
  // once the own SquareMember entry resolves; plain placeholder
  // until then.
  const selfSquareName = kind === "square"
    ? members?.find((m) => m.isSelf)?.displayName
    : undefined;
  const composerPlaceholder = selfSquareName
    ? `${selfSquareName}としてメッセージを入力`
    : tt("chat.input.placeholder", "メッセージを入力");
  const title = chat?.name
    ?? (chatMid === profile.mid
      ? tt("Keep.info.from.keepmemo", "Keepメモ")
      : memberList?.find((f) => f.mid === chatMid)?.displayName
        ?? friends.find((f) => f.mid === chatMid)?.displayName ?? chatMid);
  const muted = chat?.muted ?? mutedLocal;
  const toggleMuted = () => {
    const next = !loadLocalMutedChats().has(chatMid);
    toggleLocalMutedChat(chatMid);
    setMutedLocal(next);
    try { localStorage.removeItem(`linejs-app:muted:${chatMid}`); } catch { /* ignore */ }
    setNotice(next
      ? "通知オフ表示にしました（この端末内のみ。サーバーの通知設定は変更していません）"
      : "通知オン表示に戻しました（この端末内のみ）");
  };
  const userOf = useCallback((mid: string): ProfileModalUser => {
    if (mid === profile.mid) return { ...profile, isSelf: true };
    const found = members?.find((f) => f.mid === mid) ?? friends.find((f) => f.mid === mid);
    if (found) return { ...found, displayName: nameOf(mid) };
    return {
      mid,
      displayName: nameOf(mid),
      pictureUrl: avatarOf(mid),
      isFriend: false,
    };
  }, [members, friends, profile, nameOf, avatarOf]);
  // Not-yet-created 1:1 room (profile popup -> トーク for a
  // non-friend): no chat DTO and no friend entry, so the title
  // would fall back to the raw mid. Resolve the peer name through
  // the member list (the fetched profile is in the contacts store).
  useEffect(() => {
    if (kind !== "talk" || chat || memberList) return;
    if (!chatMid.startsWith("u") || chatMid === profile.mid) return;
    if (friends.some((f) => f.mid === chatMid)) return;
    if (!backend.listChatMembers) return;
    let cancelled = false;
    backend.listChatMembers(chatMid)
      .then((list) => { if (!cancelled) setMemberList(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [kind, chat, memberList, chatMid, profile.mid, friends, backend]);

  // Reactor names resolve through the member list; load it when the
  // reaction list opens (group reactors may not be friends, e.g.
  // official accounts). Square members arrive via the members prop.
  useEffect(() => {
    if (!reactionListFor || kind !== "talk" || members?.length || memberList) return;
    if (!backend.listChatMembers) return;
    let cancelled = false;
    backend.listChatMembers(chatMid)
      .then((list) => { if (!cancelled) setMemberList(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [reactionListFor, kind, members, memberList, backend, chatMid]);

  const openMembers = async () => {
    setHeaderMenu(false);
    setMembersOpen(true);
    if (members?.length) { setMemberList(members); return; }
    setMemberList(null);
    try {
      setMemberList(backend.listChatMembers ? await backend.listChatMembers(chatMid) : []);
    } catch { setMemberList([]); }
  };

  // History download from the header … menu: walk the whole
  // history (talk-export.ts), then save as txt or thrift JSON
  // (chunks removed). Sender names resolve through the member
  // list, fetched first for talk chats when not already loaded.
  const exportHistory = async (format: "txt" | "json") => {
    if (exporting) return;
    setHeaderMenu(false);
    setExporting(format);
    try {
      let names = memberList;
      if (format === "txt" && kind === "talk" && !names?.length && backend.listChatMembers) {
        try {
          names = await backend.listChatMembers(chatMid);
          setMemberList(names);
        } catch { /* fall back to known names / mids */ }
      }
      const nameMap = new Map((names ?? []).map((u) => [u.mid, u.displayName]));
      const { messages: exported, rawMissing } = await fetchAllMessagesForExport(
        backend, chatMid, kind === "square",
        {
          withRaw: format === "json",
          onProgress: (n) => setNotice(`履歴を取得中… ${n}件`),
        },
      );
      if (format === "txt") {
        downloadTextFile(
          exportFileName(title, "txt"),
          formatTalkTxt(exported.map((m) => m.dto), (mid) => nameMap.get(mid) ?? nameOf(mid)),
          "text/plain;charset=utf-8",
        );
        setNotice(`トーク履歴をダウンロードしました（${exported.length}件）`);
      } else {
        downloadTextFile(
          exportFileName(title, "json"),
          formatThriftJson(exported),
          "application/json;charset=utf-8",
        );
        setNotice(rawMissing
          ? `thrift JSONをダウンロードしました（${exported.length - rawMissing}件、raw取得不可${rawMissing}件を除く）`
          : `thrift JSONをダウンロードしました（${exported.length}件）`);
      }
    } catch (e) {
      setNotice(`履歴の取得に失敗しました: ${errText(e)}`);
    } finally {
      setExporting(null);
    }
  };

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
      // Merge, never overwrite: messages that arrived via incoming events
      // while this load was in flight are not in the page yet and must
      // survive (they were rendered, then vanished, before this merge).
      setMessages((prev) => {
        if (!prev?.length) return page.messages;
        const inPage = new Set(page.messages.map((m) => m.id));
        const extra = prev.filter((m) => m.chatMid === chatMid && !inPage.has(m.id));
        if (!extra.length) return page.messages;
        return [...page.messages, ...extra]
          .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      });
      setCursor(page.nextCursor);
      markReadLatest(page.messages);
    } catch (e) {
      setError(errText(e));
      // Keep event-delivered messages even when history fails.
      setMessages((prev) => prev ?? []);
    }
  }, [backend, chatMid, kind, markReadLatest]);

  useEffect(() => { void load(); }, [load]);

  // Announcements: fetch on room open, refetch on the backend's
  // "announcements" event for this chat and after create/delete.
  // Fetch failures stay silent (bar absent); create/delete failures
  // surface through the room notice instead.
  const loadAnnouncements = useCallback(async () => {
    if (!backend.listAnnouncements) { setAnnouncements([]); return; }
    const seq = ++announceSeqRef.current;
    try {
      const items = await backend.listAnnouncements(chatMid, kind === "square");
      if (announceSeqRef.current !== seq) return; // superseded / room changed
      setAnnouncements(Array.isArray(items) ? items : []);
    } catch { /* silent: no bar */ }
  }, [backend, chatMid, kind]);
  useEffect(() => {
    setAnnouncements([]);
    setAnnounceExpanded(false);
    setAnnounceDeleteFor(null);
    void loadAnnouncements();
  }, [loadAnnouncements]);
  // Room opened: TTL-expired chat detail / member contacts refresh
  // in the background (list display never fetches). Square members
  // refresh through listSquareMembers on room open instead.
  useEffect(() => {
    if (kind === "talk") backend.refreshChatOnOpen?.(chatMid);
  }, [backend, chatMid, kind]);
  useEffect(() => { setReplyTo(null); setJumpStack([]); setShakeId(null); setMenuFor(null); setPicker("none"); setHeaderMenu(false); setMediaId(null); setSelecting(false); setSelectedIds(new Set()); setForwardFor(null); setSaveAsFor(null); setPendingNew(0); setAtBottom(true); setPendingFiles([]); setUploadState(null); setSearchOpen(false); setSearchQuery(""); setSearchIndex(-1); setAdminOpen(null); setInviteBannerDone(false); setRejectInviteConfirm(false); }, [chatMid]);
  // Overlay menus close on Esc (outside click is the backdrop).
  useEffect(() => {
    if (!menuFor && !headerMenu && !selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeMenu(); setHeaderMenu(false);
        setSelecting(false); setSelectedIds(new Set());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuFor, headerMenu, selecting, closeMenu]);
  useEffect(() => {
    setMutedLocal(loadLocalMutedChats().has(chatMid));
  }, [chatMid]);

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
          if (!stickBottomRef.current) setPendingNew((n) => n + 1);
        }
      } else if (ev.type === "message-updated" && ev.message.chatMid === chatMid) {
        setMessages((prev) => prev?.map((m) => (m.id === ev.message.id ? ev.message : m)) ?? prev);
      } else if (ev.type === "announcements" && ev.chatMid === chatMid) {
        void loadAnnouncements();
      }
    }
  }, [incoming, chatMid, backend, onRead, profile.mid, markReadThroughHooks, loadAnnouncements]);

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
  // Display rows: consecutive same-sender images bundle into one
  // image_group row (buildMessageRows); everything else is 1 message.
  const rows = useMemo(() => buildMessageRows(messages ?? []), [messages]);
  const messageKeys = useMemo(() => rows.map((row) => row[0].id), [rows]);
  const estimateMessageHeight = useCallback((index: number) => {
    const row = rows[index];
    if (!row) return 64;
    const m = row[row.length - 1];
    const prevRow = rows[index - 1];
    const prev = prevRow?.[prevRow.length - 1];
    const dateH = !prev || !sameDay(prev.createdAt, row[0].createdAt) ? 36 : 0;
    // Official icon row: 24px icons + 2px margin-top.
    const reactionH = row.some((x) => (x.reactions?.length ?? 0) > 0) ? 26 : 0;
    const replyH = row.length === 1 && m.replyToId ? 68 : 0;
    if (row.length > 1) {
      // image_group grid: 2 columns of ~132px cells + action row.
      return dateH + 44 + Math.ceil(row.length / 2) * 133 + reactionH;
    }
    if (m.kind === "system") return dateH + 36;
    if (m.kind === "note") return dateH + 96 + reactionH + replyH;
    if (m.kind === "contact") return dateH + 88 + reactionH + replyH;
    if (m.kind === "sticker") return dateH + 150 + reactionH + replyH;
    if (m.kind === "flex") return dateH + 280 + reactionH + replyH;
    if (m.kind === "rich") return dateH + richMessageHeight(m) + reactionH + replyH;
    if (m.kind === "image" || m.kind === "video") return dateH + 240 + reactionH + replyH;
    if (m.kind === "audio") return dateH + 110 + reactionH + replyH;
    if (m.kind === "file") return dateH + 120 + reactionH + replyH;
    const len = (m.text ?? "").length;
    const lines = Math.max(1, Math.ceil(len / 28) + (m.text?.split("\n").length ?? 1) - 1);
    return dateH + 52 + lines * 22 + reactionH + replyH;
  }, [rows]);
  const virtual = useVirtualList({
    keys: messageKeys,
    estimateHeight: estimateMessageHeight,
    stickBottomRef,
    debugLabel: "talk",
    onNearTop: () => { void loadOlderRef.current(); },
    onScrollState: ({ atBottom: bottom }) => {
      stickBottomRef.current = bottom;
      setAtBottom(bottom);
      if (bottom) setPendingNew(0);
    },
  });
  // Stable ref callback: an inline ref is re-invoked by Preact on
  // every render (null, then the same element), and virtual.scrollRef
  // treated each call as initialization, snapping slow upward
  // scrolling back to the bottom while stickBottomRef was still true
  // (2026-12-25). virtual.scrollRef itself is useCallback-stable.
  const virtualScrollRef = virtual.scrollRef;
  const roomScrollRef = useCallback((el: HTMLDivElement | null) => {
    scrollElRef.current = el;
    virtualScrollRef(el);
  }, [virtualScrollRef]);

  const appendOwn = (m: MessageDto) => {
    stickBottomRef.current = true;
    setMessages((prev) => (prev?.some((x) => x.id === m.id) ? prev : [...(prev ?? []), m]));
  };


  /* Composer insertion primitives. execCommand keeps the native
   * undo stack; the manual Range fallback covers environments
   * without it (jsdom tests). All paths re-sync state from the DOM. */
  const restoreComposerSelection = (): Range | null => {
    const el = editorRef.current;
    if (!el) return null;
    el.focus();
    const sel = document.getSelection?.();
    if (!sel) return null;
    if (sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
      return sel.getRangeAt(0);
    }
    const saved = savedRangeRef.current;
    const range = saved && el.contains(saved.startContainer)
      ? saved.cloneRange()
      : (() => {
          const r = document.createRange();
          r.selectNodeContents(el);
          r.collapse(false);
          return r;
        })();
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  };

  const placeCaretAfter = (node: Node) => {
    const sel = document.getSelection?.();
    if (!sel) return;
    const range = document.createRange();
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    savedRangeRef.current = range.cloneRange();
  };

  const insertComposerNode = (node: Node, html?: string) => {
    const el = editorRef.current;
    if (!el) return;
    const range = restoreComposerSelection();
    if (!range) return;
    const done = html !== undefined
      && typeof document.execCommand === "function"
      && document.execCommand("insertHTML", false, html);
    if (!done) {
      range.deleteContents();
      range.insertNode(node);
      placeCaretAfter(node);
    }
    syncComposerFromDom();
  };

  const insertComposerText = (insert: string) => {
    const el = editorRef.current;
    if (!el || !insert) return;
    const range = restoreComposerSelection();
    if (!range) return;
    const done = typeof document.execCommand === "function"
      && document.execCommand("insertText", false, insert);
    if (!done) {
      range.deleteContents();
      const fragment = document.createDocumentFragment();
      let last: Node | null = null;
      insert.split("\n").forEach((line, i) => {
        if (i > 0) { last = document.createElement("br"); fragment.appendChild(last); }
        if (line) { last = document.createTextNode(line); fragment.appendChild(last); }
      });
      range.insertNode(fragment);
      if (last) placeCaretAfter(last);
    }
    syncComposerFromDom();
  };

  const insertComposerLineBreak = () => {
    const el = editorRef.current;
    if (!el) return;
    const range = restoreComposerSelection();
    if (!range) return;
    const done = typeof document.execCommand === "function"
      && document.execCommand("insertLineBreak");
    if (!done) {
      range.deleteContents();
      const br = document.createElement("br");
      range.insertNode(br);
      placeCaretAfter(br);
    }
    syncComposerFromDom();
  };

  const send = async () => {
    // Serialize from the DOM (source of truth) so body placeholder
    // order and lineEmojis order correspond by construction.
    const serialized = editorRef.current
      ? serializeComposer(editorRef.current)
      : { text, lineEmojis: pendingLineEmojis };
    let body = serialized.text.trim();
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
      // REPLACE metadata matches "(emoji)" occurrences in order; only
      // pass lineEmojis when the count still corresponds (a literal
      // "(emoji)" typed by hand or an extension rewrite would
      // otherwise shift the mapping onto the wrong placeholder).
      const placeholders = body.split(LINE_EMOJI_PLACEHOLDER).length - 1;
      const lineEmojis = placeholders === serialized.lineEmojis.length
        ? serialized.lineEmojis
        : [];
      const m = kind === "square"
        ? await backend.sendSquareText(chatMid, body, {
            ...(replyTo ? { replyToId: replyTo.id } : {}),
            ...(mentions.length ? { mentions } : {}),
            ...(lineEmojis.length ? { lineEmojis } : {}),
          })
        : await backend.sendText(chatMid, body, {
            ...(replyTo ? { replyToId: replyTo.id } : {}),
            ...(mentions.length ? { mentions } : {}),
            ...(lineEmojis.length ? { lineEmojis } : {}),
          });
      appendOwn(m);
      setComposerContent("", [], false);
      void clearDraft(chatMid);
      saveDraftEmojis(chatMid, []);
      setSelectedMentions([]);
      setReplyTo(null);
      editorRef.current?.focus();
    } catch (e) {
      setNotice(`送信できませんでした: ${errText(e)}`);
    } finally {
      setSending(false);
    }
  };

  const sendSticker = async (packageId: string, stickerId: string) => {
    setNotice("");
    try {
      // Relation attaches to text and sticker sends only (official).
      appendOwn(await backend.sendSticker(chatMid, packageId, stickerId,
        replyTo ? { replyToId: replyTo.id } : undefined));
      setReplyTo(null);
      setPicker("none");
    } catch (e) {
      setNotice(`スタンプを送信できませんでした: ${errText(e)}`);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.isComposing || (e as KeyboardEvent & { keyCode?: number }).keyCode === 229) return;
    const shouldSend = ui.sendKey === "enter" ? !e.shiftKey : e.ctrlKey || e.metaKey;
    e.preventDefault();
    if (shouldSend) void send();
    else insertComposerLineBreak();
  };

  // LINE emoji insert as an inline image at the caret (picker click
  // steals focus; restoreComposerSelection uses the saved caret).
  const insertLineEmoji = (productId: string, sticonId: string) => {
    const img = createComposerEmojiImg(document, { productId, sticonId });
    insertComposerNode(img, img.outerHTML);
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
    const el = editorRef.current;
    const match = text.slice(0, cursorPos).match(/@([^@\s]*)$/);
    if (!el || !match) return;
    // Replace the "@query" range in the DOM so emoji imgs elsewhere
    // (and their order) are untouched.
    const start = composerPositionAt(el, cursorPos - match[0].length);
    const end = composerPositionAt(el, cursorPos);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const sel = document.getSelection?.();
    el.focus();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    savedRangeRef.current = range.cloneRange();
    insertComposerText(`@${user.displayName} `);
    setSelectedMentions((prev) => [...prev.filter((m) => m.mid !== user.mid), { mid: user.mid, name: user.displayName }]);
  };

  const act = async (fn: () => Promise<void>, failLabel: string) => {
    setMenuFor(null);
    try { await fn(); } catch (e) { setNotice(`${failLabel}: ${errText(e)}`); }
  };

  const createAnnouncement = async (m: MessageDto) => {
    if (!backend.createAnnouncement) { setNotice("アナウンスはこのバックエンドで未対応です"); return; }
    try {
      await backend.createAnnouncement(chatMid, m, kind === "square");
      await loadAnnouncements();
    } catch (e) {
      setNotice(`アナウンスできませんでした: ${errText(e)}`);
    }
  };

  const deleteAnnouncement = async (a: AnnouncementDto) => {
    if (!backend.deleteAnnouncement) {
      setAnnounceDeleteFor(null);
      setNotice("アナウンス解除はこのバックエンドで未対応です");
      return;
    }
    setAnnounceBusy(true);
    try {
      await backend.deleteAnnouncement(chatMid, a.seq, kind === "square");
      setAnnounceDeleteFor(null);
      await loadAnnouncements();
    } catch (e) {
      setAnnounceDeleteFor(null);
      setNotice(`アナウンスを解除できませんでした: ${errText(e)}`);
    } finally {
      setAnnounceBusy(false);
    }
  };

  const byId = useMemo(() => new Map((messages ?? []).map((m) => [m.id, m])), [messages]);

  // ---- Reply (official form) -------------------------------------------
  /** Quoted sender name; unresolved senders show the raw mid. */
  const quoteNameOf = (mid: string): string => {
    const resolved = nameOverrides?.get(mid)
      ?? (mid === profile.mid ? profile.displayName : undefined)
      ?? members?.find((f) => f.mid === mid)?.displayName
      ?? friends.find((f) => f.mid === mid)?.displayName
      ?? (chat?.type === "user" && chat.mid === mid ? chat.name : undefined);
    return resolved ?? mid;
  };

  const startReply = (m: MessageDto, viaDoubleClick = false) => {
    if (!canReplyToMessage(m)) return;
    setReplyTo(m);
    setJumpStack([]); // reply target changed: jump history resets
    setMenuFor(null);
    editorRef.current?.focus();
    if (viaDoubleClick) {
      try {
        if (!localStorage.getItem("linejs-app:reply-doubleclick-toast-shown")) {
          localStorage.setItem("linejs-app:reply-doubleclick-toast-shown", "1");
          setNotice(tt("reply.doubleclick.toast", "リプライするにはメッセージをダブルクリックしてください"));
        }
      } catch { /* storage unavailable: no toast */ }
    }
  };

  // Composer target disappears (unsent / removed): band auto-clears.
  useEffect(() => {
    if (!replyTo || messages === null) return;
    const current = byId.get(replyTo.id);
    if (!current || current.unsent) setReplyTo(null);
  }, [replyTo, messages, byId]);

  const shakeMessage = (id: string) => {
    setShakeId(id);
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = window.setTimeout(() => setShakeId(null), 2000);
  };

  /**
   * Jump to a loaded message (quote click / band click). Unloaded
   * originals do nothing and trigger no fetch (official). Loaded but
   * outside the virtual window: scroll the virtual list to its offset
   * first, then center + shake once rendered.
   */
  const jumpToMessage = (targetId: string, returnToId?: string): boolean => {
    if (!byId.has(targetId)) return false;
    const container = scrollElRef.current;
    const findEl = () => container?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(targetId)}"]`,
    ) ?? null;
    const finish = (el: HTMLElement) => {
      const before = container?.scrollTop ?? 0;
      el.scrollIntoView({ block: "center", behavior: "auto" });
      if (container) logScrollDebug("talk", container, `jump-scrollIntoView id=${targetId}`, before);
      shakeMessage(targetId);
    };
    stickBottomRef.current = false;
    if (returnToId) {
      setJumpStack((prev) => (prev[prev.length - 1] === returnToId ? prev : [...prev, returnToId]));
    }
    const el = findEl();
    if (el) { finish(el); return true; }
    const rowIndex = rows.findIndex((row) => row.some((m) => m.id === targetId));
    if (rowIndex < 0 || !container) return false;
    let offset = 0;
    for (let i = 0; i < rowIndex; i++) offset += virtual.heightOf(i);
    const beforeJump = container.scrollTop;
    container.scrollTop = Math.max(
      0,
      offset - container.clientHeight / 2 + virtual.heightOf(rowIndex) / 2,
    );
    logScrollDebug("talk", container, `jump-offset id=${targetId} row=${rowIndex}`, beforeJump);
    // Render the target window now; do not rely on the scroll event
    // (or a per-render ref sync, which the stable ref removed).
    virtual.syncScrollState();
    let tries = 0;
    const retry = () => {
      const rendered = findEl();
      if (rendered) { finish(rendered); return; }
      if (++tries < 12) requestAnimationFrame(retry);
    };
    requestAnimationFrame(retry);
    return true;
  };

  // nv/chatMsg focus: once history is in, jump to the target;
  // page older history (bounded) until it appears.
  const focusDoneRef = useRef<string | null>(null);
  const focusPagesRef = useRef(0);
  useEffect(() => {
    if (!focusMessageId || !messages) return;
    if (focusDoneRef.current === focusMessageId) return;
    if (byId.has(focusMessageId)) {
      focusDoneRef.current = focusMessageId;
      stickBottomRef.current = false;
      requestAnimationFrame(() => jumpToMessage(focusMessageId));
      return;
    }
    if (cursor && !loadingOlder && focusPagesRef.current < 20) {
      focusPagesRef.current++;
      void loadOlder();
    } else if (!cursor && !loadingOlder) {
      focusDoneRef.current = focusMessageId;
      setNotice("対象メッセージが見つかりませんでした");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMessageId, messages, byId, cursor, loadingOlder]);

  const returnFromJump = () => {
    const target = jumpStack[jumpStack.length - 1];
    if (!target) return;
    setJumpStack((prev) => prev.slice(0, -1));
    jumpToMessage(target);
  };

  // ---- In-room search ---------------------------------------------------
  // Loaded messages only (no extra fetch, no FTS): body substring,
  // case/width-insensitive. Unsent and undecrypted bodies are out.
  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().normalize("NFKC").toLowerCase();
    if (!q) return [] as MessageDto[];
    return (messages ?? []).filter((m) =>
      !m.unsent
      && m.e2eeState !== "failed" && m.e2eeState !== "no-key"
      && (m.text ?? "").normalize("NFKC").toLowerCase().includes(q));
  }, [messages, searchQuery]);
  const searchCurrent = searchMatches.length
    ? Math.min(Math.max(searchIndex, 0), searchMatches.length - 1)
    : -1;
  // A new query starts from the newest match; 前へ walks older.
  useEffect(() => {
    if (searchQuery.trim() && searchMatches.length && searchIndex < 0) {
      setSearchIndex(searchMatches.length - 1);
    }
  }, [searchQuery, searchMatches.length, searchIndex]);
  useEffect(() => {
    if (searchOpen) searchBarRef.current?.querySelector("input")?.focus();
  }, [searchOpen]);
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchIndex(-1);
  };
  const moveSearch = (delta: number) => {
    if (!searchMatches.length) return;
    const next = (searchCurrent + delta + searchMatches.length) % searchMatches.length;
    setSearchIndex(next);
    jumpToMessage(searchMatches[next].id);
  };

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

  const download = async (m: MessageDto, quiet = false): Promise<boolean> => {
    try {
      if (m.kind === "sticker" && m.sticker) {
        const blob = await backend.downloadMedia(m);
        const href = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = href;
        a.download = defaultMediaFileName(m, blob);
        a.click();
        setTimeout(() => URL.revokeObjectURL(href), 10000);
      } else {
        await saveMedia(backend, m);
      }
      return true;
    } catch (e) {
      if (!quiet) setNotice(`メディアを取得できませんでした: ${errText(e)}`);
      return false;
    }
  };

  // 保存 | 名前を付けて保存 | 転送 (action row under media messages).
  const mediaActions: MediaActions = {
    onSave: (list) => {
      void (async () => {
        let ok = 0;
        for (const m of list) if (await download(m, true)) ok++;
        setNotice(ok === list.length
          ? `${ok}件を保存しました`
          : `${ok}/${list.length}件を保存しました（取得できないメディアがありました）`);
      })();
    },
    onSaveAs: (list) => {
      void (async () => {
        // showSaveFilePicker names one file at a time; several images
        // (image_group) go through the name-prefix dialog instead.
        if (list.length === 1 && hasSaveFilePicker()) {
          try {
            if (await saveMediaAs(backend, list[0])) {
              setNotice("保存しました");
              return;
            }
          } catch (e) {
            setNotice(`保存できませんでした: ${errText(e)}`);
            return;
          }
        }
        setSaveAsFor(list);
      })();
    },
    onForward: (list) => setForwardFor(list),
  };
  const saveAsWithName = async (list: MessageDto[], name: string) => {
    setSaveAsFor(null);
    let ok = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      try {
        if (list.length === 1) {
          await saveMedia(backend, m, name);
        } else {
          const { blob } = await loadMediaBlob(backend, m);
          const ext = defaultMediaFileName(m, blob).match(/\.[^.]+$/)?.[0] ?? "";
          await saveMedia(backend, m, `${name}-${i + 1}${ext}`);
        }
        ok++;
      } catch { /* counted below */ }
    }
    setNotice(ok === list.length
      ? `${ok}件を保存しました`
      : `${ok}/${list.length}件を保存しました（取得できないメディアがありました）`);
  };
  const forwardTo = async (list: MessageDto[], dest: { mid: string; name: string }) => {
    setForwardFor(null);
    let ok = 0;
    let lastError = "";
    for (const m of list) {
      try {
        const sent = await forwardMedia(backend, m, dest.mid);
        if (dest.mid === chatMid) appendOwn(sent);
        ok++;
      } catch (e) {
        lastError = errText(e);
      }
    }
    setNotice(ok === list.length
      ? `${dest.name}に${ok}件を転送しました`
      : `${ok}/${list.length}件を転送しました${lastError ? `: ${lastError}` : ""}`);
  };

  // Selection mode helpers.
  const selectionFor = (m: MessageDto): MediaSelection | undefined =>
    selecting && MEDIA_KINDS.includes(m.kind) && !m.unsent
      ? {
          selected: selectedIds.has(m.id),
          onToggle: () => setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(m.id)) next.delete(m.id);
            else next.add(m.id);
            return next;
          }),
        }
      : undefined;
  const bulkDownload = async () => {
    const list = (messages ?? []).filter((m) => selectedIds.has(m.id));
    if (!list.length || bulkDownloading) return;
    setBulkDownloading(true);
    let ok = 0;
    for (const m of list) {
      if (await download(m, true)) ok++;
      // Browsers throttle back-to-back downloads; space them out.
      await new Promise((r) => setTimeout(r, 350));
    }
    setBulkDownloading(false);
    setNotice(ok === list.length
      ? `${ok}件をダウンロードしました`
      : `${ok}/${list.length}件をダウンロードしました（取得できないメディアがありました）`);
    if (ok === list.length) {
      setSelecting(false);
      setSelectedIds(new Set());
    }
  };

  // ---- OBS media upload (attach / drag&drop / paste) ----
  const obsEnabled = conn.obsMode !== "disabled";
  const e2eeChat = kind === "talk" && (chatMid.startsWith("u") || chatMid.startsWith("c"));
  const addFiles = (files: FileList | File[]) => {
    const list = [...files].filter((f) => f.size > 0);
    if (!list.length) return;
    if (!obsEnabled) {
      setNotice(hasCrossOriginFetch()
        ? "OBSが無効です。設定 > 接続設定で obsMode を direct にしてください。"
        : "ブックマークレット版ではOBS直接取得はCORSでブロックされます。設定 > 接続設定で自前proxyを指定するか、Chrome拡張版・userscript版を使ってください。");
      return;
    }
    setPendingFiles((prev) => [...prev, ...list]);
    setUploadState(null);
  };
  const sendPendingFiles = async () => {
    if (uploadState && !uploadState.error) return;
    const files = pendingFiles;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    let index = 0;
    try {
      for (; index < files.length; index++) {
        const file = files[index];
        setUploadState({ index, progress: null, error: "" });
        const sent = await backend.uploadMedia(chatMid, file, {
          signal: controller.signal,
          onProgress: (progress) => setUploadState({ index, progress, error: "" }),
        });
        seedLocalMedia(sent, file);
        appendOwn(sent);
        // Media sends carry no relation (official); the reply target is
        // only cleared.
        setReplyTo(null);
        setPendingFiles(files.slice(index + 1));
      }
      setPendingFiles([]);
      setUploadState(null);
      setNotice("");
    } catch (e) {
      const cancelled = e instanceof Error && e.name === "AbortError";
      setPendingFiles(files.slice(index));
      setUploadState({
        index: 0,
        progress: null,
        error: cancelled ? "送信をキャンセルしました" : `送信できませんでした: ${errText(e)}`,
      });
    } finally {
      uploadAbortRef.current = null;
    }
  };
  const phaseLabel = (progress: MediaTransferProgress | null): string => {
    switch (progress?.phase) {
      case "encrypting": return "暗号化中...";
      case "uploading": {
        if (progress.total) {
          const pct = Math.min(100, Math.round(((progress.loaded ?? 0) / progress.total) * 100));
          return `アップロード中... ${pct}%（${formatSize(progress.loaded)} / ${formatSize(progress.total)}）`;
        }
        return tt("keep.desc.uploading", "アップロード中...");
      }
      case "sending": return "送信中...";
      case "downloading": return tt("keep.desc.downloading", "ダウンロード中...");
      case "decrypting": return "復号中...";
      default: return "準備中...";
    }
  };

  // Media viewer gallery: loaded image/video/audio/file + sticker
  // messages, in room order (mediaViewPopup prev/next + gallery).
  const mediaItems = useMemo(
    () => (messages ?? []).filter((m) => !m.unsent && (
      (m.kind === "sticker" && m.sticker) ||
      ["image", "video", "audio", "file"].includes(m.kind)
    )),
    [messages],
  );
  const mediaIndex = mediaId ? mediaItems.findIndex((m) => m.id === mediaId) : -1;
  const mediaCurrent = mediaIndex >= 0 ? mediaItems[mediaIndex] : undefined;
  useEffect(() => {
    if (!mediaCurrent) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMediaId(null);
      if (e.key === "ArrowLeft" && mediaIndex > 0) setMediaId(mediaItems[mediaIndex - 1].id);
      if (e.key === "ArrowRight" && mediaIndex < mediaItems.length - 1) setMediaId(mediaItems[mediaIndex + 1].id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mediaCurrent, mediaIndex, mediaItems]);

  const onMarkdownClick = (e: MouseEvent) => {
    const anchor = (e.target as HTMLElement).closest?.("a");
    const href = anchor?.getAttribute("href");
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    handleLink(href, setNotice);
  };

  // Text body with long-message truncation. `full` renders the
  // popup copy (no truncation, no 続きを読む button).
  const renderTextBody = (m: MessageDto, full: boolean) => {
    const deco = decorations.get(m.id);
    const badges = deco?.badges?.length ? (
      <span class="ext-badges">{deco.badges.map((b) => <span key={b} class="ext-badge-chip">[{b}]</span>)}</span>
    ) : null;
    const effective = deco?.text ?? m.text ?? "";
    const long = !full && isLongMessageText(effective);
    const more = long ? (
      <>
        <span aria-hidden="true">…</span>
        <button
          type="button"
          class="long-text-more"
          onClick={(e) => { e.stopPropagation(); setLongTextFor(m.id); }}
        >続きを読む</button>
      </>
    ) : null;
    if (deco?.markdown) {
      const text = long ? truncateLongMessageText(effective) : effective;
      return (
        <span class={`msg-text ${m.unsent ? "ext-unsent-kept" : ""}`}>
          {badges}
          <span class="md-body" onClick={onMarkdownClick} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
          {more}
        </span>
      );
    }
    if (!deco?.text && m.decorations?.length) {
      const segs = long ? truncateDecorations(m.decorations) : m.decorations;
      return (
        <span class={`msg-text ${m.unsent ? "ext-unsent-kept" : ""}`}>
          {badges}
          {segs.map((seg, i) => {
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
            return <span key={i}><LinkifiedText text={seg.text} onNotice={setNotice} /></span>;
          })}
          {more}
        </span>
      );
    }
    const text = long ? truncateLongMessageText(effective) : effective;
    return (
      <span class={`msg-text ${m.unsent ? "ext-unsent-kept" : ""}`}>
        {badges}<LinkifiedText text={text} onNotice={setNotice} />{more}
      </span>
    );
  };

  const renderBody = (m: MessageDto) => {
    const deco = decorations.get(m.id);
    const badges = deco?.badges?.length ? (
      <span class="ext-badges">{deco.badges.map((b) => <span key={b} class="ext-badge-chip">[{b}]</span>)}</span>
    ) : null;
    if (m.unsent) {
      if (deco?.text) return renderTextBody(m, false);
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
    if (m.kind === "note") {
      const openNote = () => {
        const homeId = m.note?.homeId;
        let scope: NoteScope;
        if (homeId?.startsWith("s") || kind === "square") {
          scope = {
            kind: "square",
            squareMid: homeId?.startsWith("s") ? homeId : (squareMid ?? ""),
            // Return context: current Square chat, or the squareMid
            // itself when tapped from a Talk room.
            chatMid: kind === "square" ? chatMid : (homeId?.startsWith("s") ? homeId : chatMid),
          };
        } else {
          scope = { kind: "group", chatMid: homeId ?? chatMid };
        }
        navigate(m.note?.postId ? notePath(scope, m.note.postId) : notesPath(scope));
      };
      return (
        <button type="button" class="note-share-card" onClick={openNote} aria-label="ノートを開く">
          <span class="note-share-head"><Icon name="note" size={16} /> {tt("talk.menu.notes", "ノート")}</span>
          <span class="note-share-text">{m.text || "ノートを共有しました"}</span>
        </button>
      );
    }
    if (m.kind === "flex" && m.flex) {
      return <FlexMessageView message={m} onNotice={setNotice} />;
    }
    if (m.kind === "rich") {
      return <RichMessageView message={m} onNotice={setNotice} />;
    }
    if (m.kind === "contact") {
      const displayName = m.contact?.displayName || m.text || tt("chat.contact.label", "連絡先");
      const contactMid = m.contact?.mid;
      const inner = (
        <>
          {contactMid
            ? <Avatar name={displayName} pictureUrl={avatarOf(contactMid)} size={44} mid={contactMid} />
            : (
              <span class="contact-card-icon" aria-hidden="true">
                <Icon name="friends" size={24} />
              </span>
            )}
          <span class="contact-card-main">
            <strong class="contact-card-name">{displayName}</strong>
            <span class="contact-card-label">{tt("chat.contact.label", "連絡先")}</span>
          </span>
          <span class="contact-card-arrow" aria-hidden="true">›</span>
        </>
      );
      if (contactMid) {
        // Fetch first, open only on success (profilePopup contract):
        // a failed lookup shows a notice and opens nothing. The
        // fetched user lands in this room's own ProfileModal, so a
        // friend-add button there (feature B) connects automatically.
        const openContact = async () => {
          if (!backend.getProfileByMid) {
            setNotice("プロフィールを取得できませんでした");
            return;
          }
          try {
            const user = await backend.getProfileByMid(contactMid);
            setProfileUser({
              ...user,
              isSelf: user.isSelf ?? (contactMid === profile.mid),
            });
          } catch {
            setNotice("プロフィールを取得できませんでした（存在しないmidか、取得できないユーザーです）");
          }
        };
        return (
          <button
            type="button"
            class="contact-card"
            aria-label={`${displayName}のプロフィール`}
            onClick={() => void openContact()}
          >
            {inner}
          </button>
        );
      }
      if (m.contact?.vCard) {
        return (
          <button
            type="button"
            class="contact-card"
            aria-label={`${displayName}の連絡先`}
            onClick={() => setVCardFor(m)}
          >
            {inner}
          </button>
        );
      }
      return <span class="contact-card contact-card-static">{inner}</span>;
    }
    if (m.kind === "sticker" && m.sticker) {
      return (
        <button type="button" class="sticker-view button-view" aria-label="スタンプを拡大表示" onClick={() => setMediaId(m.id)}>
          <img class="sticker-img thumbnail" src={m.sticker.imageUrl} alt={tt("chat.btn.sticker", "スタンプ")} loading="lazy" referrerPolicy="no-referrer" />
        </button>
      );
    }
    if (MEDIA_KINDS.includes(m.kind)) {
      return (
        <MessageMedia
          backend={backend}
          message={m}
          obsEnabled={obsEnabled}
          selection={selectionFor(m)}
          onOpenViewer={() => setMediaId(m.id)}
          onDownload={() => void download(m)}
          actions={obsEnabled && !selecting ? mediaActions : undefined}
        />
      );
    }
    if (m.text) {
      return (
        <>
          {renderTextBody(m, false)}
          {ui.urlPreview && <UrlPreviewList text={decorations.get(m.id)?.text ?? m.text} />}
        </>
      );
    }
    return <span class="msg-text muted">[{KIND_LABEL()[m.kind] ?? m.kind}]</span>;
  };

  const renderRowBody = (row: MessageDto[]) => {
    if (row.length > 1) {
      return (
        <ImageGroup
          backend={backend}
          messages={row}
          obsEnabled={obsEnabled}
          selectionFor={selectionFor}
          onOpenViewer={(m) => setMediaId(m.id)}
          actions={obsEnabled && !selecting ? mediaActions : undefined}
        />
      );
    }
    return renderBody(row[0]);
  };

  const menuMessage = menuFor ? (messages ?? []).find((msg) => msg.id === menuFor.id) : undefined;
  const longTextMessage = longTextFor
    ? (messages ?? []).find((msg) => msg.id === longTextFor)
    : undefined;
  const reactionListEntries = reactionListFor
    ? (messages ?? [])
      .filter((msg) => reactionListFor.includes(msg.id))
      .flatMap((msg) => msg.reactions ?? [])
    : [];

  return (
    <section
      class={`talk-room chatroom ${dragOver ? "drag-over" : ""}`}
      aria-label={title}
      data-mid={chatMid}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onDragEnter={(e) => { e.preventDefault(); dragDepthRef.current++; setDragOver(true); }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => { dragDepthRef.current = Math.max(0, dragDepthRef.current - 1); if (!dragDepthRef.current) setDragOver(false); }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragOver(false);
        if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
      }}
    >
      {dragOver && <div class="drop-overlay" aria-hidden="true">ファイルをドロップして送信</div>}
      <header class="room-header chatroom-header header">
        <div class="room-header-inner inner">
          <button type="button" class="btn btn-ghost room-back" onClick={onBack} aria-label={tt("common.btn.back", "戻る")}><Icon name="back" /></button>
          <button
            type="button"
            class="room-name-button button-name"
            aria-label={chat?.type === "user" || kind === "square" && !chat?.memberCount ? `${title}のプロフィール` : `${title}のメンバー`}
            onClick={() => {
              if (kind === "square" && squareMid) setSquareCoverOpen(true);
              else if (chat?.type === "user") setProfileUser(userOf(chatMid));
              else if (chat && (chat.type === "group" || chat.type === "room")) setGroupCoverOpen(true);
              else void openMembers();
            }}
          >
            <Avatar name={title} pictureUrl={chat?.pictureUrl ?? avatarOf(chatMid)} size={36} mid={chatMid} />
            <span class="room-title">
              <strong class="room-name name">
                {title}
                {chat?.memberCount != null && chat.type !== "user" && <span class="member-count"> {chat.memberCount}</span>}
                {muted && <span class="mute-mark icon-mute" role="img" aria-label={tt("menu.toast.allNotification.on", "通知オフ")} title={tt("menu.toast.allNotification.on", "通知オフ")}><Icon name="mute" size={14} /></span>}
              </strong>
              {subtitle && <span class="room-sub">{subtitle}</span>}
              {chat?.memberCount != null && chat.type !== "user" && <span class="room-sub">{chat.memberCount}人</span>}
              {kind === "talk" && chat?.type === "group" && <span class="room-sub">{tt("chat.group.msg.e2ee.guide", "Letter Sealingが適用されています").replace("\n", "")}</span>}
            </span>
          </button>
          <div class="room-actions action-group">
            {(extHost?.buttonsFor("chatHeader") ?? []).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button" class="btn btn-ghost btn-small ext-touch-btn"
                title={b.extName}
                onClick={() => extHost?.clickButton(b.extId, b.buttonId, {
                  location: "chatHeader", chatMid, square: kind === "square",
                  squareChatMid: kind === "square" ? chatMid : undefined, squareMid,
                  chat: chat ? toLineChat(chat) : undefined,
                  target: { kind: kind === "square" ? "squareChat" : chat?.type === "group" ? "group" : "chat",
                    data: chat ? toLineChat(chat) : { chatMid } },
                })}>
                {b.label}
              </button>
            ))}
            {onOpenNotes && (
              <button type="button" class="btn btn-ghost btn-small room-notes-btn" onClick={onOpenNotes} aria-label={tt("talk.menu.notes", "ノート")}>
                <Icon name="note" size={16} /> <span class="room-action-label">{tt("talk.menu.notes", "ノート")}</span>
              </button>
            )}
            {onOpenAlbums && (
              <button type="button" class="btn btn-ghost btn-small room-notes-btn" onClick={onOpenAlbums} aria-label={tt("chat.menu.albums", "アルバム")}>
                <Icon name="mediaDefault" size={16} /> <span class="room-action-label">{tt("chat.menu.albums", "アルバム")}</span>
              </button>
            )}
            <button
              type="button"
              class={`btn btn-ghost room-icon-btn ${searchOpen ? "active" : ""}`}
              aria-pressed={searchOpen}
              aria-label={tt("chat.menu.searchMsgs", "トークを検索")}
              title={tt("chat.menu.searchMsgs", "トークを検索")}
              onClick={() => { if (searchOpen) closeSearch(); else setSearchOpen(true); }}
            >
              <Icon name="search" size={18} />
            </button>
            <button
              type="button"
              class={`btn btn-ghost room-icon-btn button-alarm ${muted ? "active" : ""}`}
              aria-pressed={muted}
              aria-label={muted ? "通知をオンにする（この端末内のみ）" : "通知をオフにする（この端末内のみ）"}
              title={muted ? "通知オフ（この端末内のみ）" : tt("menu.toast.allNotification.off", "通知オン")}
              onClick={toggleMuted}
            >
              <Icon name="mute" size={18} />
            </button>
            <button
              type="button"
              class="btn btn-ghost room-icon-btn button-more"
              aria-label="その他の操作"
              aria-expanded={headerMenu}
              aria-haspopup="menu"
              onClick={() => setHeaderMenu(!headerMenu)}
            >
              <Icon name="more" size={20} />
            </button>
          </div>
        </div>
        {headerMenu && (
          <>
          <div class="menu-backdrop" onClick={() => setHeaderMenu(false)} />
          <div class="room-header-menu msg-menu" role="menu" aria-label="その他の操作">
            <button type="button" role="menuitem" onClick={() => void openMembers()}>
              
              {tt("group.title.members", "メンバー")}{chat?.memberCount != null && chat.type !== "user" ? `（${chat.memberCount}人）` : ""}
            </button>
            {chat?.type === "user" && (
              <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); setProfileUser(userOf(chatMid)); }}>
                
                {tt("buddy.label.info.title", "プロフィール")}
              </button>
            )}
            {onOpenNotes && (
              <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); onOpenNotes(); }}>{tt("talk.menu.notes", "ノート")}</button>
            )}
            {onOpenAlbums && (
              <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); onOpenAlbums(); }}>{tt("chat.menu.albums", "アルバム")}</button>
            )}
            {(kind === "square" || chat?.type === "group" || chat?.type === "room") && (
              <button type="button" role="menuitem"
                onClick={() => {
                  setHeaderMenu(false);
                  void openPollLiff(backend, kind === "square"
                    ? { squareChatMid: chatMid, squareMid }
                    : { chatMid });
                }}>
                投票
              </button>
            )}
            <button type="button" role="menuitem" disabled={exporting !== null}
              onClick={() => void exportHistory("txt")}>
              {exporting === "txt" ? "履歴を取得中…" : "トーク履歴をtxtでダウンロード"}
            </button>
            <button type="button" role="menuitem" disabled={exporting !== null}
              onClick={() => void exportHistory("json")}>
              {exporting === "json" ? "履歴を取得中…" : "トーク履歴をthrift JSONでダウンロード"}
            </button>
            <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); toggleMuted(); }}>
              {muted ? "通知をオンにする（この端末内のみ）" : "通知をオフにする（この端末内のみ）"}
            </button>
            {kind === "square" && squareMid && (
              <>
                <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); setAdminOpen("squareProfile"); }}>
                  このオープンチャットでのプロフィール
                </button>
                <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); setAdminOpen("squareAdmin"); }}>
                  オープンチャット管理
                </button>
                <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); setAdminOpen("squareInvite"); }}>
                  招待・退会
                </button>
              </>
            )}
            {kind === "talk" && (chat?.type === "group" || chat?.type === "room") && (
              <button type="button" role="menuitem" onClick={() => { setHeaderMenu(false); setAdminOpen("groupAdmin"); }}>
                グループ管理
              </button>
            )}
            {(extHost?.buttonsFor("chatMenu") ?? []).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button" role="menuitem" title={b.extName}
                onClick={() => {
                  setHeaderMenu(false);
                  extHost?.clickButton(b.extId, b.buttonId, {
                    location: "chatMenu", chatMid, square: kind === "square",
                    squareChatMid: kind === "square" ? chatMid : undefined, squareMid,
                    chat: chat ? toLineChat(chat) : undefined,
                    target: { kind: kind === "square" ? "squareChat" : chat?.type === "group" ? "group" : "chat",
                      data: chat ? toLineChat(chat) : { chatMid } },
                  });
                }}>{b.label}</button>
            ))}
            {kind === "talk" && chat?.type === "group" &&
              dedupeExtMenuButtons(
                extHost?.buttonsFor("chatMenu") ?? [],
                extHost?.buttonsFor("groupMenu") ?? [],
              ).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button" role="menuitem" title={b.extName}
                onClick={() => {
                  setHeaderMenu(false);
                  extHost?.clickButton(b.extId, b.buttonId, {
                    location: "groupMenu", chatMid,
                    chat: chat ? toLineChat(chat) : undefined,
                    target: { kind: "group", data: chat ? toLineChat(chat) : { chatMid } },
                  });
                }}>{b.label}</button>
            ))}
            {kind === "square" &&
              dedupeExtMenuButtons(
                extHost?.buttonsFor("chatMenu") ?? [],
                extHost?.buttonsFor("squareChatMenu") ?? [],
              ).map((b) => (
              <button key={`${b.extId}:${b.buttonId}`} type="button" role="menuitem" title={b.extName}
                onClick={() => {
                  setHeaderMenu(false);
                  extHost?.clickButton(b.extId, b.buttonId, {
                    location: "squareChatMenu", chatMid, square: true,
                    squareChatMid: chatMid, squareMid,
                    squareChat: toLineSquareChat({
                      mid: chatMid, squareMid: squareMid ?? "", name: title,
                      unreadCount: chat?.unreadCount ?? 0,
                    }),
                    target: { kind: "squareChat", data: toLineSquareChat({
                      mid: chatMid, squareMid: squareMid ?? "", name: title,
                      unreadCount: chat?.unreadCount ?? 0,
                    }) },
                  });
                }}>{b.label}</button>
            ))}
          </div>
          </>
        )}
      </header>

      {announcements.length > 0 && (
        <div class="announce-bar" role="region"
          aria-label={tt("announcement.message.annoucement", "アナウンス")}>
          <button
            type="button"
            class="announce-bar-head"
            aria-expanded={announceExpanded}
            onClick={() => setAnnounceExpanded(!announceExpanded)}
          >
            <span class="announce-bar-icon" aria-hidden="true">
              <Icon name="megaphone" size={18} />
            </span>
            <span class="announce-bar-text">{announcements[0].text}</span>
            {announcements.length > 1 && (
              <span class="announce-bar-count">{announcements.length}</span>
            )}
            <span class={`announce-bar-chevron ${announceExpanded ? "open" : ""}`} aria-hidden="true">
              <Icon name="chevronDown" size={16} />
            </span>
          </button>
          {announceExpanded && (
            <ul class="announce-list">
              {announcements.map((a) => (
                <li key={a.seq} class="announce-item">
                  {kind === "talk" && a.link ? (
                    /* Talk: the URI itself is not shown; tapping the
                       announcement fires it. */
                    <button
                      type="button"
                      class="announce-item-body announce-item-tap"
                      onClick={() => handleLink(a.link!, setNotice)}
                    >
                      <span class="announce-item-text">{a.text}</span>
                      {(a.creatorMid || a.createdAt) && (
                        <span class="announce-item-meta">
                          {a.creatorMid && <span>{nameOf(a.creatorMid)}</span>}
                          {a.createdAt && (
                            <time dateTime={new Date(a.createdAt).toISOString()}>
                              {formatDateLabel(a.createdAt)} {formatTime(a.createdAt)}
                            </time>
                          )}
                        </span>
                      )}
                    </button>
                  ) : (
                    <div class="announce-item-body">
                      <p class="announce-item-text">
                        <LinkifiedText text={a.text} onNotice={setNotice} />
                      </p>
                      {a.link && (
                        <button
                          type="button"
                          class="announce-item-link"
                          onClick={() => handleLink(a.link!, setNotice)}
                        >
                          {a.link}
                        </button>
                      )}
                      {(a.creatorMid || a.createdAt) && (
                        <div class="announce-item-meta">
                          {a.creatorMid && <span>{nameOf(a.creatorMid)}</span>}
                          {a.createdAt && (
                            <time dateTime={new Date(a.createdAt).toISOString()}>
                              {formatDateLabel(a.createdAt)} {formatTime(a.createdAt)}
                            </time>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    class="btn btn-danger-outline btn-small announce-item-delete"
                    onClick={() => setAnnounceDeleteFor(a)}
                  >
                    {tt("announce.unannounce", "アナウンス解除")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {announceDeleteFor && (
        <ConfirmDialog
          title={tt("announce.unannounce", "アナウンス解除")}
          body="このアナウンスを解除しますか？"
          confirmLabel={tt("announce.unannounce", "アナウンス解除")}
          busy={announceBusy}
          onConfirm={() => void deleteAnnouncement(announceDeleteFor)}
          onClose={() => setAnnounceDeleteFor(null)}
        >
          <p class="announce-delete-preview">{announceDeleteFor.text}</p>
        </ConfirmDialog>
      )}

      {kind === "talk" && (chat?.type === "group" || chat?.type === "room")
        && !inviteBannerDone
        && ((chat as AdminChat | undefined)?.inviteeMids ?? []).includes(profile.mid) && (
        <div class="invite-banner" role="status">
          <span>このグループに招待されています</span>
          <button
            type="button"
            class="btn btn-primary btn-small"
            onClick={() => {
              const accept = v097(backend).acceptChatInvitation;
              if (!accept) { setNotice("招待の承認はこのバックエンドで未対応です"); return; }
              void accept.call(backend, chatMid)
                .then(() => { setInviteBannerDone(true); setNotice("参加しました"); })
                .catch((e: unknown) => setNotice(`参加できませんでした: ${errText(e)}`));
            }}
          >
            参加する
          </button>
          <button
            type="button"
            class="btn btn-danger-outline btn-small"
            onClick={() => setRejectInviteConfirm(true)}
          >
            拒否する
          </button>
        </div>
      )}
      {rejectInviteConfirm && (
        <ConfirmDialog
          title="招待を拒否"
          body="このグループへの招待を拒否しますか？"
          confirmLabel="拒否する"
          onConfirm={() => {
            const reject = v097(backend).rejectChatInvitation;
            if (!reject) {
              setRejectInviteConfirm(false);
              setNotice("招待の拒否はこのバックエンドで未対応です");
              return;
            }
            void reject.call(backend, chatMid)
              .then(() => {
                setRejectInviteConfirm(false);
                setInviteBannerDone(true);
                setNotice("招待を拒否しました");
              })
              .catch((e: unknown) => {
                setRejectInviteConfirm(false);
                setNotice(`拒否できませんでした: ${errText(e)}`);
              });
          }}
          onClose={() => setRejectInviteConfirm(false)}
        />
      )}

      {searchOpen && (
        <div
          class="media-select-bar"
          ref={searchBarRef}
          role="search"
          aria-label={tt("chat.menu.searchMsgs", "トークを検索")}
          style={{ padding: "0 12px 0 0", borderTop: "none", borderBottom: "1px solid var(--border-soft)" }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) {
              e.preventDefault();
              if (searchCurrent >= 0) jumpToMessage(searchMatches[searchCurrent].id);
            } else if (e.key === "Escape") {
              closeSearch();
            }
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <SearchBox
              value={searchQuery}
              onInput={(value) => { setSearchQuery(value); setSearchIndex(-1); }}
              placeholder={tt("talk.search.hint", "メッセージを検索")}
            />
          </div>
          <span class="media-select-count" aria-live="polite">
            {searchQuery.trim()
              ? searchMatches.length
                ? `${searchCurrent + 1}/${searchMatches.length}`
                : tt("chat.msg.search.result.noResult", "検索結果がありません")
              : ""}
          </span>
          <button type="button" class="btn btn-ghost btn-small" disabled={!searchMatches.length}
            aria-label="前の一致へ" onClick={() => moveSearch(-1)}>
            前へ
          </button>
          <button type="button" class="btn btn-ghost btn-small" disabled={!searchMatches.length}
            aria-label="次の一致へ" onClick={() => moveSearch(1)}>
            次へ
          </button>
          <button type="button" class="btn btn-ghost btn-small"
            aria-label={tt("chat.btn.close.tooltip", "閉じる")} onClick={closeSearch}>
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      <div class="room-scroll content-area" ref={roomScrollRef} role="log" aria-label={`${title}のメッセージ`}>
        {error && <ErrorBox message={error} onRetry={() => void load()} />}
        {messages === null && <Spinner />}
        {cursor && (
          <div class="load-older">
            <button type="button" class="btn btn-ghost btn-small" disabled={loadingOlder} onClick={() => void loadOlder()}>
              {loadingOlder ? tt("common.loading", "読み込み中...") : tt("chat.label.showPrev", "以前のトークを表示")}
            </button>
          </div>
        )}
        {historyError && (
          <div class="history-error" role="alert">
            履歴を取得できませんでした: {historyError}{" "}
            <button type="button" class="btn btn-ghost btn-small" onClick={() => void loadOlder()}>{tt("common.btn.retry", "再試行")}</button>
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
        {rows.slice(virtual.range.start, virtual.range.end).map((row, offset) => {
          const i = virtual.range.start + offset;
          const m = row[row.length - 1];
          const first = row[0];
          const prevRow = rows[i - 1];
          const prev = prevRow?.[prevRow.length - 1];
          const showDate = !prev || !sameDay(prev.createdAt, first.createdAt);
          const own = m.fromMid === profile.mid;
          // Theme bubble image mode (styles.css .bubble-img): notail
          // from the 2nd consecutive message of the same sender
          // (same day, previous row not a system message).
          const bubbleNotail = Boolean(prev && prev.fromMid === m.fromMid
            && prev.kind !== "system" && !showDate);
          const bubbleImg = own
            ? themeImages.has("bubble-own") || themeImages.has("bubble-own-notail")
            : themeImages.has("bubble-other") || themeImages.has("bubble-other-notail");
          const quoted = row.length === 1 && m.replyToId ? byId.get(m.replyToId) : undefined;
          const isReply = row.length === 1 && Boolean(m.replyToId);
          // Sticker replies take the separate official form (no bubble
          // background, reply icon beside the sticker).
          const replyStickerForm = isReply && m.kind === "sticker" && !m.unsent && Boolean(m.sticker);
          const shaking = shakeId !== null && row.some((x) => x.id === shakeId);
          // Menu target: the tapped tile inside an image_group, else
          // the row's (last) message.
          const targetId = (e: Event): string => {
            const id = (e.target as HTMLElement).closest?.("[data-message-id]")
              ?.getAttribute("data-message-id");
            return id && row.some((x) => x.id === id) ? id : m.id;
          };
          const rowReactions = row.flatMap((x) => x.reactions ?? []);
          if (m.kind === "system") {
            return (
              <div key={first.id} ref={virtual.measureRef(first.id)} class="virtual-item" data-message-id={first.id} data-mid={m.fromMid}>
                {showDate && <div class="date-separator date-wrap"><span class="date">{formatDateLabel(m.createdAt)}</span></div>}
                <div class="system-msg system-message"><span class="text"><LinkifiedText text={m.text ?? ""} onNotice={setNotice} /></span></div>
              </div>
            );
          }
          return (
            <div key={first.id} ref={virtual.measureRef(first.id)} class="virtual-item" data-message-id={first.id} data-mid={m.fromMid}>
              {showDate && <div class="date-separator date-wrap"><span class="date">{formatDateLabel(first.createdAt)}</span></div>}
              <div class={`msg-row message ${own ? "own reverse" : "other"} ${shaking ? `msg-focus-highlight ${own ? "reply-shake reply-shake-left" : "reply-shake reply-shake-right"}` : ""}`} data-message-id={m.id} data-mid={m.fromMid}
                onDblClick={(e: MouseEvent) => {
                  // Double-click starts a reply (official), except on the
                  // quote itself / profile / links / media action row.
                  if ((e.target as HTMLElement).closest?.(".reply-origin, .msg-avatar, .msg-sender, a, .media-action-row, .reactions")) return;
                  const target = row.find((x) => x.id === targetId(e)) ?? m;
                  startReply(target, true);
                }}
                onContextMenu={(e: MouseEvent) => {
                  e.preventDefault();
                  setPaidPickerFor(null);
                  setMenuFor({ id: targetId(e), x: e.clientX, y: e.clientY });
                }}
                onTouchStart={(e: TouchEvent) => {
                  const t = e.touches[0];
                  if (!t) return;
                  const x = t.clientX, y = t.clientY;
                  const id = targetId(e);
                  longPressRef.current = {
                    x, y,
                    timer: window.setTimeout(() => {
                      setPaidPickerFor(null);
                      setMenuFor({ id, x, y });
                    }, 500),
                  };
                }}
                onTouchMove={(e: TouchEvent) => {
                  const lp = longPressRef.current;
                  const t = e.touches[0];
                  if (lp && t && (Math.abs(t.clientX - lp.x) > 10 || Math.abs(t.clientY - lp.y) > 10)) {
                    clearTimeout(lp.timer);
                    longPressRef.current = null;
                  }
                }}
                onTouchEnd={() => {
                  if (longPressRef.current) clearTimeout(longPressRef.current.timer);
                  longPressRef.current = null;
                }}
                onTouchCancel={() => {
                  if (longPressRef.current) clearTimeout(longPressRef.current.timer);
                  longPressRef.current = null;
                }}>
                {!own && (
                  <button type="button" class="msg-avatar button-profile" data-mid={m.fromMid}
                    aria-label={`${nameOf(m.fromMid)}のプロフィール`}
                    onClick={() => setProfileUser(userOf(m.fromMid))}>
                    <Avatar name={nameOf(m.fromMid)} pictureUrl={avatarOf(m.fromMid)} size={36} mid={m.fromMid} />
                  </button>
                )}
                <div class="msg-col content">
                  {!own && (kind === "square" || chat?.type !== "user") && (
                    <button type="button" class="msg-sender username button-username" data-mid={m.fromMid}
                      onClick={() => setProfileUser(userOf(m.fromMid))}>
                      {nameOf(m.fromMid)}
                    </button>
                  )}
                  <div class="msg-line">
                    {own && (
                      <span class="msg-meta meta">
                        {m.readByCount != null && m.readByCount > 0 && (
                          <span class="read-count">{tt("chat.msg.read", "既読")}{m.readByCount > 1 ? ` ${m.readByCount}` : ""}</span>
                        )}
                        <time class="msg-time send-time" dateTime={new Date(m.createdAt).toISOString()}>{formatTime(m.createdAt)}</time>
                        {m.e2eeState === "decrypted" && <LockIcon title="Letter Sealingで復号済み" />}
                      </span>
                    )}
                    <div class={`bubble content-inner ${own ? "bubble-own" : "bubble-other"} ${bubbleImg ? "bubble-img" : ""} ${bubbleNotail ? "bubble-notail" : ""} ${m.kind === "sticker" && !m.unsent ? "bubble-sticker" : ""} ${m.kind === "flex" && !m.unsent ? "bubble-flex" : ""} ${m.kind === "rich" && !m.unsent ? "bubble-rich" : ""} ${(row.length > 1 || m.kind === "image" || m.kind === "video") && !m.unsent && m.e2eeState !== "failed" && m.e2eeState !== "no-key" ? "bubble-media" : ""} ${isReply ? "bubble-reply" : ""} ${replyStickerForm ? "bubble-reply-sticker" : ""}`}
                      data-reply-to={isReply ? m.replyToId : undefined}
                      data-quoted-kind={isReply ? (quoted && !quoted.unsent ? quoted.kind : "missing") : undefined}>
                      {isReply && (quoted && !quoted.unsent ? (
                        <button type="button" class="reply-origin" aria-label="See in chat"
                          onClick={() => jumpToMessage(m.replyToId!, m.id)}>
                          <ReplyQuoteContent
                            quoted={quoted}
                            name={quoteNameOf(quoted.fromMid)}
                            avatarUrl={avatarOf(quoted.fromMid)}
                            isMine={quoted.fromMid === profile.mid}
                          />
                        </button>
                      ) : (
                        // Unsent / unloaded original: plain text, no button
                        // (official). Preserved unsent text (unsend-keep)
                        // stays on the original row, not in the quote.
                        <div class="reply-origin reply-origin-missing">
                          {tt("reply.no.original.message", "元のメッセージはありません")}
                        </div>
                      ))}
                      {isReply
                        ? <div class="reply-body">{renderRowBody(row)}</div>
                        : renderRowBody(row)}
                    </div>
                    {!own && (
                      <span class="msg-meta meta">
                        <time class="msg-time send-time" dateTime={new Date(m.createdAt).toISOString()}>{formatTime(m.createdAt)}</time>
                        {m.e2eeState === "decrypted" && <LockIcon title="Letter Sealingで復号済み" />}
                      </span>
                    )}
                  </div>
                  <ReactionIcons
                    reactions={rowReactions}
                    onOpen={() => setReactionListFor(row.map((x) => x.id))}
                  />

                </div>
              </div>
            </div>
          );
        })}
          </div>
        </div>
      </div>

      {menuFor && menuMessage && ((m) => (
        <div class="menu-backdrop" onClick={closeMenu} onContextMenu={(e: MouseEvent) => { e.preventDefault(); closeMenu(); }}>
          <div class="msg-menu msg-menu-overlay msg-menu-message" role="menu" aria-label="メッセージ操作"
            style={clampMsgMenuPosition(
              menuFor.x, menuFor.y, msgMenuWidth(window.innerWidth), 360,
              window.innerWidth, window.innerHeight,
            )}
            ref={(el) => {
              // Re-clamp with the measured size: the menu grows when the
              // paid-reaction picker opens, and its real height (capped
              // by CSS max-height) decides whether it fits below the
              // click point. Runs on every render (inline ref), after
              // the style prop above is applied.
              if (!el) return;
              const rect = el.getBoundingClientRect();
              if (!rect.width || !rect.height) return;
              const pos = clampMsgMenuPosition(
                menuFor.x, menuFor.y, rect.width, rect.height,
                window.innerWidth, window.innerHeight,
              );
              el.style.left = `${pos.left}px`;
              el.style.top = `${pos.top}px`;
            }}
            onClick={(e: MouseEvent) => e.stopPropagation()}>
  <div class="msg-menu-reactions">
    {STANDARD_REACTIONS.map((r) => {
      const selected = (m.reactions ?? []).some(
        (x) => x.mid === profile.mid && x.reaction === r.emoji);
      return (
        <button key={r.type} type="button"
          class={selected ? "reaction-selected" : undefined}
          aria-label={`リアクション ${r.type} ${r.emoji}`}
          aria-pressed={selected}
          title={`${r.type} ${r.emoji}`}
          onClick={() => void act(() => backend.react(chatMid, m.id, r.emoji), "リアクションできませんでした")}>
          <ReactionImage emoji={r.emoji} />
        </button>
      );
    })}
    {kind === "talk" && (
      <button type="button" class="msg-menu-more-reactions"
        aria-label="LINE絵文字でリアクション"
        title="LINE絵文字でリアクション"
        aria-expanded={paidPickerFor === m.id}
        onClick={() => {
          setPaidPickerFor(paidPickerFor === m.id ? null : m.id);
          if (!emojiPackages.length) {
            void backend.listStickerPackages()
              .then((list) => setEmojiPackages(list.filter((pkg) => pkg.emoji)))
              .catch(() => setEmojiPackages([]));
          }
        }}>…</button>
    )}
  </div>
  {kind === "talk" && paidPickerFor === m.id && (
    <PaidReactionPicker
      packages={emojiPackages}
      onPick={(packageId, stickerId) => {
        setPaidPickerFor(null); setMenuFor(null);
        void act(() => backend.react(chatMid, m.id, {
          paid: { productId: packageId, emojiId: stickerId },
        }), "リアクションできませんでした");
      }}
    />
  )}
  {(m.reactions ?? []).some((r) => r.mid === profile.mid) && (
    <button type="button"
      onClick={() => { setMenuFor(null); void act(() => backend.react(chatMid, m.id, { cancel: true }), "リアクションを取り消せませんでした"); }}>
      リアクションを取り消す
    </button>
  )}
  {canReplyToMessage(m) && (
    <button type="button" onClick={() => startReply(m)}>{tt("common.menu.reply", "リプライ")}</button>
  )}
  {MEDIA_KINDS.includes(m.kind) && !m.unsent && obsEnabled && (
    <>
      <button type="button" onClick={() => { setMenuFor(null); mediaActions.onSave([m]); }}>{tt("common.btn.save", "保存")}</button>
      <button type="button" onClick={() => { setMenuFor(null); mediaActions.onSaveAs([m]); }}>{tt("common.menu.saveAs", "名前を付けて保存")}</button>
      <button type="button" onClick={() => { setMenuFor(null); mediaActions.onForward([m]); }}>{tt("common.menu.forward", "転送")}</button>
    </>
  )}
  {MEDIA_KINDS.includes(m.kind) && !m.unsent && (
    <button type="button" onClick={() => {
      setMenuFor(null);
      setSelecting(true);
      setSelectedIds(new Set([m.id]));
    }}>メディアを選択</button>
  )}
  {m.text && (
    <button type="button" onClick={() => void act(async () => { await navigator.clipboard.writeText(m.text ?? ""); }, "コピーできませんでした")}>
      {tt("chat.menu.copy", "コピー")}
    </button>
  )}
  {canAnnounceMessage(m) && (
    <button type="button" onClick={() => { setMenuFor(null); void createAnnouncement(m); }}>
      {tt("chat.menu.msg.announce", "アナウンス")}
    </button>
  )}
  {m.fromMid === profile.mid && !m.unsent && (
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
          squareChatMid: kind === "square" ? chatMid : undefined,
          squareMid,
          target: { kind: "message",
            data: kind === "square" ? toSquareMessage(m) : toLineMessage(m) },
        });
      }}>
      {b.label}
    </button>
  ))}
          </div>
        </div>
      ))(menuMessage)}

      {jumpStack.length > 0 && !atBottom && (
        <button type="button" class="reply-return-bar" onClick={returnFromJump}>
          {tt("reply.goto.replied", "元のメッセージに戻る")}
        </button>
      )}

      {!atBottom && (
        <button
          type="button"
          class={`scroll-down-btn ${pendingNew > 0 ? "button-new-message" : "button-scroll-down"}`}
          aria-label={pendingNew > 0 ? `新着${pendingNew}件へ移動` : "一番下へ移動"}
          onClick={() => { stickBottomRef.current = true; setPendingNew(0); setAtBottom(true); virtual.scrollToBottom(); }}
        >
          {pendingNew > 0 ? <span class="new-message-label">{tt("notificationcenter.timeslot.recent", "新着")} {pendingNew}件</span> : null}
          <span aria-hidden="true">↓</span>
        </button>
      )}

      {notice && <div class="room-notice" role="alert">{notice}<button type="button" aria-label={tt("chat.btn.close.tooltip", "閉じる")} onClick={() => setNotice("")}><Icon name="close" size={16} /></button></div>}

      {selecting && (
        <div class="media-select-bar" role="toolbar" aria-label="メディア選択">
          <span class="media-select-count">{selectedIds.size}件選択中</span>
          {!obsEnabled && <span class="media-select-note">OBS無効のためダウンロードできません</span>}
          <span class="media-select-spacer" />
          <button
            type="button"
            class="btn btn-ghost btn-small"
            onClick={() => setSelectedIds(new Set(
              (messages ?? []).filter((x) => MEDIA_KINDS.includes(x.kind) && !x.unsent).map((x) => x.id),
            ))}
          >
            全選択
          </button>
          <button
            type="button"
            class="btn btn-primary btn-small media-select-download"
            disabled={!obsEnabled || selectedIds.size === 0 || bulkDownloading}
            onClick={() => void bulkDownload()}
          >
            {bulkDownloading ? tt("keep.desc.downloading", "ダウンロード中...") : "一括ダウンロード"}
          </button>
          <button
            type="button"
            class="btn btn-outline btn-small"
            onClick={() => { setSelecting(false); setSelectedIds(new Set()); }}
          >
            
            {tt("common.btn.cancel", "キャンセル")}
          </button>
        </div>
      )}

      {picker !== "none" && (
        <Picker
          backend={backend}
          mode={picker}
          onSendSticker={(packageId, stickerId) => void sendSticker(packageId, stickerId)}
          onInsertLineEmoji={insertLineEmoji}
          onSendCombination={(layouts) => {
            void (async () => {
              try {
                if (!backend.createCombinationSticker) throw new Error("複合スタンプはこのバックエンドで未対応です");
                const created = await backend.createCombinationSticker(layouts);
                // Combination stickers send with CSSTKID only, via the
                // dedicated backend call; no sendSticker fallback.
                const sendCombination = v097(backend).sendCombinationSticker;
                if (!sendCombination) {
                  throw new Error("複合スタンプ送信はこのバックエンドで未対応です");
                }
                appendOwn(await sendCombination.call(backend, chatMid, created.id,
                  { ...(replyTo ? { replyToId: replyTo.id } : {}),
                    imageUrl: layouts[0]?.imageUrl }));
                setReplyTo(null);
                setPicker("none");
              } catch (e) {
                setNotice(errText(e) || "複合スタンプを送信できませんでした");
              }
            })();
          }}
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

      {replyTo && (() => {
        const target = byId.get(replyTo.id) ?? replyTo;
        if (target.unsent) return null;
        return (
          <div class="reply-target">
            <button type="button" class="reply-target-main" aria-label="See in chat"
              onClick={() => jumpToMessage(target.id)}>
              <ReplyQuoteContent
                quoted={target}
                name={quoteNameOf(target.fromMid)}
                avatarUrl={avatarOf(target.fromMid)}
                isMine={target.fromMid === profile.mid}
              />
            </button>
            <button type="button" class="reply-target-close" aria-label="delete"
              onClick={() => setReplyTo(null)}>
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })()}

      <div class="composer editor-area">
        <div class="composer-actions action-group">
          <button type="button" class="btn btn-ghost composer-btn button-action button-attach"
            aria-label={tt("setting.shortcut.send.file", "ファイルを送信")}
            title={obsEnabled ? "画像・動画・音声・ファイルを送信" : "OBS無効（設定 > 接続設定）"}
            onClick={() => { if (obsEnabled) fileInputRef.current?.click(); else setNotice(hasCrossOriginFetch() ? "OBSが無効です。設定 > 接続設定で obsMode を direct にしてください。" : "ブックマークレット版ではOBS直接取得はCORSでブロックされます。設定 > 接続設定で自前proxyを指定するか、Chrome拡張版・userscript版を使ってください。"); }}>
            <Icon name="sendFile" size={24} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            class="file-input-hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={(e) => {
              const input = e.currentTarget as HTMLInputElement;
              if (input.files?.length) addFiles(input.files);
              input.value = "";
            }}
          />
          <button type="button" class={`btn btn-ghost composer-btn button-action ${picker === "sticker" ? "active" : ""}`}
            aria-label={tt("chat.btn.sticker", "スタンプ")} aria-expanded={picker === "sticker"}
            onClick={() => setPicker(picker === "sticker" ? "none" : "sticker")}><Icon name="sticker" size={24} /></button>
          {kind === "talk" && (
            <button type="button" class={`btn btn-ghost composer-btn button-action ${picker === "combination" ? "active" : ""}`}
              aria-label={tt("desktop.arrangedsticker.title.stickerarranging", "スタンプアレンジ")} aria-expanded={picker === "combination"}
              title="スタンプアレンジ（複合スタンプ）"
              onClick={() => setPicker(picker === "combination" ? "none" : "combination")}>アレンジ</button>
          )}
          <button type="button" class={`btn btn-ghost composer-btn button-action ${picker === "emoji" ? "active" : ""}`}
            aria-label={tt("chat.btn.emoji", "絵文字")} aria-expanded={picker === "emoji"}
            onClick={() => setPicker(picker === "emoji" ? "none" : "emoji")}><Icon name="emoji" size={24} /></button>
        </div>
        <div class="textarea-wrap">
          <div
            ref={editorRef}
            class="composer-input textarea"
            contentEditable
            role="textbox"
            aria-multiline="true"
            data-placeholder={composerPlaceholder}
            data-empty={text === "" ? "true" : "false"}
            aria-label={composerPlaceholder}
            onInput={() => {
              const el = editorRef.current;
              // Deleting everything can leave a lone <br> behind;
              // drop it so the placeholder shows again.
              if (el && el.childNodes.length === 1
                && (el.firstChild as HTMLElement | null)?.tagName === "BR") {
                el.replaceChildren();
              }
              syncComposerFromDom();
            }}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              const files = e.clipboardData?.files;
              if (files?.length) {
                e.preventDefault();
                addFiles(files);
                return;
              }
              // Plain-text paste only: rich HTML would smuggle in
              // markup (and foreign imgs) the serializer must guess at.
              const plain = e.clipboardData?.getData("text/plain");
              if (plain) {
                e.preventDefault();
                insertComposerText(plain);
              }
            }}
            onFocus={(e) => {
              const el = e.currentTarget as HTMLDivElement;
              setTimeout(() => {
                const container = scrollElRef.current;
                const before = container?.scrollTop ?? 0;
                el.scrollIntoView({ block: "nearest" });
                if (container) logScrollDebug("talk", container, "composer-focus-scrollIntoView", before);
              }, 250);
            }}
          />
        </div>
        <button type="button" class="btn btn-primary composer-send" aria-label={tt("msgbox.btn.send", "送信")} disabled={!text.trim() || sending} onClick={() => void send()}>
          {sending ? "送信中" : <><Icon name="send" size={16} /> <span class="composer-send-label">{tt("msgbox.btn.send", "送信")}</span></>}
        </button>
      </div>
      <div class="composer-hint">
        {ui.sendKey === "enter" ? "Enterで送信 / Shift+Enterで改行" : "Ctrl+Enterで送信 / Enterで改行"}
      </div>

      {pendingFiles.length > 0 && (
        <PopupShell
          title={tt("setting.shortcut.send.file", "ファイルを送信")}
          onClose={() => { if (!uploadState || uploadState.error) { setPendingFiles([]); setUploadState(null); } }}
          footer={(
            <>
              {uploadState && !uploadState.error ? (
                <button type="button" class="btn btn-danger-outline button-cancel" onClick={() => uploadAbortRef.current?.abort()}>
                  
                  {tt("common.btn.cancel", "キャンセル")}
                </button>
              ) : (
                <>
                  <button type="button" class="btn btn-outline button-cancel" onClick={() => { setPendingFiles([]); setUploadState(null); }}>
                    {tt("common.btn.cancel", "キャンセル")}
                  </button>
                  <button type="button" class="btn btn-primary button-confirm" onClick={() => void sendPendingFiles()}>
                    送信（{pendingFiles.length}件）
                  </button>
                </>
              )}
            </>
          )}
        >
          <p class="muted upload-note">
            {e2eeChat
              ? "Letter Sealing（E2EE）で暗号化して送信します。OBSには暗号文のみがアップロードされます。"
              : kind === "square"
                ? "オープンチャットへメディアを送信します（オープンチャットはE2EE対象外です）。"
                : "メディアを送信します。"}
          </p>
          <ul class="upload-list">
            {pendingFiles.map((file, i) => (
              <li key={`${file.name}-${file.size}-${i}`} class="upload-item">
                <PendingThumb file={file} />
                <span class="upload-item-main">
                  <strong class="upload-name">{file.name}</strong>
                  <span class="muted">{formatSize(file.size)}{file.type ? ` / ${file.type}` : ""}</span>
                  {uploadState && !uploadState.error && i === 0 && (
                    <span class="upload-progress" role="status">
                      <span class="upload-progress-label">{phaseLabel(uploadState.progress)}</span>
                      {uploadState.progress?.loaded === undefined ? (
                        // No byte counts (e.g. GM upload): indeterminate.
                        <progress class="upload-progress-bar" />
                      ) : (
                        <progress
                          class="upload-progress-bar"
                          max={uploadState.progress?.total ?? 1}
                          value={uploadState.progress?.loaded ?? 0}
                        />
                      )}
                    </span>
                  )}
                </span>
                {(!uploadState || uploadState.error) && (
                  <button
                    type="button"
                    class="btn btn-ghost btn-small"
                    aria-label={`${file.name}を取り除く`}
                    onClick={() => setPendingFiles(pendingFiles.filter((_, j) => j !== i))}
                  >
                    <Icon name="close" size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {uploadState?.error && <div class="error-box" role="alert">{uploadState.error}</div>}
        </PopupShell>
      )}

      {adminOpen === "squareProfile" && squareMid && (
        <SquareProfileEditDialog
          backend={backend}
          squareMid={squareMid}
          squareName={subtitle}
          selfMember={members?.find((m) => m.isSelf)}
          onClose={() => setAdminOpen(null)}
        />
      )}
      {adminOpen === "squareAdmin" && squareMid && (
        <SquareAdminDialog
          backend={backend}
          squareMid={squareMid}
          squareName={subtitle}
          members={members}
          onClose={() => setAdminOpen(null)}
        />
      )}
      {adminOpen === "squareInvite" && squareMid && (
        <SquareInviteDialog
          backend={backend}
          squareMid={squareMid}
          squareChatMid={chatMid}
          squareName={subtitle}
          friends={friends}
          onClose={() => setAdminOpen(null)}
          onLeft={onBack}
        />
      )}
      {adminOpen === "groupAdmin" && chat && (
        <GroupAdminDialog
          backend={backend}
          chat={chat as AdminChat}
          friends={friends}
          profile={profile}
          members={memberList ?? undefined}
          onClose={() => setAdminOpen(null)}
          onLeft={onBack}
        />
      )}

      {squareCoverOpen && kind === "square" && squareMid && (
        <SquareCoverOverlay
          backend={backend}
          squareMid={squareMid}
          onClose={() => setSquareCoverOpen(false)}
          onMembers={() => {
            setSquareCoverOpen(false);
            void openMembers();
          }}
          onNotes={onOpenNotes ? () => {
            setSquareCoverOpen(false);
            onOpenNotes();
          } : undefined}
          onTalk={() => setSquareCoverOpen(false)}
        />
      )}
      {groupCoverOpen && chat && (chat.type === "group" || chat.type === "room") && (
        <GroupCoverOverlay
          backend={backend}
          chat={chat}
          members={memberList ?? members}
          onClose={() => setGroupCoverOpen(false)}
          onMembers={() => {
            setGroupCoverOpen(false);
            void openMembers();
          }}
          onNotes={onOpenNotes ? () => {
            setGroupCoverOpen(false);
            onOpenNotes();
          } : undefined}
          onAlbums={onOpenAlbums ? () => {
            setGroupCoverOpen(false);
            onOpenAlbums();
          } : undefined}
          onSettings={() => {
            setGroupCoverOpen(false);
            setAdminOpen("groupAdmin");
          }}
          onNotice={setNotice}
        />
      )}
      {profileUser && (
        <ProfileModal
          user={profileUser}
          onClose={() => setProfileUser(null)}
          extHost={extHost}
        />
      )}

      {vCardFor?.contact?.vCard && (
        <PopupShell
          title={vCardFor.contact.displayName || vCardFor.text || tt("chat.contact.label", "連絡先")}
          onClose={() => setVCardFor(null)}
          footer={(
            <>
              <button
                type="button"
                class="btn btn-outline"
                onClick={() => {
                  void copyText(vCardFor.contact!.vCard!).then((ok) =>
                    setNotice(ok ? "コピーしました" : "コピーできませんでした"));
                }}
              >コピー</button>
              <button type="button" class="btn btn-outline button-cancel" onClick={() => setVCardFor(null)}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
            </>
          )}
        >
          {vCardRows(vCardFor.contact.vCard).length > 0 ? (
            <dl class="vcard-rows">
              {vCardRows(vCardFor.contact.vCard).map((row, i) => (
                <div key={i} class="vcard-row">
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <pre class="vcard-raw">{vCardFor.contact.vCard}</pre>
          )}
        </PopupShell>
      )}

      {membersOpen && (
        <PopupShell
          title={`メンバー${memberList ? `（${memberList.filter((m) => !m.isBot).length}人）` : ""}`}
          onClose={() => setMembersOpen(false)}
          footer={(
            <button type="button" class="btn btn-outline button-cancel" onClick={() => setMembersOpen(false)}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
          )}
        >
          {memberList === null && <Spinner />}
          {memberList !== null && memberList.length === 0 && (
            <p class="muted">メンバー一覧を取得できませんでした。</p>
          )}
          <VirtualRows
            items={memberList ?? []}
            keyOf={(member) => member.mid}
            className="member-virtual-list"
            listClassName="member-list"
            ariaLabel="メンバー一覧"
            renderItem={(member) => (
              <li data-mid={member.mid}>
                <button
                  type="button"
                  class="member-row"
                  aria-label={`${nameOf(member.mid)}のプロフィール`}
                  onClick={() => { setMembersOpen(false); setProfileUser(userOf(member.mid)); }}
                >
                  <Avatar name={member.displayName} pictureUrl={member.pictureUrl} size={40} mid={member.mid} />
                  <span class="member-row-main">
                    <strong>{nameOf(member.mid)}</strong>
                    {member.statusMessage && <span class="muted">{member.statusMessage}</span>}
                  </span>
                  {member.mid === profile.mid && <span class="profile-self-badge">自分</span>}
                  {member.isBot && <span class="profile-self-badge">Bot</span>}
                </button>
              </li>
            )}
          />
        </PopupShell>
      )}

      {mediaCurrent && (
        <MediaViewer
          backend={backend}
          items={mediaItems}
          index={mediaIndex}
          obsEnabled={obsEnabled}
          nameOf={nameOf}
          avatarOf={avatarOf}
          onClose={() => setMediaId(null)}
          onSelect={setMediaId}
          onDownload={(m) => void download(m)}
        />
      )}

      {forwardFor && (
        <ForwardDialog
          backend={backend}
          messages={forwardFor}
          currentChatMid={chatMid}
          onClose={() => setForwardFor(null)}
          onForward={(dest) => void forwardTo(forwardFor, dest)}
        />
      )}

      {saveAsFor && (
        <SaveAsDialog
          messages={saveAsFor}
          onClose={() => setSaveAsFor(null)}
          onSave={(name) => void saveAsWithName(saveAsFor, name)}
        />
      )}

      {longTextMessage && (
        <PopupShell
          title="メッセージ全文"
          wide
          onClose={() => setLongTextFor(null)}
          footer={(
            <>
              <button
                type="button"
                class="btn btn-outline"
                onClick={() => {
                  const text = decorations.get(longTextMessage.id)?.text
                    ?? longTextMessage.text ?? "";
                  void navigator.clipboard?.writeText(text)
                    .then(() => setNotice("コピーしました"))
                    .catch(() => setNotice("コピーできませんでした"));
                }}
              >コピー</button>
              <button type="button" class="btn btn-outline button-cancel" onClick={() => setLongTextFor(null)}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
            </>
          )}
        >
          <div class="long-text-full">{renderTextBody(longTextMessage, true)}</div>
        </PopupShell>
      )}

      {reactionListFor && reactionListEntries.length > 0 && (
        <ReactionListPopup
          reactions={reactionListEntries}
          nameOf={nameOf}
          avatarOf={avatarOf}
          onClose={() => setReactionListFor(null)}
        />
      )}
    </section>
  );
}
