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
// - 配布 .9.png には伸縮マーカーが無いため、slice は画像寸法に
//   対する割合（%）で --<slot>-slice、width は slice 比例の固定 px
//   を --<slot>-width 変数で出す（NINE_PATCH_SLICES、THEME-BUGS §8）。
//   theme.json に slice/width が明記されていればそちらを優先する
//   （APK実ファイル由来のライト標準吹き出しは9-patchマーカー実測値）。
//   吹き出しの文字インセットは theme.json の padding から
//   --<slot>-padding（インセット − border-image-width）で出す。
// - nav アイコンは alpha bbox でクロップし正方形・占有率約85%へ
//   正規化、バッジ画像は alpha bbox で切り出す（§3/§4、
//   normalizeThemeImages。canvas が無い環境では原画像のまま）。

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
  // "button-bg" は廃止（§5: primary ボタン用背景画像キーは公式
  // テーマに無く、空状態/招待ボタン画像を拾っていた）。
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
 * 9-patch 近似の slice / width（border-image-slice / -width の値、
 * 上 右 下 左）。slice は画像寸法に対する割合（%）で出すため、
 * 吹き出し寸法がテーマごとに違っても（81x72 / 70x66 / 56x51 等）
 * 角・尻尾の圧縮率が辺ごとにばらつかない（§8）。
 * 割合の基準は実テーマ吹き出し81x72の slice 28/30/22px:
 * 上下 28/72=38.9%、尻尾側 30/81=37%、非尻尾側 22/81=27.2%。
 * width は slice px に比例させた表示幅（28px→8px の率）で、
 * 辺ごとの圧縮率を揃える。date/composer/badge は角を固定して
 * 中央だけ伸ばすピル型前提の割合（badge は切り出し後寸法前提、§4）。
 * notail は tail と同一キャンバスで差分がしっぽ部のみ（ブラック
 * 70x66 / 実テーマ81x72 / iOS 96x70 で実測、iOS版 theme.json の
 * cap inset も tail/notail 同値）。しっぽ側を非しっぽ側の値へ
 * 落とすと角丸弧が slice 境界を越えて伸縮域に入り、連続
 * メッセージだけ角が幅・高さ依存に歪むため、notail も tail と
 * 同じ slice/width を使う。
 */
export const NINE_PATCH_SLICES: Partial<Record<ThemeImageSlot, { slice: string; width: string }>> = {
  "bubble-own": { slice: "38.9% 37% 38.9% 27.2%", width: "8px 9px 8px 6px" },
  "bubble-other": { slice: "38.9% 27.2% 38.9% 37%", width: "8px 6px 8px 9px" },
  "bubble-own-notail": { slice: "38.9% 37% 38.9% 27.2%", width: "8px 9px 8px 6px" },
  "bubble-other-notail": { slice: "38.9% 27.2% 38.9% 37%", width: "8px 6px 8px 9px" },
  "date-bg": { slice: "40%", width: "10px" },
  "composer-bg": { slice: "40%", width: "8px" },
  "badge-bg": { slice: "45%", width: "9px" },
};

/** 吹き出しスロット -> theme.json padding キー候補（優先順）。 */
const BUBBLE_PADDING_KEYS: Partial<Record<ThemeImageSlot, readonly string[]>> = {
  "bubble-own": [
    "chathistory.balloon.text.send.background.image.padding",
    "chathistory.balloon.send.background.image.padding",
  ],
  "bubble-other": [
    "chathistory.balloon.text.recv.background.image.padding",
    "chathistory.balloon.recv.background.image.padding",
  ],
  "bubble-own-notail": [
    "chathistory.balloon.text.send.notail.background.image.padding",
    "chathistory.balloon.send.notail.background.image.padding",
  ],
  "bubble-other-notail": [
    "chathistory.balloon.text.recv.notail.background.image.padding",
    "chathistory.balloon.recv.notail.background.image.padding",
  ],
};

