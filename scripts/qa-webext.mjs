// Web extension QA (URL install model): linejs-app (dist, mock
// backend) installs an extension page (.html loading lineextweb.js,
// served from another origin) via 設定 > 拡張機能 > URLから
// インストール. Covers: probe + approval dialog, cancel leaves no
// iframe, approve -> resident hidden iframe + guest-ready, panel
// open/close on the same document, host-rendered customTab and
// chatHeader button clicks, reload restores the resident guest
// without approval, widened manifest after install is refused
// (iframe removed), invalid manifest / no-init page leave no iframe.
// Usage: npm run build && node scripts/qa-webext.mjs
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const distDir = join(repoRoot, "dist");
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
const waitFor = async (fn, timeout = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn().catch(() => false)) return true;
    await sleep(200);
  }
  return false;
};

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};

// App origin: dist + lineextweb.js (as on Pages).
const appServer = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/lineextweb.js") {
    res.writeHead(200, { "content-type": MIME[".js"], "cache-control": "no-store" });
    res.end(await readFile(join(repoRoot, "web", "lineextweb.js")));
    return;
  }
  const file = normalize(join(distDir, path === "/" ? "/index.html" : path));
  if (!file.startsWith(distDir) || !existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => appServer.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${appServer.address().port}`;

// Extension page origin. `widened` flips the served manifest to one
// with an extra scope (post-install manifest change simulation).
let widened = false;
const extPage = () => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>qa web ext</title></head>
<body>
<h1>QA Web拡張パネル</h1>
<div id="status">未接続</div>
<div id="chats">chats:-</div>
<div id="opens">opens:0</div>
<div id="events">events:</div>
<script src="${appBase}/lineextweb.js"></script>
<script>
const manifest = {
  manifestVersion: 1,
  id: "qa-webext",
  name: "QA Web拡張",
  version: "1.0.0",
  description: "qa-webext test extension",
  scopes: ["profile.read", "talk.read", "ui.panel", "ui.button", "ui.customTab", "ui.toast"${widened ? ', "talk.write"' : ""}],
  ui: {
    panel: { title: "QA Web拡張", width: 360, height: 480 },
    buttons: [{ id: "open", location: "chatHeader", label: "Webボタン" }],
    customTabs: [{ id: "tab", label: "Webタブ" }],
  },
};
let opens = 0;
const events = [];
const showEvents = () => {
  document.getElementById("events").textContent = "events:" + events.join(",");
};
lineext.on("panel.opened", () => {
  opens++;
  document.getElementById("opens").textContent = "opens:" + opens;
});
lineext.on("button.clicked", async ({ buttonId }) => {
  events.push("button:" + buttonId); showEvents();
  await lineext.ui.openPanel();
});
lineext.on("tab.clicked", ({ tabId }) => {
  events.push("tab:" + tabId); showEvents();
});
(async () => {
  try {
    await lineext.init(manifest);
    const chats = await lineext.talk.listChats();
    const profile = await lineext.profile.me();
    document.getElementById("status").textContent = "接続済み:" + (profile.displayName || profile.name || "");
    document.getElementById("chats").textContent = "chats:" + chats.length;
  } catch (e) {
    document.getElementById("status").textContent = "エラー:" + String((e && e.message) || e);
  }
})();
</script>
</body></html>`;
const badPage = `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body>
<script src="${appBase}/lineextweb.js"></script>
<script>
lineext.init({
  manifestVersion: 1, id: "QA_Bad!", name: "bad", version: "1.0.0",
  scopes: ["talk.read"],
}).catch(() => {});
</script></body></html>`;
const noInitPage = `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head>
<body>no init here</body></html>`;

const extServer = createServer((req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
  if (path === "/ext.html") res.end(extPage());
  else if (path === "/bad.html") res.end(badPage);
  else if (path === "/noinit.html") res.end(noInitPage);
  else { res.writeHead(404).end("not found"); }
});
await new Promise((r) => extServer.listen(0, "127.0.0.1", r));
const extBase = `http://127.0.0.1:${extServer.address().port}`;
const extUrl = `${extBase}/ext.html`;
console.log(`app origin: ${appBase} / ext origin: ${extBase}`);

const { browser, context, page } = await launchQaBrowser({
  viewport: { width: 1400, height: 900 },
});
const errors = [];
page.on("pageerror", (e) => {
  errors.push(String(e.stack ?? e));
  console.log("PAGEERROR", String(e.stack ?? e).slice(0, 300));
});
page.on("console", (m) => {
  if (m.type() === "error") console.log("CONSOLE", m.text().slice(0, 300));
});

const extIframes = () => page.evaluate((base) =>
  [...document.querySelectorAll("iframe")]
    .filter((f) => f.src.startsWith(base))
    .map((f) => ({
      src: f.src,
      wrapperHidden: f.closest(".ext-panel,.ext-web-resident")?.hidden ?? null,
    })), extBase).catch(() => []);
const guestReady = () => page.evaluate(() =>
  window.__lineextHost?.isGuestReady("qa-webext") ?? false).catch(() => false);
const panelText = () => page
  .frameLocator('.ext-panel[data-ext-id="qa-webext"] iframe')
  .locator("body").innerText({ timeout: 2000 }).catch(() => "");
const panelVisible = () => page
  .locator('.ext-panel[data-ext-id="qa-webext"]:not([hidden])')
  .isVisible().catch(() => false);

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  try {
    await page.waitForSelector(".rail", { timeout: 5000 });
    return;
  } catch { /* need login form */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}
async function gotoExtensions() {
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  await sleep(350);
}
async function probeUrl(url) {
  await page.locator('.ext-url-row input[type="url"]').fill(url);
  await page.locator(".ext-url-row button", { hasText: "読み込む" }).click();
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  await gotoExtensions();

  // ---- probe + cancel: no iframe left, not installed ----
  await probeUrl(extUrl);
  await page.waitForSelector("text=承認してインストール", { timeout: 15000 });
  const dialogText = await page.locator(".ext-modal, [role=dialog]").first()
    .innerText().catch(() => "");
  check("approval dialog shows URL and scopes",
    dialogText.includes(extUrl) && dialogText.includes("talk.read"),
    dialogText.replace(/\s+/g, " ").slice(0, 200));
  check("probe iframe already removed at approval time",
    (await extIframes()).length === 0,
    JSON.stringify(await extIframes()));
  await page.locator("button", { hasText: "キャンセル" }).last().click();
  await sleep(500);
  check("cancel: no iframe, not installed",
    (await extIframes()).length === 0 &&
    !(await page.evaluate(() =>
      window.__lineextHost?.records().some((r) => r.id === "qa-webext"))));

  // ---- install + approve: resident hidden iframe, API works ----
  await probeUrl(extUrl);
  await page.waitForSelector("text=承認してインストール", { timeout: 15000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  check("install: guest ready", await waitFor(guestReady, 15000));
  const frames = await extIframes();
  check("install: one resident iframe, panel hidden",
    frames.length === 1 && frames[0].wrapperHidden === true,
    JSON.stringify(frames));
  check("install: panel page connected + listChats",
    await waitFor(async () => /接続済み/.test(await panelText()) &&
      /chats:[1-9]/.test(await panelText()), 10000),
    (await panelText()).replace(/\s+/g, " ").slice(0, 200));

  // ---- panel open/close on the same document ----
  await page.locator(".ext-installed button", { hasText: "パネルを開く" }).first().click();
  check("panel: visible after open",
    await waitFor(async () => (await panelVisible()) &&
      /opens:1/.test(await panelText()), 8000),
    (await panelText()).replace(/\s+/g, " ").slice(0, 200));
  await page.locator('.ext-panel[data-ext-id="qa-webext"] .ext-panel-header button').click();
  await sleep(400);
  check("panel: hidden after close, iframe kept",
    !(await panelVisible()) && (await extIframes()).length === 1);
  await page.locator(".ext-installed button", { hasText: "パネルを開く" }).first().click();
  check("panel: reopen keeps document state (opens:2)",
    await waitFor(async () => /opens:2/.test(await panelText()), 8000),
    (await panelText()).replace(/\s+/g, " ").slice(0, 200));

  // ---- customTab click ----
  await page.locator(".rail-custom-tab", { hasText: "Webタブ" }).click();
  check("customTab: tab.clicked delivered, panel shown",
    await waitFor(async () => /tab:tab/.test(await panelText()) &&
      (await panelVisible()), 8000),
    (await panelText()).replace(/\s+/g, " ").slice(0, 200));

  // ---- chatHeader button click ----
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".talk-room", { timeout: 15000 });
  await sleep(500);
  await page.locator(".room-actions button", { hasText: "Webボタン" }).first().click();
  check("button: button.clicked delivered, panel opened by guest",
    await waitFor(async () => /button:open/.test(await panelText()) &&
      (await panelVisible()), 8000),
    (await panelText()).replace(/\s+/g, " ").slice(0, 200));

  // ---- reload: resident restored without approval ----
  await page.reload();
  await login();
  check("reload: guest ready without approval", await waitFor(guestReady, 20000));
  check("reload: resident iframe present", (await extIframes()).length === 1);

  // ---- widened manifest: refused, iframe removed ----
  widened = true;
  await gotoExtensions();
  await page.locator(".ext-installed button", { hasText: "再起動" }).first().click();
  check("widened manifest: guest stopped, iframe removed",
    await waitFor(async () =>
      !(await page.evaluate(() => window.__lineextHost?.isRunning("qa-webext"))) &&
      (await extIframes()).length === 0, 15000));
  widened = false;
  await page.locator(".ext-installed button", { hasText: "再起動" }).first().click();
  check("restored manifest: guest ready again", await waitFor(guestReady, 15000));

  // ---- invalid manifest page: error, no iframe ----
  await probeUrl(`${extBase}/bad.html`);
  check("bad manifest: error shown, no extra iframe",
    await waitFor(async () => {
      const err = await page.locator(".error-box").innerText().catch(() => "");
      return /manifest/.test(err) && (await extIframes()).length === 1;
    }, 15000),
    await page.locator(".error-box").innerText().catch(() => ""));

  // ---- no-init page: probe timeout, iframe removed ----
  await probeUrl(`${extBase}/noinit.html`);
  check("no-init page: probe error, iframe removed",
    await waitFor(async () => {
      const err = await page.locator(".error-box").innerText().catch(() => "");
      return /manifestが提示されませんでした/.test(err) &&
        (await extIframes()).length === 1;
    }, 30000),
    await page.locator(".error-box").innerText().catch(() => ""));

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
} finally {
  await browser.close().catch(() => {});
  appServer.close();
  extServer.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
