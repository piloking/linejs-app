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

吹き出しtail（`chatroom_balloon_{send,rec}_normal.9.png`）はAPK実
ファイル `res/drawable-xhdpi-v4/chatroom_bubble_{green,white}_normal.9.png`
（70x66、しっぽ一体型）の9-patchマーカー行/列を除去した68x64。
伸縮域はマーカー実測 x24..43 / y24..39（slice四辺24px、生成時に
theme.jsonへ明記）。notailはAPK側がshape drawableでラスタが無いため、
shape仕様（chat_ui_{my,other}_text_no_tail_normal_bg: 角丸17dp =
dimen/chat_ui_row_bubble_corner_radius、単色 send #9de693 / recv 白）
から80x80・角丸半径34px（xhdpi 2倍）で生成して収録し、
slice42.5%・width17px・borderWidth12pxをtheme.jsonへ明記する
（borderWidthはレイアウト枠幅で画像がpadding領域へ食い込むため
高さ・文字インセットはtailと揃う。値が無いと変換層の割合近似に
落ち、連続メッセージだけ角丸が潰れてborderが歪む）。

不足・差異: notail吹き出しは上記の生成画像（APK実素材ではない）、
日付ピル等の生成PNG（角丸・単色）は推定でありAPK実測ではない。
状態別（pressed/dimmed）画像は無く単一リソースを共用する。基本着せ替えは拡張着せ替え側で扱う。
