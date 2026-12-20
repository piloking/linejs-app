// Media cache (DB-CACHE.md 3.3): pure eviction planning, key
// normalization, and cache/meta round-trips against a fake Cache
// Storage plus fake IndexedDB (store present / store absent). No real
// server, no real browser storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cacheRemoteUrl,
  clearMediaCache,
  evictMediaCache,
  getCachedBlob,
  getOrLoadBlob,
  mediaCacheCapBytes,
  MEDIA_CACHE_MAX_BYTES,
  MEDIA_CACHE_NAME,
  obsMediaKey,
  planEviction,
  profileCacheKey,
  putCachedBlob,
  stickerCacheKey,
  VIDEO_CACHE_TTL_MS,
  type MediaMetaRecord,
} from "./media-cache";

const MB = 1024 * 1024;
const T0 = 1_700_000_000_000;

function record(partial: Partial<MediaMetaRecord> & { key: string }): MediaMetaRecord {
  return {
    kind: "original",
    size: 100,
    createdAt: T0,
    lastAccessAt: T0,
    ...partial,
  };
}

describe("cache keys", () => {
  it("sticker key removes query and hash", () => {
    expect(stickerCacheKey(
      "https://stickershop.line-scdn.net/stickershop/v1/sticker/1/android/sticker.png?__ver=2024#x",
    )).toBe("sticker:https://stickershop.line-scdn.net/stickershop/v1/sticker/1/android/sticker.png");
    // Same sticker with a different version query maps to one entry.
    expect(stickerCacheKey("https://example.com/a.png?v=1"))
      .toBe(stickerCacheKey("https://example.com/a.png?v=2"));
  });

  it("profile key normalizes pictureUrl, obs key separates thumbnail/original", () => {
    expect(profileCacheKey("https://profile.line-scdn.net/abc/def?size=small"))
      .toBe("profile:https://profile.line-scdn.net/abc/def");
    expect(obsMediaKey("m-1", "thumbnail")).toBe("obs:m-1:thumbnail");
    expect(obsMediaKey("m-1", "original")).toBe("obs:m-1:original");
  });
});

describe("mediaCacheCapBytes", () => {
  it("is min(500MB, quota/2), 500MB when quota is unknown", () => {
    expect(mediaCacheCapBytes(undefined)).toBe(MEDIA_CACHE_MAX_BYTES);
    expect(mediaCacheCapBytes(null)).toBe(MEDIA_CACHE_MAX_BYTES);
    expect(mediaCacheCapBytes(0)).toBe(MEDIA_CACHE_MAX_BYTES);
    expect(mediaCacheCapBytes(Number.NaN)).toBe(MEDIA_CACHE_MAX_BYTES);
    expect(mediaCacheCapBytes(200 * MB)).toBe(100 * MB);
    expect(mediaCacheCapBytes(4 * 1024 * MB)).toBe(500 * MB);
  });
});

describe("planEviction", () => {
  it("evicts nothing under the cap", () => {
    const records = [record({ key: "a" }), record({ key: "b" })];
    expect(planEviction(records, 200, T0)).toEqual([]);
    expect(planEviction(records, 201, T0)).toEqual([]);
  });

  it("evicts oldest lastAccessAt first until under the cap", () => {
    const records = [
      record({ key: "new", lastAccessAt: T0 + 3000 }),
      record({ key: "old", lastAccessAt: T0 + 1000 }),
      record({ key: "mid", lastAccessAt: T0 + 2000 }),
    ];
    expect(planEviction(records, 200, T0)).toEqual(["old"]);
    expect(planEviction(records, 100, T0)).toEqual(["old", "mid"]);
    expect(planEviction(records, 99, T0)).toEqual(["old", "mid", "new"]);
  });

  it("keeps thumbnails longest, even when they are the oldest", () => {
    const records = [
      record({ key: "thumb-old", kind: "thumbnail", lastAccessAt: T0 }),
      record({ key: "orig-new", lastAccessAt: T0 + 9000 }),
      record({ key: "orig-mid", lastAccessAt: T0 + 5000 }),
    ];
    expect(planEviction(records, 200, T0)).toEqual(["orig-mid"]);
    expect(planEviction(records, 100, T0)).toEqual(["orig-mid", "orig-new"]);
    // Only when nothing else remains does the thumbnail go.
    expect(planEviction(records, 0, T0)).toEqual(["orig-mid", "orig-new", "thumb-old"]);
  });

  it("evicts expired first, even under the cap, and expiry beats thumbnail priority", () => {
    const records = [
      record({ key: "video-expired", kind: "video", expiresAt: T0 - 1 }),
      record({ key: "thumb-expired", kind: "thumbnail", expiresAt: T0 }),
      record({ key: "alive", expiresAt: T0 + 1000 }),
    ];
    expect(planEviction(records, 10_000, T0))
      .toEqual(["video-expired", "thumb-expired"]);
    // Expired sizes do not count toward the cap for the rest.
    expect(planEviction(records, 100, T0))
      .toEqual(["video-expired", "thumb-expired"]);
  });

  it("is deterministic on ties", () => {
    const records = [
      record({ key: "b", createdAt: T0 + 1 }),
      record({ key: "a", createdAt: T0 + 1 }),
      record({ key: "c", createdAt: T0 }),
    ];
    expect(planEviction(records, 0, T0)).toEqual(["c", "a", "b"]);
  });
});

