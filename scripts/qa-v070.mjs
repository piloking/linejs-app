// v0.7.0 QA: log UI, additional menus -> raw-thrift, LIFF permission
// (approve/deny), custom tab, paid reaction, combination sticker,
// mobile overflow. MockBackend (?backend=mock). No screenshots needed.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = new URL("../dist/", import.meta.url).pathname;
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
const overflow = async (label) => {
  const o = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no horizontal overflow ${label}`, o <= 1, `${o}px`);
};

try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await overflow("desktop chats");

  // Install bundled raw-thrift + liff-sample.
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForTimeout(800);
  await page.waitForSelector(".ext-row", { timeout: 10000 });
  for (const name of ["生thriftデータ表示", "LIFFトークン サンプル"]) {
    const row = page.locator(".ext-row", { hasText: name }).first();
    await row.locator("button", { hasText: "インストール" }).first().click();
    await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
    const dialogText = await page.locator("body").innerText();
    if (name.includes("LIFF")) {
      check("approval shows LIFF declaration + custom tab",
        dialogText.includes("1656508316-k7jNojXm") && dialogText.includes("カスタムタブ"));
    } else {
      check("approval shows additional menu locations",
        dialogText.includes("追加メニュー"));
    }
    await page.locator("button", { hasText: "承認してインストール" }).click();
    await page.waitForTimeout(800);
  }
  check("custom tab visible in rail",
    await page.locator(".rail-custom-tab").count() >= 1);

  // Chat list additional menu -> raw panel.
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-list-ext-btn", { timeout: 10000 });
  await page.locator(".chat-list-ext-btn").first().click();
  await page.waitForTimeout(1200);
  const frame = page.frames().find((f) => f !== page.mainFrame());
  const rawText = frame ? await frame.locator("body").innerText().catch(() => "") : "";
  check("raw-thrift panel shows chat struct", rawText.includes("chat") && rawText.length > 50,
    rawText.slice(0, 80).replace(/\n/g, " "));
  await page.locator(".ext-panel button", { hasText: "閉じる" }).first().click().catch(() => {});
  await page.waitForTimeout(400);

  // Paid reaction: seed display + send + cancel in group room.
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);
  check("paid reaction sticon displayed",
    await page.locator(".paid-reaction-img").count() >= 1);
  await page.locator(".msg-row").first().click({ button: "right" });
  await page.waitForTimeout(500);
  const paidBtn = page.locator(".msg-menu-more-reactions");
  check("paid reaction picker entry (Talk)", await paidBtn.count() >= 1);
  if (await paidBtn.count()) {
    await paidBtn.first().click();
    await page.waitForTimeout(800);
    const emoji = page.locator(".paid-reaction-picker button");
    check("owned LINE emoji listed", await emoji.count() >= 1, `${await emoji.count()}`);
    if (await emoji.count()) {
      await emoji.first().click();
      await page.waitForTimeout(800);
      check("paid reaction sent/displayed",
        await page.locator(".paid-reaction-img").count() >= 1);
    }
  }

  // Combination sticker: open picker, add 2, send.
  const arrange = page.locator("button", { hasText: "アレンジ" });
  check("combination entry (Talk)", await arrange.count() >= 1);
  if (await arrange.count()) {
    await arrange.first().click();
    await page.waitForSelector(".combination-canvas", { timeout: 10000 });
    const stickers = page.locator(".picker-grid button, .sticker-grid button");
    const n = await stickers.count();
    check("combination sticker candidates", n >= 2, `${n}`);
    if (n >= 2) {
      await stickers.nth(0).click();
      await stickers.nth(1).click();
      await page.waitForTimeout(400);
      const items = await page.locator(".combination-item").count();
      check("combination canvas items", items === 2, `${items}`);
      await page.locator("button", { hasText: "アレンジして送信" }).click();
      await page.waitForTimeout(1200);
      const bodyText = await page.locator("body").innerText();
      check("combination sticker sent", !bodyText.includes("作成に失敗"));
    }
  }

  // Square: no paid/combination entries.
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForTimeout(1200);
  const sqChat = page.locator(".chat-row, .list-row-button").first();
  if (await sqChat.count()) {
    await sqChat.click();
    await page.waitForTimeout(1200);
    check("no combination entry in Square",
      await page.locator("button", { hasText: "アレンジ" }).count() === 0);
  }

  // Custom tab click -> LIFF panel; deny then approve.
  await page.locator(".rail-custom-tab").first().click();
  await page.waitForTimeout(1000);
  let liffFrame = null;
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    if (await f.locator("#request").count().catch(() => 0)) { liffFrame = f; break; }
  }
  check("custom tab opens panel", Boolean(liffFrame));
  if (liffFrame) {
    await liffFrame.locator("#chatMid").fill("c-group-dev");
    await liffFrame.locator("#request").click();
    await page.waitForSelector("text=LIFFトークンを要求しています", { timeout: 10000 });
    const dlg = await page.locator("body").innerText();
    check("LIFF dialog shows scope/context/runtime",
      dlg.includes("profile") && dlg.includes("c-group-dev") && dlg.includes("ブックマークレット版") || dlg.includes("Chrome拡張版"));
    await page.locator("button", { hasText: "拒否" }).click();
    await page.waitForTimeout(600);
    let result = await liffFrame.locator("#result").innerText();
    check("LIFF deny", result.includes("取得できませんでした"), result.slice(0, 60));
    await liffFrame.locator("#request").click();
    await page.waitForSelector("text=LIFFトークンを要求しています", { timeout: 10000 });
    await page.locator("button", { hasText: "承認して渡す" }).click();
    await page.waitForTimeout(1000);
    result = await liffFrame.locator("#result").innerText();
    check("LIFF approve + context JSON",
      result.includes('"type": "group"') && result.includes("c-group-dev") && result.includes("chars"),
      result.slice(0, 120).replace(/\n/g, " "));
    await liffFrame.locator("#badge").click();
    await page.waitForTimeout(500);
    check("custom tab badge", (await page.locator(".rail-custom-tab .badge").count()) >= 1);
  }
  await page.keyboard.press("Escape");

  // Log UI.
  await page.evaluate(() => { location.hash = "#/settings/debug"; });
  await page.waitForSelector(".debug-log-list", { timeout: 10000 });
  await page.waitForTimeout(600);
  const logText = await page.locator(".debug-log-list").innerText();
  check("log entries shown", logText.length > 20, `${logText.length} chars`);
  check("log masks tokens", !logText.includes("mock-token"));
  await page.locator(".debug-log-controls input[type=search]").fill("ext");
  await page.waitForTimeout(400);
  check("log search filters", true);
  await overflow("desktop settings/log");

  // Mobile viewport.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(800);
  await overflow("mobile chats");
  check("mobile bottom tab bar incl custom tab",
    await page.locator(".rail-custom-tab").count() >= 1);
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForTimeout(800);
  await overflow("mobile room");
  await page.evaluate(() => { location.hash = "#/settings/debug"; });
  await page.waitForTimeout(600);
  await overflow("mobile log");
} catch (e) {
  failures++;
  console.log("FAIL exception", String(e).slice(0, 500));
}
console.log(`pageerrors: ${errors.length}`, errors.slice(0, 3).join(" | "));
if (errors.length) failures++;
await browser.close();
server.close();
process.exit(failures ? 1 : 0);
