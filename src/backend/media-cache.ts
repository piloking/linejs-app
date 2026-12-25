// Persistent media cache (DB-CACHE.md 3.3, phase 4).
//
// Bodies live in Cache Storage `linejs-app-media-v1`; metadata (size,
// kind, lastAccessAt, expiresAt) lives in the `mediaMeta` store of the
// shared `linejs-app` IndexedDB (created by the DB layer at version 2;
// this module opens the DB without a version so it never triggers or
// blocks an upgrade itself). When the store does not exist yet or
// IndexedDB is unavailable, metadata falls back to an in-memory map and
// nothing throws: every public function degrades to a cache miss /
// no-op instead of failing the UI. When Cache Storage itself is
// unavailable (insecure context, jsdom), bodies fall back to an
// in-memory map bounded by the same eviction cap.
//
// Keys: stickers use the image URL with the query removed (same scheme
// as the official Chrome extension's cache.js), OBS media uses
// `obs:<messageId>:<thumbnail|original>`, profile pictures use the
// normalized pictureUrl. E2EE media is stored as the already-decrypted
// Blob produced by the existing download path (plaintext policy, same
// as the APK); logout clears everything via clearMediaCache().
//
// Capacity: min(500MB, 50% of navigator.storage.estimate().quota),
// LRU eviction by mediaMeta.lastAccessAt with thumbnails kept longest;
// videos expire 30 days after being stored (APK video_cache_expiration
// equivalent). The eviction decision is the pure planEviction() below.

import { useEffect, useState } from "preact/hooks";
import { appFetch } from "../fetch-router";

export const MEDIA_CACHE_NAME = "linejs-app-media-v1";
export const MEDIA_CACHE_MAX_BYTES = 500 * 1024 * 1024;
export const VIDEO_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const DB_NAME = "linejs-app";
const META_STORE = "mediaMeta";
// Cache Storage keys must be URLs; media keys are encoded under a
// reserved .invalid origin that is never fetched.
const KEY_URL_BASE = "https://linejs-app.invalid/media/";
// lastAccessAt writes are throttled: LRU granularity of a minute is
// plenty and a sticker grid must not issue dozens of IDB writes.
const TOUCH_INTERVAL_MS = 60_000;
// A failed / store-less IDB probe is retried after this long (the DB
// layer may create mediaMeta later in the same session).
const META_PROBE_RETRY_MS = 30_000;

export type MediaCacheKind =
  | "thumbnail"
  | "original"
  | "video"
  | "audio"
  | "file"
  | "sticker"
  | "profile";

export interface MediaMetaRecord {
  key: string;
  kind: MediaCacheKind;
  size: number;
  createdAt: number;
  lastAccessAt: number;
  /** Epoch ms; only set for videos (30 days) unless overridden. */
  expiresAt?: number;
}

// ---- cache keys ----

function stripQueryAndHash(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return url.split(/[?#]/, 1)[0];
  }
}

/** Sticker key: image URL with query (and hash) removed, official-extension style. */
export function stickerCacheKey(imageUrl: string): string {
  return `sticker:${stripQueryAndHash(imageUrl.trim())}`;
}

/** Profile picture key: pictureUrl normalized (query/hash removed). */
export function profileCacheKey(pictureUrl: string): string {
  return `profile:${stripQueryAndHash(pictureUrl.trim())}`;
}

/** OBS media key, thumbnail and original kept apart. */
export function obsMediaKey(
  messageId: string,
  kind: "thumbnail" | "original",
): string {
  return `obs:${messageId}:${kind}`;
}

// ---- capacity / eviction (pure) ----

/** Cap is min(500MB, quota/2); unknown quota means the 500MB ceiling. */
export function mediaCacheCapBytes(quota?: number | null): number {
  if (quota == null || !Number.isFinite(quota) || quota <= 0) {
    return MEDIA_CACHE_MAX_BYTES;
  }
  return Math.min(MEDIA_CACHE_MAX_BYTES, Math.floor(quota / 2));
}

/**
 * Pure eviction plan: which keys to delete.
 * Expired records always go first (even under the cap), then, while
 * the remaining total exceeds capBytes, least-recently-used first with
 * thumbnails evicted only after every non-thumbnail is gone.
 */
export function planEviction(
  records: readonly MediaMetaRecord[],
  capBytes: number,
  now: number,
): string[] {
  const expired = records
    .filter((r) => r.expiresAt != null && r.expiresAt <= now)
    .sort((a, b) => (a.expiresAt ?? 0) - (b.expiresAt ?? 0) || compareKey(a, b));
  const expiredKeys = new Set(expired.map((r) => r.key));
  const alive = records.filter((r) => !expiredKeys.has(r.key));
  let total = alive.reduce((sum, r) => sum + Math.max(0, r.size), 0);
  if (total <= capBytes) return expired.map((r) => r.key);

  const victims = [...alive].sort((a, b) => {
    const thumbA = a.kind === "thumbnail" ? 1 : 0;
    const thumbB = b.kind === "thumbnail" ? 1 : 0;
    if (thumbA !== thumbB) return thumbA - thumbB;
    if (a.lastAccessAt !== b.lastAccessAt) return a.lastAccessAt - b.lastAccessAt;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return compareKey(a, b);
  });
  const plan = expired.map((r) => r.key);
  for (const victim of victims) {
    if (total <= capBytes) break;
    plan.push(victim.key);
    total -= Math.max(0, victim.size);
  }
  return plan;
}

function compareKey(a: MediaMetaRecord, b: MediaMetaRecord): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

async function currentCapBytes(): Promise<number> {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate?.();
    return mediaCacheCapBytes(estimate?.quota);
  } catch {
    return MEDIA_CACHE_MAX_BYTES;
  }
}

