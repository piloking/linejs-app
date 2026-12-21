// Theme store install QA: bundled theme extension panel takes a
// store.line.me product URL, resolves the latest version by icon
// existence checks against dl.shop.line.naver.jp (intercepted here:
// versions 1..3 exist), downloads theme.zip and applies it.
// Usage: node scripts/qa-theme-store.mjs [zip]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const zipPath = process.argv[2]
  ?? fileURLToPath(new URL("../../line-apk-census/theme-download/Theme-aea628c8-7a94-43f3-ae46-61d202cf3c54-61-ANDROID.zip", import.meta.url));
const zipBytes = await readFile(zipPath);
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
      value: { runtime: { id: "qa-theme-store", getURL: (p) => `${base}/${String(p).replace(/^\/+/, "")}` } },
    });
  } catch { /* ignore */ }
}, appBase);

// dl.shop.line.naver.jp mock: versions 1..3 exist, 4+ are 404.
const shopRequests = [];
await page.route("https://dl.shop.line.naver.jp/**", async (route) => {
  const url = new URL(route.request().url());
  shopRequests.push(`${route.request().method()} ${url.pathname}`);
  const m = url.pathname.match(/\/(\d+)\/ANDROID\/(icon_86x123\.png|theme\.zip)$/);
  const version = m ? Number(m[1]) : 0;
  const cors = { "access-control-allow-origin": "*" };
  if (!m || version < 1 || version > 3) {
    await route.fulfill({ status: 404, headers: cors, body: "not found" });
  } else if (m[2] === "theme.zip") {
    await route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/zip" }, body: zipBytes });
  } else {
    await route.fulfill({ status: 200, headers: { ...cors, "content-type": "image/png" }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
  }
});

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  try { await page.waitForSelector(".rail", { timeout: 20000 }); return; } catch { /* login */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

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
  check("approval shows network scope + host", /dl\.shop\.line\.naver\.jp/.test(approval));
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "theme"),
    null, { timeout: 10000 });
  await sleep(500);

  const installed = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await installed.locator("button", { hasText: "パネルを開く" }).first().click();
  const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  await frame.locator("#store-url").waitFor({ timeout: 10000 });
  await frame.locator("#store-url").fill(
    "https://store.line.me/themeshop/product/aea628c8-7a94-43f3-ae46-61d202cf3c54/ja");
  await frame.locator("#store-install").click();
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 30000 });
  await sleep(500);
  const slots = await page.evaluate(() =>
    (document.documentElement.getAttribute("data-theme-images") ?? "").split(/\s+/).filter(Boolean));
  check("store theme applied: image slots", slots.length >= 30, `${slots.length} slots`);
  check("latest version 3 zip fetched",
    shopRequests.some((r) => r.endsWith("/3/ANDROID/theme.zip")), shopRequests.join(" | "));
  check("icon existence checks ran",
    shopRequests.some((r) => r.includes("icon_86x123.png")));
  const status = await frame.locator("#store-status").innerText().catch(() => "");
  check("status shows installed version", /3/.test(status), status);

  await page.reload();
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 15000 });
  check("theme persists after reload", true);
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
  console.log("shop requests:", shopRequests.join(" | "));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
