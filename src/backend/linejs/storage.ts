// Persistent storage for linejs (BaseStorage): IndexedDB first, falling
// back to localStorage, then to an in-memory map (private mode / SSR-ish
// environments where both are unavailable).
//
// IndexedDB stores values directly via structured clone (no JSON
// serialization; user direction 2026-12-20, no migration from the old
// JSON-string form — old entries read back as plain strings). Only the
// localStorage fallback JSON-serializes, since it holds strings only.
// Keys are stored verbatim in IndexedDB; in localStorage they are
// namespaced with a prefix so clear() only removes our own entries.
//
// This holds the auth/refresh tokens, certs and E2EE keys linejs persists,
// plus our own "authToken" entry. Nothing here logs values.

import { BaseStorage, type Storage } from "@evex-dev/linejs/storage";
import { KV_STORE, openLinejsDatabase } from "./db";
import type { StorageImportMode } from "./storage-transfer";

// The KV store lives in the shared linejs-app IndexedDB (version 2,
// see db.ts): this store keeps tokens/E2EE keys, the cache stores
// next to it hold rebuildable chat/message data. Storage JSON
// import/export covers this KV store only, never the cache; an
// import that changes the account is detected via meta.accountMid
// mismatch and rebuilds the cache (db.ts bootstrapState).
const STORE_NAME = KV_STORE;
const LS_PREFIX = "linejs-app:linejs:";

type Value = Storage["Value"];

function serialize(value: Value): string {
  return JSON.stringify(value ?? null);
}

function deserialize(raw: string | undefined | null): Value | undefined {
  if (raw === undefined || raw === null) return undefined;
  try {
    return JSON.parse(raw) as Value;
  } catch {
    // Tolerate plain strings written by other tools.
    return raw;
  }
}

interface KvBackend {
  get(key: string): Promise<Value | undefined>;
  set(key: string, value: Value): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  entries(): Promise<[string, Value][]>;
  /** replace: drop everything first. merge: overwrite same keys only. */
  importEntries(entries: [string, Value][], mode: StorageImportMode): Promise<void>;
}

class IndexedDbBackend implements KvBackend {
  #dbPromise: Promise<IDBDatabase> | null = null;

  #open(): Promise<IDBDatabase> {
    // Shared v2 open: onupgradeneeded adds the cache stores and
    // keeps this KV store (and its tokens/keys) untouched.
    if (!this.#dbPromise) {
      this.#dbPromise = openLinejsDatabase();
      this.#dbPromise.catch(() => {
        this.#dbPromise = null;
      });
    }
    return this.#dbPromise;
  }

  async #run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = fn(tx.objectStore(STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  }

  async get(key: string): Promise<Value | undefined> {
    // Structured clone: the stored value comes back as-is.
    return await this.#run("readonly", (store) => store.get(key)) as Value | undefined;
  }

  async set(key: string, value: Value): Promise<void> {
    await this.#run("readwrite", (store) => store.put(value, key));
  }

  async delete(key: string): Promise<void> {
    await this.#run("readwrite", (store) => store.delete(key));
  }

  async clear(): Promise<void> {
    await this.#run("readwrite", (store) => store.clear());
  }

  async entries(): Promise<[string, Value][]> {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const keysRequest = store.getAllKeys();
      const valuesRequest = store.getAll();
      tx.oncomplete = () => {
        const keys = keysRequest.result;
        const values = valuesRequest.result;
        const out: [string, Value][] = [];
        keys.forEach((key, index) => {
          if (typeof key === "string" && values[index] !== undefined) {
            out.push([key, values[index] as Value]);
          }
        });
        resolve(out);
      };
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  }

  async importEntries(entries: [string, Value][], mode: StorageImportMode): Promise<void> {
    const db = await this.#open();
    // One transaction: replace (clear + puts) is atomic.
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (mode === "replace") store.clear();
      for (const [key, value] of entries) store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }
}

