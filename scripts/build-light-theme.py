#!/usr/bin/env python3
"""ライト（標準）着せ替えパッケージを生成し themes/theme-basic.js へ書く。

現行LINEのライト（未適用デフォルト）は基本着せ替えZIPではなく
APK内蔵リソースのため（THEME-BUGS-20261222 §0）、APK抽出素材
（themes/light-src/: LINE Android 26.19.2 のベクターdrawable・
色リソースから再構成した theme.json + images）から、ブラックと
同構造の theme.json（semantic 275キー + 変換層が読むセクションを
semantic のライト値で充填）と PNG 画像群を組み立て、base64入りJS
として themes/theme-basic.js に出力する。ファイル名・id "basic" は
従来キャッシュ互換のため維持する（中身は基本着せ替えではない。
基本着せ替えは拡張着せ替え側で扱う）。

注意: 生成PNG（notail吹き出し・日付ピル・GNB背景等）と一部の
色・padding は推定であり、品質の上限になる。tail吹き出しはAPK実
ファイル chatroom_bubble_{green,white}_normal.9.png（70x66、
9-patchマーカー除去後68x64、しっぽ一体型）。sliceはマーカー実測
（伸縮域 x24..43 / y24..39 → 四辺24px）。notailはAPK側shape
drawable（角丸17dp・単色）でラスタが無いため、仕様から80x80・
角丸半径34px（xhdpi 2倍）・inside色で生成して収録し、
slice/width/borderWidthを明記する。
SVGアイコンは 128x150 PNG へラスタライズし gnb_bottom_ic_* 命名に
統一する。normal アイコンはタブ文字色 #777777、selected は黒。

依存: cairosvg, Pillow（生成時のみ。ビルド・実行時には不要）。
  python3 -m venv /tmp/svgvenv
  /tmp/svgvenv/bin/pip install cairosvg pillow
  /tmp/svgvenv/bin/python3 scripts/build-light-theme.py
"""
import base64
import io
import json
import re
import zipfile
from pathlib import Path

import cairosvg
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "themes" / "light-src"
OUT = ROOT / "themes" / "theme-basic.js"

base = json.loads((SRC / "theme.json").read_text())
semantic = {
    key.removesuffix(".background.color"): value
    for key, value in base["theme.semantic"].items()
}


def S(name):
    """semantic 275キーのライト値。"""
    return semantic[name]


# ---------------------------------------------------------------- theme.json
theme = json.loads(json.dumps(base))  # deep copy
theme["manifest"] = {
    "name": "ライト（標準）",
    "platform": "Android",
    "revision": 1,
    "schemaVersion": 1,
    "themeVersion": base["manifest"]["themeVersion"],
    "quality": 100,
}
# 変換層が読まないセクションと、実画像を含めないキーを落とす。
theme.pop("passcode", None)
theme["profile.thumbnail"] = {
    "single.small.image": "user_thumbnail_small_00.png",
    "group.small.image": "group_thumbnail_small.png",
}
# GNBアイコン: friends=home / chats=chat / squares=openchats /
# settings=more（§1 の意味一致。voom/wallet/call は含めない）。
theme["tabBar.bottom.icon"] = {
    "home": {
        "normal": {"image": "gnb_bottom_ic_home_normal.png"},
        "selected": {"image": "gnb_bottom_ic_home_selected.png"},
    },
    "chat": {
        "normal": {"image": "gnb_bottom_ic_chats_normal.png"},
        "selected": {"image": "gnb_bottom_ic_chats_selected.png"},
    },
    "openchats": {
        "normal": {"image": "gnb_bottom_ic_openchat_normal.png"},
        "selected": {"image": "gnb_bottom_ic_openchat_selected.png"},
    },
    "more": {
        "normal": {"image": "gnb_bottom_ic_more_normal.png"},
        "selected": {"image": "gnb_bottom_ic_more_selected.png"},
    },
}

