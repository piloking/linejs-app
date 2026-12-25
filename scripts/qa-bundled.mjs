// v0.8.7 QA: every bundled extension button under a simulated MV3
// extension-page CSP (QA_CSP=1 equivalent, always on here).
//
// Simulation of the Chrome-extension form:
// - dist/ is served with `Content-Security-Policy: script-src 'self';
//   object-src 'self'` (the MV3 extension-page CSP that blocked srcdoc
//   panel inline scripts and blob: Workers).
// - extension/ext-sandbox.html (not in dist/) is served at
//   /ext-sandbox.html with the manifest sandbox CSP
//   ("sandbox allow-scripts allow-forms; script-src 'self'
//   'unsafe-inline' 'unsafe-eval' blob:; object-src 'self'"), exactly as Chrome applies
//   it to manifest "sandbox.pages". Serving it under script-src 'self'
//   would not simulate the extension form.
// - page.addInitScript installs a chrome.runtime stub (id + getURL ->
//   appBase + "/" + path) so app.tsx takes the sandbox route. Note
//   isExtensionRuntime() also requires a chrome-extension: protocol, so
//   only the sandboxUrl branch is exercised, as intended.
// - stickershop.line-scdn.net / github icon requests are fulfilled
//   locally with CORS headers, simulating the manifest host_permissions
//   (no real network dependency for sticker-gif / custom-tab icon).
//
// MockBackend (?backend=mock). No screenshots. Installs all 12 bundled
// extensions through 設定 > 拡張機能, presses every declared button /
// custom tab, checks guest-ready for button-less workers, then reloads
// and re-checks raw-thrift / mid-tools.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
const sandboxFile = fileURLToPath(new URL("../extension/ext-sandbox.html", import.meta.url));
const APP_CSP = "script-src 'self'; object-src 'self'";
// Mirrors extension/manifest.json content_security_policy.sandbox.
// allow-forms is required there (and on the panel iframe) or the blob
// guest document re-blocks panel <form> submits (mid-tools mid入力).
const SANDBOX_CSP = "sandbox allow-scripts allow-forms; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; object-src 'self'";
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};

let sandboxHits = 0;
const notFound = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  if (path === "/ext-sandbox.html") {
    sandboxHits++;
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": SANDBOX_CSP });
    res.end(await readFile(sandboxFile));
    return;
  }
  const file = normalize(join(distDir, path));
  if (!file.startsWith(distDir) || !existsSync(file)) {
    notFound.push(path);
    res.writeHead(404, { "content-security-policy": APP_CSP });
    res.end();
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "content-security-policy": APP_CSP,
  });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;
console.log(`serving dist at ${appBase} with CSP: ${APP_CSP}`);
console.log(`ext-sandbox.html CSP: ${SANDBOX_CSP}`);

const BUNDLED = [
  ["display-name", "表示名変更"],
  ["hide-read", "既読を隠す"],
  ["liff-sample", "LIFFトークン サンプル"],
  ["markdown", "Markdown有効化"],
  ["mid-tools", "midコピー / mid入力"],
  ["noliff", "noliff"],
  ["raw-thrift", "生thriftデータ表示"],
  ["read-users", "既読ユーザーの表示"],
  ["send-confirm", "送信操作確認"],
  ["sticker-gif", "スタンプをgifコピー"],
  ["tab-manager", "タブ管理"],
  ["theme", "着せ替え（ローカルテーマ）"],
  ["unsend-keep", "送信取り消し無効化"],
];
const WORKER_ONLY = ["hide-read", "markdown", "send-confirm", "tab-manager", "unsend-keep"];

const results = []; // {ext, name, ok, detail}
function record(ext, name, ok, detail = "") {
  results.push({ ext, name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${ext}] ${name}${detail ? ` — ${detail}` : ""}`);
}

const { browser, context, page } = await launchQaBrowser({ viewport: { width: 1400, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: appBase }).catch(() => {});

const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e}`));
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") {
    consoleErrors.push(`${m.type()}: ${m.text()}`);
  }
});

