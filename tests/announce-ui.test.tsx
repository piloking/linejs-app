// @vitest-environment jsdom
// Announcements (アナウンス): bar under the room header (one-line head,
// expand to full list + delete with confirmation), message-menu
// 「アナウンス」 for text messages, announcements event refetch,
// Talk/Square flag passing, link tap via links.ts handleLink.
import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  type AnnouncementDto, type LineBackend, type MessageDto,
} from "../src/backend/types";
import { DEFAULT_UI } from "../src/state/settings";
import { canAnnounceMessage, TalkRoom, type IncomingEvent } from "../src/ui/TalkRoom";

const PROFILE = { mid: "u-self", displayName: "自分" };
const FRIENDS = [
  { mid: "u-a", displayName: "相手A", isFriend: true },
  { mid: "u-b", displayName: "相手B", isFriend: true },
];
const CHAT = { mid: "c-room", type: "group" as const, name: "グループ", unreadCount: 0, memberCount: 3 };
const T0 = new Date(2026, 11, 22, 12, 0, 0).getTime();

let seq = 0;
function msg(partial: Partial<MessageDto>): MessageDto {
  seq += 1;
  return {
    id: `m-${seq}`,
    chatMid: "c-room",
    fromMid: "u-a",
    kind: "text",
    text: `本文${seq}`,
    createdAt: T0 + seq * 60_000,
    e2eeState: "decrypted",
    ...partial,
  };
}

interface Fake {
  backend: LineBackend;
  announcements: AnnouncementDto[];
  listCalls: [string, boolean | undefined][];
  createCalls: [string, MessageDto, boolean | undefined][];
  deleteCalls: [string, string, boolean | undefined][];
}

function fakeBackend(
  messages: MessageDto[],
  opts: {
    announcements?: AnnouncementDto[];
    noAnnounceMethods?: boolean;
    createError?: Error;
  } = {},
): Fake {
  const state: Fake = {
    backend: undefined as never,
    announcements: [...(opts.announcements ?? [])],
    listCalls: [],
    createCalls: [],
    deleteCalls: [],
  };
  const announceMethods = opts.noAnnounceMethods ? {} : {
    listAnnouncements: async (chatMid: string, square?: boolean) => {
      state.listCalls.push([chatMid, square]);
      return [...state.announcements];
    },
    createAnnouncement: async (chatMid: string, message: MessageDto, square?: boolean) => {
      state.createCalls.push([chatMid, message, square]);
      if (opts.createError) throw opts.createError;
      state.announcements = [{
        seq: `seq-${message.id}`, text: message.text ?? "",
        creatorMid: PROFILE.mid, messageId: message.id,
      }, ...state.announcements];
    },
    deleteAnnouncement: async (chatMid: string, annSeq: string, square?: boolean) => {
      state.deleteCalls.push([chatMid, annSeq, square]);
      state.announcements = state.announcements.filter((a) => a.seq !== annSeq);
    },
  };
  state.backend = {
    kind: "mock",
    listMessages: async () => ({ messages }),
    listSquareMessages: async () => ({ messages }),
    markRead: async () => {},
    react: async () => {},
    listStickerPackages: async () => [],
    ...announceMethods,
  } as unknown as LineBackend;
  return state;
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

const barHead = (el: ParentNode) => el.querySelector(".announce-bar-head") as HTMLButtonElement | null;
const menuButtons = (el: ParentNode) =>
  [...el.querySelectorAll(".msg-menu-message button")].map((b) => b.textContent?.trim());

function rightClickMessage(el: ParentNode, id: string) {
  const row = el.querySelector(`.msg-row[data-message-id="${id}"]`)!;
  row.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: 40, clientY: 40,
  }));
}

describe("canAnnounceMessage", () => {
  it("text only; unsent/sending/undecryptable excluded", () => {
    expect(canAnnounceMessage(msg({}))).toBe(true);
    expect(canAnnounceMessage(msg({ kind: "sticker", text: undefined }))).toBe(false);
    expect(canAnnounceMessage(msg({ kind: "image", text: "caption" }))).toBe(false);
    expect(canAnnounceMessage(msg({ unsent: true }))).toBe(false);
    expect(canAnnounceMessage(msg({ id: "local-1" }))).toBe(false);
    expect(canAnnounceMessage(msg({ e2eeState: "failed" }))).toBe(false);
    expect(canAnnounceMessage(msg({ e2eeState: "no-key" }))).toBe(false);
    expect(canAnnounceMessage(msg({ text: "  " }))).toBe(false);
  });
});

