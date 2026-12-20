// @vitest-environment jsdom
// Reply UI (2026-12-21): official-extension replyMessageContent form
// (quote + body in one bubble, jump + shake + return bar, double-click
// start, composer band, sticker relation, media sends carry none),
// Keepメモ title fallback, and incoming-event vs history-load merging.
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type LineBackend, type MessageDto } from "../src/backend/types";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_UI } from "../src/state/settings";
import {
  canReplyToMessage, replyQuotePreview, TalkRoom, type IncomingEvent,
} from "../src/ui/TalkRoom";

const PROFILE = { mid: "u-self", displayName: "自分" };
const FRIENDS = [
  { mid: "u-a", displayName: "相手A", isFriend: true },
  { mid: "u-b", displayName: "相手B", isFriend: true },
];
const CHAT = { mid: "c-room", type: "group" as const, name: "グループ", unreadCount: 0, memberCount: 3 };
const PREVIEW = "data:image/svg+xml;utf8,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
const T0 = new Date(2026, 11, 21, 12, 0, 0).getTime();

let seq = 0;
function msg(partial: Partial<MessageDto>): MessageDto {
  seq += 1;
  return {
    id: `m-${seq}`,
    chatMid: "c-room",
    fromMid: "u-a",
    kind: "text",
    createdAt: T0 + seq * 60_000,
    e2eeState: "decrypted",
    ...partial,
  };
}

interface Fake {
  backend: LineBackend;
  stickerSends: { chatMid: string; packageId: string; stickerId: string; replyToId?: string }[];
  uploads: { chatMid: string; file: File }[];
}

function fakeBackend(
  messages: MessageDto[],
  opts: { page?: () => Promise<{ messages: MessageDto[] }> } = {},
): Fake {
  const stickerSends: Fake["stickerSends"] = [];
  const uploads: Fake["uploads"] = [];
  const backend = {
    kind: "mock",
    listMessages: opts.page ?? (async () => ({ messages })),
    listSquareMessages: opts.page ?? (async () => ({ messages })),
    markRead: async () => {},
    react: async () => {},
    listStickerPackages: async () => [{
      packageId: "1", name: "pkg",
      stickers: [{ stickerId: "7", imageUrl: PREVIEW }],
    }],
    sendSticker: async (chatMid: string, packageId: string, stickerId: string, options?: { replyToId?: string }) => {
      stickerSends.push({ chatMid, packageId, stickerId, replyToId: options?.replyToId });
      return msg({
        chatMid, fromMid: PROFILE.mid, kind: "sticker",
        sticker: { packageId, stickerId, imageUrl: PREVIEW },
        ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
      });
    },
    uploadMedia: async (chatMid: string, file: File) => {
      uploads.push({ chatMid, file });
      return msg({ chatMid, fromMid: PROFILE.mid, kind: "image", media: { fileName: file.name, size: file.size, previewUrl: PREVIEW } });
    },
  } as unknown as LineBackend;
  return { backend, stickerSends, uploads };
}

let container: HTMLDivElement | undefined;
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => "blob:mock") as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
  if (!(globalThis as { CSS?: unknown }).CSS) {
    (globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "\\$&") };
  }
});

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

async function mount(
  messages: MessageDto[],
  props: Partial<Parameters<typeof TalkRoom>[0]> = {},
  fakeOpts: Parameters<typeof fakeBackend>[1] = {},
) {
  const fake = fakeBackend(messages, fakeOpts);
  container = document.createElement("div");
  document.body.appendChild(container);
  const base = {
    backend: fake.backend, chatMid: "c-room", chat: CHAT, profile: PROFILE,
    friends: FRIENDS, ui: DEFAULT_UI,
    conn: { ...DEFAULT_SETTINGS, backendKind: "mock" as const, obsMode: "direct" as const },
    incoming: [] as IncomingEvent[], onBack: () => {}, onRead: () => {},
    ...props,
  };
  render(<TalkRoom {...base} />, container);
  await flush();
  const rerender = async (next: Partial<Parameters<typeof TalkRoom>[0]>) => {
    render(<TalkRoom {...base} {...next} />, container!);
    await flush();
  };
  return { el: container, rerender, ...fake };
}

