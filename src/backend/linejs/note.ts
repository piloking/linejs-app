// Thin NoteDto adapter over linejs' Timeline note API
// (base.timeline.listGroupNotes / listSquareNotes / ... in linejs).
//
// All wire details live in linejs: group notes use the HOME channel
// channelAccessToken + homeId form (list live-verified 2026-12-21),
// Square notes keep the previous /sn form and remain UNVERIFIED.
// This module only maps between the app DTO (title+body) and linejs'
// NotePost/NoteComment.
//
// Title handling: group notes have no title field on the wire, so
// title+body are encoded into the note text as "title\n\nbody" when
// both are present (otherwise whichever is non-empty). Parsing takes
// the first line as the title and the remainder as the body; a
// one-line note therefore has an empty body. Square notes carry
// explicit title/body fields, which take precedence when present.

import type { NoteComment, NotePost, Timeline } from "@evex-dev/linejs/base";
import type { NoteCommentDto, NoteDto, NoteInput, NoteScope } from "../types";

export function noteTextFromInput(input: NoteInput): string {
  const title = input.title.trim();
  const body = input.body.trim();
  if (title && body) return `${title}\n\n${body}`;
  return title || body;
}

export function splitNoteText(text: string): { title: string; body: string } {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return { title: "", body: "" };
  const nl = normalized.indexOf("\n");
  if (nl === -1) return { title: normalized, body: "" };
  return {
    title: normalized.slice(0, nl).trim(),
    body: normalized.slice(nl + 1).replace(/^\n+/, "").trim(),
  };
}

function validateInput(input: NoteInput): NoteInput {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title && !body) {
    throw new Error("ノートのタイトルか本文を入力してください");
  }
  return { title, body };
}

export interface NoteAdapterDeps {
  /** linejs Timeline service (base.timeline) of the current client. */
  timeline: () => Timeline;
  profileMid: () => string;
  profileName: () => string;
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

  #toDto(post: NotePost, scope: NoteScope): NoteDto {
    const split = splitNoteText(post.text);
    const authorMid = post.authorMid;
    return {
      postId: post.postId,
      chatMid: post.homeId || scope.chatMid,
      title: post.title ?? split.title,
      body: post.body ?? split.body,
      authorMid,
      authorName:
        post.authorName ??
        (authorMid && authorMid === this.#deps.profileMid()
          ? this.#deps.profileName()
          : authorMid
            ? authorMid.slice(0, 8)
            : ""),
      createdAt: post.createdTime,
      updatedAt: post.updatedTime || post.createdTime,
      likeCount: post.likeCount,
      likedByMe: post.likedByMe,
      commentCount: post.commentCount,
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
            ? authorMid.slice(0, 8)
            : ""),
      text: comment.text,
      createdAt: comment.createdTime,
    };
  }

  async listNotes(scope: NoteScope): Promise<NoteDto[]> {
    const timeline = this.#deps.timeline();
    const posts = scope.kind === "square"
      ? await timeline.listSquareNotes({ squareChatMid: scope.chatMid })
      : await timeline.listGroupNotes({ homeId: scope.chatMid });
    return posts.map((post: NotePost) => this.#toDto(post, scope));
  }

  async getNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.getSquareNote({ squareChatMid: scope.chatMid, postId })
      : await timeline.getGroupNote({ homeId: scope.chatMid, postId });
    return this.#toDto(post, scope);
  }

  async createNote(scope: NoteScope, input: NoteInput): Promise<NoteDto> {
    const { title, body } = validateInput(input);
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.createSquareNote({ squareChatMid: scope.chatMid, title, body })
      : await timeline.createGroupNote({
          homeId: scope.chatMid,
          text: noteTextFromInput({ title, body }),
        });
    return this.#toDto(post, scope);
  }

  async updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto> {
    const { title, body } = validateInput(input);
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.updateSquareNote({ squareChatMid: scope.chatMid, postId, title, body })
      : await timeline.updateGroupNote({
          homeId: scope.chatMid,
          postId,
          text: noteTextFromInput({ title, body }),
        });
    return this.#toDto(post, scope);
  }

  async deleteNote(scope: NoteScope, postId: string): Promise<void> {
    const timeline = this.#deps.timeline();
    if (scope.kind === "square") {
      await timeline.deleteSquareNote({ squareChatMid: scope.chatMid, postId });
    } else {
      await timeline.deleteGroupNote({ homeId: scope.chatMid, postId });
    }
  }

  async listNoteComments(scope: NoteScope, postId: string): Promise<NoteCommentDto[]> {
    const timeline = this.#deps.timeline();
    const comments = scope.kind === "square"
      ? await timeline.listSquareNoteComments({ squareChatMid: scope.chatMid, postId })
      : await timeline.listGroupNoteComments({ homeId: scope.chatMid, postId });
    return comments.map((comment: NoteComment) => this.#commentToDto(comment, postId));
  }

  async createNoteComment(scope: NoteScope, postId: string, text: string): Promise<NoteCommentDto> {
    const body = text.trim();
    if (!body) throw new Error("コメントを入力してください");
    const timeline = this.#deps.timeline();
    const comment = scope.kind === "square"
      ? await timeline.createSquareNoteComment({ squareChatMid: scope.chatMid, postId, text: body })
      : await timeline.createGroupNoteComment({ homeId: scope.chatMid, postId, text: body });
    return this.#commentToDto(comment, postId);
  }

  async likeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.likeSquareNote({ squareChatMid: scope.chatMid, postId })
      : await timeline.likeGroupNote({ homeId: scope.chatMid, postId });
    return this.#toDto(post, scope);
  }

  async unlikeNote(scope: NoteScope, postId: string): Promise<NoteDto> {
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.unlikeSquareNote({ squareChatMid: scope.chatMid, postId })
      : await timeline.unlikeGroupNote({ homeId: scope.chatMid, postId });
    return this.#toDto(post, scope);
  }
}
