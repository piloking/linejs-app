// LINE公式着せ替え（Android版テーマZIP: theme.json + images/*.png）を
// linejs-app の CSS変数＋画像スロットへ変換する層。
// 設計: THEME-UI-DESIGN.md §2.2/§2.3/§4（段階3-4）。
//
// - 対応表（COLOR_MAP / IMAGE_MAP）はコード内定数。候補キーは優先順で、
//   最初に見つかった有効な値を使う。未対応キーは無視する。
// - 色は #rrggbb / #aarrggbb のみ受け付け、後者は CSS の #rrggbbaa へ
//   変換する（アルファ位置が逆）。検証を通らない値は使わない。
// - 画像は PNG のみ（マジックバイト＋IHDR寸法で検証）。SVGは受けない。
// - 画像スロットは CSS変数 --img-<slot> に host が生成した blob: URL が
//   入る（app.tsx）。ここでは Blob までを返す。
// - .9.png には伸縮マーカーが無いため、slice/width は固定値
//   （NINE_PATCH_SLICES）を --<slot>-slice / --<slot>-width 変数で出す。

import { readZip } from "../extensions/zip";

/** 画像スロット名（CSS変数は --img-<slot>）。 */
export const THEME_IMAGE_SLOTS = [
  "gnb-bg",
  "header-bg",
  "room-bg",
  "room-bg-top",
  "bubble-own",
  "bubble-other",
  "bubble-own-notail",
  "bubble-other-notail",
  "date-bg",
  "composer-bg",
  "badge-bg",
  "badge-new",
  "nav-friends",
  "nav-friends-selected",
  "nav-chats",
  "nav-chats-selected",
  "nav-squares",
  "nav-squares-selected",
  "nav-addFriend",
  "nav-addFriend-selected",
  "nav-settings",
  "nav-settings-selected",
  "composer-camera",
  "composer-photo",
  "composer-sticker",
  "composer-keyboard",
  "search-icon",
  "checkbox",
  "checkbox-selected",
  "new-badge",
  "avatar-user",
  "avatar-group",
  "empty",
  "error",
  "button-bg",
] as const;

export type ThemeImageSlot = (typeof THEME_IMAGE_SLOTS)[number];

const SLOT_SET: ReadonlySet<string> = new Set(THEME_IMAGE_SLOTS);

/** スロット名の別名（拡張API入力で受け付ける）。 */
const SLOT_ALIASES: Record<string, ThemeImageSlot> = {
  "nav-add-friend": "nav-addFriend",
  "nav-add-friend-selected": "nav-addFriend-selected",
};

export function isThemeImageSlot(value: unknown): value is ThemeImageSlot {
  return typeof value === "string" && SLOT_SET.has(value);
}

export function normalizeThemeImageSlot(value: unknown): ThemeImageSlot | null {
  if (isThemeImageSlot(value)) return value;
  if (typeof value === "string" && value in SLOT_ALIASES) return SLOT_ALIASES[value];
  return null;
}

/**
 * スロットのCSS変数名。nav-addFriend はケバブ表記 --img-nav-add-friend
 * も併せて出す（CSS側の表記ゆれ吸収）。
 */
export function slotCssVars(slot: ThemeImageSlot): string[] {
  const vars = [`--img-${slot}`];
  if (slot === "nav-addFriend") vars.push("--img-nav-add-friend");
  if (slot === "nav-addFriend-selected") vars.push("--img-nav-add-friend-selected");
  return vars;
}

/** 1枚あたりの上限（バイト）。 */
export const MAX_THEME_IMAGE_BYTES = 2 * 1024 * 1024;
/** スロット合計の上限（バイト）。 */
export const MAX_THEME_IMAGES_TOTAL_BYTES = 8 * 1024 * 1024;
/** テーマZIP自体の上限（readZip の上限と同値）。 */
export const MAX_THEME_ZIP_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;

/**
 * 9-patch 近似の固定 slice / width（border-image-slice / -width の値、
 * 上 右 下 左）。吹き出しは尻尾側（own=右、other=左）を厚くする。
 * 実テーマ（吹き出し81x72、date45x40、input/button20x20、badge128x150）
 * の寸法からの初期値で、目視QAで調整する前提。
 */
