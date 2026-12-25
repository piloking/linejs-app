"use strict";
const THEMES = [
  { id: "default", name: "デフォルト（LINEグリーン）", vars: null },
  { id: "sakura", name: "さくら", vars: { "--green": "#e5639a", "--green-dark": "#c74b82", "--bg-room": "#f3c6d8", "--bubble-own": "#f8c8dc", "--active-bg": "#fdeef4" } },
  { id: "ocean", name: "オーシャン", vars: { "--green": "#1e88c7", "--green-dark": "#1668a0", "--bg-room": "#7fb6d9", "--bubble-own": "#a8d8f0", "--active-bg": "#e8f3fb" } },
  { id: "sunset", name: "サンセット", vars: { "--green": "#e07840", "--green-dark": "#c25e2a", "--bg-room": "#e8b08a", "--bubble-own": "#f5cfa8", "--active-bg": "#fdf0e4" } },
  { id: "grape", name: "グレープ", vars: { "--green": "#7e57c2", "--green-dark": "#63439e", "--bg-room": "#b39ddb", "--bubble-own": "#cdbcf0", "--active-bg": "#f0eafc" } },
  { id: "mono", name: "モノクロ", vars: { "--green": "#424242", "--green-dark": "#212121", "--bg-room": "#9e9e9e", "--bubble-own": "#e0e0e0", "--active-bg": "#f0f0f0" } },
  { id: "night", name: "ナイト", vars: { "--green": "#06c755", "--green-dark": "#05a648", "--bg": "#14181d", "--bg-sub": "#1c2128", "--bg-room": "#1f2a38", "--text": "#eceff1", "--muted": "#9aa3ab", "--border": "#2c333c", "--bubble-other": "#262d36", "--bubble-own": "#2f7d3b", "--active-bg": "#1e2b22" } },
  { id: "matcha", name: "抹茶", vars: { "--green": "#6a9a4f", "--green-dark": "#527a3c", "--bg-room": "#b5c99a", "--bubble-own": "#cfe0b8", "--active-bg": "#eef4e4" } },
];

async function apply(theme) {
  if (!theme.vars) {
    await lineext.ui.clearTheme();
    await lineext.ui.clearIcons();
  } else {
    await lineext.ui.setTheme(theme.vars);
  }
  await lineext.storage.set("currentTheme", theme.id);
  await lineext.ui.toast("テーマ「" + theme.name + "」を適用しました");
}

function render() {
  const list = document.getElementById("list");
  list.textContent = "";
  for (const theme of THEMES) {
    const row = document.createElement("div");
    row.className = "theme-row";
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = theme.vars ? theme.vars["--bg-room"] : "#8fb8d8";
    const name = document.createElement("span");
    name.textContent = theme.name;
    name.style.flex = "1";
    const button = document.createElement("button");
    button.textContent = "適用";
    button.addEventListener("click", () => apply(theme));
    row.append(swatch, name, button);
    list.append(row);
  }
}

document.getElementById("random").addEventListener("click", async () => {
  const candidates = THEMES.filter((t) => t.vars);
  await apply(candidates[Math.floor(Math.random() * candidates.length)]);
});
document.getElementById("clear").addEventListener("click", () => apply(THEMES[0]));

// ---- 拡張着せ替えデータへの操作（テーマZIP） ----
// 操作対象は本体保持の拡張着せ替えデータただ1つ。ライト（標準）／
// ダーク（ブラック）は書き換えられないため {mode} は送らない。
// 表示は設定で「拡張着せ替え」を選んだとき（未設定部分はライト（標準）で埋まる）。
// 名前表示用storageキーは旧拡張スロットのものを引き継ぐ
// （本体へ移行されるのは旧 extension 分のため）。
const zipInput = document.getElementById("zip");
const zipClearButton = document.getElementById("zip-clear");
const zipStatus = document.getElementById("zip-status");
const storeUrlInput = document.getElementById("store-url");
const storeInstallButton = document.getElementById("store-install");
const storeStatus = document.getElementById("store-status");
const compatStatus = document.getElementById("compat-status");

