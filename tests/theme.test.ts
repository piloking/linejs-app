// 着せ替え変換層（src/theme/convert.ts）と拡張API
// ui.applyThemeZip / ui.setThemeImages / ui.clearThemeImages のテスト。
// フィクスチャは実テーマZIPの theme.json 抜粋（色・画像名のみ）。
import { readFileSync } from "node:fs";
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
  alphaBBox,
  badgeTrimRect,
  bubblePaddingCss,
  convertThemeColor,
  convertThemeJson,
  convertThemeZip,
  flattenThemeJson,
  navIconCanvasPlan,
  ninePatchSliceCss,
  ninePatchWidthCss,
  parseThemeJson,
  pngDimensions,
  slotCssVars,
  unionAlphaBBox,
  validateThemeImagesInput,
} from "../src/theme/convert";
import {
  MAX_THEME_FONT_BYTES,
  detectThemeFontFormat,
} from "../src/theme/font";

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
    openchats: { normal: { image: "gnb_bottom_ic_openchat_normal.png" }, selected: { image: "gnb_bottom_ic_openchat_selected.png" } },
    more: { normal: { image: "gnb_bottom_ic_more_normal.png" }, selected: { image: "gnb_bottom_ic_more_selected.png" } },
    // 意味が違うアイコンは流用されないことの確認用（§1）。
    voom: { normal: { image: "gnb_bottom_ic_voom_normal.png" }, selected: { image: "gnb_bottom_ic_voom_selected.png" } },
    wallet: { normal: { image: "gnb_bottom_ic_wallet_normal.png" }, selected: { image: "gnb_bottom_ic_wallet_selected.png" } },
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
    "gnb_bottom_ic_chats_selected.png", "gnb_bottom_ic_openchat_normal.png",
    "gnb_bottom_ic_openchat_selected.png", "gnb_bottom_ic_more_normal.png",
    "gnb_bottom_ic_voom_normal.png", "gnb_bottom_ic_voom_selected.png",
    "gnb_bottom_ic_wallet_normal.png", "gnb_bottom_ic_wallet_selected.png",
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

  it("maps variables and image slots (nav home/chat/openchats/more)", () => {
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
    // ステータスバー色（#f6cf8b）はヘッダ地にしない（§8）。
    expect(v["--header-bg"]).toBe("#fff8d6");
    // semantic が無いので muted は本文色からの導出（§8）。
    expect(v["--muted"]).toBe("#47372199");
    expect(v["--muted-strong"]).toBe("#473721cc");
    expect(v["--date-bg"]).toBeUndefined();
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
    // 9-patch slice は寸法比例（%）、width は slice 比例（§8）。
    // notail は tail と同一キャンバスなので同じ slice/width
    // （しっぽ側を落とすと角丸弧が伸縮域に入って歪む）。
    expect(v["--bubble-own-slice"]).toBe("38.9% 37% 38.9% 27.2%");
    expect(v["--bubble-other-slice"]).toBe("38.9% 27.2% 38.9% 37%");
    expect(v["--bubble-own-notail-slice"]).toBe(v["--bubble-own-slice"]);
    expect(v["--bubble-other-notail-slice"]).toBe(v["--bubble-other-slice"]);
    expect(v["--bubble-own-width"]).toBe("8px 9px 8px 6px");
    expect(v["--bubble-own-notail-width"]).toBe(v["--bubble-own-width"]);
    expect(v["--bubble-other-notail-width"]).toBe(v["--bubble-other-width"]);
    expect(v["--composer-bg-slice"]).toBe("40%");
    expect(v["--badge-bg-slice"]).toBe("45%");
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

  it("does not reuse voom/wallet/invite/contacts icons for nav slots (§1)", () => {
    const converted = convertThemeJson(
      {
        "tabBar.bottom.icon": {
          voom: { normal: { image: "voom.png" }, selected: { image: "voom_s.png" } },
          wallet: { normal: { image: "wallet.png" }, selected: { image: "wallet_s.png" } },
          apps: { normal: { image: "apps.png" } },
        },
        "addFriend.tab.icon": {
          invite: { image: { normal: "invite.png", pressed: "invite_p.png" } },
        },
      },
      Object.fromEntries(
        ["voom.png", "voom_s.png", "wallet.png", "wallet_s.png", "apps.png",
          "invite.png", "invite_p.png"]
          .map((name) => [`images/${name}`, PNG_1PX]),
      ),
    );
    expect(Object.keys(converted.images)).toEqual([]);
    expect(converted.compatSlots).toEqual([]);
  });

  it("compatIcons fills only missing nav slots from voom/wallet/invite", () => {
    const json = {
      "tabBar.bottom.icon": {
        voom: { normal: { image: "voom.png" }, selected: { image: "voom_s.png" } },
        wallet: { normal: { image: "wallet.png" }, selected: { image: "wallet_s.png" } },
        apps: { normal: { image: "apps.png" }, selected: { image: "apps_s.png" } },
      },
      "addFriend.tab.icon": {
        invite: { image: { normal: "invite.png", pressed: "invite_p.png" } },
      },
    };
    const files = Object.fromEntries(
      ["voom.png", "voom_s.png", "wallet.png", "wallet_s.png", "apps.png",
        "apps_s.png", "invite.png", "invite_p.png"]
        .map((name) => [`images/${name}`, PNG_1PX]),
    );
    const allowed = convertThemeJson(json, files, { compatIcons: true });
    expect(Object.keys(allowed.images).sort()).toEqual([
      "nav-addFriend", "nav-addFriend-selected", "nav-settings",
      "nav-settings-selected", "nav-squares", "nav-squares-selected",
    ]);
    expect([...allowed.compatSlots].sort()).toEqual([
      "nav-addFriend", "nav-addFriend-selected", "nav-settings",
      "nav-settings-selected", "nav-squares", "nav-squares-selected",
    ]);
    const denied = convertThemeJson(json, files, { compatIcons: false });
    expect(Object.keys(denied.images)).toEqual([]);
    expect(denied.compatSlots).toEqual([]);
  });

  it("compatIcons: newsrow fills add-friend, preferred over invite", () => {
    const sized = (extra: number) => {
      const bytes = new Uint8Array(PNG_1PX.length + extra);
      bytes.set(PNG_1PX);
      return bytes;
    };
    const json = {
      "tabBar.bottom.icon": {
        newsrow: { normal: { image: "news.png" }, selected: { image: "news_s.png" } },
      },
    };
    const files = {
      "images/news.png": sized(1), "images/news_s.png": sized(2),
    };
    const allowed = convertThemeJson(json, files, { compatIcons: true });
    expect(Object.keys(allowed.images).sort()).toEqual([
      "nav-addFriend", "nav-addFriend-selected",
    ]);
    expect([...allowed.compatSlots].sort()).toEqual([
      "nav-addFriend", "nav-addFriend-selected",
    ]);
    const denied = convertThemeJson(json, files, { compatIcons: false });
    expect(Object.keys(denied.images)).toEqual([]);
    expect(denied.compatSlots).toEqual([]);
    // newsrow と招待の両方がある場合は newsrow 優先。
    const both = convertThemeJson(
      {
        ...json,
        "addFriend.tab.icon": {
          invite: { image: { normal: "invite.png", pressed: "invite_p.png" } },
        },
      },
      {
        ...files,
        "images/invite.png": sized(3), "images/invite_p.png": sized(4),
      },
      { compatIcons: true },
    );
    expect(both.images["nav-addFriend"]?.size).toBe(PNG_1PX.length + 1);
    expect(both.images["nav-addFriend-selected"]?.size)
      .toBe(PNG_1PX.length + 2);
    expect([...both.compatSlots].sort()).toEqual([
      "nav-addFriend", "nav-addFriend-selected",
    ]);
  });

  it("compatIcons: semantic matches win over compat candidates", () => {
    // サイズで画像の同一性を区別する（PNG検証はマジック+IHDRのみ）。
    const sized = (extra: number) => {
      const bytes = new Uint8Array(PNG_1PX.length + extra);
      bytes.set(PNG_1PX);
      return bytes;
    };
    const converted = convertThemeJson(
      {
        "tabBar.bottom.icon": {
          openchats: { normal: { image: "open.png" }, selected: { image: "open_s.png" } },
          voom: { normal: { image: "voom.png" }, selected: { image: "voom_s.png" } },
          more: { normal: { image: "more.png" }, selected: { image: "more_s.png" } },
          wallet: { normal: { image: "wallet.png" }, selected: { image: "wallet_s.png" } },
        },
        "tabBar.item.addfriends": { "normal.image": "add.png" },
        "addFriend.tab.icon": {
          invite: { image: { normal: "invite.png", pressed: "invite_p.png" } },
        },
      },
      {
        "images/open.png": sized(1), "images/open_s.png": sized(2),
        "images/voom.png": sized(3), "images/voom_s.png": sized(4),
        "images/more.png": sized(5), "images/more_s.png": sized(6),
        "images/wallet.png": sized(7), "images/wallet_s.png": sized(8),
        "images/add.png": sized(9), "images/invite.png": sized(10),
        "images/invite_p.png": sized(11),
      },
      { compatIcons: true },
    );
    expect(converted.images["nav-squares"]?.size).toBe(PNG_1PX.length + 1);
    expect(converted.images["nav-squares-selected"]?.size).toBe(PNG_1PX.length + 2);
    expect(converted.images["nav-settings"]?.size).toBe(PNG_1PX.length + 5);
    expect(converted.images["nav-settings-selected"]?.size).toBe(PNG_1PX.length + 6);
    expect(converted.images["nav-addFriend"]?.size).toBe(PNG_1PX.length + 9);
    // selected は意味一致候補が無いため招待 pressed で埋まる。
    expect(converted.images["nav-addFriend-selected"]?.size)
      .toBe(PNG_1PX.length + 11);
    expect(converted.compatSlots).toEqual(["nav-addFriend-selected"]);
  });

  it("maps old tabBar.item icons (normal only) and moreMenu setting (§1/§2)", () => {
    const converted = convertThemeJson(
      {
        "tabBar.item.friend": {
          "normal.image": "ic_gnb_friends_off.png",
          "selected.image": "ic_gnb_friends_on.png",
        },
        "tabBar.item.talk": { "normal.image": "ic_gnb_chat_off.png" },
        "tabBar.item.addfriends": {
          "normal.image": "ic_gnb_addfriends_off.png",
          "selected.image": "ic_gnb_addfriends_on.png",
        },
        "tabBar.item.more": { "normal.image": "ic_gnb_etc_off.png" },
        "moreMenu.icon": { setting: { image: "more_setting.png" } },
      },
      Object.fromEntries(
        ["ic_gnb_friends_off.png", "ic_gnb_friends_on.png", "ic_gnb_chat_off.png",
          "ic_gnb_addfriends_off.png", "ic_gnb_addfriends_on.png",
          "ic_gnb_etc_off.png", "more_setting.png"]
          .map((name) => [`images/${name}`, PNG_1PX]),
      ),
    );
    expect(Object.keys(converted.images).sort()).toEqual([
      "nav-addFriend", "nav-chats", "nav-friends", "nav-settings",
    ]);
  });

  it("color assignment: no floatingBtn/status/date/muted-time reuse (§5/§6/§8)", () => {
    const converted = convertThemeJson(
      {
        "list.common": {
          floatingBtn: { background: { color: { pressed: "#191919" } } },
        },
        "bottom.button.common": {
          positiveButton: {
            background: { tintcolor: { pressed: "#38934a" } },
          },
        },
        "navigationBar": { status: { background: { color: "#123456" } } },
        "theme.variable": { list_background: "#111111", list_timeText: "#616161" },
        "chathistory.common": {
          floating: { button: { background: { tintcolor: { normal: "#2a2a2a" } } } },
          datebar: { text: { color: "#ffffff" } },
        },
        "chathistory.text": {
          send: { msg: { prominent: { text: { color: { normal: "#457ed7" } } } } },
          recv: { msg: { prominent: { text: { color: { normal: "#4e73cc" } } } } },
        },
        "chathistory.balloon": {
          recv: { inside: { background: { color: { normal: "#2a2a2a" } } } },
        },
      },
      {},
    );
    const v = converted.variables;
    expect(v["--green-dark"]).toBe("#38934a");
    expect(v["--btn-hover-bg"]).toBe("#38934a");
    expect(v["--btn-bg-pressed"]).toBe("#38934a");
    expect(v["--header-bg"]).toBe("#111111");
    expect(v["--date-bg"]).toBeUndefined();
    expect(v["--date-text"]).toBe("#ffffff");
    // 時刻色は list-time のみ。muted は本文色も無いので出ない。
    expect(v["--list-time"]).toBe("#616161");
    expect(v["--muted"]).toBeUndefined();
    // recv 吹き出し面があるので msg-link は出る。send 面が無い
    // （ブラック型）ので mention-own / msg-link-own は出ない。
    expect(v["--msg-link"]).toBe("#4e73cc");
    expect(v["--mention-own"]).toBeUndefined();
    // send 面が無いので吹き出し文字色（黒）も出さない。
    expect(v["--bubble-own-text"]).toBeUndefined();
    expect(v["--msg-link-own"]).toBeUndefined();
  });

  it("mention/msg-link use prominent colors when the bubble surface exists", () => {
    const converted = convertThemeJson(
      {
        "chathistory.balloon": {
          send: {
            background: { image: { normal: "send.9.png" } },
            inside: { background: { color: { normal: "#9de693" } } },
          },
          recv: { inside: { background: { color: { normal: "#ffffff" } } } },
        },
        "chathistory.text": {
          send: { msg: { prominent: { text: { color: { normal: "#457ed7" } } } } },
          recv: { msg: { prominent: { text: { color: { normal: "#4d73ff" } } } } },
        },
      },
      { "images/send.9.png": PNG_1PX },
    );
    expect(converted.variables["--mention-own"]).toBe("#457ed7");
    expect(converted.variables["--msg-link-own"]).toBe("#457ed7");
    expect(converted.variables["--msg-link"]).toBe("#4d73ff");
  });

  it("bubble padding from theme.json (left top right bottom) minus width (§8)", () => {
    expect(bubblePaddingCss("13.5 7.5 16 8", "8px 9px 8px 6px"))
      .toBe("0px 7px 0px 7.5px");
    expect(bubblePaddingCss("16 7.5 13.5 8", "8px 6px 8px 9px"))
      .toBe("0px 7.5px 0px 7px");
    expect(bubblePaddingCss("12 6 12 8", "8px 6px 8px 9px"))
      .toBe("0px 6px 0px 3px");
    expect(bubblePaddingCss("url(evil)", "8px")).toBeNull();
    expect(bubblePaddingCss("1 2 3", "8px")).toBeNull();
    const converted = convertThemeJson(
      {
        "chathistory.balloon": {
          text: {
            send: {
              background: {
                image: { normal: "send.9.png", padding: "13.5 7.5 16 8" },
              },
            },
          },
        },
      },
      { "images/send.9.png": PNG_1PX },
    );
    expect(converted.variables["--bubble-own-padding"]).toBe("0px 7px 0px 7.5px");
    expect(converted.variables["--bubble-own-notail-padding"]).toBeUndefined();
  });

  it("theme.json slice/width overrides the proportional approximation", () => {
    expect(ninePatchSliceCss("37.5% 35.3% 37.5% 35.3%"))
      .toBe("37.5% 35.3% 37.5% 35.3%");
    expect(ninePatchSliceCss("60% 10% 60% 10%")).toBeNull();
    expect(ninePatchSliceCss("url(evil)")).toBeNull();
    expect(ninePatchWidthCss("7px")).toBe("7px");
    expect(ninePatchWidthCss("999px")).toBeNull();
    const converted = convertThemeJson(
      {
        "chathistory.balloon": {
          text: {
            send: {
              background: {
                image: {
                  normal: "send.9.png", padding: "12 8 12 8",
                  slice: "37.5% 35.3% 37.5% 35.3%", width: "7px",
                },
              },
            },
          },
        },
      },
      { "images/send.9.png": PNG_1PX },
    );
    expect(converted.variables["--bubble-own-slice"])
      .toBe("37.5% 35.3% 37.5% 35.3%");
    expect(converted.variables["--bubble-own-width"]).toBe("7px");
    // padding は明記 width 分を差し引く。
    expect(converted.variables["--bubble-own-padding"]).toBe("1px 5px 1px 5px");
  });

  it("alpha bbox / nav canvas plan / badge trim rect (§3/§4)", () => {
    // 4x3、alpha 画素は (1,0) と (2,2) のみ。
    const data = new Uint8ClampedArray(4 * 3 * 4);
    data[(0 * 4 + 1) * 4 + 3] = 255;
    data[(2 * 4 + 2) * 4 + 3] = 128;
    expect(alphaBBox(data, 4, 3)).toEqual({ x: 1, y: 0, width: 2, height: 3 });
    expect(alphaBBox(new Uint8ClampedArray(16), 2, 2)).toBeNull();
    expect(unionAlphaBBox(
      { x: 45, y: 62, width: 38, height: 37 },
      { x: 43, y: 59, width: 42, height: 42 },
    )).toEqual({ x: 43, y: 59, width: 42, height: 42 });
    // ブラック bottom アイコン実測: 128x150 内グリフ約38x37。
    const plan = navIconCanvasPlan({ x: 45, y: 62, width: 38, height: 37 });
    expect(plan.canvasSize).toBe(45);
    expect(plan.dx).toBeCloseTo(-41.5);
    expect(plan.dy).toBeCloseTo(-58);
    // ブラック/ライト共通バッジ実測: 112x102 右上に38x38円盤。
    expect(badgeTrimRect({ x: 72, y: 2, width: 38, height: 38 }, 112, 102))
      .toEqual({ x: 71, y: 1, width: 40, height: 40 });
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
    // 廃止スロット button-bg は黙って落ち、他スロットは残る（§5）。
    const retired = await validateThemeImagesInput({
      "button-bg": pngBlob(),
      "room-bg": pngBlob(),
    } as Record<string, Blob>);
    expect(Object.keys(retired)).toEqual(["room-bg"]);
    expect(await validateThemeImagesInput({
      "button-bg": pngBlob(),
    } as Record<string, Blob>)).toEqual({});
    expect(THEME_IMAGE_SLOTS).not.toContain("button-bg");
  });
});

