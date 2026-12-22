// Theme compat-icons QA: VOOM/ウォレット/招待だけを持つテーマZIPで、
// 不許可時は該当スロットが入らず（友だち追加は内蔵SVG）、許可時は
// 3系統がテーマ画像になり、設定変更（options.changed ->
// setThemeCompatIcons）が再インストールなしで即時反映されること。
// Usage: node scripts/qa-theme-compat.mjs
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

// --- fixture: 互換候補だけを持つテーマZIPを生成する ---
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
const crc32 = (data) => {
  let crc = -1;
  for (const byte of data) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
};
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function solidPng(size, [r, g, b]) {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = new Uint8Array(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * (1 + size * 4) + 1 + x * 4;
      // 中央だけ不透明（余白クロップ正規化を通す）。
      const inside = x >= size / 4 && x < (size * 3) / 4
        && y >= size / 4 && y < (size * 3) / 4;
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = inside ? 255 : 0;
    }
  }
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const part of parts) { out.set(part, pos); pos += part.length; }
  return out;
}
function storeZip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const push = (chunk) => { chunks.push(chunk); offset += chunk.length; };
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    const localOffset = offset;
    push(new Uint8Array(local.buffer));
    push(nameBytes);
    push(data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(14, 0x21, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, localOffset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
  }
  const cdOffset = offset;
  for (const chunk of central) push(chunk);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  const count = Object.keys(files).length;
  eocd.setUint16(8, count, true);
  eocd.setUint16(10, count, true);
  eocd.setUint32(12, offset - cdOffset, true);
  eocd.setUint32(16, cdOffset, true);
  push(new Uint8Array(eocd.buffer));
  const out = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}
const themeJson = {
  manifest: { name: "CompatQaTheme" },
  "tabBar.bottom.icon": {
    voom: { normal: { image: "voom.png" }, selected: { image: "voom_s.png" } },
    wallet: { normal: { image: "wallet.png" }, selected: { image: "wallet_s.png" } },
  },
  "addFriend.tab.icon": {
    invite: { image: { normal: "invite.png", pressed: "invite_p.png" } },
  },
};
const zipPath = "/tmp/qa-theme-compat.zip";
await writeFile(zipPath, storeZip({
  "theme.json": new TextEncoder().encode(JSON.stringify(themeJson)),
  "images/voom.png": solidPng(60, [220, 40, 40]),
  "images/voom_s.png": solidPng(60, [220, 40, 40]),
  "images/wallet.png": solidPng(60, [40, 40, 220]),
  "images/wallet_s.png": solidPng(60, [40, 40, 220]),
  "images/invite.png": solidPng(60, [40, 180, 40]),
  "images/invite_p.png": solidPng(60, [40, 180, 40]),
}));

// --- harness（qa-theme-mode と同じ形） ---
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const { browser, page } = await launchQaBrowser({ viewport: { width: 1400, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
for (const name of ["theme-basic.js", "theme-black.js"]) {
  const body = await readFile(new URL(`../themes/${name}`, import.meta.url), "utf8");
  await page.route(`https://piloking.github.io/linejs-app/${name}`, (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body }));
}
await page.addInitScript((base) => {
  if (window.top !== window) return;
  try {
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: { runtime: { id: "qa-theme-compat", getURL: (p) => `${base}/${String(p).replace(/^\//, "")}` } },
    });
  } catch { /* ignore */ }
}, appBase);

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  try { await page.waitForSelector(".rail", { timeout: 20000 }); return; } catch { /* login */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}
const info = () => page.evaluate(() => window.__lineextHost?.extensionThemeInfo());
const slots = () => page.evaluate(() =>
  (document.documentElement.getAttribute("data-theme-images") ?? "")
    .split(/\s+/).filter(Boolean));
