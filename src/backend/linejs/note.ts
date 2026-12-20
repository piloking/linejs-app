// Thin NoteDto adapter over linejs' Timeline note API
// (base.timeline.listGroupNotes / listSquareNotes / ... in linejs).
//
// All wire details live in linejs: group notes use the HOME channel
// channelAccessToken + homeId form (list live-verified 2026-12-21),
// Square notes keep the previous /sn form and remain UNVERIFIED.
// Notes have no title concept (abolished 2026-12-21): the DTO is
// text only. Square wire title/body fields, when present, are joined
// into the text for display; creation sends title "" + body = text.

import type { NoteComment, NotePost, Timeline } from "@evex-dev/linejs/base";
import type { NoteCommentDto, NoteDto, NoteInput, NoteScope } from "../types";

function validateInput(input: NoteInput): NoteInput {
  const text = input.text.trim();
  if (!text) {
    throw new Error("ノートの本文を入力してください");
  }
  return { text };
}

function postText(post: NotePost): string {
  if (post.text) return post.text;
  const title = post.title?.trim() ?? "";
  const body = post.body?.trim() ?? "";
  if (title && body) return `${title}\n\n${body}`;
  return title || body;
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
    const authorMid = post.authorMid;
    return {
      postId: post.postId,
      chatMid: post.homeId || scope.chatMid,
      text: postText(post),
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
    const { text } = validateInput(input);
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.createSquareNote({ squareChatMid: scope.chatMid, title: "", body: text })
      : await timeline.createGroupNote({ homeId: scope.chatMid, text });
    return this.#toDto(post, scope);
  }

  async updateNote(scope: NoteScope, postId: string, input: NoteInput): Promise<NoteDto> {
    const { text } = validateInput(input);
    const timeline = this.#deps.timeline();
    const post = scope.kind === "square"
      ? await timeline.updateSquareNote({ squareChatMid: scope.chatMid, postId, title: "", body: text })
      : await timeline.updateGroupNote({ homeId: scope.chatMid, postId, text });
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