/**
 * theme.json の吹き出し padding（"左 上 右 下" の4数値文字列。
 * send/recv で左/右が鏡像になる実テーマ値から並びを特定）を、
 * CSS padding 値へ変換する。padding は文字インセット総量なので、
 * border-image-width 分を差し引く（負は0）。解釈できない値は null。
 */
export function bubblePaddingCss(
  value: unknown,
  width: string,
): string | null {
  if (typeof value !== "string") return null;
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 64)) {
    return null;
  }
  const [left, top, right, bottom] = parts;
  const widths = width.split(/\s+/).map((w) => Number.parseFloat(w) || 0);
  const [wTop, wRight, wBottom, wLeft] = [
    widths[0] ?? 0, widths[1] ?? widths[0] ?? 0,
    widths[2] ?? widths[0] ?? 0, widths[3] ?? widths[1] ?? widths[0] ?? 0,
  ];
  const px = (inset: number, w: number) =>
    `${Math.round(Math.max(0, inset - w) * 10) / 10}px`;
  return `${px(top, wTop)} ${px(right, wRight)} ${px(bottom, wBottom)} ${px(left, wLeft)}`;
}

/** 吹き出しスロット -> theme.json slice/width キー候補（優先順）。 */
const BUBBLE_SLICE_KEYS: Partial<Record<ThemeImageSlot, readonly string[]>> = {
  "bubble-own": [
    "chathistory.balloon.text.send.background.image.slice",
    "chathistory.balloon.send.background.image.slice",
  ],
  "bubble-other": [
    "chathistory.balloon.text.recv.background.image.slice",
    "chathistory.balloon.recv.background.image.slice",
  ],
  "bubble-own-notail": [
    "chathistory.balloon.text.send.notail.background.image.slice",
    "chathistory.balloon.send.notail.background.image.slice",
  ],
  "bubble-other-notail": [
    "chathistory.balloon.text.recv.notail.background.image.slice",
    "chathistory.balloon.recv.notail.background.image.slice",
  ],
};

/**
 * theme.json 明記の slice（"37.5% 35.3% 37.5% 35.3%" 形式、1〜4値。
 * 上下合計・左右合計が100%未満でないと中央が残らないため弾く）と
 * width（"7px" 形式、1〜4値）の検証。NGは null。
 */
export function ninePatchSliceCss(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value.trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 4) return null;
  const nums = parts.map((p) => /^(\d+(?:\.\d+)?)%$/.exec(p)?.[1]);
  if (nums.some((n) => n === undefined)) return null;
  const [top, right = top, bottom = top, left = right] =
    nums.map((n) => Number(n));
  if (top + bottom >= 100 || left + right >= 100) return null;
  return parts.join(" ");
}

