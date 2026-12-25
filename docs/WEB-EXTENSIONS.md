# linejs-app ウェブ拡張機能（lineextweb.js）実装方法

ウェブ拡張は、`.html` ページとして公開し、linejs-app の
設定 > 拡張機能 > URLからインストール で URL を指定して
インストールする拡張機能。承認後は通常の拡張（zip 拡張）と
同じように常駐し、panel / buttons / customTab も使える。
API の中身（talk / square / note / storage / liff 等）と
スコープの意味は zip 拡張（[EXTENSIONS.md](EXTENSIONS.md)）と共通。

旧方式（外部ページが linejs-app を iframe で埋め込んで接続する形）は
廃止した。呼び出すのは常に linejs-app 側。

## 仕組み

```text
あなたのページ (https://example.com/my-extension.html)
  <script src="https://piloking.github.io/linejs-app/lineextweb.js">
  lineext.init(manifest)   ← manifest を宣言して待つだけ

linejs-app 設定 > 拡張機能 > URLからインストール
  URL入力 → ページを隠しiframeで読み込み manifest を収集
        → 権限承認ダイアログ（URL・名前・スコープ）
        → 承認: URL+manifest+設定値を保存し、通常拡張として常駐
          （画面なしiframe。panel宣言時はそのページがパネル表示）
          拒否/キャンセル/manifest不正/読み込み失敗: iframe削除
```

- 常駐 iframe は 1 個だけ。panel の開閉は表示切替のみで、
  ページは再読み込みされない（状態が保持される）。
  非表示時もイベント受信・API 呼び出しは続く。
  `panel.opened` / `panel.closed` イベントで開閉を知れる。
- buttons / customTabs は host が描画し、クリックは
  `button.clicked` / `tab.clicked` イベントで届く。
  customTab クリック時は panel も表示される（zip 拡張と同じ）。
- LINE のトークンや E2EE 鍵は linejs-app 側に留まり、ページには
  渡らない（`liff.requestToken` で明示的に要求した LIFF トークンを除く）。
- ページは自分のオリジンで動く。自分の `fetch` 等もそのまま使えるが、
  サードパーティ iframe としてストレージが分割される場合があるため、
  永続化は `lineext.storage` を使うこと。
- 単独で開いた場合（linejs-app に埋め込まれていない）は
  `lineext.init()` は解決しない。インストール案内等を
  ページ側で表示すること。

## クイックスタート

```html
<!DOCTYPE html>
<html lang="ja">
<head><meta charset="utf-8"><title>my web ext</title></head>
<body>
<h1>My Web Extension</h1>
<ul id="chats"></ul>
<p id="status">linejs-app にインストールすると接続されます</p>

<script src="https://piloking.github.io/linejs-app/lineextweb.js"></script>
<script>
  const manifest = {
    manifestVersion: 1,
    id: "my-web-ext",
    name: "My Web Extension",
    version: "1.0.0",
    scopes: ["talk.read", "talk.events", "storage", "ui.panel", "ui.button"],
    ui: {
      panel: { title: "My Web Extension", width: 360, height: 480 },
      buttons: [{ id: "open", location: "chatMenu", label: "My拡張を開く" }],
    },
  };

  // イベント購読は init 前でも登録できる
  lineext.on("message.received", ({ chatMid, message }) => {
    console.log("新着", chatMid, message.text);
  });
  lineext.on("button.clicked", async ({ buttonId }) => {
    if (buttonId === "open") await lineext.ui.openPanel();
  });

  (async () => {
    await lineext.init(manifest); // linejs-app が接続すると解決
    document.getElementById("status").textContent = "接続済み";
    const chats = await lineext.talk.listChats();
    document.getElementById("chats").innerHTML =
      chats.map((c) => `<li>${c.name ?? c.chatMid}</li>`).join("");
  })();
</script>
</body>
</html>
```

このページを https で公開し、linejs-app の
設定 > 拡張機能 > URLからインストール に URL を入力する。
ページ側に CSP を付けている場合は `script-src` に
`https://piloking.github.io` を許可すること。
またページが iframe 埋め込みを許可している必要がある
（`X-Frame-Options` / CSP `frame-ancestors` で linejs-app の
オリジンを塞がないこと）。

## lineext.init(manifest, options?)

```js
const { manifest, options } = await lineext.init(manifest, {
  hostOrigins: ["https://example.com"], // 省略可
});
```

- manifest を宣言し、linejs-app からの接続を待つ。
  解決値 `{ manifest, options }` は `lineext.ready()` と同じ形。
  `lineext.manifest` / `lineext.options` でも参照できる。
