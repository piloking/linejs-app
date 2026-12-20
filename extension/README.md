# Chrome 拡張版 (MV3)

## ビルドと読み込み

```sh
npm run build            # dist/ (vite build)
npm run build:extension  # dist/ + extension/ -> dist-extension/ + manifest 検証
```

`dist/index.html` が無い場合 `build:extension` が先に `vite build` を実行する。
Chrome の `chrome://extensions` でデベロッパーモードを有効にし、
「パッケージ化されていない拡張機能を読み込む」で `dist-extension/` を指定する。

## 構成

- `manifest.json`: MV3。permissions は `storage` / `notifications` /
  `downloads` のみ（LIFF用2件は下記）。host_permissions は
  legy系 (`legy` / `legy-jp` / `legy-backup.line-apps.com`:
  通常RPC・push・オープンチャット)、`gf.line.naver.jp`（LEGY暗号化 /enc）、
  `gw.line.naver.jp`（ノート系）、OBS (`obs.line-apps.com` /
  `obs.line-scdn.net`: メディア送受信)、
  `stickershop.line-scdn.net` / `profile.line-scdn.net`（画像CDN）
  に限定する。これにより拡張版は同一オリジン制約なしに
  LEGY系・OBSへ直接通信できる（CORS回避）。
  カスタムendpoint・自前OBS proxy用に
  `optional_host_permissions: ["https://*/*"]` を宣言するが、
  既定では未許可で、設定保存時に該当オリジンだけ
  `chrome.permissions.request` で許可を取得する。
- `service-worker.js`: backend は持たない。担当は
  - action click で通常タブにアプリを開く / 既存タブがあれば focus
    （tab id は `storage.session` に保持し、アプリページからの
    メッセージの `sender.tab` でも更新。通知クリックも同じ）
  - badge 更新、notifications、downloads
  - stickershop PNG の Cache Storage (`line-chrome-cache`) 保持

## app page → service worker メッセージ

`chrome.runtime.sendMessage` で送る。応答は `{ ok: true, ... }` /
`{ ok: false, error }`。

| type | payload |
|---|---|
| `linejs-app:badge` | `{ talk, square }`（旧 `{ count }` はトーク扱い） |
| `linejs-app:notify` | `{ title, message, id?, iconUrl?, source?: "talk" \| "square" }`（sourceは通知の由来表示） |
| `linejs-app:download` | `{ url, filename? }` |
| `linejs-app:cache-sticker` | `{ url }`（stickershop のみ） |
| `linejs-app:cache-stickers` | `{ urls }` |
| `linejs-app:open-app` | `{}`（旧名 `open-panel` も可） |

## LIFF内蔵表示（v0.5.0）

`scripting` と `declarativeNetRequestWithHostAccess` はLIFF表示専用。
LIFFエンドポイントoriginへのホスト権限は表示時に
`chrome.permissions.request` で取得し、そのoriginにだけ
`liff-bridge.js`（window._liffブリッジ）をMAIN worldで注入、
自タブ＋そのoriginのsub_frameに限ってX-Frame-Options/CSPを除去する。
LIFFを閉じると注入・ルールとも解除する。
