// Persistent cache DB (design: line-apk-census/DB-CACHE.md part 3).
//
// One IndexedDB database ("linejs-app", version 2) holds both the
// existing linejs KV store ("linejs-storage": authToken / E2EE keys /
// reqseq, owned by storage.ts) and the rebuildable cache stores below
// (chats / messages / contacts / members / squares / squareChats /
// stickerPackages / mediaMeta / notes / meta). Keeping them in one DB
// makes account-switch wipe and storage import/export a single place;
// export still covers the KV store only, never the cache.
//
// The cache is the single source of truth for unread counts and last
// messages: list* reads it immediately, events apply differentially
// through applyMessageEvent(), and getMessageBoxes runs only for the
// initial bootstrap (no DB / account mismatch / corrupt / schema
// reset). Unread increments are idempotent by message id: a message
// already present in the messages store (bootstrap lastMessage,
// history fetch, event replay, PUSH + sync double delivery) never
// increments unread a second time. That, plus removing the parallel
// relative increments in the old box cache / chats cache / square
// absolute-count fold, is what fixes the transient double-counted
// unread that used to converge a few seconds after an event.
//
// Environment note (not an API fallback): where IndexedDB does not
// exist (jsdom tests, some private modes) the same CacheDb logic runs
// over an in-memory adapter. This is a storage-medium difference only;
// no server API is substituted and no deprecated/other LINE API is
// involved. The memory adapter clones on read/write to mimic
// IndexedDB structured clone, so callers never alias stored records.

import {
  messageSummaryText,
  normalizeTimestampMs,
  updateChatWithMessage,
  type ChatDto,
  type MessageDto,
  type NoteDto,
  type SquareChatDto,
  type SquareDto,
  type StickerPackageDto,
  type UserDto,
} from "../types";

export const DB_NAME = "linejs-app";
export const DB_VERSION = 2;
export const KV_STORE = "linejs-storage";
/** Cache-record schema; mismatch discards the cache only (KV kept). */
export const CACHE_SCHEMA_VERSION = 1;
/** Per-chat message retention (design 3.1: newest 500, oldest pruned). */
export const MESSAGE_RETENTION_PER_CHAT = 500;

export interface CacheStoreDef {
  name: string;
  keyPath: string | string[];
  indexes: { name: string; keyPath: string | string[] }[];
}

/** Cache stores (design 3.1). The KV store is created alongside. */
export const CACHE_STORES: CacheStoreDef[] = [
  { name: "meta", keyPath: "key", indexes: [] },
  {
    name: "chats",
    keyPath: "mid",
    indexes: [{ name: "lastMessageAt", keyPath: "lastMessageAt" }],
  },
  {
    name: "messages",
    keyPath: ["chatMid", "id"],
    indexes: [
      { name: "chatMid_createdAt_id", keyPath: ["chatMid", "createdAt", "id"] },
    ],
  },
  {
    name: "contacts",
    keyPath: "mid",
    indexes: [{ name: "displayName", keyPath: "displayName" }],
  },
  {
    name: "members",
    keyPath: ["chatMid", "mid"],
    indexes: [{ name: "chatMid", keyPath: "chatMid" }],
  },
  { name: "squares", keyPath: "mid", indexes: [] },
  {
    name: "squareChats",
    keyPath: "mid",
    indexes: [
      { name: "squareMid", keyPath: "squareMid" },
      { name: "lastMessageAt", keyPath: "lastMessageAt" },
    ],
  },
  {
    name: "stickerPackages",
    keyPath: "packageId",
    indexes: [{ name: "orderNum", keyPath: "orderNum" }],
  },
  {
    name: "mediaMeta",
    keyPath: "key",
    indexes: [{ name: "lastAccessAt", keyPath: "lastAccessAt" }],
  },
  {
    name: "notes",
    keyPath: ["scopeKey", "postId"],
    indexes: [{ name: "scopeKey", keyPath: "scopeKey" }],
  },
];

export const CACHE_STORE_NAMES = CACHE_STORES.map((s) => s.name);

// ------------------------------------------------------------- records ---

export interface MetaRecord {
  key: string;
  value: unknown;
}

export interface DeliveredMessageId {
  /** Epoch ms as a decimal string (thrift Int64, may exceed 2^53). */
  deliveredTime: string;
  messageId: string;
}

export interface ChatRecord extends ChatDto {
  lastDeliveredMessageId?: DeliveredMessageId;
  lastReadMessageId?: string;
  inputText?: string;
  /** Last differential write (event / bootstrap). */
  updatedAt: number;
  /** Last single-chat detail fetch (pin/mute/name/picture/memberCount). */
  detailFetchedAt?: number;
  /** History fetch returned a short page: DB holds the full history. */
  historyComplete?: boolean;
}

