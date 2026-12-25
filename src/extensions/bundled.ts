import { createZip } from "./zip";

// Bundled extensions (K2ge3Air features). Sources live in extensions-src/;
// they install through exactly the same zip -> approval -> IndexedDB flow
// as third-party extensions. `npm run build:extensions` also emits
// extensions-dist/*.lineext.zip for distribution.

import readUsersManifest from "../../extensions-src/read-users/manifest.json?raw";
import readUsersPanelHtml from "../../extensions-src/read-users/panel.html?raw";
import readUsersPanelCss from "../../extensions-src/read-users/panel.css?raw";
import readUsersPanelJs from "../../extensions-src/read-users/panel.js?raw";
import hideReadManifest from "../../extensions-src/hide-read/manifest.json?raw";
import hideReadMain from "../../extensions-src/hide-read/main.js?raw";
import unsendKeepManifest from "../../extensions-src/unsend-keep/manifest.json?raw";
import unsendKeepMain from "../../extensions-src/unsend-keep/main.js?raw";
import displayNameManifest from "../../extensions-src/display-name/manifest.json?raw";
import displayNamePanelHtml from "../../extensions-src/display-name/panel.html?raw";
import displayNamePanelCss from "../../extensions-src/display-name/panel.css?raw";
import displayNamePanelJs from "../../extensions-src/display-name/panel.js?raw";
import tabManagerManifest from "../../extensions-src/tab-manager/manifest.json?raw";
import tabManagerMain from "../../extensions-src/tab-manager/main.js?raw";
import sendConfirmManifest from "../../extensions-src/send-confirm/manifest.json?raw";
import sendConfirmMain from "../../extensions-src/send-confirm/main.js?raw";
import markdownManifest from "../../extensions-src/markdown/manifest.json?raw";
import markdownMain from "../../extensions-src/markdown/main.js?raw";
import midToolsManifest from "../../extensions-src/mid-tools/manifest.json?raw";
import midToolsPanelHtml from "../../extensions-src/mid-tools/panel.html?raw";
import midToolsPanelCss from "../../extensions-src/mid-tools/panel.css?raw";
import midToolsPanelJs from "../../extensions-src/mid-tools/panel.js?raw";
import stickerGifManifest from "../../extensions-src/sticker-gif/manifest.json?raw";
import stickerGifMain from "../../extensions-src/sticker-gif/main.js?raw";
import themeManifest from "../../extensions-src/theme/manifest.json?raw";
import themePanelHtml from "../../extensions-src/theme/panel.html?raw";
import themePanelCss from "../../extensions-src/theme/panel.css?raw";
import themePanelJs from "../../extensions-src/theme/panel.js?raw";
import noliffManifest from "../../extensions-src/noliff/manifest.json?raw";
import noliffPanelHtml from "../../extensions-src/noliff/panel.html?raw";
import noliffPanelCss from "../../extensions-src/noliff/panel.css?raw";
import noliffPanelJs from "../../extensions-src/noliff/panel.js?raw";
import scheduledSendManifest from "../../extensions-src/scheduled-send/manifest.json?raw";
import scheduledSendPanelHtml from "../../extensions-src/scheduled-send/panel.html?raw";
import scheduledSendPanelCss from "../../extensions-src/scheduled-send/panel.css?raw";
import scheduledSendPanelJs from "../../extensions-src/scheduled-send/panel.js?raw";
import rawThriftManifest from "../../extensions-src/raw-thrift/manifest.json?raw";
import rawThriftPanelHtml from "../../extensions-src/raw-thrift/panel.html?raw";
import rawThriftPanelCss from "../../extensions-src/raw-thrift/panel.css?raw";
import rawThriftPanelJs from "../../extensions-src/raw-thrift/panel.js?raw";
import liffSampleManifest from "../../extensions-src/liff-sample/manifest.json?raw";
import liffSamplePanelHtml from "../../extensions-src/liff-sample/panel.html?raw";
import liffSamplePanelCss from "../../extensions-src/liff-sample/panel.css?raw";
import liffSamplePanelJs from "../../extensions-src/liff-sample/panel.js?raw";

export interface BundledExtension {
  id: string;
  name: string;
  description: string;
  /** Manifest version shipped with the app. */
  version: string;
  files: Record<string, string>;
  buildZip(): Uint8Array;
}

