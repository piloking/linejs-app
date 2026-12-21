// Thin NoteDto adapter over linejs' Timeline note API
// (base.timeline.listGroupNotes / listSquareNotes / ... in linejs).
//
// All wire details live in linejs: group notes use the HOME channel
// channelAccessToken + homeId form (list live-verified 2026-12-21);
// Square notes use the same Note API routed to /sn with
// homeId = squareMid ("s...", the Square itself, not a squareChatMid
// "m...") in the APK form, and remain UNVERIFIED on a real server.
// Notes have no title concept (abolished 2026-12-21): text only,
// for Square notes too (no title/body anywhere).
// Comments are embedded in the post (NotePost.comments) and mapped
// into NoteDto.comments; the comment-list API is never called.
// Note media is never fetched or displayed: only the hasMedia flag
// crosses into the DTO, for the empty-text placeholder.

import type { NoteComment, NotePost, Timeline } from "@evex-dev/linejs/base";
import {
  NOTE_PAGE_SIZE,
  noteHomeId,
  type NoteCommentDto,
  type NoteCursor,
  type NoteDto,
  type NoteInput,
  type NoteScope,
} from "../types";
import { pictureUrl } from "./dto";

/**
 * Note list paging cursor in the linejs timeline form: the last
 * shown post; the next page is the posts older than it.
 */
interface NoteListCursorOptions {
  postId?: string;
  updatedTime?: number;
}

/**
 * Square note methods in their current linejs signature
 * (homeId = squareMid, text only), plus the list paging cursor on
 * both list methods. The vendored linejs still declares the
 * previous squareChatMid/title/body form and no list cursor;
 * intersect with the new shape until the vendor copy is updated,
 * after which this intersection is a no-op and can be dropped.
 */
type SquareNoteTimeline = Timeline & {
  listGroupNotes(
    options: { homeId: string; postLimit?: number } & NoteListCursorOptions,
  ): Promise<NotePost[]>;
  listSquareNotes(
    options: { homeId: string; postLimit?: number } & NoteListCursorOptions,
  ): Promise<NotePost[]>;
  getSquareNote(options: { homeId: string; postId: string }): Promise<NotePost>;
  createSquareNote(options: { homeId: string; text: string }): Promise<NotePost>;
  updateSquareNote(options: { homeId: string; postId: string; text: string }): Promise<NotePost>;
  deleteSquareNote(options: { homeId: string; postId: string }): Promise<void>;
  createSquareNoteComment(options: {
    homeId: string;
    postId: string;
    text: string;
    actorId?: string;
  }): Promise<NoteComment>;
  likeSquareNote(options: { homeId: string; postId: string; actorId?: string }): Promise<NotePost>;
  unlikeSquareNote(options: { homeId: string; postId: string }): Promise<NotePost>;
};

/**
 * NotePost as parsed by linejs, with the embedded comments and the
 * media flag. Optional here so a post shape without them (e.g. a
 * create/like response) still maps, to no comments / no media.
 */
type NotePostEmbedded = NotePost & {
  comments?: NoteComment[];
  hasMedia?: boolean;
  linkPreview?: { url: string; title?: string; description?: string; siteName?: string };
};

function validateInput(input: NoteInput): NoteInput {
  const text = input.text.trim();
  if (!text) {
    throw new Error("ノートの本文を入力してください");
  }
  return { text };
}

export interface NoteAdapterDeps {
  /** linejs Timeline service (base.timeline) of the current client. */
  timeline: () => Timeline;
  profileMid: () => string;
  profileName: () => string;
  /**
   * Own squareMemberMid ("p...") in a Square, when known. Sent as
   * actorId on Square comment/like only then; omitted when unknown
   * (whether the server requires it is unverified).
   */
  selfSquareMemberMid?: (squareMid: string) => string | undefined;
}

export class NoteAdapter {
  #deps: NoteAdapterDeps;

  constructor(deps: NoteAdapterDeps) {
    this.#deps = deps;
  }

  /** Drop cached channel tokens in linejs (logout / transport change). */
  clearTokens(): void {
    try {
      this.#deps.timeline().clearNoteTokens();
    } catch {
      // No client yet: nothing cached.
    }
  }

