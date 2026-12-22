// Headless-Chrome QA: OpenChat creation UI on mobile (390px) and
// desktop (1280px). The entry button in the Squares list header must
// be visible/tappable on mobile, and the creation form (#/squares/create)
// must take the full width (not be squeezed out by the 100%-wide list
// pane), accept input, and reach the create button. MockBackend only.
// Usage: npm run build && node scripts/qa-square-create-mobile.mjs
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

// Rect + computed display of the first element matching `sel`, or null.
const measure = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    display: cs.display, visibility: cs.visibility,
    x: Math.round(r.x), y: Math.round(r.y),
    width: Math.round(r.width), height: Math.round(r.height),
    viewportWidth: window.innerWidth,
  };
}, sel);
const inViewport = (m) => Boolean(m) && m.display !== "none" && m.visibility !== "hidden"
  && m.width > 0 && m.height > 0 && m.x >= 0 && m.x + m.width <= m.viewportWidth + 1;

const { browser, page } = await launchQaBrowser({ viewport: { width: 390, height: 844 } });
try {
  await page.goto(`${base}/?backend=mock`);
  await page.getByRole("tab", { name: "トークン" }).click();
  await page.locator("textarea").fill("mock-token");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await page.waitForSelector(".rail", { timeout: 15000 });

  // --- Mobile: entry button in the Squares list header ---
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".list-pane", { timeout: 10000 });
  const entry = page.locator(".list-header button", { hasText: "オープンチャットを作成" }).first();
  await entry.waitFor({ timeout: 10000 });
  const entryMobile = await measure(page, ".list-header button");
  check("mobile: create entry button visible in viewport", inViewport(entryMobile), JSON.stringify(entryMobile));

  await entry.click();
  await page.waitForSelector(".square-create", { timeout: 10000 });
  await page.waitForTimeout(300);
  const formMobile = await measure(page, ".square-create");
  check("mobile: create form visible in viewport", inViewport(formMobile) && formMobile.width >= 300, JSON.stringify(formMobile));
  const nameMobile = await measure(page, '.square-create input[aria-label="オープンチャット名"]');
  check("mobile: name input visible in viewport", inViewport(nameMobile), JSON.stringify(nameMobile));
  await page.screenshot({ path: "/tmp/linejs-app-qa/square-create-mobile.png" });

  // Input + create button reachable (mock creation navigates away).
  await page.locator('.square-create input[aria-label="オープンチャット名"]').fill("QAオープンチャット");
  const createBtn = page.locator(".square-create-actions button", { hasText: "作成する" }).first();
  check("mobile: create button enabled after input", await createBtn.isEnabled());
  await createBtn.scrollIntoViewIfNeeded();
  const createMobile = await measure(page, ".square-create-actions .btn-primary");
  check("mobile: create button visible in viewport", inViewport(createMobile), JSON.stringify(createMobile));
  await createBtn.click();
  await page.waitForFunction(() => !document.querySelector(".square-create"), null, { timeout: 10000 });
  check("mobile: mock creation completes and leaves the form", true, await page.evaluate(() => location.hash));

  // --- Desktop: list + form side by side still works ---
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".list-pane", { timeout: 10000 });
  const entryDesktop = page.locator(".list-header button", { hasText: "オープンチャットを作成" }).first();
  await entryDesktop.waitFor({ timeout: 10000 });
  check("desktop: create entry button visible", inViewport(await measure(page, ".list-header button")));
  await entryDesktop.click();
  await page.waitForSelector(".square-create", { timeout: 10000 });
  await page.waitForTimeout(300);
  const formDesktop = await measure(page, ".square-create");
  const listDesktop = await measure(page, ".list-pane");
  check("desktop: create form visible beside list",
    inViewport(formDesktop) && formDesktop.width >= 300 && inViewport(listDesktop),
    `form=${JSON.stringify(formDesktop)} list=${JSON.stringify(listDesktop)}`);
  await page.screenshot({ path: "/tmp/linejs-app-qa/square-create-desktop.png" });
  await page.locator(".square-create-actions button", { hasText: "キャンセル" }).first().click();
  await page.waitForFunction(() => !document.querySelector(".square-create"), null, { timeout: 10000 });
  check("desktop: cancel returns to list", true);
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
