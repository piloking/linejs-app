// @vitest-environment jsdom
// Composer LINE emoji as inline images (2026-12-21): contenteditable
// DOM is the source of truth, serialization emits "(emoji)" +
// lineEmojis in DOM order so REPLACE metadata correspondence holds
// across deletion / mid-text insertion / multiple emoji / mentions.
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type LineBackend, type MessageDto } from "../src/backend/types";
import { DEFAULT_UI } from "../src/state/settings";
import {
  composerPositionAt, createComposerEmojiImg, loadDraftEmojis,
  renderComposerContent, serializeComposer, TalkRoom,
} from "../src/ui/TalkRoom";

const PROFILE = { mid: "u-self", displayName: "自分" };
const FRIENDS = [
  { mid: "u-a", displayName: "相手A", isFriend: true },
  { mid: "u-b", displayName: "相手B", isFriend: true },
];
const CHAT = { mid: "c-room", type: "group" as const, name: "グループ", unreadCount: 0, memberCount: 3 };

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
};

let container: HTMLDivElement | undefined;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

describe("serializeComposer / renderComposerContent", () => {
  it("round-trips text + emoji order, newlines included", () => {
    const root = document.createElement("div");
    renderComposerContent(root, "あ(emoji)い\nう(emoji)(emoji)え", [
      { productId: "p1", sticonId: "1" },
      { productId: "p2", sticonId: "2" },
      { productId: "p1", sticonId: "3" },
    ]);
    const imgs = [...root.querySelectorAll("img.composer-line-emoji")];
    expect(imgs).toHaveLength(3);
    expect(imgs[0].getAttribute("src"))
      .toBe("https://stickershop.line-scdn.net/sticonshop/v1/sticon/p1/android/1.png");
    expect(root.textContent).not.toContain("(emoji)");
    expect(serializeComposer(root)).toEqual({
      text: "あ(emoji)い\nう(emoji)(emoji)え",
      lineEmojis: [
        { productId: "p1", sticonId: "1" },
        { productId: "p2", sticonId: "2" },
        { productId: "p1", sticonId: "3" },
      ],
    });
  });

  it("deleting an emoji img drops exactly its entry", () => {
    const root = document.createElement("div");
    renderComposerContent(root, "(emoji)x(emoji)y(emoji)", [
      { productId: "p1", sticonId: "1" },
      { productId: "p1", sticonId: "2" },
      { productId: "p1", sticonId: "3" },
    ]);
    root.querySelectorAll("img")[0].remove();
    expect(serializeComposer(root)).toEqual({
      text: "x(emoji)y(emoji)",
      lineEmojis: [
        { productId: "p1", sticonId: "2" },
        { productId: "p1", sticonId: "3" },
      ],
    });
  });

  it("mid-text insertion keeps DOM order; surplus placeholders stay literal", () => {
    const root = document.createElement("div");
    renderComposerContent(root, "あい(emoji)", [{ productId: "p1", sticonId: "9" }]);
    const tail = (root.childNodes[0] as Text).splitText(1);
    root.insertBefore(
      createComposerEmojiImg(document, { productId: "p2", sticonId: "5" }),
      tail,
    );
    expect(serializeComposer(root)).toEqual({
      text: "あ(emoji)い(emoji)",
      lineEmojis: [
        { productId: "p2", sticonId: "5" },
        { productId: "p1", sticonId: "9" },
      ],
    });
    const literal = document.createElement("div");
    renderComposerContent(literal, "(emoji)と(emoji)", [{ productId: "p1", sticonId: "1" }]);
    expect(literal.querySelectorAll("img")).toHaveLength(1);
    expect(serializeComposer(literal).text).toBe("(emoji)と(emoji)");
    expect(serializeComposer(literal).lineEmojis).toHaveLength(1);
  });

  it("composerPositionAt maps serialized offsets around emoji", () => {
    const root = document.createElement("div");
    renderComposerContent(root, "あ(emoji)@相", [{ productId: "p1", sticonId: "1" }]);
    // "@" is at serialized offset 1 + 7 = 8.
    const at = composerPositionAt(root, 8);
    expect(at.node.textContent).toBe("@相");
    expect(at.offset).toBe(0);
    const end = composerPositionAt(root, 10);
    expect(end.offset).toBe(2);
  });

  it("loadDraftEmojis validates placeholder count", () => {
    localStorage.setItem("linejs-app:draft-emojis:c-room",
      JSON.stringify([{ productId: "p1", sticonId: "1" }]));
    expect(loadDraftEmojis("c-room", "あ(emoji)")).toEqual([{ productId: "p1", sticonId: "1" }]);
    expect(loadDraftEmojis("c-room", "あ(emoji)(emoji)")).toEqual([]);
    expect(loadDraftEmojis("c-room", "あ")).toEqual([]);
    localStorage.setItem("linejs-app:draft-emojis:c-room", "not json");
    expect(loadDraftEmojis("c-room", "(emoji)")).toEqual([]);
  });
});