// ---- 互換アイコン ----
// VOOM→オープンチャット、ウォレット→設定、newsrow/招待→友だち追加の流用を
// 許可するかは設定 compatIcons で決まる。インストール時は実行時に
// 読み直して applyThemeZip へ渡し、設定変更時は options.changed で
// 即時反映する（パネルが開いている間だけ届く前提）。
const COMPAT_SLOT_NAMES = {
  "nav-squares": "オープンチャット",
  "nav-squares-selected": "オープンチャット",
  "nav-settings": "設定",
  "nav-settings-selected": "設定",
  "nav-addFriend": "友だち追加",
  "nav-addFriend-selected": "友だち追加",
};
const COMPAT_NAME_ORDER = ["オープンチャット", "設定", "友だち追加"];

// 現在の許可状態（未取得は null）。options.changed の変化検出に使う。
let compatIconsAllowed = null;

function updateCompatStatus() {
  compatStatus.textContent =
    "互換アイコン: " + (compatIconsAllowed ? "許可" : "不許可") + "（設定で変更）";
}

function syncCompatStatus(value) {
  compatIconsAllowed = !!value;
  updateCompatStatus();
}

// 適用結果で互換アイコンを使った場合の知らせ文（使っていなければ空）。
function compatNote(result) {
  const slots = result && result.compatSlots;
  if (!Array.isArray(slots) || !slots.length) return "";
  const names = COMPAT_NAME_ORDER.filter((name) =>
    slots.some((slot) => COMPAT_SLOT_NAMES[slot] === name),
  );
  return names.length ? "互換アイコンを使用: " + names.join("、") : "";
}

lineext.on("options.changed", async ({ options }) => {
  const next = !!(options && options.compatIcons);
  if (next === compatIconsAllowed) return;
  syncCompatStatus(next);
  try {
    const result = await lineext.ui.setThemeCompatIcons(next);
    const note = compatNote(result);
    if (note) await lineext.ui.toast(note);
  } catch (e) {
    await lineext.ui.toast(
      "互換アイコンの設定を反映できませんでした: " +
        (e && e.message ? e.message : e),
    );
  }
});

function setZipStatus(name) {
  zipStatus.textContent = name ? "適用中: " + name : "";
}

async function saveThemeZipName(name) {
  await lineext.storage.set("themeZipNameExtension", name);
}

async function loadThemeZipName() {
  return lineext.storage.get("themeZipNameExtension");
}

async function clearThemeZipName() {
  await lineext.storage.delete("themeZipNameExtension");
}

zipInput.addEventListener("change", async () => {
  const file = zipInput.files && zipInput.files[0];
  zipInput.value = "";
  if (!file) return;
  try {
    const opts = await lineext.optionsApi.getAll();
    syncCompatStatus(opts.compatIcons);
    const result = await lineext.ui.applyThemeZip(file, {
      compatIcons: !!opts.compatIcons,
    });
    const name = (result && result.name) || file.name;
    await saveThemeZipName(name);
    setZipStatus(name);
    const note = compatNote(result);
    if (note) zipStatus.textContent += "／" + note;
    await lineext.ui.toast("テーマZIP「" + name + "」を拡張着せ替えに適用しました");
  } catch (e) {
    await lineext.ui.toast(
      "テーマZIPを適用できませんでした: " + (e && e.message ? e.message : e),
    );
  }
});

zipClearButton.addEventListener("click", async () => {
  try {
    await lineext.ui.clearThemeImages();
    await clearThemeZipName();
    setZipStatus(null);
    await lineext.ui.toast("拡張着せ替えのテーマZIPを解除しました");
  } catch (e) {
    await lineext.ui.toast(
      "テーマZIPを解除できませんでした: " + (e && e.message ? e.message : e),
    );
  }
});

