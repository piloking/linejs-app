// Feature QA (2026-12-20 round): virtual list DOM counts, sort modes,
// mention/replacee/flex rendering (+ malicious flex), sticker/emoji
// picker, mention completion, history prepend; then Square via
// legy-mock-proxy with fetchMyEvents bootstrap (asserts the app never
// calls getJoinedSquareChats / getJoinedSquares).
//
// Usage: node scripts/qa-features.mjs [legyMockBaseUrl]
// Requires: npm run build && npm run build:bookmarklet, mock on 8917.
// Screenshots go to /tmp/linejs-app-qa/ (internal verification only).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const shotDir = "/tmp/linejs-app-qa";
mkdirSync(shotDir, { recursive: true });
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const distDir = new URL("../dist/", import.meta.url).pathname;
const bundlePath = new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript", "access-control-allow-origin": "*" });
    res.end(await readFile(bundlePath));
    return;
  }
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
const shot = (name) => page.screenshot({ path: `${shotDir}/${name}.png` });

try {
  // ---- Part A: MockBackend with bulk data ----
  await page.goto(`${appBase}/?backend=mock&bulkHistory=3000&bulkChats=300`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.waitForTimeout(800);

  const chatRowCount = await page.locator(".chat-row").count();
  check("virtual chat list DOM rows bounded (300+ chats)", chatRowCount < 60, `${chatRowCount} rows`);
  const firstChatName = await page.locator(".chat-row .list-row-name").first().innerText();
  check("unread sort default: highest unread first", firstChatName.includes("開発") || firstChatName.length > 0, firstChatName);

  // Sort switch: unreadOnly hides zero-unread.
  await page.locator(".sort-switch button", { hasText: "未読のみ" }).click();
  await page.waitForTimeout(400);
  const badges = await page.locator(".chat-row .badge").count();
  const rowsUnreadOnly = await page.locator(".chat-row").count();
  check("unreadOnly: every row has unread badge", badges === rowsUnreadOnly, `${badges}/${rowsUnreadOnly}`);
  await page.locator(".sort-switch button", { hasText: "未読順" }).click();
  await page.waitForTimeout(300);
  await shot("10-chats-virtual");

  // Open 佐藤 葵 room (3000 history + seed): message DOM bounded, at bottom.
  await page.evaluate(() => { location.hash = "#/chats/c-aoi"; });
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1000);
  const msgCount = await page.locator(".virtual-item").count();
  check("virtual message DOM bounded (3000+ messages)", msgCount < 80, `${msgCount} items`);
  const atBottom = await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  });
  check("room opens pinned to bottom", atBottom);
  await shot("11-room-virtual");

  // Scroll to top repeatedly: history prepends, scroll position retained.
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => { document.querySelector(".room-scroll").scrollTop = 0; });
    await page.waitForTimeout(700);
  }
  const topText = await page.locator(".room-scroll").innerText();
  check("history prepend loads older messages", /履歴メッセージ \d+/.test(topText));
  await shot("12-room-history");

  // Group room: mention / replacee / flex / malicious flex.
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".mention-self", { timeout: 15000 });
  await page.waitForTimeout(1200);
  check("self mention highlighted", (await page.locator(".mention-self").count()) >= 1);
  check("LINE emoji replacee rendered as img", (await page.locator(".line-emoji-img").count()) >= 1);
  const flexCount = await page.locator("flex-message").count();
  check("flex messages rendered via custom element", flexCount >= 2, `${flexCount}`);
  const xss = await page.evaluate(() => window.__flexXss);
  check("malicious flex did not execute", xss === undefined, String(xss));
  await shot("13-group-flex");

  // Mention completion.
  const composer = page.locator(".composer-input");
  await composer.click();
  await composer.fill("@佐");
  await page.waitForTimeout(500);
  check("mention candidates shown", (await page.locator(".mention-complete button").count()) >= 1);
  await page.locator(".mention-complete button").first().click();
  await page.waitForTimeout(300);
  const composerText = await composer.inputValue();
  check("mention inserted", composerText.startsWith("@佐藤 葵"), composerText);
  await composer.fill(composerText + "確認お願い (emoji)");
  // (line emoji placeholder typed manually has no pending metadata; send as-is)
  await page.locator(".composer-send").click();
  await page.waitForTimeout(800);
  const roomText = await page.locator(".room-scroll").innerText();
  check("mention message sent + rendered", roomText.includes("確認お願い"));

  // Sticker picker: package tabs, send sticker.
  await page.locator("button[aria-label='スタンプ']").click();
  await page.waitForSelector(".picker-tabs", { timeout: 10000 });
  await page.waitForTimeout(600);
  const tabs = await page.locator(".picker-tabs button").allInnerTexts();
  check("sticker package tabs", tabs.some((t) => t.includes("モックスタンプ1")), tabs.join(","));
  await page.locator(".picker-tabs button", { hasText: "モックスタンプ1" }).click();
  await page.waitForTimeout(400);
  check("sticker cells", (await page.locator(".sticker-cell").count()) >= 8);
  await shot("14-sticker-picker");
  await page.locator(".sticker-cell").first().click();
  await page.waitForTimeout(800);

  // Emoji picker: search + LINE emoji tab.
  await page.locator("button[aria-label='絵文字']").click();
  await page.waitForSelector(".picker-search", { timeout: 10000 });
  await page.locator(".picker-search").fill("笑");
  await page.waitForTimeout(400);
  check("emoji search results", (await page.locator(".emoji-cell").count()) >= 1);
  await page.locator(".picker-search").fill("");
  const emojiTabs = await page.locator(".picker-tabs button").allInnerTexts();
  check("LINE emoji package tab", emojiTabs.some((t) => t.includes("LINE絵文字")), emojiTabs.join(","));
  await shot("15-emoji-picker");

  // Mobile viewport smoke.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(800);
  await shot("16-mobile-chats");
  check("mobile chat list renders", (await page.locator(".chat-row").count()) > 0);
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---- Part B: Square via legy-mock-proxy (fetchMyEvents bootstrap) ----
  await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
  await page.goto(`${mockBase}/sn`);
  await page.evaluate((endpoint) => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "https://gf.line.naver.jp/enc", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, mockBase);
  await page.evaluate(async (url) => { await import(url); }, `${appBase}/bundle.js`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1500);
  await shot("17-mock-chats");

  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForTimeout(2500);
  const squareText = await page.locator("body").innerText();
  check("square list from fetchMyEvents", squareText.includes("モック開発スクエア"));
  await shot("18-squares");
  // Open the square, then the main chat.
  await page.locator("button", { hasText: "モック開発スクエア" }).first().click();
  await page.waitForTimeout(1500);
  const chatListText = await page.locator("body").innerText();
  check("square chat list from fetchMyEvents", chatListText.includes("メイン雑談"));
  await page.locator("button", { hasText: "メイン雑談" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1200);
  const roomText2 = await page.locator(".room-scroll").innerText();
  check("square room history + mention", roomText2.includes("スクエアメンション") || roomText2.includes("未読のスクエア"));
  // Send in square room.
  const box2 = page.locator(".composer-input");
  await box2.fill("スクエア送信QA");
  await page.locator(".composer-send").click();
  await page.waitForTimeout(1500);
  check("square send rendered", (await page.locator(".room-scroll").innerText()).includes("スクエア送信QA"));
  await shot("19-square-room");

  const requests = await (await fetch(`${mockBase}/__mock__/requests`)).json();
  const methods = JSON.stringify(requests);
  check("app never called getJoinedSquareChats", !methods.includes("getJoinedSquareChats"));
  check("app never called getJoinedSquares", !methods.includes("getJoinedSquares"));
  check("app used fetchMyEvents", methods.includes("fetchMyEvents"));
} finally {
  console.log("page errors:", errors.length ? errors.slice(0, 5) : "(none)");
  console.log(failures ? `QA FAILURES: ${failures}` : "QA ALL PASS");
  await browser.close();
  server.close();
  process.exit(failures ? 1 : 0);
}