interface Sent { chatMid: string; body: string; options?: Record<string, unknown> }

async function mount(ui = DEFAULT_UI) {
  const sent: Sent[] = [];
  let seq = 0;
  const backend = {
    kind: "mock",
    listMessages: async () => ({ messages: [] as MessageDto[] }),
    listSquareMessages: async () => ({ messages: [] as MessageDto[] }),
    markRead: async () => {},
    react: async () => {},
    listStickerPackages: async () => [{
      packageId: "p1", name: "絵文字pkg", emoji: true,
      stickers: [1, 2, 3].map((i) => ({
        stickerId: String(i),
        imageUrl: `https://stickershop.line-scdn.net/sticonshop/v1/sticon/p1/android/${i}.png`,
      })),
    }],
    sendText: async (chatMid: string, body: string, options?: Record<string, unknown>) => {
      sent.push({ chatMid, body, options });
      seq += 1;
      return {
        id: `m-${seq}`, chatMid, fromMid: "u-self", kind: "text", text: body,
        createdAt: Date.now(), e2eeState: "decrypted",
      } as MessageDto;
    },
  } as unknown as LineBackend;
  container = document.createElement("div");
  document.body.appendChild(container);
  render(
    <TalkRoom backend={backend} chatMid="c-room" chat={CHAT} profile={PROFILE}
      friends={FRIENDS} ui={ui}
      conn={{ ...DEFAULT_SETTINGS, backendKind: "mock" }}
      incoming={[]} onBack={() => {}} onRead={() => {}} />,
    container,
  );
  await flush();
  const editor = container.querySelector<HTMLDivElement>(".composer-input")!;
  return { el: container, editor, sent };
}

/** Type plain text at the end of the composer and fire input. */
async function typeText(editor: HTMLDivElement, text: string) {
  editor.focus();
  const node = document.createTextNode(text);
  editor.appendChild(node);
  const sel = document.getSelection()!;
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
}

async function insertEmojiFromPicker(el: HTMLElement, stickerId: string) {
  const emojiBtn = [...el.querySelectorAll<HTMLButtonElement>(".composer-btn")]
    .find((b) => b.getAttribute("aria-expanded") !== null
      && b.querySelector("svg") && b.getAttribute("aria-label")?.includes("絵文字"));
  // Fall back to the last composer action button (emoji) if i18n differs.
  // The button toggles, so only click it when the picker is closed.
  if (!el.querySelector(".picker-emoji")) {
    (emojiBtn ?? el.querySelectorAll<HTMLButtonElement>(".composer-actions .composer-btn")[2]).click();
    await flush();
  }
  const cell = el.querySelector<HTMLButtonElement>(
    `.line-emoji-cell[aria-label="LINE絵文字 ${stickerId}"]`);
  expect(cell, `emoji cell ${stickerId}`).toBeTruthy();
  cell!.click();
  await flush();
}

