// Reply QA (2026-12-21, v0.8.7): official-form reply display (quote
// kinds / missing original / sticker form / own colors), quote jump +
// shake + return bar through the virtual list, double-click start +
// one-time toast, composer band, menu restriction, sticker relation,
// media send without relation, Keepメモ, and incoming-event rendering
// in an open room (Talk + Square). MockBackend (?backend=mock), dist
// build required. No screenshots.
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
const scrollRoom = async (top) => {
  await page.evaluate((t) => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = t === "bottom" ? el.scrollHeight : t;
  }, top);
  await page.waitForTimeout(450);
};

try {
  await page.setViewportSize({ width: 1100, height: 420 });
  await page.goto(`${appBase}/?backend=mock`);
  await page.evaluate(() => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: "legy-jp.line-apps.com", endpoint: "http://127.0.0.1:8917",
      legyMode: "never", legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "", backendKind: "mock",
    }));
    localStorage.removeItem("linejs-app:reply-doubleclick-toast-shown");
  });
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });

  // Keepメモ: self 1:1 chat in the list + room title.
  check("Keepメモ in chat list", (await bodyText()).includes("Keepメモ"));
  await page.evaluate(() => { location.hash = "#/chats/u-self"; });
  await page.waitForSelector(".room-name", { timeout: 10000 });
  await page.waitForTimeout(600);
  check("Keepメモ room title",
    (await page.locator(".room-name").first().innerText()).includes("Keepメモ"));

  // Group room with reply seeds of every quoted kind.
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);

  // Sweep the virtual list top -> bottom collecting quote kinds.
  const seen = new Map();
  let fileMenuChecked = false;
  await scrollRoom(0);
  for (let step = 0; step < 24; step++) {
    const found = await page.evaluate(() =>
      [...document.querySelectorAll(".bubble-reply")].map((b) => ({
        kind: b.getAttribute("data-quoted-kind"),
        quote: b.querySelector(".reply-origin")?.textContent ?? "",
        body: b.querySelector(".reply-body")?.textContent ?? "",
        quoteIsButton: b.querySelector(".reply-origin")?.tagName === "BUTTON",
        thumb: b.querySelector("[data-thumb-kind]")?.getAttribute("data-thumb-kind") ?? null,
        videoOverlay: Boolean(b.querySelector(".reply-origin-video-overlay")),
        stickerForm: b.classList.contains("bubble-reply-sticker"),
        own: b.classList.contains("bubble-own"),
        bg: getComputedStyle(b).backgroundColor,
        radius: getComputedStyle(b).borderTopLeftRadius,
      })));
    for (const f of found) seen.set(`${f.kind}:${f.quote}:${f.body}`, f);
    if (!fileMenuChecked) {
      const fileRow = page.locator(".msg-row", { hasText: "資料.pdf" }).first();
      if (await fileRow.count()) {
        await fileRow.click({ button: "right" });
        await page.waitForTimeout(500);
        const menu = await page.locator(".msg-menu").first().innerText().catch(() => "");
        check("no リプライ menu item for file message", !menu.includes("リプライ"), menu.replace(/\n/g, " "));
        fileMenuChecked = true;
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }
    }
    const atEnd = await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      if (!el) return true;
      const before = el.scrollTop;
      el.scrollTop = before + el.clientHeight * 0.6;
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 4 && before > 0;
    });
    await page.waitForTimeout(450);
    if (atEnd) break;
  }
  const kinds = new Set([...seen.values()].map((f) => f.kind));
  check("quoted kinds text/image/video/sticker/file/audio/missing",
    ["text", "image", "video", "sticker", "file", "audio", "missing"].every((k) => kinds.has(k)),
    [...kinds].join(","));
  const missing = [...seen.values()].filter((f) => f.kind === "missing");
  check("unsent/missing original: plain 元のメッセージはありません, non-button",
    missing.length >= 2 && missing.every((f) => !f.quoteIsButton && f.quote.includes("元のメッセージはありません")),
    `${missing.length}`);
  const videoQuote = [...seen.values()].find((f) => f.kind === "video");
  check("video quote thumbnail + overlay", videoQuote?.thumb === "video" && videoQuote?.videoOverlay);
  const imageQuote = [...seen.values()].find((f) => f.kind === "image");
  check("image quote thumbnail", imageQuote?.thumb === "image");
  const fileQuote = [...seen.values()].find((f) => f.kind === "file");
  check("file quote: no thumbnail, kind wording", fileQuote?.thumb === null && fileQuote.quote.includes("[ファイル]"));
  check("sticker reply form present", [...seen.values()].some((f) => f.stickerForm));
  const ownQuote = [...seen.values()].find((f) => f.own && !f.stickerForm);
  check("own reply bubble #c3f69d / radius 17.5px",
    ownQuote?.bg === "rgb(195, 246, 157)" && ownQuote?.radius === "17.5px",
    `${ownQuote?.bg} ${ownQuote?.radius}`);
  const otherQuote = [...seen.values()].find((f) => !f.own && !f.stickerForm);
  check("other reply bubble #efefef", otherQuote?.bg === "rgb(239, 239, 239)", otherQuote?.bg);

  // Jump: from the bottom, click own reply's quote; the original is
  // outside the virtual window and must be scrolled to + shaken.
  await scrollRoom("bottom");
  const originalInDom = await page.evaluate(() =>
    [...document.querySelectorAll(".msg-row")].some((r) => r.textContent?.includes("リプライ確認用の元メッセージ")));
  const ownRow = page.locator(".msg-row", { hasText: "自分のリプライです" }).first();
  await ownRow.locator("button.reply-origin").click();
  let shaken = false;
  for (let i = 0; i < 20 && !shaken; i++) {
    await page.waitForTimeout(150);
    shaken = await page.evaluate(() =>
      [...document.querySelectorAll(".msg-row.reply-shake")]
        .some((r) => r.textContent?.includes("リプライ確認用の元メッセージ")));
  }
  check("quote click jumps (virtual scroll) + shakes original", shaken,
    `originalInDomBefore=${originalInDom}`);
  const bar = page.locator(".reply-return-bar");
  check("return bar visible", await bar.count() === 1
    && (await bar.innerText()).includes("元のメッセージに戻る"));
  await bar.click();
  await page.waitForTimeout(700);
  check("return bar goes back and hides",
    await page.locator(".reply-return-bar").count() === 0
    && await page.locator(".msg-row", { hasText: "自分のリプライです" }).count() >= 1);

  // Double-click start + one-time toast + band shape.
  await scrollRoom("bottom");
  const lastReply = page.locator(".msg-row", { hasText: "LINE絵文字引用への返信です" }).first();
  await lastReply.dblclick();
  await page.waitForTimeout(600);
  check("double-click starts reply (band)", await page.locator(".reply-target").count() === 1);
  check("double-click toast shown once (first)",
    (await bodyText()).includes("リプライするにはメッセージをダブルクリックしてください"));
  const bandHeight = await page.evaluate(() =>
    document.querySelector(".reply-target")?.getBoundingClientRect().height);
  check("composer band height 50px", bandHeight === 50, `${bandHeight}`);
  await page.locator(".room-notice button").first().click().catch(() => {});
  await page.locator(".reply-target-close").click();
  await page.waitForTimeout(400);
  await lastReply.dblclick();
  await page.waitForTimeout(600);
  check("double-click toast not shown again",
    await page.locator(".reply-target").count() === 1
    && !(await bodyText()).includes("リプライするにはメッセージをダブルクリックしてください"));

  // Sticker send carries relation.
  const stickerRepliesBefore = await page.locator(".bubble-reply-sticker").count();
  await page.locator('[aria-label="スタンプ"]').first().click();
  await page.waitForTimeout(800);
  await page.locator(".picker-tabs button", { hasText: "モックスタンプ1" }).first().click();
  await page.waitForTimeout(500);
  await page.locator(".sticker-cell").first().click();
  await page.waitForTimeout(1000);
  check("sticker send: relation bubble + band cleared",
    await page.locator(".bubble-reply-sticker").count() > stickerRepliesBefore
    && await page.locator(".reply-target").count() === 0);

  // Media send carries no relation, only clears the target.
  await scrollRoom("bottom");
  await page.locator(".msg-row", { hasText: "LINE絵文字引用への返信です" }).first().dblclick();
  await page.waitForTimeout(500);
  check("band re-armed for media check", await page.locator(".reply-target").count() === 1);
  const png1px = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  );
  await page.locator(".file-input-hidden").setInputFiles({
    name: "qa-reply.png", mimeType: "image/png", buffer: png1px,
  });
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForFunction(() => !document.querySelector(".upload-list"), { timeout: 15000 });
  await page.waitForTimeout(800);
  const mediaRelation = await page.evaluate(() => {
    const img = document.querySelector('.room-scroll img[alt="qa-reply.png"]');
    const bubble = img?.closest(".bubble");
    return bubble ? bubble.hasAttribute("data-reply-to") : null;
  });
  check("media send: no relation, band cleared",
    mediaRelation === false && await page.locator(".reply-target").count() === 0,
    `data-reply-to=${mediaRelation}`);

  // Incoming event renders in the open Talk room (mock auto-reply).
  const composer = page.locator(".composer-input");
  await composer.fill("新着描画チェック");
  await page.locator(".composer-send").click();
  await page.waitForTimeout(3500);
  const talkText = await bodyText();
  check("incoming auto-reply rendered in open Talk room",
    ["了解！", "なるほど", "OK、確認したよ", "ありがとう！", "あとで詳しく"].some((t) => talkText.includes(t)));

  // Square: reply send (kept feature) + incoming event rendering.
  await page.evaluate(() => { location.hash = "#/squares/s-hobby/m-hobby-talk"; });
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.locator(".msg-row", { hasText: "山に登る予定です" }).first().dblclick();
  await page.waitForTimeout(500);
  check("Square double-click reply band", await page.locator(".reply-target").count() === 1);
  await page.locator(".composer-input").fill("Squareリプライ送信");
  await page.locator(".composer-send").click();
  await page.waitForTimeout(1000);
  check("Square reply quote rendered",
    await page.locator(".bubble-reply", { hasText: "Squareリプライ送信" }).count() >= 1);
  await page.waitForTimeout(3000);
  const squareText = await bodyText();
  check("incoming auto-reply rendered in open Square room",
    ["了解！", "なるほど", "OK、確認したよ", "ありがとう！", "あとで詳しく"].some((t) => squareText.includes(t)));

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 200));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
process.exit(failures ? 1 : 0);
