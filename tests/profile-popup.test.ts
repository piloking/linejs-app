// friends.profilePopup (ui.profilePopup scope): host validation /
// scope / dedupe, MockBackend getProfileByMid seeds, and the
// searchByMid removal. Real-server fetch paths (getContactsV3 for
// an unrelated user etc.) are not covered here -- mock only.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockBackend } from "../src/backend/mock";
import {
  DEFAULT_SETTINGS,
  PROFILE_POPUP_NOT_FOUND,
  type LineBackend,
  type UserDto,
} from "../src/backend/types";
import { ExtensionHost, type HostUi } from "../src/extensions/host";
import { validateManifest } from "../src/extensions/manifest";
import { SDK_SOURCE } from "../src/extensions/sdk";
import { MemoryExtensionStore } from "../src/extensions/store";
import {
  DANGEROUS_SCOPES,
  SCOPES,
  SCOPE_DESCRIPTIONS,
  type GuestMessage,
  type GuestTransport,
  type HostMessage,
} from "../src/extensions/types";
import { createZip } from "../src/extensions/zip";

const USERS: Record<string, UserDto> = {
  "u-friend": { mid: "u-friend", displayName: "友だち", isFriend: true },
  "u-stranger": { mid: "u-stranger", displayName: "非友達", isFriend: false },
  "p-member": {
    mid: "p-member", displayName: "メンバー", isFriend: false,
    role: "MEMBER", membershipState: "JOINED",
  },
  "v-bot": { mid: "v-bot", displayName: "Bot", isFriend: false, isBot: true },
};

function makeHost(backendOverrides: Record<string, unknown> = {}) {
  const opened: UserDto[] = [];
  const getProfileByMid = vi.fn(async (mid: string): Promise<UserDto> => {
    const user = USERS[mid];
    if (!user) {
      const kind = mid.startsWith("p") ? "squareMember"
        : mid.startsWith("v") ? "squareBot" : "user";
      throw new Error(PROFILE_POPUP_NOT_FOUND[kind]);
    }
    return user;
  });
  const backend = {
    kind: "mock",
    subscribe: () => () => {},
    getProfile: async () => ({ mid: "u-self", displayName: "自分" }),
    listFriends: async () => [USERS["u-friend"]],
    getProfileByMid,
    ...backendOverrides,
  } as unknown as LineBackend;
  const ui: HostUi = {
    toast: vi.fn(),
    confirm: async () => true,
    openProfile: (user) => { opened.push(user); },
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    applyExtensionTheme: vi.fn(),
    applyTabsVisibility: vi.fn(),
    clipboardWriteText: vi.fn(async () => {}),
    clipboardWriteImage: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
  };
  const host = new ExtensionHost({
    backend,
    store: new MemoryExtensionStore(),
    ui,
    createTransport: (): GuestTransport => {
      let handler: ((msg: GuestMessage) => void) | null = null;
      return {
        post: (msg: HostMessage) => {
          if (msg.kind === "init") {
            queueMicrotask(() => handler?.({ kind: "guest-ready" }));
          }
        },
        onMessage: (h) => { handler = h; },
        terminate: () => {},
      };
    },
  });
  return { host, opened, getProfileByMid };
}

async function install(host: ExtensionHost, id: string, scopes: string[]) {
  const zip = createZip({
    "manifest.json": JSON.stringify({
      manifestVersion: 1, id, name: id, version: "1.0.0",
      main: "main.js", scopes,
    }),
    "main.js": "// noop",
  });
  const { files } = await host.inspectZip(zip);
  await host.install(files);
}

async function makeInstalled(backendOverrides: Record<string, unknown> = {}) {
  const ctx = makeHost(backendOverrides);
  await ctx.host.start();
  await install(ctx.host, "popup-ext", ["ui.profilePopup"]);
  await install(ctx.host, "no-scope-ext", ["friends.read"]);
  return ctx;
}

