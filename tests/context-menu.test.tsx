// @vitest-environment jsdom
// v0.8.7: right-click overlays on user/chat/Square lists (extension
// buttons inside), Keepメモ naming, extension button click queueing
// until guest-ready, bundled extension auto-update.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import {
  chatDisplayName, DEFAULT_SETTINGS,
  type ChatDto, type LineBackend, type SquareChatDto, type SquareDto, type UserDto,
} from "../src/backend/types";
import { ExtensionHost, type HostUi } from "../src/extensions/host";
import { MemoryExtensionStore } from "../src/extensions/store";
import type {
  GuestMessage, GuestTransport, HostMessage, InstalledExtension,
} from "../src/extensions/types";
import { createZip } from "../src/extensions/zip";
import { ChatsList, FriendsList } from "../src/ui/Lists";
import { SquaresList } from "../src/ui/Square";

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

function mount(node: preact.ComponentChild) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node as never, container);
  return container;
}

function rightClick(el: Element) {
  el.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: 40, clientY: 40,
  }));
}

const menuButtons = (root: ParentNode) =>
  [...root.querySelectorAll(".list-menu-overlay button")].map((b) => b.textContent?.trim());

function fakeExtHost() {
  const clickButton = vi.fn();
  const host = {
    buttonsFor: (location: string) => [
      { extId: "raw-thrift", extName: "生thriftデータ表示", buttonId: `raw-${location}`, label: "生データ" },
    ],
    clickButton,
  };
  return { host: host as never, clickButton };
}

const PROFILE = { mid: "u-self", displayName: "自分" };
const FRIENDS: UserDto[] = [
  { mid: "u-aoi", displayName: "佐藤 葵", isFriend: true },
  { mid: "u-ken", displayName: "鈴木 健", isFriend: true },
];

