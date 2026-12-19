// Note (ノート) REST client for LinejsBackend.
//
// linejs' voom helper (packages/linejs/client/features/voom.ts in the
// sibling checkout) is written against the full Client, which this app
// cannot import (it statically pulls in the call feature). This module
// re-implements the same scheme against BaseClient primitives:
//   - channel token via base.channel.issueChannelToken({ channelId })
//     (NOTE=1655599932 for groups, SQUARE_NOTE=1657618623 for Squares),
//     cached per channel, sent as X-Line-ChannelToken;
//   - routing prefix /ext/note/nt (group) or /sn (Square);
//   - endpoints {prefix}/api/v57/post/{list,get,create,update,delete}.json,
//     comment/{getList,create}.json, like/{create,cancel}.json;
//   - response envelope { code, message, result: { posts|post|comments } }.
//
// Host: follows the configured endpoint (resolveEndpoint), so the same
// code path works against legy-mock-proxy (http://127.0.0.1:PORT, via the
// createLineFetch origin rewrite) and against a legy-jp host reached
// through a proxy. On the real server the correct host is presumably
// gw.line.naver.jp (that is what linejs' voom helper uses), but that is
// UNVERIFIED for notes from this app: no real account/server was used in
// development, and the endpoint-following behaviour above is the default
// on purpose. Setting endpoint=gw.line.naver.jp would target it directly
// (but then talk RPC would go there too, which is also unverified).

import type { ConnectionSettings, NoteCommentDto, NoteDto, NoteInput, NoteScope } from "../types";
import { resolveEndpoint } from "./fetch";

export const NOTE_CHANNEL_ID = "1655599932";
export const SQUARE_NOTE_CHANNEL_ID = "1657618623";
export const NOTE_PREFIX = "/ext/note/nt";
export const SQUARE_NOTE_PREFIX = "/sn";

export function noteChannelId(scope: NoteScope): string {
  return scope.kind === "square" ? SQUARE_NOTE_CHANNEL_ID : NOTE_CHANNEL_ID;
}

export function notePrefix(scope: NoteScope): string {
  return scope.kind === "square" ? SQUARE_NOTE_PREFIX : NOTE_PREFIX;
}

/**
 * Absolute note URL for the configured endpoint. Built as
 * https://{endpoint-host}{prefix}{path} so createLineFetch can rewrite
 * the origin for scheme/port endpoints (legy-mock-proxy) exactly like
 * talk RPC; for a bare host the https URL is already correct.
 */
export function buildNoteUrl(settings: ConnectionSettings, scope: NoteScope, path: string): string {
  const { host } = resolveEndpoint(settings);
  return `https://${host}${notePrefix(scope)}${path.startsWith("/") ? path : `/${path}`}`;
}

export interface NoteApiDeps {
  settings: () => ConnectionSettings;
  /** base.channel.issueChannelToken; resolves to the raw token string. */
  issueChannelToken: (channelId: string) => Promise<string>;
  /** base.fetch (custom fetch with endpoint/OBS rewriting already applied). */
  fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  profileMid: () => string;
  profileName: () => string;
  systemType: () => string;
  userAgent: () => string;
}

interface NoteEnvelope<T> {
  code?: number;
  message?: string;
  result?: T | null;
}

type RawRecord = Record<string, unknown>;

const asRecord = (v: unknown): RawRecord =>
  v && typeof v === "object" ? (v as RawRecord) : {};

function pickString(raw: RawRecord, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = raw[key];
    if (typeof v === "string" && v) return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return undefined;
}

function pickNumber(raw: RawRecord, keys: string[]): number | undefined {
  for (const key of keys) {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  }
  return undefined;
}