describe("friends.profilePopup host API", () => {
  it("opens u/p/v profiles and resolves only {mid, kind, opened}", async () => {
    const { host, opened } = await makeInstalled();
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: " u-friend " }),
    ).resolves.toEqual({ mid: "u-friend", kind: "user", opened: true });
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "u-stranger" }),
    ).resolves.toEqual({ mid: "u-stranger", kind: "user", opened: true });
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "p-member" }),
    ).resolves.toEqual({ mid: "p-member", kind: "squareMember", opened: true });
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "v-bot" }),
    ).resolves.toEqual({ mid: "v-bot", kind: "squareBot", opened: true });
    expect(opened.map((u) => u.mid)).toEqual(
      ["u-friend", "u-stranger", "p-member", "v-bot"],
    );
    // Non-friend display data reaches the host UI, not the extension.
    expect(opened[1].isFriend).toBe(false);
  });

  it("requires the ui.profilePopup scope (friends.read is not enough)", async () => {
    const { host, opened, getProfileByMid } = await makeInstalled();
    await expect(
      host.callApi("no-scope-ext", "friends.profilePopup", { mid: "u-friend" }),
    ).rejects.toThrow(
      "scope not granted: ui.profilePopup (required for friends.profilePopup)",
    );
    expect(getProfileByMid).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("rejects empty / non-string / malformed mids without opening", async () => {
    const { host, opened, getProfileByMid } = await makeInstalled();
    for (const mid of ["", "   ", 123, undefined, null]) {
      await expect(
        host.callApi("popup-ext", "friends.profilePopup", { mid }),
      ).rejects.toThrow("parameter mid (string) is required");
    }
    for (const mid of ["x-abc", "U-friend", "u friend", "u\tfriend", `u${"a".repeat(128)}`]) {
      await expect(
        host.callApi("popup-ext", "friends.profilePopup", { mid }),
      ).rejects.toThrow("profilePopup: mid の形式が不正です");
    }
    expect(getProfileByMid).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("rejects c/r/s/m/t mids as unsupported with a reason", async () => {
    const { host, opened, getProfileByMid } = await makeInstalled();
    const cases: [string, string][] = [
      ["c-group", "profilePopup: グループのmidはプロフィール表示未対応です"],
      ["r-room", "profilePopup: ルームのmidはプロフィール表示未対応です"],
      ["s-square", "profilePopup: オープンチャットのmidはプロフィール表示未対応です"],
      ["m-chat", "profilePopup: オープンチャットトークのmidはプロフィール表示未対応です"],
      ["t-chat", "profilePopup: オープンチャットトークのmidはプロフィール表示未対応です"],
    ];
    for (const [mid, message] of cases) {
      await expect(
        host.callApi("popup-ext", "friends.profilePopup", { mid }),
      ).rejects.toThrow(message);
    }
    expect(getProfileByMid).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("fetch failure rejects and opens nothing", async () => {
    const { host, opened } = await makeInstalled();
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "u-unknown" }),
    ).rejects.toThrow(PROFILE_POPUP_NOT_FOUND.user);
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "p-unknown" }),
    ).rejects.toThrow(PROFILE_POPUP_NOT_FOUND.squareMember);
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "v-unknown" }),
    ).rejects.toThrow(PROFILE_POPUP_NOT_FOUND.squareBot);
    expect(opened).toEqual([]);
  });

  it("backend without getProfileByMid is an explicit error", async () => {
    const { host, opened } = await makeInstalled({ getProfileByMid: undefined });
    await expect(
      host.callApi("popup-ext", "friends.profilePopup", { mid: "u-friend" }),
    ).rejects.toThrow("profilePopup is not supported by this backend");
    expect(opened).toEqual([]);
  });

  it("concurrent calls for the same mid share one fetch", async () => {
    let release!: (user: UserDto) => void;
    const gate = new Promise<UserDto>((resolve) => { release = resolve; });
    const getProfileByMid = vi.fn(() => gate);
    const { host, opened } = await makeInstalled({ getProfileByMid });
    const first = host.callApi("popup-ext", "friends.profilePopup", { mid: "u-friend" });
    const second = host.callApi("popup-ext", "friends.profilePopup", { mid: "u-friend" });
    release(USERS["u-friend"]);
    await expect(first).resolves.toEqual(
      { mid: "u-friend", kind: "user", opened: true },
    );
    await expect(second).resolves.toEqual(
      { mid: "u-friend", kind: "user", opened: true },
    );
    expect(getProfileByMid).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(1);
    // After completion the next call fetches again.
    await host.callApi("popup-ext", "friends.profilePopup", { mid: "u-friend" });
    expect(getProfileByMid).toHaveBeenCalledTimes(2);
  });

  it("searchByMid is removed (unknown method)", async () => {
    const { host } = await makeInstalled();
    await expect(
      host.callApi("popup-ext", "friends.searchByMid", { mid: "u-friend" }),
    ).rejects.toThrow("unknown method: friends.searchByMid");
  });
});

