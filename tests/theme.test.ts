// 着せ替え変換層（src/theme/convert.ts）と拡張API
// ui.applyThemeZip / ui.setThemeImages / ui.clearThemeImages のテスト。
// フィクスチャは実テーマZIPの theme.json 抜粋（色・画像名のみ）。
import { describe, expect, it, vi } from "vitest";
import type { LineBackend } from "../src/backend/types";
import {
  ExtensionHost,
  HOST_KV_ID,
  type ExtensionThemeData,
  type HostUi,
} from "../src/extensions/host";
import { MemoryExtensionStore } from "../src/extensions/store";
import type { GuestTransport } from "../src/extensions/types";
import { createZip } from "../src/extensions/zip";
import {
  COLOR_MAP,
  IMAGE_MAP,
  MAX_THEME_IMAGE_BYTES,
  THEME_IMAGE_SLOTS,
  convertThemeColor,
  convertThemeJson,
  convertThemeZip,
  flattenThemeJson,
  parseThemeJson,
  slotCssVars,
  validateThemeImagesInput,
} from "../src/theme/convert";

// 1x1 透明PNG。
const PNG_1PX = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);
const pngBlob = () => new Blob([PNG_1PX as BlobPart], { type: "image/png" });

// 実テーマ（Crayonshinchan20）theme.json の抜粋。
const THEME_JSON = {
  manifest: { name: "FixtureTheme", platform: "Android" },
  "chathistory.view.common": {
    background: {
      color: "#fff8d6",
      image: { normal: "chatroom_bg_pattern.png", pattern: true, top: ["chatroom_bg_spacer.png"] },
    },
  },
  "tabBar.bottom": {
    background: { image: "gnb_bottom_bg_pattern.png", pattern: true },
    text: { color: { normal: "#588e24", selected: "#473721" } },
    badge: { background: { image: "gnb_bottom_num_bg.9.png" }, text: { color: "#ffffff" } },
  },
  "tabBar.bottom.icon": {
    home: { normal: { image: "gnb_bottom_ic_friends_normal.png" }, selected: { image: "gnb_bottom_ic_friends_selected.png" } },
    chat: { normal: { image: "gnb_bottom_ic_chats_normal.png" }, selected: { image: "gnb_bottom_ic_chats_selected.png" } },
    voom: { normal: { image: "gnb_bottom_ic_timeline_normal.png" }, selected: { image: "gnb_bottom_ic_timeline_selected.png" } },
    wallet: { normal: { image: "gnb_bottom_ic_more_normal.png" }, selected: { image: "gnb_bottom_ic_more_selected.png" } },
  },
  "navigationBar": {
    status: { background: { color: "#f6cf8b" } },
    background: { image: "header_bg_pattern.png", pattern: true },
    title: { text: { color: "#473721" } },
    button: { tintcolor: { normal: "#473721", pressed: "#b2473721", dimmed: "#bfb491" } },
  },
  "list.common": {
    background: { color: { normal: "#fff8d6", pressed: "#f9ecc9" } },
    divider: { background: { color: "#efdab9" } },
    name: { text: { color: { normal: "#473721" } } },
  },
  "chatlist.item": {
    nameText: { color: "#473721" },
    messageText: { color: "#eaa24c" },
    timeText: { color: "#bcab88" },
    newIcon: { image: "list_category_chat_new.png" },
  },
  "chathistory.balloon": {
    send: {
      background: { image: { normal: "chatroom_balloon_send_normal.9.png" } },
      notail: { background: { image: { normal: "chatroom_balloon_notail_send_normal.9.png" } } },
      inside: { background: { color: { normal: "#fadf96" } } },
      divider: { background: { color: "#dcc075" } },
    },
    recv: {
      background: { image: { normal: "chatroom_balloon_rec_normal.9.png" } },
      notail: { background: { image: { normal: "chatroom_balloon_notail_rec_normal.9.png" } } },
      inside: { background: { color: { normal: "#ffc1b3" } } },
      divider: { background: { color: "#e6a293" } },
    },
  },
  "chathistory.text": {
    send: { msg: { text: { color: "#473721" } } },
    recv: { msg: { text: { color: "#473721" } } },
  },
  "chathistory.common": {
    datebar: { background: { image: "chatroom_date.9.png" }, text: { color: "#ffffff" } },
    name: { color: { normal: "#8f6f4c" } },
    time: { color: "#8f6f4c" },
  },
  "chathistory.input": {
    background: { image: "chatroom_input_bg.9.png" },
    inputText: { color: "#473721", hint: "#6f9056" },
    sendButton: { background: { color: { normal: "#ed4d32", pressed: "#7fed4d32" } } },
  },
  "theme.variable": {
    list_background: "#fff8d6",
    list_mainText: "#473721",
    list_badge_background: "#ed4d32",
    primaryButton_background: "#66c7a3",
    primaryButton_text: "#ffffff",
  },
  "unknown.future": { something: { color: "#000000", image: "nope.png" } },
};

