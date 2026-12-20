// @vitest-environment jsdom
// Official-structure pass (v0.3.0): chatlistItem / friendlistItem DOM,
// data-mid / data-message-id, profile modal, media viewer, popup
// skeleton, and version sync across package/manifest/UI.
import { readFileSync } from "node:fs";
import { render } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";
import { DEFAULT_UI } from "../src/state/settings";
import { ChatsList, FriendsList } from "../src/ui/Lists";
import { TalkRoom } from "../src/ui/TalkRoom";
import { APP_VERSION } from "../src/version";

const FAST = {
  qrPinDelayMs: 1, qrReadyDelayMs: 2, passwordPinDelayMs: 1,
  passwordReadyDelayMs: 2, tokenReadyDelayMs: 1, replyDelayMs: 60_000,
};

let backend: MockBackend | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  backend?.dispose();
  backend = undefined;
  container = undefined;
  localStorage.clear();
});

async function loggedIn() {
  backend = new MockBackend({ ...DEFAULT_SETTINGS, backendKind: "mock" }, FAST);
  const state = await backend.loginWithQr({});
  if (state.status !== "ready") throw new Error("mock login failed");
  return { backend, profile: state.profile };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 10));
};

function mount(node: Parameters<typeof render>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node, container);
  return container;
}

describe("version sync", () => {
  it("package.json, extension manifest and UI version agree", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"));
    expect(pkg.version).toBe(APP_VERSION);
    expect(manifest.version).toBe(APP_VERSION);
  });
});

describe("chatlistItem / friendlistItem structure", () => {
  it("chat rows carry data-mid, title_box, description, date, badge, mute/mention", async () => {
    const { backend: b } = await loggedIn();
    const chats = await b.listChats();
    const el = mount(<ChatsList chats={chats} error="" onRetry={() => {}} onOpenChat={() => {}} />);
    const group = el.querySelector('[data-mid="c-group-dev"]');
    expect(group).toBeTruthy();
    expect(group?.querySelector(".title-box strong")?.textContent).toContain("開発チーム");
    expect(group?.querySelector(".member-count")?.textContent).toBe("5");
    expect(group?.querySelector(".icon-mute")).toBeTruthy();
    expect(group?.querySelector(".mention-mark")).toBeTruthy();
    expect(group?.querySelector("time.date")).toBeTruthy();
    expect(group?.querySelector(".message-count .badge")?.textContent).toBe("3");
    expect(group?.getAttribute("aria-label")).toContain("通知オフ");
  });

  it("friend row opens the profile modal (favorite + chat action)", async () => {
    const { backend: b, profile } = await loggedIn();
    const friends = await b.listFriends();
    const opened: string[] = [];
    const el = mount(
      <FriendsList
        profile={profile} friends={friends} error="" onRetry={() => {}}
        onOpenChat={(mid) => opened.push(mid)}
      />,
    );
    const row = el.querySelector('[data-mid="u-aoi"] .button-friendlist-item') as HTMLButtonElement;
    expect(row).toBeTruthy();
    row.click();
    await flush();
    const modal = el.querySelector(".profile-modal");
    expect(modal).toBeTruthy();
    expect(modal?.getAttribute("role")).toBe("dialog");
    expect(modal?.querySelector(".background-area")).toBeTruthy();
    expect(modal?.querySelector(".info-area .name-box")?.textContent).toContain("佐藤 葵");
    expect(modal?.querySelector(".description-box")?.textContent).toContain("よろしく");
    const fav = modal?.querySelector(".button-favorite") as HTMLButtonElement;
    fav.click();
    await flush();
    expect(JSON.parse(localStorage.getItem("linejs-app:favoriteFriends") ?? "[]")).toContain("u-aoi");
    const chatBtn = [...(modal?.querySelectorAll(".profile-action") ?? [])]
      .find((n) => n.textContent?.includes("トーク")) as HTMLButtonElement;
    chatBtn.click();
    await flush();
    expect(opened).toEqual(["u-aoi"]);
    expect(el.querySelector(".profile-modal")).toBeNull();
  });
});

describe("talk room structure", () => {
  it("messages carry data-message-id/data-mid, meta, and media viewer opens", async () => {
    const { backend: b, profile } = await loggedIn();
    const chats = await b.listChats();
    const friends = await b.listFriends();
    const chat = chats.find((c) => c.mid === "c-misaki")!;
    const el = mount(
      <TalkRoom
        backend={b} chatMid="c-misaki" chat={chat} profile={profile} friends={friends}
        ui={DEFAULT_UI} conn={{ ...DEFAULT_SETTINGS, backendKind: "mock" }}
        incoming={[]} onBack={() => {}} onRead={() => {}}
      />,
    );
    await flush();
    const rows = el.querySelectorAll(".msg-row[data-message-id][data-mid]");
    expect(rows.length).toBeGreaterThan(0);
    expect(el.querySelector(".room-scroll")?.getAttribute("role")).toBe("log");
    expect(el.querySelector(".button-alarm")).toBeTruthy();
    expect(el.querySelector(".button-more")).toBeTruthy();
    expect(el.querySelector(".meta .send-time")).toBeTruthy();
    expect(el.querySelector(".meta .read-count")?.textContent).toContain("既読");
    const viewBtn = el.querySelector(".media-view-button") as HTMLButtonElement;
    expect(viewBtn).toBeTruthy();
    viewBtn.click();
    await flush();
    const viewer = el.querySelector(".media-viewer");
    expect(viewer).toBeTruthy();
    expect(viewer?.getAttribute("role")).toBe("dialog");
    expect(viewer?.querySelector(".media-info-name")?.textContent).toContain("高橋 美咲");
    expect(viewer?.querySelector(".button-prev")).toBeTruthy();
    expect(viewer?.querySelector(".button-next")).toBeTruthy();
    expect(viewer?.querySelector(".gallery-list")).toBeTruthy();
    // OBS disabled by default: no download action in the viewer footer.
    expect(viewer?.querySelector(".button-confirm")).toBeNull();
  });
});
