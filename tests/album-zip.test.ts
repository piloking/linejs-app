import { describe, expect, it } from "vitest";
import { readZip } from "../src/extensions/zip";
import type { AlbumMediaDto } from "../src/backend/types";
import { albumEntryName, albumZipFileName, buildAlbumZip, sanitizeFileName } from "../src/ui/album-zip";

const media = (id: string, kind: "image" | "video" = "image"): AlbumMediaDto => ({
  mediaId: id, albumId: "a1", chatMid: "c1", kind, oid: `oid-${id}`, createdAt: 0,
});

describe("album zip", () => {
  it("sanitizes names", () => {
    expect(sanitizeFileName('a/b:c*d', "x")).toBe("a_b_c_d");
    expect(sanitizeFileName("  ", "album")).toBe("album");
    expect(albumZipFileName("旅行/2026")).toBe("旅行_2026.zip");
    expect(albumZipFileName("")).toBe("album.zip");
  });

  it("entry names carry order and extension from mime", () => {
    expect(albumEntryName(0, 3, media("m1"), new Blob([], { type: "image/png" }))).toBe("001-m1.png");
    expect(albumEntryName(9, 12, media("m2", "video"), new Blob([], { type: "" }))).toBe("010-m2.mp4");
  });

  it("builds a zip of all media, skipping failures with counts", async () => {
    const items = [media("m1"), media("m2"), media("m3", "video")];
    const progress: number[] = [];
    const result = await buildAlbumZip(items, async (m) => {
      if (m.mediaId === "m2") throw new Error("gone");
      return new Blob([`body-${m.mediaId}`], { type: m.kind === "video" ? "video/mp4" : "image/jpeg" });
    }, (done) => progress.push(done));
    expect(result).toMatchObject({ total: 3, included: 2, failed: 1 });
    expect(progress).toEqual([1, 2, 3]);
    const files = await readZip(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(["001-m1.jpg", "003-m3.mp4"]);
    expect(new TextDecoder().decode(files["001-m1.jpg"])).toBe("body-m1");
  });

  it("throws when nothing could be fetched", async () => {
    await expect(buildAlbumZip([media("m1")], async () => { throw new Error("x"); }))
      .rejects.toThrow("取得できませんでした");
  });
});