// chrome.runtime stub + toast recorder + toggleable clipboard failure
// (to verify the mid-tools panel fallback). Top frame only: guest
// documents must not see the stub.
await page.addInitScript((base) => {
  if (window.top !== window) return;
  try {
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: {
        runtime: {
          id: "qa-bundled-extension-id",
          getURL: (p) => `${base}/${String(p).replace(/^\//, "")}`,
        },
      },
    });
  } catch { /* app falls back to srcdoc; checks below will fail loudly */ }
  window.__qaToasts = [];
  const seen = new WeakSet();
  setInterval(() => {
    for (const el of document.querySelectorAll(".ext-toast")) {
      if (seen.has(el)) continue;
      seen.add(el);
      window.__qaToasts.push(el.textContent.replace(/\s+/g, " ").trim());
    }
  }, 80);
  window.__qaClipboardFail = false;
  try {
    const orig = navigator.clipboard;
    const wrapped = {
      writeText: async (t) => {
        if (window.__qaClipboardFail) throw new Error("QA forced clipboard failure");
        return orig.writeText(t);
      },
      write: async (items) => {
        if (window.__qaClipboardFail) throw new Error("QA forced clipboard failure");
        return orig.write(items);
      },
      readText: () => orig.readText(),
      read: () => orig.read(),
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => wrapped });
    window.__qaClipboardStub = true;
  } catch {
    window.__qaClipboardStub = false;
  }
}, appBase);

// Simulate manifest host_permissions for sticker images + tab icon.
// Valid 1x1 transparent PNG (IDAT CRC + zlib adler correct). The widely
// copied "...CAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1s..." variant has a
// corrupt IDAT: Chrome createImageBitmap/ClipboardItem reject it with
// "Failed to read or decode ClipboardItemData for type image/png", which
// made sticker-gif look broken when the fixture bytes were.
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
  "base64",
);
for (const pattern of ["https://stickershop.line-scdn.net/**", "https://github.com/piloking.png"]) {
  await page.route(pattern, (route) => route.fulfill({
    status: 200, contentType: "image/png",
    headers: { "access-control-allow-origin": "*" },
    body: PNG_1PX,
  }));
}

// ------------------------------------------------------------- helpers ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function panelState() {
  return page.evaluate(() => {
    const root = document.querySelector(".ext-panel-root");
    return {
      rootChildren: root ? root.children.length : -1,
      panels: [...document.querySelectorAll(".ext-panel")].map((el) => ({
        id: el.dataset.extId, hidden: el.hidden,
      })),
    };
  }).catch(() => ({ rootChildren: -1, panels: [] }));
}

async function attempt(ext, name, fn) {
  try {
    const detail = await fn();
    record(ext, name, true, detail ?? "");
    return true;
  } catch (e) {
    const state = await panelState();
    const toasts = await page.evaluate(() => window.__qaToasts?.slice(-3) ?? []).catch(() => []);
    record(ext, name, false,
      `${e instanceof Error ? e.message : String(e)} | panels=${JSON.stringify(state.panels)} | toasts=${JSON.stringify(toasts)}`);
    return false;
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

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

async function gotoHash(hash, selector) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  if (selector) await page.waitForSelector(selector, { timeout: 15000 });
  await sleep(350);
}

async function installBundled(id, name) {
  await gotoHash("#/settings/extensions", ".ext-page");
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: name }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    (extId) => window.__lineextHost?.records().some((r) => r.id === extId),
    id, { timeout: 10000 },
  );
  await sleep(250);
}

async function guestReadyMap() {
  return page.evaluate((ids) => {
    const host = window.__lineextHost;
    const out = {};
    for (const id of ids) {
      out[id] = host ? { running: host.isRunning(id), ready: host.isGuestReady(id) } : null;
    }
    return out;
  }, BUNDLED.map(([id]) => id));
}

async function waitAllGuestReady(timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let map = await guestReadyMap();
  while (Date.now() < deadline) {
    if (Object.values(map).every((v) => v?.ready)) break;
    await sleep(250);
    map = await guestReadyMap();
  }
  return map;
}

async function panelText(id) {
  return page.frameLocator(`.ext-panel[data-ext-id="${id}"] iframe`)
    .locator("body").innerText({ timeout: 2000 }).catch(() => "");
}

async function waitPanel(id, regex, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < deadline) {
    const visible = await page.locator(`.ext-panel[data-ext-id="${id}"]:not([hidden])`)
      .isVisible().catch(() => false);
    text = await panelText(id);
    if (visible && regex.test(text)) return text;
    await sleep(200);
  }
  throw new Error(`panel ${id} did not show ${regex}; visible text: ${text.replace(/\s+/g, " ").slice(0, 240)}`);
}

