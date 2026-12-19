# linejs-app

LINE Chrome拡張UIのPreact再実装。バックエンドはlinejs。
最終形は `legy-jp.line-apps.com` のHTMLエラーページ（`/sn`等）上で
ブックマークレットから起動し、同一オリジンでlinejs通信する（CORS対策）。
Chrome拡張版も同じUI/adapterを共通化する。

計画・決定事項: `~/workspace/line-chrome-ext-analysis/PLAN.md`

## 構成

- `src/ui/`, `src/app.tsx` — Preact UI（3タブ `/friends` `/chats` `/addFriend` × トークルーム、設定6タブ+接続設定）
- `src/backend/types.ts` — LineBackend adapter契約（DTO+イベント）
- `src/backend/linejs/` — LinejsBackend（linejs browser build化、Node依存shim、E2EEはlinejs担当）
- `src/backend/mock.ts` — MockBackend（UI開発・表示確認用）
- `src/bookmarklet-entry.ts`, `bookmarklet/` — ブックマークレットloader
- `extension/`, `scripts/build-extension.mjs` — MV3拡張版
- `public/i18n/` — 公式拡張の言語パック12言語（流用、ja/en組込・他lazy load）

linejsは隣のcheckout `../linejs` を読むだけ（変更しない）。
mock serverは別プロジェクト `~/workspace/legy-mock-proxy/`
（全mockプリセット plain HTTP `http://127.0.0.1:8917`）。本リポジトリには内包しない。

## 起動

```sh
npm install
npm run dev            # 開発サーバー（?backend=mock でMockBackend強制）
npm run build          # 型チェック + dist/
npm run build:bookmarklet   # dist-bookmarklet/linejs-app-0.1.0.js（単体IIFE）
npm run build:extension     # dist-extension/（manifest検証付き）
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

### Chrome拡張版

`npm run build:extension` 後、`dist-extension/` を
chrome://extensions の「パッケージ化されていない拡張機能を読み込む」で読む。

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
- Square UI、友だち追加の実検索、メディアアップロードUI、画像ビューアは未実装
  （adapter側Squareは実装済み）。
- LTSM sandboxはしない。E2EEはlinejsバックエンド担当。
- ブックマークレットbundleの配信先は未定（loaderのURLはplaceholder、
  配信側にCORSヘッダが必要）。