// 内蔵テーマパッケージ（themes/theme-*.js の base64 ZIP）を実変換する。
function builtinThemeZip(id: string): Uint8Array {
  const text = readFileSync(
    new URL(`../themes/theme-${id}.js`, import.meta.url), "utf8");
  const match = /"zipBase64":"([A-Za-z0-9+/=]+)"/.exec(text);
  if (!match) throw new Error(`zipBase64 not found for ${id}`);
  return Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0));
}

describe("builtin theme packages", () => {
  it("light standard is the APK-derived package (§0)", async () => {
    const converted = await convertThemeZip(builtinThemeZip("basic"));
    expect(converted.name).toBe("ライト（標準）");
    const v = converted.variables;
    expect(v["--bg"]).toBe("#ffffff");
    expect(v["--header-bg"]).toBe("#ffffff");
    expect(v["--header-text"]).toBe("#000000");
    expect(v["--room-bg"]).toBe("#8cabd8");
    expect(v["--bubble-own"]).toBe("#9de693");
    expect(v["--bubble-other"]).toBe("#ffffff");
    expect(v["--gnb-text"]).toBe("#777777");
    expect(v["--gnb-text-selected"]).toBe("#000000");
    expect(v["--badge-bg"]).toBe("#ed4d32");
    expect(v["--green-dark"]).toBe("#39944a");
    // 汎用 muted は quinary（#b7b7b7）でなく tertiary/secondary。
    expect(v["--muted"]).toBe("#777777");
    expect(v["--muted-strong"]).toBe("#555555");
    const slots = Object.keys(converted.images);
    for (const slot of [
      "nav-friends", "nav-friends-selected", "nav-chats", "nav-chats-selected",
      "nav-squares", "nav-squares-selected", "nav-settings",
      "nav-settings-selected", "badge-bg", "bubble-own", "bubble-other",
      "gnb-bg", "header-bg", "room-bg", "date-bg", "composer-bg",
    ]) {
      expect(slots).toContain(slot);
    }
    // 友だち追加のテーマ画像は無い（内蔵SVG）。button-bg は廃止。
    expect(slots).not.toContain("nav-addFriend");
    expect(slots).not.toContain("button-bg");
    // tail吹き出しはAPK実9-patch（マーカー除去後68x64、しっぽ一体型）。
    // slice/width はマーカー実測（伸縮域 x24..43 / y24..39）。
    for (const slot of ["bubble-own", "bubble-other"] as const) {
      const bytes = new Uint8Array(
        await converted.images[slot]!.arrayBuffer());
      expect(pngDimensions(bytes)).toEqual({ width: 68, height: 64 });
      expect(v[`--${slot}-slice`]).toBe("37.5% 35.3% 37.5% 35.3%");
      expect(v[`--${slot}-width`]).toBe("12px");
      expect(v[`--${slot}-padding`]).toBe("0px 0px 0px 0px");
    }
    // notail はAPK側shape drawable（角丸17dp・単色）でラスタが
    // 無いため、仕様から80x80・角丸半径34pxで生成して収録。
    // slice42.5%・画像幅17px・レイアウト枠幅12pxを明記し、
    // 割合近似に落とさない（連続メッセージだけ角丸が潰れる）。
    for (const slot of ["bubble-own-notail", "bubble-other-notail"] as const) {
      const bytes = new Uint8Array(
        await converted.images[slot]!.arrayBuffer());
      expect(pngDimensions(bytes)).toEqual({ width: 80, height: 80 });
      expect(v[`--${slot}-slice`]).toBe("42.5%");
      expect(v[`--${slot}-width`]).toBe("17px");
      expect(v[`--${slot}-border-width`]).toBe("12px");
      expect(v[`--${slot}-padding`]).toBe("0px 0px 0px 0px");
    }
  });

  it("black package: no voom/wallet/invite reuse, no #191919 foreground", async () => {
    const converted = await convertThemeZip(builtinThemeZip("black"));
    const v = converted.variables;
    expect(v["--green-dark"]).toBe("#38934a");
    expect(v["--muted"]).toBe("#777777");
    expect(v["--muted-strong"]).toBe("#777777");
    expect(v["--btn-hover-bg"]).toBe("#38934a");
    expect(v["--header-bg"]).toBe("#111111");
    expect(v["--date-bg"]).toBeUndefined();
    expect(v["--msg-link"]).toBe("#4e73cc");
    expect(v["--mention-own"]).toBeUndefined();
    // send 面が無いので吹き出し文字色（黒）も出さない。
    expect(v["--bubble-own-text"]).toBeUndefined();
    expect(v["--msg-link-own"]).toBeUndefined();
    const slots = Object.keys(converted.images);
    expect(slots).toContain("nav-friends");
    expect(slots).toContain("nav-chats");
    expect(slots).toContain("nav-squares");
    // ブラックに設定/友だち追加のテーマ画像は無い（内蔵SVGへ）。
    expect(slots).not.toContain("nav-settings");
    expect(slots).not.toContain("nav-addFriend");
    expect(slots).not.toContain("button-bg");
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

// 互換候補（voom/wallet/招待）だけを持つテーマZIP。
const compatZipBlob = () => new Blob(
  [createZip({
    "theme.json": JSON.stringify({
      manifest: { name: "CompatTheme" },
      "tabBar.bottom.icon": {
        voom: { normal: { image: "voom.png" }, selected: { image: "voom_s.png" } },
        wallet: { normal: { image: "wallet.png" }, selected: { image: "wallet_s.png" } },
      },
      "addFriend.tab.icon": {
        invite: { image: { normal: "invite.png", pressed: "invite_p.png" } },
      },
    }),
    ...Object.fromEntries(
      ["voom.png", "voom_s.png", "wallet.png", "wallet_s.png",
        "invite.png", "invite_p.png"]
        .map((name) => [`images/${name}`, PNG_1PX]),
    ),
  }) as BlobPart],
  { type: "application/zip" },
);

const COMPAT_SLOTS = [
  "nav-addFriend", "nav-addFriend-selected", "nav-settings",
  "nav-settings-selected", "nav-squares", "nav-squares-selected",
];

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

  it("compatIcons: apply option, persistence, setThemeCompatIcons, clear", async () => {
    const store = new MemoryExtensionStore();
    const { host, ui } = await makeHost(store);
    await installThemeExt(host, ["ui.themeImages", "ui.theme"]);

    // 省略時は false。互換候補だけのテーマでは nav 画像が入らない。
    const denied = await host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: compatZipBlob(),
    }) as { compatIcons: boolean; compatSlots: string[]; slots: string[] };
    expect(denied.compatIcons).toBe(false);
    expect(denied.compatSlots).toEqual([]);
    expect(denied.slots).toEqual([]);
    await expect(host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: compatZipBlob(), compatIcons: "yes",
    })).rejects.toThrow(/compatIcons/);
    await expect(host.callApi("theme-ext", "ui.setThemeCompatIcons", {
      compatIcons: 1,
    })).rejects.toThrow(/compatIcons/);

    // 許可時は3系統が埋まり、setTheme/setIcons 分は再変換でも残る。
    const allowed = await host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: compatZipBlob(), compatIcons: true,
    }) as { compatIcons: boolean; compatSlots: string[] };
    expect(allowed.compatIcons).toBe(true);
    expect([...allowed.compatSlots].sort()).toEqual(COMPAT_SLOTS);
    expect(ui.themes.at(-1)?.compatIcons).toBe(true);
    expect(ui.themes.at(-1)?.images["nav-squares"]).toBeDefined();
    await host.callApi("theme-ext", "ui.setTheme", {
      variables: { "--green": "#123456" },
    });

    // 再起動時は保存ZIPを同じ設定で再変換する。
    const { host: host2, ui: ui2 } = await makeHost(store);
    await host2.restoreUiState();
    expect(ui2.themes.at(-1)?.compatIcons).toBe(true);
    expect([...(ui2.themes.at(-1)?.compatSlots ?? [])].sort())
      .toEqual(COMPAT_SLOTS);
    expect(ui2.themes.at(-1)?.images["nav-settings"]).toBeDefined();
    expect(host2.extensionThemeInfo()).toMatchObject({ compatIcons: true });

    // 設定変更は再インストールなしで即時反映（再変換）。
    const off = await host2.callApi("theme-ext", "ui.setThemeCompatIcons", {
      compatIcons: false,
    }) as { compatIcons: boolean; compatSlots: string[]; slots: string[] };
    expect(off).toMatchObject({ compatIcons: false, compatSlots: [], slots: [] });
    expect(ui2.themes.at(-1)?.images["nav-squares"]).toBeUndefined();
    expect(ui2.themes.at(-1)?.cssVariables).toEqual({ "--green": "#123456" });
    const on = await host2.callApi("theme-ext", "ui.setThemeCompatIcons", {
      compatIcons: true,
    }) as { compatSlots: string[] };
    expect([...on.compatSlots].sort()).toEqual(COMPAT_SLOTS);

    // 直接指定で上書きしたスロットは compatSlots から外れる。
    await host2.callApi("theme-ext", "ui.setThemeImages", {
      images: { "nav-squares": pngBlob() },
    });
    expect(ui2.themes.at(-1)?.compatSlots).not.toContain("nav-squares");

    // clear で設定も解除される。
    await host2.callApi("theme-ext", "ui.clearThemeImages", {});
    expect(ui2.themes.at(-1)?.compatIcons).toBe(false);
    expect(ui2.themes.at(-1)?.compatSlots).toEqual([]);
    expect(host2.extensionThemeInfo()).toMatchObject({ compatIcons: false });
  });

  it("setThemeCompatIcons without a zip only keeps the value", async () => {
    const store = new MemoryExtensionStore();
    const { host, ui } = await makeHost(store);
    await installThemeExt(host);
    const result = await host.callApi("theme-ext", "ui.setThemeCompatIcons", {
      compatIcons: true,
    }) as { compatIcons: boolean; slots: string[]; compatSlots: string[] };
    expect(result).toEqual({ compatIcons: true, slots: [], compatSlots: [] });
    // ZIPが無くても設定値は永続化される。
    const { host: host2, ui: ui2 } = await makeHost(store);
    await host2.restoreUiState();
    expect(ui2.themes.at(-1)?.compatIcons).toBe(true);
    expect(host2.extensionThemeInfo().compatIcons).toBe(true);
    // 次回 applyThemeZip 省略時は保持値によらず false。
    const applied = await host2.callApi("theme-ext", "ui.applyThemeZip", {
      blob: compatZipBlob(),
    }) as { compatIcons: boolean; compatSlots: string[] };
    expect(applied.compatIcons).toBe(false);
    expect(applied.compatSlots).toEqual([]);
    expect(ui.themes.length).toBeGreaterThan(0);
  });

  it("setThemeCompatIcons reconversion failure leaves data unchanged", async () => {
    const store = new MemoryExtensionStore();
    const { host } = await makeHost(store);
    await installThemeExt(host);
    await host.callApi("theme-ext", "ui.applyThemeZip", {
      blob: compatZipBlob(), compatIcons: true,
    });
    // 保存ZIPを壊して再起動する（読込は保存済み解決結果へ落ちる）。
    const saved = await store.kvGet(HOST_KV_ID, "__extensionTheme") as
      Record<string, unknown>;
    await store.kvSet(HOST_KV_ID, "__extensionTheme", {
      ...saved, zip: new Blob(["not a zip"]),
    });
    const { host: host2, ui: ui2 } = await makeHost(store);
    await host2.restoreUiState();
    expect(ui2.themes.at(-1)?.compatIcons).toBe(true);
    const before = ui2.themes.length;
    await expect(host2.callApi("theme-ext", "ui.setThemeCompatIcons", {
      compatIcons: false,
    })).rejects.toThrow();
    // 設定も表示も変わらない。
    expect(ui2.themes.length).toBe(before);
    expect(host2.extensionThemeInfo().compatIcons).toBe(true);
    expect(ui2.themes.at(-1)?.images["nav-squares"]).toBeDefined();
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

// ------------------------------------------------------------- theme font --

// マジックバイト＋ヘッダ長だけの疑似フォント（形式判定用）。
function fakeFontBytes(tag: string, length = 64): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < tag.length; i++) bytes[i] = tag.charCodeAt(i);
  return bytes;
}
const woff2Blob = () => new Blob(
  [fakeFontBytes("wOF2") as BlobPart], { type: "font/woff2" });

