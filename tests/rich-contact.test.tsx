// @vitest-environment jsdom
// RICH (17) / CONTACT (13) display (design TICKET-RICH-CONTACT §3,
// decisions 10-14): DTO extraction, rich scene model + action
// policy, contact card tap -> getProfileByMid -> ProfileModal
// (failure: notice, no modal), vCard popup, normalize/export,
// mock seeds.
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS, messageSummaryText,
  type LineBackend, type MessageDto,
} from "../src/backend/types";
import { messageToDto } from "../src/backend/linejs/dto";
import { MockBackend } from "../src/backend/mock";
import { toLineMessage } from "../src/extensions/normalize";
import { DEFAULT_UI } from "../src/state/settings";
import { isRichImageUrl, RichMessageView, richSceneModel } from "../src/ui/RichMessage";
import { replyQuotePreview, TalkRoom, vCardRows, type IncomingEvent } from "../src/ui/TalkRoom";
import { exportMessageBody } from "../src/ui/talk-export";

const raw = (over: Record<string, unknown>) => ({
  id: "1", from: "u1", to: "c1", toType: "GROUP",
  createdTime: 1700000000000, hasContent: true, contentMetadata: {}, ...over,
}) as never;

const MARKUP = {
  canvas: { width: 1040, height: 650, initialScene: "scene1" },
  images: { image1: { x: 0, y: 0, w: 1040, h: 650, imageUrl: "https://example.com/rich.png" } },
  actions: {
    web1: { type: "web", params: { linkUri: "https://example.com/" } },
    clip1: { type: "clipboard", params: { clipboardText: "コピー対象" } },
    send1: { type: "sendMessage", params: { text: "送信されない" } },
    post1: { type: "postback", params: { linkUri: "https://example.com/pb" } },
    trans1: { type: "transition", params: { nextScene: "scene2" } },
    app1: { type: "app", params: {} },
  },
  scenes: {
    scene1: {
      draws: [{ image: "image1" }],
      listeners: [
        { type: "touch", action: "web1", params: { value: [0, 0, 520, 325] } },
        { type: "touch", action: "clip1", params: { value: [520, 0, 1040, 325] } },
        { type: "touch", action: "send1", params: { value: [0, 325, 520, 650] } },
        { type: "touch", action: "post1", params: { value: [520, 325, 1040, 650] } },
      ],
    },
    scene2: { draws: [], listeners: [] },
  },
};

let seq = 0;
function msg(partial: Partial<MessageDto>): MessageDto {
  seq += 1;
  return {
    id: `m-${seq}`, chatMid: "c-room", fromMid: "u-a", kind: "text",
    createdAt: 1700000000000 + seq * 60_000, e2eeState: "plain", ...partial,
  };
}