function bundled(
  id: string,
  name: string,
  description: string,
  files: Record<string, string>,
): BundledExtension {
  let version = "";
  try {
    version = String(JSON.parse(files["manifest.json"] ?? "{}").version ?? "");
  } catch { /* manifest validated at install time */ }
  return { id, name, description, version, files, buildZip: () => createZip(files) };
}

export const BUNDLED_EXTENSIONS: BundledExtension[] = [
  bundled("read-users", "既読ユーザーの表示", "グループ・オープンチャットで既読を付けたユーザーを記録して表示", {
    "manifest.json": readUsersManifest,
    "panel.html": readUsersPanelHtml,
    "panel.css": readUsersPanelCss,
    "panel.js": readUsersPanelJs,
  }),
  bundled("hide-read", "既読を隠す", "既読を付けずに読み、返信時にまとめて送信（例外ユーザー設定可）", {
    "manifest.json": hideReadManifest,
    "main.js": hideReadMain,
  }),
  bundled("unsend-keep", "送信取り消し無効化", "取り消されたメッセージを[取消済]付きで表示し続ける", {
    "manifest.json": unsendKeepManifest,
    "main.js": unsendKeepMain,
  }),
  bundled("display-name", "表示名変更", "友だちの表示名を自分用に変更（ローカルのみ）", {
    "manifest.json": displayNameManifest,
    "panel.html": displayNamePanelHtml,
    "panel.css": displayNamePanelCss,
    "panel.js": displayNamePanelJs,
  }),
  bundled("tab-manager", "タブ管理", "メインタブの表示/非表示を切り替える", {
    "manifest.json": tabManagerManifest,
    "main.js": tabManagerMain,
  }),
  bundled("send-confirm", "送信操作確認", "人数の多いトークへの送信前に確認する", {
    "manifest.json": sendConfirmManifest,
    "main.js": sendConfirmMain,
  }),
  bundled("markdown", "Markdown有効化", "メッセージ内のMarkdownを描画する", {
    "manifest.json": markdownManifest,
    "main.js": markdownMain,
  }),
  bundled("mid-tools", "midコピー / mid検索", "midのコピーと、midによるユーザー検索", {
    "manifest.json": midToolsManifest,
    "panel.html": midToolsPanelHtml,
    "panel.css": midToolsPanelCss,
    "panel.js": midToolsPanelJs,
  }),
  bundled("sticker-gif", "スタンプをgifコピー", "アニメーションスタンプ（APNG）をGIFに変換してコピー", {
    "manifest.json": stickerGifManifest,
    "main.js": stickerGifMain,
  }),
  bundled("raw-thrift", "生thriftデータ表示", "追加メニューから生thriftデータ（linejs-types構造体）をJSONツリー表示（chunksは長さのみ）", {
    "manifest.json": rawThriftManifest,
    "panel.html": rawThriftPanelHtml,
    "panel.css": rawThriftPanelCss,
    "panel.js": rawThriftPanelJs,
  }),
  bundled("liff-sample", "LIFFトークン サンプル", "liff.token権限とカスタムタブのサンプル（liffId指定でトークン+context JSON要求、本体オーバーレイで実ページ表示）", {
    "manifest.json": liffSampleManifest,
    "panel.html": liffSamplePanelHtml,
    "panel.css": liffSamplePanelCss,
    "panel.js": liffSamplePanelJs,
  }),
  bundled("theme", "着せ替え（ローカルテーマ）", "ローカルテーマの適用・ランダム切替、LINE STORE商品URLからのダウンロード適用", {
    "manifest.json": themeManifest,
    "panel.html": themePanelHtml,
    "panel.css": themePanelCss,
    "panel.js": themePanelJs,
  }),
  bundled("noliff", "noliff", "投票LIFF・SquareメインLIFFをページ表示なしで使う（URIフックで捕捉、liff.fetchのみ）", {
    "manifest.json": noliffManifest,
    "panel.html": noliffPanelHtml,
    "panel.css": noliffPanelCss,
    "panel.js": noliffPanelJs,
  }),
  bundled("scheduled-send", "予約送信", "指定した日時にトーク／オープンチャットへ送信（アプリ起動中のみ、期限超過は自動送信しない）", {
    "manifest.json": scheduledSendManifest,
    "panel.html": scheduledSendPanelHtml,
    "panel.css": scheduledSendPanelCss,
    "panel.js": scheduledSendPanelJs,
  }),
];
