// @vitest-environment jsdom
// Media UI (2026-12-21): official-extension layout (image_group grid,
// thumbnail button_view -> mediaViewPopup viewer, video/audio/file
// tiles, selection mode) + 保存 | 名前を付けて保存 | 転送 action row.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type LineBackend, type MessageDto } from "../src/backend/types";
import { DEFAULT_UI } from "../src/state/settings";
import {
  buildMessageRows, defaultMediaFileName, saveMediaAs,
} from "../src/ui/Media";
import { TalkRoom } from "../src/ui/TalkRoom";

const PROFILE = { mid: "u-self", displayName: "自分" };
const FRIENDS = [
  { mid: "u-a", displayName: "相手A", isFriend: true },
  { mid: "u-b", displayName: "相手B", isFriend: true },
];
const CHAT = {
  mid: "c-room", type: "user" as const, name: "相手A", unreadCount: 0,
};
const PREVIEW = "data:image/svg+xml;utf8,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='320'%20height='240'%3E%3C/svg%3E";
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
const image = (partial: Partial<MessageDto> = {}) => msg({
  kind: "image",
  media: { fileName: "photo.jpg", size: 12345, previewUrl: PREVIEW },
  ...partial,
});

interface FakeBackend {
  backend: LineBackend;
  uploads: { chatMid: string; file: File }[];
  downloads: MessageDto[];
}

function fakeBackend(messages: MessageDto[]): FakeBackend {
  const uploads: FakeBackend["uploads"] = [];
  const downloads: MessageDto[] = [];
  const backend = {
    kind: "mock",
    listMessages: async () => ({ messages }),
    listSquareMessages: async () => ({ messages }),
    markRead: async () => {},
    react: async () => {},
    listChats: async () => [
      CHAT,
      { mid: "c-dest", type: "group", name: "転送先グループ", memberCount: 3, unreadCount: 0 },
    ],
    listSquareChats: async () => [
      { mid: "m-square-chat", squareMid: "s-1", name: "Squareトーク", unreadCount: 0 },
    ],
    listSquares: async () => [{ mid: "s-1", name: "Square本体" }],
    downloadMedia: async (m: MessageDto) => {
      downloads.push(m);
      const type = m.kind === "image" ? "image/jpeg"
        : m.kind === "video" ? "video/mp4"
        : m.kind === "audio" ? "audio/mpeg" : "application/pdf";
      return new Blob(["media-bytes"], { type });
    },
    uploadMedia: async (chatMid: string, file: File) => {
      uploads.push({ chatMid, file });
      return msg({ chatMid, fromMid: PROFILE.mid, kind: "file", media: { fileName: file.name, size: file.size } });
    },
  } as unknown as LineBackend;
  return { backend, uploads, downloads };
}

let container: HTMLDivElement | undefined;
let anchorDownloads: { href: string; download: string }[] = [];
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 5));
};