describe("announce bar", () => {
  it("shows first announcement one-line, expands to list, delete confirms and refetches", async () => {
    const { el, listCalls, deleteCalls } = await mount([msg({})], {}, {
      announcements: [
        { seq: "1", text: "明日の集合は9時です\n遅れないこと", creatorMid: "u-a", createdAt: T0 },
        { seq: "2", text: "資料はこちら", link: "https://example.com/doc" },
      ],
    });
    expect(listCalls).toEqual([["c-room", false]]);
    expect(barHead(el)?.querySelector(".announce-bar-text")?.textContent)
      .toBe("明日の集合は9時です\n遅れないこと");
    expect(barHead(el)?.querySelector(".announce-bar-count")?.textContent).toBe("2");
    expect(el.querySelector(".announce-list")).toBeNull();

    barHead(el)!.click();
    await flush();
    const items = [...el.querySelectorAll(".announce-item")];
    expect(items).toHaveLength(2);
    expect(items[0].querySelector(".announce-item-text")?.textContent)
      .toContain("明日の集合は9時です");
    expect(items[0].querySelector(".announce-item-meta")?.textContent).toContain("相手A");

    // Link tap goes through handleLink (external -> window.open).
    const open = vi.fn();
    window.open = open as typeof window.open;
    (items[1].querySelector(".announce-item-link") as HTMLButtonElement).click();
    await flush();
    expect(open).toHaveBeenCalledWith(
      "https://example.com/doc", "_blank", "noopener,noreferrer",
    );

    // Delete: confirmation first, then deleteAnnouncement + refetch.
    (items[0].querySelector(".announce-item-delete") as HTMLButtonElement).click();
    await flush();
    expect(deleteCalls).toEqual([]);
    const confirm = el.querySelector(".button-confirm") as HTMLButtonElement;
    expect(confirm).not.toBeNull();
    confirm.click();
    await flush();
    expect(deleteCalls).toEqual([["c-room", "1", false]]);
    expect(listCalls.length).toBe(2);
    expect([...el.querySelectorAll(".announce-item")]).toHaveLength(1);
    expect(barHead(el)?.querySelector(".announce-bar-text")?.textContent).toBe("資料はこちら");
  });

  it("no bar when there are no announcements or no backend method", async () => {
    const a = await mount([msg({})]);
    expect(barHead(a.el)).toBeNull();
    render(null, container!);
    const b = await mount([msg({})], {}, { noAnnounceMethods: true });
    expect(barHead(b.el)).toBeNull();
  });

  it("announcements event for this chat refetches; other chat does not", async () => {
    const fake = await mount([msg({})], {}, {
      announcements: [{ seq: "1", text: "最初" }],
    });
    expect(fake.listCalls).toHaveLength(1);
    fake.announcements.push({ seq: "2", text: "追加" });
    const ev = (chatMid: string, n: number): IncomingEvent[] => [{
      seq: n,
      event: { type: "announcements", chatMid },
    }];
    await fake.rerender({ incoming: ev("c-other", 1) });
    expect(fake.listCalls).toHaveLength(1);
    await fake.rerender({ incoming: ev("c-room", 2) });
    expect(fake.listCalls).toHaveLength(2);
    expect(barHead(fake.el)?.querySelector(".announce-bar-count")?.textContent).toBe("2");
  });

  it("square room passes square=true to list/create/delete", async () => {
    const m = msg({ chatMid: "m-room", text: "オープンチャット告知" });
    const fake = await mount([m], {
      chatMid: "m-room", kind: "square",
      chat: { mid: "m-room", type: "group", name: "雑談", unreadCount: 0 },
      members: FRIENDS, squareMid: "s-1",
    }, { announcements: [{ seq: "9", text: "既存" }] });
    expect(fake.listCalls).toEqual([["m-room", true]]);
    rightClickMessage(fake.el, m.id);
    await flush();
    const item = [...fake.el.querySelectorAll(".msg-menu-message button")]
      .find((b) => b.textContent?.trim() === "アナウンス") as HTMLButtonElement;
    item.click();
    await flush();
    expect(fake.createCalls).toEqual([["m-room", m, true]]);
  });
});

describe("message menu アナウンス", () => {
  it("text message: creates announcement and the bar updates", async () => {
    const m = msg({ text: "ピン留めしたい本文" });
    const fake = await mount([m]);
    expect(barHead(fake.el)).toBeNull();
    rightClickMessage(fake.el, m.id);
    await flush();
    expect(menuButtons(fake.el)).toContain("アナウンス");
    const item = [...fake.el.querySelectorAll(".msg-menu-message button")]
      .find((b) => b.textContent?.trim() === "アナウンス") as HTMLButtonElement;
    item.click();
    await flush();
    expect(fake.createCalls).toEqual([["c-room", m, false]]);
    expect(fake.el.querySelector(".msg-menu-message")).toBeNull();
    expect(barHead(fake.el)?.querySelector(".announce-bar-text")?.textContent)
      .toBe("ピン留めしたい本文");
  });

  it("sticker message: no アナウンス item", async () => {
    const m = msg({
      kind: "sticker", text: undefined,
      sticker: { packageId: "1", stickerId: "2", imageUrl: "data:image/svg+xml;utf8,<svg/>" },
    });
    const fake = await mount([m]);
    rightClickMessage(fake.el, m.id);
    await flush();
    expect(menuButtons(fake.el)).not.toContain("アナウンス");
  });

  it("create failure shows the room notice", async () => {
    const m = msg({ text: "失敗する" });
    const fake = await mount([m], {}, { createError: new Error("boom") });
    rightClickMessage(fake.el, m.id);
    await flush();
    const item = [...fake.el.querySelectorAll(".msg-menu-message button")]
      .find((b) => b.textContent?.trim() === "アナウンス") as HTMLButtonElement;
    item.click();
    await flush();
    expect(fake.el.querySelector(".room-notice")?.textContent)
      .toContain("アナウンスできませんでした");
    expect(barHead(fake.el)).toBeNull();
  });

  it("backend without the method: 未対応 notice", async () => {
    const m = msg({ text: "未対応" });
    const fake = await mount([m], {}, { noAnnounceMethods: true });
    rightClickMessage(fake.el, m.id);
    await flush();
    const item = [...fake.el.querySelectorAll(".msg-menu-message button")]
      .find((b) => b.textContent?.trim() === "アナウンス") as HTMLButtonElement;
    item.click();
    await flush();
    expect(fake.el.querySelector(".room-notice")?.textContent)
      .toContain("アナウンスはこのバックエンドで未対応です");
  });
});
