# linejs-app 拡張機能仕様

作成: 2026-12-20（設計案 `line-chrome-ext-analysis/EXTENSION-DESIGN.md` を
ユーザー承認後に正式版として取り込み、実装に合わせて更新）

linejs-app に、zip で配布できる拡張機能を読み込む仕組み。
拡張は sandbox iframe（UIあり）または Worker（UIなし）で動作し、
host API 経由でのみ LINE 操作を行う。token・E2EE鍵には触れない。
最初の実装対象として K2ge3Air（LINE Tweak）の機能群を同梱拡張として実装した。

URL（.htmlページ）からインストールするウェブ版もある:
ページが `<script src="https://piloking.github.io/linejs-app/lineextweb.js">` を
読み込んで `lineext.init(manifest)` で manifest を宣言し、
linejs-app の設定 > 拡張機能 > URLからインストール で URL を指定すると、
権限承認のうえ通常の拡張として常駐する（画面なし iframe、
panel 宣言時はそのページがパネル表示、buttons/customTab は host 描画）。
スコープ・API は zip 版と共通。実装方法は
[WEB-EXTENSIONS.md](WEB-EXTENSIONS.md) を参照。

## 1. パッケージ形式

zip ファイル（拡張子 `.lineext.zip`）:

```text
manifest.json        必須
main.js              Worker用エントリ（ui.panelなしの場合に必須）
panel.html           UI用エントリ（ui.panelありの場合）
panel.js / panel.css 任意（panel.htmlから参照するとhostがインライン化）
icon.png             任意
assets/...           任意（lineext.assets.getDataUrl で取得）
```

- インストール: 設定 > 拡張機能 から zip を選択 → ブラウザ内で展開 →
  manifest 検証 → 要求スコープを提示してユーザー承認 → IndexedDB に保存
  （ファイル一式 + manifest + 有効/無効 + 設定値）。同梱拡張も同じ経路。
- 更新は同 id の zip 再インストールで置換（設定値と保存データは保持、
  スコープは再承認、新規スコープは承認画面で強調）。削除・有効/無効・再起動あり。
- 制限: zip 5MB、展開後 20MB、512ファイルまで。パストラバーサル・絶対パス・
  重複パス禁止。許可拡張子は json/js/mjs/html/css/png/jpg/jpeg/gif/svg/webp/
  txt/md/woff/woff2/mp3/wav/ogg のみ。CRC検証あり。圧縮は store/deflate 対応。

## 2. manifest.json

```jsonc
{
  "manifestVersion": 1,
  "id": "read-users",              // 英小文字・数字・ハイフン、全体で一意
  "name": "既読ユーザーの表示",
  "version": "1.0.0",              // semver
  "description": "グループで既読を付けた人を表示する",
  "author": "piloking",
  "icon": "icon.png",

  // UI設定: これで実行形態が決まる
  "ui": {
    "panel": {                     // あれば sandbox iframe で動作
      "entry": "panel.html",
      "title": "既読ユーザー",
      "width": 360, "height": 480  // 200〜1200
    },
    "buttons": [                   // hostが描画する独自ボタン
      { "id": "show-readers", "location": "messageMenu",
        "label": "既読ユーザー", "icon": "icon.png" }
    ]
  },
  // ui.panel が無ければ Worker で動作（main が必須）
  "main": "main.js",

  // 使用するAPIスコープ（インストール時に提示・承認）
  "scopes": ["talk.events", "talk.read", "storage", "ui.button", "ui.panel"],

  // network スコープ使用時の許可host（完全一致 or "*.example.com"）
  "networkHosts": ["api.example.com"],

  // 拡張設定（hostが設定UIを自動生成）
  "options": {
    "enabledChats": { "type": "boolean", "label": "全トークで有効", "default": true },
    "exceptionMids": { "type": "stringList", "label": "例外mid", "default": [] },
    "mode": { "type": "select", "label": "モード",
              "choices": [{ "value": "a", "label": "A" }] },
    "count": { "type": "number", "label": "件数", "default": 5, "min": 1, "max": 100 },
    "note": { "type": "string", "label": "メモ", "default": "" }
  }
}
```

ボタン location（追加メニュー）: `messageMenu`（メッセージ操作）/
`chatHeader`（トーク画面ヘッダー）/
`friendMenu`（友だち一覧の右クリックメニュー）/
`userMenu`（ユーザープロフィール）/ `groupMenu`（グループトークの
メニュー）/ `chatMenu`（トーク画面ヘッダー「…」メニュー）/
`chatListItem`（トーク一覧の右クリックメニュー）/
`squareMenu`（オープンチャット一覧の右クリックメニュー）/
`squareChatMenu`（オープンチャットのチャット一覧の右クリックメニュー・
オープンチャットのトークのメニュー）。一覧行の右クリックでは操作選択
オーバーレイ（開く・既読にする・ノート・midコピー等）の中に
拡張ボタンが並ぶ（v0.8.7〜、行内の常時ボタンは廃止）。
クリック時は `button.clicked` イベントで context
（`chatMid` / `messageId` / `userMid` / `squareMid` /
`squareChatMid` / `square` と、linejs-types形の対象データ
`message` / `user` / `chat` / `squareData` / `squareChat` /
`target: {kind, data}`）が渡る。