function themeFiles(): Record<string, Uint8Array> {
  const names = [
    "chatroom_bg_pattern.png", "chatroom_bg_spacer.png", "gnb_bottom_bg_pattern.png",
    "gnb_bottom_num_bg.9.png", "gnb_bottom_ic_friends_normal.png",
    "gnb_bottom_ic_friends_selected.png", "gnb_bottom_ic_chats_normal.png",
    "gnb_bottom_ic_chats_selected.png", "gnb_bottom_ic_timeline_normal.png",
    "gnb_bottom_ic_timeline_selected.png", "gnb_bottom_ic_more_normal.png",
    "gnb_bottom_ic_more_selected.png", "header_bg_pattern.png",
    "list_category_chat_new.png", "chatroom_balloon_send_normal.9.png",
    "chatroom_balloon_notail_send_normal.9.png", "chatroom_balloon_rec_normal.9.png",
    "chatroom_balloon_notail_rec_normal.9.png", "chatroom_date.9.png",
    "chatroom_input_bg.9.png",
  ];
  return Object.fromEntries(names.map((name) => [`images/${name}`, PNG_1PX]));
}

describe("theme convert", () => {
  it("converts colors incl. #aarrggbb -> #rrggbbaa", () => {
    expect(convertThemeColor("#FFF8D6")).toBe("#fff8d6");
    expect(convertThemeColor("#b2473721")).toBe("#473721b2");
    expect(convertThemeColor("#ff473721")).toBe("#473721");
    expect(convertThemeColor("#00000000")).toBe("#00000000");
    expect(convertThemeColor("red")).toBeNull();
    expect(convertThemeColor("#12345")).toBeNull();
    expect(convertThemeColor("#1234567")).toBeNull();
    expect(convertThemeColor(123)).toBeNull();
    expect(convertThemeColor(undefined)).toBeNull();
  });

  it("flattens dotted top keys + nested objects", () => {
    const flat = flattenThemeJson(THEME_JSON);
    expect(flat["chathistory.view.common.background.color"]).toBe("#fff8d6");
    expect(flat["tabBar.bottom.icon.home.normal.image"])
      .toBe("gnb_bottom_ic_friends_normal.png");
    expect(flat["manifest.name"]).toBe("FixtureTheme");
  });

  it("maps variables and image slots (nav home/chat/voom/more)", () => {
    const converted = convertThemeJson(THEME_JSON, themeFiles());
    expect(converted.name).toBe("FixtureTheme");
    const v = converted.variables;
    expect(v["--bg"]).toBe("#fff8d6");
    expect(v["--bg-room"]).toBe("#fff8d6");
    expect(v["--room-bg"]).toBe("#fff8d6");
    expect(v["--text"]).toBe("#473721");
    expect(v["--gnb-text"]).toBe("#588e24");
    expect(v["--gnb-text-selected"]).toBe("#473721");
    expect(v["--badge-bg"]).toBe("#ed4d32");
    expect(v["--badge-text"]).toBe("#ffffff");
    expect(v["--header-bg"]).toBe("#f6cf8b");
    expect(v["--header-text"]).toBe("#473721");
    expect(v["--header-btn-pressed"]).toBe("#473721b2");
    expect(v["--list-name"]).toBe("#473721");
    expect(v["--list-sub"]).toBe("#eaa24c");
    expect(v["--list-time"]).toBe("#bcab88");
    expect(v["--bubble-own"]).toBe("#fadf96");
    expect(v["--bubble-other"]).toBe("#ffc1b3");
    expect(v["--bubble-own-divider"]).toBe("#dcc075");
    expect(v["--date-text"]).toBe("#ffffff");
    expect(v["--composer-hint"]).toBe("#6f9056");
    expect(v["--send-btn-bg"]).toBe("#ed4d32");
    expect(v["--send-btn-bg-pressed"]).toBe("#ed4d327f");
    expect(v["--btn-bg"]).toBe("#66c7a3");
    // 9-patch slice/width（画像があるスロットのみ）
    expect(v["--bubble-own-slice"]).toBe("28 30 28 22");
    expect(v["--bubble-other-slice"]).toBe("28 22 28 30");
    expect(v["--composer-bg-slice"]).toBe("8 8 8 8");
    const slots = Object.keys(converted.images).sort();
    expect(slots).toEqual([
      "badge-bg", "bubble-other", "bubble-other-notail", "bubble-own",
      "bubble-own-notail", "composer-bg", "date-bg", "gnb-bg", "header-bg",
      "nav-chats", "nav-chats-selected", "nav-friends", "nav-friends-selected",
      "nav-settings", "nav-settings-selected", "nav-squares",
      "nav-squares-selected", "new-badge", "room-bg", "room-bg-top",
    ]);
    expect(converted.images["bubble-own"]?.type).toBe("image/png");
  });

  it("skips invalid colors/images and unknown keys", () => {
    const converted = convertThemeJson(
      {
        "list.common": { background: { color: { normal: "url(evil)" } } },
        "tabBar.bottom": { background: { image: "evil.svg" } },
        "navigationBar": { background: { image: "missing.png" } },
        "chathistory.view.common": {
          background: { color: "#112233", image: { normal: "notpng.png" } },
        },
      },
      { "images/notpng.png": new TextEncoder().encode("<svg onload=alert(1)>") },
    );
    expect(converted.variables["--list-bg"]).toBeUndefined();
    expect(converted.variables["--bg-room"]).toBe("#112233");
    expect(Object.keys(converted.images)).toEqual([]);
  });

  it("converts a theme zip (root and nested dir)", async () => {
    const zip = createZip({
      "theme.json": JSON.stringify(THEME_JSON),
      ...themeFiles(),
    });
    const converted = await convertThemeZip(zip);
    expect(converted.name).toBe("FixtureTheme");
    expect(converted.images["gnb-bg"]).toBeDefined();

    const nested = createZip({
      "ThemeX/theme.json": JSON.stringify(THEME_JSON),
      ...Object.fromEntries(
        Object.entries(themeFiles()).map(([path, bytes]) => [`ThemeX/${path}`, bytes]),
      ),
    });
    expect((await convertThemeZip(nested)).images["header-bg"]).toBeDefined();
    await expect(convertThemeZip(createZip({ "a.txt": "x" })))
      .rejects.toThrow(/theme\.json not found/);
  });

  it("mapping tables cover 150-250 candidate keys, all slots", () => {
    const candidates = COLOR_MAP.reduce((n, [, keys]) => n + keys.length, 0)
      + IMAGE_MAP.reduce((n, [, keys]) => n + keys.length, 0);
    expect(candidates).toBeGreaterThanOrEqual(150);
    expect(candidates).toBeLessThanOrEqual(250);
    expect(IMAGE_MAP.map(([slot]) => slot).sort())
      .toEqual([...THEME_IMAGE_SLOTS].sort());
    expect(slotCssVars("nav-addFriend"))
      .toEqual(["--img-nav-addFriend", "--img-nav-add-friend"]);
  });

  it("validates setThemeImages input", async () => {
    const ok = await validateThemeImagesInput({
      "bubble-own": pngBlob(),
      "nav-add-friend": PNG_1PX,
    });
    expect(Object.keys(ok).sort()).toEqual(["bubble-own", "nav-addFriend"]);
    await expect(validateThemeImagesInput({ nope: pngBlob() }))
      .rejects.toThrow(/unknown theme image slot/);
    await expect(validateThemeImagesInput({
      "bubble-own": new Blob(["<svg/>"], { type: "image/svg+xml" }),
    })).rejects.toThrow(/not a valid PNG/);
    const big = new Uint8Array(MAX_THEME_IMAGE_BYTES + 1);
    big.set(PNG_1PX);
    await expect(validateThemeImagesInput({ "room-bg": big }))
      .rejects.toThrow(/too large/);
    await expect(validateThemeImagesInput({})).rejects.toThrow(/empty/);
  });
});