const click = async (el: Element) => {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await flush();
};
const dblclick = async (el: Element) => {
  el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await flush();
};
const rowOf = (el: ParentNode, text: string) =>
  [...el.querySelectorAll(".msg-row")].find((r) => r.textContent?.includes(text));

describe("canReplyToMessage (official eligibility)", () => {
  it("text/image/video/sticker only; decrypted ok, ciphertext/unsent/local excluded", () => {
    expect(canReplyToMessage(msg({ text: "x" }))).toBe(true);
    expect(canReplyToMessage(msg({ kind: "image" }))).toBe(true);
    expect(canReplyToMessage(msg({ kind: "video" }))).toBe(true);
    expect(canReplyToMessage(msg({ kind: "sticker" }))).toBe(true);
    expect(canReplyToMessage(msg({ kind: "audio" }))).toBe(false);
    expect(canReplyToMessage(msg({ kind: "file" }))).toBe(false);
    expect(canReplyToMessage(msg({ kind: "location" }))).toBe(false);
    expect(canReplyToMessage(msg({ kind: "flex" }))).toBe(false);
    expect(canReplyToMessage(msg({ text: "x", e2eeState: "plain" }))).toBe(true);
    expect(canReplyToMessage(msg({ text: "x", e2eeState: "decrypted" }))).toBe(true);
    expect(canReplyToMessage(msg({ e2eeState: "failed" }))).toBe(false);
    expect(canReplyToMessage(msg({ e2eeState: "no-key" }))).toBe(false);
    expect(canReplyToMessage(msg({ text: "x", unsent: true }))).toBe(false);
    expect(canReplyToMessage(msg({ id: "local-1", text: "x" }))).toBe(false);
  });
});

describe("replyQuotePreview (official preview rules)", () => {
  it("preview line only when the original has text; kind wording + thumbnails", () => {
    expect(replyQuotePreview(msg({ text: "本文" }), "相手A", false))
      .toEqual({ text: "本文" });
    expect(replyQuotePreview(msg({ kind: "image", media: { previewUrl: PREVIEW } }), "相手A", false))
      .toEqual({ thumbKind: "image", thumbUrl: PREVIEW });
    expect(replyQuotePreview(msg({ kind: "image", text: "cap", media: { previewUrl: PREVIEW } }), "相手A", false).text)
      .toContain("画像を送信しました");
    expect(replyQuotePreview(msg({ kind: "video", text: "v", media: { previewUrl: PREVIEW } }), "相手A", false))
      .toMatchObject({ thumbKind: "video" });
    expect(replyQuotePreview(msg({ kind: "video", text: "v" }), "自分", true).text)
      .toBe("動画ファイルを送信しました。");
    expect(replyQuotePreview(msg({ kind: "sticker", text: "s", sticker: { packageId: "1", stickerId: "1", imageUrl: PREVIEW } }), "相手A", false))
      .toMatchObject({ thumbKind: "sticker", thumbUrl: PREVIEW });
    const audio = replyQuotePreview(msg({ kind: "audio", text: "a" }), "相手A", false);
    expect(audio.thumbKind).toBeUndefined();
    expect(audio.text).toContain("音声ファイル");
    expect(replyQuotePreview(msg({ kind: "file", text: "f" }), "相手A", false).text).toBe("[ファイル]");
    expect(replyQuotePreview(msg({ kind: "location", text: "住所" }), "相手A", false).text)
      .toContain("表示できません");
    expect(replyQuotePreview(msg({ kind: "system", text: "参加" }), "相手A", false).text).toBeUndefined();
    expect(replyQuotePreview(
      msg({ kind: "flex", text: "alt", flex: { altText: "代替テキスト", contents: {} } }),
      "相手A", false,
    ).text).toBe("代替テキスト");
  });

  it("a lone LINE emoji is sticker-treated: thumbnail, no preview line", () => {
    const quoted = msg({
      text: "(emoji)",
      decorations: [{ text: "(emoji)", emoji: { productId: "p", sticonId: "1", url: PREVIEW } }],
    });
    expect(replyQuotePreview(quoted, "相手A", false))
      .toEqual({ thumbUrl: PREVIEW, thumbKind: "sticker" });
  });
});

