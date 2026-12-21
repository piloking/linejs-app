// Album tests: MockBackend seed/CRUD/media round-trip and the
// #/albums router shape. Adapter mapping tests live in
// src/backend/linejs/album.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, type ConnectionSettings } from "../src/backend/types";
import { albumPath, albumsPath, parseHash } from "../src/ui/router";

const FAST = {
  qrPinDelayMs: 5,
  qrReadyDelayMs: 15,
  passwordPinDelayMs: 5,
  passwordReadyDelayMs: 15,
  tokenReadyDelayMs: 5,
  replyDelayMs: 10,
};

let backend: MockBackend | undefined;
afterEach(() => {
  backend?.dispose();
  backend = undefined;
});

async function make(settings: Partial<ConnectionSettings> = {}) {
  backend = new MockBackend(
    { ...DEFAULT_SETTINGS, backendKind: "mock", obsMode: "direct", ...settings },
    FAST,
  );
  await backend.loginWithQr({});
  return backend;
}

describe("MockBackend albums", () => {
  it("seeds group and 1:1 albums with media; Square/room chats are rejected", async () => {
    const b = await make();
    const group = await b.listAlbums("c-group-dev");
    expect(group.length).toBeGreaterThanOrEqual(2);
    expect(group.every((a) => a.chatMid === "c-group-dev" && a.title)).toBe(true);
    const withMedia = group.find((a) => a.mediaCount >= 2)!;
    const media = await b.listAlbumMedia("c-group-dev", withMedia.albumId);
    expect(media).toHaveLength(withMedia.mediaCount);
    expect(media.some((m) => m.kind === "video")).toBe(true);
    expect(media.every((m) => m.oid && m.ownerMid)).toBe(true);

    const direct = await b.listAlbums("c-aoi");
    expect(direct.length).toBeGreaterThanOrEqual(1);

    await expect(b.listAlbums("c-room-lunch")).rejects.toThrow(/not found/);
    await expect(b.listAlbums("m-hobby-talk")).rejects.toThrow(/not found/);
    await expect(b.listAlbumMedia("c-group-dev", "album-nope")).rejects.toThrow(/not found/);
  });

  it("album CRUD + media add/download/delete round-trip", async () => {
    const b = await make();
    const created = await b.createAlbum("c-group-dev", { title: " 新しいアルバム " });
    expect(created.title).toBe("新しいアルバム");
    expect(created.mediaCount).toBe(0);
    await expect(b.createAlbum("c-group-dev", { title: " " })).rejects.toThrow(/アルバム名/);

    const file = new File(["<svg/>"], "photo.svg", { type: "image/svg+xml" });
    const media = await b.addAlbumMedia("c-group-dev", created.albumId, [file]);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ kind: "image", albumId: created.albumId });
    expect((await b.listAlbums("c-group-dev")).find((a) => a.albumId === created.albumId)?.mediaCount).toBe(1);

    const blob = await b.downloadAlbumMedia("c-group-dev", created.albumId, media[0]);
    expect(await blob.text()).toBe("<svg/>");

    const renamed = await b.renameAlbum("c-group-dev", created.albumId, "改名");
    expect(renamed.title).toBe("改名");

    await b.deleteAlbumMedia("c-group-dev", created.albumId, [media[0].mediaId]);
    expect(await b.listAlbumMedia("c-group-dev", created.albumId)).toEqual([]);
    await expect(
      b.downloadAlbumMedia("c-group-dev", created.albumId, media[0]),
    ).rejects.toThrow(/not found/);

    await b.deleteAlbum("c-group-dev", created.albumId);
    expect(
      (await b.listAlbums("c-group-dev")).some((a) => a.albumId === created.albumId),
    ).toBe(false);
  });

  it("media transfer follows the OBS-mode gate like message media", async () => {
    const b = await make({ obsMode: "disabled" });
    const [album] = await b.listAlbums("c-group-dev");
    const [media] = await b.listAlbumMedia("c-group-dev", album.albumId);
    await expect(b.downloadAlbumMedia("c-group-dev", album.albumId, media)).rejects.toThrow(/OBS/);
    const file = new File(["x"], "photo.jpg", { type: "image/jpeg" });
    await expect(b.addAlbumMedia("c-group-dev", album.albumId, [file])).rejects.toThrow(/OBS/);
    // Listing/rename/delete are REST-only and stay available.
    expect((await b.renameAlbum("c-group-dev", album.albumId, album.title)).albumId).toBe(album.albumId);
  });

  it("rejects non-media uploads", async () => {
    const b = await make();
    const [album] = await b.listAlbums("c-group-dev");
    const text = new File(["x"], "note.txt", { type: "text/plain" });
    await expect(b.addAlbumMedia("c-group-dev", album.albumId, [text])).rejects.toThrow(/写真と動画/);
  });
});

describe("router: album routes", () => {
  it("parses #/albums/:chatMid[/:albumId]", () => {
    expect(parseHash(albumsPath("c-group-dev"))).toMatchObject({
      tab: "albums",
      albumChatMid: "c-group-dev",
      albumView: "list",
    });
    expect(parseHash(albumPath("c-group-dev", "album-1"))).toMatchObject({
      tab: "albums",
      albumChatMid: "c-group-dev",
      albumView: "detail",
      albumId: "album-1",
    });
  });
});