// ------------------------------------------------------------- host API --

function fakeUi(): HostUi & { themes: (ExtensionThemeData | null)[] } {
  const ui = {
    themes: [] as (ExtensionThemeData | null)[],
    toast: vi.fn(),
    confirm: async () => true,
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    applyExtensionTheme: (data: ExtensionThemeData | null) => {
      ui.themes.push(data);
    },
    applyTabsVisibility: vi.fn(),
    clipboardWriteText: vi.fn(async () => {}),
    clipboardWriteImage: vi.fn(async () => {}),
    notify: vi.fn(async () => {}),
  };
  return ui;
}

async function makeHost(store = new MemoryExtensionStore()) {
  const ui = fakeUi();
  const backend = {
    kind: "mock",
    subscribe: () => () => {},
  } as unknown as LineBackend;
  const transport: GuestTransport = {
    post: () => {},
    onMessage: () => {},
    terminate: () => {},
  };
  const host = new ExtensionHost({
    backend,
    store,
    ui,
    createTransport: () => transport,
  });
  await host.start();
  return { host, ui, store };
}

async function installThemeExt(host: ExtensionHost, scopes = ["ui.themeImages"]) {
  const { files } = await host.inspectZip(createZip({
    "manifest.json": JSON.stringify({
      manifestVersion: 1, id: "theme-ext", name: "テーマ", version: "1.0.0",
      main: "main.js", scopes,
    }),
    "main.js": "// noop",
  }));
  await host.install(files);
}