# 変換層（src/theme/convert.ts の COLOR_MAP / IMAGE_MAP）が読む
# セクションを、ブラックと同構造で semantic ライト値から充填する。
# リテラル色は APK 色リソース実測か推定（コメント参照）。
GREEN_PRESSED = "#ff39944a"  # APK brandingText_pressed
theme["theme.variable"].update({
    "list_messageText": S("tertiaryText"),
    "list_timeText": S("quinaryText"),
    "list_highlightText": S("primaryLink"),
    "list_background_new": S("tertiaryHighlightedFill"),
    "destructiveButton_background": S("prominentFill"),
    "destructiveButton_text": S("onProminentFill"),
})
theme["list.common"] = {
    "background": {"color": {
        "normal": S("primaryBackground"),
        "pressed": S("primarySurfacePressed"),
    }},
    "new": {"background": {"color": {"normal": S("tertiaryHighlightedFill")}}},
    "divider": {"background": {"color": S("primarySeparator")}},
    "separator": {"background": {"color": {"normal": S("primarySeparator")}}},
    "name": {"text": {"color": {"normal": S("primaryText")}}},
    "description": {"text": {"color": {"normal": S("tertiaryText")}}},
    "category": {"highlight": {"text": {"color": {"normal": S("primaryLink")}}}},
    "highlight": {"text": {"color": {"normal": S("primaryLink")}}},
    "contents": {"outline": {"tintcolor": {"normal": S("primarySeparator")}}},
    "positiveButton": {
        "background": {"color": {
            "normal": S("primaryFill"), "pressed": GREEN_PRESSED}},
        "text": {"color": {"normal": S("onPrimaryFill")}},
    },
    "floatingBtn": {
        "background": {"color": {
            "normal": S("primaryBackground"),
            "pressed": S("primarySurfacePressed")}},
        "icon": {"tintcolor": S("primaryText")},
    },
    "simpleButton": {
        "background": {"color": {"normal": S("primaryBackground")}},
        "text": {"color": {"normal": S("primaryText")}},
        "outline": {"tintcolor": {"normal": S("primarySeparator")}},
    },
    "toggle": {
        "background": {"tintcolor": {"normal": S("secondaryNeutralFill")}},
        "selected": {"background": {"color": {"normal": S("primaryFill")}}},
    },
    "sort": {"text": {"color": {"normal": S("tertiaryText")}}},
}
theme["chatlist.item"] = {
    "nameText": {"color": S("primaryText")},
    "messageText": {"color": S("tertiaryText")},
    "timeText": {"color": S("quinaryText")},
    "mentionText": {"color": S("primaryLink")},
    "messageCountText": {
        "color": "#ffffff",
        "background": {
            "tintcolor": "#ed4d32",
            "image": "gnb_bottom_num_bg.9.png",
        },
    },
    "newIcon": {"image": "list_category_chat_new.png"},
}
theme["friendlist.category"] = {
    "background": {"color": S("primaryBackground")},
    "text": {"color": S("primaryText")},
    "subTitle": {"text": {"color": {"normal": S("tertiaryText")}}},
    "textSeeAll": {"color": {"normal": S("tertiaryText")}},
}
theme["friendlist.item"] = {
    "nameText": {"color": S("primaryText")},
    "descriptionText": {"color": S("tertiaryText")},
    "checkboxOff": {"image": "list_checkbox_img_normal.png"},
    "checkboxOn": {"image": "list_checkbox_img_selected.png"},
    "addFriend": {
        "background": {"tintcolor": {"normal": S("lightNeutralFill")}},
        "icon": {"tintcolor": S("tertiaryText")},
    },
    "radiobutton": {
        "background": {"tintcolor": S("secondaryNeutralFill")},
        "selected": {"tintcolor": S("primaryFill")},
    },
}
theme["searchBar.common"] = {
    "background": {"color": S("primaryBackground")},
    "inputBox": {"background": {"tintcolor": S("lightNeutralFill")}},
    "text": {"color": S("primaryText")},
    "hint": {"text": {"color": S("quaternaryText")}},
    "icon": {"tintcolor": S("quaternaryText")},
}
theme["searchBar.search"] = {"icon": {"image": "list_ic_search.png"}}
theme["navigationBar"].update({
    "button": {
        "tintcolor": {
            "normal": S("primaryText"),
            "pressed": S("quaternaryText"),
            "dimmed": S("quinaryText"),
        },
        "text": {"color": {"dimmed": S("tertiaryText")}},
    },
    "tabMenu": {"text": {"color": {"normal": S("tertiaryText")}}},
})
# 吹き出し: inside 色は抽出値（send #9de693 / recv 白）。
# pressed/divider/outline と padding は推定。
for side, pressed, divider in [
    ("send", "#ff8fe07f", S("chatBubbleSeparator")),
    ("recv", S("lightNeutralFill"), S("defaultDark_alpha10")),
]:
    balloon = theme[f"chathistory.balloon.{side}"]
    balloon["inside.background.color"]["pressed"] = pressed
    balloon["divider"] = {"background": {"color": divider}}
    balloon["outline"] = {"background": {"tintcolor": {"normal": divider}}}
    balloon["background.image"]["padding"] = "12 12 12 12"
    balloon["notail.background.image"]["padding"] = "12 6 12 8"
    # tail画像はAPK実9-patch（68x64）。マーカー実測の伸縮域
    # x24..43 / y24..39 から slice は四辺24px
    # （上下 24/64=37.5%、左右 24/68=35.3%）。xhdpi（2倍）素材の
    # ため slice24px=12dp をそのまま表示幅（width）にする。
    # paddingマーカーも四辺12dpで、width分で文字インセットを満たす。
    balloon["background.image"]["slice"] = "37.5% 35.3% 37.5% 35.3%"
    balloon["background.image"]["width"] = "12px"
    # notailはAPK側shape drawable（chat_ui_{my,other}_text_no_tail_
    # normal_bg: 角丸17dp = dimen/chat_ui_row_bubble_corner_radius、
    # 単色 send #9de693 / recv 白）でラスタが無いため、仕様から
    # 80x80・角丸半径34px（xhdpi 2倍）で生成して収録する。
    # sliceは半径34/80=42.5%、表示幅widthは17px（=17dp）。
    # borderWidth 12pxはレイアウト上の枠幅で、画像はpadding領域へ
    # 5px食い込んで描かれるため、吹き出し高さはtail（width12px）と
    # 揃う。paddingはAPKコード側の実値 左12/上6/右12/下8dp
    # （枠幅12pxに満たない上下はpadding 0に丸まる）。
    # 値が無いと変換層の割合近似に落ちて
    # 連続メッセージだけ角丸が潰れる。
    balloon["notail.background.image"]["slice"] = "42.5%"
    balloon["notail.background.image"]["width"] = "17px"
    balloon["notail.background.image"]["borderWidth"] = "12px"
    # 変換層の padding キー（text.* 形式）にも同じ値を置く。
    theme[f"chathistory.balloon.text.{side}"] = {
        "background": {"image": {
            "normal": balloon["background.image"]["normal"],
            "padding": "12 12 12 12",
            "slice": "37.5% 35.3% 37.5% 35.3%",
            "width": "12px",
        }},
        "notail": {"background": {"image": {
            "normal": balloon["notail.background.image"]["normal"],
            "padding": "12 6 12 8",
            "slice": "42.5%",
            "width": "17px",
            "borderWidth": "12px",
        }}},
    }
