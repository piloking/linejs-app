# linejs-app ウェブ拡張機能（lineextweb.js）実装方法

外部のウェブページから linejs-app の拡張機能 API（`lineext.*`）を使うための
クライアント。zip で配布する拡張機能（[EXTENSIONS.md](EXTENSIONS.md)）とは
別の配布形態で、ページ自体が UI になる。API の中身（talk / square / note /
storage / liff 等）とスコープの意味は zip 拡張と共通。

## 仕組み

```text
あなたのページ (https://example.com/)
  <script src="https://piloking.github.io/linejs-app/lineextweb.js">
  lineext.init(manifest)
        │  画面なし iframe を埋め込む
        ▼
  host.html (https://piloking.github.io/linejs-app/host.html)
        │  承認ダイアログ（呼び出し元オリジン・拡張名・スコープ）を
        │  全画面オーバーレイで表示。未ログインならログイン画面も表示
        │  承認されると MessagePort を渡す
        ▼
  以後は lineext.talk.* 等が MessagePort 経由でホストに RPC される
```

- LINE のトークンや E2EE 鍵はホスト側（piloking.github.io オリジン）の中に
  留まり、あなたのページには渡らない（`liff.requestToken` で明示的に
  要求した LIFF トークンを除く）。
- ホストが画面を必要とする時（承認・ログイン・`ui.confirm`・LIFF 表示等）
  だけ、iframe が全画面オーバーレイに拡大される。通常時は 0 サイズで
  非表示のまま接続とイベント受信を続ける。
- zip 拡張の guest SDK と違い、ページの `fetch` 等は消されない。
  あなたのページの通常の通信はそのまま使える。

## クイックスタート

```html
<!DOCTYPE html>
<html lang="ja">
<head><meta charset="utf-8"><title>my web ext</title></head>
<body>
<button id="load">トーク一覧を取得</button>
<ul id="chats"></ul>

<script src="https://piloking.github.io/linejs-app/lineextweb.js"></script>
<script>
  const manifest = {
    manifestVersion: 1,
    id: "my-web-ext",
    name: "My Web Extension",
    version: "1.0.0",
    scopes: ["talk.read", "talk.events", "storage"],
  };

  // イベント購読は init 前でも登録できる
  lineext.on("message.received", ({ chatMid, message }) => {
    console.log("新着", chatMid, message.text);
  });

  document.getElementById("load").addEventListener("click", async () => {
    try {
      await lineext.init(manifest); // 初回は承認ダイアログが出る
    } catch (e) {
      alert("接続できませんでした: " + e.message);
      return;
    }
    const chats = await lineext.talk.listChats();
    document.getElementById("chats").innerHTML =
      chats.map((c) => `<li>${c.name ?? c.chatMid}</li>`).join("");
  });
</script>
</body>
</html>
```

ページは http(s) で配信すること（`file://` はオリジンが定まらず
承認・保存の単位が作れないため対象外）。ページに CSP を付けている場合は
`script-src` と `frame-src` に `https://piloking.github.io` を許可する。

## lineext.init(manifest, options?)

```js
const { manifest, options } = await lineext.init(manifest, {
  hostUrl: "https://piloking.github.io/linejs-app/host.html", // 省略可
  timeoutMs: 5 * 60 * 1000,                                    // 省略可
});
```

- `hostUrl`: ホストページの URL。既定は読み込んだ `lineextweb.js` と
  同じディレクトリの `host.html`。自前ホストを使う場合だけ指定する。
- `timeoutMs`: init 全体（ホスト読み込み＋承認＋必要ならログイン）の
  期限。既定は 5 分。`0` または `Infinity` で承認待ちは無期限になる
  （ただしホストページ自体が読み込めない場合は、承認画面が出るはずが
  ないため 30 秒でエラーになる。404 や CSP の `frame-src` ブロックを
  疑うこと）。
- 解決値 `{ manifest, options }` は `lineext.ready()` と同じ形。
  `lineext.manifest` / `lineext.options` でも参照できる。
- **1 ページ 1 回だけ**呼べる。同じ manifest での再呼び出しは同じ
  Promise を返す。異なる manifest での再呼び出しは reject する。
  拒否・失敗の後にもう一度試す場合はページを再読み込みする。
- API 呼び出し・イベント購読・hook 登録は init 完了前（init 呼び出し前
  でも）可能で、接続完了後にまとめて送られる。init が失敗して
  reject すると、キューされていた呼び出しも同じエラーで reject する。
  ただしユーザーが承認を拒否した場合は reject せず、ホスト iframe が
  削除され、init の Promise は未解決のままになる（後述）。