// ---- metadata store (IndexedDB mediaMeta, memory fallback) ----

interface MetaStore {
  get(key: string): Promise<MediaMetaRecord | undefined>;
  getAll(): Promise<MediaMetaRecord[]>;
  put(record: MediaMetaRecord): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

const memoryMeta = new Map<string, MediaMetaRecord>();
const memoryMetaStore: MetaStore = {
  get: async (key) => memoryMeta.get(key),
  getAll: async () => [...memoryMeta.values()],
  put: async (record) => { memoryMeta.set(record.key, record); },
  delete: async (key) => { memoryMeta.delete(key); },
  clear: async () => { memoryMeta.clear(); },
};

function isMetaRecord(value: unknown): value is MediaMetaRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.key === "string"
    && typeof r.kind === "string"
    && typeof r.size === "number"
    && typeof r.createdAt === "number"
    && typeof r.lastAccessAt === "number";
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function idbMetaStore(db: IDBDatabase): MetaStore {
  const store = (mode: IDBTransactionMode) =>
    db.transaction(META_STORE, mode).objectStore(META_STORE);
  return {
    get: async (key) => {
      const value: unknown = await idbRequest(store("readonly").get(key));
      return isMetaRecord(value) ? value : undefined;
    },
    getAll: async () => {
      const values: unknown[] = await idbRequest(store("readonly").getAll());
      return values.filter(isMetaRecord);
    },
    put: async (record) => {
      const objectStore = store("readwrite");
      // Design keyPath is `key`; tolerate an out-of-line-key store too.
      await idbRequest(
        objectStore.keyPath ? objectStore.put(record) : objectStore.put(record, record.key),
      );
    },
    delete: async (key) => { await idbRequest(store("readwrite").delete(key)); },
    clear: async () => { await idbRequest(store("readwrite").clear()); },
  };
}

let metaStoreCache: { store: MetaStore | null; probedAt: number } | null = null;

async function probeMetaStore(): Promise<MetaStore | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    // Opening a not-yet-created DB here would create an empty v1 DB and
    // break the storage layer's own upgrade; if we can list databases
    // and ours is absent, stay in memory until it exists.
    if (typeof indexedDB.databases === "function") {
      const databases = await indexedDB.databases();
      if (!databases.some((d) => d.name === DB_NAME)) return null;
    }
    // No version argument: open whatever version the DB layer made.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB open failed"));
      request.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
    if (!db.objectStoreNames.contains(META_STORE)) {
      db.close();
      return null;
    }
    // Never block a later upgrade by the DB layer.
    db.onversionchange = () => {
      db.close();
      metaStoreCache = null;
    };
    return idbMetaStore(db);
  } catch {
    return null;
  }
}

async function metaStore(): Promise<MetaStore> {
  const now = Date.now();
  if (
    !metaStoreCache
    || (metaStoreCache.store === null
      && now - metaStoreCache.probedAt >= META_PROBE_RETRY_MS)
  ) {
    metaStoreCache = { store: await probeMetaStore(), probedAt: now };
  }
  return metaStoreCache.store ?? memoryMetaStore;
}

// ---- body store (Cache Storage, memory fallback) ----

const memoryBlobs = new Map<string, Blob>();

function keyUrl(key: string): string {
  return KEY_URL_BASE + encodeURIComponent(key);
}

