# linejs-app

LINE Chrome拡張UIのPreact再実装。バックエンドはlinejs。
最終形は `legy-jp.line-apps.com` のHTMLエラーページ（`/sn`等）上で
ブックマークレットから起動し、同一オリジンでlinejs通信する（CORS対策）。
Chrome拡張版も同じUI/adapterを共通化する。

計画・決定事項: `~/workspace/line-chrome-ext-analysis/PLAN.md`

## 構成

- `src/ui/`, `src/app.tsx` — Preact UI（タブ `/friends` `/chats` `/squares` `/addFriend` × トークルーム、設定6タブ+接続設定、ノート `/notes/group/:chatMid`・`/notes/square/:squareMid/:squareChatMid`）
- `src/backend/types.ts` — LineBackend adapter契約（DTO+イベント）
- `src/backend/linejs/` — LinejsBackend（ブラウザ標準化linejs、E2EEはlinejs担当）
- `vendor/linejs/` — ブラウザ標準化linejsのvendoring（下記）
- `src/backend/mock.ts` — MockBackend（UI開発・表示確認用）
- `src/bookmarklet-entry.ts`, `bookmarklet/` — ブックマークレットloader（scriptタグ生成・通常のjavascript:形式）
- `site/`, `docs/`, `scripts/build-pages.mjs` — GitHub Pages配信（`https://piloking.github.io/linejs-app/` 想定、mainの`docs/`）
- `extension/`, `scripts/build-extension.mjs` — MV3拡張版
- `public/i18n/` — 公式拡張の言語パック12言語（流用、ja/en組込・他lazy load）

## オープンチャット / ノート（linejs-app独自追加）

公式Chrome拡張にはオープンチャットもノートも無い。以下はlinejs-app独自の追加。

- オープンチャット: タブ `#/squares` → オープンチャット一覧 → オープンチャットのチャット一覧 →
  トークルーム（履歴・テキスト送信・既読・リアクション・送信取消・
  スタンプ。既存TalkRoomを再利用し、オープンチャットのチャットのメンバー名で送信者表示）。
  adapterは既存の `listSquares` / `listSquareChats` / `listSquareMembers` /
  `listSquareMessages` / `sendSquareText` を使い、汎用の
  `sendText` / `markRead` / `react` / `unsend` はsquareChatMid
  （m/t始まり）でオープンチャット分岐する。
- ノート: グループトークルームとオープンチャットのチャットのヘッダ「📝 ノート」から
  `#/notes/group/:chatMid` / `#/notes/square/:squareMid/:squareChatMid` へ。
  オープンチャットノートはSquare本体（squareMid、`s…`）単位で、同一Square内の
  全チャットで同じ一覧になる（squareChatMidは戻り先コンテキストのみ）。
  squareMidが取れないチャットではノート導線を出さない。
  一覧→閲覧→作成/編集/削除（自分のノートのみ）、コメント、いいね。
  adapter契約は `listNotes(scope)` / `getNote` / `createNote` /
  `updateNote` / `deleteNote` / `createNoteComment` /
  `likeNote` / `unlikeNote`（scope = `{kind:"group",chatMid}` |
  `{kind:"square",chatMid,squareMid}`、
  DTOは `NoteDto` / `NoteCommentDto`）。コメントは `NoteDto.comments`
  に埋め込まれて返り、コメント一覧取得APIは呼ばない。ノートの
  mediaは取得・表示せず、`NoteDto.hasMedia` のみ（本文が空の
  ノートは一覧・詳細で「（メディア）」/「（本文なし）」表示）。
- ノートAPIはlinejs側（`base.timeline` の
  `listGroupNotes` / `getGroupNote` / `createGroupNote` /
  `updateGroupNote` / `deleteGroupNote` /
  `createGroupNoteComment` / `likeGroupNote` / `unlikeGroupNote` と
  オープンチャット版 `listSquareNotes` 等。将来linejs本体へPRできる形で
  browser-standardブランチに置いた）。app側
  `src/backend/linejs/note.ts` はNoteDto（本文text・埋め込み
  コメント・hasMedia）への薄い
  アダプタのみで、エンドポイント・ヘッダ・body形は持たない。
  方針: APIは常にlinejs側に置く（fetch.tsのURL組み立て・dto.ts・
  square-sync.tsはapp固有のため移さない）。
- グループノートのwire形式はvyline形式が正と実測で確定
  （2026-12-21、実サーバー単発検証）: HOMEチャンネル
  `1341209850` の `channelAccessToken`（`issueChannelToken`、
  失敗時は `approveChannelAndIssueChannelToken` フォールバック、
  401時は再発行して1回再試行）+ `homeId` +
  `sourceType=GROUPHOME`（いいね/コメントは `GROUPHOME_END`）+
  `/ext/note/nt/api/v57/{post,comment,like}/...json` +
  `postInfo`/`contents` body + Timelineヘッダ一式 + 応答
  `{code,message,result}` の `{post:{postInfo,contents}}` 入れ子。
  一覧は実サーバーで code 0 成功、旧形式（NOTE `1655599932` +
  token + `chatMid`）は code 401 で失敗を確認。作成/編集/削除/
  いいね/コメントは同じ形式に揃えたが、実サーバーでは一覧以外
  未検証。author/いいね数/コメント数のフィールド名も未検証
  （緩い正規化で複数表記を許容）。
- ノートにタイトル概念は無い（2026-12-21廃止）: DTO・UIとも
  本文textのみ（+埋め込みコメントとhasMedia）。一覧は本文の
  先頭行を見出し表示する。オープンチャットノートもtitle/bodyは無く
  textのみ。
- オープンチャットノートはAPK調査（`line-apk-census/SQUARE-NOTE.md`）で
  グループノートと同一Note APIのhomeIdルーティングと確定:
  `/sn` + SQUARE_NOTE `1657618623` + `homeId`=squareMid（`s…`）+
  `sourceType=SQUARE_POST_LIST` 等、linejs側
  `listSquareNotes({homeId})` / `createSquareNote({homeId,text})` 等の
  形式に追随した。コメント/いいねの`actorId`は自squareMemberMidが
  分かる場合のみ送る。**実サーバー未検証**（一覧1本の実証が先）。
- ノートの接続先hostは設定endpointに追従する（既定
  legy-jp。legy-mock-proxy相手でも同じ経路）。

linejsは `vendor/linejs/` にvendoringしたブラウザ標準化版を使う
（piloking/linejs `browser-standard` ブランチ、commitは
`vendor/linejs/VENDOR.json` に固定。更新は隣のcheckoutを
browser-standardにして `npm run vendor:linejs`）。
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
node scripts/qa-ui-structure.mjs              # 全画面×3viewport横溢れ+GNB/プロフィール/メディア+legy-mock遷移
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
  SRIはCORS無しでは使えない。出力は通常の `javascript:` 形式
  （読めるJSコードそのまま。2026-12-20にbase64url形式から戻した）。