beforeEach(() => {
  anchorDownloads = [];
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:mock-${++n}`) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    anchorDownloads.push({ href: this.href, download: this.download });
  });
});

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
  delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
});

async function mount(messages: MessageDto[], obsMode: "direct" | "disabled" = "direct") {
  const fake = fakeBackend(messages);
  container = document.createElement("div");
  document.body.appendChild(container);
  render(
    <TalkRoom
      backend={fake.backend} chatMid="c-room" chat={CHAT} profile={PROFILE}
      friends={FRIENDS} ui={DEFAULT_UI}
      conn={{ ...DEFAULT_SETTINGS, backendKind: "mock", obsMode }}
      incoming={[]} onBack={() => {}} onRead={() => {}}
    />,
    container,
  );
  await flush();
  return { el: container, ...fake };
}

const buttonsByText = (root: ParentNode, text: string) =>
  [...root.querySelectorAll("button")].filter((b) => b.textContent?.trim() === text);

describe("buildMessageRows (image_group bundling)", () => {
  it("bundles consecutive same-sender images; breaks on text/sender/day/caption/reply/unsent", () => {
    const a1 = image(); const a2 = image(); const a3 = image();
    const text = msg({ text: "hi" });
    const b1 = image({ fromMid: "u-b" });
    const captioned = image({ text: "caption" });
    const reply = image({ replyToId: a1.id });
    const unsent = image({ unsent: true });
    const nextDay = image({ createdAt: T0 + 24 * 3600_000 });
    const rows = buildMessageRows([a1, a2, a3, text, b1, captioned, reply, unsent, nextDay]);
    expect(rows.map((r) => r.map((m) => m.id))).toEqual([
      [a1.id, a2.id, a3.id],
      [text.id],
      [b1.id],
      [captioned.id],
      [reply.id],
      [unsent.id],
      [nextDay.id],
    ]);
  });
});

describe("media message layout", () => {
  it("image_group grid, no always-visible 表示/ダウンロード buttons, action row present", async () => {
    const { el } = await mount([image(), image(), image(), msg({ text: "いいね" })]);
    const group = el.querySelector(".image-group");
    expect(group).toBeTruthy();
    expect(group?.querySelectorAll(".media-image-tile")).toHaveLength(3);
    expect(buttonsByText(el, "表示")).toHaveLength(0);
    expect(buttonsByText(el, "ダウンロード")).toHaveLength(0);
    const row = el.querySelector(".media-action-row");
    expect(row?.textContent).toContain("保存");
    expect(row?.textContent).toContain("名前を付けて保存");
    expect(row?.textContent).toContain("転送");
    expect(row?.textContent).toContain("|");
    // Bubble-less media.
    expect(el.querySelector(".bubble-media")).toBeTruthy();
  });

  it("video tile (play + duration), audio player, file card with hover overlay", async () => {
    const { el } = await mount([
      msg({ kind: "video", media: { fileName: "clip.mp4", size: 999, durationSec: 65, previewUrl: PREVIEW } }),
      msg({ kind: "audio", media: { fileName: "voice.m4a", size: 999, durationSec: 12 } }),
      msg({ kind: "file", media: { fileName: "report.pdf", size: 2048 } }),
    ]);
    expect(el.querySelector(".media-video-tile .media-play-button")).toBeTruthy();
    expect(el.querySelector(".media-video-tile .media-play-time")?.textContent).toBe("1:05");
    expect(el.querySelector(".media-audio-player")).toBeTruthy();
    expect(el.querySelector(".media-audio-time")?.textContent).toContain("0:12");
    expect(el.querySelector(".media-audio-progress")).toBeTruthy();
    const card = el.querySelector(".media-file-card");
    expect(card?.querySelector(".media-file-name")?.textContent).toBe("report.pdf");
    expect(card?.querySelector(".media-file-size")?.textContent).toContain("2.0 KB");
    expect(card?.querySelector(".media-file-download-overlay")?.textContent).toContain("ダウンロード");
    expect(el.querySelectorAll(".media-action-row")).toHaveLength(3);
  });

  it("OBS disabled: no action row, placeholder reason, audio disabled", async () => {
    const { el } = await mount([
      image({ media: { fileName: "photo.jpg", size: 1 } }),
      msg({ kind: "audio", media: { durationSec: 5 } }),
    ], "disabled");
    expect(el.querySelector(".media-action-row")).toBeNull();
    expect(el.querySelector(".media-image-placeholder")?.textContent).toContain("OBS無効");
    expect((el.querySelector(".media-audio-button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("media viewer", () => {
  it("thumbnail click opens viewer: meta, gallery, reactions, prev/next, Esc", async () => {
    const first = image({ reactions: [{ mid: "u-b", reaction: "❤️" }, { mid: "u-self", reaction: "❤️" }] });
    const { el } = await mount([
      first,
      msg({ kind: "video", media: { fileName: "clip.mp4", durationSec: 9, previewUrl: PREVIEW } }),
    ]);
    (el.querySelector(".media-view-button") as HTMLButtonElement).click();
    await flush();
    const viewer = el.querySelector(".media-viewer");
    expect(viewer).toBeTruthy();
    expect(viewer?.querySelector(".media-info-name")?.textContent).toContain("相手A");
    expect(viewer?.querySelector(".media-info-meta")?.textContent).toContain("12:");
    expect(viewer?.querySelectorAll(".media-gallery .media-thumb")).toHaveLength(2);
    const icons = viewer?.querySelectorAll(
      ".media-viewer-reactions .reaction-icon img.reaction-img");
    expect(icons).toHaveLength(2);
    expect(icons?.[0].getAttribute("data-reaction-type")).toBe("LOVE");
    expect(viewer?.querySelector(".media-viewer-reactions")?.textContent)
      .not.toContain("2");
    expect(buttonsByText(viewer!, "ダウンロード")).toHaveLength(1);
    expect((viewer?.querySelector(".button-prev") as HTMLButtonElement).disabled).toBe(true);
    (viewer?.querySelector(".button-next") as HTMLButtonElement).click();
    await flush();
    expect(el.querySelector(".media-counter")?.textContent).toContain("2 / 2");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(el.querySelector(".media-viewer")).toBeNull();
  });

  it("viewer stays dark: theme .popup background must not override it", () => {
    // Regression: the theme section's later `.popup { background:
    // var(--popup-bg) }` matched the viewer (class includes popup) at
    // equal specificity, turning its background light while the header
    // text/close button stayed white (invisible).
    const css = readFileSync(join(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.media-viewer\.popup\s*\{[^}]*background: #1f1f1f/);
    expect(css).toMatch(/\.popup:not\(\.media-viewer\)[^{]*\{[^}]*background: var\(--popup-bg\)/);
    expect(css).not.toMatch(/(^|\n)\.popup, \.profile-modal \{ background: var\(--popup-bg\); \}/);
    expect(css).toMatch(/\.media-viewer-close:hover \{ background: rgba\(255, 255, 255, 0\.16\); \}/);
  });
});

describe("selection mode", () => {
  it("message menu entry, checkbox toggle, bulk download", async () => {
    const { el } = await mount([image(), image(), msg({ text: "x" })]);
    const tile = el.querySelector(".media-image-tile") as HTMLElement;
    tile.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    await flush();
    const selectBtn = buttonsByText(el, "メディアを選択")[0];
    expect(selectBtn).toBeTruthy();
    selectBtn.click();
    await flush();
    expect(el.querySelector(".media-select-bar")?.textContent).toContain("1件選択中");
    expect(el.querySelectorAll(".media-select-checkbox")).toHaveLength(2);
    expect(el.querySelector(".media-select-checkbox.checked")).toBeTruthy();
    expect(el.querySelector(".media-select-dim")).toBeTruthy();
    // Action row hides while selecting.
    expect(el.querySelector(".media-action-row")).toBeNull();
    const tiles = el.querySelectorAll(".media-image-tile");
    (tiles[1] as HTMLElement).click();
    await flush();
    expect(el.querySelector(".media-select-bar")?.textContent).toContain("2件選択中");
    buttonsByText(el, "一括ダウンロード")[0].click();
    await new Promise((r) => setTimeout(r, 900));
    await flush();
    expect(anchorDownloads).toHaveLength(2);
    expect(el.querySelector(".media-select-bar")).toBeNull();
  });
});

describe("保存 | 名前を付けて保存 | 転送", () => {
  it("保存 downloads with the default name", async () => {
    const { el } = await mount([
      msg({ kind: "file", media: { fileName: "report.pdf", size: 2048 } }),
    ]);
    buttonsByText(el, "保存")[0].click();
    await flush();
    expect(anchorDownloads).toHaveLength(1);
    expect(anchorDownloads[0].download).toBe("report.pdf");
  });

  it("名前を付けて保存 falls back to a name dialog without showSaveFilePicker", async () => {
    const { el } = await mount([
      msg({ kind: "file", media: { fileName: "report.pdf", size: 2048 } }),
    ]);
    buttonsByText(el, "名前を付けて保存")[0].click();
    await flush();
    const input = el.querySelector(".media-saveas-input") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("report.pdf");
    input.value = "renamed.pdf";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    const saveButtons = buttonsByText(el, "保存");
    saveButtons[saveButtons.length - 1].click();
    await flush();
    expect(anchorDownloads.map((d) => d.download)).toEqual(["renamed.pdf"]);
  });

  it("転送 picks a Talk/Square destination and re-uploads via uploadMedia", async () => {
    const { el, uploads } = await mount([
      msg({ kind: "file", media: { fileName: "report.pdf", size: 2048 } }),
    ]);
    buttonsByText(el, "転送")[0].click();
    await flush();
    expect(el.querySelector(".forward-sections")?.textContent).toContain("トーク");
    expect(el.querySelector(".forward-sections")?.textContent).toContain("オープンチャット");
    const dest = el.querySelector('[data-mid="c-dest"].forward-row') as HTMLButtonElement;
    expect(dest).toBeTruthy();
    dest.click();
    await flush();
    expect(uploads).toHaveLength(1);
    expect(uploads[0].chatMid).toBe("c-dest");
    expect(uploads[0].file.name).toBe("report.pdf");
    expect(el.querySelector(".room-notice")?.textContent).toContain("転送しました");
  });

  it("saveMediaAs uses showSaveFilePicker when available", async () => {
    const written: Blob[] = [];
    const picker = vi.fn(async () => ({
      createWritable: async () => ({
        write: async (data: Blob) => { written.push(data); },
        close: async () => {},
      }),
    }));
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = picker;
    const { backend } = fakeBackend([]);
    const ok = await saveMediaAs(backend, image());
    expect(ok).toBe(true);
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: "photo.jpg" }));
    expect(written).toHaveLength(1);
  });

  it("defaultMediaFileName adds an extension from the blob type", () => {
    const m = image({ media: {} });
    expect(defaultMediaFileName(m, new Blob(["x"], { type: "image/png" })))
      .toBe(`画像-${m.id}.png`);
  });
});
