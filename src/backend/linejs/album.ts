// Thin AlbumDto adapter over linejs' Moa service (base.moa).
//
// All wire details live in linejs: albums are ChannelToken + JSON
// REST (/ext/album, channel 1375220249) with media bodies in album
// OBS (svc="album", sid="a"/"v"). Albums belong to a talk chat
// (group c... or 1:1 peer u...); Square/OpenChat has none.
//
// The vendored linejs predates the chat-album methods
// (getChatAlbums / createAlbum / updateAlbum / deleteAlbum /
// addPhotos / deletePhotos / uploadMedia), so they are received
// through an intersection type until the vendor refresh lands;
// getPhotos / downloadPhoto / clearAlbumChannelToken already exist
// in the vendor and are used as-is. Signatures mirror linejs
// base/service/moa/mod.ts (working tree, 2026-12-21).

import type { MoaService } from "@evex-dev/linejs/service";
import {
  normalizeTimestampMs,
  type AlbumDto,
  type AlbumInput,
  type AlbumMediaDto,
  type MediaTransferOptions,
} from "../types";

/** Moa album as parsed by linejs (MoaAlbum; not re-exported by the vendor). */
interface MoaAlbumWire {
  albumId: string | number;
  chatId?: string;
  title?: string;
  photoCount?: number;
  createTime?: number;
  updateTime?: number;
}

interface MoaResponseWire<T = unknown> {
  code?: number;
  message?: string;
  result?: T;
}

interface MoaAlbumsResultWire {
  albums: MoaAlbumWire[];
  cursor?: string;
  nextCursor?: string;
  hasMore?: boolean;
}

/** Create result shape is unverified; read album or a bare albumId. */
interface AlbumCreateResultWire {
  album?: MoaAlbumWire;
  albumId?: string | number;
  [key: string]: unknown;
}

interface AlbumPhotoCreateInputWire {
  obsResourceId: { oid: string; sid?: string; svc?: string };
  width: number;
  height: number;
  shotTime?: number;
  resourceType?: "IMAGE" | "VIDEO" | (string & {});
}

interface AlbumUploadResultWire {
  oid: string;
  obsResourceId: { oid: string; sid: string; svc: string };
  resourceType: "IMAGE" | "VIDEO";
}

/** Chat-album methods added to linejs MoaService after the vendor pin. */
interface MoaChatAlbumApi {
  getChatAlbums(options: {
    chatId: string;
    cursor?: string;
    orderBy?: string;
    include?: string;
  }): Promise<MoaResponseWire<MoaAlbumsResultWire>>;
  createAlbum(options: {
    chatId: string;
    title: string;
    modifyDuplicateTitle?: boolean;
  }): Promise<MoaResponseWire<AlbumCreateResultWire>>;
  updateAlbum(options: {
    chatId: string;
    albumId: string | number;
    title: string;
  }): Promise<MoaResponseWire>;
  deleteAlbum(options: {
    chatId: string;
    albumId: string | number;
  }): Promise<MoaResponseWire>;
  addPhotos(options: {
    chatId: string;
    albumId: string | number;
    photos: AlbumPhotoCreateInputWire[];
  }): Promise<MoaResponseWire>;
  deletePhotos(options: {
    chatId: string;
    albumId: string | number;
    photoIds: Array<string | number>;
  }): Promise<MoaResponseWire>;
  uploadMedia(options: {
    chatId: string;
    albumId: string | number;
    data: Blob | Uint8Array | ArrayBuffer;
    oid?: string;
    resourceType?: "IMAGE" | "VIDEO";
    contentType?: string;
    fileName?: string;
  }): Promise<AlbumUploadResultWire>;
}

export type MoaLike = MoaService & MoaChatAlbumApi;

/** Album photo as parsed by linejs (AlbumPhoto; not re-exported by the vendor). */
interface AlbumPhotoWire {
  id?: string | number;
  photoId?: string | number;
  oid?: string;
  obsResourceId?: { oid?: string; svc?: string; sid?: string };
  shotTime?: number;
  createUserMid?: string;
  ownerMid?: string;
  resourceType?: string;
  width?: number;
  height?: number;
}

