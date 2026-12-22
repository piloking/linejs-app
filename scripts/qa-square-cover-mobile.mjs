// Headless-Chrome QA: native OpenChat cover (invite join screen,
// #/squares/cover?ticket=...) on mobile (390px) and desktop (1280px).
// On mobile the cover must take the full width (not be squeezed out
// by the 100%-wide list pane, same fold as the create form) and the
// join button must be reachable; on desktop list + cover stay side
// by side. MockBackend only (mock-ticket-joinable seed).
// Usage: npm run build && node scripts/qa-square-cover-mobile.mjs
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

  // --- Mobile: cover via invite ticket route ---
  await page.evaluate(() => { location.hash = "#/squares/cover?ticket=mock-ticket-joinable"; });
  await page.waitForSelector(".square-cover-join-button", { timeout: 10000 });
  await page.waitForTimeout(300);
  const coverMobile = await measure(page, ".square-cover");
  check("mobile: cover visible in viewport full width",
    inViewport(coverMobile) && coverMobile.width >= 300, JSON.stringify(coverMobile));
  const titleMobile = await measure(page, ".square-cover-title");
  check("mobile: cover title visible in viewport", inViewport(titleMobile), JSON.stringify(titleMobile));
  const listMobile = await measure(page, ".list-pane");
  check("mobile: list pane folded away", !listMobile || listMobile.display === "none",
    JSON.stringify(listMobile));
  await page.screenshot({ path: "/tmp/linejs-app-qa/square-cover-mobile.png" });

  // Join button reachable and opens the join popup.
  const joinBtn = page.locator(".square-cover-join-button").first();
  await joinBtn.scrollIntoViewIfNeeded();
  const joinMobile = await measure(page, ".square-cover-join-button");
  check("mobile: join button visible in viewport", inViewport(joinMobile) && joinMobile.width >= 300, JSON.stringify(joinMobile));
  await joinBtn.click();
  await page.waitForTimeout(500);
  const popupVisible = await page.evaluate(() =>
    Boolean(document.querySelector(".popup, .modal, [role='dialog']")));
  check("mobile: join popup opens", popupVisible);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // --- Desktop: list + cover side by side still works ---
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".list-pane", { timeout: 10000 });
  await page.evaluate(() => { location.hash = "#/squares/cover?ticket=mock-ticket-joinable"; });
  await page.waitForSelector(".square-cover-join-button", { timeout: 10000 });
  await page.waitForTimeout(300);
  const coverDesktop = await measure(page, ".square-cover");
  const listDesktop = await measure(page, ".list-pane");
  check("desktop: cover visible beside list",
    inViewport(coverDesktop) && coverDesktop.width >= 300 && inViewport(listDesktop),
    `cover=${JSON.stringify(coverDesktop)} list=${JSON.stringify(listDesktop)}`);
  const joinDesktop = await measure(page, ".square-cover-join-button");
  check("desktop: join button visible in viewport", inViewport(joinDesktop), JSON.stringify(joinDesktop));
  await page.screenshot({ path: "/tmp/linejs-app-qa/square-cover-desktop.png" });
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