describe("ui.profilePopup scope registration", () => {
  it("is a known, non-dangerous scope with an approval description", () => {
    expect(SCOPES).toContain("ui.profilePopup");
    expect(DANGEROUS_SCOPES.has("ui.profilePopup")).toBe(false);
    expect(SCOPE_DESCRIPTIONS["ui.profilePopup"]).toContain(
      "友だちでないユーザー",
    );
    const files = {
      "manifest.json": new Uint8Array(),
      "main.js": new Uint8Array(),
    };
    const manifest = validateManifest({
      manifestVersion: 1, id: "popup-ext", name: "x", version: "1.0.0",
      main: "main.js", scopes: ["ui.profilePopup"],
    }, files);
    expect(manifest.scopes).toEqual(["ui.profilePopup"]);
  });

  it("SDK / web SDK / d.ts expose profilePopup and not searchByMid", () => {
    expect(SDK_SOURCE).toContain("profilePopup");
    expect(SDK_SOURCE).not.toContain("searchByMid");
    const web = readFileSync(new URL("../web/lineextweb.js", import.meta.url), "utf8");
    expect(web).toContain("profilePopup");
    expect(web).not.toContain("searchByMid");
    const dts = readFileSync(new URL("../types/lineext.d.ts", import.meta.url), "utf8");
    expect(dts).toContain("profilePopup(mid: string)");
    expect(dts).toContain('"ui.profilePopup"');
    expect(dts).not.toContain("searchByMid");
  });
});

describe("MockBackend.getProfileByMid", () => {
  let backend: MockBackend | undefined;
  afterEach(() => {
    backend?.dispose();
    backend = undefined;
  });

  async function makeReady() {
    backend = new MockBackend(
      { ...DEFAULT_SETTINGS, backendKind: "mock" },
      { tokenReadyDelayMs: 1, replyDelayMs: 10 },
    );
    await backend.loginWithToken("mock-token");
    return backend;
  }

  it("resolves friend / stranger / official / self", async () => {
    const b = await makeReady();
    expect(await b.getProfileByMid("u-aoi")).toMatchObject({
      mid: "u-aoi", isFriend: true,
    });
    const stranger = await b.getProfileByMid("u-stranger");
    expect(stranger.isFriend).toBe(false);
    expect(stranger.displayName).toBeTruthy();
    expect(stranger.statusMessage).toBeTruthy();
    // The stranger seed stays out of the friend list.
    expect((await b.listFriends()).map((f) => f.mid)).not.toContain("u-stranger");
    expect(await b.getProfileByMid("u-official")).toMatchObject({
      isFriend: false, isOfficial: true,
    });
    expect(await b.getProfileByMid("u-self")).toMatchObject({
      mid: "u-self", isSelf: true,
    });
  });

  it("resolves p… members (joined / own / pending) and the v… bot", async () => {
    const b = await makeReady();
    expect(await b.getProfileByMid("p-mock-member")).toMatchObject({
      mid: "p-mock-member", membershipState: "JOINED",
    });
    expect(await b.getProfileByMid("p-mock-self")).toMatchObject({
      mid: "p-mock-self", isSelf: true,
    });
    expect(await b.getProfileByMid("p-pending-1")).toMatchObject({
      membershipState: "JOIN_REQUESTED",
    });
    expect(await b.getProfileByMid("v-mock-bot")).toMatchObject({
      mid: "v-mock-bot", isBot: true,
    });
    // Profile-only p… seeds stay out of the member list.
    const members = await b.listSquareMembers("m-hobby-talk");
    expect(members.map((m) => m.mid)).not.toContain("p-mock-member");
  });

  it("unknown mids throw the not-found wording per kind", async () => {
    const b = await makeReady();
    await expect(b.getProfileByMid("u-unknown"))
      .rejects.toThrow(PROFILE_POPUP_NOT_FOUND.user);
    await expect(b.getProfileByMid("p-unknown"))
      .rejects.toThrow(PROFILE_POPUP_NOT_FOUND.squareMember);
    await expect(b.getProfileByMid("v-unknown"))
      .rejects.toThrow(PROFILE_POPUP_NOT_FOUND.squareBot);
  });
});
