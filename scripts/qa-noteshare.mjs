// Note-share message QA: POSTNOTIFICATION note shares render as
// normal messages (not system-msg) and tapping opens the note.
// MockBackend seeds: group c-group-dev + square m-hobby-talk.
// Usage: npm run build && node scripts/qa-noteshare.mjs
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

const { browser, page } = await launchQaBrowser({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  async function scrollToNoteCard() {
  for (let i = 0; i < 30; i++) {
    if (await page.locator(".note-share-card").isVisible().catch(() => false)) return;
    await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      if (el) el.scrollTop = Math.max(0, el.scrollTop - 600);
    });
    await sleep(250);
  }
  await page.waitForSelector(".note-share-card", { timeout: 5000 });
}

try { await page.waitForSelector(".rail", { timeout: 5000 }); return; }
  catch { /* login form */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

async function scrollToNoteCard() {
  for (let i = 0; i < 30; i++) {
    if (await page.locator(".note-share-card").isVisible().catch(() => false)) return;
    await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      if (el) el.scrollTop = Math.max(0, el.scrollTop - 600);
    });
    await sleep(250);
  }
  await page.waitForSelector(".note-share-card", { timeout: 5000 });
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();

  // Group (Talk) note share.
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".room-scroll", { timeout: 15000 });
  await sleep(800);
  // system-msg: only the outer span carries the frame (no span>span double frame).
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = 0;
  });
  await page.waitForSelector(".system-msg > span", { timeout: 10000 });
  const sysFrame = await page.evaluate(() => {
    const outer = document.querySelector(".system-msg > span");
    const inner = outer?.querySelector("span");
    if (!outer) return null;
    return {
      outerBg: getComputedStyle(outer).backgroundColor,
      innerBg: inner ? getComputedStyle(inner).backgroundColor : null,
    };
  });
  check("system-msg frame is single (inner span transparent)",
    Boolean(sysFrame) && sysFrame.outerBg !== "rgba(0, 0, 0, 0)"
      && (sysFrame.innerBg === null || sysFrame.innerBg === "rgba(0, 0, 0, 0)"),
    JSON.stringify(sysFrame));
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
  await sleep(400);
  await scrollToNoteCard();
  const groupCard = page.locator(".note-share-card").first();
  check("group note share is a normal bubble, not system-msg",
    await groupCard.evaluate((el) => !el.closest(".system-msg") && Boolean(el.closest(".bubble"))));
  check("group note share shows preview",
    (await groupCard.innerText()).includes("明日のレビューの議題"));
  await groupCard.click();
  await sleep(600);
  check("group note tap opens note detail",
    page.url().includes("#/notes/group/c-group-dev/"), page.url());
  check("note detail author avatar image shown",
    await page.locator(".note-author-button img.avatar").first().isVisible().catch(() => false));
  check("group note detail shows body",
    (await page.locator("body").innerText()).includes("リリース日程の確認"));

  // Square note share.
  await page.evaluate(() => { location.hash = "#/squares/s-hobby/m-hobby-talk"; });
  await page.waitForSelector(".room-scroll", { timeout: 15000 });
  await sleep(800);
  await scrollToNoteCard();
  const squareCard = page.locator(".note-share-card").first();
  check("square note share is a normal bubble, not system-msg",
    await squareCard.evaluate((el) => !el.closest(".system-msg") && Boolean(el.closest(".bubble"))));
  check("square note share shows preview",
    (await squareCard.innerText()).includes("週末登山の持ち物リスト"));
  await squareCard.click();
  await sleep(600);
  check("square note tap opens note detail",
    page.url().includes("#/notes/square/s-hobby/m-hobby-talk/"), page.url());
  check("square note detail shows body",
    (await page.locator("body").innerText()).includes("ヘッドライト"));

  check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