const COMPAT_SLOTS = [
  "nav-addFriend", "nav-addFriend-selected", "nav-settings",
  "nav-settings-selected", "nav-squares", "nav-squares-selected",
];
try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  check("mock login", true);
  await page.waitForFunction(
    () => (document.documentElement.getAttribute("data-theme-images") ?? "").includes("bubble-own"),
    null, { timeout: 20000 });

  // 同梱 theme 拡張をインストールし、拡張着せ替え表示にする。
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: "着せ替え（ローカルテーマ）" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "theme"),
    null, { timeout: 10000 });
  await sleep(500);
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForSelector("text=画面表示モード", { timeout: 15000 });
  await page.locator("label.radio-row", { hasText: "拡張着せ替え" }).locator("input").click();
  await sleep(500);

  const openPanel = async () => {
    await page.evaluate(() => { location.hash = "#/settings/extensions"; });
    await page.waitForSelector(".ext-page", { timeout: 15000 });
    const installed = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
    await installed.locator("button", { hasText: "パネルを開く" }).first().click();
    return page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
  };
  const frame = await openPanel();
  await frame.locator("#compat-status").waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelector('.ext-panel[data-ext-id="theme"] iframe')
      ?.contentDocument?.querySelector("#compat-status")?.textContent?.includes("不許可"),
    null, { timeout: 15000 }).catch(() => {});
  const statusText = await frame.locator("#compat-status").innerText().catch(() => "");
  check("panel shows compat denied by default", statusText.includes("不許可"), statusText);

  // 不許可で適用: 互換スロットは入らず、友だち追加は内蔵SVGのまま
  // （標準フォールバックにも nav-add-friend 画像は無い）。
  await frame.locator("#zip").setInputFiles(zipPath);
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().name === "CompatQaTheme",
    null, { timeout: 15000 });
  await sleep(500);
  const denied = await info();
  check("denied: compatIcons false, no compat slots",
    denied.compatIcons === false && denied.compatSlots.length === 0,
    JSON.stringify(denied));
  check("denied: add-friend has no theme image (builtin SVG)",
    !(await slots()).includes("nav-add-friend"), (await slots()).join(" "));

  // 設定変更（UIのチェックボックスと同じ host.setOption 経路。
  // パネル表示中なので options.changed が届く）で即時反映。
  await page.evaluate(() => window.__lineextHost.setOption("theme", "compatIcons", true));
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().compatSlots.length === 6,
    null, { timeout: 15000 });
  await sleep(500);
  const allowed = await info();
  check("allowed via option change: 3 systems filled",
    allowed.compatIcons === true
    && [...allowed.compatSlots].sort().join() === COMPAT_SLOTS.join(),
    JSON.stringify(allowed.compatSlots));
  check("allowed: add-friend shows theme image",
    (await slots()).includes("nav-add-friend"), (await slots()).join(" "));
  const statusOn = await frame.locator("#compat-status").innerText().catch(() => "");
  check("panel shows compat allowed", statusOn.includes("許可") && !statusOn.includes("不許可"),
    statusOn);

  // 不許可へ戻すと互換スロットが消える（再インストールなし）。
  await page.evaluate(() => window.__lineextHost.setOption("theme", "compatIcons", false));
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().compatIcons === false
      && window.__lineextHost?.extensionThemeInfo().compatSlots.length === 0,
    null, { timeout: 15000 });
  await sleep(500);
  check("denied again: add-friend back to builtin SVG",
    !(await slots()).includes("nav-add-friend"));

  // 許可状態で再適用するとパネルに使用通知が出る。
  await page.evaluate(() => window.__lineextHost.setOption("theme", "compatIcons", true));
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().compatSlots.length === 6,
    null, { timeout: 15000 });
  await frame.locator("#zip").setInputFiles(zipPath);
  await sleep(1000);
  const zipStatus = await frame.locator("#zip-status").innerText().catch(() => "");
  check("panel notes compat slots used",
    zipStatus.includes("互換アイコンを使用")
    && zipStatus.includes("オープンチャット")
    && zipStatus.includes("設定")
    && zipStatus.includes("友だち追加"),
    zipStatus);

  // reload 後も設定と互換スロットが保たれる（起動時再変換）。
  await page.reload();
  await page.waitForFunction(
    () => window.__lineextHost?.extensionThemeInfo().compatIcons === true
      && window.__lineextHost?.extensionThemeInfo().compatSlots.length === 6,
    null, { timeout: 20000 });
  await sleep(500);
  check("compat setting persists after reload",
    (await slots()).includes("nav-add-friend"));
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
