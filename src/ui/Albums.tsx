// Album (アルバム) UI for group / 1:1 talk chats — a linejs-app
// addition (the official extension has no album surface; only its
// i18n keys are reused). Square/OpenChat has no albums and never
// links here. Routes: #/albums/:chatMid[/:albumId] (see router.ts).
//
// Media bodies require auth headers, so there is no direct <img
// src>: thumbnails and the viewer go through backend.downloadAlbumMedia
// blobs. The existing MediaViewer is reused by shimming album media
// as MessageDto plus a backend whose downloadMedia resolves album
// media (its blob cache then also serves grid thumbnails). No
// thumbnail endpoint is known, so image thumbs fetch the original.
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  AlbumDto,
  AlbumMediaDto,
  LineBackend,
  MessageDto,
  ProfileDto,
} from "../backend/types";
import { Icon } from "./icons";
import { EmptyState, ErrorBox, Spinner } from "./components";
import { errText, formatDateLabel, formatTime, tt } from "./format";
import { loadMediaBlob, MediaViewer, saveMedia } from "./Media";
import { albumZipFileName, buildAlbumZip } from "./album-zip";
import { albumPath, albumsPath, navigate } from "./router";

interface Props {
  backend: LineBackend;
  chatMid: string;
  view: "list" | "detail";
  albumId?: string;
  profile: ProfileDto;
  /** Chat name for the header, when known. */
  title?: string;
  /** OBS media transfer enabled (viewer download / upload gate). */
  obsEnabled: boolean;
  /** Display name for a media owner mid (viewer header). */
  nameOf?: (mid: string) => string;
  /** Back to the originating room. */
  onBack: () => void;
}

const formatWhen = (ts: number) => (ts ? `${formatDateLabel(ts)} ${formatTime(ts)}` : "");

/** Album media as a MessageDto so MediaViewer / blob cache can serve it. */
function mediaMessage(media: AlbumMediaDto): MessageDto {
  return {
    id: `album:${media.albumId}:${media.mediaId}`,
    chatMid: media.chatMid,
    fromMid: media.ownerMid ?? "",
    kind: media.kind,
    createdAt: media.createdAt,
    e2eeState: "plain",
    media: {},
  };
}