theme["chathistory.text"] = {
    "send": {"msg": {
        "text": {"color": "#ff000000"},
        "prominent": {"text": {"color": {"normal": "#ff457ed7"}}},
    }},
    "recv": {"msg": {
        "text": {"color": "#ff000000"},
        "prominent": {"text": {"color": {"normal": S("primaryLink")}}},
    }},
}
theme["chathistory.common"] = {
    "name": {"color": {"normal": S("primaryText")}},
    "time": {"color": "#e6ffffff"},  # トーク背景上の白系（推定）
    "datebar": {
        "background": {"image": "chatroom_date.9.png"},
        "text": {"color": "#ffffff"},
    },
}
theme["chathistory.input"] = {
    "background": {"image": "chatroom_input_bg.9.png"},
    "inputText": {"color": S("primaryText"), "hint": S("quaternaryText")},
    "sendButton": {"background": {"color": {
        "normal": S("primaryFill"), "pressed": GREEN_PRESSED}}},
    "reply": {
        "background": {"color": S("primaryBackground")},
        "top": {"divider": {"background": {"color": S("primarySeparator")}}},
        "name": {"text": {"color": S("primaryText")}},
        "text": {"color": S("secondaryText")},
    },
    "keyboardButton": {"icon": {"image": {"normal": "chatroom_ic_keyboard.png"}}},
}
theme["chathistory.input2"] = {
    "inputBox": {
        "tintcolor": S("lightNeutralFill"),
        "outline": {"tintcolor": S("primarySeparator")},
    },
    "inputText": {"color": S("primaryText"), "hint": S("quaternaryText")},
    "addButton": {"tintcolor": {"normal": S("tertiaryText")}},
    "sendButton": {"tintcolor": {
        "normal": S("primaryFill"), "pressed": GREEN_PRESSED}},
    "cameraButton": {"image": {"normal": "chatroom_ic_camera2.png"}},
    "photoButton": {"image": {"normal": "chatroom_ic_photo.png"}},
    "stickersButton": {"image": {"normal": "chatroom_ic_stickers.png"}},
}
theme["bottom.button.common"] = {
    "positiveButton": {
        "background": {"tintcolor": {
            "normal": S("primaryFill"), "pressed": GREEN_PRESSED}},
        "text": {"color": {"normal": S("onPrimaryFill")}},
    },
    "simpleButton": {
        "background": {"color": {"normal": S("primaryBackground")}},
        "text": {"color": {"normal": S("primaryText")}},
        "outline": {"tintcolor": {"normal": S("primarySeparator")}},
    },
    "button1": {
        "background": {"color": {"normal": S("prominentFill")}},
        "text": {"color": {"normal": S("onProminentFill")}},
    },
}
theme["common.empty.page"] = {
    "zero": {
        "image": "zero_img_empty.png",
        "title": {"color": S("primaryText")},
        "subtitle": {"color": S("tertiaryText")},
    },
    "error": {
        "image": "zero_img_error.png",
        "subtitle": {"color": S("tertiaryText")},
    },
}
theme["common.service"] = {
    "checkButton": {"bg": {"tintcolor": {
        "normal": S("secondaryNeutralFill"),
        "selected": S("primaryFill"),
    }}},
}

