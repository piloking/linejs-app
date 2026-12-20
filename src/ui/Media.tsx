// Inline OBS media display: blob cache + message/viewer components.
//
// Media bodies are fetched through backend.downloadMedia (OBS direct in
// the extension build, user proxy in the bookmarklet, E2EE decrypt in
// linejs for Talk chats) and shown from object URLs. Images load
// automatically when OBS is enabled; video/audio load on demand so a
// room full of clips does not download everything at once.
import { useEffect, useState } from "preact/hooks";
import type { LineBackend, MessageDto } from "../backend/types";
import { errText, formatDuration, formatSize } from "./format";
import { Icon } from "./icons";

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

/** Seed the cache with a just-uploaded local file (instant own preview). */
export function seedLocalMedia(message: MessageDto, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  cache.set(keyOf(message), { promise: Promise.resolve({ blob, url }), url });
  evictIfNeeded();
}

export function loadMediaBlob(
  backend: LineBackend,
  message: MessageDto,
): Promise<{ blob: Blob; url: string }> {
  const key = keyOf(message);
  const hit = cache.get(key);
  if (hit) return hit.promise;
  const entry: CachedMedia = {
    promise: backend.downloadMedia(message).then((blob) => {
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

const KIND_LABEL: Record<string, string> = {
  image: "画像", video: "動画", audio: "音声", file: "ファイル",
};

interface Props {
  backend: LineBackend;
  message: MessageDto;
  obsEnabled: boolean;
  onOpenViewer: () => void;
  onDownload: () => void;
}

/** Media message body inside the bubble. */
export function MessageMedia({ backend, message: m, obsEnabled, onOpenViewer, onDownload }: Props) {
  const auto = obsEnabled && m.kind === "image" && !m.media?.previewUrl;
  const { state, load } = useMediaBlob(backend, m, auto);
  const meta = [formatSize(m.media?.size), formatDuration(m.media?.durationSec)]
    .filter(Boolean)
    .join(" / ");

  return (
    <span class="media-placeholder">
      {m.kind === "image" && m.media?.previewUrl && (
        <button type="button" class="media-view-button button-view" aria-label="画像を拡大表示" onClick={onOpenViewer}>
          <img class="media-preview thumbnail" src={m.media.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
        </button>
      )}
      {m.kind === "image" && !m.media?.previewUrl && state.status === "ready" && (
        <button type="button" class="media-view-button button-view" aria-label="画像を拡大表示" onClick={onOpenViewer}>
          <img class="media-preview thumbnail" src={state.url} alt={m.media?.fileName ?? "画像"} />
        </button>
      )}
      {m.kind === "image" && !m.media?.previewUrl && state.status === "loading" && (
        <span class="media-loading" role="status" aria-label="画像を読み込み中">
          <Icon name="mediaDefault" size={32} />
          <span>読み込み中...</span>
        </span>
      )}
      {(m.kind === "video" || m.kind === "audio") && state.status === "ready" && (
        m.kind === "video" ? (
          <video class="media-video" src={state.url} controls preload="metadata" playsInline />
        ) : (
          <audio class="media-audio" src={state.url} controls preload="metadata" />
        )
      )}
      <span class="media-kind">
        {KIND_LABEL[m.kind] ?? m.kind}
        {m.e2eeState === "decrypted" && <span class="media-e2ee" title="Letter Sealingで暗号化されたメディア"> 🔒</span>}
      </span>
      {m.media?.fileName && <span class="media-name">{m.media.fileName}</span>}
      {meta && <span class="media-meta">{meta}</span>}
      {state.status === "error" && (
        <span class="media-note" role="alert">
          メディアを取得できませんでした: {state.message}{" "}
          <button type="button" class="btn btn-small btn-outline" onClick={load}>再試行</button>
        </span>
      )}
      <span class="media-actions">
        {(m.kind === "video" || m.kind === "audio") && obsEnabled && state.status !== "ready" && (
          <button type="button" class="btn btn-small btn-outline" disabled={state.status === "loading"} onClick={load}>
            {state.status === "loading" ? "読み込み中..." : "再生"}
          </button>
        )}
        <button type="button" class="btn btn-small btn-outline" onClick={onOpenViewer}>表示</button>
        {obsEnabled && (
          <button type="button" class="btn btn-small btn-outline" onClick={onDownload}>ダウンロード</button>
        )}
      </span>
      {!obsEnabled && (
        <span class="media-note">OBS無効のためメディア本体を取得できません（設定 &gt; 接続設定で変更できます）</span>
      )}
      {m.text && <span class="media-caption">{m.text}</span>}
    </span>
  );
}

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
    return <img class="media-stage-img" src={m.sticker.imageUrl} alt="スタンプ" referrerPolicy="no-referrer" />;
  }
  if (state.status === "ready") {
    if (m.kind === "image") {
      return <img class="media-stage-img" src={state.url} alt={m.media?.fileName ?? "画像"} />;
    }
    if (m.kind === "video") {
      return <video class="media-stage-video" src={state.url} controls autoPlay playsInline />;
    }
    if (m.kind === "audio") {
      return <audio class="media-stage-audio" src={state.url} controls autoPlay />;
    }
  }
  if (m.media?.previewUrl && state.status !== "error") {
    return <img class="media-stage-img" src={m.media.previewUrl} alt={m.media.fileName ?? "画像"} referrerPolicy="no-referrer" />;
  }
  return (
    <div class="media-stage-placeholder">
      <Icon name="mediaDefault" size={48} />
      <strong>{KIND_LABEL[m.kind] ?? m.kind}</strong>
      {m.media?.fileName && <span>{m.media.fileName}</span>}
      <span class="muted">
        {[formatSize(m.media?.size), formatDuration(m.media?.durationSec)].filter(Boolean).join(" / ")}
      </span>
      {!obsEnabled ? (
        <span class="muted">OBS無効のためメディア本体を表示できません（設定 &gt; 接続設定で変更できます）</span>
      ) : state.status === "loading" ? (
        <span class="muted" role="status">読み込み中...</span>
      ) : state.status === "error" ? (
        <span class="muted" role="alert">
          メディアを取得できませんでした: {state.message}{" "}
          <button type="button" class="btn btn-small btn-outline" onClick={load}>再試行</button>
        </span>
      ) : (
        <span class="muted">プレビューはありません。ダウンロードして確認してください。</span>
      )}
      {m.text && <p class="media-caption">{m.text}</p>}
    </div>
  );
}
