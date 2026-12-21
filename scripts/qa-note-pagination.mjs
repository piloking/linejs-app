// Note list pagination QA: the seeded group list exceeds one page
// (NOTE_PAGE_SIZE=20; 5 recent + 20 old seed notes), scrolling the
// notes list to the bottom appends the older page, and scrolling
// again at the end adds nothing.
// Usage: npm run build && node scripts/qa-note-pagination.mjs
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(join(distDir, "index.html"))) {
  console.error("missing dist/index.html -> npm run build");
  process.exit(1);
}
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  const file = normalize(join(distDir, path === "/" ? "/index.html" : decodeURIComponent(path)));
  if (!file.startsWith(distDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

// Short viewport: a full first page must overflow, so the next
// page is fetched by scrolling (not the near-bottom prefetch).
const { browser, page } = await launchQaBrowser({ viewport: { width: 1280, height: 600 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

async function login() {
  // The QA browser profile may already hold a mock session; the
  // login form can flash briefly before auto-login replaces it.
  try {
    await page.waitForSelector("text=トークルーム検索", { timeout: 45000 });
    return;
  } catch { /* login form */ }
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector("text=トークルーム検索", { timeout: 60000 });
}

const cardCount = () => page.locator(".note-card").count();
async function scrollNotesToBottom() {
  await page.evaluate(() => {
    const el = document.querySelector(".notes-body");
    if (el) el.scrollTop = el.scrollHeight;
  });
  await sleep(700);
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();

  await page.evaluate(() => { location.hash = "#/notes/group/c-group-dev"; });
  await page.waitForSelector(".note-card", { timeout: 15000 });
  await sleep(500);
  check("first page is exactly NOTE_PAGE_SIZE cards", (await cardCount()) === 20,
    `count=${await cardCount()}`);
  check("oldest seed note not on first page",
    !(await page.locator(".notes-body").innerText()).includes("過去のノート 20"));

  await scrollNotesToBottom();
  const after = await cardCount();
  check("scroll to bottom appends older page", after > 20, `count=${after}`);
  check("oldest seed note now shown",
    (await page.locator(".notes-body").innerText()).includes("過去のノート 20"));
  const titles = await page.locator(".note-card-title").allInnerTexts();
  check("no duplicate cards after append", new Set(titles).size === titles.length,
    `cards=${titles.length} unique=${new Set(titles).size}`);

  await scrollNotesToBottom();
  check("end of list: further scrolling adds nothing", (await cardCount()) === after,
    `count=${await cardCount()}`);

  check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
