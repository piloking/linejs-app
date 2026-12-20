// UI structure QA (v0.3.0 official-structure pass): every screen at
// desktop 1280x800 / mobile 390x844 / 360x800, horizontal-overflow and
// collapse checks, GNB tooltip, profile modal, media viewer, scroll-down
// button; then login -> main screens against legy-mock-proxy (bundle
// injection on /sn) when it is reachable.
// Usage: npm run build && npm run build:bookmarklet && node scripts/qa-ui-structure.mjs [legyMockBaseUrl]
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
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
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

async function overflowDetail() {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const bad = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.right <= vw + 2 && r.left >= -2) continue;
      // Skip content inside horizontally scrollable / clipped ancestors
      // (settings menu, picker tabs, media gallery, virtual spacers).
      let clipped = false;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "hidden") { clipped = true; break; }
      }
      if (clipped) continue;
      bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} right=${Math.round(r.right)} left=${Math.round(r.left)} vw=${vw}`);
      if (bad.length >= 4) break;
    }
    return bad.join("; ");
  });
}

const SCREENS = [
  ["chats", "#/chats", ".chat-row"],
  ["room-group", "#/chats/c-group-dev", ".msg-row"],
  ["room-image", "#/chats/c-misaki", ".msg-row"],
  ["friends", "#/friends", ".friendlist-item"],
  ["squares", "#/squares", ".chat-row"],
  ["square-room", "#/squares/s-hobby/m-hobby-talk", ".msg-row"],
  ["add-friend", "#/addFriend", ".add-friend"],
  ["settings-basic", "#/settings/basic", ".settings-pane"],
  ["settings-chats", "#/settings/chats", ".settings-pane"],
  ["settings-friends", "#/settings/friends", ".settings-pane"],
  ["settings-notifications", "#/settings/notifications", ".settings-pane"],
  ["settings-shortcuts", "#/settings/shortcuts", ".settings-pane"],
  ["settings-about", "#/settings/about_line", ".settings-pane"],
  ["settings-connection", "#/settings/connection", ".settings-pane"],
  ["settings-extensions", "#/settings/extensions", ".ext-page"],
  ["notes", "#/notes/group/c-group-dev", ".note-card"],
];
const VIEWPORTS = [
  ["desktop", 1280, 800],
  ["mobile390", 390, 844],
  ["mobile360", 360, 800],
];

try {
  // ---- MockBackend login ----
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.waitForTimeout(600);

  // GNB: tooltip + badge + data-mid rows (desktop)
  const gnb = await page.evaluate(() => ({
    tabs: document.querySelectorAll(".gnb .nav-list .rail-tab").length,
    bottom: document.querySelectorAll(".gnb .nav-bottom-list .rail-tab").length,
    tooltip: document.querySelector(".gnb .rail-tab")?.getAttribute("data-tooltip"),
    badge: document.querySelector(".gnb .badge")?.textContent,
    railWidth: Math.round(document.querySelector(".gnb").getBoundingClientRect().width),
  }));
  check("GNB icon rail + tooltip + badge", gnb.tabs >= 4 && gnb.bottom === 1 && !!gnb.tooltip && !!gnb.badge && gnb.railWidth <= 72, JSON.stringify(gnb));
  const groupRow = await page.evaluate(() => {
    const el = document.querySelector('[data-mid="c-group-dev"]');
    return {
      mute: !!el?.querySelector(".icon-mute"),
      mention: !!el?.querySelector(".mention-mark"),
      date: !!el?.querySelector("time.date"),
      label: el?.getAttribute("aria-label"),
    };
  });
  check("chatlistItem mute/mention/date/aria", groupRow.mute && groupRow.mention && groupRow.date && groupRow.label.includes("通知オフ"), JSON.stringify(groupRow));

  // Profile modal from friends
  await page.evaluate(() => { location.hash = "#/friends"; });
  await page.waitForSelector(".friendlist-item", { timeout: 10000 });
  await page.locator('[data-mid="u-aoi"] .button-friendlist-item').click();
  await page.waitForSelector(".profile-modal", { timeout: 5000 });
  check("profile modal opens", (await page.locator(".profile-modal .profile-name").innerText()).includes("佐藤 葵"));
  await shot("20-profile-modal");
  await page.locator(".profile-modal .button-favorite").click();
  await page.waitForTimeout(300);
  await page.locator(".profile-modal .profile-action", { hasText: "トーク" }).click();
  await page.waitForSelector(".msg-row", { timeout: 10000 });
  check("profile modal chat action opens room", page.url().includes("c-aoi") || (await page.locator(".room-name").innerText()).includes("佐藤"));

  // Media viewer prev/next
  await page.evaluate(() => { location.hash = "#/chats/c-misaki"; });
  await page.waitForSelector(".media-view-button", { timeout: 10000 });
  await page.locator(".media-view-button").first().click();
  await page.waitForSelector(".media-viewer", { timeout: 5000 });
  const viewer = await page.evaluate(() => ({
    info: document.querySelector(".media-info-name")?.textContent,
    counter: document.querySelector(".media-counter")?.textContent?.trim(),
    gallery: document.querySelectorAll(".media-thumb").length,
    confirm: !!document.querySelector(".media-viewer .button-confirm"),
  }));
  check("media viewer info/gallery, OBS off = no download", viewer.info.includes("高橋") && viewer.gallery >= 1 && !viewer.confirm, JSON.stringify(viewer));
  await shot("21-media-viewer");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check("media viewer Esc closes", (await page.locator(".media-viewer").count()) === 0);

  // Members popup + header menu
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".msg-row", { timeout: 10000 });
  await page.locator(".room-name-button").click();
  await page.waitForSelector(".member-list", { timeout: 10000 });
  const memberCount = await page.locator(".member-row").count();
  check("member popup lists members", memberCount >= 3, `${memberCount}`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // Scroll-down button: bulk history so the room actually scrolls.
  await page.goto(`${appBase}/?backend=mock&bulkHistory=300#/chats`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.evaluate(() => { location.hash = "#/chats/c-aoi"; });
  await page.waitForSelector(".msg-row", { timeout: 10000 });
  await page.waitForTimeout(600);
  await page.evaluate(() => { document.querySelector(".room-scroll").scrollTop = 0; });
  await page.waitForSelector(".scroll-down-btn", { timeout: 5000 }).catch(() => {});
  const hasScrollBtn = (await page.locator(".scroll-down-btn").count()) > 0;
  check("scroll-down button appears when scrolled up", hasScrollBtn);
  if (hasScrollBtn) {
    await page.locator(".scroll-down-btn").click();
    await page.waitForTimeout(600);
    const atBottom = await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    });
    check("scroll-down returns to bottom", atBottom);
  }
  const msgAttrs = await page.evaluate(() => {
    const row = document.querySelector(".msg-row[data-message-id][data-mid]");
    return { row: !!row, log: document.querySelector(".room-scroll")?.getAttribute("role") };
  });
  check("message data-message-id/data-mid + role=log", msgAttrs.row && msgAttrs.log === "log");

  // ---- All screens x viewports: overflow / collapse ----
  for (const [vpName, width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    for (const [name, hash, selector] of SCREENS) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForSelector(selector, { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(350);
      const detail = await overflowDetail();
      const visible = await page.locator(selector).first().isVisible().catch(() => false);
      check(`${vpName} ${name} no overflow`, detail === "" && visible, detail || (visible ? "" : "selector not visible"));
      if (vpName === "desktop" && ["chats", "room-group", "friends", "settings-basic"].includes(name)) await shot(`22-${name}`);
      if (vpName === "mobile390" && ["chats", "room-group"].includes(name)) await shot(`23-mobile-${name}`);
    }
    // Mobile bottom tab bar labels visible / desktop icon-only
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.waitForTimeout(400);
    const labelVisible = await page.evaluate(() => {
      const el = document.querySelector(".gnb .rail-label");
      const r = el.getBoundingClientRect();
      return r.width > 10 && r.height > 5;
    });
    check(`${vpName} GNB labels ${width <= 760 ? "visible (bottom tabs)" : "icon-only"}`,
      width <= 760 ? labelVisible : !labelVisible);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Dark theme smoke
  await page.evaluate(() => { location.hash = "#/settings/basic"; });
  await page.waitForSelector(".settings-pane", { timeout: 10000 });
  await page.locator("label", { hasText: "ダークモード" }).click();
  await page.waitForTimeout(400);
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForTimeout(600);
  const darkDetail = await overflowDetail();
  check("dark theme room no overflow", darkDetail === "", darkDetail);
  await shot("24-dark-room");
  await page.evaluate(() => { location.hash = "#/settings/basic"; });
  await page.waitForTimeout(400);
  await page.locator("label", { hasText: "ライトモード" }).click();
  await page.waitForTimeout(300);

  // ---- legy-mock-proxy: bundle injection login -> main screens ----
  let mockUp = false;
  try {
    const res = await fetch(`${mockBase}/sn`, { signal: AbortSignal.timeout(3000) });
    mockUp = res.status > 0;
  } catch { mockUp = false; }
  if (!mockUp) {
    console.log(`SKIP legy-mock-proxy not reachable at ${mockBase}`);
    failures++;
  } else {
    await fetch(`${mockBase}/__mock__/reset`, { method: "POST" }).catch(() => {});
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
    await page.waitForTimeout(1200);
    check("legy-mock QR login -> chats", (await page.locator(".chat-row").count()) > 0);
    await shot("25-mock-chats");
    await page.locator(".chat-row").first().click();
    await page.waitForSelector(".msg-row", { timeout: 15000 });
    await page.waitForTimeout(800);
    const box = page.locator(".composer-input");
    await box.fill("UI更新QA送信");
    await page.locator(".composer-send").click();
    await page.waitForTimeout(1200);
    check("legy-mock room send rendered", (await page.locator(".room-scroll").innerText()).includes("UI更新QA送信"));
    for (const [name, hash, selector] of [
      ["friends", "#/friends", ".friendlist-item"],
      ["squares", "#/squares", ".chat-row"],
      ["addFriend", "#/addFriend", ".add-friend"],
      ["settings", "#/settings/basic", ".settings-pane"],
    ]) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForSelector(selector, { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(600);
      const detail = await overflowDetail();
      check(`legy-mock ${name} renders, no overflow`, detail === "" && (await page.locator(selector).count()) > 0, detail);
    }
    await shot("26-mock-settings");
  }
} finally {
  console.log("page errors:", errors.length ? errors.slice(0, 5) : "(none)");
  if (errors.length) failures++;
  console.log(failures ? `QA FAILURES: ${failures}` : "QA ALL PASS");
  await browser.close();
  server.close();
  process.exit(failures ? 1 : 0);
}