- 配信は固定名の最新bundle
  `https://piloking.github.io/linejs-app/linejs-app.js` が既定
  （v0.8.5〜）。登録済みブックマークレットは再登録なしで常に
  最新版が入る（loaderがクリックごとにキャッシュ回避クエリを
  付ける）。version付きbundle `linejs-app-<version>.js` も
  docs/に残し、配信ページで固定版（切り戻し・固定用）も選べる。
  旧version付き参照のブックマークレットもそのまま動く。
  方式はmainブランチ `docs/` へのビルド出力
  （`npm run build:pages`）+ Pages source `main` / `/docs`。
  Actionsを使わないのは従来の経緯（linejs vendoring後は
  checkout不要になったが、配信方式は維持している）。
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
（GitHub Releaseのアセットにも添付）。Pages配信ページにも
version付きCRXと、CRXの中身である拡張zip
（`linejs-app-extension-<version>.zip`、展開してunpacked読み込み用）
を置き、ダウンロードリンクと入れ方を書いている
（`npm run build:crx` がzipも生成し、`npm run build:pages` が
docs/へコピーする。古いversionのCRX/zip/bundleはdocs/に残す）。拡張機能IDは
`fhfgppnobeaaphipihfaaibnhhijcnpf`（署名鍵から導出。鍵は
`~/.config/piloking/linejs-app-crx-key.pem` に0600で保管し、
repoには入れない。今後の更新も同じ鍵を使う）。
生成は `npm run build:crx`（`scripts/build-crx.mjs`、CRX3を
Node標準のみで自前実装、追加依存なし）。

CRXのインストール（proof-missingについて）: 生成CRXは開発者署名
（sha256_with_rsa proof・crx_id・署名）を生成時に自己検証済みの
正常なCRX3だが、ChromeはChrome Web Storeの署名（publisher proof）が
無い.crxの直接インストールを仕様で拒否する。ドラッグ＆ドロップすると
`CRX_REQUIRED_PROOF_MISSING` になるのはファイル破損ではなくこの制限
（旧versionのCRXも同様で、壊れていたわけではない）。入れ方は次の通り。

- 通常（推奨）: zipを展開し、`chrome://extensions` で開発者モードを
  有効にして「パッケージ化されていない拡張機能を読み込む」。
  manifestの `key`（署名鍵の公開鍵）により拡張機能IDはCRX版と
  同一（`fhfgppnobeaaphipihfaaibnhhijcnpf`）になる。
- ポリシー配布: `ExtensionInstallForcelist` に
  `fhfgppnobeaaphipihfaaibnhhijcnpf;https://piloking.github.io/linejs-app/updates.xml`
  を設定するとCRXがインストールされ、updates.xml経由で自動更新される
  （manifestの `update_url` も同じURL）。
- Chromium系ブラウザではCRXのドラッグ＆ドロップが通る場合がある。

## 設定項目（接続設定）

| 設定 | 既定 | 備考 |
| --- | --- | --- |
| launchHost | legy-jp.line-apps.com | ブックマークレット起動ホスト |
| endpoint | （空=launchHost追従） | `http://127.0.0.1:8917` 形式でlegy-mock指定可 |
| legyMode | auto | auto/always/never |
| legyEndpoint | （空=RPCホストの/encに追従） | gf/encは廃止（下記v0.8.0）。明示指定は可能 |
| device | 拡張版DESKTOPWIN / ブックマークレット版IOSIPAD | IOSIPAD/DESKTOPWIN/DESKTOPMAC/ANDROIDSECONDARY（CHROMEOSログインはしない） |
| loginV3 | follow | follow/on/off |
| obsMode | 拡張版direct / ブックマークレット版disabled | disabled/proxy/direct（directは拡張版のみ） |
| obsProxyUrl | （空） | 自分で建てたproxyのみ。認証headerがproxy運営者に見える |
| backendKind | linejs | linejs/mock |

## 2026-12-20 追加（v0.2.0）

- **オープンチャット一覧は fetchMyEvents ベース**: 実サーバーで
  `getJoinedSquareChats()` が機能しない（ユーザー実測）ため、
  `getJoinedSquares` / `getJoinedSquareChats` は両方とも廃止し
  （fallbackも無し）、token無し `fetchMyEvents` のbootstrap drain
  （`NOTIFIED_CREATE_SQUARE_MEMBER` / `NOTIFIED_CREATE_SQUARE_CHAT_MEMBER`
  等を畳み込む。linejs本体の `Client.fetchJoinedSquareChats` も同じ方式）
  + syncToken永続化 + 3秒poll統合（`src/backend/linejs/square-sync.ts`）で
  参加中オープンチャット/オープンチャットのチャット一覧を再構成する。実サーバー単発検証
  （2026-12-20、IOSIPAD legacy-opaque）: fetchMyEvents成功32件
  （NOTIFIED_CREATE_SQUARE_MEMBER 13 / NOTIFIED_CREATE_SQUARE_CHAT_MEMBER
  19、syncTokenあり、continuationToken/subscriptionなし）。
  getJoinedSquareChatsはRequestError（既知）、getJoinedSquaresは
  成功13件。**イベントの全種別・payload詳細は未検証**。
- **Talk一覧ソート切替**: 未読順（既定、未読数降順→ピン留め→最終更新降順）/
  最終更新順 / 未読のみ。一覧画面で切替、localStorageに永続化。
  オープンチャット一覧は対象外。
- **仮想リスト**: メッセージ一覧・トークリスト・友だちリストは
  可視範囲+overscanのみDOM描画（高さ推定+ResizeObserver実測、
  prepend時のスクロール位置維持、最下部追従）。QA計測:
  チャット300件超でDOM行16、メッセージ3000件超でDOM項目31。
- **履歴遡り**: 上スクロールで自動追加読み込み（Talk:
  `getPreviousMessagesV2WithRequest`、オープンチャット:
  `fetchSquareChatEvents` BACKWARD）。重複排除・終端表示・
  失敗時リトライ付き。**実サーバーの取得可能範囲・件数制限は未検証**。
- **メンション/replacee**: `contentMetadata` の MENTION / REPLACE を
  linejs `getTextDecorations` と同じ意味論で解釈（E2EE復号後・オープンチャット含む）。
  自分宛メンション強調、タップで名前表示、LINE絵文字は画像置換。
  送信側は `@` 入力補完（メンバー候補）+ MENTION metadata生成。
- **Flex Message**: 既存ライブラリ `line-flex-message-preview`
  （npm、MIT、v0.2.0、runtime依存なし）を採用。比較: PamornT/flex2html
  （MIT、npm未登録、2024-04更新停止、未エスケープXSS既知）、flex-render
  （npm、MIT、v1.0.0）。採用理由は `<flex-message>` カスタム要素の
  shadow DOM隔離、送信者JSONをmarkup/CSSにそのまま書かない設計、
  アクションをイベント通知のみで辿らない点。`message` プロパティで渡し
  innerHTMLに送信者データを入れない。uriアクションはhttp/httpsのみ
  新規タブ（noopener/noreferrer）、message/postback等は送信しない。
  描画不可時はaltText表示。悪意あるflex（script/onerror/javascript: URI）
  が実行されないことをQA・テストで確認。