describe("dto: CONTACT / RICH extraction", () => {
  it("contact mid form keeps mid + displayName, text mirrors name", () => {
    const dto = messageToDto(raw({
      contentType: "CONTACT",
      contentMetadata: { mid: "u-aoi", displayName: "佐藤 葵" },
    }), { chatMid: "c1", e2eeState: "plain" });
    expect(dto.kind).toBe("contact");
    expect(dto.contact).toEqual({ mid: "u-aoi", displayName: "佐藤 葵", vCard: undefined });
    expect(dto.text).toBe("佐藤 葵");
    expect(messageSummaryText(dto)).toBe("佐藤 葵");
  });

  it("contact vCard form keeps vCard (numeric contentType 13)", () => {
    const dto = messageToDto(raw({
      contentType: 13,
      contentMetadata: { displayName: "電話帳 太郎", vCard: "BEGIN:VCARD\nFN:電話帳 太郎\nEND:VCARD" },
    }), { chatMid: "c1", e2eeState: "plain" });
    expect(dto.kind).toBe("contact");
    expect(dto.contact?.mid).toBeUndefined();
    expect(dto.contact?.vCard).toContain("FN:電話帳 太郎");
  });

  it("rich (RICH and 17): markup parsed, ALT_TEXT into text", () => {
    for (const contentType of ["RICH", 17]) {
      const dto = messageToDto(raw({
        contentType,
        contentMetadata: {
          DOWNLOAD_URL: "https://example.com/dl",
          MARKUP_JSON: JSON.stringify(MARKUP),
          ALT_TEXT: "代替テキスト",
          SPEC_REV: "1",
        },
      }), { chatMid: "c1", e2eeState: "plain" });
      expect(dto.kind).toBe("rich");
      expect(dto.rich?.altText).toBe("代替テキスト");
      expect(dto.rich?.downloadUrl).toBe("https://example.com/dl");
      expect(dto.rich?.markup).toEqual(MARKUP);
      expect(dto.text).toBe("代替テキスト");
    }
  });

  it("rich broken MARKUP_JSON: markup undefined, ALT_TEXT kept", () => {
    const dto = messageToDto(raw({
      contentType: 17,
      contentMetadata: { MARKUP_JSON: "{broken", ALT_TEXT: "壊れた代替" },
    }), { chatMid: "c1", e2eeState: "plain" });
    expect(dto.kind).toBe("rich");
    expect(dto.rich?.markup).toBeUndefined();
    expect(dto.text).toBe("壊れた代替");
    expect(messageSummaryText(msg({ kind: "rich" }))).toBe("[リッチメッセージ]");
  });
});

describe("richSceneModel", () => {
  it("initialScene draws + listeners with canvas geometry", () => {
    const model = richSceneModel({ altText: "a", markup: MARKUP });
    expect(model?.canvasWidth).toBe(1040);
    expect(model?.draws).toEqual([
      { url: "https://example.com/rich.png", x: 0, y: 0, w: 1040, h: 650 },
    ]);
    expect(model?.listeners.map((l) => l.type))
      .toEqual(["web", "clipboard", "sendMessage", "postback"]);
  });

  it("downloadUrl fallback is DOWNLOAD_URL/<canvas width>", () => {
    const markup = structuredClone(MARKUP) as typeof MARKUP;
    delete (markup.images.image1 as { imageUrl?: string }).imageUrl;
    const model = richSceneModel(
      { altText: "a", downloadUrl: "https://example.com/dl/", markup });
    expect(model?.draws[0].url).toBe("https://example.com/dl/1040");
  });

  it("expired / non-https / structurally broken markup falls back (null)", () => {
    expect(richSceneModel(
      { altText: "a", markup: { ...MARKUP, expireAt: 1700000000000 } }, 1700000001000,
    )).toBeNull();
    // Seconds form is normalized to ms before comparing.
    expect(richSceneModel(
      { altText: "a", markup: { ...MARKUP, expireAt: 1700000000 } }, 1700000001000,
    )).toBeNull();
    expect(richSceneModel(
      { altText: "a", markup: { ...MARKUP, expireAt: 1900000000000 } }, 1700000001000,
    )).not.toBeNull();
    const http = structuredClone(MARKUP) as typeof MARKUP;
    http.images.image1.imageUrl = "http://example.com/rich.png";
    expect(richSceneModel({ altText: "a", markup: http })).toBeNull();
    expect(richSceneModel({ altText: "a", markup: undefined })).toBeNull();
    expect(richSceneModel({ altText: "a", markup: { canvas: { width: 1, height: 1 } } }))
      .toBeNull();
  });

  it("image URLs: https, plus http localhost / 127.0.0.1 only (mock seed)", () => {
    // Allowed: https anywhere; http only for the local mock hosts.
    for (const url of [
      "https://example.com/rich.png",
      "http://localhost:8917/mock/rich/basic.png",
      "http://127.0.0.1:8917/mock/rich/basic.png",
      "http://127.0.0.1/mock/rich",
    ]) expect(isRichImageUrl(url), url).toBe(true);
    // Rejected: other http, other schemes, host-spoofing shapes.
    for (const url of [
      "http://example.com/rich.png",
      "http://localhost.evil.example/rich.png",
      "http://127.0.0.1.evil.example/rich.png",
      "http://localhost@evil.example/rich.png",
      "http://192.168.0.1/rich.png",
      "javascript:window.__richXss=1",
      "data:image/png;base64,iVBORw0KGgo=",
      "//example.com/rich.png",
      "not a url",
      "",
      undefined,
      42,
    ]) expect(isRichImageUrl(url), String(url)).toBe(false);

    // The mock-seed shape renders: http://127.0.0.1 imageUrl and
    // DOWNLOAD_URL fallback both pass the gate.
    const local = structuredClone(MARKUP) as typeof MARKUP;
    local.images.image1.imageUrl = "http://127.0.0.1:8917/mock/rich/basic.png";
    expect(richSceneModel({ altText: "a", markup: local })?.draws[0].url)
      .toBe("http://127.0.0.1:8917/mock/rich/basic.png");
    const noImage = structuredClone(MARKUP) as typeof MARKUP;
    delete (noImage.images.image1 as { imageUrl?: string }).imageUrl;
    expect(richSceneModel({
      altText: "a", downloadUrl: "http://localhost:8917/mock/rich", markup: noImage,
    })?.draws[0].url).toBe("http://localhost:8917/mock/rich/1040");
    // ...while a non-local http DOWNLOAD_URL still falls back.
    expect(richSceneModel({
      altText: "a", downloadUrl: "http://example.com/dl", markup: noImage,
    })).toBeNull();
  });

  it("video preview is kept for display-only rendering", () => {
    const markup = structuredClone(MARKUP) as Record<string, unknown>;
    (markup.scenes as Record<string, Record<string, unknown>>).scene1.video = {
      previewImageUrl: "https://example.com/preview.png",
    };
    const model = richSceneModel({ altText: "a", markup });
    expect(model?.videoPreviewUrl).toBe("https://example.com/preview.png");
  });
});

