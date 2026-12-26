// RICH (17) / CONTACT (13) display QA: contact cards (friend /
// non-friend / vCard), rich image map + tap areas, broken-markup
// fallback. MockBackend seeds in c-group-dev; the rich image host
// is intercepted so QA needs no external network.
// Usage: npm run build && node scripts/qa-rich-contact.mjs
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
// Rich seed image: serve locally, never hit the real host.
await page.route("https://placehold.co/**", (route) => route.fulfill({
  contentType: "image/svg+xml",
  body: "<svg xmlns='http://www.w3.org/2000/svg' width='1040' height='650'>"
    + "<rect width='100%' height='100%' fill='#06c755'/></svg>",
}));

async function login() {
  try { await page.waitForSelector(".rail", { timeout: 5000 }); return; }
  catch { /* login form */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

async function scrollToBottom() {
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
  await sleep(600);
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".room-scroll", { timeout: 15000 });
  await sleep(800);
  await scrollToBottom();

  const cards = page.locator("button.contact-card");
  check("contact cards render (friend/non-friend/vCard)",
    (await cards.count()) === 3, `count=${await cards.count()}`);
  check("rich image map renders with 4 tap areas",
    (await page.locator(".rich-message img.rich-draw").count()) === 1
      && (await page.locator("button.rich-listener").count()) === 4);
  check("broken rich falls back to ALT_TEXT",
    (await page.locator("body").innerText()).includes("[リッチメッセージ] 壊れたリッチ（モック）"));

  // sendMessage quadrant (bottom-left listener): notice, no send.
  await page.locator("button.rich-listener").nth(2).click();
  await sleep(400);
  check("sendMessage action is not sent (notice)",
    (await page.locator(".room-notice").innerText().catch(() => ""))
      .includes("送信しません"));

  // Non-friend contact card -> getProfileByMid -> ProfileModal.
  await cards.nth(1).click();
  await sleep(600);
  check("non-friend contact tap opens profile modal",
    (await page.locator(".profile-modal .profile-name").innerText().catch(() => ""))
      .includes("非友達ユーザー"));
  // CONTACT -> ProfileModal must connect to the friend-add button
  // (feature B app-registered handler; TalkRoom passes no prop).
  const addButton = page.locator(".profile-modal .profile-add-friend-button");
  check("contact profile modal has 友だち追加 button",
    (await addButton.count()) === 1);
  await addButton.click();
  await sleep(600);
  check("contact profile add flips to 友だちになりました",
    (await page.locator(".profile-modal").innerText().catch(() => ""))
      .includes("友だちになりました"));
  await page.keyboard.press("Escape");
  await sleep(400);

  // vCard card -> content popup.
  await scrollToBottom();
  await page.locator("button.contact-card").nth(2).click();
  await sleep(600);
  const popupText = await page.locator(".popup").innerText().catch(() => "");
  check("vCard popup shows FN/TEL", popupText.includes("電話帳 太郎")
    && popupText.includes("090-0000-0000"), popupText.slice(0, 80));
  await page.keyboard.press("Escape");
  await sleep(300);

  check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