- **スタンプ/絵文字拡充**: パッケージ単位タブ、最近使った、お気に入り、
  パッケージID指定追加。所有パッケージはshop service
  （`getOwnedProductSummaries` + `getProductByVersion`、`/TSHOP4`）で
  best-effort取得し、失敗時は空一覧+上記手段にフォールバック。
  実サーバー検証済み（2026-12-20）: shopIdは `stickershop`
  （絵文字は `sticonshop`。`sticker` はRequestError）、offset刻み1000、
  locale={language: 2文字, country: regionCode}、応答
  {productList, offset, totalSize}、要素{id, validUntil}。
  linejs側は数値キー形で返るため両形パース（v0.8.0で修正）。Unicode絵文字はカテゴリ・検索・最近使った。
  LINE絵文字（sticon）は `(emoji)` プレースホルダ+REPLACE metadataで送信。
  画像は従来通りimgタグ直接読み込み（referrerpolicy=no-referrer）。
- **公式UI資産の流用**（出所: 抽出済み公式LINE Chrome拡張
  `~/workspace/line-chrome-ext-analysis/ext/`）:
  - アイコンSVG: バンドル `static/js/main.js` 内laiconアイコンセットから
    パスデータ抽出（友だち=LarUsers、トーク=LarChat、オープンチャット=LabsLineOpenchat、
    友だち追加=LarUserPlus、設定=LarGear、ノート=LarNote、絵文字=LarSmile、
    送信=LarPaperPlane、検索=LarSearch、ピン=LarPin、戻る=LarChevronLeft、
    メニュー=LarEllipsisHorizontal、閉じる=LarTimes、鍵=LarLock、
    ハート=LarHeart、コメント=LarChatLines）。`src/ui/icons.tsx` に
    currentColor化して収録（テーマ・ダーク追従）。
  - `static/media/` のSVG: icon_select_sticker（スタンプ）、icon_mute、
    icon_verified_badge、icon_qr_line / icon_qr_refresh（ログイン）、
    icon_media_default（空状態）、icon_error_chatlist_item（エラー・E2EE警告）、
    icon_send_file、icon_capture、icon_reaction_more、icon_logo（ログイン）、
    icon_line、add_profile / group_profile、icon_chat_ellipsis_plus、
    icon_new_chatlist_item、icon_pin（バッジ用）。
  - デザイントークン: `static/css/main.0e756bd5.css` から色・角丸・
    フォントスタックの値を参照（text #1f1f1f、muted #949494、
    border #dfdfdf、green #06c755/#07b53b、自分バブル #c3f69d、
    danger #ff3a44、radius 5px）。CSS丸ごと複製はしていない。
  - 流用しなかったもの: notification.wav（通知音は現状の通知UIに
    音を付ける仕様が無く、自動再生制約もあるため見送り）、
    icon_button_1001〜1006.png（リアクション用PNG、現行リアクションUIは
    絵文字表示で代替）、textarea-ex-webfont.woff2（絵文字フォント、
    サイズ増に見合わない）、line_logo_*_on/off.png（SVGロゴで代替）、
    icon_1001〜1006_32x32.svg（用途不明の汎用アイコン）、
    animation/effect/gif/video等の未使用機能系アイコン。
  - バンドル影響: bookmarklet bundle 1,888KB（gzip 478KB）。
    アイコン収録（icons.tsx約25KB）+ Flexライブラリが主な増加分。

## 2026-12-20 追加（v0.3.0）

公式LINE Chrome拡張UI構造の静的抽出
（`~/workspace/line-chrome-ext-analysis/UI-STRUCTURE.md`: CSS Modules
127モジュール/678クラス、画面別DOM階層、デザイントークン実測値）に
基づき、UIを公式の構造・見た目へ寄せた。minor bumpの理由は
画面構造・部品の追加（プロフィールモーダル、メディアビューア、
GNB、新着ジャンプ等）で、互換を壊す変更は無いため。

- **デザイントークン**: 公式実測値（文字 `#1f1f1f`、罫線
  `#dfdfdf`/`#efefef`/`#c8c8c8`、補助文字 `#949494`/`#777`、
  グリーン `#07b53b`/`#06c755`、自分側吹き出し `#c3f69d`、
  リンク `#4270ed`、角丸 5px/17.5px/50%、フォント12〜14px
  （`--size: 13px` / `--message-font-size: 14px`）、公式フォント
  スタック）をCSS変数に反映。ライト既定が公式寄せ、ダークテーマと
  着せ替え拡張（CSS変数上書き）は従来通り両立する。
- **GNB風左端ナビ**（デスクトップ）: `nav.gnb > ul.nav-list /
  ul.nav-bottom-list`、アイコンのみの64pxレール、hover/focusで
  tooltip（`data-tooltip`）、未読バッジ、下部に設定+自分の
  プロフィール。スマホ（≤760px）は現行の下部タブバー（ラベル表示）
  を維持する。
- **トーク/友だち/オープンチャット一覧**: 公式 `chatlistItem` /
  `friendlistItem` 様式（thumbnail + info + title_box/name_box +
  description + date + 未読バッジ）。ピン留め、メンバー数、
  通知オフ（グループは `Chat.notificationDisabled` を
  `ChatDto.muted` に反映）、メンション表示（最終メッセージの
  自分宛メンション）、お気に入り表示を追加。友だち行クリックは
  公式同様プロフィールモーダルを開き、トークは行内ボタン/モーダル
  内アクションから開く。お気に入りは端末内localStorageのみで
  サーバー同期はしない（モーダル内に明記）。
- **トークルーム**: `chatroomHeader` 様式（名前+メンバー数ボタンで
  メンバー一覧/プロフィール、アラーム、その他メニュー、ノート）、
  メッセージ行（プロフィール画像/名前ボタン→プロフィール、
  吹き出し、`meta` の read_count/send_time）、入力欄
  （textarea_wrap + action_group + 送信ピル）。アラーム切替は
  サーバーAPI未確認のため端末内表示のみで、その旨を通知表示する。
  新着ジャンプ/スクロールダウンボタン（`button_new_message` /
  `button_scroll_down` 様式、新着件数付き）を追加。
- **プロフィールモーダル**: `profileModal` 様式
  （background_area / info_area / name_box / description_box /
  action_area / bottom_box、お気に入りボタン）。DTOで取れる範囲
  （名前・ステータス・画像・mid・友だち状態）のみ表示し、
  カバー画像・地域・誕生日等は表示しない。
- **メディアビューア**: `mediaViewPopup` 様式（前後移動、件数、
  送信者/日時情報、ギャラリー帯、キーボード←/→/Esc）。
  読み込み済みメッセージ内の画像/動画/音声/ファイル/スタンプが対象。
  OBS既定無効の制約は維持し、無効時はプレビュー表示のみで
  ダウンロードボタンを出さない。
- **共通骨格**: ポップアップを header/content/footer +
  `button_cancel`/`button_confirm`（キャンセル→確定の順）に統一
  （拡張インストール確認、拡張confirm、メンバー一覧、接続設定、
  ノート編集）。設定画面は `settingPopup` 様式
  （menu/menu_list/contents/setting_group）。
- **アクセシビリティ/属性**: aria-label/role（dialog/log/tablist等）
  を拡充し、メッセージ行に `data-message-id`/`data-mid`、一覧行・
  アバター・プロフィールに `data-mid` を付与。focus-visible表示追加。