describe("TalkRoom composer emoji", () => {
  it("inserts emoji as image, sends body + lineEmojis in order", async () => {
    const { el, editor, sent } = await mount();
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(editor.dataset.empty).toBe("true");

    await typeText(editor, "あ");
    await insertEmojiFromPicker(el, "1");
    await typeText(editor, "い");
    await insertEmojiFromPicker(el, "2");

    const imgs = [...editor.querySelectorAll("img.composer-line-emoji")];
    expect(imgs).toHaveLength(2);
    expect(imgs.map((i) => i.getAttribute("data-sticon-id"))).toEqual(["1", "2"]);
    expect(editor.textContent).toBe("あい");
    expect(editor.dataset.empty).toBe("false");

    el.querySelector<HTMLButtonElement>(".composer-send")!.click();
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe("あ(emoji)い(emoji)");
    expect(sent[0].options?.lineEmojis).toEqual([
      { productId: "p1", sticonId: "1" },
      { productId: "p1", sticonId: "2" },
    ]);
    // Composer cleared after send.
    expect(editor.querySelectorAll("img")).toHaveLength(0);
    expect(editor.textContent).toBe("");
    expect(editor.dataset.empty).toBe("true");
  });

  it("deleting the first emoji keeps the rest aligned on send", async () => {
    const { el, editor, sent } = await mount();
    await insertEmojiFromPicker(el, "1");
    await typeText(editor, "x");
    await insertEmojiFromPicker(el, "3");
    editor.querySelector("img")!.remove();
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    el.querySelector<HTMLButtonElement>(".composer-send")!.click();
    await flush();
    expect(sent[0].body).toBe("x(emoji)");
    expect(sent[0].options?.lineEmojis).toEqual([{ productId: "p1", sticonId: "3" }]);
  });

  it("mention completion works alongside emoji", async () => {
    const { el, editor, sent } = await mount();
    await insertEmojiFromPicker(el, "2");
    await typeText(editor, "@相");
    const candidate = [...el.querySelectorAll<HTMLButtonElement>(".mention-complete button")]
      .find((b) => b.textContent?.includes("相手A"));
    expect(candidate).toBeTruthy();
    candidate!.click();
    await flush();
    expect(editor.querySelectorAll("img.composer-line-emoji")).toHaveLength(1);
    expect(editor.textContent).toContain("@相手A ");
    el.querySelector<HTMLButtonElement>(".composer-send")!.click();
    await flush();
    expect(sent[0].body).toBe("(emoji)@相手A");
    expect(sent[0].options?.lineEmojis).toEqual([{ productId: "p1", sticonId: "2" }]);
    expect(sent[0].options?.mentions).toEqual([{ mid: "u-a", name: "相手A" }]);
  });

  it("Enter sends, Shift+Enter breaks line, IME Enter does not send", async () => {
    const { editor, sent } = await mount();
    await typeText(editor, "あ");
    const imeEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(imeEnter, "isComposing", { value: true });
    editor.dispatchEvent(imeEnter);
    await flush();
    expect(sent).toHaveLength(0);

    editor.dispatchEvent(new KeyboardEvent("keydown",
      { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
    await flush();
    expect(sent).toHaveLength(0);
    expect(serializeComposer(editor).text).toBe("あ\n");

    await typeText(editor, "い");
    editor.dispatchEvent(new KeyboardEvent("keydown",
      { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe("あ\nい");
  });

  it("restores draft emoji as images and sends them", async () => {
    localStorage.setItem("linejs-app:draft:c-room", "下書き(emoji)です");
    localStorage.setItem("linejs-app:draft-emojis:c-room",
      JSON.stringify([{ productId: "p1", sticonId: "3" }]));
    const { el, editor, sent } = await mount();
    const imgs = [...editor.querySelectorAll("img.composer-line-emoji")];
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("data-sticon-id")).toBe("3");
    expect(editor.textContent).toBe("下書きです");
    el.querySelector<HTMLButtonElement>(".composer-send")!.click();
    await flush();
    expect(sent[0].body).toBe("下書き(emoji)です");
    expect(sent[0].options?.lineEmojis).toEqual([{ productId: "p1", sticonId: "3" }]);
  });

  it("ctrl-enter mode: Enter breaks line, Ctrl+Enter sends", async () => {
    const { editor, sent } = await mount({ ...DEFAULT_UI, sendKey: "ctrl-enter" });
    await typeText(editor, "あ");
    editor.dispatchEvent(new KeyboardEvent("keydown",
      { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(sent).toHaveLength(0);
    expect(serializeComposer(editor).text).toBe("あ\n");
    await typeText(editor, "い");
    editor.dispatchEvent(new KeyboardEvent("keydown",
      { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe("あ\nい");
  });

  it("paste inserts plain text only", async () => {
    const { editor, sent } = await mount();
    editor.focus();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        files: [],
        getData: (type: string) => (type === "text/plain" ? "貼り付け\n2行目" : "<b>html</b>"),
      },
    });
    editor.dispatchEvent(paste);
    await flush();
    expect(serializeComposer(editor).text).toBe("貼り付け\n2行目");
    expect(editor.querySelector("b")).toBeNull();
    editor.dispatchEvent(new KeyboardEvent("keydown",
      { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(sent[0].body).toBe("貼り付け\n2行目");
  });

  it("literal (emoji) typed by hand does not steal the mapping", async () => {
    const { el, editor, sent } = await mount();
    await typeText(editor, "(emoji)");
    await insertEmojiFromPicker(el, "1");
    el.querySelector<HTMLButtonElement>(".composer-send")!.click();
    await flush();
    expect(sent[0].body).toBe("(emoji)(emoji)");
    // Count mismatch: no REPLACE metadata rather than a shifted one.
    expect(sent[0].options?.lineEmojis).toBeUndefined();
  });
});
