// Friend-add QA: LINE ID search / ti/p link / raw ticket paste ->
// ProfileModal -> 友だち追加 -> friend list. MockBackend only
// (mock_stranger / mock-user-ticket-1 seeds); no screenshots, no
// real-server connection. Auto-search must never auto-add.
// Usage: npm run build && node scripts/qa-add-friend.mjs [distDir]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = process.argv[2] ?? new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = join(distDir, path);
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });

  await page.evaluate(() => { location.hash = "#/addFriend"; });
  await page.waitForSelector(".add-friend-search input", { timeout: 10000 });
  const idInput = page.locator(".add-friend-search input").first();
  const pasteInput = page.locator(".add-friend-search input").nth(1);

  // Unknown LINE ID: generic error, no modal.
  await idInput.fill("nobody-qa");
  await page.locator(".add-friend-search button[type=submit]").first().click();
  await page.waitForSelector("text=ユーザーが見つかりませんでした", { timeout: 10000 });
  check("unknown ID error, no modal",
    await page.locator(".profile-modal").count() === 0);

  // LINE ID search -> profile modal with add button (not auto-added).
  await idInput.fill("mock_stranger");
  await page.locator(".add-friend-search button[type=submit]").first().click();
  await page.waitForSelector(".profile-modal .profile-add-friend-button", { timeout: 10000 });
  check("ID search opens profile with add button",
    (await page.locator(".profile-modal").innerText()).includes("非友達ユーザー（モック）"));
  await page.locator(".profile-modal .profile-close").click();
  await page.waitForTimeout(300);

  // ti/p link paste: searchId fails, ticket fallback resolves.
  await pasteInput.fill("https://line.me/ti/p/mock-user-ticket-1");
  await page.locator(".add-friend-search button[type=submit]").nth(1).click();
  await page.waitForSelector(".profile-modal .profile-add-friend-button", { timeout: 10000 });
  check("ti/p ticket link auto-searches (no auto-add)", true);
  await page.locator(".profile-modal .profile-close").click();
  await page.waitForTimeout(300);

  // Raw ticket paste -> add -> 友だちになりました + トーク button.
  await pasteInput.fill("mock-user-ticket-1");
  await page.locator(".add-friend-search button[type=submit]").nth(1).click();
  await page.waitForSelector(".profile-modal .profile-add-friend-button", { timeout: 10000 });
  await page.locator(".profile-modal .profile-add-friend-button").click();
  await page.waitForSelector(".profile-add-friend-done", { timeout: 10000 });
  check("add flips to 友だちになりました",
    (await page.locator(".profile-add-friend-done").innerText()).includes("友だちになりました")
    && await page.locator(".profile-modal .profile-chat-button").count() === 1
    && await page.locator(".profile-modal .profile-add-friend-button").count() === 0);
  await page.locator(".profile-modal .profile-close").click();
  await page.waitForTimeout(300);

  // Friend list now contains the added user.
  await page.evaluate(() => { location.hash = "#/friends"; });
  await page.waitForSelector('.friendlist-item[data-mid="u-stranger"]', { timeout: 10000 });
  check("added user appears in friend list", true);
} catch (e) {
  check("qa flow completed", false, String(e).slice(0, 300));
}

check("no page errors", errors.length === 0, errors.join("; ").slice(0, 300));
await browser.close();
server.close();
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
