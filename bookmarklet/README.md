# ブックマークレット版

`https://legy-jp.line-apps.com/sn` のような HTML エラーページ上で起動し、
同一オリジン fetch で CORS を避けるための版。

## 構成

- 本体: `src/bookmarklet-entry.ts` → `npm run build:bookmarklet` →
  `dist-bookmarklet/linejs-app-<version>.js`（IIFE 単一ファイル）。
  読み込み時に `document.body` を置き換えてアプリを起動し、もう一度
  読み込むと toggle で元のページに戻る。
- loader: `loader.txt` の `javascript:` URL 1 行。本体 bundle を
  dynamic import するだけの小さなコードで、クリックごとに
  `?t=<timestamp>` でキャッシュを回避して再実行させる（toggle のため）。

## 手順

1. `npm run build:bookmarklet` で bundle を作る。
2. `dist-bookmarklet/linejs-app-<version>.js` を HTTPS 静的ホスティングに置く。
   dynamic import のため `Access-Control-Allow-Origin: *`（または起動
   オリジン）が必要。
3. loader を生成する:

   ```sh
   node bookmarklet/make-loader.mjs --bundle-url https://<host>/linejs-app-0.1.0.js
   ```

4. `bookmarklet/loader.txt` の内容をブックマークの URL に登録する。
5. 起動ホストのエラーページ（例 `https://legy-jp.line-apps.com/sn`）を開いて
   ブックマークをクリックする。再クリックで閉じる。

## 注意

- 設定（`localStorage`）とセッションは起動ホストのオリジンに保存される。
- backend は設定の `backendKind` で Mock / linejs を選択する。linejs
  backend が読み込めない場合は MockBackend にフォールバックし、
  console に警告を出す（root 要素の `data-backend-fallback="mock"`）。
- OBS は既定で無効。使う場合は設定で自分の OBS proxy URL を指定する。