const MAX_PAGES = 20;

function validateTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) throw new Error("アルバム名を入力してください");
  return trimmed;
}

function albumToDto(album: MoaAlbumWire, chatMid: string): AlbumDto {
  const createdAt = normalizeTimestampMs(album.createTime);
  return {
    albumId: String(album.albumId),
    chatMid: album.chatId || chatMid,
    title: album.title ?? "",
    mediaCount: album.photoCount ?? 0,
    createdAt,
    updatedAt: normalizeTimestampMs(album.updateTime) || createdAt,
  };
}

function mediaToDto(photo: AlbumPhotoWire, chatMid: string, albumId: string): AlbumMediaDto {
  const oid = photo.obsResourceId?.oid ?? photo.oid ?? "";
  const sid = photo.obsResourceId?.sid;
  return {
    mediaId: String(photo.photoId ?? photo.id ?? oid),
    albumId,
    chatMid,
    kind:
      photo.resourceType === "VIDEO" || sid === "v" ? "video" : "image",
    oid,
    width: photo.width,
    height: photo.height,
    createdAt: normalizeTimestampMs(photo.shotTime),
    ownerMid: photo.ownerMid ?? photo.createUserMid,
  };
}

/** Image/video pixel size for addPhotos; 0x0 when the probe fails. */
export async function probeMediaSize(
  file: File,
): Promise<{ width: number; height: number }> {
  try {
    if (file.type.startsWith("image/") && typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    }
    if (file.type.startsWith("video/") && typeof document !== "undefined") {
      return await new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const video = document.createElement("video");
        const done = (size: { width: number; height: number }) => {
          URL.revokeObjectURL(url);
          resolve(size);
        };
        video.onloadedmetadata = () =>
          done({ width: video.videoWidth, height: video.videoHeight });
        video.onerror = () => done({ width: 0, height: 0 });
        video.src = url;
      });
    }
  } catch {
    // Fall through to 0x0; the server may still accept the photo.
  }
  return { width: 0, height: 0 };
}

export interface AlbumAdapterDeps {
  /** linejs Moa service (base.moa) of the current client. */
  moa: () => MoaLike;
  /** Size probe override (tests). */
  probeSize?: (file: File) => Promise<{ width: number; height: number }>;
}

export class AlbumAdapter {
  #deps: AlbumAdapterDeps;

  constructor(deps: AlbumAdapterDeps) {
    this.#deps = deps;
  }

  /** Drop the cached album channel token in linejs (logout / transport change). */
  clearTokens(): void {
    try {
      this.#deps.moa().clearAlbumChannelToken();
    } catch {
      // No client yet: nothing cached.
    }
  }

  async listAlbums(chatMid: string): Promise<AlbumDto[]> {
    const moa = this.#deps.moa();
    const albums: AlbumDto[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await moa.getChatAlbums({ chatId: chatMid, cursor });
      const result = res.result;
      for (const album of result?.albums ?? []) albums.push(albumToDto(album, chatMid));
      cursor = result?.nextCursor ?? result?.cursor;
      if (!cursor || result?.hasMore === false) break;
    }
    return albums;
  }

  async listAlbumMedia(chatMid: string, albumId: string): Promise<AlbumMediaDto[]> {
    const moa = this.#deps.moa();
    const media: AlbumMediaDto[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await moa.getPhotos({ chatId: chatMid, albumId, cursor });
      const photos = (res.result?.photos ?? []) as AlbumPhotoWire[];
      for (const photo of photos) media.push(mediaToDto(photo, chatMid, albumId));
      cursor = res.result?.nextCursor;
      if (!cursor) break;
    }
    return media;
  }