export const NINE_PATCH_SLICES: Partial<Record<ThemeImageSlot, { slice: string; width: string }>> = {
  "bubble-own": { slice: "28 30 28 22", width: "28px 30px 28px 22px" },
  "bubble-other": { slice: "28 22 28 30", width: "28px 22px 28px 30px" },
  "bubble-own-notail": { slice: "28 22 28 22", width: "28px 22px 28px 22px" },
  "bubble-other-notail": { slice: "28 22 28 22", width: "28px 22px 28px 22px" },
  "date-bg": { slice: "14 16 14 16", width: "14px 16px 14px 16px" },
  "composer-bg": { slice: "8 8 8 8", width: "8px 8px 8px 8px" },
  "badge-bg": { slice: "48 40 48 40", width: "48px 40px 48px 40px" },
  "button-bg": { slice: "8 8 8 8", width: "8px 8px 8px 8px" },
};

/** 画像が存在するスロット分の slice/width 変数。 */
export function sliceVariablesForSlots(
  slots: Iterable<ThemeImageSlot>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const slot of slots) {
    const entry = NINE_PATCH_SLICES[slot];
    if (!entry) continue;
    out[`--${slot}-slice`] = entry.slice;
    out[`--${slot}-width`] = entry.width;
  }
  return out;
}

/**
 * 色の対応表: CSS変数 -> theme.json キー候補（優先順）。
 * 既存変数（--bg 等）と §2.1 の増設変数（--gnb-bg 等）の両方へ出す。
 */