function pickTime(raw: RawRecord, keys: string[]): number | undefined {
  for (const key of keys) {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      // Seconds-since-epoch values are < 1e11 for the foreseeable future.
      return v < 1e11 ? v * 1000 : v;
    }
    if (typeof v === "string" && v) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n < 1e11 ? n * 1000 : n;
      const parsed = Date.parse(v);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function pickBool(raw: RawRecord, keys: string[]): boolean | undefined {
  for (const key of keys) {
    const v = raw[key];
    if (typeof v === "boolean") return v;
    if (v === 1 || v === "1" || v === "true") return true;
    if (v === 0 || v === "0" || v === "false") return false;
  }
  return undefined;
}

function authorOf(raw: RawRecord): { mid: string; name?: string } {
  const author = asRecord(raw.author ?? raw.writer ?? raw.user);
  const mid =
    pickString(raw, ["authorMid", "authorId", "writerMid", "userMid", "mid"]) ??
    pickString(author, ["mid", "authorMid", "userMid", "id"]) ??
    "";
  const name =
    pickString(raw, ["authorName", "writerName", "displayName", "name"]) ??
    pickString(author, ["displayName", "name", "authorName"]);
  return { mid, name };
}

/** Tolerant raw-post -> NoteDto mapping (real-server shape unverified). */
export function noteToDto(
  rawInput: unknown,
  scope: NoteScope,
  self: { mid: string; name: string },
  fallback?: Partial<NoteDto>,
): NoteDto {
  const raw = asRecord(rawInput);
  const author = authorOf(raw);
  const createdAt =
    pickTime(raw, ["createdAt", "createdTime", "createTime", "timestamp", "postedAt"]) ??
    fallback?.createdAt ??
    0;
  const contents = asRecord(raw.contents ?? raw.content);
  return {
    postId: pickString(raw, ["postId", "id", "post_id"]) ?? fallback?.postId ?? "",
    chatMid:
      pickString(raw, ["chatMid", "chatId", "groupId", "squareChatMid", "squareMid"]) ??
      fallback?.chatMid ??
      scope.chatMid,
    title: pickString(raw, ["title", "postTitle"]) ?? fallback?.title ?? "",
    body:
      pickString(raw, ["body", "text"]) ??
      pickString(contents, ["text", "body"]) ??
      fallback?.body ??
      "",
    authorMid: author.mid || fallback?.authorMid || "",
    authorName:
      author.name ??
      (author.mid && author.mid === self.mid ? self.name : undefined) ??
      fallback?.authorName ??
      (author.mid ? author.mid.slice(0, 8) : ""),
    createdAt,
    updatedAt:
      pickTime(raw, ["updatedAt", "updatedTime", "modifiedAt", "lastModifiedAt"]) ??
      fallback?.updatedAt ??
      createdAt,
    likeCount: pickNumber(raw, ["likeCount", "likes", "likeCnt", "like_count"]) ?? fallback?.likeCount ?? 0,
    likedByMe: pickBool(raw, ["likedByMe", "isLiked", "liked", "hasLiked"]) ?? fallback?.likedByMe ?? false,
    commentCount:
      pickNumber(raw, ["commentCount", "comments", "commentCnt", "comment_count"]) ??
      fallback?.commentCount ??
      0,
  };
}

export function noteCommentToDto(
  rawInput: unknown,
  postId: string,
  self: { mid: string; name: string },
  fallback?: Partial<NoteCommentDto>,
): NoteCommentDto {
  const raw = asRecord(rawInput);
  const author = authorOf(raw);
  return {
    commentId: pickString(raw, ["commentId", "id", "comment_id"]) ?? fallback?.commentId ?? "",
    postId: pickString(raw, ["postId", "post_id"]) ?? fallback?.postId ?? postId,
    authorMid: author.mid || fallback?.authorMid || "",
    authorName:
      author.name ??
      (author.mid && author.mid === self.mid ? self.name : undefined) ??
      fallback?.authorName ??
      (author.mid ? author.mid.slice(0, 8) : ""),
    text: pickString(raw, ["text", "body", "comment"]) ?? fallback?.text ?? "",
    createdAt:
      pickTime(raw, ["createdAt", "createdTime", "createTime", "timestamp"]) ??
      fallback?.createdAt ??
      0,
  };
}

function validateInput(input: NoteInput): NoteInput {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title) throw new Error("ノートのタイトルを入力してください");
  if (!body) throw new Error("ノートの本文を入力してください");
  return { title, body };
}

export class NoteApi {
  #deps: NoteApiDeps;
  #tokenCache = new Map<string, string>();

  constructor(deps: NoteApiDeps) {
    this.#deps = deps;
  }

  /** Drop cached channel tokens (logout / transport change). */
  clearTokens(): void {
    this.#tokenCache.clear();
  }