export function ninePatchWidthCss(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value.trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 4) return null;
  if (parts.some((p) => !/^\d+(?:\.\d+)?px$/.test(p)
    || Number.parseFloat(p) > 64)) return null;
  return parts.join(" ");
}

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
  // floatingBtn pressed は拾わない（ブラックでは #191919 になり
  // 前景色として黒地に沈む、§6A）。positiveButton pressed の緑へ。
  ["--green-dark", ["list.common.positiveButton.background.color.pressed", "bottom.button.common.positiveButton.background.tintcolor.pressed"]],
  ["--accent", ["theme.semantic.primaryFill.background.color", "theme.variable.primaryButton_background", "list.common.positiveButton.background.color.normal"]],
  ["--bg", ["theme.variable.list_background", "list.common.background.color.normal", "theme.semantic.primaryBackground.background.color"]],
  ["--bg-sub", ["friendlist.category.background.color", "searchBar.common.background.color", "theme.semantic.defaultNeutralFill.background.color"]],
  ["--bg-room", ["chathistory.view.common.background.color", "theme.semantic.chatBackground.background.color"]],
  ["--room-bg", ["chathistory.view.common.background.color", "theme.semantic.chatBackground.background.color"]],
  ["--text", ["theme.variable.list_mainText", "list.common.name.text.color.normal", "theme.semantic.defaultText.background.color"]],
  // 時刻専用の淡色（list_timeText / quinaryText 等）を汎用 muted に
  // しない（§8。quinary はライト #b7b7b7 で設定ナビ・ログイン注記が
  // 読めない）。汎用は tertiary、strong は secondary。
  // semantic が無いテーマは --text からの導出色で埋める（後段）。
  ["--muted", ["theme.semantic.tertiaryText.background.color"]],
  ["--muted-strong", ["theme.semantic.secondaryText.background.color", "list.common.sort.text.color.normal", "friendlist.category.textSeeAll.color.normal"]],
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
  // ステータスバー色をヘッダ地にしない（§8）。画像スロットが
  // 無い場合の地は一覧背景に揃える。
  ["--header-bg", ["theme.variable.list_background"]],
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
  // mention / リンク色は吹き出し面（send/recv）前提の prominent 色。
  // テーマがその吹き出し面を定義していない場合（ブラックの send 等）
  // は内蔵CSSのフォールバック面と合わないため出さない（後段で判定）。
  ["--mention-own", ["chathistory.text.send.msg.prominent.text.color.normal", "chatlist.item.mentionText.color", "theme.variable.list_highlightText"]],
  ["--msg-link", ["chathistory.text.recv.msg.prominent.text.color.normal", "theme.semantic.primaryLink.background.color"]],
  ["--msg-link-own", ["chathistory.text.send.msg.prominent.text.color.normal", "theme.semantic.primaryLink.background.color"]],
  // --date-bg は割り当てない（フローティングボタン色の流用を廃止、§8）。
  // 日付ピルは画像スロットか内蔵CSSの半透明地で出す。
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
  // hover/pressed が floatingBtn の濃灰（#191919）へ跳ばないよう
  // bottom positiveButton pressed を先頭に置く（§5）。
  ["--btn-bg-pressed", ["bottom.button.common.positiveButton.background.tintcolor.pressed", "list.common.positiveButton.background.color.pressed"]],
  ["--btn-hover-bg", ["bottom.button.common.positiveButton.background.tintcolor.pressed", "list.common.positiveButton.background.color.pressed"]],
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
 * nav は意味一致のみ（§1）: voom をオープンチャット、wallet/apps を
 * 設定、newsrow・招待/連絡先アイコンを友だち追加に流用しない。ただし
 * compatIcons 許可時は例外として COMPAT_IMAGE_MAP の互換候補を
 * 意味一致候補の後ろに付け、欠けたスロットだけを埋める
 * （互換アイコン仕様 §3.2。apps は互換候補にも含めない）。
 * 対応するテーマ画像が無いスロットは生成せず内蔵SVGに落とす。
 * friends=home（家）と settings=more（…）は許可決定により残す。
 * 旧スキーマ（基本着せ替え等 tabBar.item.*）は normal のみ割当てる
 * （selected は暗色GNB前提の白グリフで明色レールでは不可視、§2）。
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
  ["nav-friends", ["tabBar.bottom.icon.home.normal.image", "tabBar.bottom.icon.portal.normal.image", "tabBar.item.friend.normal.image"]],
  ["nav-friends-selected", ["tabBar.bottom.icon.home.selected.image", "tabBar.bottom.icon.portal.selected.image"]],
  ["nav-chats", ["tabBar.bottom.icon.chat.normal.image", "tabBar.item.talk.normal.image"]],
  ["nav-chats-selected", ["tabBar.bottom.icon.chat.selected.image"]],
  ["nav-squares", ["tabBar.bottom.icon.openchats.normal.image"]],
  ["nav-squares-selected", ["tabBar.bottom.icon.openchats.selected.image"]],
  ["nav-addFriend", ["tabBar.item.addfriends.normal.image"]],
  // 旧 selected は白グリフのため割当てない（選択表示は active ピル）。
  ["nav-addFriend-selected", []],
  // navigationBar.icon.setting.image は白グリフで明色レール不可視の
  // ため入れない。moreMenu の設定アイコンは通常色なので可。
  ["nav-settings", ["tabBar.bottom.icon.more.normal.image", "moreMenu.icon.setting.image", "tabBar.item.more.normal.image"]],
  ["nav-settings-selected", ["tabBar.bottom.icon.more.selected.image"]],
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
];