// ---- fake Cache Storage / IndexedDB ----

class FakeCache {
  bodies = new Map<string, Response>();
  async match(request: string): Promise<Response | undefined> {
    return this.bodies.get(request)?.clone();
  }
  async put(request: string, response: Response): Promise<void> {
    this.bodies.set(request, response);
  }
  async delete(request: string): Promise<boolean> {
    return this.bodies.delete(request);
  }
}

class FakeCacheStorage {
  buckets = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    let bucket = this.buckets.get(name);
    if (!bucket) {
      bucket = new FakeCache();
      this.buckets.set(name, bucket);
    }
    return bucket;
  }
  async delete(name: string): Promise<boolean> {
    return this.buckets.delete(name);
  }
}

function idbReq<T>(result: T): { result: T; onsuccess: (() => void) | null; onerror: null; error: null } {
  const request = {
    result,
    onsuccess: null as (() => void) | null,
    onerror: null,
    error: null,
  };
  queueMicrotask(() => request.onsuccess?.());
  return request;
}

/** Minimal fake of the shared linejs-app DB, with or without mediaMeta. */
function fakeIndexedDb(withMediaMeta: boolean) {
  const records = new Map<string, MediaMetaRecord>();
  const store = {
    keyPath: "key",
    get: (key: string) => idbReq(records.get(key)),
    getAll: () => idbReq([...records.values()]),
    put: (value: MediaMetaRecord) => {
      records.set(value.key, value);
      return idbReq(value.key);
    },
    delete: (key: string) => {
      records.delete(key);
      return idbReq(undefined);
    },
    clear: () => {
      records.clear();
      return idbReq(undefined);
    },
  };
  const db = {
    objectStoreNames: {
      contains: (name: string) => withMediaMeta && name === "mediaMeta",
    },
    transaction: () => ({ objectStore: () => store }),
    close: () => {},
    onversionchange: null as (() => void) | null,
  };
  const indexedDB = {
    databases: async () => [{ name: "linejs-app", version: 2 }],
    open: () => {
      const request = {
        result: db,
        error: null,
        onsuccess: null as (() => void) | null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };
  return { indexedDB, records };
}

const blobOf = (text: string, type = "image/png") => new Blob([text], { type });
const textOf = async (blob: Blob | undefined) => (blob ? await blob.text() : undefined);

let fakeCaches: FakeCacheStorage;

beforeEach(async () => {
  fakeCaches = new FakeCacheStorage();
  (globalThis as Record<string, unknown>).caches = fakeCaches;
  await clearMediaCache();
});

afterEach(async () => {
  await clearMediaCache();
  delete (globalThis as Record<string, unknown>).caches;
  delete (globalThis as Record<string, unknown>).indexedDB;
  vi.restoreAllMocks();
});

describe("cache round-trip (memory metadata, no IndexedDB)", () => {
  it("put/get, miss, and clearMediaCache removes bucket + metadata", async () => {
    await putCachedBlob("obs:m-1:original", blobOf("hello"), "original", { now: T0 });
    expect(await textOf(await getCachedBlob("obs:m-1:original", T0))).toBe("hello");
    expect(await getCachedBlob("obs:missing:original", T0)).toBeUndefined();
    expect(fakeCaches.buckets.has(MEDIA_CACHE_NAME)).toBe(true);

    await clearMediaCache();
    expect(fakeCaches.buckets.has(MEDIA_CACHE_NAME)).toBe(false);
    expect(await getCachedBlob("obs:m-1:original", T0)).toBeUndefined();
  });

  it("getOrLoadBlob loads once, then serves from cache", async () => {
    const loader = vi.fn(async () => blobOf("body"));
    const first = await getOrLoadBlob("obs:m-2:original", "original", loader);
    const second = await getOrLoadBlob("obs:m-2:original", "original", loader);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(await first.text()).toBe("body");
    expect(await second.text()).toBe("body");
  });

  it("videos expire after 30 days; other kinds do not", async () => {
    await putCachedBlob("obs:v-1:original", blobOf("video", "video/mp4"), "video", { now: T0 });
    await putCachedBlob("obs:i-1:original", blobOf("image"), "original", { now: T0 });
    const before = T0 + VIDEO_CACHE_TTL_MS - 1;
    const after = T0 + VIDEO_CACHE_TTL_MS;
    expect(await getCachedBlob("obs:v-1:original", before)).toBeDefined();
    expect(await getCachedBlob("obs:v-1:original", after)).toBeUndefined();
    expect(await getCachedBlob("obs:i-1:original", after)).toBeDefined();
  });

  it("evictMediaCache applies LRU with thumbnail priority under a cap", async () => {
    const big = "x".repeat(100);
    await putCachedBlob("thumb", blobOf(big), "thumbnail", { now: T0 });
    await putCachedBlob("orig-old", blobOf(big), "original", { now: T0 + 1000 });
    await putCachedBlob("orig-new", blobOf(big), "original", { now: T0 + 2000 });
    const deleted = await evictMediaCache(T0 + 3000, 200);
    expect(deleted).toEqual(["orig-old"]);
    expect(await getCachedBlob("thumb", T0 + 3000)).toBeDefined();
    expect(await getCachedBlob("orig-old", T0 + 3000)).toBeUndefined();
    expect(await getCachedBlob("orig-new", T0 + 3000)).toBeDefined();
  });

  it("put triggers eviction against the estimate() quota cap", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: { storage: { estimate: async () => ({ quota: 400 }) } },
      configurable: true,
    });
    try {
      const big = "x".repeat(100); // cap = 200 bytes
      await putCachedBlob("a", blobOf(big), "original", { now: T0 });
      await putCachedBlob("b", blobOf(big), "original", { now: T0 + 1000 });
      await putCachedBlob("c", blobOf(big), "original", { now: T0 + 2000 });
      expect(await getCachedBlob("a", T0 + 3000)).toBeUndefined();
      expect(await getCachedBlob("b", T0 + 3000)).toBeDefined();
      expect(await getCachedBlob("c", T0 + 3000)).toBeDefined();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "navigator", descriptor);
    }
  });

  it("cacheRemoteUrl fetches once, dedupes, and fails soft", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(blobOf("sticker"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const key = stickerCacheKey("https://example.com/s.png?v=1");
    const [r1, r2] = await Promise.all([
      cacheRemoteUrl(key, "https://example.com/s.png?v=1", "sticker"),
      cacheRemoteUrl(key, "https://example.com/s.png?v=1", "sticker"),
    ]);
    expect([r1, r2]).toEqual([true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Second display is a cache hit: no fetch at all.
    expect(await cacheRemoteUrl(key, "https://example.com/s.png?v=2", "sticker"))
      .toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("CORS"); }));
    expect(await cacheRemoteUrl("sticker:https://example.com/x.png",
      "https://example.com/x.png", "sticker")).toBe(false);
  });
});

