# linejs-app

LINE Chrome拡張UIのPreact再実装。バックエンドはlinejs。
最終形は `legy-jp.line-apps.com` のHTMLエラーページ（`/sn`等）上で
ブックマークレットから起動し、同一オリジンでlinejs通信する（CORS対策）。
Chrome拡張版も同じUI/adapterを共通化する。

計画・決定事項: `~/workspace/line-chrome-ext-analysis/PLAN.md`

## 構成

- `src/ui/`, `src/app.tsx` — Preact UI（タブ `/friends` `/chats` `/squares` `/addFriend` × トークルーム、設定6タブ+接続設定、ノート `/notes/:kind/:chatMid`）
- `src/backend/types.ts` — LineBackend adapter契約（DTO+イベント）
- `src/backend/linejs/` — LinejsBackend（linejs browser build化、Node依存shim、E2EEはlinejs担当）
- `src/backend/mock.ts` — MockBackend（UI開発・表示確認用）
- `src/bookmarklet-entry.ts`, `bookmarklet/` — ブックマークレットloader（scriptタグ生成・base64url data形式）
- `site/`, `docs/`, `scripts/build-pages.mjs` — GitHub Pages配信（`https://piloking.github.io/linejs-app/` 想定、mainの`docs/`）
- `extension/`, `scripts/build-extension.mjs` — MV3拡張版
- `public/i18n/` — 公式拡張の言語パック12言語（流用、ja/en組込・他lazy load）

## Square / ノート（linejs-app独自追加）

公式Chrome拡張にはSquareもノートも無い。以下はlinejs-app独自の追加。

- Square: タブ `#/squares` → Square一覧 → SquareChat一覧 →
  トークルーム（履歴・テキスト送信・既読・リアクション・送信取消・
  スタンプ。既存TalkRoomを再利用し、SquareChatのメンバー名で送信者表示）。
  adapterは既存の `listSquares` / `listSquareChats` / `listSquareMembers` /
  `listSquareMessages` / `sendSquareText` を使い、汎用の
  `sendText` / `markRead` / `react` / `unsend` はsquareChatMid
  （m/t始まり）でSquare分岐する。
- ノート: グループトークルームとSquareChatのヘッダ「📝 ノート」から
  `#/notes/group/:chatMid` / `#/notes/square/:squareChatMid` へ。
  一覧→閲覧→作成/編集/削除（自分のノートのみ）、コメント、いいね。
  adapter契約は `listNotes(scope)` / `getNote` / `createNote` /
  `updateNote` / `deleteNote` / `listNoteComments` / `createNoteComment` /
  `likeNote` / `unlikeNote`（scope = `{kind:"group"|"square", chatMid}`、
  DTOは `NoteDto` / `NoteCommentDto`）。
- LinejsBackendのノート実装（`src/backend/linejs/note.ts`）: linejs本体の
  voom helperはClient前提でBaseClientでは直接使えないため、同じ方式を
  adapter内で実装。`base.channel.issueChannelToken({channelId})` で
  token取得（NOTE=1655599932 / SQUARE_NOTE=1657618623、キャッシュ）、
  `X-Line-ChannelToken` ヘッダ、prefix グループ=`/ext/note/nt`・
  Square=`/sn`、endpoint `{prefix}/api/v57/post/{list,get,create,update,delete}.json`、
  `comment/{getList,create}.json`、`like/{create,cancel}.json`。
  listは `?chatMid=`、get/comment listは `?postId=`、createはPOST
  `{chatMid,title,body}`、updateは `{postId,title,body}`、deleteは
  `{postId}`、comment createは `{postId,text}`、like系は `{postId}`。
  応答は `{code,message,result:{posts|post|comments}}`。
- ノートの接続先hostは設定endpointに追従する（既定）。legy-mock-proxy
  （`http://127.0.0.1:PORT`）でも、proxy経由のlegy-jpホストでも同じ経路で
  通る。実サーバーでは `gw.line.naver.jp` が正のはずだが、**実サーバー・
  実アカウントでは未検証**（開発では一切接続していない）。応答DTOの
  フィールド名も契約形を正としつつ別名を許容する緩い正規化にしてある。

linejsは隣のcheckout `../linejs` を読むだけ（変更しない）。
mock serverは別プロジェクト `~/workspace/legy-mock-proxy/`
（全mockプリセット plain HTTP `http://127.0.0.1:8917`）。本リポジトリには内包しない。

## 起動

```sh
npm install
npm run dev            # 開発サーバー（?backend=mock でMockBackend強制）
npm run build          # 型チェック + dist/
npm run build:bookmarklet   # dist-bookmarklet/linejs-app-<version>.js（単体IIFE）
npm run build:pages         # 上記 + docs/ へPagesサイト（index/loader/bundle）出力
npm run build:extension     # dist-extension/（manifest検証付き）
npm run build:extensions    # extensions-dist/*.lineext.zip（同梱拡張）
npm run build:crx           # releases/linejs-app-<version>.crx（CRX3、自前実装・依存なし）
npm test               # 単体テスト（legy-mock無しでも通る）
```

### 表示確認（legy-mock-proxy使用）

```sh
cd ~/workspace/legy-mock-proxy && npm start   # http://127.0.0.1:8917
cd ~/workspace/linejs-app && npm run build:bookmarklet
node scripts/qa-display.mjs                   # /sn に注入してQRログイン〜送信〜設定まで確認
LEGY_MOCK_URL=http://127.0.0.1:8917 npm run test:integration
```

