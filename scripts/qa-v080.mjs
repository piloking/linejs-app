// v0.8.0 QA: APK tokens/sizes, right-click overlay message menu,
// paid-reaction "…" entry, LEGY /enc on the legy host, and push/sync
// request frequency against legy-mock-proxy. No screenshots.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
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

const MOCK_PORT = 18917;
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
  // --- MockBackend UI checks ---
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);

  check("no message 3-dot button", await page.locator(".msg-menu-btn").count() === 0);
  const bubbleBg = await page.evaluate(() => {
    const el = document.querySelector(".bubble-own");
    return el ? getComputedStyle(el).backgroundColor : "";
  });
  check("own bubble #9de693", bubbleBg === "rgb(157, 230, 147)", bubbleBg);
  const roomBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector(".talk-room")).backgroundColor);
  check("talk background #8cabd8", roomBg === "rgb(140, 171, 216)", roomBg);

  // Right-click near the bottom-right corner: menu must overlay and
  // stay inside the viewport.
  const vp = page.viewportSize();
  await page.mouse.click(vp.width - 30, vp.height - 30, { button: "right" }).catch(() => {});
  await page.waitForTimeout(300);
  if (await page.locator(".msg-menu-overlay").count() === 0) {
    await page.locator(".msg-row").last().click({ button: "right" });
    await page.waitForTimeout(300);
  }
  const menuBox = await page.locator(".msg-menu-overlay").boundingBox().catch(() => null);
  check("right-click opens overlay menu", !!menuBox);
  if (menuBox) {
    check("menu clamped in viewport",
      menuBox.x >= 0 && menuBox.y >= 0 &&
      menuBox.x + menuBox.width <= vp.width + 1 &&
      menuBox.y + menuBox.height <= vp.height + 1,
      JSON.stringify(menuBox));
    const pos = await page.evaluate(() =>
      getComputedStyle(document.querySelector(".msg-menu-overlay")).position);
    check("menu is fixed overlay", pos === "fixed", pos);
  }
  check("paid reaction … entry beside reactions",
    await page.locator(".msg-menu-reactions .msg-menu-more-reactions").count() === 1);
  check("no LINE絵文字でリアクション text button",
    await page.locator(".msg-menu button", { hasText: "LINE絵文字でリアクション" }).count() === 0);
  await page.locator(".msg-menu-more-reactions").click();
  await page.waitForTimeout(600);
  check("… opens LINE emoji picker",
    await page.locator(".paid-reaction-picker").count() >= 1);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check("Esc closes menu", await page.locator(".msg-menu-overlay").count() === 0);

  await page.locator(".msg-row").first().click({ button: "right" });
  await page.waitForTimeout(300);
  await page.mouse.click(5, 5);
  await page.waitForTimeout(300);
  check("outside click closes menu", await page.locator(".msg-menu-overlay").count() === 0);

  // Mobile bottom tab bar: 56px, 9px labels.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(600);
  const rail = await page.evaluate(() => {
    const el = document.querySelector(".rail");
    const label = document.querySelector(".rail-label");
    return {
      h: el ? el.getBoundingClientRect().height : 0,
      label: label ? getComputedStyle(label).fontSize : "",
    };
  });
  check("mobile tab bar 56px", Math.abs(rail.h - 56) <= 1, `${rail.h}px`);
  check("mobile tab label 9px", rail.label === "9px", rail.label);
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("no horizontal overflow mobile", overflow <= 1, `${overflow}px`);
  await page.setViewportSize({ width: 1280, height: 800 });

  // --- legy-mock-proxy: LEGY /enc host + request frequency ---
  const counts = { push: 0, sync: 0, enc: 0, gf: 0, square: 0 };
  page.on("request", (r) => {
    const u = r.url();
    if (u.includes("/PUSH/")) counts.push++;
    else if (u.includes("/SYNC4")) counts.sync++;
    else if (u.includes("/enc")) counts.enc++;
    else if (u.includes("/SQ1")) counts.square++;
    if (u.includes("gf.line.naver.jp")) counts.gf++;
  });
  // Inject the bookmarklet bundle on the mock error page (same
  // origin, like real bookmarklet use) with LEGY forced on.
  const { readFileSync } = await import("node:fs");
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const bundle = readFileSync(new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url));
  const bundleServer = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "access-control-allow-origin": "*" });
    res.end(bundle);
  });
  await new Promise((r) => bundleServer.listen(0, "127.0.0.1", r));
  const bundleUrl = `http://127.0.0.1:${bundleServer.address().port}/linejs-app-${version}.js`;
  await page.goto(`http://127.0.0.1:${MOCK_PORT}/sn`);
  await page.evaluate((port) => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: `127.0.0.1:${port}`, endpoint: `http://127.0.0.1:${port}`,
      legyMode: "always", legyEndpoint: "", device: "DESKTOPWIN",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, MOCK_PORT);
  const { buildLoader } = await import("../bookmarklet/make-loader.mjs");
  const loader = buildLoader(bundleUrl);
  check("loader is plain javascript: form",
    loader.startsWith("javascript:") && loader.includes(bundleUrl) && !loader.includes("atob("));
  await page.evaluate((code) => { eval(code.slice("javascript:".length)); }, loader);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  try {
    await page.waitForSelector(".chat-row", { timeout: 30000 });
  } catch (e) {
    console.log("login failed counts", JSON.stringify(counts));
    console.log("body", (await page.locator("body").innerText()).slice(0, 800).replace(/\n+/g, " | "));
    throw e;
  }
  console.log("counts at login", JSON.stringify(counts));
  const idbTypes = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open("linejs-app", 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const entries = await new Promise((resolve, reject) => {
      const tx = db.transaction("linejs-storage", "readonly");
      const store = tx.objectStore("linejs-storage");
      const keys = store.getAllKeys(); const vals = store.getAll();
      tx.oncomplete = () => resolve(keys.result.map((k, i) => [k, typeof vals.result[i]]));
      tx.onerror = () => reject(tx.error);
    });
    return entries;
  });
  console.log("idb entries", JSON.stringify(idbTypes));
  check("IndexedDB holds non-string values directly",
    idbTypes.some(([, t]) => t === "object" || t === "number" || t === "boolean"),
    JSON.stringify(idbTypes));
  const before = { ...counts };
  await page.waitForTimeout(15000);
  const delta = Object.fromEntries(Object.keys(counts).map((k) => [k, counts[k] - before[k]]));
  console.log("counts delta 15s", JSON.stringify(delta));
  check("LEGY /enc used on legy host", counts.enc >= 1, `enc=${counts.enc}`);
  check("gf.line.naver.jp never requested", counts.gf === 0);
  check("PUSH reconnects bounded in 15s", delta.push <= 3, `push=${delta.push}`);
  check("SYNC4 polls bounded in 15s", delta.sync <= 3, `sync=${delta.sync}`);
} finally {
  console.log("page errors:", errors.length ? errors.slice(0, 5) : "(none)");
  await browser.close();
  server.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
