// v0.8.7 QA: Talk / Square （オープンチャット) unread separation.
// MockBackend only; no screenshots.
//   1. GNB rail badges: Talk tab and Square tab carry separate counts
//   2. document title shows the breakdown, not the sum
//   3. mobile viewport (bottom tab bar = same rail): badges stay split
//   4. Talk reply while the room is closed: only Talk badge grows,
//      browser notification title says トーク
//   5. Square reply likewise: only Square badge grows, notification
//      title says オープンチャット
//   6. Extension popup (stubbed chrome.runtime, as in qa-v084):
//      breakdown line トーク n件 / オープンチャット m件 and the
//      オープンチャット button dispatches the "square" action.
//      The real popup/service-worker badge ("talk/square" + tooltip)
//      needs the extension form, so it is covered by
//      tests/extension.test.ts instead of this script.
// Usage: npm run build && node scripts/qa-unread.mjs [distDir]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = process.argv[2] ?? new URL("../dist/", import.meta.url).pathname;
const extDir = new URL("../extension/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname.startsWith("/ext/")) {
    const file = join(extDir, url.pathname.slice(5));
    if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(await readFile(file)); return;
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

// Record browser notifications; pretend the tab is hidden + granted
// so the app's notification path runs.
await page.addInitScript(() => {
  window.__notifications = [];
  window.Notification = class {
    static permission = "granted";
    constructor(title, options) { window.__notifications.push({ title, options }); }
  };
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
});

const railBadges = () => page.evaluate(() =>
  [...document.querySelectorAll(".rail .rail-tab .badge")].map((b) => b.textContent));
const waitBadges = async (want) => {
  await page.waitForFunction(
    (w) => JSON.stringify(
      [...document.querySelectorAll(".rail .rail-tab .badge")].map((b) => b.textContent),
    ) === JSON.stringify(w),
    want, { timeout: 10000 },
  ).catch(() => {});
  return railBadges();
};

try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.waitForTimeout(800);

  const seed = await railBadges();
  check("GNB badges split Talk/Square", seed.length === 2 && seed.every((n) => Number(n) > 0),
    JSON.stringify(seed));
  const [talk0, square0] = seed.map(Number);
  const title0 = await page.title();
  check("title breakdown (not sum)",
    title0 === `(トーク${talk0}・オープンチャット${square0}) LINE (linejs)`, title0);

  // Mobile bottom tab bar (same rail, CSS layout): badges stay split.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const mobile = await railBadges();
  check("mobile bottom-tab badges split", JSON.stringify(mobile) === JSON.stringify(seed),
    JSON.stringify(mobile));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(300);

  // Talk reply while the room is closed.
  await page.evaluate(() => { location.hash = "#/chats/c-ken"; });
  await page.waitForSelector(".composer-input", { timeout: 10000 });
  await page.locator(".composer-input").fill("未読分離QA");
  await page.locator(".composer-send").click();
  await page.evaluate(() => { location.hash = "#/chats"; });
  const afterTalk = await waitBadges([String(talk0 + 1), String(square0)]);
  check("talk reply grows only Talk badge",
    JSON.stringify(afterTalk) === JSON.stringify([String(talk0 + 1), String(square0)]),
    JSON.stringify(afterTalk));
  const talkNotes = await page.evaluate(() => window.__notifications);
  check("talk notification names トーク",
    talkNotes.length >= 1 && talkNotes.at(-1).title.includes("トーク") &&
    !talkNotes.at(-1).title.includes("オープンチャット"),
    JSON.stringify(talkNotes.at(-1)));

  // Square reply while the room is closed. Opening the room first
  // marks it read, so re-read the badges before sending.
  await page.evaluate(() => { location.hash = "#/squares/s-hobby/m-hobby-talk"; });
  await page.waitForSelector(".composer-input", { timeout: 10000 });
  await page.waitForTimeout(600);
  const beforeSquare = (await railBadges()).map(Number);
  await page.locator(".composer-input").fill("未読分離QA");
  await page.locator(".composer-send").click();
  await page.evaluate(() => { location.hash = "#/squares"; });
  const afterSquare = await waitBadges([String(beforeSquare[0]), String(beforeSquare[1] + 1)]);
  check("square reply grows only Square badge",
    JSON.stringify(afterSquare) ===
      JSON.stringify([String(beforeSquare[0]), String(beforeSquare[1] + 1)]),
    `${JSON.stringify(beforeSquare)} -> ${JSON.stringify(afterSquare)}`);
  const squareNotes = await page.evaluate(() => window.__notifications);
  check("square notification names オープンチャット",
    squareNotes.at(-1)?.title.includes("オープンチャット") &&
    squareNotes.at(-1)?.title.includes("雑談"),
    JSON.stringify(squareNotes.at(-1)));
  const title1 = await page.title();
  check("title breakdown after replies",
    title1 === `(トーク${beforeSquare[0]}・オープンチャット${beforeSquare[1] + 1}) LINE (linejs)`,
    title1);

  // Extension popup render with a stubbed chrome.runtime.
  await page.addInitScript(() => {
    window.__popupActions = [];
    window.chrome = { runtime: { sendMessage: async (m) => {
      if (m.type === "linejs-app:popup-state")
        return { ok: true, state: { unreadTalk: 6, unreadSquare: 4, unread: 10, loggedIn: true, syncStopped: false, appTabOpen: true } };
      window.__popupActions.push(m.action);
      return { ok: true, state: { unreadTalk: 6, unreadSquare: 4, unread: 10, loggedIn: true, syncStopped: false, appTabOpen: true } };
    } } };
  });
  await page.goto(`${appBase}/ext/popup.html`);
  await page.waitForTimeout(500);
  const popupText = await page.locator("body").innerText();
  check("popup breakdown トーク6件 / オープンチャット4件",
    popupText.includes("トーク 6 件") && popupText.includes("オープンチャット 4 件") &&
    !popupText.includes("未読 10"),
    popupText.replace(/\n/g, " | "));
  await page.locator("#square").click();
  await page.waitForTimeout(300);
  check("popup オープンチャット button dispatches square action",
    (await page.evaluate(() => window.__popupActions)).includes("square"));

  check("no page errors", errors.length === 0, errors.join("; ").slice(0, 300));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