export const COLOR_MAP: ReadonlyArray<readonly [string, readonly string[]]> = [
  // ---- 基本 ----
  ["--green", ["theme.semantic.primaryFill.background.color", "theme.variable.primaryButton_background", "list.common.positiveButton.background.color.normal"]],
  ["--green-dark", ["list.common.positiveButton.background.color.pressed", "list.common.floatingBtn.background.color.pressed"]],
  ["--accent", ["theme.semantic.primaryFill.background.color", "theme.variable.primaryButton_background", "list.common.positiveButton.background.color.normal"]],
  ["--bg", ["theme.variable.list_background", "list.common.background.color.normal", "theme.semantic.primaryBackground.background.color"]],
  ["--bg-sub", ["friendlist.category.background.color", "searchBar.common.background.color", "theme.semantic.defaultNeutralFill.background.color"]],
  ["--bg-room", ["chathistory.view.common.background.color", "theme.semantic.chatBackground.background.color"]],
  ["--room-bg", ["chathistory.view.common.background.color", "theme.semantic.chatBackground.background.color"]],
  ["--text", ["theme.variable.list_mainText", "list.common.name.text.color.normal", "theme.semantic.defaultText.background.color"]],
  ["--muted", ["theme.variable.list_timeText", "chatlist.item.timeText.color", "theme.semantic.quinaryText.background.color"]],
  ["--muted-strong", ["theme.semantic.quinaryAltText.background.color", "list.common.sort.text.color.normal", "friendlist.category.textSeeAll.color.normal"]],
  ["--border", ["list.common.divider.background.color", "list.common.separator.background.color.normal", "theme.semantic.primarySeparator.background.color"]],
  ["--border-soft", ["list.common.contents.outline.tintcolor.normal", "friendlist.item.contents.outline.tintcolor.normal"]],
  ["--border-strong", ["list.common.simpleButton.outline.tintcolor.normal", "chatlist.item.muteIcon.tintcolor"]],
  ["--link", ["theme.semantic.primaryLink.background.color", "theme.semantic.secondaryLink.background.color"]],
  ["--danger", ["theme.variable.destructiveButton_background", "theme.semantic.prominentFill.background.color", "theme.semantic.prominentText.background.color"]],
  ["--active-bg", ["list.common.background.color.pressed", "theme.variable.list_background_new", "list.common.new.background.color.normal"]],
  ["--highlight", ["theme.variable.list_highlightText", "list.common.highlight.text.color.normal", "theme.semantic.primaryAccentText.background.color"]],
  ["--mention", ["chatlist.item.mentionText.color", "theme.variable.list_highlightText", "theme.semantic.primaryAccentText.background.color"]],
  // ---- GNB / バッジ ----
  ["--gnb-bg", ["theme.variable.list_background", "list.common.background.color.normal"]],
  ["--gnb-text", ["tabBar.bottom.text.color.normal"]],
  ["--gnb-text-selected", ["tabBar.bottom.text.color.selected"]],
  ["--gnb-hover-bg", ["list.common.background.color.pressed"]],
  ["--gnb-active-bg", ["theme.variable.list_background_new", "list.common.new.background.color.normal"]],
  ["--badge-bg", ["theme.variable.list_badge_background", "chatlist.item.messageCountText.background.tintcolor", "navigationBar.badge.background.tintcolor"]],
  ["--badge-text", ["tabBar.bottom.badge.text.color", "chatlist.item.messageCountText.color"]],
  // ---- ヘッダ ----
  ["--header-bg", ["navigationBar.status.background.color", "navigationBar.statusBar.background.color.normal", "theme.variable.list_background"]],
  ["--header-text", ["navigationBar.title.text.color", "navigationBar.button.text.color.normal"]],
  ["--header-btn", ["navigationBar.button.tintcolor.normal", "navigationBar.title.button.tintcolor"]],
  ["--header-btn-pressed", ["navigationBar.button.tintcolor.pressed", "navigationBar.button.text.color.pressed"]],
  ["--header-btn-dimmed", ["navigationBar.button.tintcolor.dimmed", "navigationBar.button.text.color.dimmed"]],
  ["--header-sub", ["navigationBar.button.text.color.dimmed", "navigationBar.tabMenu.text.color.normal"]],
  ["--header-border", ["list.common.divider.background.color", "list.common.separator.background.color.normal"]],
  // ---- 一覧 ----
  ["--list-bg", ["list.common.background.color.normal", "theme.variable.list_background", "friendlist.item.common.background.color.normal"]],
  ["--list-active", ["list.common.background.color.pressed", "friendlist.item.common.background.color.pressed"]],
  ["--list-active-bg", ["list.common.background.color.pressed", "friendlist.item.common.background.color.pressed"]],
  ["--list-name", ["chatlist.item.nameText.color", "friendlist.item.nameText.color", "list.common.name.text.color.normal", "theme.variable.list_mainText"]],
  ["--list-sub", ["chatlist.item.messageText.color", "friendlist.item.descriptionText.color", "list.common.description.text.color.normal", "theme.variable.list_messageText"]],
  ["--list-time", ["chatlist.item.timeText.color", "theme.variable.list_timeText"]],
  ["--list-divider", ["list.common.divider.background.color", "list.common.separator.background.color.normal"]],
  ["--list-new-bg", ["theme.variable.list_background_new", "list.common.new.background.color.normal", "friendlist.item.common.new.background.color.normal"]],
  ["--category-bg", ["friendlist.category.background.color"]],
  ["--category-text", ["friendlist.category.text.color", "list.common.category.text.color.normal"]],
  ["--category-sub", ["friendlist.category.subTitle.text.color.normal"]],
  // ---- 検索 ----
  ["--search-bg", ["searchBar.common.inputBox.background.tintcolor", "searchBar.common.background.color"]],
  ["--search-text", ["searchBar.common.text.color", "searchBar.text.color", "searchBar.common.keyword.text.color"]],
  ["--search-hint", ["searchBar.common.hint.text.color", "searchBar.text.hint", "theme.semantic.placeholderText.background.color"]],
  ["--search-btn", ["searchBar.common.icon.tintcolor", "searchBar.cancel.icon.tintcolor"]],
  // ---- トーク / 吹き出し ----
  ["--bubble-own", ["chathistory.balloon.send.inside.background.color.normal", "chathistory.balloon.video.default.send.background.color"]],
  ["--bubble-other", ["chathistory.balloon.recv.inside.background.color.normal", "chathistory.balloon.video.default.recv.background.color"]],
  ["--bubble-own-pressed", ["chathistory.balloon.send.inside.background.color.pressed"]],
  ["--bubble-other-pressed", ["chathistory.balloon.recv.inside.background.color.pressed"]],
  ["--bubble-own-text", ["chathistory.text.send.msg.text.color"]],
  ["--bubble-other-text", ["chathistory.text.recv.msg.text.color"]],
  ["--bubble-own-divider", ["chathistory.balloon.send.divider.background.color"]],
  ["--bubble-other-divider", ["chathistory.balloon.recv.divider.background.color"]],
  ["--bubble-own-outline", ["chathistory.balloon.send.outline.background.tintcolor.normal"]],
  ["--bubble-other-outline", ["chathistory.balloon.recv.outline.background.tintcolor.normal"]],
  ["--room-name", ["chathistory.common.name.color.normal"]],
  ["--room-time", ["chathistory.common.time.color"]],
  ["--msg-meta-text", ["chathistory.common.time.color"]],
  ["--mention-own", ["theme.variable.list_highlightText", "chatlist.item.mentionText.color"]],
  ["--date-bg", ["chathistory.common.floating.button.background.tintcolor.normal", "chathistory.common.recentButton.background.tintcolor"]],
  ["--date-text", ["chathistory.common.datebar.text.color"]],
  ["--reply-bg", ["chathistory.input.reply.background.color"]],
  ["--reply-divider", ["chathistory.input.reply.top.divider.background.color"]],
  ["--reply-name", ["chathistory.input.reply.name.text.color"]],
  ["--reply-text", ["chathistory.input.reply.text.color"]],
  // ---- 入力欄 ----
  ["--composer-bg", ["theme.variable.list_background", "searchBar.common.background.color", "list.common.background.color.normal"]],
  ["--composer-bar-bg", ["theme.variable.list_background", "searchBar.common.background.color", "list.common.background.color.normal"]],
  ["--composer-input-bg", ["chathistory.input2.inputBox.tintcolor", "searchBar.common.inputBox.background.tintcolor"]],
  ["--composer-text", ["chathistory.input.inputText.color", "chathistory.input2.inputText.color"]],
  ["--composer-hint", ["chathistory.input.inputText.hint", "chathistory.input2.inputText.hint"]],
  ["--composer-border", ["chathistory.input2.inputBox.outline.tintcolor", "list.common.divider.background.color"]],
  ["--composer-btn", ["chathistory.input2.addButton.tintcolor.normal", "chathistory.input2.voiceButton.tintcolor.normal"]],
  ["--send-btn-bg", ["chathistory.input.sendButton.background.color.normal", "chathistory.input2.sendButton.tintcolor.normal"]],
  ["--send-btn-bg-pressed", ["chathistory.input.sendButton.background.color.pressed", "chathistory.input2.sendButton.tintcolor.pressed"]],
  ["--send-btn-text", ["list.common.positiveButton.text.color.normal", "theme.variable.primaryButton_text"]],
  // ---- ボタン ----
  ["--btn-bg", ["theme.variable.primaryButton_background", "list.common.positiveButton.background.color.normal", "theme.semantic.primaryFill.background.color"]],
  ["--btn-bg-pressed", ["list.common.positiveButton.background.color.pressed", "list.common.floatingBtn.background.color.pressed"]],
  ["--btn-hover-bg", ["list.common.positiveButton.background.color.pressed", "list.common.floatingBtn.background.color.pressed"]],
  ["--btn-text", ["theme.variable.primaryButton_text", "list.common.positiveButton.text.color.normal"]],
  ["--btn-danger-bg", ["theme.variable.destructiveButton_background", "bottom.button.common.button1.background.color.normal"]],
  ["--btn-danger-text", ["theme.variable.destructiveButton_text", "bottom.button.common.button1.text.color.normal"]],
  ["--btn-sub-bg", ["list.common.simpleButton.background.color.normal", "bottom.button.common.simpleButton.background.color.normal"]],
  ["--btn-sub-text", ["list.common.simpleButton.text.color.normal", "bottom.button.common.simpleButton.text.color.normal"]],
  ["--btn-sub-border", ["list.common.simpleButton.outline.tintcolor.normal", "bottom.button.common.simpleButton.outline.tintcolor.normal"]],
  // ---- その他 ----
  ["--empty-title", ["common.empty.page.zero.title.color"]],
  ["--empty-sub", ["common.empty.page.zero.subtitle.color", "common.empty.page.error.subtitle.color"]],
  ["--avatar-bg", ["friendlist.item.Addfriends.icon.background.tintcolor", "friendlist.item.addFriend.background.tintcolor.normal"]],
  ["--avatar-text", ["friendlist.item.addFriend.icon.tintcolor"]],
  ["--avatar-fallback-bg", ["friendlist.item.Addfriends.icon.background.tintcolor", "friendlist.item.addFriend.background.tintcolor.normal"]],
  ["--avatar-fallback-text", ["friendlist.item.addFriend.icon.tintcolor"]],
  ["--checkbox-bg", ["common.service.checkButton.bg.tintcolor.normal", "friendlist.item.radiobutton.background.tintcolor"]],
  ["--checkbox-selected-bg", ["common.service.checkButton.bg.tintcolor.selected", "friendlist.item.radiobutton.selected.tintcolor"]],
  ["--toggle-on", ["list.common.toggle.selected.background.color.normal"]],
  ["--toggle-off", ["list.common.toggle.background.tintcolor.normal"]],
];