function AlbumThumb({
  backend,
  media,
}: {
  backend: LineBackend;
  media: AlbumMediaDto;
}) {
  const [url, setUrl] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (media.kind !== "image") return;
    let alive = true;
    loadMediaBlob(backend, mediaMessage(media))
      .then(({ url: loaded }) => {
        if (alive) setUrl(loaded);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [backend, media.albumId, media.mediaId, media.kind]);

  if (media.kind === "video") {
    return (
      <span class="album-thumb-placeholder">
        <Icon name="mediaDefault" size={28} />
        <span>{tt("album.main.desc.albumvideos.other", "動画 %n", { n: "" }).trim()}</span>
      </span>
    );
  }
  if (url) return <img class="album-thumb-img" src={url} alt="" loading="lazy" draggable={false} />;
  return (
    <span class="album-thumb-placeholder">
      <Icon name="mediaDefault" size={28} />
      {failed && <span class="muted">{tt("desktop.album.viewer.title.unableshow", "コンテンツを表示できません。")}</span>}
    </span>
  );
}

export function AlbumsPage({
  backend,
  chatMid,
  view,
  albumId,
  profile,
  title,
  obsEnabled,
  nameOf,
  onBack,
}: Props) {
  const [albums, setAlbums] = useState<AlbumDto[] | null>(null);
  const [media, setMedia] = useState<AlbumMediaDto[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [zipProgress, setZipProgress] = useState<{ done: number; total: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const album = albums?.find((a) => a.albumId === albumId);

  const loadAlbums = useCallback(async () => {
    setError("");
    try {
      setAlbums(await backend.listAlbums(chatMid));
    } catch (e) {
      setError(errText(e));
      setAlbums([]);
    }
  }, [backend, chatMid]);

  const loadMedia = useCallback(async () => {
    if (!albumId) return;
    setError("");
    setMedia(null);
    try {
      setMedia(await backend.listAlbumMedia(chatMid, albumId));
    } catch (e) {
      setError(errText(e));
      setMedia([]);
    }
  }, [backend, chatMid, albumId]);

  useEffect(() => {
    setNotice("");
    setCreating(false);
    setRenaming(false);
    setViewerIndex(null);
    void loadAlbums();
    if (view === "detail") void loadMedia();
  }, [view, loadAlbums, loadMedia]);

  // Backend shim for MediaViewer/saveMedia: only downloadMedia is
  // called, resolving the shimmed message id back to album media.
  const mediaByMessageId = useMemo(() => {
    const map = new Map<string, AlbumMediaDto>();
    for (const item of media ?? []) map.set(mediaMessage(item).id, item);
    return map;
  }, [media]);
  const viewerBackend = useMemo(
    () =>
      ({
        downloadMedia: (message: MessageDto) => {
          const item = mediaByMessageId.get(message.id);
          if (!item || !albumId) return Promise.reject(new Error("album media not found"));
          return backend.downloadAlbumMedia(chatMid, albumId, item);
        },
      }) as unknown as LineBackend,
    [backend, chatMid, albumId, mediaByMessageId],
  );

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

  const create = () =>
    run(async () => {
      const created = await backend.createAlbum(chatMid, { title: nameInput });
      setCreating(false);
      setNameInput("");
      navigate(albumPath(chatMid, created.albumId));
    }, "アルバムを作成できませんでした");

  const rename = () => {
    if (!albumId) return;
    void run(async () => {
      const renamed = await backend.renameAlbum(chatMid, albumId, nameInput);
      setAlbums((prev) =>
        (prev ?? []).map((a) => (a.albumId === albumId ? renamed : a)),
      );
      setRenaming(false);
      setNotice(tt("common.toast.album.rename", "アルバム名を変更しました。"));
    }, "アルバム名を変更できませんでした");
  };

  const removeAlbum = () => {
    if (!albumId) return;
    const message = tt(
      "album.deletepopup.desc.deletealbum",
      "アルバムのコンテンツがすべて削除され、元に戻すことはできません。このアルバムを削除しますか？",
    );
    if (!window.confirm(message)) return;
    void run(async () => {
      await backend.deleteAlbum(chatMid, albumId);
      navigate(albumsPath(chatMid));
    }, "アルバムを削除できませんでした");
  };

  const addFiles = (files: FileList | null) => {
    if (!albumId || !files?.length) return;
    const list = [...files];
    void run(async () => {
      const updated = await backend.addAlbumMedia(chatMid, albumId, list);
      setMedia(updated);
      void loadAlbums();
    }, tt("album.addpopup.desc.retry", "コンテンツを追加できませんでした"));
  };

  const downloadZip = () => {
    const items = media ?? [];
    if (!albumId || !items.length || zipProgress) return;
    setNotice("");
    setZipProgress({ done: 0, total: items.length });
    void (async () => {
      try {
        const result = await buildAlbumZip(
          items,
          async (item) => (await loadMediaBlob(viewerBackend, mediaMessage(item))).blob,
          (done, total) => setZipProgress({ done, total }),
        );
        const url = URL.createObjectURL(result.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = albumZipFileName(album?.title ?? "");
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setNotice(
          result.failed
            ? `${result.included}件をZIPでダウンロードしました（${result.failed}件取得失敗）`
            : `${result.included}件をZIPでダウンロードしました`,
        );
      } catch (e) {
        setNotice(`ZIPダウンロードできませんでした: ${errText(e)}`);
      } finally {
        setZipProgress(null);
      }
    })();
  };

  const removeMedia = (item: AlbumMediaDto) => {
    if (!albumId || !window.confirm("このコンテンツをアルバムから削除しますか？")) return;
    void run(async () => {
      await backend.deleteAlbumMedia(chatMid, albumId, [item.mediaId]);
      setMedia((prev) => (prev ?? []).filter((m) => m.mediaId !== item.mediaId));
      setViewerIndex(null);
      void loadAlbums();
    }, "コンテンツを削除できませんでした");
  };

  const header = (backLabel: string, back: () => void, heading: string) => (
    <header class="notes-header albums-header">
      <button type="button" class="btn btn-ghost" onClick={back} aria-label={tt("common.btn.back", "戻る")}>
        <Icon name="back" size={16} /> {backLabel}
      </button>
      <div class="room-title">
        <span class="room-name">
          <Icon name="mediaDefault" size={18} /> {heading}
        </span>
        {title && <span class="room-sub">{title}</span>}
      </div>
      {view === "list" && (
        <button
          type="button"
          class="btn btn-primary btn-small"
          onClick={() => {
            setNameInput("");
            setCreating(!creating);
          }}
        >
          {tt("grouphome.label.album.make", "アルバム作成")}
        </button>
      )}
    </header>
  );

  const nameForm = (submitLabel: string, onSubmit: () => void, onCancel: () => void) => (
    <form
      class="album-name-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <label class="field">
        <span>{tt("grouphome.label.albumName", "アルバム名")}</span>
        <input
          value={nameInput}
          autoFocus
          placeholder={tt("grouphome.label.albumName", "アルバム名")}
          aria-label={tt("grouphome.label.albumName", "アルバム名")}
          onInput={(e) => setNameInput((e.currentTarget as HTMLInputElement).value)}
        />
      </label>
      <div class="button-group">
        <button type="button" class="btn btn-outline btn-small" disabled={busy} onClick={onCancel}>
          {tt("desktop.album.button.cancel", "キャンセル")}
        </button>
        <button type="submit" class="btn btn-primary btn-small" disabled={busy || !nameInput.trim()}>
          {submitLabel}
        </button>
      </div>
    </form>
  );

  if (view === "detail") {
    const items = media ?? [];
    return (
      <section class="notes-page albums-page" aria-label={tt("chat.menu.albums", "アルバム")}>
        {header(tt("chat.menu.albums", "アルバム"), () => navigate(albumsPath(chatMid)), album?.title || tt("chat.menu.albums", "アルバム"))}
        <div class="notes-body">
          <div class="album-actions">
            <button
              type="button"
              class="btn btn-primary btn-small"
              disabled={busy || !obsEnabled}
              title={obsEnabled ? undefined : "OBS無効のため追加できません（設定 > 接続設定）"}
              onClick={() => fileInputRef.current?.click()}
            >
              {tt("album.viewer.button.additems", "コンテンツを追加")}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              hidden
              aria-label={tt("grouphome.albumdetail.addPhoto", "写真を追加")}
              onChange={(e) => {
                addFiles((e.currentTarget as HTMLInputElement).files);
                (e.currentTarget as HTMLInputElement).value = "";
              }}
            />
            <button
              type="button"
              class="btn btn-outline btn-small album-zip-download"
              disabled={busy || !obsEnabled || !items.length || zipProgress !== null}
              title={obsEnabled ? undefined : "OBS無効のためダウンロードできません（設定 > 接続設定）"}
              onClick={downloadZip}
            >
              {zipProgress
                ? `ZIP作成中 ${zipProgress.done}/${zipProgress.total}`
                : "ZIPダウンロード"}
            </button>
            <button
              type="button"
              class="btn btn-outline btn-small"
              disabled={busy}
              onClick={() => {
                setNameInput(album?.title ?? "");
                setRenaming(!renaming);
              }}
            >
              {tt("grouphome.albumdetail.changeName", "アルバム名変更")}
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-small album-delete"
              disabled={busy}
              onClick={removeAlbum}
            >
              {tt("grouphome.albumdetail.delete", "アルバム削除")}
            </button>
            {album && (
              <span class="muted">
                {tt("desktop.album.desc.albumphotos.other", "写真 %n", { n: album.mediaCount })}
                {album.updatedAt ? ` ・ ${formatWhen(album.updatedAt)}` : ""}
              </span>
            )}
          </div>
          {renaming &&
            nameForm(tt("desktop.album.button.namechangedone", "保存"), rename, () => setRenaming(false))}
          {notice && <div class="error-box" role="alert">{notice}</div>}
          {error && <ErrorBox message={error} onRetry={() => void loadMedia()} />}
          {media === null && !error && <Spinner />}
          {media !== null && items.length === 0 && !error && (
            <EmptyState text={tt("grouphome.albumdetail.empty.title", "追加されたコンテンツはありません")} />
          )}
          <div class="album-media-grid">
            {items.map((item, index) => (
              <div key={item.mediaId} class="album-media-cell">
                <button
                  type="button"
                  class="album-media-thumb"
                  aria-label={`${index + 1}件目のコンテンツ`}
                  onClick={() => setViewerIndex(index)}
                >
                  <AlbumThumb backend={viewerBackend} media={item} />
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-small album-media-delete"
                  disabled={busy}
                  aria-label="このコンテンツを削除"
                  onClick={() => removeMedia(item)}
                >
                  {tt("common.menu.delete", "削除")}
                </button>
              </div>
            ))}
          </div>
        </div>
        {viewerIndex !== null && items[viewerIndex] && (
          <MediaViewer
            backend={viewerBackend}
            items={items.map(mediaMessage)}
            index={viewerIndex}
            obsEnabled={obsEnabled}
            nameOf={(mid) =>
              mid === profile.mid
                ? profile.displayName
                : (nameOf?.(mid) ?? mid)
            }
            onClose={() => setViewerIndex(null)}
            onSelect={(id) => {
              const next = items.findIndex((item) => mediaMessage(item).id === id);
              if (next >= 0) setViewerIndex(next);
            }}
            onDownload={(message) => {
              void saveMedia(viewerBackend, message).catch((e) =>
                setNotice(`ダウンロードできませんでした: ${errText(e)}`),
              );
            }}
          />
        )}
      </section>
    );
  }

  return (
    <section class="notes-page albums-page" aria-label={tt("chat.menu.albums", "アルバム")}>
      {header("トークに戻る", onBack, tt("chat.menu.albums", "アルバム"))}
      <div class="notes-body">
        {creating &&
          nameForm(tt("desktop.album.button.create", "作成"), () => void create(), () => setCreating(false))}
        {notice && <div class="error-box" role="alert">{notice}</div>}
        {error && <ErrorBox message={error} onRetry={() => void loadAlbums()} />}
        {albums === null && !error && <Spinner />}
        {albums !== null && albums.length === 0 && !error && (
          <EmptyState text={tt("grouphome.label.album.empty", "まだ登録されたアルバムがありません。")} />
        )}
        <div class="album-list">
          {(albums ?? []).map((item) => (
            <button
              key={item.albumId}
              type="button"
              class="album-card"
              onClick={() => navigate(albumPath(chatMid, item.albumId))}
            >
              <span class="album-card-cover" aria-hidden="true">
                <Icon name="mediaDefault" size={36} />
              </span>
              <span class="album-card-title">{item.title || tt("chat.menu.albums", "アルバム")}</span>
              <span class="album-card-meta">
                {tt("desktop.album.desc.albumphotos.other", "写真 %n", { n: item.mediaCount })}
                {item.updatedAt ? ` ・ ${formatWhen(item.updatedAt)}` : ""}
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
