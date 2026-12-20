// v0.8.7 QA: emoji/sticker picker + list right-click overlays.
//   1. Emoji picker is LINE emoji (sticon) packages only: no Unicode
//      categories / search / recent; clicking a LINE emoji inserts
//      "(emoji)" into the composer.
//   2. Sticker picker package tabs -> sticker images -> click sends
//      and the sticker renders as an own message; combination
//      (アレンジ) picker also lists sticker images.
//   3. Right-click overlays on friend / chat / Square / SquareChat
//      rows: target-name header + action items, Esc closes, outside
//      click closes, left-click navigation still works. Keepメモ row
//      header checked when present.
//   4. Mock image URLs point at the real stickershop CDN, so loads
//      can fail (e.g. the fake mock-emoji-1 sticon package). Image
//      checks therefore judge img element presence + src shape;
//      actual load success/failure is reported separately as INFO,
//      never as a picker FAIL.
// MockBackend (?backend=mock), dist/ served as-is (no rebuild).
// No screenshots.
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

const { browser, page } = await launchQaBrowser({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(10000);

const pageErrors = [];
const consoleErrors = [];
const stickerNet = { responses: new Map(), failed: [] };
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("response", (r) => {
  if (!r.url().includes("stickershop.line-scdn.net")) return;
  stickerNet.responses.set(r.status(), (stickerNet.responses.get(r.status()) ?? 0) + 1);
});
page.on("requestfailed", (r) => {
  if (!r.url().includes("stickershop.line-scdn.net")) return;
  stickerNet.failed.push(`${r.failure()?.errorText ?? "?"} ${r.url()}`);
});

let failures = 0;
let passes = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (ok) passes++; else failures++;
};
const info = (name, detail = "") => console.log(`INFO ${name}${detail ? ` (${detail})` : ""}`);

async function section(name, fn) {
  console.log(`--- ${name} ---`);
  try {
    await fn();
  } catch (e) {
    check(`${name}: section completed without exception`, false, String(e).split("\n")[0].slice(0, 240));
  }
}

async function login() {
  await page.goto(`${appBase}/?backend=mock`);
  try {
    await page.locator(".chat-row").first().waitFor({ timeout: 4000 });
    return;
  } catch { /* need login */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
}

async function gotoHash(hash, selector) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  if (selector) await page.waitForSelector(selector, { timeout: 10000 });
  await page.waitForTimeout(400);
}

const hashNow = () => page.evaluate(() => location.hash);

/** Virtual lists: scroll the list pane down if the row is not rendered yet. */
async function ensureRow(locator) {
  if ((await locator.count()) === 0) {
    await page.evaluate(() => {
      const el = document.querySelector(".list-scroll");
      if (el) el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(600);
  }
  await locator.first().scrollIntoViewIfNeeded().catch(() => {});
  return locator.first();
}

async function clickComposerButton(ariaLabel, fallbackIndex) {
  const byLabel = page.locator(`.composer-actions button[aria-label="${ariaLabel}"]`);
  if ((await byLabel.count()) > 0) { await byLabel.first().click(); return; }
  await page.locator(".composer-actions .composer-btn").nth(fallbackIndex).click();
}

const imgInfo = (selector) => page.evaluate((sel) =>
  [...document.querySelectorAll(sel)].map((img) => ({
    src: img.getAttribute("src") ?? "",
    complete: img.complete,
    naturalWidth: img.naturalWidth,
    visibility: img.style.visibility,
  })), selector);

async function waitImgsSettled(selector, timeout = 6000) {
  await page.waitForFunction(
    (sel) => [...document.querySelectorAll(sel)].every((img) => img.complete),
    selector, { timeout },
  ).catch(() => { /* pending (e.g. lazy below fold) is reported, not fatal */ });
}

/** Load outcome is INFO only: mock URLs hit the real CDN and may 404. */
function reportImgLoad(label, imgs) {
  const loaded = imgs.filter((i) => i.naturalWidth > 0).length;
  const failed = imgs.filter((i) => i.complete && i.naturalWidth === 0).length;
  const pending = imgs.filter((i) => !i.complete).length;
  info(`${label}: img load outcome (network, not picker判定)`,
    `total=${imgs.length} loaded=${loaded} failed=${failed} pending=${pending}`);
}

const STICON_SRC = /^https:\/\/stickershop\.line-scdn\.net\/sticonshop\/v1\/sticon\/[^/]+\/android\/\d+\.png$/;
const STICKER_SRC = /^https:\/\/stickershop\.line-scdn\.net\/stickershop\/v1\/sticker\/\d+\/android\/sticker\.png$/;
// Media cache (v0.9.0) may serve sticker images as blob: object URLs.
const STICKER_SRC_OR_CACHED = (src) => STICKER_SRC.test(src) || src.startsWith("blob:");

// ---- right-click overlay helpers ------------------------------------

const overlayState = () => page.evaluate(() => {
  const el = document.querySelector(".list-menu-overlay");
  if (!el) return null;
  return {
    header: el.querySelector(".list-menu-header")?.textContent?.trim() ?? "",
    ariaLabel: el.getAttribute("aria-label") ?? "",
    items: [...el.querySelectorAll("button[role='menuitem']")].map((b) => b.textContent.trim()),
  };
});

async function waitOverlayGone() {
  return page.waitForFunction(
    () => !document.querySelector(".list-menu-overlay"), null, { timeout: 3000 },
  ).then(() => true).catch(() => false);
}

async function openOverlay(label, locator, expectedHeader, expectedItems) {
  const row = await ensureRow(locator);
  await row.click({ button: "right" });
  await page.waitForSelector(".list-menu-overlay", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(300);
  const st = await overlayState();
  check(`${label}: right-click overlay shows`, st !== null,
    st ? `header="${st.header}" items=[${st.items.join(", ")}]` : "no .list-menu-overlay");
  if (!st) return null;
  check(`${label}: overlay header is target name`, st.header === expectedHeader,
    `header="${st.header}" expected="${expectedHeader}" aria-label="${st.ariaLabel}"`);
  const missing = expectedItems.filter((i) => !st.items.includes(i));
  check(`${label}: overlay action items`, missing.length === 0,
    missing.length ? `missing=[${missing.join(", ")}] items=[${st.items.join(", ")}]` : st.items.join(", "));
  return st;
}

/** Open -> Esc closes -> reopen -> outside click closes. */
async function testOverlay(label, locator, expectedHeader, expectedItems) {
  const st = await openOverlay(label, locator, expectedHeader, expectedItems);
  if (!st) return;
  await page.keyboard.press("Escape");
  check(`${label}: Esc closes overlay`, await waitOverlayGone());
  const st2 = await openOverlay(`${label} (reopen)`, locator, expectedHeader, expectedItems);
  if (!st2) return;
  // Bottom-right corner: backdrop, well outside the clamped menu.
  await page.mouse.click(1260, 780);
  check(`${label}: outside click closes overlay`, await waitOverlayGone());
}

try {
  await login();
  check("mock login -> chat list", (await page.locator(".chat-row").count()) > 0);

  // ---- 1. Emoji picker: LINE emoji only ------------------------------
  await section("1. emoji picker (LINE emoji only)", async () => {
    await gotoHash("#/chats", ".chat-row");
    const row = await ensureRow(page.locator('.chat-row[data-mid="c-aoi"]'));
    await row.click();
    await page.waitForSelector(".composer-input", { timeout: 10000 });
    await page.waitForTimeout(600);
    const title = await page.locator(".room-title").first().innerText().catch(() => "");
    check("talk room opened (left click)", (await hashNow()).includes("c-aoi") && title.includes("佐藤 葵"),
      `hash=${await hashNow()} title="${title.trim()}"`);

    await clickComposerButton("絵文字", 3);
    await page.waitForSelector(".picker-emoji", { timeout: 10000 });
    await page.waitForFunction(
      () => document.querySelectorAll(".picker-emoji .line-emoji-cell").length > 0,
      null, { timeout: 10000 },
    ).catch(() => {});
    await page.waitForTimeout(400);

    const state = await page.evaluate(() => {
      const picker = document.querySelector(".picker-emoji");
      return {
        ariaLabel: picker?.getAttribute("aria-label") ?? "",
        tabs: [...document.querySelectorAll(".picker-emoji .picker-tabs button")]
          .map((b) => b.textContent.trim()),
        inputs: picker?.querySelectorAll("input").length ?? -1,
        searchEls: picker?.querySelectorAll(".picker-search, [class*='search']").length ?? -1,
        categoryEls: picker?.querySelectorAll("[class*='categor']").length ?? -1,
        text: picker?.textContent ?? "",
        cellTexts: [...document.querySelectorAll(".picker-emoji .line-emoji-cell")]
          .map((b) => b.textContent.trim()),
        cellCount: document.querySelectorAll(".picker-emoji .line-emoji-cell").length,
      };
    });
    check("emoji picker is LINE emoji picker", state.ariaLabel === "LINE絵文字",
      `aria-label="${state.ariaLabel}" tabs=[${state.tabs.join(", ")}]`);
    check("no Unicode category/search/recent UI",
      state.inputs === 0 && state.searchEls === 0 && state.categoryEls === 0 &&
      !state.tabs.includes("最近") &&
      !/スマイリー|カテゴリ|検索/.test(state.text),
      `inputs=${state.inputs} searchEls=${state.searchEls} categoryEls=${state.categoryEls} tabs=[${state.tabs.join(", ")}]`);
    check("no Unicode emoji glyphs in picker (img-only cells)",
      !/\p{Extended_Pictographic}/u.test(state.text) &&
      state.cellTexts.every((t) => t === ""),
      `cellTexts=[${state.cellTexts.join("|")}]`);
    check("LINE emoji package tab present", state.tabs.some((t) => t.includes("LINE絵文字")),
      state.tabs.join(", "));

    await waitImgsSettled(".picker-emoji .line-emoji-cell img");
    const imgs = await imgInfo(".picker-emoji .line-emoji-cell img");
    check("LINE emoji images listed (img elements)", state.cellCount >= 8 && imgs.length === state.cellCount,
      `cells=${state.cellCount} imgs=${imgs.length}`);
    check("LINE emoji img src shape (sticon CDN)",
      imgs.length > 0 && imgs.every((i) => STICON_SRC.test(i.src)),
      imgs[0]?.src ?? "(none)");
    reportImgLoad("LINE emoji picker", imgs);

    await page.locator(".picker-emoji .line-emoji-cell").first().click();
    await page.waitForFunction(
      () => document.querySelector(".composer-input")?.value.includes("(emoji)"),
      null, { timeout: 5000 },
    ).catch(() => {});
    const composerValue = await page.locator(".composer-input").inputValue();
    check("clicking LINE emoji inserts (emoji) into composer",
      composerValue.includes("(emoji)"), `composer="${composerValue}"`);
    await page.locator(".composer-input").fill("");
  });

  // ---- 2. Sticker picker + combination -------------------------------
  await section("2. sticker picker / send / combination", async () => {
    const ownBefore = await imgInfo(".msg-row.own .sticker-img");
    await clickComposerButton("スタンプ", 1);
    await page.waitForSelector('.picker[aria-label="スタンプ"]', { timeout: 10000 });
    await page.waitForFunction(
      () => [...document.querySelectorAll(".picker-tabs button")]
        .some((b) => b.textContent.includes("モックスタンプ1")),
      null, { timeout: 10000 },
    ).catch(() => {});
    const tabs = await page.locator(".picker-tabs button").allInnerTexts();
    check("sticker package tabs (recent/favorites/packages, no emoji package)",
      tabs.includes("最近") && tabs.includes("お気に入り") &&
      tabs.some((t) => t.includes("モックスタンプ1")) &&
      tabs.some((t) => t.includes("モックスタンプ2")) &&
      !tabs.some((t) => t.includes("LINE絵文字")),
      tabs.join(", "));

    await page.locator(".picker-tabs button", { hasText: "モックスタンプ1" }).first().click();
    await page.waitForFunction(
      () => document.querySelectorAll(".picker-grid-sticker .sticker-cell").length >= 8,
      null, { timeout: 10000 },
    ).catch(() => {});
    await waitImgsSettled(".picker-grid-sticker .sticker-cell img");
    const imgs = await imgInfo(".picker-grid-sticker .sticker-cell img");
    check("sticker images listed (img elements)", imgs.length >= 8, `imgs=${imgs.length}`);
    check("sticker img src shape (stickershop CDN)",
      imgs.length > 0 && imgs.every((i) => STICKER_SRC.test(i.src)),
      imgs[0]?.src ?? "(none)");
    reportImgLoad("sticker picker", imgs);

    // Send sticker 3 (seed own stickers: none in this room).
    await page.locator('.picker-grid-sticker .sticker-cell[aria-label="スタンプ 3"]').first().click();
    await page.waitForFunction(
      () => [...document.querySelectorAll(".msg-row.own .sticker-img")]
        .some((img) => (img.getAttribute("src") ?? "").includes("/sticker/3/")),
      null, { timeout: 10000 },
    ).catch(() => {});
    await page.waitForTimeout(400);
    const ownAfter = await imgInfo(".msg-row.own .sticker-img");
    const pickerGone = (await page.locator(".picker").count()) === 0;
    check("clicking sticker sends it and it renders as own message",
      ownAfter.length === ownBefore.length + 1 &&
      ownAfter.some((i) => i.src.includes("/sticker/3/") && STICKER_SRC.test(i.src)),
      `own sticker imgs ${ownBefore.length} -> ${ownAfter.length}, src=${ownAfter.at(-1)?.src ?? "(none)"}`);
    check("picker closes after sticker send", pickerGone);
    await waitImgsSettled(".msg-row.own .sticker-img");
    reportImgLoad("sent sticker message", await imgInfo(".msg-row.own .sticker-img"));

    // Combination (アレンジ): images from both mock packages (8+8).
    await clickComposerButton("スタンプアレンジ", 2);
    await page.waitForSelector(".picker-combination", { timeout: 10000 });
    await page.waitForFunction(
      () => document.querySelectorAll(".picker-combination .sticker-cell").length > 0,
      null, { timeout: 10000 },
    ).catch(() => {});
    await waitImgsSettled(".picker-combination .sticker-cell img", 4000);
    const combImgs = await imgInfo(".picker-combination .sticker-cell img");
    check("combination picker lists sticker images",
      combImgs.length >= 16 && combImgs.every((i) => STICKER_SRC_OR_CACHED(i.src)),
      `imgs=${combImgs.length} first=${combImgs[0]?.src ?? "(none)"}`);
    reportImgLoad("combination picker", combImgs);
    await page.locator(".picker-combination .sticker-cell").first().click();
    await page.waitForTimeout(400);
    const canvasImgs = await imgInfo(".combination-canvas .combination-item");
    const combText = await page.locator(".picker-combination").innerText().catch(() => "");
    check("combination canvas accepts a sticker",
      canvasImgs.length === 1 && STICKER_SRC_OR_CACHED(canvasImgs[0].src) && combText.includes("1 / 6"),
      `canvasImgs=${canvasImgs.length} src=${canvasImgs[0]?.src ?? "(none)"}`);
    await clickComposerButton("スタンプアレンジ", 2);
    await page.waitForTimeout(300);
    check("combination picker closes on toggle",
      (await page.locator(".picker-combination").count()) === 0);
  });

  // ---- 3a. Friends list overlay --------------------------------------
  await section("3a. friends list right-click overlay", async () => {
    await gotoHash("#/friends", ".friendlist-item");
    await testOverlay("friend row (佐藤 葵)",
      page.locator('div.friendlist-item[data-mid="u-aoi"]'),
      "佐藤 葵",
      // buddy.btn.chat in messages_ja.json is 「トーク」 (not the fallback).
      ["トーク", "プロフィール表示", "お気に入りに追加", "midをコピー"]);
    await testOverlay("self profile row",
      page.locator('.profile-row[data-mid="u-self"]'),
      "自分（モック）",
      ["プロフィール表示", "midをコピー"]);
    // Left-click navigation: friend row's トーク button opens the room.
    const kenRow = await ensureRow(page.locator('div.friendlist-item[data-mid="u-ken"]'));
    await kenRow.locator("button", { hasText: "トーク" }).first().click();
    await page.waitForSelector(".composer-input", { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    const title = await page.locator(".room-title").first().innerText().catch(() => "");
    check("friends: left-click トーク opens talk room",
      (await hashNow()).includes("c-ken") && title.includes("鈴木 健"),
      `hash=${await hashNow()} title="${title.trim()}"`);
  });

  // ---- 3b. Chat list overlay (+ Keepメモ) -----------------------------
  await section("3b. chat list right-click overlay", async () => {
    await gotoHash("#/chats", ".chat-row");
    await testOverlay("chat row (開発チーム)",
      page.locator('.chat-row[data-mid="c-group-dev"]'),
      "開発チーム",
      ["開く", "既読にする", "ノートを開く", "midをコピー"]);
    const keepRow = page.locator('.chat-row[data-mid="u-self"]');
    if ((await keepRow.count()) > 0 || (await ensureRow(keepRow), (await keepRow.count()) > 0)) {
      const keepText = await keepRow.first().innerText().catch(() => "");
      check("Keepメモ row present in chat list", keepText.includes("Keepメモ"),
        keepText.replace(/\n/g, " | ").slice(0, 80));
      await testOverlay("Keepメモ row", keepRow, "Keepメモ", ["開く", "midをコピー"]);
    } else {
      info("Keepメモ row not present in mock chat list; header check skipped");
    }
    const row = await ensureRow(page.locator('.chat-row[data-mid="c-misaki"]'));
    await row.click();
    await page.waitForSelector(".composer-input", { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    const title = await page.locator(".room-title").first().innerText().catch(() => "");
    check("chats: left-click row opens talk room",
      (await hashNow()).includes("c-misaki") && title.includes("高橋 美咲"),
      `hash=${await hashNow()} title="${title.trim()}"`);
  });

  // ---- 3c. Square / SquareChat overlays -------------------------------
  await section("3c. Square / SquareChat right-click overlays", async () => {
    await gotoHash("#/squares", ".chat-row");
    await testOverlay("Square row (趣味の広場（モック）)",
      page.locator('.chat-row[data-mid="s-hobby"]'),
      "趣味の広場（モック）",
      ["開く", "midをコピー"]);
    const sqRow = await ensureRow(page.locator('.chat-row[data-mid="s-hobby"]'));
    await sqRow.click();
    await page.waitForSelector('.chat-row[data-mid="m-hobby-talk"]', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(500);
    check("Square: left-click row opens SquareChat list",
      (await hashNow()) === "#/squares/s-hobby" &&
      (await page.locator('.chat-row[data-mid="m-hobby-talk"]').count()) > 0,
      `hash=${await hashNow()}`);

    await testOverlay("SquareChat row (雑談)",
      page.locator('.chat-row[data-mid="m-hobby-talk"]'),
      "雑談",
      ["開く", "既読にする", "ノートを開く", "midをコピー"]);
    const chatRow = await ensureRow(page.locator('.chat-row[data-mid="m-hobby-talk"]'));
    await chatRow.click();
    await page.waitForSelector(".composer-input", { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(600);
    const title = await page.locator(".room-title").first().innerText().catch(() => "");
    check("SquareChat: left-click row opens room",
      (await hashNow()) === "#/squares/s-hobby/m-hobby-talk" && title.includes("雑談"),
      `hash=${await hashNow()} title="${title.trim()}"`);
  });
} catch (e) {
  check("fatal: QA run completed", false, String(e).split("\n")[0].slice(0, 240));
} finally {
  const statusSummary = [...stickerNet.responses.entries()]
    .map(([s, n]) => `${s}x${n}`).join(", ") || "none";
  info("stickershop CDN responses (network)", statusSummary);
  info("stickershop CDN request failures (network)",
    stickerNet.failed.length
      ? `${stickerNet.failed.length} e.g. ${stickerNet.failed[0]}`
      : "none");
  const uniqConsole = [...new Set(consoleErrors)];
  info("console errors", uniqConsole.length
    ? uniqConsole.slice(0, 5).join(" || ").slice(0, 400)
    : "none");
  check("no page errors (JS exceptions)", pageErrors.length === 0,
    pageErrors.slice(0, 3).join(" || ").slice(0, 300) || "none");
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES (${passes} PASS)` : `ALL PASS (${passes} PASS)`);
process.exit(failures ? 1 : 0);