describe("IndexedDB mediaMeta", () => {
  it("stores metadata in mediaMeta when the store exists, clear empties it", async () => {
    const fake = fakeIndexedDb(true);
    (globalThis as Record<string, unknown>).indexedDB = fake.indexedDB;
    await clearMediaCache(); // re-probe with the fake installed

    await putCachedBlob("obs:m-3:original", blobOf("meta"), "original", { now: T0 });
    expect(fake.records.get("obs:m-3:original")).toMatchObject({
      kind: "original", size: 4, lastAccessAt: T0,
    });
    expect(await textOf(await getCachedBlob("obs:m-3:original", T0))).toBe("meta");

    await clearMediaCache();
    expect(fake.records.size).toBe(0);
    expect(fakeCaches.buckets.has(MEDIA_CACHE_NAME)).toBe(false);
  });

  it("falls back to memory metadata when the store is missing, without throwing", async () => {
    const fake = fakeIndexedDb(false);
    (globalThis as Record<string, unknown>).indexedDB = fake.indexedDB;
    await clearMediaCache();

    await putCachedBlob("obs:m-4:original", blobOf("mem"), "original", { now: T0 });
    expect(fake.records.size).toBe(0);
    expect(await textOf(await getCachedBlob("obs:m-4:original", T0))).toBe("mem");
    await expect(clearMediaCache()).resolves.toBeUndefined();
  });

  it("works with no Cache Storage and no IndexedDB at all", async () => {
    delete (globalThis as Record<string, unknown>).caches;
    await clearMediaCache();
    await putCachedBlob("k", blobOf("ram"), "original", { now: T0 });
    expect(await textOf(await getCachedBlob("k", T0))).toBe("ram");
    await clearMediaCache();
    expect(await getCachedBlob("k", T0)).toBeUndefined();
  });
});
