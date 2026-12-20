# ブックマークレット版

`https://legy-jp.line-apps.com/sn` のような HTML エラーページ上で起動し、
同一オリジン fetch で CORS を避けるための版。

## 構成

- 本体: `src/bookmarklet-entry.ts` → `npm run build:bookmarklet` →
  `dist-bookmarklet/linejs-app-<version>.js`（IIFE 単一ファイル）。
  読み込み時に `document.body` を置き換えてアプリを起動し、もう一度
  読み込むと toggle で元のページに戻る。
- loader: `loader.txt` の `javascript:` URL 1 行。通常の形式
  （読めるJSコードそのまま。2026-12-20にbase64url形式から戻した）。
- 読み込み方式は **scriptタグ生成**: loaderが classic script 要素を
  差し込んでbundleを実行する。classic scriptの実行はCORS対象外
  （no-cors）なので、**配信側にCORSヘッダ
  （Access-Control-Allow-Origin）は不要**。dynamic import方式だと
  モジュール読み込みのためCORSヘッダが必須だった。
  - 配信はHTTPS必須（mixed content）。
  - 起動ページに外部scriptを禁止するCSPが無いことが前提
    （legy-jpエラーページにはCSPが無いことを2026-12-19に実測）。
  - SRIはCORS無しでは使えないため、完全性はHTTPS配信ホストに依存する。
  - 読み込み失敗は `script.onerror` でalertする（no-corsのため
    エラー詳細は取得できない）。
  - script要素に `charset="utf-8"` を付ける。classic scriptは通常
    起動ページの文字コードを継承し、charset宣言の無いエラーページでは
    日本語が文字化けするため（module scriptは常にUTF-8）。
  - クリックごとに `?t=<timestamp>` でキャッシュを回避して再実行
    させる（toggleのため）。

## 配信（GitHub Pages想定）

配信URLは `https://piloking.github.io/linejs-app/` 配下。
loaderの既定読み込み先は固定名の最新bundle `linejs-app.js`
（v0.8.5〜。登録済みブックマークレットが再登録なしで常に
最新版になる。クリックごとのキャッシュ回避クエリ付き）。
version付きbundle（例 `linejs-app-0.8.5.js`）も置き、配信
ページで固定版（切り戻し・固定用）も選べる。旧version付き
参照のブックマークレットもそのまま動く。
`--bundle-url` / `BUNDLE_URL` で差し替え可能。

方式は **mainブランチの `docs/` へビルド出力をコミットし、Pages sourceを
`main` / `/docs` にする** 構成。理由: bundleのビルドには隣のlinejs
checkout（別private repo）が必要で、GitHub Actionsからは既定の
`GITHUB_TOKEN` で読めない（別途PAT secretが要る）。checkoutのある
ここでビルドして `docs/` に置けば追加secret不要。旧versionのbundleも
`docs/` に残るので、登録済みブックマークレットは動き続ける
（不要になったら手動削除）。

```sh
npm run build:pages   # build:bookmarklet + docs/ へ index.html / loader.txt / bundle を出力
```

- `docs/index.html` — 配信ページ（ブックマークレットのドラッグ登録用
  リンクと使い方。テンプレートは `site/index.html`）
- `docs/loader.txt` — 通常のjavascript:形式ブックマークレット（最新版）
- `docs/linejs-app.js` — 固定名の最新bundle（既定loaderの読み込み先）
- `docs/linejs-app-<version>.crx` / `docs/linejs-app-extension-<version>.zip`
  — Chrome拡張版（CRXとその中身のzip。build:crx生成物をbuild:pagesがコピー）
- `docs/linejs-app-<version>.js` — version付きbundle

**Pages有効化済み**（2026-12-20、repo public化と同時。
https://piloking.github.io/linejs-app/ で配信中、bundle/loaderとも
200確認済み）。再設定する場合の手順:

1. GitHubで `piloking/linejs-app` → Settings → Pages を開く。
2. Build and deployment → Source: **Deploy from a branch**、
   Branch: **main** / **/docs** を選んで Save。
   （private repoのPagesはプランにより使えない場合がある。）
3. 数分後 `https://piloking.github.io/linejs-app/` が配信される。
   配信ページのリンクをブックマークバーへドラッグして登録する。

なおGitHub Pagesは通常 `Access-Control-Allow-Origin: *` を返すが、
scriptタグ方式なのでそれに依存しない。

## 手順（手動配信する場合）

1. `npm run build:bookmarklet` で bundle を作る。
2. `dist-bookmarklet/linejs-app-<version>.js` をHTTPS静的ホスティングに置く
   （CORSヘッダ不要）。
3. loader を生成する（通常のjavascript:形式）:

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
