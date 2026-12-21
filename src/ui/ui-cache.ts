// UI-side persistence for composer drafts and the notes list cache
// (DB-CACHE.md phase 5). The core cache layer owns the IndexedDB
// schema (`linejs-app`, versioned there); this module only borrows
// stores when they already exist:
//
// - Drafts go to the `chats` store record's `inputText` when that
//   store and a record for the chat exist (a partial record is never
//   created here; the core layer owns chat records). Otherwise the
//   draft lives in localStorage under `linejs-app:draft:<chatMid>`.
// - Notes lists go to the `notes` store when it exists, otherwise
//   localStorage. Either way the entry carries a save timestamp and
//   is only served within NOTES_CACHE_TTL_MS.
//
// The DB is opened without a version so this module never triggers
// (or blocks) the core layer's upgrade; the connection closes on
// versionchange and the next operation reopens at the new version.
// If the DB does not exist yet, opening is aborted instead of
// creating an empty store-less DB that would block core setup.
// localStorage copies double as tombstones: a cleared draft /
// invalidated notes entry leaves a marker so a stale IndexedDB copy
// (e.g. its delete failed) cannot resurrect. Callers only see the
// load/save/clear functions below, never which backend held the data.
import { noteHomeId, type NoteDto, type NoteScope } from "../backend/types";

export const NOTES_CACHE_TTL_MS = 5 * 60 * 1000;

const DB_NAME = "linejs-app";
const CHATS_STORE = "chats";
const NOTES_STORE = "notes";

export const draftStorageKey = (chatMid: string) => `linejs-app:draft:${chatMid}`;

/**
 * Cache identity of a notes list; includes the account so lists
 * never mix across accounts. Square notes key by squareMid, so all
 * chats in one Square share the cached list.
 */
export function notesScopeKey(accountMid: string, scope: NoteScope): string {
  return `${accountMid}:${scope.kind}:${noteHomeId(scope)}`;
}

export const notesStorageKey = (accountMid: string, scope: NoteScope) =>
  `linejs-app:notes:${notesScopeKey(accountMid, scope)}`;

/** Fresh strictly inside the TTL; exactly at the boundary is stale. */
export function isCacheFresh(savedAt: number, ttlMs: number, now: number = Date.now()): boolean {
  const age = now - savedAt;
  return Number.isFinite(savedAt) && age >= 0 && age < ttlMs;
}

/* ---- localStorage (best effort; may throw in private mode) ---- */

function lsGet(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch { /* storage unavailable: cache is best effort */ }
}

function lsRemove(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch { /* ignore */ }
}

/* ---- IndexedDB (borrowed stores only) ---- */

let dbPromise: Promise<IDBDatabase | null> | null = null;
let knownStores: ReadonlySet<string> | null = null;
// When the DB does not exist yet (e.g. mock backend), remember that
// briefly instead of probing on every keystroke save; the core
// layer may still create it later in the session.
let dbAbsentUntil = 0;

function storeKnownAbsent(storeName: string): boolean {
  return (knownStores !== null && !knownStores.has(storeName))
    || Date.now() < dbAbsentUntil;
}

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (Date.now() < dbAbsentUntil) return Promise.resolve(null);
  const promise = (async (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === "undefined") return null;
    try {
      // Do not create the DB from here; the core layer creates it.
      if (typeof indexedDB.databases === "function") {
        const dbs = await indexedDB.databases();
        if (!dbs.some((db) => db.name === DB_NAME)) return null;
      }
    } catch { /* fall through to open */ }
    return await new Promise<IDBDatabase | null>((resolve) => {
      let settled = false;
      const done = (db: IDBDatabase | null) => {
        if (settled) {
          db?.close();
          return;
        }
        settled = true;
        resolve(db);
      };
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME); // no version: never upgrade here
      } catch {
        done(null);
        return;
      }
      // A brand-new DB would be empty and store-less; abort so core
      // setup still sees "no DB" and creates it with its schema.
      request.onupgradeneeded = () => {
        try { request.transaction?.abort(); } catch { /* ignore */ }
      };
      request.onsuccess = () => done(request.result);
      request.onerror = () => done(null);
      request.onblocked = () => done(null);
    });
  })();
  dbPromise = promise;
  void promise.then((db) => {
    if (!db) {
      // Retry on the next operation: the core layer may create the
      // DB later in this session.
      if (dbPromise === promise) dbPromise = null;
      knownStores = null;
      dbAbsentUntil = Date.now() + 10_000;
      return;
    }
    knownStores = new Set(Array.from(db.objectStoreNames));
    const reset = () => {
      if (dbPromise === promise) dbPromise = null;
      knownStores = null;
    };
    db.onversionchange = () => {
      try { db.close(); } catch { /* ignore */ }
      reset();
    };
    db.onclose = reset;
  });
  return promise;
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * Run `fn` in one transaction on `storeName`. Resolves undefined
 * when IndexedDB or the store is unavailable, or the transaction
 * fails (callers then use localStorage); otherwise fn's result,
 * after the transaction commits.
 */
