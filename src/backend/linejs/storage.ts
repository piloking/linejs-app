// Persistent storage for linejs (BaseStorage): IndexedDB first, falling
// back to localStorage, then to an in-memory map (private mode / SSR-ish
// environments where both are unavailable).
//
// Values are JSON-serialized so the string | number | boolean | object
// union of linejs' Storage["Value"] round-trips. Keys are stored verbatim
// in IndexedDB; in localStorage they are namespaced with a prefix so
// clear() only removes our own entries.
//
// This holds the auth/refresh tokens, certs and E2EE keys linejs persists,
// plus our own "authToken" entry. Nothing here logs values.

import { BaseStorage, type Storage } from "@evex-dev/linejs/storage";

const DB_NAME = "linejs-app";
const STORE_NAME = "linejs-storage";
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
  get(key: string): Promise<string | undefined>;
  set(key: string, raw: string): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  entries(): Promise<[string, string][]>;
}

class IndexedDbBackend implements KvBackend {
  #dbPromise: Promise<IDBDatabase> | null = null;

  #open(): Promise<IDBDatabase> {
    if (!this.#dbPromise) {
      this.#dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(STORE_NAME);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
        request.onblocked = () => reject(new Error("IndexedDB open blocked"));
      });
      // A failed open must not poison later attempts.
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

  async get(key: string): Promise<string | undefined> {
    const value = await this.#run("readonly", (store) => store.get(key));
    return typeof value === "string" ? value : undefined;
  }

  async set(key: string, raw: string): Promise<void> {
    await this.#run("readwrite", (store) => store.put(raw, key));
  }

  async delete(key: string): Promise<void> {
    await this.#run("readwrite", (store) => store.delete(key));
  }

  async clear(): Promise<void> {
    await this.#run("readwrite", (store) => store.clear());
  }

  async entries(): Promise<[string, string][]> {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const keysRequest = store.getAllKeys();
      const valuesRequest = store.getAll();
      tx.oncomplete = () => {
        const keys = keysRequest.result;
        const values = valuesRequest.result;
        const out: [string, string][] = [];
        keys.forEach((key, index) => {
          if (typeof key === "string" && typeof values[index] === "string") {
            out.push([key, values[index] as string]);
          }
        });
        resolve(out);
      };
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  }
}

class LocalStorageBackend implements KvBackend {
  #storage: globalThis.Storage;
  constructor(storage: globalThis.Storage) {
    this.#storage = storage;
  }
  async get(key: string): Promise<string | undefined> {
    return this.#storage.getItem(LS_PREFIX + key) ?? undefined;
  }
  async set(key: string, raw: string): Promise<void> {
    this.#storage.setItem(LS_PREFIX + key, raw);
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
  async entries(): Promise<[string, string][]> {
    const out: [string, string][] = [];
    for (let i = 0; i < this.#storage.length; i++) {
      const key = this.#storage.key(i);
      if (key?.startsWith(LS_PREFIX)) {
        const value = this.#storage.getItem(key);
        if (value !== null) out.push([key.slice(LS_PREFIX.length), value]);
      }
    }
    return out;
  }
}

class MemoryBackend implements KvBackend {
  #map = new Map<string, string>();
  async get(key: string): Promise<string | undefined> {
    return this.#map.get(key);
  }
  async set(key: string, raw: string): Promise<void> {
    this.#map.set(key, raw);
  }
  async delete(key: string): Promise<void> {
    this.#map.delete(key);
  }
  async clear(): Promise<void> {
    this.#map.clear();
  }
  async entries(): Promise<[string, string][]> {
    return [...this.#map.entries()];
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
    await backend.set(key, serialize(value));
  }

  async get(key: Storage["Key"]): Promise<Value | undefined> {
    const backend = await this.#resolveBackend();
    return deserialize(await backend.get(key));
  }

  async delete(key: Storage["Key"]): Promise<void> {
    const backend = await this.#resolveBackend();
    await backend.delete(key);
  }

  async clear(): Promise<void> {
    const backend = await this.#resolveBackend();
    await backend.clear();
  }

  async migrate(storage: BaseStorage): Promise<void> {
    const backend = await this.#resolveBackend();
    for (const [key, raw] of await backend.entries()) {
      const value = deserialize(raw);
      if (value !== undefined) await storage.set(key, value);
    }
  }
}