export interface MessageRecord {
  chatMid: string;
  id: string;
  createdAt: number;
  /** Decrypted DTO (E2EE plaintext, design 3.1). */
  dto: MessageDto;
  /**
   * Raw thrift Message in structured-cloneable form: BigInt values
   * stringified via serializeRaw(), chunks kept as Uint8Array.
   * Needed for debug.raw, E2EE media re-download and forwarding.
   */
  raw?: unknown;
}

export interface ContactRecord extends UserDto {
  updatedAt: number;
}

export interface MemberRecord {
  chatMid: string;
  mid: string;
  updatedAt: number;
  /**
   * Invited but not yet joined (Talk group invitee). Invitees are
   * not members: getMembers() excludes them, memberCount must not
   * count them. Cleared when the invitation is accepted.
   */
  invited?: boolean;
}

export interface SquareRecord extends SquareDto {
  updatedAt: number;
  iconBackfillAttempted?: boolean;
}

export interface SquareChatRecord extends SquareChatDto {
  memberCount?: number;
  /** Per-chat sync cursor (APK square_chat.last_sync_token). */
  lastSyncToken?: string;
  /** Own read-up message id (APK square_chat.read_up). */
  readUp?: string;
  updatedAt: number;
  iconBackfillAttempted?: boolean;
  historyComplete?: boolean;
  /** fetchSquareChatEvents anchor for the next older page. */
  historyAnchor?: string;
}

export interface StickerPackageRecord extends StickerPackageDto {
  orderNum: number;
  updatedAt: number;
}

export interface MediaMetaRecord {
  key: string;
  size?: number;
  kind?: string;
  expiresAt?: number;
  lastAccessAt: number;
}

export interface NoteRecord {
  scopeKey: string;
  postId: string;
  dto: NoteDto;
  updatedAt: number;
}

// ------------------------------------------------------- raw (de)coding ---

const BIGINT_MARKER = "$bigint";

/**
 * Make a raw thrift struct structured-cloneable: BigInt -> marker
 * object with the decimal string, Uint8Array (E2EE chunks) kept as
 * is. Everything else is copied recursively.
 */
export function serializeRaw(value: unknown): unknown {
  if (typeof value === "bigint") return { [BIGINT_MARKER]: value.toString() };
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(serializeRaw);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = serializeRaw(v);
    }
    return out;
  }
  return value;
}

/** Inverse of serializeRaw(). */
export function deserializeRaw(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deserializeRaw);
  if (value && typeof value === "object" && !(value instanceof Uint8Array)) {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1 && keys[0] === BIGINT_MARKER && typeof obj[BIGINT_MARKER] === "string") {
      try {
        return BigInt(obj[BIGINT_MARKER] as string);
      } catch {
        return obj[BIGINT_MARKER];
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = deserializeRaw(v);
    return out;
  }
  return value;
}

function cloneValue<T>(value: T): T {
  if (value instanceof Uint8Array) return new Uint8Array(value) as T;
  if (Array.isArray(value)) return value.map(cloneValue) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = cloneValue(v);
    }
    return out as T;
  }
  return value;
}

// ------------------------------------------------------------ adapters ---

type StoreKey = string | string[];

interface StoreAdapter {
  readonly kind: "indexeddb" | "memory";
  get<T>(store: string, key: StoreKey): Promise<T | undefined>;
  put(store: string, record: unknown): Promise<void>;
  delete(store: string, key: StoreKey): Promise<void>;
  all<T>(store: string): Promise<T[]>;
  /**
   * Index lookup: exact key, or compound-index prefix (e.g.
   * messages by [chatMid, createdAt, id] with prefix [chatMid]).
   */
  indexGetAll<T>(
    store: string,
    index: string,
    query: { equals: string } | { prefix: string[] },
  ): Promise<T[]>;
  clear(store: string): Promise<void>;
}

function keyOf(def: CacheStoreDef, record: Record<string, unknown>): StoreKey {
  if (Array.isArray(def.keyPath)) {
    return def.keyPath.map((field) => String(record[field] ?? ""));
  }
  return String(record[def.keyPath] ?? "");
}

function keyString(key: StoreKey): string {
  return Array.isArray(key) ? key.join("\u0000") : key;
}

