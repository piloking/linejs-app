// Notail bubble QA: extension theme mode + real theme ZIP, open a
// talk room with consecutive messages, dump computed border-image
// geometry for tail vs notail bubbles and screenshot internally.
// Usage: node scripts/qa-theme-notail.mjs [zip] [screenshotPath]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const zipPath = process.argv[2]
  ?? fileURLToPath(new URL("../../line-apk-census/theme-download/Theme-aea628c8-7a94-43f3-ae46-61d202cf3c54-61-ANDROID.zip", import.meta.url));
const shotPath = process.argv[3] ?? "/tmp/qa-theme-notail.png";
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
      value: { runtime: { id: "qa-theme-notail", getURL: (p) => `${base}/${String(p).replace(/^\//, "")}` } },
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

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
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
  await frame.locator("#zip").waitFor({ timeout: 10000 });
  await frame.locator("#zip").setInputFiles(zipPath);
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 15000 });
  await sleep(500);
  await page.locator('.ext-panel[data-ext-id="theme"] .ext-panel-header button').click();
  await sleep(300);

  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".talk-room", { timeout: 15000 });
  await sleep(1000);
  // Consecutive own messages -> 2nd/3rd are notail.
  for (const text of ["しっぽ確認1", "しっぽ無し確認2、少し長めのテキストです", "3通目"]) {
    await page.locator(".composer-input").fill(text);
    await page.locator(".composer-send").click();
    await sleep(400);
  }
  await sleep(600);

  const report = await page.evaluate(() => {
    const root = document.documentElement;
    const rootCs = getComputedStyle(root);
    const vars = {};
    for (const slot of ["bubble-own", "bubble-other", "bubble-own-notail", "bubble-other-notail"]) {
      vars[slot] = {
        slice: rootCs.getPropertyValue(`--${slot}-slice`).trim(),
        width: rootCs.getPropertyValue(`--${slot}-width`).trim(),
        borderWidth: rootCs.getPropertyValue(`--${slot}-border-width`).trim(),
        padding: rootCs.getPropertyValue(`--${slot}-padding`).trim(),
        img: rootCs.getPropertyValue(`--img-${slot}`).trim().slice(0, 24),
      };
    }
    const bubbles = [...document.querySelectorAll(".bubble-img")].map((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        cls: el.className.replace(/\s+/g, " "),
        text: (el.textContent ?? "").trim().slice(0, 24),
        w: Math.round(r.width), h: Math.round(r.height),
        slice: cs.borderImageSlice, width: cs.borderImageWidth,
        padding: cs.padding,
      };
    });
    return { vars, bubbles };
  });
  console.log(JSON.stringify(report, null, 1));
  const notail = report.bubbles.filter((b) => b.cls.includes("bubble-notail"));
  check("notail bubbles rendered", notail.length > 0, `${notail.length}/${report.bubbles.length}`);
  // Regression: consecutive (notail) bubbles must keep the tail
  // bubble's height (a smaller tail-side slice/width used to push
  // the corner arc into the stretch region, distort the border,
  // and shrink the bubble).
  const first = report.bubbles.find((b) => b.text === "しっぽ確認1");
  const third = report.bubbles.find((b) => b.text === "3通目");
  check("notail height matches tail height",
    Boolean(first && third && first.h === third.h),
    `tail h=${first?.h} notail h=${third?.h}`);
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
  await page.screenshot({ path: shotPath });
  console.log(`screenshot: ${shotPath}`);
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