カスタムタブ（`ui.customTab` スコープ）: manifest の
`ui.customTabs: [{id, label, iconUrl?}]`（iconUrlは任意・httpsのみ、
referrerpolicy=no-referrer、省略/失敗時は頭文字表示）で左サイドバー／
スマホ下部タブに独自タブを追加できる。host API
`lineext.ui.addTab({id,label,iconUrl})` / `removeTab(tabId)` /
`setTabBadge(tabId, count)` でも追加・削除・バッジ更新が可能。
クリックで panel が開き `tab.clicked` イベントが届く。
無効化・削除でタブも消える。`ui.tabs`（表示/非表示）とは別権限。

LIFF宣言（`liff.token` スコープ）: manifest に
`liff: {apps: [{liffId, scopes: ["profile","openid",...]}]}` を
宣言する（インストール承認に表示）。実行時API
（`liff.requestToken` / `liff.open`）の引数はこの宣言の
範囲内でのみ有効（宣言外の liffId / スコープは拒否）。
`liffId: "*"` は任意の liffId を許可する宣言で、スコープ上限だけを
決める。実際の id は要求ごとに実行時承認（記憶も id ごと）。

### 実行形態の決定規則

| ui設定 | 実行形態 | 備考 |
| --- | --- | --- |
| `ui.panel` あり | sandbox iframe | panel 非表示中も iframe は保持しイベント処理継続 |
| `ui.panel` なし | Worker | DOMなし。ボタンは host 描画、クリックはイベントで通知 |

併用（panel + background Worker）は v1 では無し。

- iframe: `sandbox="allow-scripts allow-forms"`（opaque origin）、srcdoc、CSP。
  allow-forms は panel 内 `<form>` の submit イベントを発火させるためだけ
  （文書CSPの `form-action 'none'` で実送信・遷移は遮断）。Chrome拡張版では
  manifest の sandbox CSP にも allow-forms が必要（無いと blob guest 文書で
  form が再ブロックされ、mid-tools のmid入力等が無反応になる）。
  Chrome拡張版ではMV3の `script-src 'self'` がsrcdoc内インライン
  scriptとblob Workerを止めるため、manifestのsandboxページ
  （`ext-sandbox.html`）経由で文書をblobとして読み込む
  （Worker型も隠しsandbox文書で実行）。文書自体のCSP metaで
  ネットワークは遮断したまま。ボタンはguest起動完了
  （guest-ready）までキューされ、応答が無ければエラー表示される
  （`default-src 'none'; connect-src 'none'` 等）で外部接続を制限。
  host とは MessageChannel で RPC。panel.html 内の
  `<script src="panel.js">` / `<link href="panel.css">` は host が
  インライン化する（相対パスのみ）。
- Worker: Blob URL から生成。host とは MessagePort で RPC。
- SDK が `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` /
  `importScripts` を無効化する。外部通信は `network` スコープの
  host 経由 fetch のみ（許可host・https必須、localhostのみhttp可、
  応答2MBまで、credentials送信なし）。
- どちらも host API の呼び出しごとにスコープを検証する。
  宣言していないスコープの API はエラーになる。

## 3. APIスコープ

命名: `<領域>.<操作>`。read/write/events/hook を分ける。

| スコープ | 内容 |
| --- | --- |
| `profile.read` | 自分のプロフィール取得 |
| `friends.read` | 友だち一覧・友だち検索（mid含む） |
| `talk.read` | トーク一覧・履歴・メンバー取得、スタンプ画像取得 |
| `talk.write` | 送信・既読・リアクション・送信取り消し |
| `talk.events` | 新着・既読・取り消し等のイベント購読 |
| `talk.hook.send` | 送信前フック（変更・キャンセル・確認要求） |
| `talk.hook.read` | 既読送信前フック（抑止・遅延） |
| `uri.hook` | line://・liff://・line.me/R/・liff.line.me リンクを開く前フック（抑止・自パネル表示への切替） |
| `square.read` / `square.write` / `square.events` | オープンチャット同等 |
| `note.read` / `note.write` | note 一覧・閲覧・作成・編集・削除・コメント・いいね |
| `storage` | 拡張専用 key-value 保存（拡張ごとに分離、値1MBまで） |
| `ui.button` | 独自ボタン追加（manifest宣言） |
| `ui.panel` | panel 表示 |
| `ui.toast` / `ui.confirm` | トースト・確認ダイアログ表示 |
| `ui.profilePopup` | 本体のプロフィールポップアップ表示（友だちでないユーザー・オープンチャットメンバー・Bot含む。プロフィールデータは拡張へ返らない） |
| `ui.themeImages` | 拡張着せ替えデータへのテーマ画像・フォント適用（公式テーマZIP／スロット別PNG／フォントファイル） |
| `ui.theme` | 拡張着せ替えデータへのテーマ適用（CSS変数・ナビアイコン画像。拡張着せ替え表示中のみ有効） |
| `ui.tabs` | タブ表示/非表示の変更（設定タブは隠せない） |
| `ui.render` | メッセージ描画への装飾（バッジ・Markdown・表示名上書き） |
| `clipboard.write` | クリップボード書き込み（テキスト/画像） |
| `network` | 外部fetch（manifestに許可hostを列挙、host経由） |
| `notifications` | ブラウザ通知 |
| `debug.raw` | 生thriftデータ取得（chunksは長さのみ、要注） |
| `debug.logs` | デバッグログ購読（マスク済み、本文・mid含む、要注） |
| `liff.token` | LIFFトークン要求・LIFFページ表示（manifest宣言内+実行時承認、要注） |
| `ui.customTab` | 独自アイコンタブ追加（httpsアイコンURL） |