/**
 * 画像の対応表: スロット -> theme.json キー候補（優先順）。
 * nav写像: home->friends, chat->chats, voom->squares, more->settings。
 * 実テーマに icon.more が無い場合（walletアイコンが more画像）に備え
 * wallet/apps をフォールバックにする。addFriend は公式GNBに対応が
 * 無いため友だち追加タブの招待アイコン（gnb_ic_contacts）を使う。
 */
export const IMAGE_MAP: ReadonlyArray<readonly [ThemeImageSlot, readonly string[]]> = [
  ["gnb-bg", ["tabBar.bottom.background.image"]],
  ["header-bg", ["navigationBar.background.image"]],
  ["room-bg", ["chathistory.view.common.background.image.normal", "chathistory.view.common.background.image"]],
  ["room-bg-top", ["chathistory.view.common.background.image.top"]],
  ["bubble-own", ["chathistory.balloon.send.background.image.normal", "chathistory.balloon.text.send.background.image.normal"]],
  ["bubble-other", ["chathistory.balloon.recv.background.image.normal", "chathistory.balloon.text.recv.background.image.normal"]],
  ["bubble-own-notail", ["chathistory.balloon.send.notail.background.image.normal", "chathistory.balloon.text.send.notail.background.image.normal"]],
  ["bubble-other-notail", ["chathistory.balloon.recv.notail.background.image.normal", "chathistory.balloon.text.recv.notail.background.image.normal"]],
  ["date-bg", ["chathistory.common.datebar.background.image"]],
  ["composer-bg", ["chathistory.input.background.image", "chathistory.input2.background.image"]],
  ["badge-bg", ["tabBar.bottom.badge.background.image"]],
  ["badge-new", ["tabBar.bottom.badge.new.image"]],
  ["nav-friends", ["tabBar.bottom.icon.home.normal.image", "tabBar.bottom.icon.portal.normal.image"]],
  ["nav-friends-selected", ["tabBar.bottom.icon.home.selected.image", "tabBar.bottom.icon.portal.selected.image"]],
  ["nav-chats", ["tabBar.bottom.icon.chat.normal.image"]],
  ["nav-chats-selected", ["tabBar.bottom.icon.chat.selected.image"]],
  ["nav-squares", ["tabBar.bottom.icon.voom.normal.image", "tabBar.bottom.icon.openchats.normal.image"]],
  ["nav-squares-selected", ["tabBar.bottom.icon.voom.selected.image", "tabBar.bottom.icon.openchats.selected.image"]],
  ["nav-addFriend", ["addFriend.tab.icon.invite.image.normal"]],
  ["nav-addFriend-selected", ["addFriend.tab.icon.invite.image.pressed"]],
  ["nav-settings", ["tabBar.bottom.icon.more.normal.image", "tabBar.bottom.icon.wallet.normal.image", "tabBar.bottom.icon.apps.normal.image"]],
  ["nav-settings-selected", ["tabBar.bottom.icon.more.selected.image", "tabBar.bottom.icon.wallet.selected.image", "tabBar.bottom.icon.apps.selected.image"]],
  ["composer-camera", ["chathistory.input2.cameraButton.image.normal", "chathistory.input2.cameraButton3.image.normal"]],
  ["composer-photo", ["chathistory.input.photoButton.icon.image.normal", "chathistory.input2.photoButton.image.normal", "chathistory.input2.photoButton3.image.normal"]],
  ["composer-sticker", ["chathistory.input.eskButton.icon.image.normal", "chathistory.input2.stickersButton.image.normal", "chathistory.input2.stickersButton3.image.normal"]],
  ["composer-keyboard", ["chathistory.input.keyboardButton.icon.image.normal"]],
  ["search-icon", ["searchBar.search.icon.image"]],
  ["checkbox", ["friendlist.item.checkboxOff.image"]],
  ["checkbox-selected", ["friendlist.item.checkboxOn.image"]],
  ["new-badge", ["chatlist.item.newIcon.image"]],
  ["avatar-user", ["profile.thumbnail.single.small.image", "profile.thumbnail.single.big.image"]],
  ["avatar-group", ["profile.thumbnail.group.small.image", "profile.thumbnail.group.big.image"]],
  ["empty", ["common.empty.page.zero.image"]],
  ["error", ["common.empty.page.error.image"]],
  ["button-bg", ["common.empty.page.zerobutton.background.image.normal", "friendlist.item.addInviteButton.background.image.normal"]],
];