class LocalStorageBackend implements KvBackend {
  #storage: globalThis.Storage;
  constructor(storage: globalThis.Storage) {
    this.#storage = storage;
  }
  async get(key: string): Promise<Value | undefined> {
    return deserialize(this.#storage.getItem(LS_PREFIX + key));
  }
  async set(key: string, value: Value): Promise<void> {
    this.#storage.setItem(LS_PREFIX + key, serialize(value));
  }
  async delete(key: string): Promise<void> {
    this.#storage.removeItem(LS_PREFIX + key);
  }
  async clear(): Promise<void> {
    const keys: string[] = [];
    for (let i = 0; i < this.#storage.length; i++) {
      const key = this.#storage.key(i);
      if (key?.startsWith(LS_PREFIX)) keys.push(key);
    }
    for (const key of keys) this.#storage.removeItem(key);
  }
  async entries(): Promise<[string, Value][]> {
    const out: [string, Value][] = [];
    for (let i = 0; i < this.#storage.length; i++) {
      const key = this.#storage.key(i);
      if (key?.startsWith(LS_PREFIX)) {
        const value = deserialize(this.#storage.getItem(key));
        if (value !== undefined) out.push([key.slice(LS_PREFIX.length), value]);
      }
    }
    return out;
  }
  async importEntries(entries: [string, Value][], mode: StorageImportMode): Promise<void> {
    // Snapshot first so a quota error mid-import rolls back instead of
    // leaving a half-replaced storage (which could lose the authToken).
    const before = await this.entries();
    try {
      if (mode === "replace") await this.clear();
      for (const [key, value] of entries) await this.set(key, value);
    } catch (e) {
      await this.clear().catch(() => {});
      for (const [key, value] of before) {
        try { await this.set(key, value); } catch { /* best effort */ }
      }
      throw e;
    }
  }
}

class MemoryBackend implements KvBackend {
  #map = new Map<string, Value>();
  async get(key: string): Promise<Value | undefined> {
    return this.#map.get(key);
  }
  async set(key: string, value: Value): Promise<void> {
    this.#map.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.#map.delete(key);
  }
  async clear(): Promise<void> {
    this.#map.clear();
  }
  async entries(): Promise<[string, Value][]> {
    return [...this.#map.entries()];
  }
  async importEntries(entries: [string, Value][], mode: StorageImportMode): Promise<void> {
    if (mode === "replace") this.#map.clear();
    for (const [key, value] of entries) this.#map.set(key, value);
  }
}

function probeLocalStorage(): globalThis.Storage | null {
  try {
    const storage = globalThis.localStorage;
    const probeKey = `${LS_PREFIX}__probe__`;
    storage.setItem(probeKey, "1");
    storage.removeItem(probeKey);
    return storage;
  } catch {
    return null;
  }
}

/**
 * BaseStorage backed by IndexedDB, falling back to localStorage on first
 * use if IndexedDB is missing or fails (e.g. blocked in some private
 * modes), and to memory if localStorage is also unavailable.
 */
export class BrowserStorage extends BaseStorage {
  #backend: KvBackend | null = null;
  #backendPromise: Promise<KvBackend> | null = null;

  async #resolveBackend(): Promise<KvBackend> {
    if (this.#backend) return this.#backend;
    if (!this.#backendPromise) {
      this.#backendPromise = (async () => {
        if (typeof indexedDB !== "undefined") {
          const idb = new IndexedDbBackend();
          try {
            // Probe with a real read so a broken/blocked DB falls back now,
            // not midway through login.
            await idb.get("__probe__");
            this.#backend = idb;
            return idb;
          } catch {
            // fall through to localStorage
          }
        }
        const local = probeLocalStorage();
        this.#backend = local ? new LocalStorageBackend(local) : new MemoryBackend();
        return this.#backend;
      })();
    }
    return this.#backendPromise;
  }

  /** Which backend ended up in use ("indexeddb" | "localstorage" | "memory"). */
  async backendKind(): Promise<"indexeddb" | "localstorage" | "memory"> {
    const backend = await this.#resolveBackend();
    if (backend instanceof IndexedDbBackend) return "indexeddb";
    if (backend instanceof LocalStorageBackend) return "localstorage";
    return "memory";
  }

  async set(key: Storage["Key"], value: Value): Promise<void> {
    const backend = await this.#resolveBackend();
    await backend.set(key, value);
  }

  async get(key: Storage["Key"]): Promise<Value | undefined> {
    const backend = await this.#resolveBackend();
    return backend.get(key);
  }

  async delete(key: Storage["Key"]): Promise<void> {
    const backend = await this.#resolveBackend();
    await backend.delete(key);
  }

  async clear(): Promise<void> {
    const backend = await this.#resolveBackend();
    await backend.clear();
  }

  /** All entries (export; includes authToken / E2EE keys — see UI warning). */
  async entries(): Promise<Record<string, Value>> {
    const backend = await this.#resolveBackend();
    return Object.fromEntries(await backend.entries());
  }

  /**
   * Import previously exported entries. "replace" drops every existing
   * key first (restore semantics); "merge" overwrites same keys and
   * keeps the rest. Returns the number of imported keys.
   */
  async importEntries(
    entries: Record<string, unknown>,
    mode: StorageImportMode,
  ): Promise<number> {
    const backend = await this.#resolveBackend();
    const list = Object.entries(entries) as [string, Value][];
    await backend.importEntries(list, mode);
    return list.length;
  }

  async migrate(storage: BaseStorage): Promise<void> {
    const backend = await this.#resolveBackend();
    for (const [key, value] of await backend.entries()) {
      if (value !== undefined) await storage.set(key, value);
    }
  }
}