describe("list right-click overlays", () => {
  it("friend row: operations + extension button with user context, Esc closes", async () => {
    const { host, clickButton } = fakeExtHost();
    const onOpenChat = vi.fn();
    const el = mount(
      <FriendsList profile={PROFILE} friends={FRIENDS} error=""
        onRetry={() => {}} onOpenChat={onOpenChat} extHost={host} />,
    );
    await flush();
    const row = el.querySelector('[data-mid="u-aoi"]')!;
    rightClick(row);
    await flush();
    expect(el.querySelector(".list-menu-header")?.textContent).toBe("佐藤 葵");
    expect(menuButtons(el)).toEqual(
      expect.arrayContaining(["プロフィール表示", "midをコピー", "生データ"]),
    );
    const raw = [...el.querySelectorAll(".list-menu-overlay button")]
      .find((b) => b.textContent?.trim() === "生データ")!;
    (raw as HTMLButtonElement).click();
    await flush();
    expect(clickButton).toHaveBeenCalledWith(
      "raw-thrift", "raw-friendMenu",
      expect.objectContaining({
        location: "friendMenu", userMid: "u-aoi",
        target: expect.objectContaining({ kind: "user" }),
      }),
    );
    expect(el.querySelector(".list-menu-overlay")).toBeNull();

    rightClick(row);
    await flush();
    await flush();
    expect(el.querySelector(".list-menu-overlay")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(el.querySelector(".list-menu-overlay")).toBeNull();
  });

  it("chat row: mark-read only when unread, notes only for groups, ext context", async () => {
    const { host, clickButton } = fakeExtHost();
    const chats: ChatDto[] = [
      { mid: "c-group", type: "group", name: "開発チーム", unreadCount: 3 },
      { mid: "u-aoi", type: "user", name: "佐藤 葵", unreadCount: 0 },
      { mid: "u-self", type: "user", name: "Keepメモ", unreadCount: 0 },
    ];
    const onMarkReadChat = vi.fn(async () => {});
    const onOpenNotes = vi.fn();
    const el = mount(
      <ChatsList chats={chats} error="" onRetry={() => {}} onOpenChat={() => {}}
        onMarkReadChat={onMarkReadChat} onOpenNotes={onOpenNotes} extHost={host} />,
    );
    await flush();
    rightClick(el.querySelector('[data-mid="c-group"]')!);
    await flush();
    expect(menuButtons(el)).toEqual(
      expect.arrayContaining(["開く", "既読にする", "ノートを開く", "midをコピー", "生データ"]),
    );
    [...el.querySelectorAll(".list-menu-overlay button")]
      .find((b) => b.textContent?.trim() === "既読にする")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flush();
    expect(onMarkReadChat).toHaveBeenCalledWith(expect.objectContaining({ mid: "c-group" }));

    rightClick(el.querySelector('[data-mid="u-aoi"]')!);
    await flush();
    expect(menuButtons(el)).not.toContain("既読にする");
    expect(menuButtons(el)).not.toContain("ノートを開く");
    [...el.querySelectorAll(".list-menu-overlay button")]
      .find((b) => b.textContent?.trim() === "生データ")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(clickButton).toHaveBeenCalledWith(
      "raw-thrift", "raw-chatListItem",
      expect.objectContaining({ location: "chatListItem", chatMid: "u-aoi" }),
    );

    rightClick(el.querySelector('[data-mid="u-self"]')!);
    await flush();
    expect(el.querySelector(".list-menu-header")?.textContent).toBe("Keepメモ");
  });

  it("square and squareChat rows: operations + extension buttons", async () => {
    const { host, clickButton } = fakeExtHost();
    const squares: SquareDto[] = [{ mid: "s-1", name: "Square1", memberCount: 10 }];
    const squareChats: SquareChatDto[] = [
      { mid: "m-1", squareMid: "s-1", name: "雑談", unreadCount: 2 },
    ];
    const onMarkReadChat = vi.fn(async () => {});
    const el = mount(
      <SquaresList squares={squares} squareChats={squareChats} error=""
        onRetry={() => {}} onMarkReadChat={onMarkReadChat} extHost={host} />,
    );
    await flush();
    rightClick(el.querySelector('[data-mid="s-1"]')!);
    await flush();
    expect(menuButtons(el)).toEqual(
      expect.arrayContaining(["開く", "midをコピー", "生データ"]),
    );
    [...el.querySelectorAll(".list-menu-overlay button")]
      .find((b) => b.textContent?.trim() === "生データ")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(clickButton).toHaveBeenCalledWith(
      "raw-thrift", "raw-squareMenu",
      expect.objectContaining({ location: "squareMenu", squareMid: "s-1" }),
    );

    render(null, container!);
    const el2 = mount(
      <SquaresList squares={squares} squareChats={squareChats} error=""
        squareMid="s-1" onRetry={() => {}} onMarkReadChat={onMarkReadChat} extHost={host} />,
    );
    await flush();
    rightClick(el2.querySelector('[data-mid="m-1"]')!);
    await flush();
    expect(menuButtons(el2)).toEqual(
      expect.arrayContaining(["開く", "既読にする", "ノートを開く", "midをコピー", "生データ"]),
    );
    [...el2.querySelectorAll(".list-menu-overlay button")]
      .find((b) => b.textContent?.trim() === "生データ")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(clickButton).toHaveBeenCalledWith(
      "raw-thrift", "raw-squareChatMenu",
      expect.objectContaining({
        location: "squareChatMenu", squareMid: "s-1", squareChatMid: "m-1",
      }),
    );
  });
});

describe("Keepメモ naming", () => {
  it("chatDisplayName renames only the self chat", () => {
    expect(chatDisplayName("u-self", "u-self", "自分")).toBe("Keepメモ");
    expect(chatDisplayName("u-aoi", "u-self", "佐藤 葵")).toBe("佐藤 葵");
    expect(chatDisplayName("u-self", undefined, "自分")).toBe("自分");
  });

  it("MockBackend listChats names the self chat Keepメモ", async () => {
    const backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { tokenReadyDelayMs: 0 },
    );
    await backend.loginWithToken("dummy");
    const chats = await backend.listChats();
    const self = chats.find((c) => c.mid === "u-self");
    expect(self?.name).toBe("Keepメモ");
  });
});

// ---------------------------------------------------------- host clicks --