危険スコープ（`talk.write`, `square.write`, `note.write`,
`talk.hook.*`, `uri.hook`, `network`, `clipboard.write`, `debug.raw`,
`debug.logs`, `liff.token`）はインストール時に強調表示する。

## 4. host API（拡張から見える形）

`globalThis.lineext` として提供。すべて Promise ベースの RPC。
`lineext.ready()` で初期化完了（manifest/options）を待てる。
`lineext.manifest` / `lineext.options` は初期化後に参照可能。

型定義: `types/lineext.d.ts`（Pages配信:
https://piloking.github.io/linejs-app/lineext.d.ts ）。
manifest/options、talk/square/note/ui/storage/liff等の全API、
イベント封筒、ボタンlocation、hookを含む。ウェブ版の
`lineext.init` / `LineExt.WebManifest` / `LineExt.InitOptions` も含む。JS+JSDocでは
`/// <reference path="./lineext.d.ts" />` で参照する。
LINEオブジェクト（Message等）は `@evex-dev/linejs-types` の形で、
d.ts自体は同パッケージに依存せず構造的に宣言する（保証フィールド+
index signature）。完全な形が要る場合は同パッケージを入れてキャストする。

データ形式の原則（2026-12-20 ユーザー指示）:
イベントも API 応答も host 側で正規化するが、渡すデータの型は
可能な限り `@evex-dev/linejs-types` の型定義を使う。
独自 DTO は作らず、`Message` / `SquareMessage` / `Profile` /
`Contact` / `Chat` / `Square` / `SquareChat` / `SquareMember` 等の
linejs 型そのままの形を渡す。拡張作者は linejs-types を JSDoc/TS で
参照して補完・型チェックできる。独自形式になるのはイベントの封筒
（`type` と付随情報）と ui/storage 系の入出力、および linejs に型が
無い note（`NoteDto` 形）だけ。

- E2EE メッセージは復号済み本文を `Message.text` に入れて渡す。
  `chunks`（暗号文）は除去する。復号失敗時は text は空。
- `Int64` は数値で渡す（`createdTime` 等のミリ秒）。メッセージ id は
  linejs の `Message.id` と同じく文字列。JSON 保存時はそのまま保存できる。
- token・E2EE鍵・channel token 等の秘密情報は型にあっても渡さない
  （`Profile.phone` / `email` 等は空文字）。
- adapter が知らないフィールドは型に合う空値で埋める。追加情報
  （`Chat.unreadCount` / `memberCount` / `lastMessageText` 等）は
  余分なプロパティとして付く。