async function runIdb<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => Promise<T>,
): Promise<T | undefined> {
  const db = await openDb();
  if (!db || !db.objectStoreNames.contains(storeName)) return undefined;
  let tx: IDBTransaction;
  try {
    tx = db.transaction(storeName, mode);
  } catch {
    return undefined;
  }
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
  committed.catch(() => { /* handled below */ });
  try {
    const result = await fn(tx.objectStore(storeName));
    await committed;
    return result;
  } catch {
    try { tx.abort(); } catch { /* already finished */ }
    await committed.catch(() => { /* ignore */ });
    return undefined;
  }
}

/* ---- Operation ordering ----
   Saves/loads/clears for one key run in call order, so a slow
   IndexedDB write cannot land after a later clear. When nothing is
   pending the operation starts synchronously, which lets the
   localStorage path complete inside a pagehide handler. */
const chains = new Map<string, Promise<void>>();

function enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(key);
  let run: Promise<T>;
  if (prev) {
    run = prev.then(fn, fn);
  } else {
    try {
      run = fn();
    } catch (e) {
      run = Promise.reject(e);
    }
  }
  const tracked = run.then(
    () => { /* done */ },
    () => { /* errors surface to the caller, not the chain */ },
  );
  chains.set(key, tracked);
  void tracked.then(() => {
    if (chains.get(key) === tracked) chains.delete(key);
  });
  return run;
}

/* ---- Drafts ---- */

async function idbLoadDraft(chatMid: string): Promise<string | undefined> {
  return runIdb(CHATS_STORE, "readonly", async (store) => {
    const record: unknown = await idbRequest(store.get(chatMid));
    if (!record || typeof record !== "object") return undefined;
    const inputText = (record as { inputText?: unknown }).inputText;
    return typeof inputText === "string" ? inputText : "";
  });
}

/** Saved draft for the chat, or "" when there is none. */
export function loadDraft(chatMid: string): Promise<string> {
  return enqueue(`draft:${chatMid}`, async () => {
    const local = lsGet(draftStorageKey(chatMid));
    // A local copy (including the "" tombstone) is always the newest:
    // IndexedDB saves remove it, local saves overwrite it.
    if (local !== null) return local;
    return (await idbLoadDraft(chatMid)) ?? "";
  });
}

async function clearDraftInner(chatMid: string): Promise<void> {
  // Tombstone first, so a failed IndexedDB clear cannot resurrect it.
  lsSet(draftStorageKey(chatMid), "");
  await runIdb(CHATS_STORE, "readwrite", async (store) => {
    const record: unknown = await idbRequest(store.get(chatMid));
    if (!record || typeof record !== "object") return;
    if ((record as { inputText?: unknown }).inputText) {
      const next = { ...(record as Record<string, unknown>), inputText: "" };
      await idbRequest(store.keyPath ? store.put(next) : store.put(next, chatMid));
    }
  });
}

/** Persist the composer text for the chat; empty text clears it. */
export function saveDraft(chatMid: string, text: string): Promise<void> {
  return enqueue(`draft:${chatMid}`, async () => {
    if (!text) {
      await clearDraftInner(chatMid);
      return;
    }
    if (storeKnownAbsent(CHATS_STORE)) {
      lsSet(draftStorageKey(chatMid), text);
      return;
    }
    const saved = await runIdb(CHATS_STORE, "readwrite", async (store) => {
      const record: unknown = await idbRequest(store.get(chatMid));
      if (!record || typeof record !== "object") return false;
      const next = { ...(record as Record<string, unknown>), inputText: text };
      await idbRequest(store.keyPath ? store.put(next) : store.put(next, chatMid));
      return true;
    });
    if (saved) lsRemove(draftStorageKey(chatMid));
    else lsSet(draftStorageKey(chatMid), text);
  });
}