describe("normalize / export / quote preview", () => {
  it("rich -> RICH + metadata, contact metadata rebuilt", () => {
    const rich = toLineMessage(msg({
      kind: "rich", text: "代替",
      rich: { altText: "代替", downloadUrl: "https://example.com/dl", markup: MARKUP },
    }));
    expect(rich.contentType).toBe("RICH");
    expect(rich.contentMetadata.ALT_TEXT).toBe("代替");
    expect(rich.contentMetadata.DOWNLOAD_URL).toBe("https://example.com/dl");
    expect(JSON.parse(rich.contentMetadata.MARKUP_JSON)).toEqual(MARKUP);

    const contact = toLineMessage(msg({
      kind: "contact", text: "佐藤 葵",
      contact: { mid: "u-aoi", displayName: "佐藤 葵" },
    }));
    expect(contact.contentType).toBe("CONTACT");
    expect(contact.contentMetadata).toMatchObject({ mid: "u-aoi", displayName: "佐藤 葵" });
  });

  it("export labels and rich quote preview use ALT_TEXT", () => {
    expect(exportMessageBody(msg({ kind: "rich", rich: { altText: "代替" } }))).toBe("代替");
    expect(exportMessageBody(msg({ kind: "rich" }))).toBe("リッチメッセージ");
    expect(exportMessageBody(msg({
      kind: "contact", contact: { displayName: "佐藤 葵" },
    }))).toBe("連絡先: 佐藤 葵");
    expect(replyQuotePreview(
      msg({ kind: "rich", rich: { altText: "代替テキスト" } }), "相手A", false,
    ).text).toBe("代替テキスト");
  });

  it("vCardRows parses FN/TEL/EMAIL and drops BEGIN/VERSION/END", () => {
    expect(vCardRows(
      "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:電話帳 太郎\r\nTEL;TYPE=CELL:090-0000-0000\r\nEMAIL:taro@example.com\r\nEND:VCARD",
    )).toEqual([
      { label: "名前", value: "電話帳 太郎" },
      { label: "電話", value: "090-0000-0000" },
      { label: "メール", value: "taro@example.com" },
    ]);
  });
});

