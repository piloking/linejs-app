// QA: theme extension reads a LINE theme zip and applies nav icons.
// MockBackend (?backend=mock), dist served locally. No screenshots.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
const sandboxFile = fileURLToPath(new URL("../extension/ext-sandbox.html", import.meta.url));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  if (path === "/ext-sandbox.html") {
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": "sandbox allow-scripts allow-forms; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; object-src 'self'" });
    res.end(await readFile(sandboxFile));
    return;
  }
  const file = normalize(join(distDir, path));
  if (!file.startsWith(distDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

// deflate zip with LINE theme names + a generic name
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", "base64");
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (d) => { let c = 0xffffffff; for (const b of d) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function makeZip(files) {
  const chunks = [], central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const compressed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    chunks.push(local, nameBytes, compressed);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc32(data), 16);
    cd.writeUInt32LE(compressed.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBytes.length, 28); cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}
const themeZip = makeZip({
  "theme/i_03.png": PNG, "theme/i_04.png": PNG,
  "theme/i_29.png": PNG, "theme/i_30.png": PNG,
  "settings.png": PNG, "ios_thumbnail.png": PNG,
});

const results = [];
const record = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { browser, page } = await launchQaBrowser({ viewport: { width: 1400, height: 900 } });
await page.addInitScript((base) => {
  if (window.top !== window) return;
  try {
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: { id: "qa-theme-zip", getURL: (p) => `${base}/${String(p).replace(/^\//, "")}` } } });
  } catch { /* ignore */ }
}, appBase);

async function navIconCount() {
  return page.evaluate(() => [...document.querySelectorAll(".rail-icon-img")]
    .filter((el) => el.getAttribute("src")?.startsWith("data:image/png")).length);
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 }).catch(() => {});
  if (!(await page.locator(".rail").isVisible().catch(() => false))) {
    await page.locator("button", { hasText: "トークン" }).first().click();
    await page.locator("textarea").first().fill("mock-token");
    await page.locator("button", { hasText: "ログイン" }).last().click();
  }
  await page.waitForSelector(".rail", { timeout: 15000 });
  record("mock login", true);

  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const section = page.locator("details.ext-section", { has: page.locator("summary", { hasText: "同梱拡張" }) });
  const row = section.locator(".ext-row", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(() => window.__lineextHost?.records().some((r) => r.id === "theme"), null, { timeout: 10000 });
  record("theme extension installed", true);

  // open panel from installed list
  await sleep(500);
  const installedRow = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）", has: page.locator("button", { hasText: "パネルを開く" }) }).first();
  await installedRow.locator("button", { hasText: "パネルを開く" }).first().click();
  const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  await frame.locator("#zip-file").waitFor({ timeout: 10000 });
  record("panel shows zip input", true);

  await frame.locator("#zip-file").setInputFiles({ name: "theme.zip", mimeType: "application/zip", buffer: themeZip });
  await frame.locator("#zip-status", { hasText: "アイコンを適用しました" }).waitFor({ timeout: 10000 });
  const status = await frame.locator("#zip-status").innerText();
  record("zip applied status", /chats/.test(status) && /friends/.test(status) && /settings/.test(status), status);
  await sleep(400);
  const count = await navIconCount();
  record("nav icons replaced (chats/friends/settings)", count >= 3, `count=${count}`);

  await page.reload();
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".rail", { timeout: 15000 });
  await sleep(1500);
  const countAfter = await navIconCount();
  record("icons persist after reload", countAfter >= 3, `count=${countAfter}`);

  // clear via panel
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  await sleep(500);
  await page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）", has: page.locator("button", { hasText: "パネルを開く" }) }).first()
    .locator("button", { hasText: "パネルを開く" }).first().click();
  const frame2 = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  await frame2.locator("#zip-clear").waitFor({ timeout: 10000 });
  await frame2.locator("#zip-clear").click();
  await sleep(600);
  const countCleared = await navIconCount();
  record("clearIcons restores builtin icons", countCleared === 0, `count=${countCleared}`);
} catch (e) {
  record("qa run", false, e instanceof Error ? e.message : String(e));
  console.log("PAGE:", (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1200));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(results.every(Boolean) ? "ALL PASS" : "FAILURES PRESENT");
process.exit(results.every(Boolean) ? 0 : 1);
