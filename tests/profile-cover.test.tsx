// @vitest-environment jsdom
// User / group cover (背景画像) display: ProfileModal background
// switches to the cover fetched on open (icon backdrop fallback on
// null / failure), GroupCoverOverlay likewise (gradient fallback),
// and the MockBackend seed covers.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type ChatDto, type LineBackend } from "../src/backend/types";
import { MockBackend } from "../src/backend/mock";
import { ProfileModal, setProfileCoverFetcher } from "../src/ui/components";
import { GroupCoverOverlay } from "../src/ui/GroupCover";

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  setProfileCoverFetcher(null);
});

function mount(node: Parameters<typeof render>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node, container);
  return container;
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 5));
};

const bgOf = (el: Element | null) =>
  (el as HTMLElement | null)?.style.backgroundImage ?? "";

describe("ProfileModal cover", () => {
  it("shows the cover fetched on open over the icon backdrop", async () => {
    const fetcher = vi.fn(async () => "https://example.com/cover.jpg");
    setProfileCoverFetcher(fetcher);
    const el = mount(
      <ProfileModal
        user={{ mid: "u-aoi", displayName: "佐藤 葵", pictureUrl: "https://example.com/icon.jpg", isFriend: true }}
        onClose={() => {}}
      />,
    );
    await flush();
    expect(fetcher).toHaveBeenCalledWith("u-aoi");
    const bg = el.querySelector(".profile-background");
    expect(bgOf(bg)).toContain("cover.jpg");
    expect(bg?.classList.contains("has-cover")).toBe(true);
  });

  it("null / failure keeps the icon backdrop", async () => {
    setProfileCoverFetcher(async () => null);
    const el = mount(
      <ProfileModal
        user={{ mid: "u-ken", displayName: "鈴木 健", pictureUrl: "https://example.com/icon.jpg", isFriend: true }}
        onClose={() => {}}
      />,
    );
    await flush();
    expect(bgOf(el.querySelector(".profile-background"))).toContain("icon.jpg");

    setProfileCoverFetcher(async () => { throw new Error("boom"); });
    render(
      <ProfileModal
        user={{ mid: "u-rin", displayName: "伊藤 凛", pictureUrl: "https://example.com/icon2.jpg", isFriend: true }}
        onClose={() => {}}
      />,
      el,
    );
    await flush();
    expect(bgOf(el.querySelector(".profile-background"))).toContain("icon2.jpg");
  });

  it("square members (p…) never fetch a home cover", async () => {
    const fetcher = vi.fn(async () => "https://example.com/cover.jpg");
    setProfileCoverFetcher(fetcher);
    mount(
      <ProfileModal
        user={{ mid: "p-member", displayName: "Squareメンバー", isFriend: false }}
        onClose={() => {}}
      />,
    );
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

const groupChat: ChatDto = {
  mid: "c-group-dev",
  type: "group",
  name: "開発チーム",
  unreadCount: 0,
  memberCount: 5,
};

function groupCover(backend: Partial<LineBackend>, chat: ChatDto = groupChat) {
  return mount(
    <GroupCoverOverlay
      backend={backend as LineBackend}
      chat={chat}
      members={[]}
      onClose={() => {}}
      onMembers={() => {}}
      onSettings={() => {}}
      onNotice={() => {}}
    />,
  );
}

describe("GroupCoverOverlay cover", () => {
  it("shows the background fetched on open", async () => {
    const getGroupCover = vi.fn(async () => "https://example.com/group-cover.jpg");
    const el = groupCover({ getGroupCover });
    await flush();
    expect(getGroupCover).toHaveBeenCalledWith("c-group-dev");
    const cover = el.querySelector(".group-cover");
    expect(bgOf(cover)).toContain("group-cover.jpg");
    expect(cover?.classList.contains("has-cover")).toBe(true);
  });

  it("null / failure keeps the gradient (no inline background)", async () => {
    const el = groupCover({ getGroupCover: async () => null });
    await flush();
    expect(bgOf(el.querySelector(".group-cover"))).toBe("");

    render(null, el);
    const el2 = groupCover({
      getGroupCover: async () => { throw new Error("boom"); },
    });
    await flush();
    expect(bgOf(el2.querySelector(".group-cover"))).toBe("");
  });

  it("rooms do not fetch a group cover", async () => {
    const getGroupCover = vi.fn(async () => "https://example.com/x.jpg");
    groupCover({ getGroupCover }, { ...groupChat, mid: "r-room", type: "room" });
    await flush();
    expect(getGroupCover).not.toHaveBeenCalled();
  });
});

describe("MockBackend seed covers", () => {
  it("seeded user/group return cover URLs, others null; DTO filled", async () => {
    const backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { tokenReadyDelayMs: 0 },
    );
    await backend.loginWithToken("mock-token");
    expect(await backend.getUserCover("u-aoi")).toContain("mock-user-cover");
    expect(await backend.getUserCover("u-ken")).toBeNull();
    expect(await backend.getGroupCover("c-group-dev")).toContain("mock-group-cover");
    expect(await backend.getGroupCover("c-group-family")).toBeNull();
    const chats = await backend.listChats();
    expect(chats.find((c) => c.mid === "c-group-dev")?.backgroundUrl)
      .toContain("mock-group-cover");
    backend.dispose();
  });
});