手動確認: `http://127.0.0.1:8917/sn` を開き、接続設定で
endpoint=`http://127.0.0.1:8917`、legyMode=`never` にしてから
ブックマークレット（`bookmarklet/loader.txt`、bundle URL要差し替え）を実行。
QRログインはモックが自動承認する（PIN 123456）。
emailログインは `mock@example.invalid` / `mock-password`。

### ブックマークレット配信（GitHub Pages想定）

詳細は `bookmarklet/README.md`。要点:

- loaderはscriptタグ生成方式（classic script、no-cors）なので
  **配信側にCORSヘッダは不要**。HTTPS必須、起動ページにCSPが無いことが前提、
  SRIはCORS無しでは使えない。主出力はbase64url data形式
  （平文版は `make-loader.mjs --plain`、副次形式）。
- 配信は `https://piloking.github.io/linejs-app/linejs-app-<version>.js`
  を想定。方式はmainブランチ `docs/` へのビルド出力
  （`npm run build:pages`）+ Pages source `main` / `/docs`。
  Actionsを使わないのは、ビルドに隣のprivate linejs checkoutが要り
  既定 `GITHUB_TOKEN` では読めないため。
- **Pages有効化済み**（2026-12-20、repo public化と同時）。
  配信ページ https://piloking.github.io/linejs-app/ 、
  bundle・loader.txt とも200確認済み（bundleはdocs/のファイルと
  SHA-256一致）。source設定は Settings → Pages →
  Deploy from a branch、Branch: main / /docs。
- Pagesは通常 `Access-Control-Allow-Origin: *` を返すが、
  scriptタグ方式なので依存しない。

### Chrome拡張版

`npm run build:extension` 後、`dist-extension/` を
chrome://extensions の「パッケージ化されていない拡張機能を読み込む」で読む。

CRX形式でも配布する: `releases/linejs-app-<version>.crx`
（GitHub Releaseのアセットにも添付）。拡張機能IDは
`fhfgppnobeaaphipihfaaibnhhijcnpf`（署名鍵から導出。鍵は
`~/.config/piloking/linejs-app-crx-key.pem` に0600で保管し、
repoには入れない。今後の更新も同じ鍵を使う）。
生成は `npm run build:crx`（`scripts/build-crx.mjs`、CRX3を
Node標準のみで自前実装、追加依存なし）。

CRXのインストール: Chromeはストア外CRXの通常インストールを
制限しているため、`chrome://extensions` でデベロッパーモードを
有効にしてCRXファイルをドラッグ＆ドロップする（環境によっては
ポリシーでブロックされる。その場合は `dist-extension/` の
パッケージ化されていない読み込みを使う）。

## 設定項目（接続設定）

| 設定 | 既定 | 備考 |
| --- | --- | --- |
| launchHost | legy-jp.line-apps.com | ブックマークレット起動ホスト |
| endpoint | （空=launchHost追従） | `http://127.0.0.1:8917` 形式でlegy-mock指定可 |
| legyMode | auto | auto/always/never |
| legyEndpoint | https://gf.line.naver.jp/enc | |
| device | IOSIPAD | IOSIPAD/DESKTOPWIN/DESKTOPMAC/ANDROIDSECONDARY（CHROMEOSログインはしない） |
| loginV3 | follow | follow/on/off |
| obsMode | disabled | disabled/proxy/direct |
| obsProxyUrl | （空） | 自分で建てたproxyのみ。認証headerがproxy運営者に見える |
| backendKind | linejs | linejs/mock |

## 既知の制限

- OBSは既定無効（諦める）。独自proxy設定時のみ有効。共有proxyは既定にしない。
- スタンプはimgタグ直接読み込み。所有スタンプ一覧APIは未接続（サンプル8件）。
- 実アカウント未検証。全RPCはlegy-mock-proxy相手の確認のみ。
- `legy-jp.line-apps.com/enc` がLEGY暗号化POSTを受理するかは未確定
  （有効tokenなしではgf/encと同一の404）。ホストは設定で変更可能。
- push listenはfetch streaming依存。Safari等では再接続ループの可能性
  （polling fallback未実装）。
- 友だち追加の実検索、メディアアップロードUI、画像ビューアは未実装。
- Square / ノートは実サーバー未検証（上記）。Square履歴は
  `fetchSquareChatEvents` のBACKWARD走査で、実サーバーでの
  ページング挙動も未確認。
- LTSM sandboxはしない。E2EEはlinejsバックエンド担当。
- ブックマークレットbundleはGitHub Pagesで配信中
  （https://piloking.github.io/linejs-app/ 、200確認済み）。

## 拡張機能（lineext）

zip形式（`.lineext.zip`）の拡張を 設定 > 拡張機能 からインストールできる。
拡張は sandbox iframe（`ui.panel` あり）または Worker（なし）で動作し、
承認したスコープの範囲でのみ host API 経由でLINE操作ができる
（token・E2EE鍵にはアクセス不可）。データ型は可能な限り
`@evex-dev/linejs-types` の形（Message/SquareMessage/Profile/Contact等）。

K2ge3Air機能は同梱拡張として `extensions-src/` に実装
（既読ユーザー表示 / 既読を隠す / 送信取り消し無効化 / 表示名変更 /
タブ管理 / 送信操作確認 / Markdown / midコピー・検索 /
スタンプgifコピー / 着せ替えローカルテーマ）。
広告削除・通話確認は本体に該当機能が無いため対象外。
仕様詳細: `docs/EXTENSIONS.md`。

スマホUI: ≤760pxで折りたたみ式レイアウト（下部タブバー、一覧⇔トークルーム
全幅切替、左端スワイプで戻る、拡張panelはボトムシート、safe-area /
ソフトウェアキーボード追従）。