/** Drop the saved draft (after a successful send). */
export function clearDraft(chatMid: string): Promise<void> {
  return enqueue(`draft:${chatMid}`, () => clearDraftInner(chatMid));
}

/* ---- Notes list cache ---- */

interface NotesCacheEntry {
  savedAt: number;
  notes: NoteDto[];
}

// Matches the core layer's NoteRecord shape ({scopeKey, postId,
// dto, updatedAt}); cachedCount/cachedIndex are ours, for partial
// write detection and list order. Flat records are also read, in
// case the shape changes again.
interface StoredNote {
  scopeKey: string;
  postId: string;
  dto?: NoteDto;
  updatedAt?: number;
  cachedAt?: number;
  cachedCount?: number;
  cachedIndex?: number;
  [key: string]: unknown;
}

function isNoteDto(value: unknown): value is NoteDto {
  if (!value || typeof value !== "object") return false;
  const note = value as Record<string, unknown>;
  return typeof note.postId === "string"
    && typeof note.text === "string"
    && typeof note.authorMid === "string"
    && typeof note.authorName === "string"
    && typeof note.createdAt === "number"
    && typeof note.updatedAt === "number"
    && typeof note.likeCount === "number"
    && typeof note.likedByMe === "boolean"
    && typeof note.commentCount === "number"
    // Embedded comments + media flag; entries cached before they
    // existed are rejected so the list is refetched in the new shape.
    && Array.isArray(note.comments)
    && typeof note.hasMedia === "boolean";
}

function lsLoadNotes(accountMid: string, scope: NoteScope): NotesCacheEntry | null {
  const raw = lsGet(notesStorageKey(accountMid, scope));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const entry = parsed as { savedAt?: unknown; notes?: unknown };
    if (typeof entry.savedAt !== "number" || !Array.isArray(entry.notes)) return null;
    if (!entry.notes.every(isNoteDto)) return null;
    return { savedAt: entry.savedAt, notes: entry.notes as NoteDto[] };
  } catch {
    return null;
  }
}

async function idbLoadNotes(scopeKey: string): Promise<NoteDto[] | undefined> {
  return runIdb(NOTES_STORE, "readonly", async (store) => {
    const all: unknown[] = await idbRequest(store.getAll());
    const mine = all.filter(
      (record): record is StoredNote =>
        !!record && typeof record === "object"
        && (record as { scopeKey?: unknown }).scopeKey === scopeKey,
    );
    if (!mine.length) return undefined;
    const savedAt = mine[0].updatedAt ?? mine[0].cachedAt;
    if (typeof savedAt !== "number" || !isCacheFresh(savedAt, NOTES_CACHE_TTL_MS)) {
      return undefined;
    }
    // A partial write (interrupted save) must not serve a short list.
    const { cachedCount } = mine[0];
    if (cachedCount !== undefined && cachedCount !== mine.length) return undefined;
    const ordered = mine.every((record) => typeof record.cachedIndex === "number")
      ? [...mine].sort((a, b) => (a.cachedIndex ?? 0) - (b.cachedIndex ?? 0))
      : [...mine].sort((a, b) => (b.dto?.updatedAt ?? 0) - (a.dto?.updatedAt ?? 0));
    const notes: NoteDto[] = [];
    for (const record of ordered) {
      if (isNoteDto(record.dto)) {
        notes.push(record.dto);
      } else if (isNoteDto(record)) {
        const {
          scopeKey: _scope, cachedAt: _at, cachedCount: _count,
          cachedIndex: _index, dto: _dto, updatedAt: _updated, ...note
        } = record;
        notes.push(note as unknown as NoteDto);
      } else {
        return undefined;
      }
    }
    return notes;
  });
}

