// v0.8.4 QA: PUSH pending single-subscription counts, Square icons,
// console.log toggle, media action row, extension popup render.
// Mock only; no screenshots.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = new URL("../dist/", import.meta.url).pathname;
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
const MOCK_PORT = 18918;
const mock = spawn("node", ["../legy-mock-proxy/bin/legy-mock-proxy.mjs", "--port", String(MOCK_PORT)], {
  cwd: new URL("..", import.meta.url).pathname, stdio: "ignore",
});
await new Promise((r) => setTimeout(r, 1500));
const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
try {
  // MockBackend: Square icons + console toggle + media action row.
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForTimeout(1000);
  const squareImgs = await page.evaluate(() =>
    [...document.querySelectorAll("img.avatar")].map((i) => i.getAttribute("src")?.slice(0, 30)));
  check("square icons rendered", squareImgs.length >= 2, JSON.stringify(squareImgs));

  const consoleLogs = [];
  page.on("console", (m) => { if (m.text().includes("[linejs-app]")) consoleLogs.push(m.text()); });
  await page.evaluate(() => { location.hash = "#/settings/debug"; });
  await page.waitForTimeout(800);
  const toggle = page.locator('input[aria-label="console.logへ出力"]');
  check("console.log toggle present, default OFF", await toggle.count() === 1 && !(await toggle.isChecked()));
  await toggle.check();
  await page.waitForTimeout(300);
  check("console output persisted ON",
    await page.evaluate(() => localStorage.getItem("linejs-app:logConsoleOutput")) === "1");
  await page.evaluate(() => { location.hash = "#/settings/debug"; });
  await page.waitForTimeout(600);
  await page.locator('input[aria-label="console.logへ出力"]').uncheck();

  // Extension popup render with a stubbed chrome.runtime.
  await page.addInitScript(() => {
    window.__popupActions = [];
    window.chrome = { runtime: { sendMessage: async (m) => {
      if (m.type === "linejs-app:popup-state")
        return { ok: true, state: { unread: 7, loggedIn: true, syncStopped: true, appTabOpen: false } };
      window.__popupActions.push(m.action);
      return { ok: true, state: { unread: 7, loggedIn: true, syncStopped: m.action !== "resume", appTabOpen: false } };
    } } };
  });
  await page.goto(`${appBase}/ext/popup.html`);
  await page.waitForTimeout(500);
  const popupText = await page.locator("body").innerText();
  check("popup shows unread + stopped + resume toggle",
    popupText.includes("7") && popupText.includes("同期停止中") && popupText.includes("再開"),
    popupText.replace(/\n/g, " | "));
  await page.locator("#sync").click();
  await page.waitForTimeout(300);
  check("popup resume action sent + button back to 停止",
    (await page.evaluate(() => window.__popupActions)).includes("resume") &&
    (await page.locator("#sync").innerText()) === "停止");

  // legy-mock-proxy: PUSH/SYNC4 request counts while pending.
  const counts = { push: 0, sync: 0, sq: 0 };
  const iconRequests = [];
  page.on("request", (r) => {
    const u = r.url();
    if (u.includes("/PUSH/")) counts.push++;
    else if (u.includes("/SYNC4")) counts.sync++;
    else if (u.includes("/SQ1")) counts.sq++;
    if (u.includes("profile.line-scdn.net/mock-square")) iconRequests.push(u);
  });
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const bundle = readFileSync(new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url));
  const bundleServer = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "access-control-allow-origin": "*" });
    res.end(bundle);
  });
  await new Promise((r) => bundleServer.listen(0, "127.0.0.1", r));
  const bundleUrl = `http://127.0.0.1:${bundleServer.address().port}/linejs-app-${version}.js`;
  await page.goto(`http://127.0.0.1:${MOCK_PORT}/sn`);
  await page.evaluate(async (port) => {
    localStorage.clear();
    await new Promise((r) => { const q = indexedDB.deleteDatabase("linejs-app"); q.onsuccess = q.onerror = q.onblocked = () => r(); });
    localStorage.setItem("linejs-app:logConsoleOutput", "1");
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: `127.0.0.1:${port}`, endpoint: `http://127.0.0.1:${port}`,
      legyMode: "off", legyEndpoint: "", device: "DESKTOPWIN",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, MOCK_PORT);
  const { buildLoader } = await import("../bookmarklet/make-loader.mjs");
  const loader = buildLoader(bundleUrl);
  await page.evaluate((code) => { eval(code.slice("javascript:".length)); }, loader);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  console.log("counts at login", JSON.stringify(counts));
  // Square icon from mock hash -> profile CDN URL in DOM.
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForTimeout(2500);
  console.log("squares body:", (await page.locator("body").innerText()).slice(0, 400).replace(/\n/g, " | "));
  const iconSrcs = await page.evaluate(() =>
    [...document.querySelectorAll("img")].map((i) => i.getAttribute("src")));
  check("square icon URL from obs hash requested (fallback initial on load error)",
    iconRequests.length >= 1, JSON.stringify(iconRequests));
  check("console.log output while ON (rpc/push logs mirrored)",
    consoleLogs.length >= 1, `${consoleLogs.length} lines`);
  const before = { ...counts };
  await page.waitForTimeout(15000);
  const delta = Object.fromEntries(Object.keys(counts).map((k) => [k, counts[k] - before[k]]));
  console.log("counts delta 15s", JSON.stringify(delta));
  check("PUSH subscriptions bounded while pending (<=2 in 15s)", delta.push <= 2, `push=${delta.push}`);
  check("no constant SYNC4 poll (<=2 in 15s, fallback only while push down)", delta.sync <= 2, `sync=${delta.sync}`);
  bundleServer.close();
} finally {
  console.log("page errors:", errors.length ? errors.slice(0, 5) : "(none)");
  await browser.close();
  server.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
