// Theme mode QA: light/dark/extension 3-state theme package switching.
// Apply ZIP to light slot, switch modes in settings, apply dark slot,
// reload persistence. Usage: node scripts/qa-theme-mode.mjs [zip]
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
  const installed = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await installed.locator("button", { hasText: "パネルを開く" }).first().click();
  const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  // 3 slots exist
  for (const id of ["#zip", "#zip-dark", "#zip-ext", "#store-url", "#store-url-dark", "#store-url-ext"]) {
    check(`panel slot ${id}`, await frame.locator(id).count() === 1);
  }
  const hasSlots = () => page.evaluate(() =>
    (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"));
  const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
  // light slot apply (current mode = light)
  await frame.locator('#zip').setInputFiles(zipPath);
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 15000 });
  check("light package applied in light mode", await hasSlots() && await mode() === "light");

  const setMode = async (label) => {
    await page.locator('.ext-panel[data-ext-id="theme"] button', { hasText: "閉じる" }).click().catch(() => {});
    await page.evaluate(() => { location.hash = "#/settings"; });
    await page.waitForSelector("text=画面表示モード", { timeout: 15000 });
    await page.locator("label.radio-row", { hasText: label }).locator("input").click();
    await sleep(400);
  };
  // dark: no package yet -> slots gone, dark fallback
  await setMode("ダークモード（ブラック着せ替え）");
  check("dark mode without package: slots cleared", !(await hasSlots()) && await mode() === "dark");
  // extension: no package yet
  await setMode("拡張着せ替え");
  check("extension mode without package: slots cleared", !(await hasSlots()) && await mode() === "extension");
  // back to light: package returns
  await setMode("ライトモード（標準着せ替え）");
  check("light package returns on switch back", await hasSlots() && await mode() === "light");

  // apply dark slot while in light: must not disturb light display
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const row2 = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await row2.locator("button", { hasText: "パネルを開く" }).first().click();
  const frame2 = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  await frame2.locator('#zip-dark').setInputFiles(zipPath);
  await sleep(1500);
  check("dark slot apply does not disturb light", await hasSlots() && await mode() === "light");
  await setMode("ダークモード（ブラック着せ替え）");
  check("dark package applied in dark mode", await hasSlots() && await mode() === "dark");

  // reload persistence (dark mode + packages)
  await page.reload();
  await page.waitForSelector("text=画面表示モード", { timeout: 20000 });
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 15000 });
  check("dark package persists after reload", await mode() === "dark");
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