- 失敗時は不要な iframe を残さない。manifest 不正（クライアント側で
  検出できるものは iframe を作る前に reject する。ホスト側で検出
  された場合も含む）・ホスト読み込み失敗・タイムアウト・ホスト
  エラーの全経路でホスト iframe が削除される。

## manifest の書き方

zip 拡張の manifest と同じ形式だが、パッケージと linejs-app 内 UI に
関する項目は使えない。使えない項目・スコープを含む manifest は
init が reject する。

使えるフィールド:

| フィールド | 内容 |
| --- | --- |
| `manifestVersion` | `1` 固定 |
| `id` | 英小文字・数字・ハイフン。保存領域や承認の単位になる |
| `name` / `version` | 承認ダイアログに表示される名前と semver |
| `description` / `author` | 任意 |
| `scopes` | 使う API スコープ（下表） |
| `liff` | `liff.token` 使用時の宣言 `{apps: [{liffId, scopes}]}` |
| `networkHosts` | `network` 使用時の許可 host |
| `options` | 設定項目の宣言（`optionsApi` で読み書き） |

使えないフィールド: `main` / `icon` / `ui.panel` / `ui.buttons` /
`ui.customTabs`（ページ自体が UI なので不要）。

使えるスコープ（意味は [EXTENSIONS.md](EXTENSIONS.md) 3 章と同じ）:

| スコープ | 内容 |
| --- | --- |
| `profile.read` / `friends.read` | 自分のプロフィール / 友だち一覧・検索 |
| `talk.read` / `talk.write` / `talk.events` | トーク取得 / 送信等 / イベント購読 |
| `talk.hook.send` / `talk.hook.read` | 送信前・既読前フック（後述の制限あり） |
| `square.read` / `square.write` / `square.events` | オープンチャット同等 |
| `note.read` / `note.write` | ノート |
| `storage` | 拡張専用 key-value 保存 |
| `ui.toast` / `ui.confirm` | ホストのオーバーレイにトースト・確認ダイアログ |
| `clipboard.write` | クリップボード書き込み（制限あり） |
| `network` | 許可 host への host 経由 fetch |
| `notifications` | ブラウザ通知（制限あり） |
| `debug.raw` / `debug.logs` | 生 thrift データ / デバッグログ |
| `liff.token` | LIFF トークン要求・LIFF ページ表示 |

使えないスコープ: `ui.panel` / `ui.button` / `ui.customTab` /
`ui.theme` / `ui.tabs` / `ui.render`。対応する API
（`ui.openPanel` / `ui.setTheme` / `ui.addTab` 等）とイベント
（`button.clicked` / `panel.opened` / `tab.clicked`）、hook
（`renderMessage` / `displayName`）もウェブ版では動かない。
`assets.getDataUrl` もパッケージが無いため使えない。

危険スコープ（`talk.write`, `square.write`, `note.write`,
`talk.hook.*`, `network`, `clipboard.write`, `debug.raw`,
`debug.logs`, `liff.token`）は承認ダイアログで強調表示される。
必要最小限のスコープだけを宣言すること。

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
await lineext.talk.sendText(chats[0].chatMid, "返信です", { replyToId: page.messages[0].id });

// イベント購読（talk.events / square.events）
const off = lineext.on("message.received", ({ chatMid, message }) => {
  console.log(chatMid, message.from, message.text);
});
lineext.on("square.message.received", ({ chatMid, squareMessage }) => { /* ... */ });
// off() で購読解除

// 拡張専用ストレージ（storage）。呼び出し元オリジン＋拡張 id ごとに分離
await lineext.storage.set("lastChatMid", chats[0].chatMid);
const last = await lineext.storage.get("lastChatMid");
const keys = await lineext.storage.keys();
await lineext.storage.delete("lastChatMid");

// トースト・確認（ui.toast / ui.confirm）。ホストのオーバーレイに出る
await lineext.ui.toast("保存しました");
if (await lineext.ui.confirm({ title: "送信しますか？", body: "全員に届きます" })) {
  await lineext.talk.sendText(chats[0].chatMid, "送信");
}