- 独自機能（オープンチャット、ノート、拡張基盤・同梱拡張、スマホ折りたたみ、
  仮想リスト、ソート切替、スタンプ/絵文字、Flex、mention/replacee、
  履歴遡り、既読ユーザー等）は維持し、公式に無い画面も同じ
  トークン・部品様式に統一した。
- 見送り: フォルダタブ（フォルダ取得/設定API未確認）、
  トークルームお知らせ・招待バナー（データ源なし）、別ウィンドウ化
  （ブックマークレット形態と競合）、日時指定送信・通報
  （送信/通報API未確認）、VOOMタブ（実体未確認）、ファイル送信
  モーダル（OBS方針依存）。いずれもAPI/データが確認でき次第の候補。
- 検証: `npm test` 109 pass / 4 skip（統合はlegy-mock起動時4 pass）、
  typecheck、headless Chrome QA
  （`scripts/qa-ui-structure.mjs`: 全16画面×1280×800/390×844/
  360×800で横溢れなし、GNB/プロフィール/メディア/メンバー/
  スクロールダウン/ダーク、legy-mock QRログイン〜主要画面遷移・送信）、
  既存 `qa-features.mjs` / `qa-extensions.mjs` も全pass。
  bundle 1,920KB（gzip 486KB）。

## 2026-12-20 追加（v0.4.0）

minor bumpの理由はOBSメディア送受信と拡張版の直接通信という
機能追加のため。

- **OBSメディア送受信**: 添付ボタン・ドラッグ&ドロップ・貼り付けから
  画像/動画/音声/ファイルを送信（確認モーダル、進捗表示、キャンセル）。
  Talk/オープンチャット両対応。画像はインライン自動表示、動画/音声は
  タップで読み込み再生、メディアビューアでも再生・ダウンロード可能。
- **OBS E2EE**: Talk 1:1/グループはlinejsの `uploadMediaByE2EE` /
  `downloadMediaByE2EE` を使用。keyMaterialで暗号化した暗号文
  （+preview/hash sidecar）だけがOBSへ上がり、keyMaterialはE2EE
  メッセージのchunks内を流れる。平文はOBSに上がらない
  （legy-mock-proxy相手に暗号文保存・復号往復をQA確認）。
  オープンチャット/ルームは平文OBS（reqseq / 予約ID方式）。
- **Chrome拡張版はLEGY系も直接通信**: `host_permissions` で
  legy/legy-jp/legy-backup、gf（LEGY /enc）、gw（ノート系）、
  OBS、stickershop/profile CDNへCORSなしで直接fetchする。
  起動ホストとRPCエンドポイントが異なっても警告は出ない。
  既定は device=DESKTOPWIN（Token V3）+ legyMode=auto +
  legyEndpoint=gf/enc + obsMode=direct。カスタムendpoint/proxyは
  `optional_host_permissions` を設定保存時に
  `chrome.permissions.request` で許可取得する（既定では未許可）。
