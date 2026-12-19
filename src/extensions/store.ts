import type { InstalledExtension } from "./types";

// Persistence for installed extensions + per-extension key-value storage.
// IndexedDB in the browser; in-memory fallback (tests / no IDB).

export interface ExtensionStore {
  list(): Promise<InstalledExtension[]>;
  get(id: string): Promise<InstalledExtension | undefined>;
  put(record: InstalledExtension): Promise<void>;
  remove(id: string): Promise<void>;
  kvGet(extId: string, key: string): Promise<unknown>;
  kvSet(extId: string, key: string, value: unknown): Promise<void>;
  kvDelete(extId: string, key: string): Promise<void>;
  kvKeys(extId: string): Promise<string[]>;
  kvClear(extId: string): Promise<void>;
}

export class MemoryExtensionStore implements ExtensionStore {
  #records = new Map<string, InstalledExtension>();
  #kv = new Map<string, unknown>();

  async list() { return [...this.#records.values()].sort((a, b) => a.order - b.order); }
  async get(id: string) { return this.#records.get(id); }
  async put(record: InstalledExtension) { this.#records.set(record.id, record); }
  async remove(id: string) { this.#records.delete(id); await this.kvClear(id); }
  async kvGet(extId: string, key: string) { return this.#kv.get(`${extId}\0${key}`); }
  async kvSet(extId: string, key: string, value: unknown) { this.#kv.set(`${extId}\0${key}`, value); }
  async kvDelete(extId: string, key: string) { this.#kv.delete(`${extId}\0${key}`); }
  async kvKeys(extId: string) {
    const prefix = `${extId}\0`;
    return [...this.#kv.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }
  async kvClear(extId: string) {
    for (const key of await this.kvKeys(extId)) this.#kv.delete(`${extId}\0${key}`);
  }
}

const DB_NAME = "linejs-app-extensions";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("extensions")) db.createObjectStore("extensions", { keyPath: "id" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = fn(db.transaction(store, mode).objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IndexedDbExtensionStore implements ExtensionStore {
  #db: Promise<IDBDatabase> | null = null;
  #open() { return (this.#db ??= openDb()); }

  async list() {
    const all = await tx<InstalledExtension[]>(await this.#open(), "extensions", "readonly", (s) => s.getAll() as IDBRequest<InstalledExtension[]>);
    return all.sort((a, b) => a.order - b.order);
  }
  async get(id: string) {
    return tx<InstalledExtension | undefined>(await this.#open(), "extensions", "readonly", (s) => s.get(id) as IDBRequest<InstalledExtension | undefined>);
  }
  async put(record: InstalledExtension) {
    await tx(await this.#open(), "extensions", "readwrite", (s) => s.put(record));
  }
  async remove(id: string) {
    await tx(await this.#open(), "extensions", "readwrite", (s) => s.delete(id));
    await this.kvClear(id);
  }
  async kvGet(extId: string, key: string) {
    return tx(await this.#open(), "kv", "readonly", (s) => s.get(`${extId}\0${key}`));
  }
  async kvSet(extId: string, key: string, value: unknown) {
    await tx(await this.#open(), "kv", "readwrite", (s) => s.put(value, `${extId}\0${key}`));
  }
  async kvDelete(extId: string, key: string) {
    await tx(await this.#open(), "kv", "readwrite", (s) => s.delete(`${extId}\0${key}`));
  }
  async kvKeys(extId: string) {
    const prefix = `${extId}\0`;
    const keys = await tx<IDBValidKey[]>(await this.#open(), "kv", "readonly", (s) =>
      s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
    return keys.map((k) => String(k).slice(prefix.length));
  }
  async kvClear(extId: string) {
    const db = await this.#open();
    for (const key of await this.kvKeys(extId)) {
      await tx(db, "kv", "readwrite", (s) => s.delete(`${extId}\0${key}`));
    }
  }
}

export function createExtensionStore(): ExtensionStore {
  try {
    if (typeof indexedDB !== "undefined") return new IndexedDbExtensionStore();
  } catch { /* fall through */ }
  return new MemoryExtensionStore();
}