// ---- LINE STOREからインストール ----
// 商品URL（store.line.me/themeshop/product/<uuid>）またはUUID単体から
// productId を取り出し、dl.shop.line.naver.jp のテーマZIPを
// 最新バージョンでダウンロードして適用する。
// https は証明書エラー（ERR_CERT_COMMON_NAME_INVALID）で死ぬため http で取得する。
// http は HEAD が 405 になるので、存在確認も GET で行う。
function extractProductId(input) {
  const text = String(input || "").trim();
  const uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
  const urlMatch = text.match(new RegExp("store\\.line\\.me/themeshop/product/(" + uuid + ")"));
  if (urlMatch) return urlMatch[1].toLowerCase();
  const bareMatch = text.match(new RegExp("^" + uuid + "$"));
  if (bareMatch) return bareMatch[0].toLowerCase();
  return null;
}

function storeThemeBaseUrl(productId, version) {
  return (
    "http://dl.shop.line.naver.jp/themeshop/v1/products/" +
    productId.slice(0, 2) + "/" +
    productId.slice(2, 4) + "/" +
    productId.slice(4, 6) + "/" +
    productId + "/" + version + "/ANDROID/"
  );
}

async function storeVersionExists(productId, version) {
  const res = await lineext.network.fetch(
    storeThemeBaseUrl(productId, version) + "icon_86x123.png",
    { responseType: "base64" },
  );
  return !!res && res.status === 200;
}

// 指数探索（1, 2, 4, … 上限4096）＋二分探索で最新バージョンを特定する。
// version 1 が無ければ null。
async function findLatestStoreVersion(productId, onProgress) {
  onProgress(1);
  if (!(await storeVersionExists(productId, 1))) return null;
  let lo = 1; // 存在する
  let hi = 2; // 未確認 → 存在しないことが確定したら二分探索の上限
  while (hi <= 4096) {
    onProgress(hi);
    if (!(await storeVersionExists(productId, hi))) break;
    lo = hi;
    hi *= 2;
  }
  if (hi > 4096) return lo; // 上限4096まで存在した
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    onProgress(mid);
    if (await storeVersionExists(productId, mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

// STOREインストールの同時実行防止
let storeInstalling = false;

function base64ToZipBlob(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "application/zip" });
}

async function installFromStore() {
  if (storeInstalling) return;
  const productId = extractProductId(storeUrlInput.value);
  if (!productId) {
    storeStatus.textContent =
      "失敗: 商品URL（https://store.line.me/themeshop/product/<productId>/ja）またはUUIDを入力してください";
    await lineext.ui.toast("LINE STOREの商品URLまたはUUIDを入力してください");
    return;
  }
  storeInstalling = true;
  storeInstallButton.disabled = true;
  try {
    storeStatus.textContent = "最新バージョンを探索中…";
    const version = await findLatestStoreVersion(productId, (v) => {
      storeStatus.textContent = "最新バージョンを探索中…（version " + v + " を確認中）";
    });
    if (version === null) {
      throw new Error("テーマが見つかりませんでした（version 1 が存在しません）");
    }
    storeStatus.textContent = "テーマをダウンロード中…（version " + version + "）";
    const res = await lineext.network.fetch(
      storeThemeBaseUrl(productId, version) + "theme.zip",
      { responseType: "base64" },
    );
    if (!res || res.status !== 200) {
      throw new Error("ダウンロードに失敗しました（HTTP " + (res ? res.status : "不明") + "）");
    }
    if (!res.bodyBase64) throw new Error("ダウンロード結果を取得できませんでした");
    const blob = base64ToZipBlob(res.bodyBase64);
    storeStatus.textContent = "テーマを適用中…（version " + version + "）";
    const opts = await lineext.optionsApi.getAll();
    syncCompatStatus(opts.compatIcons);
    const result = await lineext.ui.applyThemeZip(blob, {
      compatIcons: !!opts.compatIcons,
    });
    const name = (result && result.name) || "LINE STOREテーマ（version " + version + "）";
    await saveThemeZipName(name);
    setZipStatus(name);
    const note = compatNote(result);
    storeStatus.textContent =
      "適用しました: " + name + "（version " + version + "）" +
      (note ? "／" + note : "");
    await lineext.ui.toast("テーマ「" + name + "」を拡張着せ替えに適用しました");
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    storeStatus.textContent = "失敗: " + message;
    await lineext.ui.toast("LINE STOREからインストールできませんでした: " + message);
  } finally {
    storeInstalling = false;
    storeInstallButton.disabled = false;
  }
}

storeInstallButton.addEventListener("click", () => installFromStore());
storeUrlInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") installFromStore();
});