let container: HTMLDivElement | undefined;
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 5));
};
const click = async (el: Element) => {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await flush();
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  if (!(globalThis as { CSS?: unknown }).CSS) {
    (globalThis as { CSS?: unknown }).CSS = { escape: (s: string) => s };
  }
});
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

function mountRich(message: MessageDto) {
  const notices: string[] = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  render(<RichMessageView message={message} onNotice={(t) => notices.push(t)} />, container);
  return { el: container, notices };
}

describe("RichMessageView", () => {
  it("renders image + tap areas; sendMessage/postback notice only", async () => {
    const { el, notices } = mountRich(msg({
      kind: "rich", text: "代替", rich: { altText: "代替", markup: MARKUP },
    }));
    await flush();
    const img = el.querySelector("img.rich-draw") as HTMLImageElement;
    expect(img.src).toBe("https://example.com/rich.png");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    const areas = [...el.querySelectorAll("button.rich-listener")];
    expect(areas).toHaveLength(4);
    await click(areas[2]); // sendMessage
    await click(areas[3]); // postback
    expect(notices).toEqual([
      "リッチメッセージのアクション「sendMessage」は送信しません",
      "リッチメッセージのアクション「postback」は送信しません",
    ]);
  });

  it("clipboard copies + notice; transition/app unsupported notice", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText }, configurable: true,
    });
    const markup = structuredClone(MARKUP) as typeof MARKUP;
    markup.scenes.scene1.listeners = [
      { type: "touch", action: "clip1", params: { value: [0, 0, 520, 650] } },
      { type: "touch", action: "trans1", params: { value: [520, 0, 780, 650] } },
      { type: "touch", action: "app1", params: { value: [780, 0, 1040, 650] } },
    ];
    const { el, notices } = mountRich(msg({
      kind: "rich", rich: { altText: "代替", markup },
    }));
    await flush();
    const areas = [...el.querySelectorAll("button.rich-listener")];
    await click(areas[0]);
    expect(writeText).toHaveBeenCalledWith("コピー対象");
    await click(areas[1]);
    await click(areas[2]);
    expect(notices).toEqual([
      "コピーしました",
      "リッチメッセージのアクション「transition」は未対応です",
      "リッチメッセージのアクション「app」は未対応です",
    ]);
  });

  it("web action goes through handleLink; javascript: never opens", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const markup = structuredClone(MARKUP) as typeof MARKUP;
    (markup.actions.web1.params as { linkUri: string }).linkUri = "javascript:alert(1)";
    markup.scenes.scene1.listeners = [
      { type: "touch", action: "web1", params: { value: [0, 0, 1040, 650] } },
    ];
    const { el, notices } = mountRich(msg({
      kind: "rich", rich: { altText: "代替", markup },
    }));
    await flush();
    await click(el.querySelector("button.rich-listener")!);
    expect(open).not.toHaveBeenCalled();
    expect(notices.length).toBe(1);
  });

  it("broken markup and image error fall back to [リッチメッセージ] ALT_TEXT", async () => {
    const broken = mountRich(msg({
      kind: "rich", text: "壊れた代替", rich: { altText: "壊れた代替" },
    }));
    await flush();
    expect(broken.el.textContent).toContain("[リッチメッセージ] 壊れた代替");
    render(null, container!);

    const { el } = mountRich(msg({
      kind: "rich", rich: { altText: "代替", markup: MARKUP },
    }));
    await flush();
    el.querySelector("img.rich-draw")!
      .dispatchEvent(new Event("error", { bubbles: true }));
    await flush();
    expect(el.textContent).toContain("[リッチメッセージ] 代替");
  });
});