export interface ConvertedTheme {
  /** CSS変数（色＋slice/width）。--img-* は含まない。 */
  variables: Record<string, string>;
  /** スロット -> PNG Blob。 */
  images: Partial<Record<ThemeImageSlot, Blob>>;
  /** theme.json manifest.name（あれば）。 */
  name?: string;
}

const COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * theme.json の色を CSS色へ。#rrggbb はそのまま（小文字化）、
 * #aarrggbb は #rrggbbaa へ並べ替える。検証NGは null。
 */
export function convertThemeColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = COLOR_RE.exec(value.trim());
  if (!match) return null;
  const hex = match[1].toLowerCase();
  if (hex.length === 6) return `#${hex}`;
  const alpha = hex.slice(0, 2);
  const rgb = hex.slice(2);
  return alpha === "ff" ? `#${rgb}` : `#${rgb}${alpha}`;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** PNGマジック＋IHDR寸法の検証。問題なければ寸法、NGは null。 */
export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) return null;
  }
  // IHDR chunk: length(4) + "IHDR" + width(4) + height(4)
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!width || !height) return null;
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) return null;
  if (width * height > MAX_IMAGE_PIXELS) return null;
  return { width, height };
}

/** サイズ上限込みのPNG検証（変換層・拡張API共通）。 */
export function isValidThemePng(bytes: Uint8Array): boolean {
  return bytes.length > 0
    && bytes.length <= MAX_THEME_IMAGE_BYTES
    && pngDimensions(bytes) !== null;
}