/**
 * 互換アイコン候補: スロット -> theme.json キー候補（優先順）。
 * compatIcons 許可時のみ、IMAGE_MAP の意味一致候補の後ろに付ける
 * （互換アイコン仕様 §3.2）。apps は含めない。
 * 友だち追加は newsrow を招待/連絡先より優先する。
 */
export const COMPAT_IMAGE_MAP: Partial<Record<ThemeImageSlot, readonly string[]>> = {
  "nav-squares": ["tabBar.bottom.icon.voom.normal.image"],
  "nav-squares-selected": ["tabBar.bottom.icon.voom.selected.image"],
  "nav-settings": ["tabBar.bottom.icon.wallet.normal.image"],
  "nav-settings-selected": ["tabBar.bottom.icon.wallet.selected.image"],
  "nav-addFriend": [
    "tabBar.bottom.icon.newsrow.normal.image",
    "addFriend.tab.icon.invite.image.normal",
  ],
  "nav-addFriend-selected": [
    "tabBar.bottom.icon.newsrow.selected.image",
    "addFriend.tab.icon.invite.image.pressed",
  ],
};

/** テーマ変換オプション。 */
export interface ConvertThemeOptions {
  /** 互換アイコン（COMPAT_IMAGE_MAP）の流用を許可するか。既定 false。 */
  compatIcons?: boolean;
}

