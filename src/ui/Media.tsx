// Inline OBS media display: blob cache + message/viewer components.
//
// Media bodies are fetched through backend.downloadMedia (OBS direct in
// the extension build, user proxy in the bookmarklet, E2EE decrypt in
// linejs for Talk chats) and shown from object URLs. Images load
// automatically when OBS is enabled; video/audio bodies load on demand
// so a room full of clips does not download everything at once.
//
// Bodies are also kept in the persistent media cache
// (backend/media-cache.ts, DB-CACHE.md 3.3): a cache hit shows without
// re-downloading, a miss stores the downloaded Blob as-is (for E2EE
// that is the already-decrypted body). Preview thumbnails and sticker
// images go through the same cache via CachedImg below.
//
// Layout follows the official Chrome extension (imageMessageContent /
// videoMessageContent / audioMessageContent / fileMessageContent /
// mediaViewPopup, see line-chrome-ext-analysis/UI-STRUCTURE.md):
// thumbnails are the click target (button_view -> viewer), there is no
// always-visible 表示/ダウンロード button pair. The one deliberate
// addition is the 保存 | 名前を付けて保存 | 転送 text-link row under
// each media message (user request 2026-12-21, desktop-LINE style).
import { useEffect, useRef, useState } from "preact/hooks";
import {
  chatLastMessageAt,
  type ChatDto,
  type LineBackend,
  type MessageDto,
  type SquareChatDto,
  type SquareDto,
} from "../backend/types";
import {
  getOrLoadBlob,
  obsMediaKey,
  putCachedBlob,
  stickerCacheKey,
  useCachedImageUrl,
  type MediaCacheKind,
} from "../backend/media-cache";
import { Avatar, PopupShell } from "./components";
import { errText, formatDateLabel, formatDuration, formatSize, formatTime, sameDay, tt } from "./format";
import { Icon } from "./icons";
import { ReactionImage } from "./reactions";

interface CachedMedia {
  promise: Promise<{ blob: Blob; url: string }>;
  url?: string;
}

const cache = new Map<string, CachedMedia>();
const CACHE_LIMIT = 60;

const keyOf = (m: MessageDto): string => `${m.chatMid}:${m.id}`;

function evictIfNeeded(): void {
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (!oldest) return;
    const entry = cache.get(oldest);
    if (entry?.url) URL.revokeObjectURL(entry.url);
    cache.delete(oldest);
  }
}

/** Persistent-cache kind for a message body (videos get the 30-day expiry). */
const persistentKind = (m: MessageDto): MediaCacheKind =>
  m.kind === "video" ? "video"
    : m.kind === "audio" ? "audio"
      : m.kind === "file" ? "file"
        : "original";

/** Seed the cache with a just-uploaded local file (instant own preview). */
export function seedLocalMedia(message: MessageDto, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  cache.set(keyOf(message), { promise: Promise.resolve({ blob, url }), url });
  evictIfNeeded();
  // Persist too, so reopening the room later needs no re-download.
  void putCachedBlob(obsMediaKey(message.id, "original"), blob, persistentKind(message));
}

export function loadMediaBlob(
  backend: LineBackend,
  message: MessageDto,
): Promise<{ blob: Blob; url: string }> {
  const key = keyOf(message);
  const hit = cache.get(key);
  if (hit) return hit.promise;
  const entry: CachedMedia = {
    // Persistent cache first (no download on hit); on a miss the
    // downloaded Blob — decrypted already for E2EE — is stored as-is.
    promise: getOrLoadBlob(
      obsMediaKey(message.id, "original"),
      persistentKind(message),
      () => backend.downloadMedia(message),
    ).then((blob) => {
      const url = URL.createObjectURL(blob);
      entry.url = url;
      return { blob, url };
    }),
  };
  // A failed download must not poison the cache; retry stays possible.
  entry.promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  cache.set(key, entry);
  evictIfNeeded();
  return entry.promise;
}

/** Object URL if the body is already cached (never triggers a fetch). */
export function peekCachedMediaUrl(message: MessageDto): string | undefined {
  return cache.get(keyOf(message))?.url;
}

/**
 * <img> backed by the persistent media cache: object URL on a hit,
 * direct src (plus background save) on a miss. cacheKey=null disables
 * caching (e.g. src is already an object URL for the original body).
 */
function CachedImg({ cacheKey, kind, src, class: className, alt, loading, onLoad }: {
  cacheKey: string | null;
  kind: MediaCacheKind;
  src: string;
  class?: string;
  alt: string;
  loading?: "lazy" | "eager";
  onLoad?: (e: Event) => void;
}) {
  const url = useCachedImageUrl(cacheKey, src, kind);
  return (
    <img
      class={className}
      src={url}
      alt={alt}
      loading={loading ?? "lazy"}
      draggable={false}
      referrerPolicy="no-referrer"
      onLoad={onLoad}
    />
  );
}

type LoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; url: string; blob: Blob }
  | { status: "error"; message: string };

function useMediaBlob(backend: LineBackend, message: MessageDto, auto: boolean) {
  const [state, setState] = useState<LoadState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const key = keyOf(message);
  useEffect(() => {
    setState({ status: "idle" });
  }, [key]);
  useEffect(() => {
    if (!auto && attempt === 0) return;
    let cancelled = false;
    setState({ status: "loading" });
    loadMediaBlob(backend, message)
      .then(({ blob, url }) => {
        if (!cancelled) setState({ status: "ready", url, blob });
      })
      .catch((e) => {
        if (!cancelled) setState({ status: "error", message: errText(e) });
      });
    return () => {
      cancelled = true;
    };
    // message identity is covered by key; backend is stable per session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, key, auto, attempt]);
  return { state, load: () => setAttempt((n) => n + 1) };
}

const KIND_LABEL = (): Record<string, string> => ({
  image: tt("chat.popup.btn.pasteAsImage", "画像"), video: tt("chat.video.tooltip", "動画"), audio: tt("chat.audio.tooltip", "音声"), file: tt("common.label.file", "ファイル"),
});

export const MEDIA_KINDS = ["image", "video", "audio", "file"];

// ---- image grouping (image_group) ----
//
// The official client bundles an album into one image_group grid. We
// have no album id in the DTO, so consecutive image messages from the
// same sender are bundled into one row. Excluded (rendered singly, so
// nothing is lost): unsent / E2EE-failed (special bodies), replies
// (quote), captioned images (text), and a day boundary. No time-gap
// limit: adjacency in the loaded history is the criterion.
function canGroupImage(m: MessageDto): boolean {
  return m.kind === "image" && !m.unsent && !m.text && !m.replyToId
    && m.e2eeState !== "failed" && m.e2eeState !== "no-key";
}

/** Split messages into display rows; image runs become one row. */
export function buildMessageRows(messages: MessageDto[]): MessageDto[][] {
  const rows: MessageDto[][] = [];
  for (const m of messages) {
    const last = rows[rows.length - 1];
    const prev = last?.[last.length - 1];
    if (
      last && prev && canGroupImage(m) && canGroupImage(prev)
      && prev.fromMid === m.fromMid && sameDay(prev.createdAt, m.createdAt)
    ) {
      last.push(m);
    } else {
      rows.push([m]);
    }
  }
  return rows;
}

// ---- selection mode ----

export interface MediaSelection {
  selected: boolean;
  onToggle: () => void;
}

function SelectionOverlay({ selection }: { selection?: MediaSelection }) {
  if (!selection) return null;
  return (
    <>
      {selection.selected && <span class="media-select-dim" aria-hidden="true" />}
      <span
        class={`media-select-checkbox checkbox ${selection.selected ? "checked" : ""}`}
        aria-hidden="true"
      >
        {selection.selected ? "✓" : ""}
      </span>
    </>
  );
}

const selectLabel = (selection: MediaSelection | undefined, label: string): string =>
  selection ? `${label}を${selection.selected ? "選択解除" : tt("capture.tool.select", "選択")}` : label;

// ---- save / save-as / forward helpers ----

const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif",
  "image/webp": ".webp", "image/svg+xml": ".svg",
  "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm",
  "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/ogg": ".ogg",
  "audio/wav": ".wav", "audio/x-wav": ".wav", "application/pdf": ".pdf",
};

export function defaultMediaFileName(m: MessageDto, blob?: Blob): string {
  const name = m.media?.fileName?.trim();
  if (name) return name;
  const ext = (blob && MIME_EXT[blob.type]) || "";
  return `${KIND_LABEL()[m.kind] ?? "media"}-${m.id}${ext}`;
}

function triggerDownload(href: string, fileName: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  a.click();
}

/** 保存: download the media body under its default name. */
export async function saveMedia(
  backend: LineBackend,
  m: MessageDto,
  fileName?: string,
): Promise<void> {
  const { blob, url } = await loadMediaBlob(backend, m);
  triggerDownload(url, fileName?.trim() || defaultMediaFileName(m, blob));
}

interface SaveFilePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

export const hasSaveFilePicker = (): boolean =>
  typeof (window as SaveFilePickerWindow).showSaveFilePicker === "function";

/**
 * 名前を付けて保存 via the File System Access API.
 * Returns false when the picker is unavailable (caller falls back to a
 * name-input dialog); a user cancel resolves true (nothing to do).
 */
export async function saveMediaAs(
  backend: LineBackend,
  m: MessageDto,
): Promise<boolean> {
  const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
  if (!picker) return false;
  const { blob } = await loadMediaBlob(backend, m);
  const suggestedName = defaultMediaFileName(m, blob);
  const ext = suggestedName.match(/\.[^.]+$/)?.[0];
  let handle;
  try {
    handle = await picker({
      suggestedName,
      ...(blob.type && ext
        ? { types: [{ description: KIND_LABEL()[m.kind] ?? tt("common.label.file", "ファイル"), accept: { [blob.type]: [ext] } }] }
        : {}),
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return true;
    throw e;
  }
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
  return true;
}

/**
 * 転送: fetch the body and re-send it through the existing upload path
 * (uploadMedia encrypts for E2EE Talk chats and uses reqseq OBS for
 * Square chats, by destination mid). The official extension instead
 * copies server-side (chrome_gw POST /api/obs/copyForMessage) when
 * the encryption state matches; linejs has no equivalent and a legy
 * endpoint is unverified, so download -> re-upload is the substitute
 * path (see line-chrome-ext-analysis/FORWARD-OBS.md). Square
 * destinations are kept (user request) although the official client
 * only forwards to Talk chats.
 */
export async function forwardMedia(
  backend: LineBackend,
  m: MessageDto,
  destChatMid: string,
): Promise<MessageDto> {
  const { blob } = await loadMediaBlob(backend, m);
  const file = new File([blob], defaultMediaFileName(m, blob), {
    type: blob.type || "application/octet-stream",
  });
  const sent = await backend.uploadMedia(destChatMid, file);
  seedLocalMedia(sent, file);
  return sent;
}

// ---- action row: 保存 | 名前を付けて保存 | 転送 ----

export interface MediaActions {
  onSave: (messages: MessageDto[]) => void;
  onSaveAs: (messages: MessageDto[]) => void;
  onForward: (messages: MessageDto[]) => void;
}

export function MediaActionRow({
  messages, actions,
}: {
  messages: MessageDto[];
  actions: MediaActions;
}) {
  return (
    <span class="media-action-row">
      <button type="button" class="media-action-link" onClick={() => actions.onSave(messages)}>{tt("common.btn.save", "保存")}</button>
      <span class="media-action-sep" aria-hidden="true">|</span>
      <button type="button" class="media-action-link" onClick={() => actions.onSaveAs(messages)}>{tt("common.menu.saveAs", "名前を付けて保存")}</button>
      <span class="media-action-sep" aria-hidden="true">|</span>
      <button type="button" class="media-action-link" onClick={() => actions.onForward(messages)}>{tt("common.menu.forward", "転送")}</button>
    </span>
  );
}

// ---- image tile ----

interface TileProps {
  backend: LineBackend;
  message: MessageDto;
  obsEnabled: boolean;
  grouped?: boolean;
  selection?: MediaSelection;
  onOpenViewer: () => void;
}

function ImageTile({ backend, message: m, obsEnabled, grouped, selection, onOpenViewer }: TileProps) {
  const auto = obsEnabled && !m.media?.previewUrl;
  const { state, load } = useMediaBlob(backend, m, auto);
  const [small, setSmall] = useState(false);
  const src = m.media?.previewUrl
    ?? (state.status === "ready" ? state.url : undefined);
  const onClick = selection ? selection.onToggle : onOpenViewer;
  const label = selectLabel(selection, "画像を拡大表示");

  if (src) {
    return (
      <button
        type="button"
        class={`media-view-button button-view media-image-tile ${grouped ? "grouped item" : ""} ${small ? "small" : ""} ${selection?.selected ? "selected" : ""}`}
        data-message-id={m.id}
        aria-label={label}
        aria-pressed={selection ? selection.selected : undefined}
        onClick={onClick}
      >
        <CachedImg
          cacheKey={m.media?.previewUrl ? obsMediaKey(m.id, "thumbnail") : null}
          kind="thumbnail"
          class="media-preview thumbnail"
          src={src}
          alt={m.media?.fileName ?? tt("chat.popup.btn.pasteAsImage", "画像")}
          onLoad={(e) => {
            const img = e.currentTarget as HTMLImageElement;
            setSmall(img.naturalWidth > 0 && img.naturalWidth < 100);
          }}
        />
        {m.e2eeState === "decrypted" && (
          <span class="media-lock-badge" title="Letter Sealingで暗号化された画像">
            <Icon name="lock" size={11} />
          </span>
        )}
        <SelectionOverlay selection={selection} />
      </button>
    );
  }

  // No thumbnail yet: 260x180 is_loading placeholder (grid cell when
  // grouped), with the reason and a retry when the fetch failed.
  const failed = state.status === "error";
  return (
    <span
      class={`media-image-tile media-image-placeholder is-loading ${grouped ? "grouped item" : ""} ${selection?.selected ? "selected" : ""}`}
      data-message-id={m.id}
      role={failed ? "alert" : "status"}
      aria-label={failed ? "画像を取得できませんでした" : "画像を読み込み中"}
      onClick={selection ? selection.onToggle : undefined}
    >
      <Icon name="mediaDefault" size={32} />
      {!obsEnabled ? (
        <span class="media-placeholder-reason">
          OBS無効のため画像を取得できません（設定 &gt; 接続設定で変更できます）
        </span>
      ) : failed ? (
        <>
          <span class="media-placeholder-reason">画像を取得できませんでした: {state.message}</span>
          <button
            type="button"
            class="btn btn-small btn-outline"
            onClick={(e) => { e.stopPropagation(); load(); }}
          >
            
            {tt("common.btn.retry", "再試行")}
          </button>
        </>
      ) : (
        <span class="media-placeholder-reason">{tt("common.loading", "読み込み中...")}</span>
      )}
      <SelectionOverlay selection={selection} />
    </span>
  );
}

interface GroupProps {
  backend: LineBackend;
  messages: MessageDto[];
  obsEnabled: boolean;
  selectionFor?: (m: MessageDto) => MediaSelection | undefined;
  onOpenViewer: (m: MessageDto) => void;
  actions?: MediaActions;
}

/** image_group: bundled consecutive images, gap 1px two-column grid. */
export function ImageGroup({ backend, messages, obsEnabled, selectionFor, onOpenViewer, actions }: GroupProps) {
  return (
    <span class="media-content-wrap content-wrap">
      <span class="image-group image_group" role="group" aria-label={`${messages.length}枚の画像`}>
        {messages.map((m) => (
          <ImageTile
            key={m.id}
            backend={backend}
            message={m}
            obsEnabled={obsEnabled}
            grouped
            selection={selectionFor?.(m)}
            onOpenViewer={() => onOpenViewer(m)}
          />
        ))}
      </span>
      {actions && <MediaActionRow messages={messages} actions={actions} />}
    </span>
  );
}

// ---- video / audio / file ----

function VideoTile({ backend: _backend, message: m, obsEnabled, selection, onOpenViewer }: TileProps) {
  const cachedUrl = peekCachedMediaUrl(m);
  const onClick = selection ? selection.onToggle : onOpenViewer;
  return (
    <span class="media-content-wrap content-wrap">
      <button
        type="button"
        class={`media-view-button button-view media-video-tile ${selection?.selected ? "selected" : ""}`}
        data-message-id={m.id}
        aria-label={selectLabel(selection, "動画を再生")}
        aria-pressed={selection ? selection.selected : undefined}
        onClick={onClick}
      >
        {m.media?.previewUrl ? (
          <CachedImg cacheKey={obsMediaKey(m.id, "thumbnail")} kind="thumbnail" class="media-video-thumb thumbnail" src={m.media.previewUrl} alt="" />
        ) : cachedUrl ? (
          <video class="media-video-thumb" src={cachedUrl} preload="metadata" muted playsInline />
        ) : (
          <span class="media-video-placeholder">
            <Icon name="mediaDefault" size={32} />
            {!obsEnabled && <span class="media-placeholder-reason">OBS無効のため動画を取得できません</span>}
          </span>
        )}
        <span class="media-play-button icon-play" aria-hidden="true">▶</span>
        {m.media?.durationSec != null && (
          <span class="media-play-time play-time">{formatDuration(m.media.durationSec)}</span>
        )}
        {m.e2eeState === "decrypted" && (
          <span class="media-lock-badge" title="Letter Sealingで暗号化された動画">
            <Icon name="lock" size={11} />
          </span>
        )}
        <SelectionOverlay selection={selection} />
      </button>
    </span>
  );
}

function AudioPlayer({ backend, message: m, obsEnabled, selection }: TileProps) {
  const { state, load } = useMediaBlob(backend, m, false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(m.media?.durationSec ?? 0);
  const wantPlayRef = useRef(false);

  useEffect(() => {
    if (state.status === "ready" && wantPlayRef.current) {
      wantPlayRef.current = false;
      void audioRef.current?.play().catch(() => { /* user can retry */ });
    }
  }, [state.status]);
  useEffect(() => () => { audioRef.current?.pause(); }, []);

  const toggle = () => {
    const audio = audioRef.current;
    if (!obsEnabled) return;
    if (state.status !== "ready") {
      wantPlayRef.current = true;
      load();
      return;
    }
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => { /* ignore */ });
    else audio.pause();
  };
  const seek = (e: MouseEvent) => {
    const audio = audioRef.current;
    if (!audio || state.status !== "ready" || !duration) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    audio.currentTime = ratio * duration;
    setCurrent(audio.currentTime);
  };
  const ratio = duration > 0 ? Math.min(1, current / duration) : 0;

  return (
    <span class="media-audio-wrap" data-message-id={m.id}>
      <span class={`media-audio-player ${selection?.selected ? "selected" : ""}`}>
        <button
          type="button"
          class="media-audio-button button-action"
          aria-label={playing ? "音声を一時停止" : "音声を再生"}
          disabled={!obsEnabled || state.status === "loading"}
          onClick={toggle}
        >
          {state.status === "loading" ? "…" : playing ? "❚❚" : "▶"}
        </button>
        <span class="media-audio-main">
          <span
            class="media-audio-progress progress"
            role="slider"
            aria-label="再生位置"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(current)}
            onClick={seek}
          >
            <span class="media-audio-progress-fill" style={{ width: `${ratio * 100}%` }} />
          </span>
          <span class="media-audio-time play-time">
            {formatDuration(current)} / {formatDuration(duration) || "0:00"}
          </span>
        </span>
        {selection && (
          <button
            type="button"
            class="media-select-cover"
            aria-label={selectLabel(selection, tt("chat.audio.tooltip", "音声"))}
            aria-pressed={selection.selected}
            onClick={selection.onToggle}
          />
        )}
        <SelectionOverlay selection={selection} />
      </span>
      {state.status === "ready" && (
        <audio
          ref={audioRef}
          class="media-audio-element"
          src={state.url}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setCurrent(0); }}
          onTimeUpdate={(e) => setCurrent((e.currentTarget as HTMLAudioElement).currentTime)}
          onLoadedMetadata={(e) => {
            const d = (e.currentTarget as HTMLAudioElement).duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
        />
      )}
      {!obsEnabled && (
        <span class="media-note">OBS無効のため音声を取得できません（設定 &gt; 接続設定で変更できます）</span>
      )}
      {state.status === "error" && (
        <span class="media-note" role="alert">
          音声を取得できませんでした: {state.message}{" "}
          <button type="button" class="btn btn-small btn-outline" onClick={load}>{tt("common.btn.retry", "再試行")}</button>
        </span>
      )}
    </span>
  );
}

function FileCard({ message: m, obsEnabled, selection, onOpenViewer, onDownload }: TileProps & { onDownload: () => void }) {
  const ext = m.media?.fileName?.match(/\.([^.]+)$/)?.[1]?.toUpperCase() ?? "";
  const meta = [formatSize(m.media?.size), formatDuration(m.media?.durationSec)]
    .filter(Boolean)
    .join(" / ");
  const onClick = selection ? selection.onToggle : obsEnabled ? onDownload : onOpenViewer;
  return (
    <button
      type="button"
      class={`media-file-card ${selection?.selected ? "selected" : ""}`}
      data-message-id={m.id}
      aria-label={selectLabel(selection, obsEnabled ? "ファイルをダウンロード" : "ファイルを表示")}
      aria-pressed={selection ? selection.selected : undefined}
      onClick={onClick}
    >
      <span class="media-file-icon icon" aria-hidden="true">
        {ext ? <span class="media-file-ext">{ext.slice(0, 4)}</span> : <Icon name="sendFile" size={26} />}
      </span>
      <span class="media-file-info info">
        <span class="media-file-name name">{m.media?.fileName ?? tt("common.label.file", "ファイル")}</span>
        {meta && <span class="media-file-size size">{meta}</span>}
        {!obsEnabled && <span class="media-file-size">OBS無効のため取得できません</span>}
      </span>
      {m.e2eeState === "decrypted" && (
        <span class="media-lock-badge" title="Letter Sealingで暗号化されたファイル">
          <Icon name="lock" size={11} />
        </span>
      )}
      {obsEnabled && !selection && (
        <span class="media-file-download-overlay button-download" aria-hidden="true">
          <span class="media-file-download-icon">↓</span>
          
          {tt("keep.label.download", "ダウンロード")}
        </span>
      )}
      <SelectionOverlay selection={selection} />
    </button>
  );
}

interface Props {
  backend: LineBackend;
  message: MessageDto;
  obsEnabled: boolean;
  selection?: MediaSelection;
  onOpenViewer: () => void;
  onDownload: () => void;
  actions?: MediaActions;
}

/** Media message body inside the bubble. */
export function MessageMedia({ backend, message: m, obsEnabled, selection, onOpenViewer, onDownload, actions }: Props) {
  const tile = { backend, message: m, obsEnabled, selection, onOpenViewer };
  return (
    <span class="media-placeholder">
      {m.kind === "image" && (
        <span class="media-content-wrap content-wrap">
          <ImageTile {...tile} />
        </span>
      )}
      {m.kind === "video" && <VideoTile {...tile} />}
      {m.kind === "audio" && <AudioPlayer {...tile} />}
      {m.kind === "file" && <FileCard {...tile} onDownload={onDownload} />}
      {m.text && <span class="media-caption">{m.text}</span>}
      {actions && <MediaActionRow messages={[m]} actions={actions} />}
    </span>
  );
}

// ---- viewer (mediaViewPopup) ----

interface StageProps {
  backend: LineBackend;
  message: MessageDto;
  obsEnabled: boolean;
}

/** Media viewer stage: full-size image / playable video / audio. */
export function MediaStage({ backend, message: m, obsEnabled }: StageProps) {
  const auto = obsEnabled && ["image", "video", "audio"].includes(m.kind);
  const { state, load } = useMediaBlob(backend, m, auto);

  if (m.kind === "sticker" && m.sticker) {
    return <CachedImg cacheKey={stickerCacheKey(m.sticker.imageUrl)} kind="sticker" class="media-stage-img" src={m.sticker.imageUrl} alt={tt("chat.btn.sticker", "スタンプ")} loading="eager" />;
  }
  if (state.status === "ready") {
    if (m.kind === "image") {
      return <img class="media-stage-img" src={state.url} alt={m.media?.fileName ?? tt("chat.popup.btn.pasteAsImage", "画像")} />;
    }
    if (m.kind === "video") {
      return <video class="media-stage-video" src={state.url} controls autoPlay playsInline />;
    }
    if (m.kind === "audio") {
      return <audio class="media-stage-audio" src={state.url} controls autoPlay />;
    }
  }
  if (m.media?.previewUrl && state.status !== "error") {
    return <CachedImg cacheKey={obsMediaKey(m.id, "thumbnail")} kind="thumbnail" class="media-stage-img" src={m.media.previewUrl} alt={m.media.fileName ?? tt("chat.popup.btn.pasteAsImage", "画像")} loading="eager" />;
  }
  return (
    <div class="media-stage-placeholder">
      <Icon name="mediaDefault" size={48} />
      <strong>{KIND_LABEL()[m.kind] ?? m.kind}</strong>
      {m.media?.fileName && <span>{m.media.fileName}</span>}
      <span class="muted">
        {[formatSize(m.media?.size), formatDuration(m.media?.durationSec)].filter(Boolean).join(" / ")}
      </span>
      {!obsEnabled ? (
        <span class="muted">OBS無効のためメディア本体を表示できません（設定 &gt; 接続設定で変更できます）</span>
      ) : state.status === "loading" ? (
        <span class="muted" role="status">{tt("common.loading", "読み込み中...")}</span>
      ) : state.status === "error" ? (
        <span class="muted" role="alert">
          メディアを取得できませんでした: {state.message}{" "}
          <button type="button" class="btn btn-small btn-outline" onClick={load}>{tt("common.btn.retry", "再試行")}</button>
        </span>
      ) : (
        <span class="muted">プレビューはありません。ダウンロードして確認してください。</span>
      )}
      {m.text && <p class="media-caption">{m.text}</p>}
    </div>
  );
}

interface ViewerProps {
  backend: LineBackend;
  items: MessageDto[];
  index: number;
  obsEnabled: boolean;
  nameOf: (mid: string) => string;
  onClose: () => void;
  onSelect: (id: string) => void;
  onDownload: (m: MessageDto) => void;
}

/**
 * mediaViewPopup: full-screen #1f1f1f, object-fit contain, 45px
 * prev/next, bottom gallery strip, sender/date meta, reactions, and
 * the download action inside the viewer.
 */
export function MediaViewer({ backend, items, index, obsEnabled, nameOf, onClose, onSelect, onDownload }: ViewerProps) {
  const current = items[index];
  const galleryRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    galleryRef.current
      ?.querySelector(".media-thumb.active")
      ?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [index]);
  if (!current) return null;

  const reactionCounts = new Map<string, { count: number; paid?: { imageUrl: string } }>();
  for (const r of current.reactions ?? []) {
    const key = r.paid ? `paid:${r.paid.productId}:${r.paid.emojiId}` : r.reaction;
    const cur = reactionCounts.get(key) ?? { count: 0, paid: r.paid };
    cur.count += 1;
    reactionCounts.set(key, cur);
  }

  return (
    <div class="popup-backdrop media-view-backdrop" onClick={onClose}>
      <div
        class="media-viewer media-view popup"
        role="dialog"
        aria-modal="true"
        aria-label="メディア表示"
        data-message-id={current.id}
        data-mid={current.fromMid}
        onClick={(e) => e.stopPropagation()}
      >
        <header class="media-viewer-header view-control">
          <div class="media-info">
            <strong class="media-info-name name">{nameOf(current.fromMid)}</strong>
            <time class="media-info-meta meta" dateTime={new Date(current.createdAt).toISOString()}>
              {formatDateLabel(current.createdAt)} {formatTime(current.createdAt)}
            </time>
          </div>
          <span class="media-counter" aria-label={`${items.length}件中${index + 1}件目`}>
            {index + 1} / {items.length}
          </span>
          <button
            type="button"
            class="popup-close button-close media-viewer-close"
            aria-label={tt("chat.btn.close.tooltip", "閉じる")}
            autoFocus
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </header>
        <div class="media-viewer-body media-view-inner">
          <button
            type="button"
            class="media-nav button-prev"
            aria-label="前のメディア"
            disabled={index <= 0}
            onClick={() => onSelect(items[index - 1].id)}
          >‹</button>
          <div class="media-stage">
            <MediaStage backend={backend} message={current} obsEnabled={obsEnabled} />
            {current.text && current.kind !== "sticker" && <p class="media-caption">{current.text}</p>}
          </div>
          <button
            type="button"
            class="media-nav button-next"
            aria-label="次のメディア"
            disabled={index >= items.length - 1}
            onClick={() => onSelect(items[index + 1].id)}
          >›</button>
        </div>
        <div class="media-gallery media_gallery gallery-list" role="listbox" aria-label="メディア一覧" ref={galleryRef}>
          {items.map((item, i) => {
            const thumb = item.sticker?.imageUrl ?? item.media?.previewUrl
              ?? (item.kind === "image" ? peekCachedMediaUrl(item) : undefined);
            const thumbKey = item.sticker?.imageUrl
              ? stickerCacheKey(item.sticker.imageUrl)
              : item.media?.previewUrl
                ? obsMediaKey(item.id, "thumbnail")
                : null;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={i === index}
                aria-label={`${i + 1}件目のメディア`}
                class={`media-thumb gallery-item ${i === index ? "active" : ""}`}
                onClick={() => onSelect(item.id)}
              >
                {thumb
                  ? <CachedImg cacheKey={thumbKey} kind={item.sticker ? "sticker" : "thumbnail"} class="thumbnail" src={thumb} alt="" />
                  : <span>{KIND_LABEL()[item.kind] ?? item.kind}</span>}
              </button>
            );
          })}
        </div>
        <footer class="media-viewer-footer footer">
          <div class="media-viewer-reactions reaction-wrap" aria-label="リアクション">
            {[...reactionCounts.entries()].map(([reaction, count]) => (
              <span key={reaction} class="reaction-chip">
                {count.paid
                  ? <img class="paid-reaction-img" src={count.paid.imageUrl} alt="LINE絵文字リアクション" referrerPolicy="no-referrer" />
                  : <ReactionImage emoji={reaction} />}
                {count.count > 1 ? ` ${count.count}` : ""}
              </span>
            ))}
          </div>
          <div class="button-group">
            <button type="button" class="btn btn-outline button-cancel" onClick={onClose}>{tt("chat.btn.close.tooltip", "閉じる")}</button>
            {(obsEnabled || current.kind === "sticker") && (
              <button
                type="button"
                class="btn btn-primary button-confirm media-download-btn"
                onClick={() => onDownload(current)}
              >
                
                {tt("keep.label.download", "ダウンロード")}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

// ---- save-as fallback dialog (no showSaveFilePicker) ----

export function SaveAsDialog({
  messages, onClose, onSave,
}: {
  messages: MessageDto[];
  onClose: () => void;
  /** fileName for a single message; name prefix for several. */
  onSave: (name: string) => void;
}) {
  const single = messages.length === 1;
  const [name, setName] = useState(
    single ? defaultMediaFileName(messages[0]) : tt("chat.popup.btn.pasteAsImage", "画像"),
  );
  return (
    <PopupShell
      title={tt("common.menu.saveAs", "名前を付けて保存")}
      onClose={onClose}
      footer={(
        <>
          <button type="button" class="btn btn-outline button-cancel" onClick={onClose}>{tt("common.btn.cancel", "キャンセル")}</button>
          <button
            type="button"
            class="btn btn-primary button-confirm"
            disabled={!name.trim()}
            onClick={() => onSave(name.trim())}
          >
            
            {tt("common.btn.save", "保存")}
          </button>
        </>
      )}
    >
      <label class="media-saveas-label">
        {single ? tt("viewer.menu.info.name", "ファイル名") : `ファイル名の先頭（${messages.length}件、連番が付きます）`}
        <input
          class="media-saveas-input"
          type="text"
          value={name}
          autoFocus
          onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim()) onSave(name.trim());
          }}
        />
      </label>
      {!single && (
        <p class="muted media-saveas-note">
          例: {name.trim() || tt("chat.popup.btn.pasteAsImage", "画像")}-1.jpg、{name.trim() || tt("chat.popup.btn.pasteAsImage", "画像")}-2.jpg …
        </p>
      )}
    </PopupShell>
  );
}

// ---- forward destination picker ----

interface ForwardTarget {
  mid: string;
  name: string;
  pictureUrl?: string;
  section: "talk" | "square";
  sub?: string;
  /** Latest activity, from the held last-message object. */
  lastAt: number;
}

export function ForwardDialog({
  backend, messages, currentChatMid, onClose, onForward,
}: {
  backend: LineBackend;
  messages: MessageDto[];
  currentChatMid: string;
  onClose: () => void;
  onForward: (dest: { mid: string; name: string }) => void;
}) {
  const [targets, setTargets] = useState<ForwardTarget[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [chats, squareChats, squares] = await Promise.all([
          backend.listChats(),
          backend.listSquareChats().catch(() => [] as SquareChatDto[]),
          backend.listSquares().catch(() => [] as SquareDto[]),
        ]);
        if (cancelled) return;
        const squareName = new Map(squares.map((s) => [s.mid, s.name]));
        setTargets([
          ...chats.map((c: ChatDto): ForwardTarget => ({
            mid: c.mid,
            name: c.name,
            pictureUrl: c.pictureUrl,
            section: "talk",
            sub: c.type === "group" ? `グループ${c.memberCount != null ? ` ${c.memberCount}人` : ""}` : undefined,
            lastAt: chatLastMessageAt(c),
          })),
          ...squareChats.map((c: SquareChatDto): ForwardTarget => ({
            mid: c.mid,
            name: c.name,
            section: "square",
            sub: squareName.get(c.squareMid),
            lastAt: chatLastMessageAt(c),
          })),
        ]);
      } catch (e) {
        if (!cancelled) setError(errText(e));
      }
    })();
    return () => { cancelled = true; };
  }, [backend]);

  const q = query.trim().toLowerCase();
  const visible = (targets ?? []).filter(
    (t) => !q || t.name.toLowerCase().includes(q) || (t.sub ?? "").toLowerCase().includes(q),
  );
  const section = (kind: "talk" | "square", label: string) => {
    // Newest activity first within each section.
    const list = visible
      .filter((t) => t.section === kind)
      .sort((a, b) => b.lastAt - a.lastAt);
    if (!list.length) return null;
    return (
      <div class="forward-section" key={kind}>
        <h3 class="forward-section-title">{label}</h3>
        <ul class="forward-list">
          {list.map((t) => (
            <li key={t.mid}>
              <button
                type="button"
                class="forward-row"
                data-mid={t.mid}
                aria-label={`${t.name}に転送`}
                onClick={() => onForward({ mid: t.mid, name: t.name })}
              >
                <Avatar name={t.name} pictureUrl={t.pictureUrl} size={36} mid={t.mid} />
                <span class="forward-row-main">
                  <strong>{t.name}</strong>
                  {t.sub && <span class="muted">{t.sub}</span>}
                  {t.mid === currentChatMid && <span class="muted">現在のトーク</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <PopupShell
      title={messages.length > 1 ? `${messages.length}件のメディアを転送` : "メディアを転送"}
      onClose={onClose}
      footer={(
        <button type="button" class="btn btn-outline button-cancel" onClick={onClose}>{tt("common.btn.cancel", "キャンセル")}</button>
      )}
    >
      <input
        class="forward-search"
        type="search"
        placeholder="送信先を検索"
        aria-label="送信先を検索"
        value={query}
        autoFocus
        onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
      />
      {error && <div class="error-box" role="alert">送信先を取得できませんでした: {error}</div>}
      {targets === null && !error && <p class="muted" role="status">{tt("common.loading", "読み込み中...")}</p>}
      {targets !== null && visible.length === 0 && (
        <p class="muted">送信先がありません</p>
      )}
      <div class="forward-sections">
        {section("talk", tt("menu.menubar.view.chat", "トーク"))}
        {section("square", tt("menu.menubar.view.openchat", "オープンチャット"))}
      </div>
    </PopupShell>
  );
}