/**
 * theme.json を平坦化する。トップキーは既にドット区切りで、値が
 * オブジェクトの場合はさらにドットで連結する。配列・真偽・数値は
 * 葉として保持する（画像top配列等）。深さ・件数に上限を置く。
 */
export function flattenThemeJson(json: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let count = 0;
  const walk = (value: unknown, prefix: string, depth: number): void => {
    if (count > 20000 || depth > 12) return;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        walk(child, prefix ? `${prefix}.${key}` : key, depth + 1);
      }
      return;
    }
    if (prefix) {
      out[prefix] = value;
      count++;
    }
  };
  walk(json, "", 0);
  return out;
}

const IMAGE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.png$/i;

/**
 * theme.json（パース済み）と画像ファイル群（パス -> bytes）から変換する。
 * 画像パスは "images/<name>" と "<name>" の両方を探す。検証NGの画像・
 * 色はそのスロット/変数だけ落とし、全体は失敗させない。
 */
export function convertThemeJson(
  json: unknown,
  files: Record<string, Uint8Array>,
): ConvertedTheme {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error("theme.json is not an object");
  }
  const flat = flattenThemeJson(json);
  const variables: Record<string, string> = {};
  for (const [cssVar, candidates] of COLOR_MAP) {
    for (const key of candidates) {
      const color = convertThemeColor(flat[key]);
      if (color) {
        variables[cssVar] = color;
        break;
      }
    }
  }
  const images: Partial<Record<ThemeImageSlot, Blob>> = {};
  let total = 0;
  for (const [slot, candidates] of IMAGE_MAP) {
    for (const key of candidates) {
      let filename = flat[key];
      // background.image.top 等は配列で来る。
      if (Array.isArray(filename)) filename = filename[0];
      if (typeof filename !== "string" || !IMAGE_FILENAME_RE.test(filename)) continue;
      const bytes = files[`images/${filename}`] ?? files[filename];
      if (!bytes || !isValidThemePng(bytes)) continue;
      if (total + bytes.length > MAX_THEME_IMAGES_TOTAL_BYTES) continue;
      total += bytes.length;
      images[slot] = new Blob([bytes as BlobPart], { type: "image/png" });
      break;
    }
  }
  Object.assign(variables, sliceVariablesForSlots(Object.keys(images) as ThemeImageSlot[]));
  const name = flat["manifest.name"];
  return {
    variables,
    images,
    ...(typeof name === "string" && name ? { name: name.slice(0, 100) } : {}),
  };
}

