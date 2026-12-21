// Unit tests for the AlbumDto adapter (album.ts) over a fake linejs
// Moa service. Wire-form assertions live in linejs itself
// (base/service/moa/mod.test.ts); here only DTO mapping, pagination,
// create-result fallbacks, upload+register sequencing and validation
// are covered.
import { describe, expect, it, vi } from "vitest";
import { AlbumAdapter, type MoaLike } from "./album";

function makeMoa(overrides: Record<string, unknown> = {}) {
  const moa = {
    clearAlbumChannelToken: vi.fn(),
    getChatAlbums: vi.fn(async () => ({
      code: 0,
      result: {
        albums: [
          {
            albumId: 123,
            chatId: "c-group1",
            title: "合宿",
            photoCount: 4,
            createTime: 1700000000000,
            updateTime: 1700000001000,
          },
        ],
      },
    })),
    createAlbum: vi.fn(async () => ({
      code: 0,
      result: { album: { albumId: "a-new", chatId: "c-group1", title: "新規", photoCount: 0 } },
    })),
    updateAlbum: vi.fn(async () => ({ code: 0 })),
    deleteAlbum: vi.fn(async () => ({ code: 0 })),
    getPhotos: vi.fn(async () => ({
      code: 0,
      result: {
        photos: [
          {
            photoId: 11,
            obsResourceId: { oid: "oid-1", sid: "a", svc: "album" },
            resourceType: "IMAGE",
            width: 640,
            height: 480,
            shotTime: 1700000002000,
            ownerMid: "u-other",
          },
          {
            id: "12",
            oid: "oid-2",
            obsResourceId: { oid: "oid-2", sid: "v", svc: "album" },
            createUserMid: "u-self",
          },
        ],
      },
    })),
    uploadMedia: vi.fn(async (options: { resourceType?: string }) => ({
      oid: "oid-up",
      obsResourceId: {
        oid: "oid-up",
        sid: options.resourceType === "VIDEO" ? "v" : "a",
        svc: "album",
      },
      resourceType: options.resourceType ?? "IMAGE",
    })),
    addPhotos: vi.fn(async () => ({ code: 0 })),
    deletePhotos: vi.fn(async () => ({ code: 0 })),
    downloadPhoto: vi.fn(async () => new Uint8Array([1, 2, 3])),
    ...overrides,
  };
  return moa as unknown as MoaLike & typeof moa;
}

function makeAdapter(moa: MoaLike) {
  return new AlbumAdapter({
    moa: () => moa,
    probeSize: async () => ({ width: 800, height: 600 }),
  });
}