```js
// talk
lineext.talk.listChats()                    // -> Chat[]
lineext.talk.listMessages(chatMid, cursor?) // -> { messages: Message[], nextCursor? }
lineext.talk.listMembers(chatMid)           // -> Contact[]
lineext.talk.sendText(chatMid, text, { replyToId }?)
lineext.talk.sendSticker(chatMid, packageId, stickerId)
lineext.talk.markRead(chatMid, messageId)
lineext.talk.react(chatMid, messageId, reaction)  // reaction は絵文字
lineext.talk.unsend(chatMid, messageId)
lineext.talk.getStickerImage(stickerId, animated) // -> { mime, dataBase64, animated }
// square / note / friends / profile も同型
lineext.square.list() / listChats() / listMessages(mid, cursor?)
lineext.square.listMembers(mid) / sendText(mid, text) / markRead / react / unsend
lineext.note.list(scope) / get(scope, id) / create(scope, {text})
lineext.note.update(scope, id, input) / delete(scope, id)
lineext.note.createComment(scope, id, text)
lineext.note.like(scope, id) / unlike(scope, id)
  // scope = { kind: "group", chatMid }
  //       | { kind: "square", chatMid, squareMid }
  // オープンチャットノートはSquare本体（squareMid）単位で、同一Square内の
  // 全チャットで同じ一覧。chatMidはsquareChatMid（戻り先コンテキスト）。
  // squareMid欠落のsquare scopeはエラー（chatMidから推測しない）。
  // NoteDto.chatMidはノートのhome（group: c… / square: squareMid s…）。
  // list / get の戻りは NoteDto。コメントは NoteDto.comments に
  // 埋め込まれて返る（コメント一覧取得APIは無い）。ノートの
  // media本体は含まれず、NoteDto.hasMedia（boolean）のみ。
lineext.friends.list() / search(query)   // friends.read
lineext.friends.profilePopup(mid)       // ui.profilePopup。-> { mid, kind, opened: true }
lineext.profile.me()

// storage（拡張専用）
lineext.storage.get(key) / set(key, value) / delete(key) / keys()

// options（manifest宣言の設定。スコープ不要）
lineext.optionsApi.getAll() / set(key, value)

// ui
lineext.ui.toast(text)
lineext.ui.confirm({ title, body })        // -> boolean
lineext.ui.openPanel() / closePanel()
lineext.ui.setTheme(cssVariables) / clearTheme()      // ui.theme
lineext.ui.applyThemeZip(zipBlob, { compatIcons })    // ui.themeImages。公式テーマZIP
lineext.ui.setThemeCompatIcons(true)                  // ui.themeImages。互換アイコン設定の変更
lineext.ui.setThemeImages({ "room-bg": pngBlob })     // ui.themeImages。スロット別PNG
lineext.ui.clearThemeImages()                         // ui.themeImages
lineext.ui.setThemeFont(fontBlob, { name })           // ui.themeImages。フォントファイル
lineext.ui.getThemeFont()                             // ui.themeImages。現在状態（本体は返らない）
lineext.ui.clearThemeFont()                           // ui.themeImages
  // 上記はすべて本体保持の拡張着せ替えデータへの操作。モード指定は
  // なく、ライト（標準）／ダーク（ブラック）は本体
  // 所有で書き換え不可。互換のため { mode: "extension" } と省略のみ
  // 受理し、"light" / "dark" はエラーになる。
  // setTheme / setIcons も拡張着せ替えデータの一部で、拡張着せ替え
  // 表示中のみ効く（ライト/ダーク表示中は無影響）。
lineext.ui.setIcons({ chats: { off, on } }) / clearIcons()  // ui.theme
  // ナビアイコン差し替え。slot: friends|chats|squares|addFriend|settings
  // off/on は data:image/(png|jpeg|gif|webp);base64 URL（各512KB・合計2MBまで）
  // on は選択中タブ用（省略時 off）。本体保持の拡張着せ替えデータ
  // として永続化され、拡張の無効化/削除では消えない。
  // 着せ替えZIPの読み込み・対応付けは拡張側で行う（同梱 theme 拡張が実装例）
lineext.ui.setTabsVisibility({ squares: false })      // ui.tabs

// clipboard / network / notifications / assets
lineext.clipboard.writeText(text)
lineext.clipboard.writeImage(mime, dataBase64)  // png/gif/jpeg/webp（gif以外はhostがcanvasでPNG化して書く）
lineext.network.fetch(url, { method, headers, body })
  // -> { status, ok, headers, bodyText }（2MB上限）
lineext.network.fetch(url, { responseType: "base64" })
  // -> { status, ok, headers, bodyBase64 }（バイナリ用、8MB上限）
  // https必須（httpは localhost と dl.shop.line.naver.jp のみ許可）
lineext.notifications.show(title, body)
lineext.assets.getDataUrl(path)             // 自パッケージ内ファイル（スコープ不要）

// イベント
lineext.on("message.received", ({ chatMid, message }) => {})
lineext.on("message.read", ({ chatMid, messageId, readerMid, at }) => {})
lineext.on("message.unsent", ({ chatMid, messageId }) => {})
lineext.on("message.reacted", ({ chatMid, messageId, reactions }) => {})
lineext.on("message.updated", ({ chatMid, message }) => {})
lineext.on("chat.updated", ({ chatMid }) => {})
lineext.on("member.joined" / "member.left", ({ chatMid, mid }) => {})
lineext.on("square.message.received", ({ chatMid, squareMessage }) => {})
lineext.on("square.message.read", ({ chatMid, messageId, readerMid, at, self }) => {})
   // chatMid = squareChatMid、readerMid = squareMemberMid。
   // self: true は自分の既読（markAsRead のエコー）。message.read も同様
lineext.on("square.message.unsent" / "square.chat.updated", ...)
lineext.on("button.clicked", ({ buttonId, context }) => {})
   // context: location に応じて chatMid / messageId / userMid / message。
   // オープンチャットルームでは square: true（chatMid は squareChatMid）
lineext.on("options.changed", ({ options }) => {})
lineext.on("panel.opened" / "panel.closed", () => {})

// フック（登録は manifest の scopes が前提）
lineext.hook("beforeSend", async ({ chatMid, text, memberCount, square }) =>
  ({ action: "allow" } | { action: "cancel" } | { action: "modify", text }))
lineext.hook("beforeMarkRead", async ({ chatMid, messageId }) =>
  ({ action: "allow" } | { action: "suppress" }))
lineext.hook("renderMessage", ({ chatMid, message, squareMessage, unsent }) =>
  ({ badges: ["取消済"], markdown: true, text: "置換本文" }))
// 取消済みメッセージも本体は消えない: unsent: true でも
// message / squareMessage.message には保持された本文（text・
// contentMetadata 等）がそのまま入る。本体UIは取消表示で隠す
// だけなので、text を返せばそのまま描画+バッジになる。
// message.updated イベントの message も同様に本文を含む。
lineext.hook("displayName", ({ kind, mid, name }) => ({ name: "別名" }))
lineext.hook("beforeOpenUri", async ({ uri, kind, context }) =>
  ({ action: "pass" } | { action: "block" } | { action: "panel" }))
  // uri.hook スコープ。対象は line://（lineb:// 含む）・liff://・
  // https://line.me/R/...・LIFF恒久リンク
  // https://liff.line.me/<liffId>...（miniapp.line.me 含む）の
  // リンククリックのみで、通常の http(s) リンクは対象外。
  // kind は "line" | "liff"（liff.line.me 含む）|
  // "lineMe"、uri は正規化前のクリックされたURIそのもの。
  // context はクリック時の現在ルートから推測した文脈
  // （#/chats/c... → {chatMid}、#/squares/s.../m... →
  // {squareMid, squareChatMid}、トーク外は空/なし）。
  // URIクエリの値は文脈に使わない（投票LIFFの ?chatId= は
  // 暗号化済みの値で chatMid ではない）。
  // pass（undefined・タイムアウト・例外・未知の action も含む）は
  // 次の拡張へ、最後まで pass なら通常処理で開く。block は開かない。
  // panel は開かずに自拡張の panel を host が開く（panel 未宣言なら
  // block のみ）。block/panel で後続フックは短絡する。
  // ハンドラー内から lineext.ui.openPanel() 等の host API を呼ぶ
  // こともできる（フック応答待ちと RPC は並行処理される）。
```

