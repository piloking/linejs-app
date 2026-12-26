// @vitest-environment jsdom
// Friend add (ticket / LINE ID): AddFriend search -> ProfileModal
// -> add button, raw-ticket paste, ti/p auto-search fallback
// (searchId -> ticket), and ProfileModal button visibility.
// Backend is a fake; MockBackend seeds are covered in mock.test.ts.
import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LineBackend, UserDto } from "../src/backend/types";
import { AddFriend } from "../src/ui/Lists";
import { ProfileModal } from "../src/ui/components";
import { PENDING_LINE_ID_KEY } from "../src/ui/links";

const STRANGER: UserDto = {
  mid: "u-stranger",
  displayName: "非友達ユーザー（モック）",
  isFriend: false,
};

let container: HTMLDivElement | undefined;
afterEach(() => {
  if (container) render(null, container);
  container?.remove();
  container = undefined;
  sessionStorage.clear();
});

function mount(node: Parameters<typeof render>[0]) {
  container = document.createElement("div");
  document.body.appendChild(container);
  render(node, container);
  return container;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 5));
};
const setInput = (el: HTMLInputElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = (form: HTMLFormElement) =>
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

function fakeBackend() {
  const findUserBySearchIdOrTicket = vi.fn(
    async (query: { searchId: string } | { ticket: string }): Promise<UserDto> => {
      if ("searchId" in query && query.searchId === "mock_stranger") return STRANGER;
      if ("ticket" in query && query.ticket === "mock-user-ticket-1") return STRANGER;
      throw new Error("not found");
    },
  );
  const addFriend = vi.fn(async (mid: string): Promise<UserDto> => ({
    ...STRANGER, mid, isFriend: true,
  }));
  const backend = {
    kind: "mock",
    findUserBySearchIdOrTicket,
    addFriend,
  } as unknown as LineBackend;
  return { backend, findUserBySearchIdOrTicket, addFriend };
}

describe("AddFriend search", () => {
  it("LINE ID search opens the profile; add flips to 友だちになりました", async () => {
    const { backend, addFriend } = fakeBackend();
    const onFriendAdded = vi.fn();
    const el = mount(<AddFriend backend={backend} onFriendAdded={onFriendAdded} />);
    const input = el.querySelector<HTMLInputElement>(".add-friend-search input")!;
    setInput(input, "mock_stranger");
    await flush();
    submit(el.querySelector<HTMLFormElement>(".add-friend-search")!);
    await flush();
    expect(el.querySelector(".profile-modal")?.textContent)
      .toContain("非友達ユーザー（モック）");
    const addButton = el.querySelector<HTMLButtonElement>(".profile-add-friend-button")!;
    expect(addButton.textContent).toContain("友だち追加");
    addButton.click();
    await flush();
    expect(addFriend).toHaveBeenCalledWith("u-stranger", {
      kind: "searchId", hint: "mock_stranger",
    });
    expect(onFriendAdded).toHaveBeenCalledTimes(1);
    expect(el.querySelector(".profile-add-friend-done")?.textContent)
      .toContain("友だちになりました");
    expect(el.querySelector(".profile-add-friend-button")).toBeNull();
    expect(el.querySelector(".profile-chat-button")).not.toBeNull();
  });

  it("unknown LINE ID shows the generic not-found error, no modal", async () => {
    const { backend } = fakeBackend();
    const el = mount(<AddFriend backend={backend} />);
    setInput(el.querySelector<HTMLInputElement>(".add-friend-search input")!, "nobody");
    await flush();
    submit(el.querySelector<HTMLFormElement>(".add-friend-search")!);
    await flush();
    expect(el.querySelector(".profile-modal")).toBeNull();
    expect(el.textContent).toContain("ユーザーが見つかりませんでした");
  });

  it("raw ticket in the paste field resolves with ticket provenance", async () => {
    const { backend, findUserBySearchIdOrTicket, addFriend } = fakeBackend();
    const el = mount(<AddFriend backend={backend} />);
    const forms = el.querySelectorAll<HTMLFormElement>(".add-friend-search");
    setInput(forms[1]!.querySelector<HTMLInputElement>("input")!, "mock-user-ticket-1");
    await flush();
    submit(forms[1]!);
    await flush();
    expect(findUserBySearchIdOrTicket)
      .toHaveBeenCalledWith({ ticket: "mock-user-ticket-1" });
    el.querySelector<HTMLButtonElement>(".profile-add-friend-button")!.click();
    await flush();
    expect(addFriend).toHaveBeenCalledWith("u-stranger", {
      kind: "ticket", hint: "mock-user-ticket-1",
    });
  });

  it("pending ti/p identifier auto-searches searchId, then ticket", async () => {
    const { backend, findUserBySearchIdOrTicket } = fakeBackend();
    sessionStorage.setItem(PENDING_LINE_ID_KEY, "mock-user-ticket-1");
    const el = mount(<AddFriend backend={backend} />);
    await flush();
    expect(findUserBySearchIdOrTicket.mock.calls).toEqual([
      [{ searchId: "mock-user-ticket-1" }],
      [{ ticket: "mock-user-ticket-1" }],
    ]);
    expect(el.querySelector(".profile-modal")).not.toBeNull();
    // Auto-search never auto-adds.
    expect(el.querySelector(".profile-add-friend-button")).not.toBeNull();
  });
});

describe("ProfileModal add button visibility", () => {
  it("hidden for friend / self / p member / bot, shown for non-friend u", async () => {
    const onAddFriend = vi.fn(async () => {});
    const cases: [Parameters<typeof ProfileModal>[0]["user"], boolean][] = [
      [{ mid: "u-a", displayName: "A", isFriend: true }, false],
      [{ mid: "u-self", displayName: "自分", isSelf: true }, false],
      [{ mid: "p-member", displayName: "M", isFriend: false }, false],
      [{ mid: "v-bot", displayName: "B", isFriend: false, isBot: true }, false],
      [{ mid: "u-b", displayName: "B", isFriend: false }, true],
    ];
    for (const [user, shown] of cases) {
      const el = mount(
        <ProfileModal user={user} onClose={() => {}} onAddFriend={onAddFriend} />,
      );
      expect(!!el.querySelector(".profile-add-friend-button")).toBe(shown);
      render(null, container!);
    }
  });

  it("add failure shows the error and keeps the button for retry", async () => {
    const onAddFriend = vi.fn(async () => { throw new Error("boom"); });
    const el = mount(
      <ProfileModal
        user={{ mid: "u-b", displayName: "B", isFriend: false }}
        onClose={() => {}}
        onAddFriend={onAddFriend}
      />,
    );
    el.querySelector<HTMLButtonElement>(".profile-add-friend-button")!.click();
    await flush();
    expect(el.querySelector(".profile-add-friend-error")?.textContent)
      .toContain("友だち追加できませんでした");
    expect(el.querySelector(".profile-add-friend-button")).not.toBeNull();
  });
});