  async createAlbum(chatMid: string, input: AlbumInput): Promise<AlbumDto> {
    const title = validateTitle(input.title);
    const res = await this.#deps.moa().createAlbum({ chatId: chatMid, title });
    const result = res.result;
    if (result?.album) return albumToDto(result.album, chatMid);
    if (result?.albumId != null) {
      return {
        albumId: String(result.albumId),
        chatMid,
        title,
        mediaCount: 0,
        createdAt: 0,
        updatedAt: 0,
      };
    }
    // No id in the response (shape unverified): find it in the list.
    const created = (await this.listAlbums(chatMid)).find((a) => a.title === title);
    if (!created) throw new Error("アルバムを作成しましたが、一覧で見つかりませんでした");
    return created;
  }

  async renameAlbum(chatMid: string, albumId: string, title: string): Promise<AlbumDto> {
    const trimmed = validateTitle(title);
    await this.#deps.moa().updateAlbum({ chatId: chatMid, albumId, title: trimmed });
    const renamed = (await this.listAlbums(chatMid)).find((a) => a.albumId === albumId);
    return renamed ?? {
      albumId,
      chatMid,
      title: trimmed,
      mediaCount: 0,
      createdAt: 0,
      updatedAt: 0,
    };
  }

  async deleteAlbum(chatMid: string, albumId: string): Promise<void> {
    await this.#deps.moa().deleteAlbum({ chatId: chatMid, albumId });
  }

  async addAlbumMedia(
    chatMid: string,
    albumId: string,
    files: File[],
    options?: MediaTransferOptions,
  ): Promise<AlbumMediaDto[]> {
    if (files.length === 0) throw new Error("追加するファイルを選んでください");
    const moa = this.#deps.moa();
    const probe = this.#deps.probeSize ?? probeMediaSize;
    const photos: AlbumPhotoCreateInputWire[] = [];
    let loaded = 0;
    const total = files.reduce((sum, f) => sum + f.size, 0);
    for (const file of files) {
      if (options?.signal?.aborted) {
        const error = new Error("メディア転送をキャンセルしました");
        error.name = "AbortError";
        throw error;
      }
      const resourceType = file.type.startsWith("video/") ? "VIDEO" : "IMAGE";
      if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
        throw new Error(`アルバムに追加できるのは写真と動画だけです: ${file.name}`);
      }
      options?.onProgress?.({ phase: "uploading", loaded, total });
      const uploaded = await moa.uploadMedia({
        chatId: chatMid,
        albumId,
        data: file,
        resourceType,
        contentType: file.type || undefined,
        fileName: file.name,
      });
      const { width, height } = await probe(file);
      photos.push({
        obsResourceId: uploaded.obsResourceId,
        width,
        height,
        shotTime: file.lastModified || undefined,
        resourceType,
      });
      loaded += file.size;
      options?.onProgress?.({ phase: "uploading", loaded, total });
    }
    await moa.addPhotos({ chatId: chatMid, albumId, photos });
    return this.listAlbumMedia(chatMid, albumId);
  }

  async deleteAlbumMedia(
    chatMid: string,
    albumId: string,
    mediaIds: string[],
  ): Promise<void> {
    if (mediaIds.length === 0) return;
    await this.#deps.moa().deletePhotos({ chatId: chatMid, albumId, photoIds: mediaIds });
  }

  async downloadAlbumMedia(
    chatMid: string,
    albumId: string,
    media: AlbumMediaDto,
    options?: MediaTransferOptions,
  ): Promise<Blob> {
    if (!media.oid) throw new Error("メディアのOIDがありません");
    options?.onProgress?.({ phase: "downloading", loaded: 0 });
    const bytes = await this.#deps.moa().downloadPhoto({
      chatId: chatMid,
      albumId,
      oid: media.oid,
      prefix: media.kind === "video" ? "album/v" : "album/a",
    });
    options?.onProgress?.({
      phase: "downloading",
      loaded: bytes.byteLength,
      total: bytes.byteLength,
    });
    return new Blob([bytes as BlobPart], {
      type: media.kind === "video" ? "video/mp4" : "image/jpeg",
    });
  }
}