async function closePanel(id) {
  const btn = page.locator(`.ext-panel[data-ext-id="${id}"]:not([hidden]) .ext-panel-header button`);
  if (await btn.count()) {
    await btn.first().click().catch(() => {});
    await sleep(300);
  }
}

async function toastCount() {
  return page.evaluate(() => window.__qaToasts?.length ?? 0).catch(() => 0);
}

async function waitToast(regex, since, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let all = [];
  while (Date.now() < deadline) {
    all = await page.evaluate(() => window.__qaToasts ?? []).catch(() => []);
    const hit = all.slice(since).find((t) => regex.test(t));
    if (hit) return hit;
    await sleep(150);
  }
  throw new Error(`toast ${regex} not seen; toasts since: ${JSON.stringify(all.slice(since))}`);
}

/** Click a button with exact label (and optional title=extName) in scope. */
async function clickExact(scope, label, title) {
  const base = title
    ? page.locator(`${scope} button[title="${title}"]`)
    : page.locator(`${scope} button`);
  const btn = base.filter({ hasText: new RegExp(`^\\s*${escRe(label)}\\s*$`) }).first();
  await btn.waitFor({ timeout: 8000 });
  await btn.click();
  await sleep(300);
}

async function rightClickMenu(locator, menuScope) {
  await locator.click({ button: "right" });
  await page.waitForSelector(menuScope, { timeout: 8000 });
  await sleep(250);
  return page.locator(menuScope).first().innerText().catch(() => "");
}

async function openGroupRoom() {
  await gotoHash("#/chats/c-group-dev", ".talk-room");
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
  await sleep(500);
}