補足:

- フックのタイムアウト（2秒）超過時は allow 扱いにして本体を止めない。
  複数拡張のフックはインストール順に直列適用する（beforeSend の modify は
  次の拡張に引き継がれる。renderMessage はバッジを合算、text は先勝ち）。
- フックは UI からの送信・既読にだけ掛かる。拡張 API 経由の
  `talk.sendText` / `talk.markRead` はフックを迂回する
  （既読を隠す拡張が返信時に既読を flush できるようにするため）。
- `beforeOpenUri` フックを持つ拡張が無いときはリンクは従来どおり
  同期的に開く。フックがあるときだけ対象URIのクリックが非同期に
  なる（タイムアウト時は pass 扱いで通常処理に進む）。
- raw operation / PUSH は公開しない。イベントは上記の正規化イベントのみ。
  `message.read` の readerMid/messageId は、linejs backend では
  operation の param からの best-effort 対応付け（実サーバー未検証）。
- `friends.profilePopup(mid)`（`ui.profilePopup` スコープ）は、mid の
  プロフィールを本体のプロフィールポップアップ（ProfileModal）で開く。
  対応は `u…`（ユーザー。友だちでないユーザー・自分・公式アカウント含む）/
  `p…`（オープンチャットメンバー）/ `v…`（オープンチャット Bot）のみで、
  `c…`/`r…`（グループ／ルーム）・`s…`（オープンチャット）・`m…`/`t…`
  （オープンチャットトーク）は理由付きエラーになる。戻り値は表示開始の
  確認 `{ mid, kind, opened: true }`（kind は `user` / `squareMember` /
  `squareBot`）だけで、名前等のプロフィールデータは拡張へ返らない
  （名前が要る場合は `friends.list` / `friends.search`）。取得完了＋
  表示開始で解決し、ポップアップを閉じるまでは待たない（閉じたことの
  通知も無い）。取得失敗・形式不正の mid では何も開かず reject する
  （host はトーストを出さないので、呼び出し側が表示する）。パネル表示中に
  開くとポップアップがパネルの上に重なり、閉じればパネルに戻る。
  表示内容・操作は本体の既存プロフィール表示と同一（トークボタンは
  `u…` のみ・自分は Keepメモ、友だち追加／ブロックは無い）。
- テーマ変数は `--[a-z][a-z0-9-]*` のみ、値に `url()` 等は不可。
  本体の CSS 変数（`--green`, `--bg`, `--bg-room`, `--bubble-own` 等）を
  上書きする想定。`setTheme` の色変数は本体保持の拡張着せ替えデータの
  一部として保存され（拡張ごとではなく単一データ。複数拡張が操作した
  場合は後勝ち）、再起動後も復元される。拡張を無効化・削除しても
  消えず、解除は `clearTheme()` と設定画面の解除のみ。効くのは
  拡張着せ替え表示中のみで、ライト/ダーク表示中は影響しない。
  `setIcons` のアイコンも同様に拡張着せ替えデータの一部で、
  拡張着せ替え表示中のみ効く。