describe("reply display (official form)", () => {
  it("quote + body in one bubble; missing/unsent original is plain text", async () => {
    const original = msg({ text: "元の文章です" });
    const reply = msg({ fromMid: "u-b", text: "返信本文", replyToId: original.id });
    const unsentOriginal = msg({ text: "消える", unsent: true });
    const replyToUnsent = msg({ text: "取消済みへの返信", replyToId: unsentOriginal.id });
    const replyToMissing = msg({ text: "未取得への返信", replyToId: "m-nope" });
    const { el } = await mount([original, reply, unsentOriginal, replyToUnsent, replyToMissing]);

    const bubble = rowOf(el, "返信本文")!.querySelector(".bubble-reply")!;
    expect(bubble).toBeTruthy();
    const quote = bubble.querySelector("button.reply-origin")!;
    expect(quote.textContent).toContain("相手A");
    expect(quote.textContent).toContain("元の文章です");
    expect(bubble.querySelector(".reply-body")!.textContent).toContain("返信本文");
    expect(bubble.getAttribute("data-quoted-kind")).toBe("text");

    for (const text of ["取消済みへの返信", "未取得への返信"]) {
      const b = rowOf(el, text)!.querySelector(".bubble-reply")!;
      expect(b.querySelector("button.reply-origin")).toBeNull();
      expect(b.querySelector(".reply-origin-missing")!.textContent)
        .toContain("元のメッセージはありません");
      expect(b.textContent).not.toContain("消える");
    }
  });

  it("own reply + sticker reply forms", async () => {
    const original = msg({ text: "元" });
    const ownReply = msg({ fromMid: PROFILE.mid, text: "自分の返信", replyToId: original.id });
    const stickerReply = msg({
      kind: "sticker", replyToId: original.id,
      sticker: { packageId: "1", stickerId: "1", imageUrl: PREVIEW },
    });
    const { el } = await mount([original, ownReply, stickerReply]);
    expect(rowOf(el, "自分の返信")!.querySelector(".bubble-reply.bubble-own")).toBeTruthy();
    expect(el.querySelector(".bubble-reply-sticker")).toBeTruthy();
  });

  it("media quote carries a thumbnail (video overlay); file quote has none", async () => {
    const video = msg({ kind: "video", text: "動画", media: { previewUrl: PREVIEW, durationSec: 3 } });
    const file = msg({ kind: "file", text: "資料", media: { fileName: "a.pdf", size: 10 } });
    const { el } = await mount([
      video, msg({ text: "動画への返信", replyToId: video.id }),
      file, msg({ text: "ファイルへの返信", replyToId: file.id }),
    ]);
    const vq = rowOf(el, "動画への返信")!.querySelector(".reply-origin")!;
    expect(vq.querySelector('[data-thumb-kind="video"]')).toBeTruthy();
    expect(vq.querySelector(".reply-origin-video-overlay")).toBeTruthy();
    expect(vq.textContent).toContain("動画ファイル");
    const fq = rowOf(el, "ファイルへの返信")!.querySelector(".reply-origin")!;
    expect(fq.querySelector(".reply-origin-thumb")).toBeNull();
    expect(fq.textContent).toContain("[ファイル]");
  });
});

