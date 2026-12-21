// Poll LIFF button QA: group / open-chat 3-dot menu has 「投票」,
// which resolves the liffId via getChatapps (MockBackend) and opens
// the LIFF overlay with NO confirm popup (LINE-provided LIFF).
// Also: a Flex-style poll permanent link executed via paste (the
// noliff-disabled path) opens with NO confirm popup.
// Usage: npm run build && node scripts/qa-poll.mjs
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
  try { await page.waitForSelector(".rail", { timeout: 30000 }); return; }
  catch { /* login form */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

async function iframeContextClaims() {
  const src = await page.locator(".liff-overlay iframe").first()
    .getAttribute("src").catch(() => null);
  if (!src) return null;
  const token = new URL(src).hash.match(/context_token=([^&]+)/)?.[1];
  if (!token) return null;
  const payload = decodeURIComponent(token).split(".")[1];
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

async function openPollFromMenu(label, expected) {
  await page.locator(".button-more").first().click();
  await page.waitForSelector(".room-header-menu", { timeout: 10000 });
  const item = page.locator(".room-header-menu button", { hasText: "投票" });
  check(`${label}: 投票 menu item`, (await item.count()) === 1);
  await item.first().click();
  await page.waitForSelector(".liff-overlay", { timeout: 10000 });
  await sleep(1500);
  const text = await page.locator(".liff-overlay").innerText();
  check(`${label}: no confirm popup`, !text.includes("トークンを発行する")
    && !text.includes("表示する"), text.slice(0, 120));
  check(`${label}: poll liffId shown`, text.includes("1477715170-Pl2JnXpR"),
    text.slice(0, 120));
  // Context is inferred from the room route at click time; the
  // mock contextToken claims carry it (groupId / squareChatId).
  const claims = await iframeContextClaims();
  check(`${label}: route-inferred context`, !!claims
    && claims.type === expected.type
    && claims[expected.key] === expected.mid,
    JSON.stringify(claims));
  await page.locator(".liff-overlay button", { hasText: "閉じる" }).first().click();
  await sleep(500);
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();

  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".room-scroll", { timeout: 15000 });
  await sleep(800);
  await openPollFromMenu("group",
    { type: "group", key: "groupId", mid: "c-group-dev" });

  // Open chat room (squareChat context).
  await page.evaluate(() => { location.hash = "#/squares"; });
  await sleep(1000);
  const squareRow = page.locator(".chat-row").first();
  if (await squareRow.count()) {
    await squareRow.click();
    await sleep(1000);
    const chatRow = page.locator(".chat-row").first();
    if (await chatRow.count()) {
      await chatRow.click();
      await page.waitForSelector(".room-scroll", { timeout: 15000 }).catch(() => {});
      await sleep(800);
      if (await page.locator(".button-more").count()) {
        const hash = await page.evaluate(() => location.hash);
        const squareChatMid = hash.split("/").filter(Boolean).at(-1);
        await openPollFromMenu("square",
          { type: "squareChat", key: "squareChatId", mid: squareChatMid });
      }
    }
  }
  // Flex-embedded poll URI via paste execution (noliff disabled).
  await page.evaluate(() => { location.hash = "#/addFriend"; });
  await page.waitForSelector('input[aria-label="リンクを貼り付けて実行"]', { timeout: 10000 });
  await page.locator('input[aria-label="リンクを貼り付けて実行"]')
    .fill("https://liff.line.me/1477715170-Pl2JnXpR/view/123?chatId=abc");
  await page.locator("button", { hasText: "実行" }).first().click();
  await page.waitForSelector(".liff-overlay", { timeout: 10000 });
  await sleep(1500);
  const linkText = await page.locator(".liff-overlay").innerText();
  check("poll link: no confirm popup", !linkText.includes("トークンを発行する")
    && !linkText.includes("表示する"), linkText.slice(0, 120));
  check("poll link: poll liffId shown", linkText.includes("1477715170-Pl2JnXpR"),
    linkText.slice(0, 120));
  await page.locator(".liff-overlay button", { hasText: "閉じる" }).first().click();
  await sleep(500);

  check("no page errors", pageErrors.length === 0, pageErrors.join("; ").slice(0, 200));
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