describe("TalkRoom CONTACT card", () => {
  const PROFILE = { mid: "u-self", displayName: "自分" };
  const CHAT = { mid: "c-room", type: "group" as const, name: "グループ", unreadCount: 0 };

  async function mountRoom(messages: MessageDto[], getProfileByMid: LineBackend["getProfileByMid"]) {
    const backend = {
      kind: "mock",
      listMessages: async () => ({ messages }),
      listSquareMessages: async () => ({ messages }),
      markRead: async () => {},
      react: async () => {},
      listStickerPackages: async () => [],
      getProfileByMid,
    } as unknown as LineBackend;
    container = document.createElement("div");
    document.body.appendChild(container);
    render(
      <TalkRoom
        backend={backend} chatMid="c-room" chat={CHAT} profile={PROFILE}
        friends={[{ mid: "u-a", displayName: "相手A", isFriend: true }]}
        ui={DEFAULT_UI}
        conn={{ ...DEFAULT_SETTINGS, backendKind: "mock", obsMode: "direct" }}
        incoming={[] as IncomingEvent[]} onBack={() => {}} onRead={() => {}}
      />,
      container,
    );
    await flush();
    return container;
  }

  it("mid tap: getProfileByMid then ProfileModal opens", async () => {
    const getProfileByMid = vi.fn(async (mid: string) => ({
      mid, displayName: "非友達ユーザー", statusMessage: "hi", isFriend: false,
    }));
    const el = await mountRoom([
      msg({
        kind: "contact", text: "非友達ユーザー",
        contact: { mid: "u-stranger", displayName: "非友達ユーザー" },
      }),
    ], getProfileByMid);
    const card = el.querySelector("button.contact-card")!;
    expect(card.textContent).toContain("非友達ユーザー");
    expect(card.textContent).toContain("連絡先");
    await click(card);
    expect(getProfileByMid).toHaveBeenCalledWith("u-stranger");
    expect(el.querySelector(".profile-modal .profile-name")?.textContent)
      .toBe("非友達ユーザー");
  });

  it("mid tap failure: notice, modal does not open", async () => {
    const el = await mountRoom([
      msg({
        kind: "contact", text: "不在ユーザー",
        contact: { mid: "u-nope", displayName: "不在ユーザー" },
      }),
    ], async () => { throw new Error("not found"); });
    await click(el.querySelector("button.contact-card")!);
    expect(el.querySelector(".profile-modal")).toBeNull();
    expect(el.querySelector(".room-notice")?.textContent)
      .toContain("プロフィールを取得できませんでした");
  });

  it("vCard tap: content popup with copy", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText }, configurable: true,
    });
    const vCard = "BEGIN:VCARD\nVERSION:3.0\nFN:電話帳 太郎\nTEL:090-0000-0000\nEND:VCARD";
    const el = await mountRoom([
      msg({ kind: "contact", text: "電話帳 太郎", contact: { displayName: "電話帳 太郎", vCard } }),
    ], async () => { throw new Error("unused"); });
    await click(el.querySelector("button.contact-card")!);
    const popup = el.querySelector(".popup")!;
    expect(popup.textContent).toContain("電話帳 太郎");
    expect(popup.textContent).toContain("090-0000-0000");
    const copyBtn = [...popup.querySelectorAll("button")]
      .find((b) => b.textContent === "コピー")!;
    await click(copyBtn);
    expect(writeText).toHaveBeenCalledWith(vCard);
    expect(el.querySelector(".room-notice")?.textContent).toContain("コピーしました");
  });
});

describe("mock seeds", () => {
  it("group room carries contact x3 + rich x2, last message unchanged", async () => {
    const backend = new MockBackend();
    await backend.loginWithToken("mock");
    const page = await backend.listMessages("c-group-dev");
    const contacts = page.messages.filter((m) => m.kind === "contact");
    const riches = page.messages.filter((m) => m.kind === "rich");
    expect(contacts.map((m) => m.contact?.mid)).toEqual(["u-aoi", "u-stranger", undefined]);
    expect(contacts[2].contact?.vCard).toContain("BEGIN:VCARD");
    expect(riches).toHaveLength(2);
    expect(richSceneModel(riches[0].rich)?.listeners).toHaveLength(4);
    expect(riches[1].rich?.markup).toBeUndefined();
    expect(page.messages[page.messages.length - 1].text).toContain("この記事");
    const stranger = await backend.getProfileByMid!("u-stranger");
    expect(stranger.isFriend).toBe(false);
  });
});
