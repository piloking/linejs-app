# ライト（標準）着せ替え素材

LINE Android 26.19.2 APK の内蔵リソース（ベクターdrawable・
色リソース・一部ラスタ）から抽出・再構成した素材。
現行LINEのライト（未適用デフォルト）は基本着せ替えZIPではなく
APK内蔵リソースで構成されるため、標準テーマはここから生成する
（`scripts/build-light-theme.py` → `themes/theme-basic.js`。
ファイル名と id `basic` は従来キャッシュ互換のため維持）。

- `theme.json`: 配布形式の主要セクション + `theme.semantic` 275キーを
  APKデフォルト値で再構成したもの。生成時に変換層が読む
  セクションを semantic のライト値で充填する。
- `images/`: ベクターはSVG化、ラスタはPNG化した抽出画像。
  生成時にSVGをPNGへラスタライズする（nav は128x150、
  `gnb_bottom_ic_*` 命名）。

不足・差異: 吹き出し・日付ピル等の生成PNG（角丸・単色）は推定であり
APK実測ではない。状態別（pressed/dimmed）画像は無く単一リソースを
共用する。基本着せ替えは拡張着せ替え側で扱う。
