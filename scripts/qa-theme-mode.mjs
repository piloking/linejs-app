// Theme mode QA (設計v2): light=ライト（標準） / dark=ダーク（ブラック）は本体所有で
// 書き換え不能、拡張着せ替えデータは本体保持の単一データ。
// 拡張操作は light/dark 表示中は見た目を変えず、extension 表示中のみ
// 即時反映。clear 後はライト（標準）へフォールバック。
// Usage: node scripts/qa-theme-mode.mjs [zip]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const zipPath = process.argv[2]
  ?? fileURLToPath(new URL("../../line-apk-census/theme-download/Theme-aea628c8-7a94-43f3-ae46-61d202cf3c54-61-ANDROID.zip", import.meta.url));
const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
const sandboxFile = fileURLToPath(new URL("../extension/ext-sandbox.html", import.meta.url));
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
// ライト（標準）/ダーク（ブラック）の github.io キャッシュはローカル themes/ で代替する。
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
      value: { runtime: { id: "qa-theme", getURL: (p) => `${base}/${String(p).replace(/^\//, "")}` } },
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
const themeState = () => page.evaluate(() => {
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  return {
    slots: (root.getAttribute("data-theme-images") ?? "").split(/\s+/).filter(Boolean),
    bubbleOwn: cs.getPropertyValue("--img-bubble-own").trim().slice(0, 30),
    roomBg: cs.getPropertyValue("--room-bg").trim(),
    green: cs.getPropertyValue("--green").trim(),
  };
});
try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  check("mock login", true);
  const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
  const hasSlots = () => page.evaluate(() =>
    (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"));
  // 起動時: ライト（標準）が本体により適用される。
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 20000 });
  const light = await themeState();
  check("light mode shows standard theme", await mode() === "light" && light.slots.length > 0,
    `${light.slots.length} slots green=${light.green} roomBg=${light.roomBg}`);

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
    return page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  };
  const setMode = async (label) => {
    await page.locator('.ext-panel[data-ext-id="theme"] button', { hasText: "閉じる" }).click().catch(() => {});
    await page.evaluate(() => { location.hash = "#/settings"; });
    await page.waitForSelector("text=画面表示モード", { timeout: 15000 });
    await page.locator("label.radio-row", { hasText: label }).locator("input").click();
    await sleep(500);
  };

  let frame = await openPanel();
  check("panel has single zip slot", await frame.locator("#zip").count() === 1);
  check("panel has no light/dark slots",
    await frame.locator("#zip-dark").count() === 0
    && await frame.locator("#zip-ext").count() === 0
    && await frame.locator("#store-url-dark").count() === 0);
  // light表示中にZIP適用: データは入るが見た目はライト（標準）のまま。
  await frame.locator("#zip").setInputFiles(zipPath);
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().hasData === true,
    null, { timeout: 15000 });
  await sleep(500);
  const lightAfter = await themeState();
  check("extension op does not change light display",
    lightAfter.green === light.green && lightAfter.roomBg === light.roomBg,
    `green=${lightAfter.green} roomBg=${lightAfter.roomBg}`);

  // extension表示へ切替: 拡張データが見える。
  await setMode("拡張着せ替え");
  const ext = await themeState();
  check("extension mode shows extension theme",
    await mode() === "extension" && await hasSlots()
    && (ext.green !== light.green || ext.roomBg !== light.roomBg),
    `green=${ext.green} roomBg=${ext.roomBg}`);

  // dark表示: ブラック。拡張操作（clear）でも変わらない。
  await setMode("ダーク（ブラック）");
  await sleep(1000);
  const dark = await themeState();
  check("dark mode shows black theme",
    await mode() === "dark" && (dark.green !== light.green || dark.roomBg !== light.roomBg),
    `green=${dark.green} roomBg=${dark.roomBg}`);
  frame = await openPanel();
  await frame.locator("#zip-clear").click();
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().hasData === false,
    null, { timeout: 15000 });
  await sleep(500);
  const darkAfter = await themeState();
  check("extension clear does not change dark display",
    darkAfter.green === dark.green && darkAfter.roomBg === dark.roomBg);

  // clear後のextension表示 = ライト（標準）フォールバック。
  await setMode("拡張着せ替え");
  const fallback = await themeState();
  check("cleared extension mode falls back to standard",
    fallback.green === light.green && fallback.roomBg === light.roomBg
    && await hasSlots(),
    `green=${fallback.green} roomBg=${fallback.roomBg}`);

  // extension表示中の再適用は即時反映、設定画面に名前と解除が出る。
  frame = await openPanel();
  await frame.locator("#zip").setInputFiles(zipPath);
  await page.waitForFunction(
    (g) => getComputedStyle(document.documentElement).getPropertyValue("--green").trim() !== g,
    light.green, { timeout: 15000 }).catch(() => {});
  const ext2 = await themeState();
  check("extension op applies immediately in extension mode",
    ext2.green !== light.green || ext2.roomBg !== light.roomBg,
    `green=${ext2.green} roomBg=${ext2.roomBg}`);
  await page.locator('.ext-panel[data-ext-id="theme"] button', { hasText: "閉じる" }).click().catch(() => {});
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForSelector("text=現在の拡張着せ替え:", { timeout: 15000 });
  check("settings shows extension theme name",
    (await page.locator("body").innerText()).includes("現在の拡張着せ替え:"));
  await page.locator("button", { hasText: "解除" }).first().click();
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().hasData === false,
    null, { timeout: 10000 });
  await sleep(500);
  const cleared = await themeState();
  check("settings clear returns to standard fallback",
    cleared.green === light.green && cleared.roomBg === light.roomBg);

  // reload: extensionモード + ライト（標準）フォールバックが保たれる。
  await page.reload();
  await page.waitForSelector("text=画面表示モード", { timeout: 20000 });
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 20000 });
  check("extension fallback persists after reload", await mode() === "extension");
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