const themeZipBlob = () => new Blob(
  [createZip({ "theme.json": JSON.stringify(THEME_JSON), ...themeFiles() }) as BlobPart],
  { type: "application/zip" },
);

describe("parseThemeJson", () => {
  it("accepts legacy unquoted keys (basic theme)", () => {
    const parsed = parseThemeJson(
      '{"chathistory.balloon.send":{"background.image":{normal:"a.9.png",pressed:"b.9.png"}}}',
    ) as Record<string, Record<string, Record<string, string>>>;
    expect(parsed["chathistory.balloon.send"]["background.image"].normal)
      .toBe("a.9.png");
  });
});

describe("theme extension API", () => {
  it("applyThemeZip / setThemeImages merge / clearThemeImages", async () => {
    const { host, ui } = await makeHost();
    await installThemeExt(host);
    const result = await host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: themeZipBlob(),
    }) as { name: string; slots: string[]; modes?: unknown };
    expect(result.name).toBe("FixtureTheme");
    expect(result.slots).toContain("bubble-own");
    expect(result.modes).toBeUndefined();
    expect(ui.themes.at(-1)?.variables["--bubble-own"]).toBe("#fadf96");
    expect(host.extensionThemeInfo()).toMatchObject({
      name: "FixtureTheme", hasData: true, updatedBy: "theme-ext",
    });

    // 部分差し替えはマージされ、ZIPの色・他スロットは残る。
    await host.callApi("theme-ext", "ui.setThemeImages", {
      images: { "room-bg": pngBlob() },
    });
    const merged = ui.themes.at(-1)!;
    expect(merged.variables["--bubble-own"]).toBe("#fadf96");
    expect(merged.images["bubble-own"]).toBeDefined();
    expect(merged.images["room-bg"]).toBeDefined();

    await host.callApi("theme-ext", "ui.clearThemeImages", {});
    expect(ui.themes.at(-1)).toBeNull();
    expect(host.extensionThemeInfo().hasData).toBe(false);
  });

  it("light/dark mode targets are read-only errors; extension is accepted", async () => {
    const { host, ui } = await makeHost();
    await installThemeExt(host, ["ui.themeImages", "ui.theme"]);
    for (const mode of ["light", "dark"]) {
      await expect(host.callApi("theme-ext", "ui.applyThemeZip", {
        blob: themeZipBlob(), mode,
      })).rejects.toThrow(/read-only/);
      await expect(host.callApi("theme-ext", "ui.setThemeImages", {
        images: { "room-bg": pngBlob() }, mode,
      })).rejects.toThrow(/read-only/);
      await expect(host.callApi("theme-ext", "ui.clearThemeImages", { mode }))
        .rejects.toThrow(/read-only/);
      await expect(host.callApi("theme-ext", "ui.setTheme", {
        variables: { "--green": "#123456" }, mode,
      })).rejects.toThrow(/read-only/);
      await expect(host.callApi("theme-ext", "ui.setIcons", {
        icons: { chats: { off: "data:image/png;base64,iVBORw0KGgo=" } }, mode,
      })).rejects.toThrow(/read-only/);
    }
    await expect(host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: themeZipBlob(), mode: "sepia",
    })).rejects.toThrow(/invalid theme mode/);
    // 旧 {mode:"extension"} は受理される。
    await host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: themeZipBlob(), mode: "extension",
    });
    expect(ui.themes.at(-1)?.variables["--bubble-own"]).toBe("#fadf96");
  });

  it("setTheme/setIcons live in the same host-held data", async () => {
    const { host, ui } = await makeHost();
    await installThemeExt(host, ["ui.themeImages", "ui.theme"]);
    await host.callApi("theme-ext", "ui.applyThemeZip", { blob: themeZipBlob() });
    await host.callApi("theme-ext", "ui.setTheme", {
      variables: { "--green": "#123456" },
    });
    const png = "data:image/png;base64,iVBORw0KGgo=";
    await host.callApi("theme-ext", "ui.setIcons", {
      icons: { chats: { off: png } },
    });
    expect(ui.themes.at(-1)?.cssVariables).toEqual({ "--green": "#123456" });
    expect(ui.themes.at(-1)?.icons).toEqual({ chats: { off: png } });
    // ZIP由来分を解除しても setTheme/setIcons 分は残る。
    await host.callApi("theme-ext", "ui.clearThemeImages", {});
    expect(ui.themes.at(-1)?.variables).toEqual({});
    expect(ui.themes.at(-1)?.cssVariables).toEqual({ "--green": "#123456" });
    expect(ui.themes.at(-1)?.icons).toEqual({ chats: { off: png } });
    await host.callApi("theme-ext", "ui.clearTheme", {});
    await host.callApi("theme-ext", "ui.clearIcons", {});
    expect(ui.themes.at(-1)).toBeNull();
  });

  it("requires ui.themeImages scope and valid PNG", async () => {
    const { host } = await makeHost();
    await installThemeExt(host, ["ui.theme"]);
    await expect(host.callApi("theme-ext", "ui.applyThemeZip", { blob: themeZipBlob() }))
      .rejects.toThrow(/scope not granted: ui\.themeImages/);

    const { host: host2 } = await makeHost();
    await installThemeExt(host2);
    await expect(host2.callApi("theme-ext", "ui.setThemeImages", {
      images: { "bubble-own": new Blob(["x"]) },
    })).rejects.toThrow(/not a valid PNG/);
    await expect(host2.callApi("theme-ext", "ui.applyThemeZip", { blob: pngBlob() }))
      .rejects.toThrow(/not a zip|theme\.json/);
  });

  it("data is host-held: disable/uninstall keep it, restart restores, settings clear removes", async () => {
    const store = new MemoryExtensionStore();
    const { host, ui } = await makeHost(store);
    await installThemeExt(host);
    await host.callApi("theme-ext", "ui.applyThemeZip", { blob: themeZipBlob() });
    const applied = ui.themes.length;

    await host.setEnabled("theme-ext", false);
    await host.setEnabled("theme-ext", true);
    // 無効化/有効化でデータは消えも再適用もされない（本体保持）。
    expect(ui.themes.length).toBe(applied);
    expect(host.extensionThemeInfo().hasData).toBe(true);

    const { host: host2, ui: ui2 } = await makeHost(store);
    await host2.restoreUiState();
    expect(ui2.themes.at(-1)?.variables["--bubble-own"]).toBe("#fadf96");
    expect(ui2.themes.at(-1)?.images["nav-friends"]).toBeDefined();

    await host2.uninstall("theme-ext");
    expect(host2.extensionThemeInfo().hasData).toBe(true);
    expect(await store.kvGet(HOST_KV_ID, "__extensionTheme")).toBeDefined();

    await host2.clearExtensionTheme();
    expect(ui2.themes.at(-1)).toBeNull();
    expect(await store.kvGet(HOST_KV_ID, "__extensionTheme")).toBeUndefined();
  });

  it("migrates only the extension part of legacy per-extension data", async () => {
    const store = new MemoryExtensionStore();
    const { host, ui } = await makeHost(store);
    await installThemeExt(host, ["ui.themeImages", "ui.theme"]);
    await store.kvSet("theme-ext", "__themePackage", {
      light: { variables: { "--bubble-own": "#111111" }, images: {}, name: "Light" },
      dark: { variables: { "--bubble-own": "#222222" }, images: {}, name: "Dark" },
      extension: { variables: { "--bubble-own": "#333333" }, images: {}, name: "Ext" },
    });
    await store.kvSet("theme-ext", "__theme", { "--green": "#123456" });
    const png = "data:image/png;base64,iVBORw0KGgo=";
    await store.kvSet("theme-ext", "__icons", { chats: { off: png } });
    await host.restoreUiState();
    expect(ui.themes.at(-1)?.name).toBe("Ext");
    expect(ui.themes.at(-1)?.variables["--bubble-own"]).toBe("#333333");
    expect(ui.themes.at(-1)?.cssVariables).toEqual({ "--green": "#123456" });
    expect(ui.themes.at(-1)?.icons).toEqual({ chats: { off: png } });
    // 旧キーは移行後に消え、本体領域へ保存される。
    expect(await store.kvGet("theme-ext", "__themePackage")).toBeUndefined();
    expect(await store.kvGet("theme-ext", "__theme")).toBeUndefined();
    expect(await store.kvGet("theme-ext", "__icons")).toBeUndefined();
    expect(await store.kvGet(HOST_KV_ID, "__extensionTheme")).toBeDefined();
  });

  it("migrates legacy single package as extension theme data", async () => {
    const store = new MemoryExtensionStore();
    const { host, ui } = await makeHost(store);
    await installThemeExt(host);
    await store.kvSet("theme-ext", "__themePackage", {
      variables: { "--bubble-own": "#123456" }, images: {}, name: "Legacy",
    });
    await host.restoreUiState();
    expect(ui.themes.at(-1)?.name).toBe("Legacy");
    expect(ui.themes.at(-1)?.variables["--bubble-own"]).toBe("#123456");
  });
});