describe("reply start: menu restriction + double-click toast once", () => {
  it("menu shows リプライ only for eligible kinds", async () => {
    const file = msg({ kind: "file", text: "資料", media: { fileName: "a.pdf", size: 10 } });
    const text = msg({ text: "対象テキスト" });
    const { el } = await mount([file, text]);
    rowOf(el, "資料")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    expect(el.querySelector(".msg-menu")!.textContent).not.toContain("リプライ");
    await click(el.querySelector(".menu-backdrop")!);
    rowOf(el, "対象テキスト")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await flush();
    const item = [...el.querySelectorAll(".msg-menu button")]
      .find((b) => b.textContent?.trim() === "リプライ")!;
    expect(item).toBeTruthy();
    await click(item);
    expect(el.querySelector(".reply-target")!.textContent).toContain("対象テキスト");
  });

  it("double-click starts reply; guidance toast shows once only", async () => {
    const text = msg({ text: "ダブルクリック対象" });
    const { el } = await mount([text]);
    await dblclick(rowOf(el, "ダブルクリック対象")!);
    expect(el.querySelector(".reply-target")).toBeTruthy();
    expect(el.querySelector(".room-notice")!.textContent)
      .toContain("リプライするにはメッセージをダブルクリックしてください");
    await click(el.querySelector(".room-notice button")!);
    await click(el.querySelector(".reply-target-close")!);
    expect(el.querySelector(".reply-target")).toBeNull();
    await dblclick(rowOf(el, "ダブルクリック対象")!);
    expect(el.querySelector(".reply-target")).toBeTruthy();
    expect(el.querySelector(".room-notice")).toBeNull();
  });

  it("band auto-clears when the target is unsent", async () => {
    const text = msg({ text: "消える対象" });
    const { el, rerender } = await mount([text]);
    await dblclick(rowOf(el, "消える対象")!);
    expect(el.querySelector(".reply-target")).toBeTruthy();
    await rerender({
      incoming: [{ seq: 1, event: { type: "message-updated", message: { ...text, unsent: true, text: undefined } } }],
    });
    expect(el.querySelector(".reply-target")).toBeNull();
  });
});

describe("quote jump + shake + return bar", () => {
  it("clicking the quote centers + shakes the original; bar returns", async () => {
    const original = msg({ text: "ジャンプ先" });
    const filler = Array.from({ length: 6 }, (_, i) => msg({ text: `途中 ${i}` }));
    const reply = msg({ text: "ジャンプ元返信", replyToId: original.id });
    const { el } = await mount([original, ...filler, reply]);
    const quote = rowOf(el, "ジャンプ元返信")!.querySelector("button.reply-origin")!;
    await click(quote);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(rowOf(el, "ジャンプ先")!.className).toContain("reply-shake");
    // Simulate being scrolled away from the bottom: bar appears.
    const scroller = el.querySelector(".room-scroll") as HTMLElement;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 4000, configurable: true },
      clientHeight: { value: 500, configurable: true },
    });
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
    await flush();
    const bar = el.querySelector(".reply-return-bar")!;
    expect(bar.textContent).toContain("元のメッセージに戻る");
    await click(bar);
    expect(el.querySelector(".reply-return-bar")).toBeNull();
    expect(rowOf(el, "ジャンプ元返信")!.className).toContain("reply-shake");
  });
});

describe("quote jump through the virtual list", () => {
  it("original outside the rendered window: scrolls virtual list, then shakes", async () => {
    const original = msg({ text: "遠い元メッセージ" });
    const filler = Array.from({ length: 38 }, (_, i) => msg({ text: `埋め草 ${i}` }));
    const reply = msg({ text: "遠い引用への返信", replyToId: original.id });
    const { el } = await mount([original, ...filler, reply]);
    const scroller = el.querySelector(".room-scroll") as HTMLElement;
    scroller.scrollTop = 100_000;
    scroller.dispatchEvent(new Event("scroll"));
    await flush();
    // Window is now at the end: reply rendered, original not in DOM.
    expect(el.querySelector(`.msg-row[data-message-id="${original.id}"]`)).toBeNull();
    const quote = rowOf(el, "遠い引用への返信")!.querySelector("button.reply-origin")!;
    await click(quote);
    await flush();
    expect(scroller.scrollTop).toBeLessThan(1000);
    expect(el.querySelector(`.msg-row[data-message-id="${original.id}"]`)!.className).toContain("reply-shake");
  });
});