- `hostOrigins`: linejs-app ホストとして認める追加オリジン。
  Pages（`https://piloking.github.io`）、Chrome 拡張版、
  `http://localhost` / `http://127.0.0.1` は常時許可。
  自前ホストやブックマークレット版（ホストページのオリジンが
  異なる）で使う場合に指定する。許可リスト外の埋め込み元とは
  接続しない（偽ホスト対策）。
- **1 ページ 1 回だけ**呼べる。同じ manifest での再呼び出しは
  同じ Promise を返す。異なる manifest での再呼び出しは reject。
- API 呼び出し・イベント購読・hook 登録は init 完了前でも可能で、
  接続完了後にまとめて送られる。
- manifest が不正な場合、または承認範囲外（後述）の場合は
  init が reject し、キューされていた呼び出しも reject する。
- インストール時の承認をユーザーが拒否・キャンセルした場合は
  ページの iframe 自体が削除される（ページ側で検知する手段はない）。

## manifest の書き方

zip 拡張の manifest と同じ形式。使えるスコープも全部同じ
（`ui.panel` / `ui.button` / `ui.customTab` / `ui.theme` /
`ui.themeImages` / `ui.tabs` / `ui.render` を含む）。
テーマ画像（`ui.applyThemeZip` / `ui.setThemeImages`）の Blob も
MessageChannel 経由でそのまま渡せる。スロット一覧と制限は
[EXTENSIONS.md](EXTENSIONS.md) 4章。

| フィールド | 内容 |
| --- | --- |
| `manifestVersion` | `1` 固定 |
| `id` | 英小文字・数字・ハイフン。保存領域や承認の単位になる |
| `name` / `version` | 承認ダイアログに表示される名前と semver |
| `description` / `author` | 任意 |
| `icon` | 任意。https アイコン URL |
| `ui.panel` | `{title, width?, height?}`。ページ自体がパネルになる |
| `ui.buttons` | host が描画するボタン（`icon` は https URL） |
| `ui.customTabs` | サイドバー／下部タブの独自タブ |
| `scopes` | 使う API スコープ（[EXTENSIONS.md](EXTENSIONS.md) 3 章） |
| `liff` | `liff.token`（`liff.requestToken` / `liff.open`）使用時の宣言 `{apps: [{liffId, scopes}]}` |
| `networkHosts` | `network` 使用時の許可 host |
| `options` | 設定項目の宣言（`optionsApi` で読み書き、設定画面にも表示） |

使えないフィールド: `main`（ページ自体がエントリ）、
`ui.panel.entry`（ページ自体がパネル）。
`assets.getDataUrl` もパッケージが無いため使えない。

危険スコープ（`talk.write`, `square.write`, `note.write`,
`talk.hook.*`, `uri.hook`, `network`, `clipboard.write`, `debug.raw`,
`debug.logs`, `liff.token`）は承認ダイアログで強調表示される。
必要最小限のスコープだけを宣言すること。

## インストール・承認・更新

- URL は https（開発用に `http://localhost` / `http://127.0.0.1` の
  http も可）。リダイレクトでオリジンが変わる場合は、
  リダイレクト先の URL でインストールすること。
- インストール時はまずページを隠し iframe で読み込んで manifest を
  収集する。この時点では LINE API には一切触れない
  （接続用ポートを渡さない）。manifest 不正・読み込み失敗・
  タイムアウト（15 秒）の場合は iframe を削除してエラー表示。
- 承認ダイアログで URL・拡張名・スコープを確認して承認すると、
  URL と manifest が保存され、通常拡張として常駐する。
  有効/無効・削除・再起動・オプション設定は zip 拡張と同じ。
- **承認は URL 先の将来のコードにも効く。** 起動のたびにページが
  提示する manifest を承認済み manifest と照合し、
  スコープ拡大・`networkHosts` / `liff` / `ui` 宣言の変更が
  あれば接続せず、再インストールでの再承認を求める。
  version や説明文の変更、スコープの削減はそのまま接続される。
  host が描画するボタン/タブ/パネルは承認済み manifest のもの。
- 更新は同じ URL（または同じ id の別 URL）を再インストールする。
  スコープが増えた場合は承認画面で強調表示される。
  設定値と有効/無効は引き継がれる。

## API 利用例

API 全体は zip 拡張と同じ（[EXTENSIONS.md](EXTENSIONS.md) 4 章）。
データ形式も同じで、Message 等は `@evex-dev/linejs-types` の形、
E2EE 本文は復号済みで渡る。