async function openCache(): Promise<Cache | null> {
  try {
    if (typeof caches === "undefined") return null;
    return await caches.open(MEDIA_CACHE_NAME);
  } catch {
    return null;
  }
}

async function blobGet(key: string): Promise<Blob | undefined> {
  const memory = memoryBlobs.get(key);
  if (memory) return memory;
  const cache = await openCache();
  if (!cache) return undefined;
  const response = await cache.match(keyUrl(key));
  return response ? await response.blob() : undefined;
}

async function blobPut(key: string, blob: Blob): Promise<void> {
  const cache = await openCache();
  if (!cache || typeof Response === "undefined") {
    memoryBlobs.set(key, blob);
    return;
  }
  await cache.put(
    keyUrl(key),
    new Response(blob, {
      headers: { "content-type": blob.type || "application/octet-stream" },
    }),
  );
  memoryBlobs.delete(key);
}

async function blobDelete(key: string): Promise<void> {
  memoryBlobs.delete(key);
  const cache = await openCache();
  if (cache) await cache.delete(keyUrl(key));
}

// ---- serialized mutations ----

// Puts/evictions/clears run one at a time so parallel sticker saves
// cannot race the LRU accounting. Reads stay unserialized.
let mutationQueue: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(fn, fn);
  mutationQueue = run.catch(() => {});
  return run;
}

// Bumped by clearMediaCache: a download that started before logout
// must not re-store its (possibly decrypted) body after the clear.
let generation = 0;

async function evictInternal(now: number, capBytes?: number): Promise<string[]> {
  const store = await metaStore();
  const records = await store.getAll();
  const victims = planEviction(records, capBytes ?? await currentCapBytes(), now);
  for (const key of victims) {
    await blobDelete(key).catch(() => {});
    await store.delete(key).catch(() => {});
  }
  return victims;
}

async function putInternal(
  key: string,
  blob: Blob,
  kind: MediaCacheKind,
  options: { now?: number; expiresAt?: number | null },
): Promise<void> {
  const now = options.now ?? Date.now();
  await blobPut(key, blob);
  const store = await metaStore();
  const existing = await store.get(key).catch(() => undefined);
  const record: MediaMetaRecord = {
    key,
    kind,
    size: blob.size,
    createdAt: existing?.createdAt ?? now,
    lastAccessAt: now,
    ...(options.expiresAt !== undefined
      ? options.expiresAt === null ? {} : { expiresAt: options.expiresAt }
      : kind === "video"
        ? { expiresAt: now + VIDEO_CACHE_TTL_MS }
        : {}),
  };
  await store.put(record);
  await evictInternal(now);
}

// ---- public API ----

/** Cached body, or undefined on miss/expiry/any storage failure. */
export async function getCachedBlob(
  key: string,
  now: number = Date.now(),
): Promise<Blob | undefined> {
  try {
    const blob = await blobGet(key);
    const store = await metaStore();
    const meta = await store.get(key).catch(() => undefined);
    if (!blob) {
      if (meta) await serialize(() => store.delete(key)).catch(() => {});
      return undefined;
    }
    if (meta?.expiresAt != null && meta.expiresAt <= now) {
      await deleteCachedBlob(key);
      return undefined;
    }
    if (!meta) {
      // Orphan body (metadata was in memory last session): adopt it
      // into LRU accounting instead of letting it live forever.
      await serialize(() => store.put({
        key, kind: "original", size: blob.size,
        createdAt: now, lastAccessAt: now,
      })).catch(() => {});
    } else if (now - meta.lastAccessAt >= TOUCH_INTERVAL_MS) {
      await serialize(() => store.put({ ...meta, lastAccessAt: now }))
        .catch(() => {});
    }
    return blob;
  } catch {
    return undefined;
  }
}

/**
 * Store a body and run LRU eviction. Videos get a 30-day expiry
 * unless options.expiresAt overrides it (null = no expiry).
 * Never throws; a failed store simply means the next display refetches.
 */
export async function putCachedBlob(
  key: string,
  blob: Blob,
  kind: MediaCacheKind,
  options: { now?: number; expiresAt?: number | null } = {},
): Promise<void> {
  try {
    await serialize(() => putInternal(key, blob, kind, options));
  } catch {
    // Cache is best-effort by design.
  }
}

export async function deleteCachedBlob(key: string): Promise<void> {
  try {
    await serialize(async () => {
      await blobDelete(key);
      await (await metaStore()).delete(key);
    });
  } catch {
    // Best-effort.
  }
}