describe("sticker relation / media no-relation", () => {
  it("sticker send carries replyToId and clears the band", async () => {
    const text = msg({ text: "スタンプ返信対象" });
    const { el, stickerSends } = await mount([text]);
    await dblclick(rowOf(el, "スタンプ返信対象")!);
    const stickerBtn = el.querySelector('[aria-label="スタンプ"]')!;
    await click(stickerBtn);
    const pkgTab = [...el.querySelectorAll(".picker-tabs button")]
      .find((b) => b.textContent?.trim() === "pkg")!;
    await click(pkgTab);
    const cell = el.querySelector(".sticker-cell")!;
    expect(cell).toBeTruthy();
    await click(cell);
    expect(stickerSends).toEqual([
      { chatMid: "c-room", packageId: "1", stickerId: "7", replyToId: text.id },
    ]);
    expect(el.querySelector(".reply-target")).toBeNull();
    expect(el.querySelector(".bubble-reply-sticker")).toBeTruthy();
  });

  it("media send carries no relation and only clears the target", async () => {
    const text = msg({ text: "メディア返信対象" });
    const { el, uploads } = await mount([text]);
    await dblclick(rowOf(el, "メディア返信対象")!);
    expect(el.querySelector(".reply-target")).toBeTruthy();
    const input = el.querySelector(".file-input-hidden") as HTMLInputElement;
    const file = new File(["x"], "pic.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    const sendBtn = [...el.querySelectorAll("button")]
      .find((b) => b.textContent?.includes("送信（1件）"))!;
    await click(sendBtn);
    expect(uploads).toHaveLength(1);
    expect(el.querySelector(".reply-target")).toBeNull();
    const ownImage = [...el.querySelectorAll(".bubble")]
      .find((b) => b.querySelector('img[alt="pic.png"]'));
    expect(ownImage).toBeTruthy();
    expect(ownImage!.hasAttribute("data-reply-to")).toBe(false);
  });

  it("MockBackend sendSticker records replyToId (talk + square seeds exist)", async () => {
    const b = new MockBackend(DEFAULT_SETTINGS, { replyDelayMs: 60_000 });
    await b.loginWithToken("mock");
    const page = await b.listMessages("c-group-dev");
    const quotedKinds = new Set(
      page.messages.filter((m) => m.replyToId)
        .map((m) => page.messages.find((x) => x.id === m.replyToId)?.kind ?? "missing"),
    );
    expect(quotedKinds).toContain("text");
    expect(quotedKinds).toContain("image");
    expect(quotedKinds).toContain("video");
    expect(quotedKinds).toContain("sticker");
    expect(quotedKinds).toContain("file");
    expect(quotedKinds).toContain("missing");
    const target = page.messages[0];
    const sent = await b.sendSticker("c-group-dev", "1", "5", { replyToId: target.id });
    expect(sent.replyToId).toBe(target.id);
    b.dispose();
  });
});

describe("Keepメモ title fallback", () => {
  it("chatMid === profile.mid without a chat DTO shows Keepメモ", async () => {
    const { el } = await mount([], { chatMid: PROFILE.mid, chat: undefined });
    expect(el.querySelector(".room-name")!.textContent).toContain("Keepメモ");
  });
});

describe("incoming events render (load race)", () => {
  it("event message arriving during history load survives the load", async () => {
    const history = msg({ text: "履歴メッセージ" });
    let resolvePage!: (v: { messages: MessageDto[] }) => void;
    const pagePromise = new Promise<{ messages: MessageDto[] }>((r) => { resolvePage = r; });
    const { el, rerender } = await mount([], {}, { page: () => pagePromise });
    const live = msg({ text: "ロード中に届いた新着" });
    await rerender({ incoming: [{ seq: 1, event: { type: "message", message: live } }] });
    resolvePage({ messages: [history] });
    await flush();
    expect(el.textContent).toContain("履歴メッセージ");
    expect(el.textContent).toContain("ロード中に届いた新着");
  });

  it("event message renders in an open room (talk and square)", async () => {
    const base = msg({ text: "既存" });
    const talk = await mount([base]);
    const live = msg({ text: "新着トーク" });
    await talk.rerender({ incoming: [{ seq: 1, event: { type: "message", message: live } }] });
    expect(talk.el.textContent).toContain("新着トーク");
    render(null, container!);
    container!.remove();
    container = undefined;

    const square = await mount([base], { kind: "square" });
    const liveSq = msg({ text: "新着Square" });
    await square.rerender({ incoming: [{ seq: 1, event: { type: "message", message: liveSq } }] });
    expect(square.el.textContent).toContain("新着Square");
  });
});