// ----------------------------------------------------------------- run ----
try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  record("app", "mock login under MV3 CSP + chrome.runtime stub", true,
    await page.evaluate(() => `chrome.runtime.id=${window.chrome?.runtime?.id} getURL=${window.chrome?.runtime?.getURL("ext-sandbox.html")}`));

  // ---- install all 12 through the approval UI ----
  for (const [id, name] of BUNDLED) {
    await attempt(id, `install via 設定>拡張機能 (${name})`, async () => {
      await installBundled(id, name);
      return "installed";
    });
  }

  const ready = await waitAllGuestReady();
  for (const [id] of BUNDLED) {
    const v = ready[id];
    record(id, WORKER_ONLY.includes(id)
      ? "guest-ready (button-less worker via sandbox document)"
      : "guest-ready",
    Boolean(v?.ready), `running=${v?.running} ready=${v?.ready}`);
  }
  const frameUrls = page.frames().filter((f) => f !== page.mainFrame()).map((f) => f.url());
  // Extra about:blank frame = liff-sample's hidden nested LIFF iframe.
  record("app", "guest documents are blob: via ext-sandbox.html (no srcdoc)",
    frameUrls.filter((u) => u.startsWith("blob:")).length >= 12 &&
    frameUrls.every((u) => u.startsWith("blob:") || u === "about:blank"),
    `sandboxHits=${sandboxHits} frames=${frameUrls.length} urls=${[...new Set(frameUrls.map((u) => u.split(":")[0]))].join(",")}`);
  // Distinguish "guest inline scripts CSP-blocked" from "scripts ran but
  // the init-port handshake was lost": SDK defines window.lineext.
  let lineextDefined = 0;
  for (const f of page.frames()) {
    if (f === page.mainFrame()) continue;
    const t = await f.evaluate(() => typeof window.lineext).catch(() => "error");
    if (t === "object") lineextDefined++;
  }
  record("app", "guest inline scripts executed (window.lineext defined)",
    lineextDefined >= 12, `${lineextDefined}/${frameUrls.length} frames`);
  const earlyToasts = await page.evaluate(() => window.__qaToasts ?? []);
  record("app", "no 起動できません/応答しません toast after install",
    !earlyToasts.some((t) => /起動できません|応答しません/.test(t)),
    JSON.stringify(earlyToasts));

  // ---- liff-sample: custom tab ----
  await attempt("liff-sample", "custom tab LIFF opens panel", async () => {
    const tab = page.locator(".rail-custom-tab", { hasText: "LIFF" }).first();
    await tab.waitFor({ timeout: 8000 });
    // No GitHub icon: iconUrl omitted, label-initial fallback shown.
    assert((await tab.locator("img").count()) === 0, "custom tab has an img icon");
    assert((await tab.locator(".custom-tab-icon-fallback").innerText()) === "L",
      "initial fallback missing");
    await tab.click();
    const text = await waitPanel("liff-sample", /LIFFトークン サンプル/);
    assert(text.includes("トークンを要求"), "request button missing");
    const frame0 = page.frameLocator('.ext-panel[data-ext-id="liff-sample"] iframe');
    assert((await frame0.locator("#liffId").inputValue()) === "1656508316-k7jNojXm",
      "real liffId not shown");
    return "panel visible";
  });
  await attempt("liff-sample", "panel トークンを要求 -> approval -> token JSON", async () => {
    const frame = page.frameLocator('.ext-panel[data-ext-id="liff-sample"] iframe');
    await frame.locator("#request").click();
    await page.waitForSelector("text=承認して渡す", { timeout: 8000 });
    await page.locator("button", { hasText: "承認して渡す" }).click();
    const text = await waitPanel("liff-sample", /accessToken.*chars/);
    return text.replace(/\s+/g, " ").slice(0, 160);
  });
  await closePanel("liff-sample");

  // ---- theme: panel via settings (no menu button declared) ----
  await attempt("theme", "settings パネルを開く -> panel + ランダム適用", async () => {
    await gotoHash("#/settings/extensions", ".ext-page");
    const row = page.locator(".ext-installed", { hasText: "着せ替え（ローカルテーマ）" }).first();
    await row.locator("button", { hasText: "パネルを開く" }).first().click();
    await waitPanel("theme", /着せ替え/);
    const since = await toastCount();
    const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
    await frame.locator("#random").click();
    const toast = await waitToast(/テーマ「.+」を適用しました/, since);
    const green = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--green").trim());
    await frame.locator("#clear").click();
    await sleep(400);
    return `${toast} --green=${green}`;
  });
  await closePanel("theme");

  // ---- raw-thrift chatListItem ----
  await attempt("raw-thrift", "chatListItem 生データ (chat right-click)", async () => {
    await gotoHash("#/chats", ".chat-row");
    const menu = await rightClickMenu(
      page.locator('.chat-row[data-mid="c-group-dev"]').first(), ".list-menu-overlay");
    assert(menu.includes("生データ"), `menu lacks 生データ: ${menu.replace(/\n/g, "|")}`);
    await clickExact(".list-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /chat c-group-dev/);
    // Thrift Chat has chatMid, not mid (vendor line_types Chat; mock and
    // normalize.toLineChat use the same field name).
    assert(/chatMid/.test(text) && /c-group-dev/.test(text), "JSON tree missing chatMid");
    return text.replace(/\s+/g, " ").slice(0, 160);
  });
  await closePanel("raw-thrift");

  // ---- friends: mid-tools / display-name / raw friend+user ----
  await gotoHash("#/friends", ".friendlist-item");
  await attempt("mid-tools", "friendMenu midコピー", async () => {
    const menu = await rightClickMenu(
      page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    assert(menu.includes("midコピー"), `menu: ${menu.replace(/\n/g, "|")}`);
    const since = await toastCount();
    await clickExact(".list-menu-overlay", "midコピー", "midコピー / mid入力");
    try {
      return await waitToast(/midをコピーしました: u-ken/, since, 5000);
    } catch {
      const text = await waitPanel("mid-tools", /コピーできませんでした/, 3000);
      return `clipboard failed, fallback panel: ${text.replace(/\s+/g, " ").slice(0, 120)}`;
    }
  });
  await closePanel("mid-tools");

  await attempt("display-name", "friendMenu 表示名変更 -> panel, alias save + restore", async () => {
    await rightClickMenu(
      page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    await clickExact(".list-menu-overlay", "表示名変更", "表示名変更");
    await waitPanel("display-name", /表示名変更/);
    const frame = page.frameLocator('.ext-panel[data-ext-id="display-name"] iframe');
    const input = frame.locator('input[aria-label="鈴木 健 の別名"]');
    await input.waitFor({ timeout: 8000 });
    await input.fill("健さんQA");
    const since = await toastCount();
    await frame.locator(".row", { has: input }).locator("button", { hasText: "保存" }).click();
    await waitToast(/表示名を保存しました/, since);
    await page.waitForFunction(
      () => document.body.innerText.includes("健さんQA"), null, { timeout: 8000 });
    // restore
    await input.fill("");
    await frame.locator(".row", { has: input }).locator("button", { hasText: "保存" }).click();
    await sleep(600);
    return "alias applied to friends list and restored";
  });
  await closePanel("display-name");

  await attempt("raw-thrift", "friendMenu 生データ", async () => {
    await rightClickMenu(
      page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    await clickExact(".list-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /user u-ken/);
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await closePanel("raw-thrift");

  await attempt("raw-thrift", "userMenu 生データ (self profile right-click)", async () => {
    await rightClickMenu(page.locator(".profile-row").first(), ".list-menu-overlay");
    await clickExact(".list-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /user u-self/);
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await closePanel("raw-thrift");

  await attempt("mid-tools", "clipboard failure -> panel fallback shows mid", async () => {
    const stubbed = await page.evaluate(() => window.__qaClipboardStub);
    assert(stubbed, "clipboard stub unavailable in this browser; fallback not exercised");
    await page.evaluate(() => { window.__qaClipboardFail = true; });
    try {
      await rightClickMenu(
        page.locator('.friendlist-item[data-mid="u-aoi"]').first(), ".list-menu-overlay");
      const since = await toastCount();
      await clickExact(".list-menu-overlay", "midコピー", "midコピー / mid入力");
      const text = await waitPanel("mid-tools", /コピーできませんでした/);
      const value = await page.frameLocator('.ext-panel[data-ext-id="mid-tools"] iframe')
        .locator('input[aria-label="mid"]').inputValue();
      assert(value === "u-aoi", `fallback input value=${value}`);
      const toast = await waitToast(/パネルに表示しました/, since);
      return `${toast} input=${value} panel=${text.replace(/\s+/g, " ").slice(0, 100)}`;
    } finally {
      await page.evaluate(() => { window.__qaClipboardFail = false; });
    }
  });
  await closePanel("mid-tools");

  // ---- group room: header buttons ----
  await openGroupRoom();
  const headerBtns = await page.evaluate(() =>
    [...document.querySelectorAll(".room-actions button")].map((b) =>
      `${b.textContent.trim()}<${b.title || ""}>`));
  console.log("chatHeader buttons:", headerBtns.join(" | "));

  await attempt("read-users", "chatMenu 既読 -> panel (⋯ menu)", async () => {
    await page.locator('button[aria-label="その他の操作"]').first().click();
    await page.waitForSelector(".room-header-menu", { timeout: 8000 });
    await clickExact(".room-header-menu", "既読", "既読ユーザーの表示");
    const text = await waitPanel("read-users", /既読/);
    return text.replace(/\s+/g, " ").slice(0, 160);
  });
  await closePanel("read-users");

  await attempt("mid-tools", "chatHeader mid (copy chat mid)", async () => {
    const since = await toastCount();
    await clickExact(".room-actions", "mid", "midコピー / mid入力");
    try {
      return await waitToast(/midをコピーしました: c-group-dev/, since, 5000);
    } catch {
      await waitPanel("mid-tools", /コピーできませんでした/, 3000);
      return "clipboard failed, fallback panel shown";
    }
  });
  await closePanel("mid-tools");

  await attempt("mid-tools", "chatHeader mid入力 -> panel profilePopup u-ken", async () => {
    await clickExact(".room-actions", "mid入力", "midコピー / mid入力");
    await waitPanel("mid-tools", /mid入力/);
    const frame = page.frameLocator('.ext-panel[data-ext-id="mid-tools"] iframe');
    await frame.locator("#mid").fill("u-ken");
    await frame.locator('button[type="submit"]').click();
    await page.waitForFunction(
      () => document.querySelector(".profile-modal")?.getAttribute("data-mid") === "u-ken",
      null, { timeout: 8000 });
    const text = await page.locator(".profile-modal").innerText();
    assert(text.includes("鈴木 健"), "profile modal missing name");
    assert(text.includes("u-ken"), "profile modal missing mid");
    await page.locator(".profile-modal .profile-close").first().click();
    await page.waitForFunction(() => !document.querySelector(".profile-modal"), null, { timeout: 8000 });
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await closePanel("mid-tools");

  // 生データ/既読 are ⋯-menu only (v0.9.11 dedupe); chatMenu
  // 生データ is covered by the loop below.
  for (const [label, kind] of [["生データ", "chatMenu"], ["グループ生データ", "groupMenu"]]) {
    await attempt("raw-thrift", `${kind} ${label} (その他の操作 menu)`, async () => {
      await page.locator('button[aria-label="その他の操作"]').first().click();
      await page.waitForSelector(".room-header-menu", { timeout: 8000 });
      await clickExact(".room-header-menu", label, "生thriftデータ表示");
      const text = await waitPanel("raw-thrift", /c-group-dev/);
      return text.replace(/\s+/g, " ").slice(0, 140);
    });
    await closePanel("raw-thrift");
  }

  // ---- group room: message menu buttons ----
  const textMsg = () => page.locator(".msg-row", { hasText: "LINE絵文字引用への返信です" }).last();
  await attempt("read-users", "messageMenu 既読ユーザー -> panel", async () => {
    await openGroupRoom();
    const menu = await rightClickMenu(textMsg(), ".msg-menu-overlay");
    for (const label of ["既読ユーザー", "送信者midコピー", "スタンプgifコピー", "生データ"]) {
      assert(menu.includes(label), `message menu lacks ${label}: ${menu.replace(/\n/g, "|").slice(0, 300)}`);
    }
    await clickExact(".msg-menu-overlay", "既読ユーザー", "既読ユーザーの表示");
    const text = await waitPanel("read-users", /既読/);
    return text.replace(/\s+/g, " ").slice(0, 160);
  });
  await closePanel("read-users");

  await attempt("mid-tools", "messageMenu 送信者midコピー", async () => {
    await rightClickMenu(textMsg(), ".msg-menu-overlay");
    const since = await toastCount();
    await clickExact(".msg-menu-overlay", "送信者midコピー", "midコピー / mid入力");
    try {
      return await waitToast(/midをコピーしました: u-ken/, since, 5000);
    } catch {
      await waitPanel("mid-tools", /コピーできませんでした/, 3000);
      return "clipboard failed, fallback panel shown";
    }
  });
  await closePanel("mid-tools");

  await attempt("raw-thrift", "messageMenu 生データ -> JSON", async () => {
    await rightClickMenu(textMsg(), ".msg-menu-overlay");
    await clickExact(".msg-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /message c-group-dev/);
    assert(/LINE絵文字引用への返信です|text/.test(text), "message JSON missing text");
    return text.replace(/\s+/g, " ").slice(0, 180);
  });
  await closePanel("raw-thrift");

  await attempt("sticker-gif", "messageMenu スタンプgifコピー (sticker message)", async () => {
    const stickerRow = page.locator(".msg-row:has(.sticker-img)").last();
    await stickerRow.scrollIntoViewIfNeeded();
    await sleep(300);
    await rightClickMenu(stickerRow, ".msg-menu-overlay");
    const since = await toastCount();
    await clickExact(".msg-menu-overlay", "スタンプgifコピー", "スタンプをgifコピー");
    const toast = await waitToast(/コピーしました|コピーできませんでした|スタンプメッセージで使ってください/, since, 10000);
    assert(/コピーしました/.test(toast), `guest responded but copy did not succeed: ${toast}`);
    return toast;
  });

  // ---- square menus (raw-thrift) ----
  await attempt("raw-thrift", "squareMenu 生データ (square right-click)", async () => {
    await gotoHash("#/squares", ".chat-row");
    await rightClickMenu(page.locator('.chat-row[data-mid="s-hobby"]').first(), ".list-menu-overlay");
    await clickExact(".list-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /square s-hobby/);
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await closePanel("raw-thrift");

  await attempt("raw-thrift", "squareChatMenu 生データ (square chat right-click)", async () => {
    await page.locator('.chat-row[data-mid="s-hobby"]').first().click();
    await page.waitForSelector('.chat-row[data-mid="m-hobby-talk"]', { timeout: 10000 });
    await sleep(350);
    await rightClickMenu(page.locator('.chat-row[data-mid="m-hobby-talk"]').first(), ".list-menu-overlay");
    await clickExact(".list-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /squareChat m-hobby-talk/);
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await closePanel("raw-thrift");

  // ---- button-less workers: functional spot checks ----
  await openGroupRoom();
  await attempt("send-confirm", "beforeSend hook: confirm dialog for 5-member group", async () => {
    await page.locator(".composer-input").fill("**太字QA** テスト");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await page.waitForSelector(".popup[role=dialog]", { timeout: 8000 });
    const text = await page.locator(".popup[role=dialog]").innerText();
    await page.locator(".popup[role=dialog]").getByRole("button", { name: "OK" }).click();
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await attempt("markdown", "renderMessage hook: **太字QA** renders <strong>", async () => {
    await page.waitForSelector(".md-body strong", { timeout: 10000 });
    const texts = await page.locator(".md-body strong").allInnerTexts();
    assert(texts.some((t) => t.includes("太字QA")), `strong texts: ${texts.join(",")}`);
    return texts.join(",");
  });
  await attempt("hide-read", "beforeMarkRead hook: pending reads flushed on send", async () => {
    // pending=null also happens when the guest never ran; require ready.
    const readyNow = await page.evaluate(() => window.__lineextHost.isGuestReady("hide-read"));
    assert(readyNow, "hide-read guest not ready (pending check would false-pass)");
    await sleep(600);
    const pending = await page.evaluate(async () =>
      window.__lineextHost.callApi("hide-read", "storage.get", { key: "pending" }));
    const keys = pending ? Object.keys(pending) : [];
    assert(!keys.includes("c-group-dev") || !(pending["c-group-dev"]?.length),
      `pending still holds c-group-dev: ${JSON.stringify(pending)}`);
    return `pending=${JSON.stringify(pending)}`;
  });
  await attempt("unsend-keep", "renderMessage hook: unsent own message kept with [取消済]", async () => {
    await sleep(400);
    await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      if (el) el.scrollTop = el.scrollHeight;
    });
    await sleep(400);
    await rightClickMenu(page.locator(".msg-row.own").last(), ".msg-menu-overlay");
    await clickExact(".msg-menu-overlay", "送信取消");
    await page.waitForSelector(".ext-unsent-kept", { timeout: 10000 });
    const text = await page.locator(".ext-unsent-kept").last().innerText();
    assert(text.includes("取消済") && text.includes("太字QA"), `kept text: ${text}`);
    return text.replace(/\s+/g, " ");
  });
  await attempt("tab-manager", "options.changed -> Square tab hide/show", async () => {
    await page.evaluate(async () => {
      await window.__lineextHost.setOption("tab-manager", "showSquares", false);
    });
    await page.waitForFunction(
      () => !document.querySelector(".rail")?.innerText.includes("オープンチャット"), null, { timeout: 8000 });
    await page.evaluate(async () => {
      await window.__lineextHost.setOption("tab-manager", "showSquares", true);
    });
    await page.waitForFunction(
      () => document.querySelector(".rail")?.innerText.includes("オープンチャット"), null, { timeout: 8000 });
    return "rail Square hidden then restored";
  });

  // ---- reload: raw-thrift / mid-tools still work ----
  await page.reload();
  await login();
  const readyAfter = await waitAllGuestReady();
  for (const [id] of BUNDLED) {
    record(id, "guest-ready after reload", Boolean(readyAfter[id]?.ready),
      `running=${readyAfter[id]?.running} ready=${readyAfter[id]?.ready}`);
  }
  record("app", "ext-sandbox.html fetched again after reload", sandboxHits >= 24,
    `sandboxHits=${sandboxHits}`);

  await attempt("raw-thrift", "after reload: chatListItem 生データ -> JSON panel", async () => {
    await gotoHash("#/chats", ".chat-row");
    await rightClickMenu(page.locator('.chat-row[data-mid="c-group-dev"]').first(), ".list-menu-overlay");
    await clickExact(".list-menu-overlay", "生データ", "生thriftデータ表示");
    const text = await waitPanel("raw-thrift", /chat c-group-dev/);
    return text.replace(/\s+/g, " ").slice(0, 140);
  });
  await closePanel("raw-thrift");

  await attempt("mid-tools", "after reload: friendMenu midコピー", async () => {
    await gotoHash("#/friends", ".friendlist-item");
    await rightClickMenu(page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    const since = await toastCount();
    await clickExact(".list-menu-overlay", "midコピー", "midコピー / mid入力");
    try {
      return await waitToast(/midをコピーしました: u-ken/, since, 5000);
    } catch {
      await waitPanel("mid-tools", /コピーできませんでした/, 3000);
      return "clipboard failed, fallback panel shown";
    }
  });
  await closePanel("mid-tools");

  // Disable: buttons/menus must disappear (incl. built-in duplicates),
  // stay gone after reload, and return on re-enable.
  await attempt("mid-tools", "disable hides midコピー everywhere + reload", async () => {
    await page.evaluate(async () => {
      await window.__lineextHost.setEnabled("mid-tools", false);
      await window.__lineextHost.setEnabled("raw-thrift", false);
    });
    await sleep(300);
    const locs = ["friendMenu", "messageMenu", "chatHeader", "userMenu", "chatListItem", "squareMenu", "squareChatMenu"];
    const btns = await page.evaluate((ls) =>
      ls.flatMap((l) => window.__lineextHost.buttonsFor(l).map((b) => `${l}:${b.extId}`)), locs);
    assert(!btns.some((b) => b.includes("mid-tools") || b.includes("raw-thrift")),
      `buttons after disable: ${btns.join(",")}`);
    await gotoHash("#/friends", ".friendlist-item");
    const menu = await rightClickMenu(page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    assert(!menu.includes("midコピー") && !menu.includes("midをコピー"), `friend menu: ${menu.replace(/\n/g, "|")}`);
    await page.keyboard.press("Escape");
    await gotoHash("#/chats", ".chat-row");
    const chatMenu = await rightClickMenu(page.locator('.chat-row[data-mid="c-group-dev"]').first(), ".list-menu-overlay");
    assert(!chatMenu.includes("midコピー") && !chatMenu.includes("midをコピー") && !chatMenu.includes("生データ"),
      `chat menu: ${chatMenu.replace(/\n/g, "|")}`);
    await page.keyboard.press("Escape");
    await page.reload();
    await login();
    await gotoHash("#/chats", ".chat-row");
    await sleep(800);
    const afterReload = await page.evaluate((ls) =>
      ls.flatMap((l) => window.__lineextHost.buttonsFor(l).map((b) => `${l}:${b.extId}`)), locs);
    assert(!afterReload.some((b) => b.includes("mid-tools") || b.includes("raw-thrift")),
      `buttons after reload: ${afterReload.join(",")}`);
    const enabled = await page.evaluate(() =>
      window.__lineextHost.records().filter((r) => ["mid-tools", "raw-thrift"].includes(r.id)).map((r) => r.enabled));
    assert(enabled.every((e) => e === false), `enabled persisted: ${enabled}`);
    return "disabled buttons gone, persisted across reload";
  });
  await attempt("mid-tools", "re-enable restores midコピー", async () => {
    await page.evaluate(async () => {
      await window.__lineextHost.setEnabled("mid-tools", true);
      await window.__lineextHost.setEnabled("raw-thrift", true);
    });
    await sleep(800);
    await gotoHash("#/friends", ".friendlist-item");
    const menu = await rightClickMenu(page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    assert(menu.includes("midコピー"), `friend menu: ${menu.replace(/\n/g, "|")}`);
    await page.keyboard.press("Escape");
    return "re-enabled";
  });

  const finalToasts = await page.evaluate(() => window.__qaToasts ?? []).catch(() => []);
  record("app", "no 応答しません toast in final session",
    !finalToasts.some((t) => t.includes("応答しません")), JSON.stringify(finalToasts));
} catch (e) {
  record("app", "fatal", false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  console.log("\n=== console errors/warnings ===");
  console.log(consoleErrors.length ? [...new Set(consoleErrors)].join("\n") : "none");
  console.log(`sandboxHits=${sandboxHits} notFound=${JSON.stringify([...new Set(notFound)])}`);
  await browser.close().catch(() => {});
  server.close();
}

// ---- per-extension summary ----
console.log("\n=== per-extension summary ===");
let failures = 0;
for (const [id, name] of BUNDLED) {
  const mine = results.filter((r) => r.ext === id);
  const failed = mine.filter((r) => !r.ok);
  failures += failed.length;
  console.log(`${failed.length ? "FAIL" : "PASS"} ${id} (${name}): ${mine.length - failed.length}/${mine.length}` +
    (failed.length ? ` failed=[${failed.map((f) => f.name).join("; ")}]` : ""));
}
const appFailed = results.filter((r) => r.ext === "app" && !r.ok);
failures += appFailed.length;
console.log(`${appFailed.length ? "FAIL" : "PASS"} app/harness: ` +
  `${results.filter((r) => r.ext === "app").length - appFailed.length}/${results.filter((r) => r.ext === "app").length}` +
  (appFailed.length ? ` failed=[${appFailed.map((f) => f.name).join("; ")}]` : ""));
const cspErrors = consoleErrors.filter((e) => /Refused|Content Security Policy|lineext/i.test(e));
console.log(`CSP/lineext console errors: ${cspErrors.length ? [...new Set(cspErrors)].join(" || ") : "none"}`);
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
