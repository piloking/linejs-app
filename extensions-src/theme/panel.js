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

const zipInput = document.getElementById("zip");
const zipStatus = document.getElementById("zip-status");

function setZipStatus(name) {
  zipStatus.textContent = name ? "適用中: " + name : "";
}

zipInput.addEventListener("change", async () => {
  const file = zipInput.files && zipInput.files[0];
  zipInput.value = "";
  if (!file) return;
  try {
    const result = await lineext.ui.applyThemeZip(file);
    const name = (result && result.name) || file.name;
    await lineext.storage.set("themeZipName", name);
    setZipStatus(name);
    await lineext.ui.toast("テーマZIP「" + name + "」を適用しました");
  } catch (e) {
    await lineext.ui.toast(
      "テーマZIPを適用できませんでした: " + (e && e.message ? e.message : e),
    );
  }
});

document.getElementById("zip-clear").addEventListener("click", async () => {
  try {
    await lineext.ui.clearThemeImages();
    await lineext.storage.delete("themeZipName");
    setZipStatus(null);
    await lineext.ui.toast("テーマZIPを解除しました");
  } catch (e) {
    await lineext.ui.toast(
      "テーマZIPを解除できませんでした: " + (e && e.message ? e.message : e),
    );
  }
});

lineext.ready().then(async () => {
  render();
  setZipStatus(await lineext.storage.get("themeZipName"));
  const opts = await lineext.optionsApi.getAll();
  if (opts.randomOnStart) {
    const candidates = THEMES.filter((t) => t.vars);
    await apply(candidates[Math.floor(Math.random() * candidates.length)]);
  }
});