/** In-memory adapter for IDB-less environments (see header note). */
export class MemoryStoreAdapter implements StoreAdapter {
  readonly kind = "memory" as const;
  #stores = new Map<string, Map<string, unknown>>(
    CACHE_STORES.map((def) => [def.name, new Map()]),
  );

  #store(name: string): Map<string, unknown> {
    let store = this.#stores.get(name);
    if (!store) {
      store = new Map();
      this.#stores.set(name, store);
    }
    return store;
  }

  async get<T>(store: string, key: StoreKey): Promise<T | undefined> {
    const value = this.#store(store).get(keyString(key));
    return value === undefined ? undefined : cloneValue(value as T);
  }

  async put(store: string, record: unknown): Promise<void> {
    const def = CACHE_STORES.find((s) => s.name === store);
    if (!def) throw new Error(`unknown cache store: ${store}`);
    const key = keyOf(def, record as Record<string, unknown>);
    this.#store(store).set(keyString(key), cloneValue(record));
  }

  async delete(store: string, key: StoreKey): Promise<void> {
    this.#store(store).delete(keyString(key));
  }

  async all<T>(store: string): Promise<T[]> {
    return [...this.#store(store).values()].map((v) => cloneValue(v as T));
  }

  async indexGetAll<T>(
    store: string,
    index: string,
    query: { equals: string } | { prefix: string[] },
  ): Promise<T[]> {
    const def = CACHE_STORES.find((s) => s.name === store);
    const indexDef = def?.indexes.find((i) => i.name === index);
    if (!indexDef) return this.all<T>(store);
    const fields = Array.isArray(indexDef.keyPath)
      ? indexDef.keyPath
      : [indexDef.keyPath];
    return [...this.#store(store).values()]
      .filter((record) => {
        const obj = record as Record<string, unknown>;
        if ("equals" in query) return String(obj[fields[0]] ?? "") === query.equals;
        return query.prefix.every(
          (part, i) => String(obj[fields[i]] ?? "") === part,
        );
      })
      .map((v) => cloneValue(v as T));
  }

  async clear(store: string): Promise<void> {
    this.#store(store).clear();
  }

  /** Store names present (test introspection). */
  storeNames(): string[] {
    return [...this.#stores.keys()];
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * Open the shared linejs-app DB at version 2. onupgradeneeded only
 * adds missing stores (KV store from v1 is kept untouched), so a v1
 * database upgrades in place with its tokens/keys intact.
 */
export function openLinejsDatabase(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(KV_STORE)) {
          db.createObjectStore(KV_STORE);
        }
        const tx = request.transaction;
        for (const def of CACHE_STORES) {
          let store: IDBObjectStore;
          if (!db.objectStoreNames.contains(def.name)) {
            store = db.createObjectStore(def.name, { keyPath: def.keyPath });
          } else if (tx) {
            store = tx.objectStore(def.name);
          } else {
            continue;
          }
          for (const index of def.indexes) {
            if (!store.indexNames.contains(index.name)) {
              store.createIndex(index.name, index.keyPath);
            }
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB open failed"));
      request.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
    // A failed open must not poison later attempts.
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

class IdbStoreAdapter implements StoreAdapter {
  readonly kind = "indexeddb" as const;

  async #run<T>(
    store: string,
    mode: IDBTransactionMode,
    fn: (objectStore: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await openLinejsDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = fn(tx.objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
      tx.onerror = () =>
        reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  }

  async get<T>(store: string, key: StoreKey): Promise<T | undefined> {
    return (await this.#run(store, "readonly", (s) => s.get(key))) as
      | T
      | undefined;
  }

  async put(store: string, record: unknown): Promise<void> {
    await this.#run(store, "readwrite", (s) => s.put(record));
  }

  async delete(store: string, key: StoreKey): Promise<void> {
    await this.#run(store, "readwrite", (s) => s.delete(key));
  }

  async all<T>(store: string): Promise<T[]> {
    return (await this.#run(store, "readonly", (s) => s.getAll())) as T[];
  }

  async indexGetAll<T>(
    store: string,
    index: string,
    query: { equals: string } | { prefix: string[] },
  ): Promise<T[]> {
    const db = await openLinejsDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const idx = tx.objectStore(store).index(index);
      const key =
        "equals" in query
          ? query.equals
          : IDBKeyRange.bound(query.prefix, [...query.prefix, Infinity]);
      const request = idx.getAll(key);
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () =>
        reject(request.error ?? new Error("IndexedDB request failed"));
      tx.onerror = () =>
        reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  }

  async clear(store: string): Promise<void> {
    await this.#run(store, "readwrite", (s) => s.clear());
  }
}

// ----------------------------------------------------------------- db ---

export type BootstrapReason =
  | "no-account"
  | "account-mismatch"
  | "not-bootstrapped"
  | "corrupt";

export interface BootstrapState {
  needsBootstrap: boolean;
  reason?: BootstrapReason;
}

export interface ApplyMessageResult {
  /** False when the message was already stored (idempotent replay). */
  inserted: boolean;
  unreadCount: number;
}

export class CacheDb {
  #adapter: StoreAdapter;
  /** Serializes read-modify-write mutations (unread idempotency). */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(adapter: StoreAdapter) {
    this.#adapter = adapter;
  }

  get kind(): "indexeddb" | "memory" {
    return this.#adapter.kind;
  }

  /**
   * Open the cache DB. IndexedDB when available; the in-memory
   * adapter otherwise (environment difference, see header note).
   * A schemaVersion mismatch discards the cache stores only; the KV
   * store (tokens/E2EE keys) is never touched here.
   */
  static async open(): Promise<CacheDb> {
    let db: CacheDb;
    if (typeof indexedDB !== "undefined") {
      db = new CacheDb(new IdbStoreAdapter());
      try {
        await db.#adapter.get("meta", "__probe__");
      } catch {
        db = new CacheDb(new MemoryStoreAdapter());
      }
    } else {
      db = new CacheDb(new MemoryStoreAdapter());
    }
    await db.initSchema();
    return db;
  }

  /** Memory-backed instance (tests; same logic, no IDB needed). */
  static memory(): CacheDb {
    return new CacheDb(new MemoryStoreAdapter());
  }

  storeNames(): string[] {
    return this.#adapter instanceof MemoryStoreAdapter
      ? this.#adapter.storeNames()
      : [...CACHE_STORE_NAMES];
  }

  #enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  /**
   * schemaVersion gate: a stored version different from the current
   * one (or cache data with no version at all) means the cache
   * records may not match this code's shape, so discard the cache
   * and rebuild. The KV store is a different store and is kept.
   */
  async initSchema(): Promise<{ schemaReset: boolean }> {
    const stored = await this.getMeta<number>("schemaVersion");
    if (stored === CACHE_SCHEMA_VERSION) return { schemaReset: false };
    const hasData =
      stored !== undefined ||
      (await this.getMeta<string>("accountMid")) !== undefined ||
      (await this.#adapter.all("chats")).length > 0;
    if (hasData) await this.clearCacheStores();
    await this.setMeta("schemaVersion", CACHE_SCHEMA_VERSION);
    return { schemaReset: hasData };
  }

  /** Clear every cache store (meta included). KV store untouched. */
  async clearCacheStores(): Promise<void> {
    await this.#enqueue(async () => {
      for (const name of CACHE_STORE_NAMES) await this.#adapter.clear(name);
    });
  }

  /** Logout / rebuild wipe: cache gone, schemaVersion re-stamped. */
  async clearCache(): Promise<void> {
    await this.clearCacheStores();
    await this.setMeta("schemaVersion", CACHE_SCHEMA_VERSION);
  }

  // -------------------------------------------------------------- meta ---

  async getMeta<T>(key: string): Promise<T | undefined> {
    const record = await this.#adapter.get<MetaRecord>("meta", key);
    return record?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.#adapter.put("meta", { key, value } satisfies MetaRecord);
  }

  async deleteMeta(key: string): Promise<void> {
    await this.#adapter.delete("meta", key);
  }

  /**
   * "No DB" test for the initial bootstrap (design 3.2): the only
   * state in which getMessageBoxes may run. Anything else is served
   * from the DB and updated by events / differential sync only.
   */
  async bootstrapState(accountMid: string): Promise<BootstrapState> {
    const storedMid = await this.getMeta<unknown>("accountMid");
    const bootstrappedAt = await this.getMeta<unknown>("bootstrappedAt");
    if (storedMid === undefined && bootstrappedAt === undefined) {
      return { needsBootstrap: true, reason: "no-account" };
    }
    if (typeof storedMid !== "string" || !storedMid) {
      return { needsBootstrap: true, reason: "corrupt" };
    }
    if (storedMid !== accountMid) {
      return { needsBootstrap: true, reason: "account-mismatch" };
    }
    if (bootstrappedAt === undefined) {
      return { needsBootstrap: true, reason: "not-bootstrapped" };
    }
    if (typeof bootstrappedAt !== "number" || !(bootstrappedAt > 0)) {
      return { needsBootstrap: true, reason: "corrupt" };
    }
    return { needsBootstrap: false };
  }

  // ------------------------------------------------------------- chats ---

  async putChat(record: ChatRecord): Promise<void> {
    await this.#adapter.put("chats", record);
  }

  async getChat(mid: string): Promise<ChatRecord | undefined> {
    return this.#adapter.get<ChatRecord>("chats", mid);
  }

  async allChats(): Promise<ChatRecord[]> {
    return this.#adapter.all<ChatRecord>("chats");
  }

  async deleteChat(mid: string): Promise<void> {
    await this.#adapter.delete("chats", mid);
  }

  /**
   * Delete a chat record and its member/invitee rows (left / kicked /
   * invitation rejected or cancelled for self). Messages are kept:
   * rejoining the chat restores the local history.
   */
  async deleteChatAndMembers(mid: string): Promise<void> {
    await this.#enqueue(async () => {
      await this.#adapter.delete("chats", mid);
      for (const record of await this.#memberRecords(mid)) {
        await this.#adapter.delete("members", [mid, record.mid]);
      }
    });
  }

  /** Patch one chat record in place (serialized with other writes). */
  async updateChat(
    mid: string,
    patch: (chat: ChatRecord) => ChatRecord | undefined,
  ): Promise<ChatRecord | undefined> {
    return this.#enqueue(async () => {
      const current = await this.getChat(mid);
      if (!current) return undefined;
      const next = patch(current);
      if (next) await this.putChat(next);
      return next ?? current;
    });
  }

  // ---------------------------------------------------------- contacts ---

  async putContact(record: ContactRecord): Promise<void> {
    await this.#adapter.put("contacts", record);
  }

  async putContacts(records: ContactRecord[]): Promise<void> {
    for (const record of records) await this.putContact(record);
  }

  async getContact(mid: string): Promise<ContactRecord | undefined> {
    return this.#adapter.get<ContactRecord>("contacts", mid);
  }

  async allContacts(): Promise<ContactRecord[]> {
    return this.#adapter.all<ContactRecord>("contacts");
  }

  // ----------------------------------------------------------- members ---

  async #memberRecords(chatMid: string): Promise<MemberRecord[]> {
    return this.#adapter.indexGetAll<MemberRecord>("members", "chatMid", {
      equals: chatMid,
    });
  }

  /**
   * Replace the member list of one chat (bootstrap / detail fetch).
   * Invitee rows are preserved (they are synced separately by
   * putInvitees); a mid that appears in `mids` becomes a member.
   */
  async putMembers(chatMid: string, mids: string[]): Promise<void> {
    await this.#enqueue(async () => {
      const keep = new Set(mids);
      for (const record of await this.#memberRecords(chatMid)) {
        if (!record.invited && !keep.has(record.mid)) {
          await this.#adapter.delete("members", [chatMid, record.mid]);
        }
      }
      const now = Date.now();
      for (const mid of mids) {
        await this.#adapter.put("members", {
          chatMid,
          mid,
          updatedAt: now,
        } satisfies MemberRecord);
      }
    });
  }

  /** Replace the invitee list of one chat (detail fetch withInvitees). */
  async putInvitees(chatMid: string, mids: string[]): Promise<void> {
    await this.#enqueue(async () => {
      const keep = new Set(mids);
      const records = await this.#memberRecords(chatMid);
      const memberMids = new Set(
        records.filter((r) => !r.invited).map((r) => r.mid),
      );
      for (const record of records) {
        if (record.invited && !keep.has(record.mid)) {
          await this.#adapter.delete("members", [chatMid, record.mid]);
        }
      }
      const now = Date.now();
      for (const mid of mids) {
        if (memberMids.has(mid)) continue;
        await this.#adapter.put("members", {
          chatMid,
          mid,
          updatedAt: now,
          invited: true,
        } satisfies MemberRecord);
      }
    });
  }

  /** Add (or promote an invitee to) a member. */
  async addMember(chatMid: string, mid: string): Promise<void> {
    await this.#adapter.put("members", {
      chatMid,
      mid,
      updatedAt: Date.now(),
    } satisfies MemberRecord);
  }

  /** Record invitees without counting them as members. */
  async addInvitees(chatMid: string, mids: string[]): Promise<void> {
    const now = Date.now();
    for (const mid of mids) {
      const existing = await this.#adapter.get<MemberRecord>("members", [
        chatMid,
        mid,
      ]);
      if (existing && !existing.invited) continue;
      await this.#adapter.put("members", {
        chatMid,
        mid,
        updatedAt: now,
        invited: true,
      } satisfies MemberRecord);
    }
  }

  async removeMember(chatMid: string, mid: string): Promise<void> {
    await this.#adapter.delete("members", [chatMid, mid]);
  }

  /** Remove members/invitees in bulk (cancel / kick operations). */
  async removeMembers(chatMid: string, mids: string[]): Promise<void> {
    for (const mid of mids) await this.removeMember(chatMid, mid);
  }

  /** Member mids of one chat; invitees excluded unless asked. */
  async getMembers(
    chatMid: string,
    options?: { includeInvited?: boolean },
  ): Promise<string[]> {
    const all = await this.#memberRecords(chatMid);
    return all
      .filter((m) => options?.includeInvited || !m.invited)
      .map((m) => m.mid);
  }

  /** Invitee mids of one chat (invited, not yet joined). */
  async getInvitees(chatMid: string): Promise<string[]> {
    const all = await this.#memberRecords(chatMid);
    return all.filter((m) => m.invited).map((m) => m.mid);
  }

  async hasMember(
    chatMid: string,
    mid: string,
    options?: { includeInvited?: boolean },
  ): Promise<boolean> {
    const record = await this.#adapter.get<MemberRecord>("members", [
      chatMid,
      mid,
    ]);
    if (!record) return false;
    return Boolean(options?.includeInvited || !record.invited);
  }

  // ---------------------------------------------------- squares / chats ---

  async putSquare(record: SquareRecord): Promise<void> {
    await this.#adapter.put("squares", record);
  }

  async getSquare(mid: string): Promise<SquareRecord | undefined> {
    return this.#adapter.get<SquareRecord>("squares", mid);
  }

  async allSquares(): Promise<SquareRecord[]> {
    return this.#adapter.all<SquareRecord>("squares");
  }

  async deleteSquare(mid: string): Promise<void> {
    await this.#adapter.delete("squares", mid);
  }

  async putSquareChat(record: SquareChatRecord): Promise<void> {
    await this.#adapter.put("squareChats", record);
  }

  async getSquareChat(mid: string): Promise<SquareChatRecord | undefined> {
    return this.#adapter.get<SquareChatRecord>("squareChats", mid);
  }

  async allSquareChats(): Promise<SquareChatRecord[]> {
    return this.#adapter.all<SquareChatRecord>("squareChats");
  }

  async deleteSquareChat(mid: string): Promise<void> {
    await this.#adapter.delete("squareChats", mid);
  }

  async updateSquareChat(
    mid: string,
    patch: (chat: SquareChatRecord) => SquareChatRecord | undefined,
  ): Promise<SquareChatRecord | undefined> {
    return this.#enqueue(async () => {
      const current = await this.getSquareChat(mid);
      if (!current) return undefined;
      const next = patch(current);
      if (next) await this.putSquareChat(next);
      return next ?? current;
    });
  }

  // ------------------------------------------- sticker / media / notes ---

  async putStickerPackages(records: StickerPackageRecord[]): Promise<void> {
    await this.#adapter.clear("stickerPackages");
    for (const record of records) {
      await this.#adapter.put("stickerPackages", record);
    }
  }

  async allStickerPackages(): Promise<StickerPackageRecord[]> {
    const all = await this.#adapter.all<StickerPackageRecord>("stickerPackages");
    return all.sort((a, b) => a.orderNum - b.orderNum);
  }

  async putMediaMeta(record: MediaMetaRecord): Promise<void> {
    await this.#adapter.put("mediaMeta", record);
  }

  async allMediaMeta(): Promise<MediaMetaRecord[]> {
    return this.#adapter.all<MediaMetaRecord>("mediaMeta");
  }

  async putNotes(scopeKey: string, dtos: NoteDto[]): Promise<void> {
    const now = Date.now();
    for (const dto of dtos) {
      await this.#adapter.put("notes", {
        scopeKey,
        postId: dto.postId,
        dto,
        updatedAt: now,
      } satisfies NoteRecord);
    }
  }

  async getNotes(scopeKey: string): Promise<NoteRecord[]> {
    const all = await this.#adapter.indexGetAll<NoteRecord>(
      "notes",
      "scopeKey",
      { equals: scopeKey },
    );
    return all.sort((a, b) => b.dto.updatedAt - a.dto.updatedAt);
  }

  // ---------------------------------------------------------- messages ---

  async getMessage(
    chatMid: string,
    id: string,
  ): Promise<MessageRecord | undefined> {
    return this.#adapter.get<MessageRecord>("messages", [chatMid, id]);
  }

  async hasMessage(chatMid: string, id: string): Promise<boolean> {
    return (await this.getMessage(chatMid, id)) !== undefined;
  }

  /**
   * Store messages without touching unread (history fetch, bootstrap
   * lastMessage, own sends). Existing records are refreshed (DTO/raw)
   * so a later decryption success or reaction state wins.
   */
  async putMessages(
    entries: { dto: MessageDto; raw?: unknown }[],
  ): Promise<void> {
    if (!entries.length) return;
    await this.#enqueue(async () => {
      const chats = new Set<string>();
      for (const { dto: incoming, raw } of entries) {
        const existing = await this.getMessage(incoming.chatMid, incoming.id);
        const dto = mergeRetainedUnsent(existing?.dto, incoming);
        await this.#adapter.put("messages", {
          chatMid: dto.chatMid,
          id: dto.id,
          createdAt: normalizeTimestampMs(dto.createdAt) || dto.createdAt,
          dto,
          raw: raw !== undefined ? serializeRaw(raw) : existing?.raw,
        } satisfies MessageRecord);
        chats.add(dto.chatMid);
      }
      for (const chatMid of chats) await this.#pruneMessages(chatMid);
    });
  }

  async putMessage(dto: MessageDto, raw?: unknown): Promise<void> {
    await this.putMessages([{ dto, raw }]);
  }

  /** Newest `limit` messages of a chat, oldest -> newest. */
  async listMessages(
    chatMid: string,
    limit = MESSAGE_RETENTION_PER_CHAT,
  ): Promise<MessageRecord[]> {
    const all = await this.#adapter.indexGetAll<MessageRecord>(
      "messages",
      "chatMid_createdAt_id",
      { prefix: [chatMid] },
    );
    const mine = all
      .sort(
        (a, b) =>
          a.createdAt - b.createdAt || compareMessageIds(a.id, b.id),
      );
    return limit > 0 && mine.length > limit ? mine.slice(-limit) : mine;
  }

  async countMessages(chatMid: string): Promise<number> {
    const all = await this.#adapter.indexGetAll<MessageRecord>(
      "messages",
      "chatMid_createdAt_id",
      { prefix: [chatMid] },
    );
    return all.length;
  }

  /** Retention: keep the newest N per chat, delete oldest first. */
  async #pruneMessages(chatMid: string): Promise<void> {
    const all = await this.listMessages(chatMid, 0);
    const excess = all.length - MESSAGE_RETENTION_PER_CHAT;
    if (excess <= 0) return;
    for (const record of all.slice(0, excess)) {
      await this.#adapter.delete("messages", [chatMid, record.id]);
    }
  }

  /**
   * Differential update from a message event -- the single place
   * unread counts move for Talk and Square alike.
   *
   * Idempotent by (chatMid, messageId): if the message is already
   * stored, unread does not move again (event replay, PUSH + sync
   * double delivery, or the message already arrived via bootstrap /
   * history). A genuinely new message from someone else increments
   * the chat's unread exactly once, replaces the held last-message
   * object, and advances lastDeliveredMessageId / readUp.
   */
  async applyMessageEvent(
    dto: MessageDto,
    raw: unknown,
    options: {
      selfMid: string;
      /** Additional own mids (Square member mid vs profile mid). */
      selfMids?: string[];
      square?: boolean;
      squareMid?: string;
      /**
       * Server absolute unread, used only when this event creates
       * the chat record (earlier messages were never seen locally);
       * otherwise the relative increment above is authoritative.
       */
      absoluteUnreadIfNewChat?: number;
    },
  ): Promise<ApplyMessageResult> {
    return this.#enqueue(async () => {
      const existing = await this.getMessage(dto.chatMid, dto.id);
      dto = mergeRetainedUnsent(existing?.dto, dto);
      await this.#adapter.put("messages", {
        chatMid: dto.chatMid,
        id: dto.id,
        createdAt: normalizeTimestampMs(dto.createdAt) || dto.createdAt,
        dto,
        raw: raw !== undefined ? serializeRaw(raw) : existing?.raw,
      } satisfies MessageRecord);
      await this.#pruneMessages(dto.chatMid);

      const inserted = !existing;
      const fromSelf =
        dto.fromMid === options.selfMid ||
        (options.selfMids?.includes(dto.fromMid) ?? false);
      const now = Date.now();

      if (options.square) {
        const prev = await this.getSquareChat(dto.chatMid);
        const base: SquareChatRecord = prev ?? {
          mid: dto.chatMid,
          squareMid: options.squareMid ?? "",
          name: "",
          unreadCount:
            options.absoluteUnreadIfNewChat ?? (inserted && !fromSelf ? 1 : 0),
          updatedAt: now,
        };
        const next: SquareChatRecord = {
          ...updateChatWithMessage(base, dto),
          squareMid: base.squareMid || options.squareMid || "",
          unreadCount:
            inserted && !fromSelf && prev
              ? base.unreadCount + 1
              : base.unreadCount,
          mentioned:
            dto.decorations?.some((d) => d.mention?.self) || base.mentioned,
          updatedAt: now,
        };
        await this.putSquareChat(next);
        return { inserted, unreadCount: next.unreadCount };
      }

      const prev = await this.getChat(dto.chatMid);
      const base: ChatRecord = prev ?? {
        mid: dto.chatMid,
        type: dto.chatMid.startsWith("c")
          ? "group"
          : dto.chatMid.startsWith("r")
            ? "room"
            : "user",
        name: "",
        unreadCount:
          options.absoluteUnreadIfNewChat ?? (inserted && !fromSelf ? 1 : 0),
        updatedAt: now,
      };
      const delivered: DeliveredMessageId = {
        deliveredTime: String(normalizeTimestampMs(dto.createdAt) || dto.createdAt),
        messageId: dto.id,
      };
      const advanceDelivered =
        !base.lastDeliveredMessageId ||
        compareMessageIds(dto.id, base.lastDeliveredMessageId.messageId) >= 0;
      const next: ChatRecord = {
        ...updateChatWithMessage(base, dto),
        unreadCount:
          inserted && !fromSelf && prev
            ? base.unreadCount + 1
            : base.unreadCount,
        mentioned:
          dto.decorations?.some((d) => d.mention?.self) || base.mentioned,
        lastDeliveredMessageId: advanceDelivered
          ? delivered
          : base.lastDeliveredMessageId,
        updatedAt: now,
      };
      await this.putChat(next);
      return { inserted, unreadCount: next.unreadCount };
    });
  }

  /**
   * Edit / unsend / reaction update: refresh the stored DTO (and the
   * chat's held last-message object when it is the same message).
   * Unknown messages are ignored; the next history fetch reflects
   * the change (design 3.2).
   */
  async updateMessage(dto: MessageDto, raw?: unknown): Promise<boolean> {
    return this.#enqueue(async () => {
      const existing = await this.getMessage(dto.chatMid, dto.id);
      if (!existing) return false;
      dto = mergeRetainedUnsent(existing.dto, dto);
      await this.#adapter.put("messages", {
        ...existing,
        dto,
        raw: raw !== undefined ? serializeRaw(raw) : existing.raw,
      } satisfies MessageRecord);
      const chat = await this.getChat(dto.chatMid);
      if (chat?.lastMessage?.id === dto.id) {
        await this.putChat({
          ...chat,
          lastMessage: dto,
          lastMessageText: messageSummaryText(dto),
          updatedAt: Date.now(),
        });
      }
      const squareChat = await this.getSquareChat(dto.chatMid);
      if (squareChat?.lastMessage?.id === dto.id) {
        await this.putSquareChat({
          ...squareChat,
          lastMessage: dto,
          lastMessageText: messageSummaryText(dto),
          updatedAt: Date.now(),
        });
      }
      return true;
    });
  }

  /** Own read (room open / other device): clear unread, record read-up. */
  async markRead(
    chatMid: string,
    messageId: string | undefined,
    square = false,
  ): Promise<void> {
    await this.#enqueue(async () => {
      const now = Date.now();
      if (square) {
        const chat = await this.getSquareChat(chatMid);
        if (chat) {
          await this.putSquareChat({
            ...chat,
            unreadCount: 0,
            mentioned: undefined,
            readUp: messageId ?? chat.readUp,
            updatedAt: now,
          });
        }
        return;
      }
      const chat = await this.getChat(chatMid);
      if (chat) {
        await this.putChat({
          ...chat,
          unreadCount: 0,
          mentioned: undefined,
          lastReadMessageId: messageId ?? chat.lastReadMessageId,
          updatedAt: now,
        });
      }
    });
  }
}