- テーマ画像（`ui.themeImages`）は Blob で渡す（URL文字列は受けない）。
  操作対象は本体保持の拡張着せ替えデータただ1つで、モード指定の
  概念はない。互換のため `applyThemeZip(blob, {mode})` 等の `mode` は
  `"extension"` と省略のみ受理し、`"light"` / `"dark"` はエラーに
  なる（ライト（標準）／ダーク（ブラック）は本体所有で、
  拡張からは書き換え・解除できない）。
  `applyThemeZip(blob, {compatIcons})` は公式テーマZIP（`theme.json` +
  `images/`）を host が変換して色と画像を拡張着せ替えデータへ全置換し、
  永続化して再起動後も復元する。対応していない `theme.json` のキーは
  無視される。戻り値は `{name, slots, variables, compatIcons,
  compatSlots}`（テーマ名・適用スロット・色変数の数・互換アイコン
  設定・互換で埋まったスロット）。
  `compatIcons`（既定 `false`、boolean以外はエラー）は互換アイコン
  表示の許可で、意味一致する nav 画像が無いスロットだけを
  VOOM→オープンチャット、ウォレット→設定、newsrow／招待・連絡先→
  友だち追加の画像で埋める（意味一致があればそちらが勝ち、
  友だち追加は newsrow が招待／連絡先より優先）。設定は拡張
  着せ替えデータの属性としてZIPと一緒に永続化され、起動時のZIP
  再変換でも使われる。`clearThemeImages()` で `false` に戻る。
  ライト（標準）／ダーク（ブラック）は対象外。
  `setThemeCompatIcons(bool)` は設定を変更する。保存済みZIPがあれば
  host が新しい設定で再変換して色・画像・名前を差し替え
  （`setTheme` / `setIcons` 分は残る）、失敗時は設定も表示も変えず
  エラーになる。ZIPが無ければ設定値だけを保持し表示は変わらない
  （次回 `applyThemeZip` の省略時は保持値によらず `false`）。
  戻り値は `{compatIcons, slots, compatSlots}`。即時反映は拡張
  着せ替え表示中のみで、ライト/ダーク表示中はデータだけ更新される。
  `setThemeImages(images)` はスロット名→PNG Blob の対応を現在の
  データへマージする（ZIP適用後の部分差し替え可）。戻り値は `{slots}`。
  `clearThemeImages()` はZIP由来の色と画像を解除する（`setTheme` の
  色変数・`setIcons` のアイコン・フォントは別枠で、それぞれ
  `clearTheme()` / `clearIcons()` / `clearThemeFont()` で解除する）。
  データは拡張ごとではなく本体に1件だけ保持され、複数拡張の操作は
  後勝ち。拡張を無効化・削除しても消えない。
  フォント（`setThemeFont` / `getThemeFont` / `clearThemeFont`）も
  `ui.themeImages` スコープ（拡張着せ替えデータへのバイナリ適用で
  対象・危険度がテーマ画像と同じため、新スコープは作らない。
  既存の承認のまま使える）。`setThemeFont(blob, {name})` は
  woff2 / woff / ttf / otf のみ・10MBまでで、拡張子や `Blob.type`
  ではなくマジックバイトで判定する（TTCは不可）。`name` は表示名
  （省略時は `File.name`）で、CSSの `font-family` には使わない。
  戻り値は `{name, format, size}`、`getThemeFont()` は未設定時
  `null`（フォント本体は返さない）。フォントは拡張着せ替えデータの
  独立要素で、`applyThemeZip` / `clearThemeImages` / `clearTheme` /
  `clearIcons` では消えず、解除は `clearThemeFont()` と設定画面の
  解除のみ。永続化され、拡張を無効化・削除しても残る。拡張着せ替え
  表示中のみ host が `@font-face` で登録し `--font-family` を
  差し替える（`setTheme` の `--font-family` より優先）。
  ライト/ダーク表示中は無効（`@font-face` 自体を外す）。
  表示は設定の3状態で決まる: `light`=ライト（標準） /
  `dark`=ダーク（ブラック） / `extension`=拡張着せ替え。拡張着せ替え
  表示では未設定の色変数・画像・アイコンはライト（標準）のもので
  埋まり（部分フォールバック）、データが空ならライト（標準）そのものに
  なる。拡張がデータを操作してもライト/ダーク表示中の見た目は
  変わらず、拡張着せ替え表示中のみ即時反映される。
- テーマ画像スロット: `gnb-bg`, `badge-bg`, `badge-new`,
  `nav-friends` / `nav-friends-selected`, `nav-chats` / `nav-chats-selected`,
  `nav-squares` / `nav-squares-selected`,
  `nav-addFriend` / `nav-addFriend-selected`
  （`nav-add-friend` / `nav-add-friend-selected` も別名として可）、
  `nav-settings` / `nav-settings-selected`, `header-bg`, `room-bg`,
  `room-bg-top`, `bubble-own`, `bubble-other`, `bubble-own-notail`,
  `bubble-other-notail`, `date-bg`, `composer-bg`, `composer-camera`,
  `composer-photo`, `composer-sticker`, `composer-keyboard`,
  `search-icon`, `checkbox`, `checkbox-selected`, `new-badge`,
  `avatar-user`, `avatar-group`, `empty`, `error`。
  未知のスロット名はエラー（廃止した `button-bg` のみ、保存済み
  データ互換のため黙って無視される）。
  公式テーマZIPの nav アイコンは意味一致で割り当てる
  （friends=home、chats=chat、squares=openchats、settings=more。
  既定では voom/wallet/newsrow/招待アイコン等は流用せず、対応画像が無い
  スロットは内蔵アイコンで表示される。`compatIcons` 許可時のみ
  欠けたスロットを互換候補で埋める）。nav アイコンは余白を切り取って
  正方形・占有率約85%へ正規化され、バッジ画像は円盤部分だけ
  切り出される。ライト（標準）は基本着せ替えZIPではなく
  APK内蔵リソース由来の再構成パッケージ（生成PNG・一部色は推定）。
- テーマ画像の制限: PNGのみ（SVG不可、マジックバイトとIHDR寸法で検証）。
  1枚2MB・合計8MBまで、寸法は各辺4096px・合計16Mピクセルまで。
  テーマZIPは5MB・512ファイルまで。
- Markdown 描画は host 側の安全なサブセット（見出し/太字/斜体/打消し/
  コード/リスト/引用/http(s)リンク）。生 HTML はエスケープされる。