lineext.ready().then(async () => {
  render();
  await loadFontStatus();
  setZipStatus(await loadThemeZipName());
  const opts = await lineext.optionsApi.getAll();
  // ready前に options.changed で反映済みならそちら（新しい値）を優先する
  if (compatIconsAllowed === null) syncCompatStatus(opts.compatIcons);
  if (opts.randomOnStart) {
    const candidates = THEMES.filter((t) => t.vars);
    await apply(candidates[Math.floor(Math.random() * candidates.length)]);
  }
});

// ---- 着せ替えZIPのアイコン適用 ----
// ZIP内の画像をナビアイコンに割り当てる。対応付け:
//   chats: i_03/a_03 (OFF) i_04/a_04 (ON)   [トーク]
//   friends: i_29/a_29, i_30/a_30 [ホーム] / 旧仕様 i_01,i_02
//   汎用: friends|chats|squares|addFriend|settings(.png等) と *_on
const ICON_SLOTS = ["friends", "chats", "squares", "addFriend", "settings"];
const LINE_ICON_MAP = {
  "i_03": ["chats", "off"], "a_03": ["chats", "off"],
  "i_04": ["chats", "on"], "a_04": ["chats", "on"],
  "i_29": ["friends", "off"], "a_29": ["friends", "off"],
  "i_30": ["friends", "on"], "a_30": ["friends", "on"],
  "i_01": ["friends", "off"], "a_01": ["friends", "off"],
  "i_02": ["friends", "on"], "a_02": ["friends", "on"],
};
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

async function readZipEntries(buf) {
  const view = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 22 - 65536); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("ZIPファイルではありません");
  const count = view.getUint16(eocd + 10, true);
  if (count > 1024) throw new Error("ファイル数が多すぎます");
  let pos = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buf.byteLength || view.getUint32(pos, true) !== 0x02014b50) throw new Error("ZIPが壊れています");
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(new Uint8Array(buf, pos + 46, nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    entries.push({ name, method, compressedSize, size, localOffset });
  }
  const extract = async (e) => {
    if (e.size > 1024 * 1024) throw new Error(e.name + " が大きすぎます");
    const localNameLen = view.getUint16(e.localOffset + 26, true);
    const localExtraLen = view.getUint16(e.localOffset + 28, true);
    const start = e.localOffset + 30 + localNameLen + localExtraLen;
    const compressed = new Uint8Array(buf, start, e.compressedSize);
    if (e.method === 0) return new Uint8Array(compressed);
    if (e.method === 8) {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    throw new Error("未対応の圧縮形式です: " + e.name);
  };
  return { entries, extract };
}

function iconTarget(base) {
  const stem = base.replace(/\.[^.]+$/, "");
  const generic = stem.match(/^(friends|chats|squares|addFriend|settings)(?:[_-](on|off))?$/);
  if (generic) return [generic[1], generic[2] || "off"];
  // _g (iOS26用 80x56) は通常版が無い場合のみ使うため優先度を下げる
  const line = stem.match(/^([ia]_\d\d)(_g)?$/);
  if (line && LINE_ICON_MAP[line[1]]) return [...LINE_ICON_MAP[line[1]], line[2] ? 2 : stem.startsWith("i_") ? 0 : 1];
  return null;
}

async function applyZipIcons(file) {
  const status = document.getElementById("icon-zip-status");
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error("ZIPが大きすぎます（10MBまで）");
    const { entries, extract } = await readZipEntries(await file.arrayBuffer());
    const picked = new Map(); // slot:state -> {entry, priority, depth}
    for (const entry of entries) {
      const base = entry.name.split("/").pop();
      const ext = (base.split(".").pop() || "").toLowerCase();
      if (!MIME[ext]) continue;
      const target = iconTarget(base);
      if (!target) continue;
      const [slot, state, priority = -1] = target;
      const key = slot + ":" + state;
      const depth = entry.name.split("/").length;
      const prev = picked.get(key);
      if (!prev || priority < prev.priority || (priority === prev.priority && depth < prev.depth)) {
        picked.set(key, { entry, priority, depth, slot, state, ext });
      }
    }
    if (!picked.size) throw new Error("対応するアイコン画像が見つかりません（i_03.png等）");
    const icons = {};
    for (const { entry, slot, state, ext } of picked.values()) {
      const bytes = await extract(entry);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      icons[slot] = icons[slot] || {};
      icons[slot][state] = "data:" + MIME[ext] + ";base64," + btoa(binary);
    }
    for (const slot of Object.keys(icons)) {
      if (!icons[slot].off && icons[slot].on) icons[slot].off = icons[slot].on;
    }
    await lineext.ui.setIcons(icons);
    status.textContent = "アイコンを適用しました: " + Object.keys(icons).join(", ");
    await lineext.ui.toast("着せ替えZIPのアイコンを適用しました");
  } catch (e) {
    status.textContent = "失敗: " + (e && e.message ? e.message : String(e));
  }
}