  #toDto(post: NotePostEmbedded, scope: NoteScope): NoteDto {
    const authorMid = post.authorMid;
    return {
      postId: post.postId,
      chatMid: post.homeId || noteHomeId(scope),
      text: post.text ?? "",
      authorMid,
      authorName:
        post.authorName ??
        (authorMid && authorMid === this.#deps.profileMid()
          ? this.#deps.profileName()
          : authorMid
            ? authorMid
            : ""),
      ...(pictureUrl(post.authorPictureUrl)
        ? { authorPictureUrl: pictureUrl(post.authorPictureUrl) }
        : {}),
      createdAt: post.createdTime,
      updatedAt: post.updatedTime || post.createdTime,
      likeCount: post.likeCount,
      likedByMe: post.likedByMe,
      commentCount: post.commentCount,
      comments: (post.comments ?? []).map((comment: NoteComment) =>
        this.#commentToDto(comment, post.postId)
      ),
      hasMedia: post.hasMedia ?? false,
      ...(post.linkPreview?.url ? { linkPreview: post.linkPreview } : {}),
    };
  }

  #commentToDto(comment: NoteComment, postId: string): NoteCommentDto {
    const authorMid = comment.authorMid;
    return {
      commentId: comment.commentId,
      postId: comment.postId || postId,
      authorMid,
      authorName:
        comment.authorName ??
        (authorMid && authorMid === this.#deps.profileMid()
          ? this.#deps.profileName()
          : authorMid
            ? authorMid
            : ""),
      ...(pictureUrl(comment.authorPictureUrl)
        ? { authorPictureUrl: pictureUrl(comment.authorPictureUrl) }
        : {}),
      text: comment.text,
      createdAt: comment.createdTime,
    };
  }

  #timeline(): SquareNoteTimeline {
    return this.#deps.timeline() as SquareNoteTimeline;
  }

  /** Square note homeId; never falls back to the squareChatMid. */
  #squareHomeId(scope: Extract<NoteScope, { kind: "square" }>): string {
    if (!scope.squareMid || scope.squareMid === scope.chatMid) {
      throw new Error("オープンチャット本体（squareMid）が特定できないためノートを開けません");
    }
    return scope.squareMid;
  }

  #actorId(scope: Extract<NoteScope, { kind: "square" }>): { actorId?: string } {
    const actorId = this.#deps.selfSquareMemberMid?.(scope.squareMid);
    return actorId ? { actorId } : {};
  }

  async listNotes(scope: NoteScope, cursor?: NoteCursor): Promise<NoteDto[]> {
    const timeline = this.#timeline();
    // Explicit page size; a full page means there may be an older
    // page, fetched by passing the last shown note as the cursor.
    const page: { postLimit: number } & NoteListCursorOptions = {
      postLimit: NOTE_PAGE_SIZE,
      ...(cursor ? { postId: cursor.postId, updatedTime: cursor.updatedAt } : {}),
    };
    const posts = scope.kind === "square"
      ? await timeline.listSquareNotes({ homeId: this.#squareHomeId(scope), ...page })
      : await timeline.listGroupNotes({ homeId: scope.chatMid, ...page });
    return posts.map((post: NotePost) => this.#toDto(post, scope));
  }

  async getNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const timeline = this.#timeline();
    const post = scope.kind === "square"
      ? await timeline.getSquareNote({ homeId: this.#squareHomeId(scope), postId })
      : await timeline.getGroupNote({ homeId: scope.chatMid, postId });
    return this.#toDto(post, scope);
  }

  async createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto> {
    const { text } = validateInput(input);
    const timeline = this.#timeline();
    const post = scope.kind === "square"
      ? await timeline.createSquareNote({ homeId: this.#squareHomeId(scope), text })
      : await timeline.createGroupNote({ homeId: scope.chatMid, text });
    return this.#toDto(post, scope);
  }

  async updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto> {
    const { text } = validateInput(input);
    const timeline = this.#timeline();
    const post = scope.kind === "square"
      ? await timeline.updateSquareNote({ homeId: this.#squareHomeId(scope), postId, text })
      : await timeline.updateGroupNote({ homeId: scope.chatMid, postId, text });
    return this.#toDto(post, scope);
  }

  async deleteNote(scope: NoteScope, postId: string): Promise<void> {
    const timeline = this.#timeline();
    if (scope.kind === "square") {
      await timeline.deleteSquareNote({ homeId: this.#squareHomeId(scope), postId });
    } else {
      await timeline.deleteGroupNote({ homeId: scope.chatMid, postId });
    }
  }

  async createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto> {
    const body = text.trim();
    if (!body) throw new Error("コメントを入力してください");
    const timeline = this.#timeline();
    const comment = scope.kind === "square"
      ? await timeline.createSquareNoteComment({
          homeId: this.#squareHomeId(scope),
          postId,
          text: body,
          ...this.#actorId(scope),
        })
      : await timeline.createGroupNoteComment({ homeId: scope.chatMid, postId, text: body });
    return this.#commentToDto(comment, postId);
  }

  async likeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const timeline = this.#timeline();
    const post = scope.kind === "square"
      ? await timeline.likeSquareNote({
          homeId: this.#squareHomeId(scope),
          postId,
          ...this.#actorId(scope),
        })
      : await timeline.likeGroupNote({ homeId: scope.chatMid, postId });
    return this.#toDto(post, scope);
  }

  async unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const timeline = this.#timeline();
    const post = scope.kind === "square"
      ? await timeline.unlikeSquareNote({ homeId: this.#squareHomeId(scope), postId })
      : await timeline.unlikeGroupNote({ homeId: scope.chatMid, postId });
    return this.#toDto(post, scope);
  }
}
