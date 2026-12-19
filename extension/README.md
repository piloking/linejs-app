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
  `downloads` / `system.display` のみ。host_permissions は legy 系
  (`legy` / `legy-jp` / `legy-backup.line-apps.com`)、`gf.line.naver.jp`、
  OBS (`obs.line-apps.com` / `obs.line-scdn.net`)、
  `stickershop.line-scdn.net` に限定し、`*://*/*` は使わない。
- `service-worker.js`: backend は持たない。担当は
  - action click で 800x580 の panel window を起動 / 既存を focus
    （`system.display` で中央配置、window id は `storage.session` に保持）
  - badge 更新、notifications、downloads
  - stickershop PNG の Cache Storage (`line-chrome-cache`) 保持

## app page → service worker メッセージ

`chrome.runtime.sendMessage` で送る。応答は `{ ok: true, ... }` /
`{ ok: false, error }`。

| type | payload |
|---|---|
| `linejs-app:badge` | `{ count }` |
| `linejs-app:notify` | `{ title, message, id?, iconUrl? }` |
| `linejs-app:download` | `{ url, filename? }` |
| `linejs-app:cache-sticker` | `{ url }`（stickershop のみ） |
| `linejs-app:cache-stickers` | `{ urls }` |
| `linejs-app:open-panel` | `{}` |