# ------------------------------------------------------------------- images
def fix_svg(svg: str, recolor: dict) -> bytes:
    # 抽出SVGの fill="000000" 形式へ # を補い、全画面の白背景
    # パス（openchat系）を除く。
    svg = re.sub(r'(fill|stroke)="([0-9A-Fa-f]{6})"', r'\1="#\2"', svg)
    svg = re.sub(
        r'<path d="M0,0h64v85h-64z" fill="#FFFFFF"/>', "", svg)
    for src, dst in recolor.items():
        svg = svg.replace(f'"{src}"', f'"{dst}"')
    return svg.encode()


def rasterize(name: str, width: int, height: int, recolor=None) -> Image.Image:
    svg = (SRC / "images" / name).read_text()
    png = cairosvg.svg2png(
        bytestring=fix_svg(svg, recolor or {}),
        output_width=width, output_height=height)
    return Image.open(io.BytesIO(png)).convert("RGBA")


images = {}  # zip内ファイル名 -> PNG bytes

def put_image(name: str, image: Image.Image):
    buf = io.BytesIO()
    image.save(buf, "PNG", optimize=True)
    images[name] = buf.getvalue()


# nav アイコン: 128x150 キャンバス（ブラックと同寸）へ等比配置。
NAV_ICONS = [
    ("gnb_bottom_ic_friends_normal.svg", "gnb_bottom_ic_home_normal.png", True),
    ("gnb_bottom_ic_friends_selected.svg", "gnb_bottom_ic_home_selected.png", False),
    ("gnb_bottom_ic_chats_normal.svg", "gnb_bottom_ic_chats_normal.png", True),
    ("gnb_bottom_ic_chats_selected.svg", "gnb_bottom_ic_chats_selected.png", False),
    ("navi_bottom_openchat_off.svg", "gnb_bottom_ic_openchat_normal.png", True),
    ("navi_bottom_openchat_on.svg", "gnb_bottom_ic_openchat_selected.png", False),
    ("gnb_bottom_ic_more_normal.svg", "gnb_bottom_ic_more_normal.png", True),
    ("gnb_bottom_ic_more_selected.svg", "gnb_bottom_ic_more_selected.png", False),
]
for src_name, dst_name, is_normal in NAV_ICONS:
    recolor = {"#000000": "#777777"} if is_normal else {}
    icon = rasterize(src_name, 113, 150, recolor)  # viewBox 64x85 等比
    canvas = Image.new("RGBA", (128, 150), (0, 0, 0, 0))
    canvas.alpha_composite(icon, ((128 - icon.width) // 2, 0))
    put_image(dst_name, canvas)

# composer / search / checkbox アイコン。
for src_name, dst_name, size, recolor in [
    ("chatroom_ic_camera2.svg", "chatroom_ic_camera2.png", 56, {"#000000": "#3f3f3f"}),
    ("chatroom_ic_photo.svg", "chatroom_ic_photo.png", 56, {"#000000": "#3f3f3f"}),
    ("chatroom_ic_stickers.svg", "chatroom_ic_stickers.png", 56, {"#000000": "#3f3f3f"}),
    ("chatroom_ic_keyboard.svg", "chatroom_ic_keyboard.png", 56, {"#000000": "#3f3f3f"}),
    ("list_ic_search.svg", "list_ic_search.png", 56, {"#000000": "#949494"}),
    ("list_checkbox_img_selected.svg", "list_checkbox_img_selected.png", 72, {}),
]:
    put_image(dst_name, rasterize(src_name, size, size, recolor))

# GNB背景は白地（APK抽出パターンは上部透明のため単色で生成、推定）。
put_image("gnb_bottom_bg_pattern.png",
          Image.new("RGBA", (720, 150), (255, 255, 255, 255)))

# ラスタ素材はそのまま同梱する。
for name in [
    "header_bg_pattern.png", "chatroom_bg_pattern.png",
    "chatroom_balloon_send_normal.9.png",
    "chatroom_balloon_notail_send_normal.9.png",
    "chatroom_balloon_rec_normal.9.png",
    "chatroom_balloon_notail_rec_normal.9.png",
    "chatroom_date.9.png", "chatroom_input_bg.9.png",
    "gnb_bottom_num_bg.9.png", "gnb_bottom_ic_new.png",
    "list_category_chat_new.png", "list_checkbox_img_normal.png",
    "user_thumbnail_small_00.png", "group_thumbnail_small.png",
    "zero_img_empty.png", "zero_img_error.png",
]:
    images[name] = (SRC / "images" / name).read_bytes()

# theme.json が参照する画像が全て揃っているか検証する。
referenced = set()

def collect(value):
    if isinstance(value, dict):
        for child in value.values():
            collect(child)
    elif isinstance(value, str) and value.endswith(".png"):
        referenced.add(value)

collect(theme)
missing = referenced - set(images)
if missing:
    raise SystemExit(f"missing images: {sorted(missing)}")
unused = set(images) - referenced
if unused:
    raise SystemExit(f"unused images: {sorted(unused)}")

README = """ライト（標準）着せ替えパッケージ（linejs-app 内蔵用）

LINE Android APK の内蔵リソース（ベクターdrawable・色リソース）から
再構成したもので、公式配布のテーマZIPではない。tail吹き出しはAPK実
9-patch（chatroom_bubble_{green,white}_normal.9.png、しっぽ一体型、
sliceはマーカー実測）。notailはAPK側shape drawableでラスタが無いため
shape仕様（角丸17dp・単色）から生成した80x80・角丸半径34pxの画像
（slice42.5%・width17px・borderWidth12pxを明記）。生成PNG（日付ピル・GNB背景等）と一部の
色・padding は推定であり、品質の上限になる。
生成: scripts/build-light-theme.py
"""

buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    zf.writestr("theme.json", json.dumps(theme, ensure_ascii=False, indent=1))
    zf.writestr("README.txt", README)
    for name in sorted(images):
        zf.writestr(f"images/{name}", images[name])
zip_bytes = buf.getvalue()

payload = {
    "id": "basic",
    "name": "ライト（標準）",
    "zipBase64": base64.b64encode(zip_bytes).decode(),
}
js = (
    "// ライト（標準）着せ替え theme.zip キャッシュ（base64）。"
    "APK内蔵リソース由来の再構成パッケージで、基本着せ替えではない。\n"
    "// 生成: scripts/build-light-theme.py（素材: themes/light-src/）。"
    "生成PNG・一部色は推定。\n"
    "(globalThis.__linejsThemeCache ??= {})[\"basic\"] = "
    # app.tsx は "zipBase64":"..." を正規表現で拾うため空白なしで出す。
    + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n"
)
OUT.write_text(js)
print(f"{OUT}: zip {len(zip_bytes)}B -> js {len(js.encode())}B "
      f"(images {len(images)}, semantic {len(semantic)})")
