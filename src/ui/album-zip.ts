// アルバムZIPダウンロード: 全コンテンツ（画像・動画）を1つのZIPに
// まとめる。ZIP生成は既存のstore方式createZip（無圧縮。画像・動画は
// 既に圧縮済みのため）。取得は4並列、失敗した分は除いて残りを保存し、
// 件数を返す（無言で欠落させない）。
import type { AlbumMediaDto } from "../backend/types";
import { createZip } from "../extensions/zip";

const MIME_EXT: Record<string, string> = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif",
  "image/webp": ".webp", "image/heic": ".heic", "image/heif": ".heif",
  "image/svg+xml": ".svg", "image/avif": ".avif", "image/bmp": ".bmp",
  "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm",
};

/** ファイル名に使えない文字を除く（空ならfallback）。 */
export function sanitizeFileName(name: string, fallback: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().replace(/^\.+/, "");
  return cleaned || fallback;
}

export function albumZipFileName(title: string): string {
  return `${sanitizeFileName(title, "album")}.zip`;
}

export function albumEntryName(index: number, total: number, media: AlbumMediaDto, blob: Blob): string {
  const ext = MIME_EXT[blob.type.split(";")[0].trim()] ?? (media.kind === "video" ? ".mp4" : ".jpg");
  const width = Math.max(3, String(total).length);
  return `${String(index + 1).padStart(width, "0")}-${sanitizeFileName(media.mediaId, "media")}${ext}`;
}

export interface AlbumZipResult {
  blob: Blob;
  total: number;
  included: number;
  failed: number;
}

/**
 * media全件をfetchBlobで取得してZIP Blobを作る。1件も取れなければthrow。
 * onProgress(done, total) は取得完了（成功・失敗とも）ごとに呼ばれる。
 */
export async function buildAlbumZip(
  media: AlbumMediaDto[],
  fetchBlob: (media: AlbumMediaDto) => Promise<Blob>,
  onProgress?: (done: number, total: number) => void,
): Promise<AlbumZipResult> {
  const entries: (Uint8Array | undefined)[] = new Array(media.length);
  const names: string[] = new Array(media.length);
  let next = 0;
  let done = 0;
  let failed = 0;
  const worker = async () => {
    while (next < media.length) {
      const index = next++;
      try {
        const blob = await fetchBlob(media[index]);
        names[index] = albumEntryName(index, media.length, media[index], blob);
        entries[index] = new Uint8Array(await blob.arrayBuffer());
      } catch {
        failed++;
      } finally {
        onProgress?.(++done, media.length);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, media.length) }, worker));
  const files: Record<string, Uint8Array> = {};
  for (let i = 0; i < media.length; i++) {
    if (entries[i]) files[names[i]] = entries[i]!;
  }
  const included = Object.keys(files).length;
  if (!included) throw new Error("コンテンツを取得できませんでした");
  return {
    blob: new Blob([createZip(files) as BlobPart], { type: "application/zip" }),
    total: media.length,
    included,
    failed,
  };
}