```js
await lineext.init(manifest);

// プロフィール・友だち
const me = await lineext.profile.me();
const friends = await lineext.friends.list();

// トーク一覧・履歴・送信（talk.read / talk.write）
const chats = await lineext.talk.listChats();
const page = await lineext.talk.listMessages(chats[0].chatMid);
await lineext.talk.sendText(chats[0].chatMid, "こんにちは");

// ボタン・タブ・パネル（ui.button / ui.customTab / ui.panel）
lineext.on("button.clicked", ({ buttonId, context }) => { /* ... */ });
lineext.on("tab.clicked", ({ tabId }) => { /* panelも表示される */ });
lineext.on("panel.opened", () => { /* 再描画 */ });
await lineext.ui.openPanel();
await lineext.ui.closePanel();

// 拡張専用ストレージ（storage）
await lineext.storage.set("lastChatMid", chats[0].chatMid);
const last = await lineext.storage.get("lastChatMid");

// トースト・確認（ui.toast / ui.confirm）
await lineext.ui.toast("保存しました");
if (await lineext.ui.confirm({ title: "送信しますか？" })) { /* ... */ }

// LIFF（liff.token。manifest の liff.apps 宣言が前提、実行時承認あり）
await lineext.liff.open({ liffId: "1656508316-k7jNojXm", scopes: ["profile"] });

// LIFF認証付きAPI呼び出しは requestToken + network.fetch
// （networkスコープ+networkHosts宣言）で拡張側が行う。
const { accessToken } = await lineext.liff.requestToken({
  liffId: "1656508316-k7jNojXm",
  scopes: ["profile"],
  context: { squareChatMid },
});
const res = await lineext.network.fetch("https://square-api.line.me/smw/...", {
  method: "POST",
  headers: { "x-line-channeltoken": accessToken },
  body: "{}",
  redirect: "error",  // リダイレクト先へトークンを運ばない
});  // -> {status, ok, headers, bodyText}
```

hook（`beforeSend` / `beforeMarkRead` / `renderMessage` /
`displayName` / `beforeOpenUri`）も zip 拡張と同じく使える。
`beforeOpenUri`（`uri.hook` スコープ）は line://・liff://・
https://line.me/R/...・https://liff.line.me/<liffId>...
（miniapp.line.me 含む）のリンククリック前に `{uri, kind, context}` で呼ばれ、
`context` は現在ルートから推測した文脈（詳細は EXTENSIONS.md）。
`{action: "pass" | "block" | "panel"}` を返す（undefined・
タイムアウト・例外・未知の action は pass。panel は自ページ
＝パネルを開く）。詳細は [EXTENSIONS.md](EXTENSIONS.md) 4 章。

## 型定義

`lineext.d.ts` がそのまま使える（`init` と `LineExt.WebManifest` /
`LineExt.InitOptions` を含む）:

- URL: https://piloking.github.io/linejs-app/lineext.d.ts
- JavaScript + JSDoc（ビルドなし）: ダウンロードしてプロジェクトに置き、
  先頭に参照を書く。

  ```js
  /// <reference path="./lineext.d.ts" />
  /** @type {LineExt.WebManifest} */
  const manifest = { /* ... */ };
  ```

- TypeScript: ファイルを `types` / `files` に含めれば、グローバル
  `lineext` と `LineExt` 名前空間がそのまま使える。

## 制限（正直なところ）

- ページが iframe 埋め込みを許可していない
  （`X-Frame-Options: DENY/SAMEORIGIN`、CSP `frame-ancestors`）と
  インストールも常駐もできない。
- イベントが届くのは linejs-app を開いている間だけ。
  バックグラウンド動作は無い。
- ページ自身の localStorage 等はサードパーティ分割の対象になり、
  ブラウザや埋め込み先で共有されない場合がある。
  永続化は `lineext.storage` を使うこと。
- `clipboard.write`: 書き込みは guest iframe から行われる。
  ブラウザによってはフォーカスやユーザー操作直後でないと
  拒否される。失敗は reject で返る。
- `notifications`: 通知の許可は linejs-app のオリジンに対する
  ものになる。埋め込み iframe からの許可要求を受け付けない
  ブラウザでは失敗する。
- `network.fetch`: host 経由だが通常の fetch なので、接続先が
  linejs-app のオリジンからの CORS を許可している必要がある。
  許可 host は manifest の `networkHosts` の範囲内のみ。
  ページ自身の `fetch` は自分のオリジンとして自由に使える。
- `liff.open` の表示は host のオーバーレイ内 iframe で行われる。
  LIFF アプリ側のフレーミング制限や `isInClient` 判定により、
  一部アプリはログイン画面で止まる場合がある。
- 実サーバー・実アカウントでの検証状況は zip 拡張と同じく
  [EXTENSIONS.md](EXTENSIONS.md) 7 章の制限がそのまま当てはまる。