function fakeUi(): HostUi & { toasts: string[] } {
  const ui = {
    toasts: [] as string[],
    toast: (text: string) => { ui.toasts.push(text); },
    confirm: async () => true,
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    applyTheme: vi.fn(),
    applyTabsVisibility: vi.fn(),
    clipboardWriteText: vi.fn(async () => {}),
    clipboardWriteImage: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
  };
  return ui;
}

interface FakeGuest {
  received: HostMessage[];
  send(msg: GuestMessage): void;
}

async function makeHost() {
  const backend = {
    kind: "mock",
    subscribe: () => () => {},
    getProfile: async () => ({ mid: "u-me", displayName: "自分" }),
  } as unknown as LineBackend;
  const ui = fakeUi();
  const guests = new Map<string, FakeGuest>();
  const host = new ExtensionHost({
    backend,
    store: new MemoryExtensionStore(),
    ui,
    createTransport: (record: InstalledExtension): GuestTransport => {
      let handler: ((msg: GuestMessage) => void) | null = null;
      const guest: FakeGuest = {
        received: [],
        send: (msg) => handler?.(msg),
      };
      guests.set(record.id, guest);
      return {
        post: (msg) => { guest.received.push(msg); },
        onMessage: (h) => { handler = h; },
        terminate: () => {},
      };
    },
  });
  await host.start();
  return { host, ui, guests };
}

const buttonManifest = (version: string, scopes = ["ui.button", "ui.panel"]) => ({
  manifestVersion: 1, id: "btn-ext", name: "ボタン拡張", version,
  ui: {
    panel: { entry: "panel.html", title: "パネル" },
    buttons: [{ id: "b1", location: "chatListItem", label: "生データ" }],
  },
  scopes,
});

async function installBtnExt(
  host: ExtensionHost, version: string, scopes?: string[], bundled = false,
) {
  const zip = createZip({
    "manifest.json": JSON.stringify(buttonManifest(version, scopes)),
    "panel.html": "<html><body>x</body></html>",
  });
  const { files } = await host.inspectZip(zip);
  await host.install(files, { bundled });
}

describe("extension button clicks", () => {
  it("queues the click until guest-ready, then delivers it", async () => {
    const { host, guests } = await makeHost();
    await installBtnExt(host, "1.0.0");
    const guest = guests.get("btn-ext")!;
    host.clickButton("btn-ext", "b1", { location: "chatListItem", chatMid: "c-1" });
    expect(guest.received.filter((m) => m.kind === "event")).toHaveLength(0);
    guest.send({ kind: "guest-ready" });
    const events = guest.received.filter((m) => m.kind === "event");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "button.clicked",
      payload: { buttonId: "b1", context: { chatMid: "c-1" } },
    });
    expect(host.isGuestReady("btn-ext")).toBe(true);
  });

  it("toasts instead of silently dropping unknown button clicks", async () => {
    const { host, ui } = await makeHost();
    host.clickButton("missing", "b1", { location: "chatListItem" });
    expect(ui.toasts.length).toBeGreaterThan(0);
  });

  it("updateBundled updates newer same-scope bundled installs only", async () => {
    const { host } = await makeHost();
    await installBtnExt(host, "1.0.0", undefined, true);
    const files = (version: string, scopes?: string[]) => ({
      "manifest.json": JSON.stringify(buttonManifest(version, scopes)),
      "panel.html": "<html><body>y</body></html>",
    });
    expect(await host.updateBundled([{ id: "btn-ext", files: files("1.0.0") }]))
      .toEqual([]);
    expect(await host.updateBundled([{ id: "btn-ext", files: files("1.0.1") }]))
      .toEqual(["btn-ext"]);
    expect(host.records()[0].manifest.version).toBe("1.0.1");
    // Scope expansion is not auto-approved.
    expect(await host.updateBundled([
      { id: "btn-ext", files: files("1.0.2", ["ui.button", "ui.panel", "debug.raw"]) },
    ])).toEqual([]);
    expect(host.records()[0].manifest.version).toBe("1.0.1");
  });
});