document.getElementById("zip-file").addEventListener("change", (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (file) applyZipIcons(file);
  ev.target.value = "";
});
document.getElementById("icon-zip-clear").addEventListener("click", async () => {
  await lineext.ui.clearIcons();
  document.getElementById("icon-zip-status").textContent = "アイコンをデフォルトに戻しました";
});

// ---- フォント ----
// 選択したファイルはパネル内でプレビューし、「適用」で
// setThemeFont へ渡す。現在状態は getThemeFont で表示する
// （フォント本体は返らないため、再表示時のプレビューは既定のまま）。
const fontInput = document.getElementById("font");
const fontApplyButton = document.getElementById("font-apply");
const fontClearButton = document.getElementById("font-clear");
const fontStatus = document.getElementById("font-status");
const fontPreview = document.getElementById("font-preview");
let selectedFontFile = null;
let previewFontFace = null;

function setFontStatus(font) {
  fontStatus.textContent = font
    ? "適用中: " + (font.name || font.format) +
      "（" + font.format + "、" + Math.ceil(font.size / 1024) + "KB）"
    : "未設定";
}

async function loadFontStatus() {
  try {
    setFontStatus(await lineext.ui.getThemeFont());
  } catch {
    fontStatus.textContent = "";
  }
}

async function previewFont(file) {
  if (previewFontFace) {
    document.fonts.delete(previewFontFace);
    previewFontFace = null;
  }
  fontPreview.style.fontFamily = "";
  if (!file) return;
  const face = new FontFace(
    "theme-font-preview",
    await file.arrayBuffer(),
  );
  await face.load();
  document.fonts.add(face);
  previewFontFace = face;
  fontPreview.style.fontFamily = '"theme-font-preview", sans-serif';
}

fontInput.addEventListener("change", async () => {
  selectedFontFile = (fontInput.files && fontInput.files[0]) || null;
  try {
    await previewFont(selectedFontFile);
  } catch (e) {
    selectedFontFile = null;
    fontInput.value = "";
    await lineext.ui.toast(
      "フォントを読み込めませんでした: " + (e && e.message ? e.message : e),
    );
  }
});

fontApplyButton.addEventListener("click", async () => {
  if (!selectedFontFile) {
    await lineext.ui.toast("フォントファイルを選んでください");
    return;
  }
  try {
    const result = await lineext.ui.setThemeFont(selectedFontFile, {
      name: selectedFontFile.name,
    });
    setFontStatus(result);
    await lineext.ui.toast("フォントを拡張着せ替えに適用しました");
  } catch (e) {
    await lineext.ui.toast(
      "フォントを適用できませんでした: " + (e && e.message ? e.message : e),
    );
  }
});

fontClearButton.addEventListener("click", async () => {
  try {
    await lineext.ui.clearThemeFont();
    selectedFontFile = null;
    fontInput.value = "";
    await previewFont(null);
    setFontStatus(null);
    await lineext.ui.toast("フォントを解除しました");
  } catch (e) {
    await lineext.ui.toast(
      "フォントを解除できませんでした: " + (e && e.message ? e.message : e),
    );
  }
});