/** Ascending message-id compare (numeric ids compare numerically). */
/**
 * Unsend retention merge: an unsent message keeps its body in the
 * DB; only the flag flips. When a later write (history refetch,
 * event replay, bootstrap lastMessage) carries the same message
 * without the flag and/or without the body -- the server clears
 * unsent bodies -- the stored unsent state and body win, so the
 * message neither resurrects as a normal message nor loses the
 * body renderMessage hooks receive. A write that itself carries
 * unsent + body (Square history state=UNSENT) is kept as-is.
 */
export function mergeRetainedUnsent(
  existing: MessageDto | undefined,
  incoming: MessageDto,
): MessageDto {
  if (!existing?.unsent && !incoming.unsent) return incoming;
  if (!existing) return incoming;
  return {
    ...incoming,
    unsent: true,
    text: incoming.text ?? existing.text,
    sticker: incoming.sticker ?? existing.sticker,
    media: incoming.media ?? existing.media,
    decorations: incoming.decorations ?? existing.decorations,
    flex: incoming.flex ?? existing.flex,
  };
}

export function compareMessageIds(a: string, b: string): number {
  if (a === b) return 0;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const na = a.replace(/^0+/, "") || "0";
    const nb = b.replace(/^0+/, "") || "0";
    if (na.length !== nb.length) return na.length - nb.length;
    return na < nb ? -1 : 1;
  }
  return a < b ? -1 : 1;
}

/** TTL check for lazy single-object refresh (design 3.2). */
export function isStale(
  fetchedAt: number | undefined,
  ttlMs: number,
  now = Date.now(),
): boolean {
  return fetchedAt === undefined || now - fetchedAt >= ttlMs;
}

/**
 * Deterministic per-chat jitter in [0, windowMs), hashed from the
 * chat mid (FNV-1a). Bootstrap stamps every chat's detailFetchedAt
 * at once; without jitter they would all expire in the same instant
 * and the TTL safety net would burst. Hashing the mid spreads
 * expiry over the window with no stored random state, and the same
 * chat keeps the same offset across refreshes.
 */
export function detailJitterMs(mid: string, windowMs: number): number {
  if (!(windowMs > 0)) return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < mid.length; i++) {
    hash ^= mid.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % windowMs;
}

/**
 * detailFetchedAt stamp for a detail fetch that just completed:
 * backdated by the chat's jitter so TTL expiry spreads over
 * [ttl - window, ttl] after the fetch instead of landing all at
 * once. The stamp is only ever compared against the TTL.
 */
export function jitteredDetailFetchedAt(
  mid: string,
  now: number,
  windowMs: number,
): number {
  return now - detailJitterMs(mid, windowMs);
}