- **URIリンク処理**: メッセージ本文・Flexのuriアクションの
  http/httpsは新規タブ（noopener）、`line://` はLINE Android
  26.18.2のスキームルーター調査（line-apk-census/LINE-URI.md）に
  基づきアプリ内遷移へ変換する（nv/*タブ、ti/pトーク/友だち追加、
  ti/gは参加確認、ti/g2・square/join?ticket=はthriftのSquare
  データから生成するネイティブカバー画面（参加ボタン→参加
  ポップアップ、名前・アイコン（OBSアップロードは参加押下時）・
  CODEコード・APPROVAL回答、参加済みはSquareチャットへ）、
  square/main・home・
  note/post、square/createSquare?octid=はオープンチャット作成画面
  （octidは紹介IDとして引き継ぐがCreateSquareRequestに欄が無いため
  送信・記録しない）、group/posts・albums、moa、msg/text・shareは
  入力欄へ事前入力のみで自動送信しない、stickerは公式Webショップ）。
  対応画面が無いもの（VOOM・通話・カレンダー・livetalk・report等）は
  理由付きnoticeで無言失敗にしない。認証・承認・同意
  （au/*・allowCh・jpki・pnp、access.line.me等のhttps認証入口、
  lin.ee短縮URL）、決済は開かない。javascript:/data:等も開かない。
  貼り付け実行・QRでも同じ処理。LIFF画面内のline://遷移は拡張版
  ブリッジ（Navigation API/アンカー/form/window.openフック）で捕捉し
  同じリンク処理へ渡す（アプリ内遷移はオーバーレイを閉じて実行、
  noticeはLIFFを開いたまま理由表示）。Web/ブックマークレット版は
  クロスオリジンiframeへ注入できないためLIFF内遷移は捕捉不可。
  Flexの
  message/postbackは従来通り送信しない（送信者のFlexが自分として
  動作するのを防ぐため）。`line.me/R/*`・`/S/sticker/*`・`/ti/*`
  形式も正規化する。SquareChatのルーム名クリックでもカバーUI
  （参加ボタン無し、メンバー一覧・ノート・トークボタン）を出す。
  グループのルーム名クリックはグループカバー（背景画像があれば
  表示、無ければ既定グラデーション、円形アイコン＋名前編集、
  メンバー重なり＋人数、下部トーク/ノート/アルバム、右上
  星/設定/閉じる）を出す。
- **Talk受信fallback**: LEGY pusher（/PUSH）が届かない環境向けに
  /SYNC4ポーリングを追加（オープンチャットのfetchMyEvents fallbackと同様）。
- **ブックマークレット版は従来通り**: 同一オリジンRPC前提、
  obsMode既定disabled（自前proxyのみ）、device既定IOSIPAD、
  direct選択不可・CORS警告あり。
- **実サーバー未検証**: OBSの実仕様（大容量上限、encrypted access
  token要否、オープンチャット reqseqの実挙動）、legy-jp/enc受理、
  実Chromeでの拡張動作・ホスト権限プロンプト。

## 2026-12-20 追加（v0.5.0）

minor bumpの理由はLIFF内蔵表示という機能追加のため。

- **LIFF内蔵表示（Chrome拡張版）**: `line://app/<liffId>` /
  `https://liff.line.me/<liffId>` リンク（メッセージ/Flex内）から起動。
  ユーザー確認→`issueLiffView`（/LIFF1、linejs利用）で
  view.url/accessToken/idToken/contextToken/featureToken/scopesを取得
  →エンドポイントoriginとスコープを表示→確認後に表示。
  同意必須（CONSENT_REQUIRED）は自動同意せず、同意画面を開く導線を出す。
- **表示とブリッジ**: iframeへhashでトークンを渡しSDKをin-client認識させる。
  `window._liff` ブリッジ（`extension/liff-bridge.js`）は
  `chrome.scripting.registerContentScripts`（MAIN world）で
  エンドポイントoriginにだけ注入し、閉じたら解除。
  iframe埋め込みヘッダ（X-Frame-Options/CSP）は
  `declarativeNetRequestWithHostAccess` の動的ルールで
  自タブ＋そのoriginのsub_frameに限って除去し、閉じたら削除。
  ホスト権限は表示時にそのoriginだけ `chrome.permissions.request`。
  追加permissionsは `scripting` と
  `declarativeNetRequestWithHostAccess` のみ（上記用途限定）。
- **ブリッジAPI範囲**: closeWindow / openWindow（外部遷移は確認付き）/
  scanCode・scanCodeV2（getUserMedia+BarcodeDetector、カメラ権限は
  ブラウザ確認）に対応。calendar / iap / shareTargetPicker（ブリッジ分）/
  ショートカット等は明示エラー応答。featureToken不一致は拒否。
  fetch系API（getProfile/sendMessages等）はSDKがapi.line.meを直接叩く。
  ただし送信系fetch（message/v3/share・shareTargetPicker）はブリッジが
  捕捉してユーザー確認を挟み、拒否時は送信しない。
  トークンはログ・永続化しない。LIFF frameから本体token/E2EE鍵には触れない。
  複数LIFFは同時に1つ（新規起動で置換）。
- **ブックマークレット版**: 内蔵表示不可のため外部ブラウザモード
  （liff.line.meを新規タブ）へのフォールバックをダイアログで明示。
  トークン発行はしない。
- **実サーバー未検証**: 実liffIdでのissueLiffView・同意フロー・
  エンドポイント埋め込み可否・SDK実動作・api.line.meのCORS、
  実Chromeでの注入/DNR/権限プロンプト。legy-mock-proxyの
  issueLiffView mock＋テストLIFFページ相手にQA済み。

## 2026-12-20 追加（v0.6.0）

minor bumpの理由は、ブラウザ標準化linejsへの切替とOBS認証の
encrypted access token対応のため。

- **ブラウザ標準化linejs組み込み**: piloking/linejs
  `browser-standard` ブランチ（430f8c8）を `vendor/linejs/` に
  vendoring（base+types、commit固定、MIT LICENSE同梱）。
  thrift TBinary/TCompact・crypto（AES/MD5/SHA-1/SHA-256/HMAC/HKDF/
  AES-GCM/GCM-SIV/RSA/X25519）はlinejs内製、E2EEも内製cryptoへ移行済み。
  これによりlinejs-app側のNode依存shim（node-crypto/events/util/
  stream/empty/undici、Buffer global）を全削除し、`buffer` /
  `@noble/ciphers` / `@noble/hashes` 依存も削除した。
  bookmarklet bundleは 1,956,726 → 1,740,334 bytes
  （-216,392、gzip 424,878 bytes）。
  ビルドは隣のcheckout無しで再現可能になった。
- **OBS encrypted access token**: 公式クライアント同様、
  `acquireEncryptedAccessToken`（OBS_GENERAL、playback.obsは
  OBS_VIDEO＋`Cookie: la=`）で取得したトークンを `x-line-access`
  に載せ、通常トークンはOBSへ送らない。応答 `<ttl>\x1e<token>` を
  パースし、ttl−マージン（Android方式）で事前再発行、同時要求は
  1本化、再発行失敗時は旧キャッシュ、OBS 401時は再発行して1回
  リトライ（Chrome拡張方式）。channel token経路では付けない。
  永続化はしない（メモリのみ、ログアウト/transport変更で破棄。
  bearer credentialを増やさないため。初回OBS操作で1 RPCかかる）。
  legy-mock-proxyも実形式発行＋OBS認証ゲート対応（v0.5.1）で、
  通常トークン401・失効後401→再発行リトライ成功をQA確認済み。
- **実サーバー未検証**: 実OBSでのencrypted token受理、ttl実値、
  大容量上限、実アカウント全般。

## 2026-12-20 追加（v0.7.0）

minor bumpの理由は、拡張基盤の大幅拡張（追加メニュー全対象化・
LIFF権限・カスタムタブ・生thrift表示・ログ確認）と拡張リアクション／
複合スタンプ対応のため。

- **linejs vendoring更新**: browser-standard dce9438（E2EE APK仕様寄せ、
  connInfo/retry/エラー分類/sanitizer、push/polling永続化）→
  2ece297（PaidReaction型・react拡張・cancelReaction利用、
  Shop canCreate/isAvailableラッパー追加）を再vendoring。
- **ログ確認（設定 > ログ）**: console / linejs内部logger / RPC要約
  （method・path・status・時間のみ）/ pushイベントを捕捉。
  レベルフィルタ・検索・コピー・テキスト/JSONダウンロード（注意表示）・
  クリア・自動スクロール・保持件数上限。token・認証ヘッダ・E2EE鍵は
  捕捉時にマスク。拡張へは `debug.logs` スコープで購読公開
  （`log.entry` イベント + `lineext.debug.getLogs`）。
- **追加メニュー（拡張基盤）**: locationを messageMenu / chatHeader /
  friendMenu / userMenu / groupMenu / chatMenu / chatListItem /
  squareMenu / squareChatMenu に拡張。contextに対象mid群と
  linejs-types形データを渡す。承認画面に表示。
- **生thrift表示（同梱拡張 raw-thrift）**: `debug.raw` スコープで
  `lineext.debug.getRaw(target)`。JSONツリー（展開/折りたたみ・検索・
  コピー・DL）、Int64は `{$int64}`、binaryはhex/base64切替。
  **chunksは長さのみ**（E2EE鍵材料・暗号文を含むため）、
  token/E2EE鍵は含めない。
- **LIFF権限（`liff.token`）**: manifest `liff.apps` 宣言
  （liffId+スコープ上限、インストール承認表示）+ API引数で部分集合を
  要求。実行時承認ダイアログ（拡張名/liffId/スコープ/文脈/渡す情報/
  実行形態、ブックマークレット/拡張版を明示）、記憶は設定>ログで
  取り消し可。accessToken（+openid時idToken）と getContext()相当
  context JSON（type/viewType/userId/utouId/groupId/roomId/
  squareChatId等）を渡す。contextToken生文字列は明示要求時のみ、
  featureTokenは渡さない。CONSENT_REQUIREDは同意ページ確認→
  エラー返却（無断同意しない）。トークンはログ・永続化しない。
  サンプル同梱拡張 `liff-sample`。
- **カスタムタブ（`ui.customTab`）**: manifest `ui.customTabs` /
  API `ui.addTab` で左サイドバー・スマホ下部タブに独自アイコン
  （https URL、no-referrer、失敗時頭文字）+ラベル+バッジ
  （`ui.setTabBadge`）。クリックでpanel+`tab.clicked`。
  無効化・削除で消える。`ui.tabs` とは別権限。
- **拡張リアクション（PaidReaction、Talk限定）**: 受信はsticon画像表示、
  送信はメッセージ操作メニューから保有LINE絵文字でリアクション、
  取り消しは cancelReaction。オープンチャットでは出さない。
- **複合スタンプ（スタンプアレンジ、最大6個、Talk限定）**:
  キャンバス配置UI（ドラッグ移動・拡縮・回転スライダー、スマホ操作）、
  availableForCombinationSticker/useType（SAME_PACKAGE制限）で対象制限、
  createCombinationStickerでid取得→通常スタンプ送信。
- **実アプリUI反映**: APK調査（`~/workspace/line-apk-census/APP-UI.md`）
  に基づきスマホ下部タブ・吹き出し・入力欄等を実アプリ寄せ、
  デスクトップは公式拡張寄せを維持。独自画面も同トークンで統一。
- **実サーバー未検証**: PaidReaction受理条件、複合スタンプ作成条件
  （保有チェック・canvas寸法・STKPKGID値）、LIFF実liffIdでの
  contextToken形式（mockはJWT形で検証）、E2EE新仕様の実サーバー互換。

## 2026-12-20 追加（v0.8.0）

- **実アプリUI反映候補**（APP-UI.md §6、APK実測値）: トーク背景
  #8cabd8（ダーク#1a1a1a）、自分吹き出し#9de693、相手吹き出し白/
  ダーク#2a2a2a、linegreen #4cc764、メンション#457ed7、グレー階調
  実値化、吹き出しpadding 6/12/8、入力欄min-height 51px・ボタン36px・
  文字15px（スマホはiOSズーム回避で16px維持）、一覧アバター48px、
  スマホ下部タブ56px・ラベル9px・バッジ10px太字。色/寸法は全体適用、
  デスクトップのレイアウト構造（GNBレール+2ペイン）は公式拡張寄せ維持。
  ダークテーマ・着せ替え（CSS変数）は壊していない。
- **右クリックメニュー全てオーバーレイ化**: メッセージメニューは
  fixedオーバーレイ+画面内クランプ+外側クリック/Escで閉じる。
  ヘッダーメニューも背面クリックで閉じる。ポップアップ/モーダル/
  ピッカー等は元々オーバーレイ。
- **メッセージメニューは右クリックで開く**（3点リーダボタン廃止。
  スマホは長押し500msも維持）。通常リアクション6種の隣に「…」
  ボタンを置き、そこからLINE絵文字リアクションピッカーを開く
  （従来の「LINE絵文字でリアクション」ボタンは廃止）。
- **push/SYNC4毎秒リクエストのバグ修正**: 原因はpush接続がすぐ
  切れる環境で固定約4秒再接続+Talk SYNC4 3秒poll+オープンチャット 3秒pollが
  重なり毎秒交互に見えたこと。linejs側push再接続を指数バックオフ
  （4秒→最大120秒、30秒以上生存でリセット）、アプリ側Talk再起動も
  指数バックオフ（5秒→60秒）、SYNC4/オープンチャット pollを10秒間隔・
  エラー時30秒に変更。pushが壊れた環境では受信遅延最大約10秒。
- **LEGY宛先をlegyホストに統一**: gf.line.naver.jp/encをやめ、
  RPCホスト同一ホストの/encを既定にした（legyEndpoint空=追従。
  旧gf既定値は保存済み設定から一度だけ自動で空に移行。明示指定は
  残した）。拡張のhost_permissionsからもgfを削除。
  legacy-opaqueではgf/enc・legy-jp/encとも404（2026-12-20実測）で
  directが正。暗号化404時は自動directフォールバック。
- **PagesにCRX/zip追加**: 配信ページからversion付きCRXと拡張zipを
  ダウンロード可能（入れ方も記載）。build:pagesが追随コピー。
- **ブックマークレットは通常のjavascript:形式**に戻した
  （base64url形式廃止。scriptタグ生成方式は維持）。
- **IndexedDB直接保存**: BrowserStorageは値をJSON直列化せず
  構造化クローンで保存（localStorageフォールバックのみJSON）。
  旧JSON文字列形式からの移行処理は組み込んでいない。
- **保有スタンプshopId修正**: `sticker`→`stickershop`/`sticonshop`、
  offset1000刻み、locale実形、数値キー/名前付き両形パース。

## 2026-12-20 追加（v0.8.1）

- **CRX proof-missing対応**: CRX自体は正常な開発者署名CRX3
  （生成時にproof・crx_id・署名を自己検証）で、ChromeがWeb Store
  署名の無い.crx直接インストールを拒否する仕様が原因。manifestに
  `key`（公開鍵）を追加しzipのunpacked読み込みでも拡張機能IDが
  CRX版と同一になるようにした。`update_url`＋Pagesの`updates.xml`
  でポリシー配布（ExtensionInstallForcelist）にも対応。配信ページと
  READMEの入れ方を修正（通常はzip版が推奨）。

## 2026-12-20 追加（v0.8.2）

- **Chrome拡張版は通常タブで起動**: 拡張アイコンクリックで
  800x580のパネルウィンドウではなく通常タブにアプリを開く。
  既に開いているアプリタブがあればフォーカスする（tab idを
  `storage.session` に保持＋アプリからのメッセージの `sender.tab`
  で更新。通知クリックも同じ）。パネル専用だった `system.display`
  権限は削除。バッジ/通知/ダウンロード/sticker cache/LIFF bridgeは
  従来通り。

## 2026-12-21 追加（v0.8.3）

- **storageのJSONエクスポート/インポート**（設定 > storage）:
  linejsのstorage（IndexedDB直接保存 / localStorageフォールバック）
  全キーを、authToken・refreshToken・E2EE鍵込みでJSONファイルへ
  エクスポートし、取り込みもできる。形式は
  `{format:"linejs-app-storage", version:1, exportedAt, appVersion, entries}`
  （インポートは素のentriesオブジェクトも可）。両方向とも
  「認証情報を平文で含む」警告を表示し、確認してから実行する。
  インポートは形式検証（JSON・format/version・キー/値の形、
  `__proto__`等は拒否、16MB上限）を通らないファイルを取り込まない。
  取り込み方法は全置換（既存を全て消してから取り込む、既定・推奨）と
  上書きマージ（同じキーは上書き、他は残す）から選択。取り込み後は
  再読み込みで反映。値は画面・ログに出さない。

## 2026-12-21 追加（v0.8.4）

- **PUSH購読の保留中連発を修正**: 保留中（pending）の
  `/PUSH/1/subs` が残ったまま次が送られる問題。原因はlinejs側で
  接続確立前にclose/abortできず、応答ヘッダ待ちを500msで諦めて
  再接続し、旧fetchをabortしないまま次を発行していたこと
  （接続の上書き・二重初期化・停止→再開レースも含む）。
  linejs `browser-standard` で、同時に保留中の購読は常に1本、
  次を送る前に前をabort、初期化・読み取りはsingle-flight、
  停止/再開はgeneration管理に修正。再接続バックオフ
  （4秒→最大120秒）は維持。
- **常時poll廃止（PUSH主体）**: SYNC4常時pollとオープンチャット
  `fetchMyEvents`常時pollを削除。原本linejs/APK同様、PUSH主体＋
  再接続・サインオンsyncでの欠落補完。代替経路を残すのは
  ローカルmock endpointのみ（plain HTTPではPUSHのstreaming
  request bodyがChromeで送れないため）で、その場合もpollは
  push切断を検知している間だけ。オープンチャット一覧の初期構築に使う
  `fetchMyEvents` は起動時1回のみ（`getJoinedSquareChats` が
  実サーバーで使えないため）。フォールバックでdeprecated/別APIを
  多用しない方針に沿う。
- **オープンチャットアイコン**: `profileImageObsHash` / `chatImageObsHash` /
  メンバー画像hashを `https://profile.line-scdn.net/<hash>`
  （APK `ar8/b.h`、認証ヘッダ無し）として一覧・ルームヘッダに表示。
  取得失敗時はイニシャル表示。実サーバーでの取得可否は未検証。
- **並び順をAPKに合わせた**: Talk未読順はピン留め→メンション→
  未読→既読（各最終メッセージ時刻降順）、最終更新順はピン＋時刻。
  オープンチャットのチャットはピン＋最終メッセージ時刻降順（未読数は順序に
  影響しない）。オープンチャット履歴は `fetchSquareChatEvents`
  limit 50 / BACKWARD / syncTokenカーソル（APKの履歴遡り既定と
  一致、`continuationToken` は送らない）。
- **メディアUIを公式拡張に合わせた**: 常時「表示/ダウンロード」
  ボタン廃止、サムネイルクリックでビューア（最大幅265px・
  単枚最大高340px・角丸5px、読み込み中260×180プレースホルダ、
  小画像は最大高100px）。連続する同一送信者の画像はgap 1px
  グリッド。ビューアは黒背景全面・contain・前後移動・下部
  ギャラリー帯・送信者/日時・リアクション・ダウンロード。
  選択モード（チェック＋暗転、一括ダウンロード）。動画は
  最大幅260px＋中央再生ボタン＋再生時間、音声は131×50px
  吹き出し内プレイヤー、ファイルは50pxアイコン＋ホバー時
  ダウンロードオーバーレイ（タップ代替）。
- **メディア下部アクション行「保存 | 名前を付けて保存 | 転送」**:
  名前を付けて保存は `showSaveFilePicker` 優先、無ければ名前入力。
  転送は送信先トーク/オープンチャット選択。転送は公式拡張のような
  サーバー側コピー（`copyForMessage`）ではなく、メディア本体を
  ダウンロードして送信先へ再アップロードする代替経路です。
  linejsに `copyForMessage` 相当が無く、legy直接の同等
  エンドポイントも未確認のためです（実サーバー未検証）。
  E2EEトーク宛ては復号後に宛先向けに再暗号化して送信します。
  公式拡張に無いオープンチャット宛て転送も、この経路で送信できます。
- **ログのconsole.log出力**: 設定 > ログに「console.logへ出力」
  トグル（既定OFF、永続化）。ONの間、捕捉ログ（マスク済み）を
  console.logにも出す。自分の出力を再捕捉しない。
- **拡張アイコンクリックでPopup**: 未読件数（バッジと一致）、
  トーク / 設定 / 停止⇄再開（同一ボタンでトグル、push/pollを
  実際に止める）/ ログアウト（未ログイン時はログイン）。
  停止中または未ログイン時はアイコンをグレースケール化
  （バッジは維持）。アプリタブ未起動時は最後に把握した状態を
  表示し、ボタンはタブを開いて遷移する。v0.8.2の
  「アイコンクリックで通常タブ」はPopup経由に変更。

## 2026-12-21 追加（v0.8.5）

- **グループノートをvyline形式に修正し、APIをlinejsへ移設**:
  実測で旧形式（NOTE+token+chatMid）はcode 401、vyline形式
  （HOME `1341209850` + channelAccessToken + homeId +
  sourceType + postInfo/contents + 入れ子応答）が正と確定。
  一覧・取得・作成・編集・削除・いいね・コメントをlinejs
  `base.timeline` の型付きメソッドとして実装（approve
  フォールバック・401再発行込み）。app側は本文textのみのDTOへの
  薄いアダプタのみ（v0.8.6でタイトル概念自体を廃止）。
  オープンチャットノートもlinejs側へ移したが形式は従来通りで未検証。
  legy-mock-proxyのノートAPIも実形式に更新（v0.5.4）。
- **OBS暗号化アクセストークンをlinejsへ移設**: ttl解析・
  キャッシュ・ttl手前再発行・単一飛行・staleフォールバックと、
  OBS 401時の再発行+1回再試行をlinejs `base.obs` が担う。
  linejsのOBS実装自体が暗号化トークンを `x-line-access` に
  載せる（通常はOBS_GENERAL、`playback.obs` はOBS_VIDEO +
  `Cookie: la=`、チャンネルトークン経路は `x-line-access` なし）。
  app側fetch.tsの認証ヘッダ書換えは撤去（ゲーティング等の
  app固有処理のみ残す）。
- **ブックマークレットは常に最新版**: loader既定の読み込み先を
  固定名 `linejs-app.js` に変更し、build:pagesが最新bundleを
  固定名にも配置。version付きbundleは残し、配信ページで
  固定版も選べる。既存のversion付きブックマークレットは不変。

## 2026-12-21 追加（v0.8.6）

- **linejs暗号の非同期化・WebCrypto化**（vendoring更新）:
  AES-CBC/CTR/GCM、SHA-1/256、HMAC、HKDF、RSA-OAEPは
  WebCrypto（`crypto.subtle`）へ移行。AES-ECB、AES-GCM-SIV、
  X25519、MD5、RSA PKCS1-v1_5はWebCryptoに無い（X25519は
  対応が均一でない）ため内製のまま非同期化し、将来WebCryptoに
  入ったときに実装だけ差し替えられる形にした。同期版の併存・
  フォールバックは無い。
- **破壊的変更**: linejs `base/crypto/*` の全関数とE2EEの
  同期メソッド（`encryptE2EETextMessage`、
  `decryptE2EEMessageV1/V2`、`getSHA256Sum`、
  `generateSharedSecret` 等）が `Promise` を返すようになった。
  app側の利用は既に非同期の `decryptE2EEMessage` のみで、
  追随変更は不要だった。
- **ノートのタイトル廃止**: DTO・作成/編集UI・一覧/詳細表示・
  MockBackend・拡張API（`note.create/update` のinputは `{text}`）
  からタイトル概念を除去し、本文のみにした。オープンチャットノートも同様。
- **WebCrypto必須**: `crypto.subtle` が無い環境（非セキュア
  コンテキスト、Node.js 19未満）では該当操作が明示的なエラーで
  失敗する。ブックマークレット（legy-jpはHTTPS）・拡張・
  Node.js 19+はいずれも満たす。

## 2026-12-21 追加（v0.8.7）

- **ユーザー/トーク/オープンチャット右クリック操作オーバーレイ**:
  友だち・トーク・オープンチャット/チャット行の右クリックで
  操作メニューを表示（対象名ヘッダ、Esc/外側クリックで閉じる）。
  拡張機能ボタンもこの中に出る（従来の行内ボタンは廃止）。
  既存APIで実行できる操作のみ（開く、既読、ノート、midコピー、
  お気に入り等）。ブロック/ピン/通知/退出は対応APIが無いため出さない。
- **同梱拡張ボタン不作動の修正**: 原因はMV3拡張ページのCSP
  （`script-src 'self'`）がsrcdoc panel/blob Workerのinline scriptを
  止めていたこと。sandbox page（`ext-sandbox.html`）経由で
  panel/Worker文書をblob化して実行する形に変更。guest-readyまで
  クリックをキューし、無応答時はトースト表示。同梱拡張は
  versionが新しくscopeが増えていない場合に自動更新（自動更新は
  組み込み（同梱）拡張のみ。外部からインストールした拡張は
  自動更新されない）。
- **リプライ表示を公式形式へ**: 引用と本文を1吹き出しに統合、
  引用クリックで元メッセージへジャンプ+shake、「元のメッセージに
  戻る」バー、ダブルクリックでリプライ開始、入力欄上プレビュー帯。
  relationはテキストとスタンプ送信のみ。
- **イベント描画とgetMessageBoxes**: 初期ロードとイベントの競合で
  受信メッセージが消える問題を修正。getMessageBoxesは初回同期のみ
  取得し、以後はevent差分更新（未読・最終メッセージ実オブジェクト・
  lastDeliveredMessageId）。一覧の最終メッセージは実message
  オブジェクト保持に変更し、降順表示と1行省略表示を修正。
- **Keepメモ**: 自分自身のmidのトーク名を「Keepメモ」に統一。
- **Unicode絵文字選択を削除**: 絵文字ピッカーはLINE絵文字のみ。
- **所持sticon/sticker詳細修正**: getProductByVersion実形状
  （ProductDetail fid95 productProperty unionのstickerIds/sticonIds）
  を読むよう修正。mockも実形状化（legy-mock-proxy v0.5.6）。
- **オープンチャット履歴修正**: 初期取得はdirectionなしで最新50件、
  過去はBACKWARD+先頭syncToken（実測確定）。linejsに
  fetchSquareChatEventsのinclusive/continuationToken/fetchType追加。
- **オープンチャット表記・未読分離・アイコン**: 表示表記を
  「Square」から「オープンチャット」へ（内部名・URLは互換維持）。
  未読バッジ/通知をトークとオープンチャットで分離。obsアイコン
  hashが永続化再開で入らなかった問題を修正。
- **プロフィールからトークへ**: プロフィール表示にトークボタン追加。
- **i18nキー化**: 資産ja値と完全一致する表示文字列167箇所・79種を
  tt(key, fallback)化。オープンチャット表記もキー使用。

## 2026-12-21 追加（v0.8.8）

- getMessageBoxes初回同期リクエストに `withUnreadCount: true` と
  `lastMessagesPerMessageBoxCount: 1` を明示。サーバー既定で
  最終メッセージ実オブジェクトが省略されると一覧プレビュー・
  並び順が欠けるため。

## 2026-12-21 追加（v0.9.0）

- **DB/キャッシュ（APK調査 DB-CACHE.md の実装）**: IndexedDB
  `linejs-app` をv2化し、meta/chats/messages/contacts/members/
  squares/squareChats/stickerPackages/mediaMeta/notesストアを追加
  （既存KV維持）。一覧・ルーム・オープンチャットはDB即時表示、
  `getMessageBoxes` はDBなし時の初回のみ、以後はevent差分更新のみ。
  fetchMyEventsも初回のみ全件、以後syncToken差分。履歴はDB優先で
  不足分のみ取得（オープンチャットはDB内ページング対応）。
  messagesはチャットごと直近500件保持、DTO＋raw（chunks含む）併存、
  E2EE本文は復号済み平文保持（APK同形）。ネットワーク不通でも
  DBから一覧表示（保存済みプロフィールでready入り、再接続で同期）。
- **未読二重計上の解消**: 未読の相対加算が複数コピーに分散し、
  スナップショット済みメッセージのevent再送で二重計上されていた。
  DBを単一の真実とし、既存メッセージのeventは未読を動かさず
  再emitもしない冪等化で解消。
- **メディアキャッシュ**: Cache Storage＋mediaMeta LRU、上限
  min(500MB, quota50%)、サムネイル優先保持、動画30日期限。
  E2EEメディアは復号済みBlob保存。スタンプ/プロフィール画像も
  キャッシュ経由。ログアウトでキャッシュストアとメディア全消去。
- **notes/下書き/検索**: ノート一覧TTLキャッシュ（5分）、
  入力中テキストの下書き保存・復元（送信で消去）、一覧検索の
  正規化強化、ルーム内メッセージ検索（件数・前後移動）。
- storage JSON入出力は従来通りKVのみ（キャッシュ除外）。

## 既知の制限

- OBS: Chrome拡張版は `host_permissions` で直接通信（既定direct）。
  ブックマークレット版はCORS制約のため既定無効、自前proxy設定時のみ有効。
  共有proxyは既定にしない。認証は公式同様encrypted access token
  （v0.6.0）。実サーバー単発検証（2026-12-20）:
  acquireEncryptedAccessToken成功（OBS_GENERAL ttl 604800秒 /
  OBS_VIDEO ttl 3600秒、形式 `<ttl>\x1e<token>`、token長600）、
  OBS object_info probeは暗号化/通常とも200。大容量上限等は未検証。
  暗号化トークンの発行・ttl手前再発行・401再発行+再試行は
  linejs `base.obs` 側で完結する（v0.8.5。app側fetch.tsは
  OBSゲーティング/ルーティング/進捗のみで認証ヘッダを書き換えない）。
- 実サーバー検証は単発のみ（2026-12-20、IOSIPAD legacy-opaque）:
  getProfile direct成功、fetchMyEvents成功、issueChannelToken
  NOTE/SQUARE_NOTE成功（token長344、obsTokenなし）。2026-12-21:
  グループノート一覧はvyline形式（HOME+channelAccessToken+homeId）
  でcode 0、旧形式はcode 401。ログイン全般・
  送受信・E2EE等の実アカウント動作は未検証。
- LEGY暗号化: legacy-opaqueではgf/enc・legy-jp/encとも404
  （2026-12-20実測）。directが正。暗号化404時は自動でdirectへ
  フォールバックし、以後暗号化しない（linejs browser-standard）。
  JWT/primary系でのlegyホスト/enc受理は未検証。
- push listenはfetch streaming依存。Safari等では再接続ループの可能性。
  再接続は指数バックオフ、polling fallbackは10秒間隔（v0.8.0）。
- 友だち追加の実検索は未実装。メディアは添付/D&D/貼り付け送信・
  インライン表示・ビューア再生・ダウンロード対応（v0.4.0）。
  E2EEメディアは全体をメモリに載せて暗号化/復号するため、
  巨大ファイルではメモリ使用量が増える。
- オープンチャットノートは実サーバー未検証。グループノートは一覧のみ
  実測済みで、作成/編集/削除/いいね/コメントとauthor/件数
  フィールド名は未検証（上記）。オープンチャット履歴は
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
スタンプgifコピー / 着せ替えローカルテーマ / 生thriftデータ表示 /
LIFFトークン サンプル）。
広告削除・通話確認は本体に該当機能が無いため対象外。
仕様詳細: `docs/EXTENSIONS.md`。

スマホUI: ≤760pxで折りたたみ式レイアウト（下部タブバー、一覧⇔トークルーム
全幅切替、左端スワイプで戻る、拡張panelはボトムシート、safe-area /
ソフトウェアキーボード追従）。
