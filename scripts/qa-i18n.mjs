// i18n QA (2026-12-21, v0.8.7): keyed display strings render identically
// in ja, switch to English with locale=en, params (%1) substitute in
// reply-quote kind wording, and empty-string pack values (ko) fall back
// instead of rendering blank. MockBackend (?backend=mock), dist build
// required. No screenshots.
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
const bodyText = () => page.locator("body").innerText();
const goto = async (hash) => {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(700);
};

try {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.goto(`${appBase}/?backend=mock`);
  await page.evaluate(() => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: "legy-jp.line-apps.com", endpoint: "http://127.0.0.1:8917",
      legyMode: "never", legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "", backendKind: "mock",
    }));
    localStorage.setItem("linejs-app:ui", JSON.stringify({ locale: "ja" }));
  });
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });

  // ja: keyed strings identical to the previous hardcoded wording.
  let text = await bodyText();
  check("ja tabs トーク/オープンチャット", text.includes("トーク") && text.includes("オープンチャット"));
  check("ja sort 最終更新順", text.includes("最終更新順"));
  await goto("#/squares");
  const jaPlaceholder = await page.locator("input[placeholder]").first().getAttribute("placeholder").catch(() => null);
  check("ja square search placeholder", jaPlaceholder === "オープンチャットを検索", jaPlaceholder);
  await goto("#/chats/c-group-dev");
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(600);
  check("ja room notes aria-label ノート", await page.locator('button[aria-label="ノート"]').count() >= 1);
  await page.locator('button[aria-label="その他の操作"]').last().click();
  await page.waitForSelector(".room-header-menu", { timeout: 5000 }).catch(() => {});
  text = await page.locator(".room-header-menu").first().innerText().catch(() => "");
  check("ja header menu メンバー/ノート", text.includes("メンバー") && text.includes("ノート"), text.replace(/\n/g, " "));
  await page.keyboard.press("Escape");
  check("ja send aria-label 送信", await page.locator('button[aria-label="送信"]').count() >= 1);

  // Switch locale to en through the settings select.
  await goto("#/settings/basic");
  await page.locator("select").first().selectOption("en");
  await page.waitForTimeout(800);
  await goto("#/chats");
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  text = await bodyText();
  check("en tabs Chats/OpenChat", text.includes("Chats") && text.includes("OpenChat"));
  check("en sort Last updated, no 最終更新順", text.includes("Last updated") && !text.includes("最終更新順"));
  await goto("#/squares");
  const enPlaceholder = await page.locator("input[placeholder]").first().getAttribute("placeholder").catch(() => null);
  check("en square search placeholder", enPlaceholder === "Search for OpenChats", enPlaceholder);
  await goto("#/chats/c-group-dev");
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(600);
  check("en room notes aria-label Notes", await page.locator('button[aria-label="Notes"]').count() >= 1);
  await page.locator('button[aria-label="その他の操作"]').last().click();
  await page.waitForSelector(".room-header-menu", { timeout: 5000 }).catch(() => {});
  text = await page.locator(".room-header-menu").first().innerText().catch(() => "");
  check("en header menu Members/Notes", text.includes("Members") && text.includes("Notes"), text.replace(/\n/g, " "));
  await page.keyboard.press("Escape");
  check("en send aria-label Send", await page.locator('button[aria-label="Send"]').count() >= 1);
  check("en back aria-label Back", await page.locator('button[aria-label="Back"]').count() >= 1);

  // Params: reply-quote kind wording substitutes %1 (sender name) in en.
  const quoteSet = new Set();
  for (let step = 0; step < 24; step++) {
    for (const q of await page.evaluate(() =>
      [...document.querySelectorAll(".bubble-reply")].map((b) => b.textContent ?? ""))) quoteSet.add(q);
    const atEnd = await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      if (!el) return true;
      const before = el.scrollTop;
      el.scrollTop = before + el.clientHeight * 0.6;
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 4 && before > 0;
    });
    await page.waitForTimeout(350);
    if (atEnd) break;
  }
  const quotes = [...quoteSet];
  check("en quote params substituted (sent a sticker/photo or You sent)",
    quotes.some((q) => /sent (a|an) (sticker|photo|audio file)/.test(q)) && quotes.every((q) => !q.includes("%1")),
    quotes.join(" | ").slice(0, 200));

  // Empty-string pack values fall back (ja), never blank: serve a ko pack
  // with the OpenChat tab key emptied, then switch to ko.
  const ko = JSON.parse(await readFile(join(distDir, "i18n/messages_ko.json"), "utf8"));
  ko["menu.menubar.view.openchat"] = "";
  ko["menu.menubar.view.chat"] = "";
  await page.route("**/i18n/messages_ko.json", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(ko) }));
  await goto("#/settings/basic");
  await page.locator("select").first().selectOption("ko");
  await page.waitForTimeout(1000);
  await goto("#/chats");
  await page.waitForTimeout(600);
  text = await bodyText();
  check("ko empty values fall back to ja tab labels",
    text.includes("オープンチャット") && text.includes("トーク"));

  check("no page errors", errors.length === 0, errors.join("; ").slice(0, 200));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