  async #token(scope: NoteScope): Promise<string> {
    const channelId = noteChannelId(scope);
    let token = this.#tokenCache.get(channelId);
    if (!token) {
      token = await this.#deps.issueChannelToken(channelId);
      if (!token) throw new Error("issueChannelToken returned no token (note)");
      this.#tokenCache.set(channelId, token);
    }
    return token;
  }

  async #call<T>(
    scope: NoteScope,
    path: string,
    init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" },
    retry = true,
  ): Promise<T> {
    const token = await this.#token(scope);
    const headers: Record<string, string> = {
      accept: "application/json",
      "X-Line-Application": this.#deps.systemType(),
      "user-agent": this.#deps.userAgent(),
      "X-Line-Mid": this.#deps.profileMid(),
      "x-lal": "ja-JP",
      "X-Line-BDBTemplateVersion": "v1",
      "X-Line-ChannelToken": token,
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const url = buildNoteUrl(this.#deps.settings(), scope, path);
    const res = await this.#deps.fetchFn(url, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let envelope: NoteEnvelope<T> | null = null;
    if (text) {
      try {
        envelope = JSON.parse(text) as NoteEnvelope<T>;
      } catch {
        envelope = null;
      }
    }
    const code = envelope?.code;
    const okCode = code === undefined || code === 0 || code === 200;
    if (!res.ok || !okCode || !envelope || envelope.result == null) {
      const authFailure =
        res.status === 401 || res.status === 403 || code === 401 || code === 403;
      if (authFailure && retry) {
        // Channel token may have expired: drop it and retry exactly once.
        this.#tokenCache.delete(noteChannelId(scope));
        return this.#call<T>(scope, path, init, false);
      }
      const detail = envelope?.message || text.slice(0, 200) || res.statusText;
      throw new Error(
        `ノートAPIエラー (HTTP ${res.status}${code !== undefined ? `, code ${code}` : ""}): ${detail}`,
      );
    }
    return envelope.result;
  }

  #self(): { mid: string; name: string } {
    return { mid: this.#deps.profileMid(), name: this.#deps.profileName() };
  }

  async listNotes(scope: NoteScope): Promise<NoteDto[]> {
    const result = await this.#call<{ posts?: unknown[] } | unknown[]>(
      scope,
      `/api/v57/post/list.json?chatMid=${encodeURIComponent(scope.chatMid)}`,
    );
    const posts = Array.isArray(result) ? result : (result.posts ?? []);
    return posts
      .map((raw) => noteToDto(raw, scope, this.#self()))
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  }

  async getNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const result = await this.#call<{ post?: unknown }>(
      scope,
      `/api/v57/post/get.json?postId=${encodeURIComponent(postId)}`,
    );
    if (!result.post) throw new Error(`ノートが見つかりません: ${postId}`);
    return noteToDto(result.post, scope, this.#self(), { postId });
  }

  async createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto> {
    const { title, body } = validateInput(input);
    const result = await this.#call<{ post?: unknown; postId?: string }>(scope, "/api/v57/post/create.json", {
      method: "POST",
      body: { chatMid: scope.chatMid, title, body },
    });
    const now = Date.now();
    return noteToDto(result.post ?? result, scope, this.#self(), {
      chatMid: scope.chatMid,
      title,
      body,
      authorMid: this.#self().mid,
      authorName: this.#self().name,
      createdAt: now,
      updatedAt: now,
      likeCount: 0,
      likedByMe: false,
      commentCount: 0,
    });
  }

  async updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto> {
    const { title, body } = validateInput(input);
    const result = await this.#call<{ post?: unknown }>(scope, "/api/v57/post/update.json", {
      method: "POST",
      body: { postId, title, body },
    });
    if (result.post) {
      return noteToDto(result.post, scope, this.#self(), { postId, title, body, updatedAt: Date.now() });
    }
    return this.getNote(scope, postId);
  }

  async deleteNote(scope: NoteScope, postId: string): Promise<void> {
    await this.#call(scope, "/api/v57/post/delete.json", {
      method: "POST",
      body: { postId },
    });
  }

  async listNoteComments(scope: NoteScope, postId: string): Promise<NoteCommentDto[]> {
    const result = await this.#call<{ comments?: unknown[] } | unknown[]>(
      scope,
      `/api/v57/comment/getList.json?postId=${encodeURIComponent(postId)}`,
    );
    const comments = Array.isArray(result) ? result : (result.comments ?? []);
    return comments
      .map((raw) => noteCommentToDto(raw, postId, this.#self()))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto> {
    const body = text.trim();
    if (!body) throw new Error("コメントを入力してください");
    const result = await this.#call<{ comment?: unknown; comments?: unknown[] }>(
      scope,
      "/api/v57/comment/create.json",
      { method: "POST", body: { postId, text: body } },
    );
    const raw = result.comment ?? result.comments?.at(-1) ?? result;
    return noteCommentToDto(raw, postId, this.#self(), {
      postId,
      authorMid: this.#self().mid,
      authorName: this.#self().name,
      text: body,
      createdAt: Date.now(),
    });
  }

  async likeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#like(scope, postId, "/api/v57/like/create.json");
  }

  async unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    return this.#like(scope, postId, "/api/v57/like/cancel.json");
  }

  async #like(scope: NoteScope, postId: string, path: string): Promise<NoteDto> {
    const result = await this.#call<{ post?: unknown }>(scope, path, {
      method: "POST",
      body: { postId },
    });
    if (result.post) return noteToDto(result.post, scope, this.#self(), { postId });
    // Server acknowledged without returning the post: refetch for counts.
    return this.getNote(scope, postId);
  }
}
