// Theme font QA: 拡張着せ替えフォント（ui.setThemeFont）が
// 拡張着せ替え表示中のみ @font-face + --font-family で効き、
// ライト（標準）/ダーク（ブラック）では無効なこと、解除・
// 不正形式・サイズ上限・リロード後永続化を確認する。
// テストフォントはシステムフォントを fontTools でサブセット生成する
// （無ければシステムの ttf をそのまま使う）。リポジトリには入れない。
// Usage: npm run build && node scripts/qa-theme-font.mjs
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(join(distDir, "index.html"))) {
  console.error("dist/ がありません。先に npm run build を実行してください");
  process.exit(1);
}
const sandboxFile = fileURLToPath(new URL("../extension/ext-sandbox.html", import.meta.url));

// ---- テストフォント生成 ----
const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
];
const sourceFont = FONT_CANDIDATES.find((path) => existsSync(path));
if (!sourceFont) {
  console.error("テスト用システムフォントが見つかりません");
  process.exit(1);
}
const workDir = mkdtempSync(join(tmpdir(), "qa-theme-font-"));
let fontPath = join(workDir, "qa-font.woff2");
let fontFormat = "woff2";
try {
  execFileSync("python3", [
    "-m", "fontTools.subset", sourceFont,
    `--output-file=${fontPath}`, "--flavor=woff2",
    "--text=あいうえおABCabc123",
  ], { stdio: "pipe" });
} catch {
  fontPath = sourceFont;
  fontFormat = "ttf";
}
const invalidPath = join(workDir, "invalid.woff2");
writeFileSync(invalidPath, "this is not a font file at all........");
console.log(`test font: ${fontPath} (${fontFormat})`);

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  if (path === "/ext-sandbox.html") {
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": "sandbox allow-scripts allow-forms; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; object-src 'self'" });
    res.end(await readFile(sandboxFile));
    return;
  }
  const file = normalize(join(distDir, path));
  if (!file.startsWith(distDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const { browser, page } = await launchQaBrowser({ viewport: { width: 1400, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
for (const name of ["theme-basic.js", "theme-black.js"]) {
  const body = await readFile(new URL(`../themes/${name}`, import.meta.url), "utf8");
  await page.route(`https://piloking.github.io/linejs-app/${name}`, (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body }));
}
await page.addInitScript((base) => {
  if (window.top !== window) return;
  try {
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: { runtime: { id: "qa-theme-font", getURL: (p) => `${base}/${String(p).replace(/^\//, "")}` } },
    });
  } catch { /* ignore */ }
}, appBase);

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  try { await page.waitForSelector(".rail", { timeout: 20000 }); return; } catch { /* login */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}
const fontState = () => page.evaluate(() => {
  const root = document.documentElement;
  const style = document.querySelector("style[data-line-theme-font]");
  return {
    mode: root.dataset.theme,
    attr: root.dataset.lineThemeFont ?? null,
    styleText: style?.textContent ?? null,
    varValue: getComputedStyle(root).getPropertyValue("--font-family").trim(),
    bodyFont: getComputedStyle(document.body).fontFamily,
    loaded: document.fonts.check('16px "lineext-theme-font"'),
    info: window.__lineextHost?.extensionThemeInfo().font ?? null,
  };
});
const fontActive = (s) =>
  s.attr !== null && s.styleText?.includes("@font-face")
  && s.bodyFont.includes("lineext-theme-font");
const fontInactive = (s) =>
  s.attr === null && s.styleText === null
  && !s.bodyFont.includes("lineext-theme-font");

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  check("mock login", true);

  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "theme"),
    null, { timeout: 10000 });
  await sleep(500);
  const openPanel = async () => {
    await page.evaluate(() => { location.hash = "#/settings/extensions"; });
    await page.waitForSelector(".ext-page", { timeout: 15000 });
    const installed = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
    await installed.locator("button", { hasText: "パネルを開く" }).first().click();
    const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
    await frame.locator("#font").waitFor({ timeout: 15000 });
    return frame;
  };
  const setMode = async (label) => {
    await page.locator('.ext-panel[data-ext-id="theme"] button', { hasText: "閉じる" }).click().catch(() => {});
    await page.evaluate(() => { location.hash = "#/settings"; });
    await page.waitForSelector("text=画面表示モード", { timeout: 15000 });
    await page.locator("label.radio-row", { hasText: label }).locator("input").click();
    await sleep(500);
  };

  let frame = await openPanel();
  await frame.locator("#font-status").filter({ hasText: "未設定" })
    .waitFor({ timeout: 10000 }).catch(() => {});
  check("panel shows font unset",
    (await frame.locator("#font-status").innerText()).includes("未設定"));

  // 不正形式: プレビュー読込に失敗し、適用対象にならない。
  await frame.locator("#font").setInputFiles(invalidPath);
  await sleep(1000);
  const previewAfterInvalid = await frame.locator("#font-preview")
    .evaluate((el) => getComputedStyle(el).fontFamily);
  check("invalid font rejected at preview",
    !previewAfterInvalid.includes("theme-font-preview"), previewAfterInvalid);

  // 選択 → プレビュー反映。
  await frame.locator("#font").setInputFiles(fontPath);
  await frame.locator("#font-preview").evaluate(async (el) => {
    await document.fonts.ready;
    return getComputedStyle(el).fontFamily;
  }).then(async (family) => {
    await sleep(500);
    const after = await frame.locator("#font-preview")
      .evaluate((el) => getComputedStyle(el).fontFamily);
    check("panel preview uses selected font",
      after.includes("theme-font-preview"), after || family);
  });

  // ライト表示中に適用: データは入るが見た目は変わらない。
  await frame.locator("#font-apply").click();
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().font !== null,
    null, { timeout: 15000 });
  await sleep(500);
  let state = await fontState();
  check("font stored while light", state.info?.format === fontFormat,
    JSON.stringify(state.info));
  check("font inactive in light mode",
    state.mode === "light" && fontInactive(state), state.bodyFont);
  check("panel status shows applied font",
    (await frame.locator("#font-status").innerText()).includes("適用中"));

  // host API 直接: 不正形式とサイズ上限は拒否される。
  const rejects = await page.evaluate(async () => {
    const host = window.__lineextHost;
    const out = {};
    try {
      await host.callApi("theme", "ui.setThemeFont",
        { blob: new Blob(["not a font........"]) });
      out.invalid = "accepted";
    } catch (e) { out.invalid = String(e.message ?? e); }
    const oversize = new Uint8Array(10 * 1024 * 1024 + 1);
    oversize.set([0x77, 0x4f, 0x46, 0x32]); // wOF2
    try {
      await host.callApi("theme", "ui.setThemeFont",
        { blob: new Blob([oversize]) });
      out.oversize = "accepted";
    } catch (e) { out.oversize = String(e.message ?? e); }
    return out;
  });
  check("host rejects invalid magic", /woff2/.test(rejects.invalid), rejects.invalid);
  check("host rejects oversize font", /too large/.test(rejects.oversize), rejects.oversize);
  state = await fontState();
  check("font unchanged after rejects", state.info?.format === fontFormat);

  // 拡張着せ替え表示: @font-face + computed font-family に反映。
  await setMode("拡張着せ替え");
  await page.waitForFunction(
    () => document.fonts.check('16px "lineext-theme-font"'),
    null, { timeout: 15000 }).catch(() => {});
  state = await fontState();
  check("font active in extension mode", fontActive(state) && state.loaded,
    `attr=${state.attr} var=${state.varValue.slice(0, 60)} body=${state.bodyFont.slice(0, 60)}`);

  // ダーク / ライトでは無効。
  await setMode("ダーク（ブラック）");
  state = await fontState();
  check("font inactive in dark mode",
    state.mode === "dark" && fontInactive(state), state.bodyFont);
  await setMode("ライト（標準）");
  state = await fontState();
  check("font inactive back in light mode", fontInactive(state));

  // 拡張表示へ戻してリロード: 永続化される。
  await setMode("拡張着せ替え");
  await page.reload();
  // リロード直後は設定画面（#/settings）のまま復帰する。
  await page.waitForSelector("text=画面表示モード", { timeout: 20000 });
  await page.waitForFunction(
    () => document.documentElement.dataset.lineThemeFont !== undefined
      && document.fonts.check('16px "lineext-theme-font"'),
    null, { timeout: 20000 }).catch(() => {});
  state = await fontState();
  check("font persists after reload",
    state.mode === "extension" && fontActive(state) && state.loaded,
    `mode=${state.mode} attr=${state.attr}`);
  frame = await openPanel();
  await frame.locator("#font-status").filter({ hasText: "適用中" })
    .waitFor({ timeout: 10000 }).catch(() => {});
  check("panel status persists after reload",
    (await frame.locator("#font-status").innerText()).includes("適用中"));

  // 解除: 状態表示・表示とも既定へ戻る。
  await frame.locator("#font-clear").click();
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().font === null,
    null, { timeout: 15000 });
  await sleep(500);
  state = await fontState();
  check("font cleared in extension mode", fontInactive(state), state.bodyFont);
  check("panel status shows unset after clear",
    (await frame.locator("#font-status").innerText()).includes("未設定"));

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