describe("theme font format detection", () => {
  it("detects woff2 / woff / otf / ttf by magic bytes", () => {
    expect(detectThemeFontFormat(fakeFontBytes("wOF2", 48))).toBe("woff2");
    expect(detectThemeFontFormat(fakeFontBytes("wOFF", 44))).toBe("woff");
    expect(detectThemeFontFormat(fakeFontBytes("OTTO", 12))).toBe("otf");
    expect(detectThemeFontFormat(fakeFontBytes("true", 12))).toBe("ttf");
    const ttf = new Uint8Array(12);
    ttf[1] = 0x01;
    expect(detectThemeFontFormat(ttf)).toBe("ttf");
  });

  it("rejects other data, TTC, and truncated headers", () => {
    expect(detectThemeFontFormat(fakeFontBytes("ttcf"))).toBeNull();
    expect(detectThemeFontFormat(PNG_1PX)).toBeNull();
    expect(detectThemeFontFormat(fakeFontBytes("wOF2", 47))).toBeNull();
    expect(detectThemeFontFormat(fakeFontBytes("wOFF", 43))).toBeNull();
    expect(detectThemeFontFormat(new Uint8Array(4))).toBeNull();
  });
});

describe("theme font extension API", () => {
  it("setThemeFont / getThemeFont / clearThemeFont", async () => {
    const { host, ui } = await makeHost();
    await installThemeExt(host);
    expect(await host.callApi("theme-ext", "ui.getThemeFont", {})).toBeNull();
    const result = await host.callApi("theme-ext", "ui.setThemeFont", {
      blob: woff2Blob(), name: "sample.woff2",
    }) as { name: string; format: string; size: number };
    expect(result).toEqual({ name: "sample.woff2", format: "woff2", size: 64 });
    expect(ui.themes.at(-1)?.font?.format).toBe("woff2");
    expect(host.extensionThemeInfo()).toMatchObject({
      hasData: true,
      font: { name: "sample.woff2", format: "woff2", size: 64 },
    });
    expect(await host.callApi("theme-ext", "ui.getThemeFont", {}))
      .toEqual(result);
    await host.callApi("theme-ext", "ui.clearThemeFont", {});
    expect(await host.callApi("theme-ext", "ui.getThemeFont", {})).toBeNull();
    expect(host.extensionThemeInfo().hasData).toBe(false);
    expect(ui.themes.at(-1)).toBeNull();
  });

  it("defaults the display name to File.name and sanitizes it", async () => {
    const { host } = await makeHost();
    await installThemeExt(host);
    const file = new File([fakeFontBytes("wOF2") as BlobPart], "my font.woff2");
    const result = await host.callApi("theme-ext", "ui.setThemeFont", {
      blob: file,
    }) as { name: string };
    expect(result.name).toBe("my font.woff2");
    const renamed = await host.callApi("theme-ext", "ui.setThemeFont", {
      blob: woff2Blob(), name: "  a\u0007b  ",
    }) as { name: string };
    expect(renamed.name).toBe("ab");
  });

  it("rejects invalid magic, oversize, empty, and light/dark mode", async () => {
    const { host } = await makeHost();
    await installThemeExt(host);
    await expect(host.callApi("theme-ext", "ui.setThemeFont", {
      blob: pngBlob(), name: "fake.woff2",
    })).rejects.toThrow(/woff2/);
    const oversize = new Uint8Array(MAX_THEME_FONT_BYTES + 1);
    oversize.set(fakeFontBytes("wOF2", 48));
    await expect(host.callApi("theme-ext", "ui.setThemeFont", {
      blob: new Blob([oversize as BlobPart]),
    })).rejects.toThrow(/too large/);
    await expect(host.callApi("theme-ext", "ui.setThemeFont", {
      blob: new Blob([]),
    })).rejects.toThrow(/empty/);
    for (const mode of ["light", "dark"]) {
      await expect(host.callApi("theme-ext", "ui.setThemeFont", {
        blob: woff2Blob(), mode,
      })).rejects.toThrow(/read-only/);
      await expect(host.callApi("theme-ext", "ui.clearThemeFont", { mode }))
        .rejects.toThrow(/read-only/);
    }
    expect(await host.callApi("theme-ext", "ui.getThemeFont", {})).toBeNull();
  });

  it("requires the ui.themeImages scope", async () => {
    const { host } = await makeHost();
    await installThemeExt(host, ["ui.theme"]);
    await expect(host.callApi("theme-ext", "ui.setThemeFont", {
      blob: woff2Blob(),
    })).rejects.toThrow();
  });

  it("is independent of zip / color / icon clears and persists", async () => {
    const store = new MemoryExtensionStore();
    const { host, ui } = await makeHost(store);
    await installThemeExt(host, ["ui.themeImages", "ui.theme"]);
    await host.callApi("theme-ext", "ui.setThemeFont", {
      blob: woff2Blob(), name: "keep.woff2",
    });
    // ZIP適用・各clearでは消えない。
    await host.callApi("theme-ext", "ui.applyThemeZip", { blob: themeZipBlob() });
    expect(ui.themes.at(-1)?.font?.name).toBe("keep.woff2");
    await host.callApi("theme-ext", "ui.clearThemeImages", {});
    await host.callApi("theme-ext", "ui.clearTheme", {});
    await host.callApi("theme-ext", "ui.clearIcons", {});
    expect(ui.themes.at(-1)?.font?.name).toBe("keep.woff2");
    expect(host.extensionThemeInfo().hasData).toBe(true);
    // 再起動後も復元される（本体保持）。
    const { host: host2, ui: ui2 } = await makeHost(store);
    await host2.restoreUiState();
    expect(ui2.themes.at(-1)?.font?.name).toBe("keep.woff2");
    expect(await host2.callApi("theme-ext", "ui.getThemeFont", {}))
      .toMatchObject({ name: "keep.woff2", format: "woff2" });
    // 設定画面の解除では消える。
    await host2.clearExtensionTheme();
    expect(host2.extensionThemeInfo()).toMatchObject({
      hasData: false, font: null,
    });
  });

  it("drops a corrupted saved font but keeps other data", async () => {
    const store = new MemoryExtensionStore();
    const { host } = await makeHost(store);
    await installThemeExt(host);
    await host.callApi("theme-ext", "ui.applyThemeZip", { blob: themeZipBlob() });
    const saved = await store.kvGet(HOST_KV_ID, "__extensionTheme") as
      Record<string, unknown>;
    await store.kvSet(HOST_KV_ID, "__extensionTheme", {
      ...saved,
      font: { blob: pngBlob(), format: "woff2", name: "broken.woff2" },
    });
    const { host: host2, ui: ui2 } = await makeHost(store);
    await host2.restoreUiState();
    expect(ui2.themes.at(-1)?.font).toBeUndefined();
    expect(ui2.themes.at(-1)?.name).toBeDefined();
  });
});