export interface ConvertedTheme {
  /** CSS変数（色＋slice/width）。--img-* は含まない。 */
  variables: Record<string, string>;
  /** スロット -> PNG Blob。 */
  images: Partial<Record<ThemeImageSlot, Blob>>;
  /** 互換候補で実際に埋まったスロット名。不許可時は空配列。 */
  compatSlots: string[];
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
  options?: ConvertThemeOptions,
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
  // --muted / --muted-strong の導出（§8）: semantic が無いテーマでは
  // 時刻色ではなく本文色の半透明で埋める。
  const textColor = variables["--text"];
  if (textColor && /^#[0-9a-f]{6}$/.test(textColor)) {
    if (!variables["--muted"]) variables["--muted"] = `${textColor}99`;
    if (!variables["--muted-strong"]) variables["--muted-strong"] = `${textColor}cc`;
  }
  // mention / リンク色は対応する吹き出し面をテーマが定義している
  // 場合のみ出す（面が内蔵フォールバックだと色が同化する、§6）。
  const hasBubbleSurface = (side: "send" | "recv"): boolean =>
    typeof flat[`chathistory.balloon.${side}.background.image.normal`] === "string"
    || typeof flat[`chathistory.balloon.text.${side}.background.image.normal`] === "string"
    || convertThemeColor(flat[`chathistory.balloon.${side}.inside.background.color.normal`]) !== null;
  if (!hasBubbleSurface("send")) {
    delete variables["--mention-own"];
    delete variables["--msg-link-own"];
    // 吹き出し文字色も面前提（ブラックは send 面が無く内蔵darkの
    // 濃緑に黒文字が乗っていた）。面が無い側は内蔵CSSに任せる。
    delete variables["--bubble-own-text"];
    delete variables["--bubble-own-divider"];
    delete variables["--bubble-own-outline"];
    delete variables["--bubble-own-pressed"];
  }
  if (!hasBubbleSurface("recv")) {
    delete variables["--msg-link"];
    delete variables["--bubble-other-text"];
    delete variables["--bubble-other-divider"];
    delete variables["--bubble-other-outline"];
    delete variables["--bubble-other-pressed"];
  }
  const images: Partial<Record<ThemeImageSlot, Blob>> = {};
  const compatSlots: string[] = [];
  const compatIcons = options?.compatIcons === true;
  let total = 0;
  for (const [slot, candidates] of IMAGE_MAP) {
    // 互換候補は許可時のみ意味一致候補の後ろに付ける（§3.2）。
    const compatCandidates = compatIcons ? COMPAT_IMAGE_MAP[slot] ?? [] : [];
    const allCandidates = compatCandidates.length
      ? [...candidates, ...compatCandidates]
      : candidates;
    for (let i = 0; i < allCandidates.length; i++) {
      const key = allCandidates[i];
      let filename = flat[key];
      // background.image.top 等は配列で来る。
      if (Array.isArray(filename)) filename = filename[0];
      if (typeof filename !== "string" || !IMAGE_FILENAME_RE.test(filename)) continue;
      const bytes = files[`images/${filename}`] ?? files[filename];
      if (!bytes || !isValidThemePng(bytes)) continue;
      if (total + bytes.length > MAX_THEME_IMAGES_TOTAL_BYTES) continue;
      total += bytes.length;
      images[slot] = new Blob([bytes as BlobPart], { type: "image/png" });
      if (i >= candidates.length) compatSlots.push(slot);
      break;
    }
  }
  Object.assign(variables, sliceVariablesForSlots(Object.keys(images) as ThemeImageSlot[]));
  // theme.json 明記の slice/width（9-patchマーカー実測値等）があれば
  // 割合近似より優先する。width/borderWidth キーは slice キーの
  // 末尾置換。borderWidth はレイアウト上の枠幅で、width（画像の
  // 表示幅）より小さい場合は画像が padding 領域へ食い込んで描かれる
  // （ライト標準notail: 角丸17dpの画像幅17px・枠幅12pxで高さを
  // tailと揃える）。
  for (const slot of Object.keys(images) as ThemeImageSlot[]) {
    for (const key of BUBBLE_SLICE_KEYS[slot] ?? []) {
      const slice = ninePatchSliceCss(flat[key]);
      if (!slice) continue;
      variables[`--${slot}-slice`] = slice;
      const width = ninePatchWidthCss(
        flat[key.replace(/\.slice$/, ".width")]);
      if (width) variables[`--${slot}-width`] = width;
      const borderWidth = ninePatchWidthCss(
        flat[key.replace(/\.slice$/, ".borderWidth")]);
      if (borderWidth) variables[`--${slot}-border-width`] = borderWidth;
      break;
    }
  }
  // 吹き出し文字インセット（theme.json padding、§8）。画像がある
  // スロットのみ。notail 画像が無い場合は CSS 側が尻尾付きの
  // slice/width/padding を使い回す。
  for (const slot of Object.keys(images) as ThemeImageSlot[]) {
    const keys = BUBBLE_PADDING_KEYS[slot];
    const entry = NINE_PATCH_SLICES[slot];
    if (!keys || !entry) continue;
    // 文字インセット総量 = レイアウト枠幅（borderWidth、無ければ
    // width）+ padding。画像表示幅 width ではない。
    const width = variables[`--${slot}-border-width`]
      ?? variables[`--${slot}-width`] ?? entry.width;
    for (const key of keys) {
      const padding = bubblePaddingCss(flat[key], width);
      if (padding) {
        variables[`--${slot}-padding`] = padding;
        break;
      }
    }
  }
  const name = flat["manifest.name"];
  return {
    variables,
    images,
    compatSlots,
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
export async function convertThemeZip(
  zipBytes: Uint8Array,
  options?: ConvertThemeOptions,
): Promise<ConvertedTheme> {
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
  const converted = convertThemeJson(json, scoped, options);
  converted.images = await normalizeThemeImages(converted.images);
  return converted;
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
  // 廃止スロット（button-bg）は上限判定からも外す（下で黙って落とす）。
  if (entries.filter(([slot]) => slot !== "button-bg").length
    > THEME_IMAGE_SLOTS.length) {
    throw new Error("too many theme images");
  }
  const out: Partial<Record<ThemeImageSlot, Blob>> = {};
  let total = 0;
  for (const [rawSlot, raw] of entries) {
    // 廃止スロット（button-bg、§5）は保存済みデータ互換のため
    // エラーにせず黙って落とす。他スロットの復元を巻き込まない。
    if (rawSlot === "button-bg") continue;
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
  // 全て廃止スロットだった場合も黙って空を返す（保存済みデータ互換）。
  if (!Object.keys(out).length) return out;
  return normalizeThemeImages(out);
}

/** 合計サイズ上限の確認（マージ後の再検証用）。 */
export function themeImagesTotalBytes(
  images: Partial<Record<ThemeImageSlot, Blob>>,
): number {
  let total = 0;
  for (const blob of Object.values(images)) if (blob) total += blob.size;
  return total;
}

// ------------------------------------------------- 画像正規化（§3/§4） --

/** alpha>0 の画素の外接矩形。 */
export interface AlphaBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** RGBA 画素列から alpha bbox を求める。全透明なら null。 */
export function alphaBBox(
  data: ArrayLike<number>,
  width: number,
  height: number,
): AlphaBBox | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** 2つの bbox の和集合（normal/selected ペアの同一クロップ用）。 */
export function unionAlphaBBox(a: AlphaBBox, b: AlphaBBox): AlphaBBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/**
 * nav アイコンの正規化プラン: グリフ（bbox）が正方形キャンバスの
 * 約85%を占めるよう中央配置する（§3）。内蔵SVG（枠の85〜95%）と
 * 並んでも大きさが揃う。キャンバスは最大256pxへ縮小する。
 */
export function navIconCanvasPlan(bbox: AlphaBBox): {
  canvasSize: number;
  scale: number;
  dx: number;
  dy: number;
} {
  const size = Math.ceil(Math.max(bbox.width, bbox.height) / 0.85);
  const scale = Math.min(1, 256 / size);
  const canvasSize = Math.max(1, Math.round(size * scale));
  return {
    canvasSize,
    scale,
    dx: (canvasSize - bbox.width * scale) / 2 - bbox.x * scale,
    dy: (canvasSize - bbox.height * scale) / 2 - bbox.y * scale,
  };
}

/** バッジ切り出し矩形: bbox に1px余白を付け画像範囲で止める（§4）。 */
export function badgeTrimRect(
  bbox: AlphaBBox,
  imageWidth: number,
  imageHeight: number,
): AlphaBBox {
  const x = Math.max(0, bbox.x - 1);
  const y = Math.max(0, bbox.y - 1);
  return {
    x,
    y,
    width: Math.min(imageWidth, bbox.x + bbox.width + 1) - x,
    height: Math.min(imageHeight, bbox.y + bbox.height + 1) - y,
  };
}

const NAV_SLOT_PAIRS: ReadonlyArray<readonly [ThemeImageSlot, ThemeImageSlot]> = [
  ["nav-friends", "nav-friends-selected"],
  ["nav-chats", "nav-chats-selected"],
  ["nav-squares", "nav-squares-selected"],
  ["nav-addFriend", "nav-addFriend-selected"],
  ["nav-settings", "nav-settings-selected"],
];

interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
}

async function decodeThemeImage(blob: Blob): Promise<DecodedImage | null> {
  if (typeof createImageBitmap !== "function") return null;
  try {
    const bitmap = await createImageBitmap(blob);
    return { width: bitmap.width, height: bitmap.height, source: bitmap };
  } catch {
    return null;
  }
}

type AnyCanvas = {
  width: number;
  height: number;
  getContext: (kind: "2d") => CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  toBlob?: (cb: (blob: Blob | null) => void, type?: string) => void;
  convertToBlob?: (options?: { type?: string }) => Promise<Blob>;
};

function makeCanvas(width: number, height: number): AnyCanvas | null {
  if (typeof OffscreenCanvas === "function") {
    return new OffscreenCanvas(width, height) as unknown as AnyCanvas;
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as AnyCanvas;
  }
  return null;
}

async function canvasToPng(canvas: AnyCanvas): Promise<Blob | null> {
  try {
    if (canvas.convertToBlob) return await canvas.convertToBlob({ type: "image/png" });
    if (canvas.toBlob) {
      return await new Promise<Blob | null>((resolve) =>
        canvas.toBlob!((blob) => resolve(blob), "image/png"));
    }
  } catch { /* fall through */ }
  return null;
}

function imageAlphaBBox(image: DecodedImage): AlphaBBox | null {
  const canvas = makeCanvas(image.width, image.height);
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return null;
  try {
    ctx.drawImage(image.source, 0, 0);
    const data = ctx.getImageData(0, 0, image.width, image.height).data;
    return alphaBBox(data, image.width, image.height);
  } catch {
    return null;
  }
}

async function redrawNavIcon(
  image: DecodedImage,
  bbox: AlphaBBox,
): Promise<Blob | null> {
  const plan = navIconCanvasPlan(bbox);
  if (plan.canvasSize === image.width && plan.canvasSize === image.height
    && Math.abs(plan.dx) < 0.5 && Math.abs(plan.dy) < 0.5) {
    return null; // 既に正規化済み
  }
  const canvas = makeCanvas(plan.canvasSize, plan.canvasSize);
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return null;
  ctx.drawImage(
    image.source, plan.dx, plan.dy,
    image.width * plan.scale, image.height * plan.scale,
  );
  return canvasToPng(canvas);
}

async function redrawBadgeTrim(
  image: DecodedImage,
  bbox: AlphaBBox,
): Promise<Blob | null> {
  const rect = badgeTrimRect(bbox, image.width, image.height);
  if (rect.x === 0 && rect.y === 0
    && rect.width === image.width && rect.height === image.height) {
    return null; // 切り出し不要
  }
  const canvas = makeCanvas(rect.width, rect.height);
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return null;
  ctx.drawImage(
    image.source,
    rect.x, rect.y, rect.width, rect.height,
    0, 0, rect.width, rect.height,
  );
  return canvasToPng(canvas);
}

/**
 * nav アイコンとバッジ画像を正規化する（§3/§4）。
 * - nav: alpha bbox クロップ＋正方形・占有率約85%へ再配置。
 *   normal/selected ペアは bbox 和集合の同一クロップ矩形を使う
 *   （寸法が違うペアは各々単独で処理）。
 * - badge-bg: 円盤部分だけを切り出す（右上寄りキャンバス対策）。
 * canvas / createImageBitmap が無い環境・失敗時は原画像を返す。
 */
export async function normalizeThemeImages(
  images: Partial<Record<ThemeImageSlot, Blob>>,
): Promise<Partial<Record<ThemeImageSlot, Blob>>> {
  const out = { ...images };
  for (const [normal, selected] of NAV_SLOT_PAIRS) {
    const slots = [normal, selected].filter((slot) => out[slot]);
    if (!slots.length) continue;
    const decoded = new Map<ThemeImageSlot, { image: DecodedImage; bbox: AlphaBBox }>();
    for (const slot of slots) {
      const image = await decodeThemeImage(out[slot]!);
      const bbox = image ? imageAlphaBBox(image) : null;
      if (image && bbox) decoded.set(slot, { image, bbox });
    }
    if (!decoded.size) continue;
    const entries = [...decoded.values()];
    const sameSize = entries.every(
      (e) => e.image.width === entries[0].image.width
        && e.image.height === entries[0].image.height,
    );
    const union = sameSize
      ? entries.map((e) => e.bbox).reduce(unionAlphaBBox)
      : null;
    for (const [slot, { image, bbox }] of decoded) {
      const blob = await redrawNavIcon(image, union ?? bbox);
      if (blob && blob.size > 0) out[slot] = blob;
    }
  }
  const badge = out["badge-bg"];
  if (badge) {
    const image = await decodeThemeImage(badge);
    const bbox = image ? imageAlphaBBox(image) : null;
    if (image && bbox) {
      const blob = await redrawBadgeTrim(image, bbox);
      if (blob && blob.size > 0) out["badge-bg"] = blob;
    }
  }
  return out;
}