### debug / liff / customTab API（v0.7.0）

```js
// 生thriftデータ（debug.raw）。target.kind:
// message{chatMid,messageId,square?} / user{mid} / profile /
// chat|group{chatMid} / square{squareMid} / squareChat{squareChatMid}
// 戻り値は linejs-types 形構造体。Int64は {$int64:"..."}、binaryは
// {$binary:{length,hex,base64}}、chunksは [{$chunk:{length}}]
// （E2EE鍵材料・暗号文を含むため長さのみ。トークン類はマスク）。
const raw = await lineext.debug.getRaw({ kind: "message", chatMid, messageId });

// ログ購読（debug.logs）。秘密情報はマスク済みだが本文・midを含む。
lineext.on("log.entry", (entry) => { /* {ts,level,source,message,detail?} */ });
const logs = await lineext.debug.getLogs(200);

// LIFFトークン（liff.token）。manifest宣言の範囲内のみ。
// 実行時に承認ダイアログ（拡張名/liffId/スコープ/文脈/渡す情報/
// 実行形態）が出る。「次回から確認しない」は設定>ログで取り消し可。
// CONSENT_REQUIRED 時は同意ページを開くか確認し、エラーで返る
// （同意後に再要求）。トークンはログ・永続化しない。
const token = await lineext.liff.requestToken({
  liffId: "mock-liff-1",              // 省略可（宣言が1件のとき）
  scopes: ["profile", "openid"],      // 宣言の部分集合
  context: { chatMid },               // or { squareChatMid }
  includeContextToken: false,         // trueでのみ生文字列も渡す
});
// token: {liffId, accessToken, idToken?(openid時のみ), scopes,
//   context: {type:"utou|group|room|squareChat|external|none",
//     viewType, userId, utouId?, groupId?, roomId?, squareChatId?,
//     chatMid?, squareChatMid?, liffId},  // getContext()相当JSON
//   contextToken?(要求時のみ), endpointUrl, appName, channelId}
// featureToken は渡さない。

// LIFFページ表示（liff.token）。本体側オーバーレイで表示する。
// パネル内iframeに実LIFFページを入れ子表示してはいけない:
// パネルはsandbox（allow-scripts allow-forms、allow-same-origin
// なし）で、入れ子ページが不透明オリジンを継承し、
// localStorage/sessionStorage/cookieアクセスがSecurityErrorに
// なってページJSが死ぬ（v0.9.10 liff-sampleの実機バグ）。
// 本体オーバーレイのiframeはallow-same-origin付きで、拡張版は
// window._liffブリッジ注入（MAIN world・document_start、
// navigator.userAgentに「 Line/26.20.0 LIFF」付与。isInClientは
// UA判定で、通常Chrome UAではhashにtokenがあってもfalse）+
// フレーミングヘッダ除去も行う。hashにはaccess/context/id/
// feature_token全て付く（feature_tokenが無いとブリッジAPIが
// 例外になり初回initも失敗し得る）。contextはトーク内=chat、
// オープンチャット内=squareChat、それ以外=none。ブックマーク
// レット版はブリッジ注入不可のため外部ブラウザへフォール
// バック明示、通常ウェブ版はiframe表示するがisInClient=false
// で一部アプリはログイン画面で止まる旨を表示する。
// 承認はrequestTokenと同じくidごと。トークンは拡張に渡らない。
const opened = await lineext.liff.open({
  liffId: "1656508316-k7jNojXm",      // 省略可（宣言が1件のとき）
  scopes: ["profile", "openid"],
  context: { chatMid },               // or { squareChatMid }
});
// opened: {liffId, opened: true}

// LIFF認証付きAPI呼び出しは、requestTokenで取得したaccessTokenを
// 拡張側で保持し（context毎・期限内再利用）、network.fetch
// （networkスコープ+networkHosts宣言）で認証ヘッダを付けて呼ぶ。
// redirect:"error"でリダイレクト先へトークンを運ばないこと。
const { accessToken } = await lineext.liff.requestToken({
  liffId: "1656508316-k7jNojXm",
  scopes: ["profile"],
  context: { chatMid },
});
const res = await lineext.network.fetch("https://w.line.me/poll/ajax/...", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "X-Liff-Token": `Bearer ${accessToken}`,
  },
  body: "{}",
  redirect: "error",
});
// res: {status, ok, headers, bodyText}
```

## 5. 同梱拡張

ソースは `extensions-src/<id>/`、zip は `npm run build:extensions` で
`extensions-dist/<id>-<version>.lineext.zip` に出力。アプリ内では
設定 > 拡張機能 > 同梱拡張 から同じ承認フローでインストールできる。