describe("AlbumAdapter", () => {
  it("lists chat albums and maps them to DTOs (numeric albumId stringified)", async () => {
    const moa = makeMoa();
    const albums = await makeAdapter(moa).listAlbums("c-group1");
    expect(moa.getChatAlbums).toHaveBeenCalledWith({ chatId: "c-group1", cursor: undefined });
    expect(albums).toEqual([
      {
        albumId: "123",
        chatMid: "c-group1",
        title: "合宿",
        mediaCount: 4,
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
      },
    ]);
  });

  it("follows album pagination cursors", async () => {
    const getChatAlbums = vi
      .fn()
      .mockResolvedValueOnce({
        result: { albums: [{ albumId: "a1", title: "1" }], nextCursor: "cur-2", hasMore: true },
      })
      .mockResolvedValueOnce({
        result: { albums: [{ albumId: "a2", title: "2" }], hasMore: false },
      });
    const albums = await makeAdapter(makeMoa({ getChatAlbums })).listAlbums("u-peer1");
    expect(albums.map((a) => a.albumId)).toEqual(["a1", "a2"]);
    expect(albums.every((a) => a.chatMid === "u-peer1")).toBe(true);
    expect(getChatAlbums).toHaveBeenLastCalledWith({ chatId: "u-peer1", cursor: "cur-2" });
  });

  it("maps album media (image/video, oid, owner)", async () => {
    const media = await makeAdapter(makeMoa()).listAlbumMedia("c-group1", "123");
    expect(media[0]).toMatchObject({
      mediaId: "11",
      albumId: "123",
      chatMid: "c-group1",
      kind: "image",
      oid: "oid-1",
      width: 640,
      height: 480,
      createdAt: 1700000002000,
      ownerMid: "u-other",
    });
    expect(media[1]).toMatchObject({ mediaId: "12", kind: "video", oid: "oid-2", ownerMid: "u-self" });
  });

  it("creates an album and trims the title; empty title is rejected locally", async () => {
    const moa = makeMoa();
    const adapter = makeAdapter(moa);
    const created = await adapter.createAlbum("c-group1", { title: " 新規 " });
    expect(moa.createAlbum).toHaveBeenCalledWith({ chatId: "c-group1", title: "新規" });
    expect(created.albumId).toBe("a-new");
    await expect(adapter.createAlbum("c-group1", { title: "  " })).rejects.toThrow(/アルバム名/);
  });

  it("create falls back to a bare albumId, then to the list", async () => {
    const bare = makeAdapter(
      makeMoa({ createAlbum: vi.fn(async () => ({ result: { albumId: 999 } })) }),
    );
    expect((await bare.createAlbum("c-group1", { title: "x" })).albumId).toBe("999");

    const listed = makeAdapter(
      makeMoa({
        createAlbum: vi.fn(async () => ({ result: {} })),
        getChatAlbums: vi.fn(async () => ({
          result: { albums: [{ albumId: "a-found", title: "探す" }] },
        })),
      }),
    );
    expect((await listed.createAlbum("c-group1", { title: "探す" })).albumId).toBe("a-found");
  });

  it("renames and deletes via updateAlbum/deleteAlbum", async () => {
    const moa = makeMoa({
      getChatAlbums: vi.fn(async () => ({
        result: { albums: [{ albumId: "123", title: "改名後", photoCount: 2 }] },
      })),
    });
    const adapter = makeAdapter(moa);
    const renamed = await adapter.renameAlbum("c-group1", "123", " 改名後 ");
    expect(moa.updateAlbum).toHaveBeenCalledWith({
      chatId: "c-group1",
      albumId: "123",
      title: "改名後",
    });
    expect(renamed).toMatchObject({ albumId: "123", title: "改名後", mediaCount: 2 });
    await adapter.deleteAlbum("c-group1", "123");
    expect(moa.deleteAlbum).toHaveBeenCalledWith({ chatId: "c-group1", albumId: "123" });
  });

  it("uploads each file then registers the batch with addPhotos", async () => {
    const moa = makeMoa();
    const adapter = makeAdapter(moa);
    const file = new File(["x"], "photo.jpg", { type: "image/jpeg", lastModified: 1700000003000 });
    const progress: number[] = [];
    const media = await adapter.addAlbumMedia("c-group1", "123", [file], {
      onProgress: (p) => progress.push(p.loaded ?? -1),
    });
    expect(moa.uploadMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "c-group1",
        albumId: "123",
        resourceType: "IMAGE",
        contentType: "image/jpeg",
        fileName: "photo.jpg",
      }),
    );
    expect(moa.addPhotos).toHaveBeenCalledWith({
      chatId: "c-group1",
      albumId: "123",
      photos: [
        {
          obsResourceId: { oid: "oid-up", sid: "a", svc: "album" },
          width: 800,
          height: 600,
          shotTime: 1700000003000,
          resourceType: "IMAGE",
        },
      ],
    });
    expect(media).toHaveLength(2);
    expect(progress).toEqual([0, 1]);
  });

  it("rejects non-media files and empty selections before uploading", async () => {
    const moa = makeMoa();
    const adapter = makeAdapter(moa);
    await expect(adapter.addAlbumMedia("c-group1", "123", [])).rejects.toThrow(/ファイル/);
    const text = new File(["x"], "note.txt", { type: "text/plain" });
    await expect(adapter.addAlbumMedia("c-group1", "123", [text])).rejects.toThrow(/写真と動画/);
    expect(moa.uploadMedia).not.toHaveBeenCalled();
  });

  it("deletes media by id and downloads bodies as Blobs with the right prefix", async () => {
    const moa = makeMoa();
    const adapter = makeAdapter(moa);
    await adapter.deleteAlbumMedia("c-group1", "123", ["11", "12"]);
    expect(moa.deletePhotos).toHaveBeenCalledWith({
      chatId: "c-group1",
      albumId: "123",
      photoIds: ["11", "12"],
    });
    await adapter.deleteAlbumMedia("c-group1", "123", []);
    expect(moa.deletePhotos).toHaveBeenCalledTimes(1);

    const blob = await adapter.downloadAlbumMedia("c-group1", "123", {
      mediaId: "12",
      albumId: "123",
      chatMid: "c-group1",
      kind: "video",
      oid: "oid-2",
      createdAt: 0,
    });
    expect(moa.downloadPhoto).toHaveBeenCalledWith({
      chatId: "c-group1",
      albumId: "123",
      oid: "oid-2",
      prefix: "album/v",
    });
    expect(blob.type).toBe("video/mp4");
    expect(blob.size).toBe(3);
  });
});
