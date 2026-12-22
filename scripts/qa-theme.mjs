// Theme ZIP QA: install bundled theme extension on MockBackend,
// apply a real distributed theme ZIP through its panel file input
// in extension theme mode, check CSS variables / image slots /
// bubble image mode, reload (persistence), then clear (falls back
// to the standard theme). Usage: node scripts/qa-theme.mjs [zip]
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
for (const name of ["theme-basic.js", "theme-black.js"]) {
  const body = await readFile(new URL(`../themes/${name}`, import.meta.url), "utf8");
  await page.route(`https://piloking.github.io/linejs-app/${name}`, (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body }));
}
await page.addInitScript((base) => {
  if (window.top !== window) return;
  try {
    localStorage.setItem("linejs-app:ui", JSON.stringify({ theme: "extension" }));
  } catch { /* ignore */ }
  try {
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: { runtime: { id: "qa-theme", getURL: (p) => `${base}/${String(p).replace(/^\//, "")}` } },
    });
  } catch { /* ignore */ }
}, appBase);

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  try { await page.waitForSelector(".rail", { timeout: 5000 }); return; } catch { /* login */ }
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
  const approval = await page.locator("body").innerText();
  check("approval shows ui.themeImages scope", /テーマ画像|themeImages/.test(approval));
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "theme"),
    null, { timeout: 10000 });
  await sleep(500);

  const installed = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await installed.locator("button", { hasText: "パネルを開く" }).first().click();
  const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  await frame.locator('#zip').waitFor({ timeout: 10000 });
  await frame.locator('#zip').setInputFiles(zipPath);
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 15000 });
  await sleep(500);
  const applied = await themeState();
  check("theme ZIP applied: image slots", applied.slots.length >= 30, `${applied.slots.length} slots`);
  check("bubble-own is blob url", applied.bubbleOwn.includes("blob:"), applied.bubbleOwn);
  check("color variables applied", applied.roomBg !== "" && applied.green !== "",
    `--room-bg=${applied.roomBg} --green=${applied.green}`);
  const railBg = () => page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector(".rail"));
    return { image: cs.backgroundImage, color: cs.backgroundColor };
  });
  const desktopRail = await railBg();
  check("desktop vertical nav: solid color, no theme image",
    desktopRail.image === "none" && desktopRail.color !== "rgba(0, 0, 0, 0)",
    JSON.stringify(desktopRail));
  const desktopIcon = await page.evaluate(() => {
    const el = document.querySelector(".nav-list-item .rail-icon > *");
    const r = el?.getBoundingClientRect();
    return r ? { width: r.width, height: r.height } : null;
  });
  check("desktop nav icon is 50x50",
    desktopIcon?.width === 50 && desktopIcon?.height === 50, JSON.stringify(desktopIcon));
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(300);
  const mobileRail = await railBg();
  check("mobile horizontal nav: theme image kept",
    mobileRail.image.includes("blob:"), JSON.stringify(mobileRail));
  await page.setViewportSize({ width: 1400, height: 900 });
  await sleep(300);

  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".talk-room", { timeout: 15000 });
  await sleep(800);
  const bubble = await page.evaluate(() => {
    const el = document.querySelector(".bubble-img");
    return el ? getComputedStyle(el).borderImageSource.slice(0, 30) : null;
  });
  check("bubble image mode in talk room", Boolean(bubble?.includes("blob:")), String(bubble));

  await page.reload();
  await login();
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 15000 });
  check("theme persists after reload", true);

  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const row2 = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await row2.locator("button", { hasText: "パネルを開く" }).first().click();
  const frame2 = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  await frame2.locator("button", { hasText: "テーマZIPを解除" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().hasData === false,
    null, { timeout: 10000 });
  await sleep(500);
  // clear後は標準着せ替えへフォールバック（スロットは標準のもの）。
  check("theme cleared, standard fallback shown",
    (await themeState()).slots.includes("bubble-own"));
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