| K2ge3Air機能 | 同梱拡張 | 必要スコープ | 備考 |
| --- | --- | --- | --- |
| iPad版ログイン | 本体設定（device IOSIPAD）で対応済み | - | 済 |
| 既読ユーザーの表示 | `read-users`（panel） | talk.events, talk.read, square.events, square.read, friends.read, storage, ui.button, ui.panel | グループ・オープンチャット両対応。既読イベントを記録。インストール前の既読は人数（readCount）のみで誰かは分からない |
| 既読を隠す（返信時に送信・特定ユーザー例外） | `hide-read`（Worker） | talk.hook.read, talk.write, talk.events, talk.read, profile.read, storage | 例外midは設定。自分の送信を検知して flush |
| 送信取り消し無効化（[取消済]表示） | `unsend-keep`（Worker） | ui.render | 本体DBが取消済み本文を保持し renderMessage に渡す。拡張未稼働中の受信・取消分もDBに残っていれば表示可 |
| 着せ替え管理 | `theme`（panel） | ui.theme, ui.themeImages, storage, ui.panel, ui.toast, network | 拡張着せ替えデータへの操作: 色プリセット、公式テーマZIP、LINE STORE商品URLからのダウンロード適用、アイコンZIP、フォント（選択・プレビュー・適用・解除）。ランダム適用・互換アイコン許可設定あり。ライト（標準）／ダーク（ブラック）は変更不可 |
| 広告等削除 | 対象外 | - | 本体に広告・おすすめ欄・音声入力ボタンが存在しない（2026-12-20 ユーザー指示） |
| 表示名変更 | `display-name`（panel） | ui.render, storage, friends.read, ui.button, ui.panel, ui.toast | ローカルのみ |
| タブ管理 | `tab-manager`（Worker） | ui.tabs | 設定タブは隠せない |
| 操作確認（送信時人数条件） | `send-confirm`（Worker） | talk.hook.send, ui.confirm | 送信のみ。通話確認は通話自体が無いため対象外 |
| スタンプをgifコピー | `sticker-gif`（Worker） | ui.button, clipboard.write, talk.read, ui.toast | APNGを自前でGIF変換（フレーム合成+減色+LZW）。clipboard の image/gif 書込み可否はブラウザ依存で、失敗時はPNGコピーにフォールバックして通知 |
| Markdown有効化 | `markdown`（Worker） | ui.render | 描画は host 側サブセット |
| midコピー / mid入力 | `mid-tools`（panel） | ui.button, ui.panel, clipboard.write, ui.toast, ui.profilePopup | mid入力で本体のプロフィールポップアップ表示（友だちでないユーザー・メンバー・Bot含む） |
| 生thriftデータ表示 | `raw-thrift`（panel） | ui.button, ui.panel, debug.raw, clipboard.write, ui.toast | 全locationの追加メニューから起動。JSONツリー・検索・コピー・DL、binary hex/base64切替 |
| LIFFトークン サンプル | `liff-sample`（panel） | ui.panel, ui.customTab, liff.token, ui.toast | カスタムタブ実演込み。liffId指定可（既定1656508316-k7jNojXm、`"*"`宣言でidごと実行時承認）、実ページは本体オーバーレイ表示（lineext.liff.open） |
| 予約送信（ローカルタイマー） | `scheduled-send`（panel） | talk.read, talk.write, square.read, square.write, storage, ui.button, ui.panel, ui.toast | 宛先（トーク／オープンチャット）・本文・日時を指定して予約。アプリ起動中のみ送信し、閉じている間に過ぎた分は「期限超過」として表示して自動送信しない（今すぐ送信／破棄をユーザーが選ぶ）。送信中状態を送信前に永続化して二重送信を防ぎ、失敗時は理由を残して再送可。トーク／オープンチャットのメニュー「予約送信」から宛先プリセットで開ける |

## 6. スマホUI

- 折りたたみ式レイアウト（≤760px）: 下部タブバー + 一覧の単ペイン表示。
  トークルームを開くと一覧とタブバーを折りたたんで全幅表示し、
  戻るボタンまたは左端からの右スワイプで展開に戻る。オープンチャット・ノートも同様。
- 設定画面はセクションを横スクロールチップ化し、拡張管理画面の各セクションは
  折りたたみ（details）式。
- 拡張 panel はスマホではボトムシート（全幅・最大88dvh・閉じるボタン付き）、
  デスクトップでは右下カード。非表示中も iframe は保持される。
- タップ対象は原則44px以上、入力欄は16px（iOSの自動ズーム回避）、
  `viewport-fit=cover` + safe-area inset、visualViewport による
  ソフトウェアキーボード追従（シェル高さを `--app-height` で調整）。
- 拡張の独自ボタン・メニュー項目も同じタップ対象サイズで描画される。

## 7. 制限・未検証

- 実サーバー・実アカウントでは未検証（開発は legy-mock-proxy と
  MockBackend のみ）。`message.read` / `member.joined|left` の
  operation param 対応付けは best-effort。
- オープンチャット / note の mock が未完成な環境では MockBackend で代替確認する。
- clipboard image/gif はブラウザ依存（Chrome は `Type image/gif not
  supported on write` で拒否。jpeg/webp も同様のため、host は gif 以外を
  canvas で PNG 化して書く。gif はそのまま試行し、失敗は呼び出し側へ返す）。
- panel 内の相対参照は script/css のインライン化のみ。画像等の asset は
  `lineext.assets.getDataUrl` で取得して使う。
- 拡張の自動更新は組み込み（同梱）拡張のみ: 同梱版のversionが新しく
  scopeが増えていない場合に、アプリ更新に合わせて自動更新される
  （scopeが増える場合は再承認が必要で自動更新しない）。
  外部からインストールした拡張（zip手動インストール）は自動更新
  されない。署名検証・ストア配布は無い。