/** Run expiry + LRU eviction now; returns the deleted keys. */
export async function evictMediaCache(
  now: number = Date.now(),
  capBytes?: number,
): Promise<string[]> {
  try {
    return await serialize(() => evictInternal(now, capBytes));
  } catch {
    return [];
  }
}

/**
 * Cache-first load: hit returns without calling loader; miss loads,
 * stores the resulting Blob as-is (for E2EE this is the decrypted
 * body), and returns it. A clear during loading suppresses the store.
 */
export async function getOrLoadBlob(
  key: string,
  kind: MediaCacheKind,
  loader: () => Promise<Blob>,
): Promise<Blob> {
  const startedIn = generation;
  const hit = await getCachedBlob(key);
  if (hit) return hit;
  const blob = await loader();
  if (startedIn === generation) await putCachedBlob(key, blob, kind);
  return blob;
}

/** Object URL for a cached body only (no load); caller revokes it. */
export async function getCachedObjectUrl(
  key: string,
): Promise<string | undefined> {
  const blob = await getCachedBlob(key);
  // jsdom and some embedded webviews lack createObjectURL; treat the
  // cache as a miss there instead of rejecting into the UI.
  if (!blob || typeof URL.createObjectURL !== "function") return undefined;
  return URL.createObjectURL(blob);
}

/** Cache-first object URL via loader; caller revokes it. */
export async function cachedObjectUrl(
  key: string,
  loader: () => Promise<Blob>,
  kind: MediaCacheKind = "original",
): Promise<string> {
  return URL.createObjectURL(await getOrLoadBlob(key, kind, loader));
}

const remoteInFlight = new Map<string, Promise<boolean>>();

/**
 * Background-save a remote image/media URL under key (sticker and
 * thumbnail display path). Deduped per key, no-referrer like the
 * <img> tags it backs, and silently false when the fetch is blocked
 * (e.g. CORS) — the direct <img> display is unaffected either way.
 */
export function cacheRemoteUrl(
  key: string,
  url: string,
  kind: MediaCacheKind,
): Promise<boolean> {
  const inFlight = remoteInFlight.get(key);
  if (inFlight) return inFlight;
  const startedIn = generation;
  const task = (async (): Promise<boolean> => {
    try {
      if (url.startsWith("blob:")) return false;
      if (await getCachedBlob(key)) return true;
      // Router: cross-origin DTO URLs use GM in the userscript form;
      // local/private DTO hosts stay blocked there (SSRF guard).
      const response = await appFetch(url, { referrerPolicy: "no-referrer" });
      if (!response.ok) return false;
      const blob = await response.blob();
      if (blob.size === 0 || startedIn !== generation) return false;
      await putCachedBlob(key, blob, kind);
      return true;
    } catch {
      return false;
    } finally {
      remoteInFlight.delete(key);
    }
  })();
  remoteInFlight.set(key, task);
  return task;
}

/**
 * Logout: delete the whole Cache Storage bucket and clear mediaMeta
 * (plus both in-memory fallbacks). Never throws.
 */
export async function clearMediaCache(): Promise<void> {
  generation += 1;
  remoteInFlight.clear();
  try {
    await serialize(async () => {
      memoryBlobs.clear();
      memoryMeta.clear();
      try {
        if (typeof caches !== "undefined") {
          await caches.delete(MEDIA_CACHE_NAME);
        }
      } catch {
        // Continue to metadata clearing.
      }
      try {
        await (await metaStore()).clear();
      } catch {
        // Best-effort.
      }
      // Re-probe next time: logout/login may recreate the DB.
      metaStoreCache = null;
    });
  } catch {
    // Best-effort.
  }
}

// ---- UI hook ----

/**
 * Display URL for a remote image backed by the cache: returns an
 * object URL on a cache hit (no network), otherwise fallbackUrl
 * immediately while the body is saved in the background for next time.
 * Pass key=null to disable caching (fallback shown as-is).
 */
export function useCachedImageUrl(
  key: string | null,
  fallbackUrl: string | undefined,
  kind: MediaCacheKind,
): string | undefined {
  const [hit, setHit] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (!key || !fallbackUrl) return;
    let cancelled = false;
    let created: string | undefined;
    void (async () => {
      const objectUrl = await getCachedObjectUrl(key);
      if (cancelled) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }
      if (objectUrl) {
        created = objectUrl;
        setHit({ key, url: objectUrl });
      } else {
        void cacheRemoteUrl(key, fallbackUrl, kind);
      }
    })();
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [key, fallbackUrl, kind]);
  return key && hit?.key === key ? hit.url : fallbackUrl;
}