async function idbDeleteNotes(scopeKey: string): Promise<void> {
  await runIdb(NOTES_STORE, "readwrite", async (store) => {
    const [keys, all] = await Promise.all([
      idbRequest(store.getAllKeys()),
      idbRequest(store.getAll()),
    ]);
    all.forEach((record, index) => {
      if (record && typeof record === "object"
        && (record as { scopeKey?: unknown }).scopeKey === scopeKey) {
        store.delete(keys[index]);
      }
    });
  });
}

async function idbSaveNotes(
  scopeKey: string,
  notes: NoteDto[],
  savedAt: number,
): Promise<boolean | undefined> {
  return runIdb(NOTES_STORE, "readwrite", async (store) => {
    const [keys, all] = await Promise.all([
      idbRequest(store.getAllKeys()),
      idbRequest(store.getAll()),
    ]);
    all.forEach((record, index) => {
      if (record && typeof record === "object"
        && (record as { scopeKey?: unknown }).scopeKey === scopeKey) {
        store.delete(keys[index]);
      }
    });
    notes.forEach((note, index) => {
      const record: Record<string, unknown> = {
        scopeKey,
        postId: note.postId,
        dto: note,
        updatedAt: savedAt,
        cachedCount: notes.length,
        cachedIndex: index,
      };
      const keyPath = store.keyPath;
      if (typeof keyPath === "string" && !(keyPath in record)) {
        record[keyPath] = `${scopeKey}:${note.postId}`;
      }
      if (Array.isArray(keyPath)) {
        // Designed keyPath is [scopeKey, postId]; anything else is
        // the core layer's shape, not ours to guess: fall back.
        for (const part of keyPath) {
          if (!(part in record)) throw new Error(`notes keyPath part missing: ${part}`);
        }
      }
      if (keyPath) store.put(record);
      else store.put(record, `${scopeKey}:${note.postId}`);
    });
    return true;
  });
}

/**
 * Cached notes list for the scope, or null on a miss / stale entry.
 * An empty array is a real cached result (no notes yet).
 */
export function loadNotesCache(
  accountMid: string,
  scope: NoteScope,
): Promise<NoteDto[] | null> {
  const scopeKey = notesScopeKey(accountMid, scope);
  return enqueue(`notes:${scopeKey}`, async () => {
    const local = lsLoadNotes(accountMid, scope);
    if (local) {
      if (local.savedAt === 0) return null; // invalidation tombstone
      if (isCacheFresh(local.savedAt, NOTES_CACHE_TTL_MS)) return local.notes;
    }
    return (await idbLoadNotes(scopeKey)) ?? null;
  });
}

/** Cache a freshly fetched notes list for the scope. */
export function saveNotesCache(
  accountMid: string,
  scope: NoteScope,
  notes: NoteDto[],
): Promise<void> {
  const scopeKey = notesScopeKey(accountMid, scope);
  return enqueue(`notes:${scopeKey}`, async () => {
    const savedAt = Date.now();
    if (!notes.length) {
      // An empty list has no records to store; the local entry is
      // its TTL marker, and stale store records are dropped.
      await idbDeleteNotes(scopeKey);
      lsSet(notesStorageKey(accountMid, scope), JSON.stringify({ savedAt, notes }));
      return;
    }
    if (storeKnownAbsent(NOTES_STORE)) {
      lsSet(notesStorageKey(accountMid, scope), JSON.stringify({ savedAt, notes }));
      return;
    }
    const saved = await idbSaveNotes(scopeKey, notes, savedAt);
    if (saved) lsRemove(notesStorageKey(accountMid, scope));
    else lsSet(notesStorageKey(accountMid, scope), JSON.stringify({ savedAt, notes }));
  });
}

/** Drop the cached list for the scope (after create/edit/delete/like/comment). */
export function invalidateNotesCache(
  accountMid: string,
  scope: NoteScope,
): Promise<void> {
  const scopeKey = notesScopeKey(accountMid, scope);
  return enqueue(`notes:${scopeKey}`, async () => {
    // Tombstone first, so a failed store delete cannot resurrect it.
    lsSet(notesStorageKey(accountMid, scope), JSON.stringify({ savedAt: 0, notes: [] }));
    await idbDeleteNotes(scopeKey);
  });
}