// LIFF（liff.token。manifest の liff.apps 宣言が前提、実行時承認あり）
// ページ表示はホストのオーバーレイで行われ、トークンは渡らない
await lineext.liff.open({ liffId: "1656508316-k7jNojXm", scopes: ["profile"] });
// トークン取得（自分のページで LIFF SDK 相当の処理をしたい場合）
const token = await lineext.liff.requestToken({
  liffId: "1656508316-k7jNojXm",
  scopes: ["profile", "openid"],
  context: { chatMid: chats[0].chatMid }, // 省略すると none コンテキスト
});
console.log(token.accessToken, token.context);
```

hook（`beforeSend` / `beforeMarkRead`）も登録できるが、掛かるのは
ホスト UI からの送信・既読だけ。ウェブ版では通常ホスト UI を操作しない
ため、実質的にはほぼ発火しない。API 経由の `talk.sendText` /
`talk.markRead` は zip 拡張と同じく hook を迂回する。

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

## 承認・拒否・ログインの挙動

- init すると、ホストが承認ダイアログを全画面オーバーレイで表示する。
  表示内容は呼び出し元オリジン（あなたのページのオリジン）、拡張名、
  要求スコープ（危険スコープは強調）。ユーザーが承認すれば接続され、
  init が解決する。
- 「次回から確認しない」（記憶）を選んで承認した場合、同じオリジン＋
  同じ拡張 id＋記憶した範囲内のスコープでは次回からダイアログなしで
  接続される。スコープを増やしたり、`networkHosts` や `liff` 宣言を
  変えたりすると再び確認される。記憶した承認は linejs-app 本体の
  設定 > ログ画面から取り消せる。取り消すと次回 init で再び
  ダイアログが出る。
- 拒否されるとホスト iframe が削除されるだけになる。init の Promise は
  reject も解決もせず未解決のままになり、キューされていた API 呼び出しや
  `ready()`、拒否後の API 呼び出しも未解決のままになる（ページ側から
  拒否を検知する手段はない）。再試行はページ再読み込みから
  （1 ページ 1 回の規則）。
- 拒否以外の失敗（manifest 不正・ホスト読み込み失敗・タイムアウト・
  ホストエラー）でもホスト iframe は削除され、init は reject する。
  接続できていない状態で iframe がページに残ることはない。
- ホスト側（piloking.github.io オリジン）で未ログインの場合は、承認の
  前後にログイン画面がオーバーレイで表示される。ログイン状態はホスト
  オリジンの保存領域に保持される。ただしブラウザのサードパーティ
  ストレージ分割により、埋め込み先サイトごとにログインが必要になったり、
  linejs-app を直接開いた時のログイン状態と共有されなかったりする場合が
  ある（特に Safari は厳しい）。
- 承認・ログイン・確認ダイアログ・LIFF 表示の間だけ iframe が全画面
  オーバーレイになる。あなたのページの上に重なるため、その間ページは
  操作できない。終わると自動で 0 サイズに戻る。iframe をページ側で
  削除・移動すると接続が切れるので触らないこと。

## 制限（正直なところ）

- **実サーバー接続はホスト origin の CORS 制約に依存する。** ホストは
  piloking.github.io 上の通常のウェブページであり、Chrome 拡張版の
  ような CORS 回避は効かない。LINE サーバー側がその origin からの
  接続を許可していない環境では、承認・ログイン以前に実接続できない
  場合がある。
- イベントが届くのはページを開いている間だけ。バックグラウンド動作は
  無い。タブ・ページごとに独立した接続になる。
- `clipboard.write`: 書き込みはホスト iframe から行われる。ブラウザに
  よってはフォーカスやユーザー操作直後でないと拒否されるため、
  クリックハンドラ内などユーザー操作に紐づくタイミングで呼ぶこと。
  失敗は reject で返る。自分のページの `navigator.clipboard` を直接
  使う方が確実な場面も多い。
- `notifications`: 通知の許可はホスト origin に対するものになる。
  埋め込み iframe からの許可要求を受け付けないブラウザでは失敗する。
  自分のページで `Notification` を使う方が確実な場面も多い。
- `network.fetch`: ホスト経由だが通常の fetch なので、接続先が
  ホスト origin からの CORS を許可している必要がある。許可 host は
  manifest の `networkHosts` の範囲内のみ。
- `liff.open` の表示はホストのオーバーレイ内 iframe で行われる。
  LIFF アプリ側のフレーミング制限や `isInClient` 判定により、
  一部アプリはログイン画面で止まる場合がある。
- 広告ブロッカーや iframe ブロック系の拡張機能がホスト iframe を
  止めると、30 秒でホスト無応答エラーになる。
- 実サーバー・実アカウントでの検証状況は zip 拡張と同じく
  [EXTENSIONS.md](EXTENSIONS.md) 7 章の制限がそのまま当てはまる。