/**
 * theme.json をパースする。旧テーマ（基本着せ替え等）は
 * {normal:"..."} のようにキーが引用符なしのJSオブジェクト形式で
 * 配布されるため、厳密JSONで失敗したら無引用キーを補って再試行する。
 */
export function parseThemeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(
      text.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":'),
    );
  }
}

/**
 * テーマZIP（bytes）を変換する。theme.json はルート、無ければ
 * 1階層下の単一ディレクトリ内を探す。画像は theme.json と同じ
 * 階層の images/ 配下（convertThemeJson が両形式を探すため、
 * プレフィックスを剥がして渡す）。
 */
export async function convertThemeZip(zipBytes: Uint8Array): Promise<ConvertedTheme> {
  if (zipBytes.length > MAX_THEME_ZIP_BYTES) {
    throw new Error(`theme zip too large (>${MAX_THEME_ZIP_BYTES} bytes)`);
  }
  const files = await readZip(zipBytes);
  let prefix = "";
  if (!files["theme.json"]) {
    const nested = Object.keys(files).filter((path) => /^[^/]+\/theme\.json$/.test(path));
    if (nested.length !== 1) throw new Error("theme.json not found in zip");
    prefix = nested[0].slice(0, -"theme.json".length);
  }
  let json: unknown;
  try {
    json = parseThemeJson(new TextDecoder().decode(files[`${prefix}theme.json`]));
  } catch {
    throw new Error("theme.json is not valid JSON");
  }
  const scoped: Record<string, Uint8Array> = {};
  for (const [path, bytes] of Object.entries(files)) {
    if (prefix && path.startsWith(prefix)) scoped[path.slice(prefix.length)] = bytes;
    else if (!prefix) scoped[path] = bytes;
  }
  return convertThemeJson(json, scoped);
}

/**
 * 拡張API ui.setThemeImages の入力検証。{slot: Blob}（ArrayBuffer /
 * Uint8Array も可）。未知スロット・PNGでない・上限超過はエラー。
 */
export async function validateThemeImagesInput(
  value: unknown,
): Promise<Partial<Record<ThemeImageSlot, Blob>>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("theme images must be an object ({slot: Blob})");
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) throw new Error("theme images is empty");
  if (entries.length > THEME_IMAGE_SLOTS.length) {
    throw new Error("too many theme images");
  }
  const out: Partial<Record<ThemeImageSlot, Blob>> = {};
  let total = 0;
  for (const [rawSlot, raw] of entries) {
    const slot = normalizeThemeImageSlot(rawSlot);
    if (!slot) throw new Error(`unknown theme image slot: ${rawSlot}`);
    if (out[slot]) throw new Error(`duplicate theme image slot: ${rawSlot}`);
    let bytes: Uint8Array;
    if (raw instanceof Blob) bytes = new Uint8Array(await raw.arrayBuffer());
    else if (raw instanceof ArrayBuffer) bytes = new Uint8Array(raw);
    else if (raw instanceof Uint8Array) bytes = raw;
    else throw new Error(`theme image ${rawSlot} must be a Blob`);
    if (bytes.length > MAX_THEME_IMAGE_BYTES) {
      throw new Error(`theme image ${rawSlot} too large (>${MAX_THEME_IMAGE_BYTES} bytes)`);
    }
    if (!isValidThemePng(bytes)) {
      throw new Error(`theme image ${rawSlot} is not a valid PNG`);
    }
    total += bytes.length;
    if (total > MAX_THEME_IMAGES_TOTAL_BYTES) {
      throw new Error(`theme images total too large (>${MAX_THEME_IMAGES_TOTAL_BYTES} bytes)`);
    }
    out[slot] = new Blob([bytes as BlobPart], { type: "image/png" });
  }
  return out;
}

/** 合計サイズ上限の確認（マージ後の再検証用）。 */
export function themeImagesTotalBytes(
  images: Partial<Record<ThemeImageSlot, Blob>>,
): number {
  let total = 0;
  for (const blob of Object.values(images)) if (blob) total += blob.size;
  return total;
}
