// v0.8.7 QA: list right-click overlays (user/chat/Square + extension
// buttons), bundled extension buttons after reload (raw-thrift /
// mid-tools regression), official-form reply display.
// MockBackend (?backend=mock). No screenshots.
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
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    // Simulate the MV3 extension-page CSP (script-src 'self') when
    // QA_CSP=1: srcdoc panel inline scripts inherit it.
    ...(process.env.QA_CSP ? { "content-security-policy": "script-src 'self'; object-src 'self'" } : {}),
  });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

async function login() {
  await page.goto(`${appBase}/?backend=mock`);
  const chatRow = page.locator(".chat-row").first();
  const panelState = () => page.evaluate(() => {
    const root = document.querySelector(".ext-panel-root");
    const panels = [...document.querySelectorAll(".ext-panel")].map((el) => ({
      id: el.dataset.extId, hidden: el.hidden, connected: el.isConnected,
      inRoot: root ? root.contains(el) : false,
    }));
    return { rootChildren: root ? root.children.length : -1, panels };
  });
try {
    await chatRow.waitFor({ timeout: 4000 });
    return;
  } catch { /* need login */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
}

async function installBundled(name) {
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-row", { timeout: 10000 });
  const row = page.locator(".ext-row", { hasText: name }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForTimeout(700);
}

const panelState = () => page.evaluate(() => {
  const root = document.querySelector(".ext-panel-root");
  const panels = [...document.querySelectorAll(".ext-panel")].map((el) => ({
    id: el.dataset.extId, hidden: el.hidden, connected: el.isConnected,
    inRoot: root ? root.contains(el) : false,
  }));
  return { rootChildren: root ? root.children.length : -1, panels };
});

try {
  await login();
  await installBundled("生thriftデータ表示");
  await installBundled("midコピー / mid検索");

  // Reload: extension host restarts from IndexedDB while the app goes
  // boot -> ready. This is the reported "button shows, click does
  // nothing" scenario.
  await page.reload();
  await login();
  // Logout -> login: the app tree changes shape (ready -> login ->
  // ready) while panel iframes stay mounted imperatively.
  await page.evaluate(() => { location.hash = "#/settings/basic"; });
  await page.waitForTimeout(600);
  await page.locator("button", { hasText: "ログアウト" }).first().click();
  await page.waitForTimeout(800);
  console.log("panel state after logout:", JSON.stringify(await panelState()));
  await login();
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.waitForTimeout(1000);

  console.log("panel state after reload:", JSON.stringify(await panelState()));

  // Right-click first chat row -> overlay with extension buttons.
  await page.locator(".chat-row").first().click({ button: "right" });
  await page.waitForTimeout(600);
  const menuText = await page.locator(".list-menu-overlay").innerText().catch(() => "");
  check("chat right-click overlay shows", menuText.length > 0, menuText.replace(/\n/g, " | ").slice(0, 160));
  check("overlay has raw-thrift button", menuText.includes("生データ"));
  check("overlay has mid copy button", menuText.includes("midをコピー"));

  let rawBtn = page.locator(".list-menu-overlay button", { hasText: "生データ" }).first();
  if (!(await rawBtn.count())) {
    // Pre-fix layout: inline extension buttons on the row.
    rawBtn = page.locator(".chat-list-ext-btn", { hasText: "生データ" }).first();
    console.log("inline ext buttons:", await page.locator(".chat-list-ext-btn").count());
  }
  if (await rawBtn.count()) {
    await rawBtn.click();
    await page.waitForTimeout(1500);
    console.log("panel state after raw click:", JSON.stringify(await panelState()));
    const frame = page.frames().find((f) => f !== page.mainFrame() && f.url() === "about:srcdoc");
    let rawText = "";
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      const t = await f.locator("body").innerText().catch(() => "");
      if (t.includes("生thrift")) rawText = t;
    }
    check("raw-thrift panel opens after reload", rawText.includes("chatMid") || rawText.includes("mid"),
      rawText.replace(/\n/g, " ").slice(0, 160));
    await page.locator(".ext-panel:not([hidden]) button", { hasText: "閉じる" }).first().click().catch(() => {});
    await page.waitForTimeout(400);
  }
} finally {
  console.log("page errors:", errors.slice(0, 10).join(" || ") || "none");
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
