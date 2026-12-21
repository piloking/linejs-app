// Headless-Chrome QA: mobile bottom bar hides extension custom tabs
// behind the … button; tapping it shows the custom-tab menu.
// Desktop keeps custom tabs in the rail. MockBackend only.
// Usage: npm run build && node scripts/qa-nav-more.mjs
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist", import.meta.url));
await mkdir("/tmp/linejs-app-qa", { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/") path = "/index.html";
    const file = normalize(join(distDir, path));
    if (!file.startsWith(distDir)) throw new Error("traversal");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const { browser, page } = await launchQaBrowser({ viewport: { width: 390, height: 844 } });
try {
  await page.goto(`${base}/?backend=mock`);
  await page.getByRole("tab", { name: "トークン" }).click();
  await page.locator("textarea").fill("mock-token");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await page.waitForSelector(".rail", { timeout: 15000 });

  // Install liff-sample (has a custom tab) through the approval UI.
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 10000 });
  const row = page.locator(".ext-row", { hasText: "LIFFトークン サンプル" }).first();
  await row.getByRole("button", { name: /インストール/ }).click();
  await page.waitForSelector(".popup[role=dialog]", { timeout: 10000 });
  await page.getByRole("button", { name: /承認して/ }).click();
  await page.waitForTimeout(1200);

  const visible = (sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return getComputedStyle(el).display !== "none" && r.width > 0 && r.height > 0;
  }, sel);

  check("mobile: nav-custom-list hidden", !(await visible(".nav-custom-list")));
  check("mobile: … button visible", await visible(".rail-more-tab"));
  check("mobile: custom menu closed initially", !(await visible(".nav-custom-menu")));

  await page.locator(".rail-more-tab").click();
  await page.waitForSelector(".nav-custom-menu", { timeout: 5000 });
  check("mobile: … click shows custom menu", await visible(".nav-custom-menu"));
  const item = page.locator(".nav-custom-menu-item", { hasText: "LIFF" }).first();
  check("mobile: menu lists LIFF tab", (await item.count()) === 1);

  await item.click();
  await page.waitForSelector('.ext-panel[data-ext-id="liff-sample"]', { timeout: 10000 });
  check("mobile: menu item opens panel", true);
  check("mobile: menu closed after click", !(await visible(".nav-custom-menu")));
  await page.screenshot({ path: "/tmp/linejs-app-qa/nav-more-mobile.png" });

  // Desktop: custom tabs back in rail, … button and menu hidden.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(300);
  check("desktop: nav-custom-list visible", await visible(".nav-custom-list"));
  check("desktop: … button hidden", !(await visible(".rail-more-tab")));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
