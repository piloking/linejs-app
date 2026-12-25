// QA: bundled scheduled-send extension (local-timer 予約送信) against
// legy-mock-proxy (real linejs backend path, plain HTTP).
// Spawns the mock itself (default port 8919; falls back if occupied)
// with a generated --config whose square.sendMessage handler fails
// while a flag file exists (failure + resend check), serves the
// prebuilt dist/ with a reverse proxy to the mock (same pattern as
// qa-events.mjs), QR-logs in, installs the bundled extension through
// 設定 > 拡張機能, then checks:
//   1. panel note (app-running-only) + talk/square destinations
//   2. talk schedule -> fires at time, exactly one sendMessage RPC
//      (double-send check: count unchanged after extra wait)
//   3. square schedule -> fires, text lands in mock squareMessages once
//   4. cancel before due -> never sent
//   5. edit (text + time) -> sent with edited text
//   6. past time -> 期限超過, not auto-sent; 破棄 and 今すぐ送信
//   7. square send failure (handler exception) -> 送信失敗 + reason,
//      then 再送 succeeds after the flag is removed
//   8. pending item survives reload (still 予約中, remaining shown)
//   9. item expiring while the app is closed -> 期限超過 on return,
//      not auto-sent; 今すぐ送信 sends it
//  11. chat room ⋯ menu 予約送信 -> panel with destination preset
// Usage: node scripts/qa-scheduled-send.mjs [mockPort]
// No screenshots.
import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- mock (legy-mock-proxy + failure-injection config) ----
async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/__mock__/health`, {
      signal: AbortSignal.timeout(800),
    });
    return false;
  } catch {
    return true;
  }
}
let mockPort = Number(process.argv[2] ?? 8919);
if (!(await portFree(mockPort))) {
  console.log(`port ${mockPort} already in use; falling back to 18919`);
  mockPort = 18919;
}
const mockBase = `http://127.0.0.1:${mockPort}`;
const tmpDir = await mkdtemp(join(tmpdir(), "qa-scheduled-send-"));
const failFlag = join(tmpDir, "fail-square-send");
const configPath = join(tmpDir, "config.mjs");
await writeFile(configPath, `
import { existsSync } from "node:fs";
export default {
  setup(mock) {
    mock.on("square.sendMessage", (ctx) => {
      if (existsSync(${JSON.stringify(failFlag)})) {
        return ctx.exception(500, "qa: forced square send failure");
      }
      return undefined; // pass through to the built-in mock
    });
  },
};
`);
const mock = spawn(
  "node",
  ["../legy-mock-proxy/bin/legy-mock-proxy.mjs", "--port", String(mockPort),
    "--config", configPath],
  { cwd: new URL("..", import.meta.url).pathname, stdio: "ignore" },
);
for (let i = 0; ; i++) {
  try {
    const r = await fetch(`${mockBase}/__mock__/health`);
    if (r.ok) break;
  } catch { /* not up yet */ }
  if (i > 40) throw new Error("legy-mock-proxy did not start");
  await sleep(250);
}
await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
const state0 = await (await fetch(`${mockBase}/__mock__/state`)).json();
const groupChat = state0.chats.find((c) => c.chatMid.startsWith("c"))
  ?? state0.chats[0];
const square = state0.squares[0];
const squareChat = state0.squareChats.find((c) => c.squareMid === square.mid);
console.log(
  `mock ${mockBase} group=${groupChat.name ?? groupChat.chatMid} ` +
  `square=${square.name}/${squareChat.name}`,
);

async function sendCount(path) {
  const { requests } = await (await fetch(`${mockBase}/__mock__/requests`)).json();
  return requests.filter((r) => r.rpc === "sendMessage" && r.path === path
    && !r.exception && !r.error).length;
}
async function squareTexts() {
  const state = await (await fetch(`${mockBase}/__mock__/state`)).json();
  return state.squareMessages.map((m) => m.text ?? m.message?.text ?? "");
}

// ---- static dist server + reverse proxy to mock (qa-events pattern) ----
const distDir = new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const isStatic = url.pathname === "/" || url.pathname === "/index.html" ||
    url.pathname.startsWith("/assets/") || url.pathname.startsWith("/i18n/");
  if (!isStatic) {
    const upstream = httpRequest(
      { host: "127.0.0.1", port: mockPort, path: req.url, method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${mockPort}` } },
      (up) => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); },
    );
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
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

const frame = () =>
  page.frameLocator('.ext-panel[data-ext-id="scheduled-send"] iframe');
const uniq = (tag) => `QA予約${tag}-${Date.now().toString(36)}`;

async function gotoHash(hash, selector) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  if (selector) await page.waitForSelector(selector, { timeout: 15000 });
  await sleep(350);
}
async function openPanel() {
  const visible = await page.locator(
    '.ext-panel[data-ext-id="scheduled-send"]:not([hidden])',
  ).isVisible().catch(() => false);
  if (visible) return;
  await gotoHash("#/settings/extensions", ".ext-page");
  const row = page.locator(".ext-installed", { hasText: "予約送信" }).first();
  await row.locator("button", { hasText: "パネルを開く" }).first().click();
  await page.waitForSelector(
    '.ext-panel[data-ext-id="scheduled-send"]:not([hidden])', { timeout: 10000 });
  await sleep(400);
}
// datetime-local value for now+offsetSec, in the browser's timezone.
async function whenValue(offsetSec) {
  return page.evaluate((sec) => {
    const d = new Date(Date.now() + sec * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
      `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }, offsetSec);
}
async function schedule(destValue, text, offsetSec) {
  await openPanel();
  await frame().locator("#dest").selectOption(destValue);
  await frame().locator("#text").fill(text);
  await frame().locator("#when").fill(await whenValue(offsetSec));
  await frame().locator("#save").click();
  await frame().locator(".item", { hasText: text }).first()
    .waitFor({ timeout: 8000 });
}
async function itemStatus(text) {
  const item = frame().locator(".item", { hasText: text }).first();
  if (!(await item.count())) return null;
  return item.getAttribute("data-status");
}
async function waitStatus(text, status, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let seen = null;
  while (Date.now() < deadline) {
    seen = await itemStatus(text).catch(() => null);
    if (seen === status) return true;
    await sleep(300);
  }
  console.log(`  waitStatus(${text}, ${status}) last=${seen}`);
  return false;
}
async function itemAction(text, label) {
  await frame().locator(".item", { hasText: text }).first()
    .locator("button", { hasText: label }).first().click();
  await sleep(400);
}

try {
  // ---- login (QR, real linejs backend -> mock endpoint) ----
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.clear();
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, appBase);
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  // The QR tab may already be active / re-render; click best-effort
  // and let the chat list be the success signal.
  await page.locator("button", { hasText: "QRコードログイン" }).last()
    .click({ timeout: 5000 }).catch(() => {});
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1500);

  // ---- install bundled extension ----
  await gotoHash("#/settings/extensions", ".ext-page");
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: "予約送信" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "scheduled-send"),
    null, { timeout: 10000 },
  );
  await sleep(800);
  check("install bundled scheduled-send", true);

  // ---- 1. panel note + destinations ----
  await openPanel();
  const panelText = await frame().locator("body").innerText();
  check("panel notes app-running-only + overdue not auto-sent",
    panelText.includes("アプリを開いている間だけ送信されます") &&
    panelText.includes("自動では送られません"));
  await frame().locator("#dest option").first()
    .waitFor({ state: "attached", timeout: 10000 });
  await sleep(500); // both talk + square lists settle
  const destValues = await frame().locator("#dest option").evaluateAll(
    (opts) => opts.map((o) => o.value));
  check("destinations include talk group + square chat",
    destValues.includes(`talk:${groupChat.chatMid}`) &&
    destValues.includes(`square:${squareChat.squareChatMid}`),
    `${destValues.length} destinations`);

  // ---- 2. talk schedule fires once ----
  const talkText = uniq("トーク");
  const talkBefore = await sendCount("/S4");
  await schedule(`talk:${groupChat.chatMid}`, talkText, 4);
  check("talk item pending with remaining",
    (await itemStatus(talkText)) === "pending" &&
    (await frame().locator(".item", { hasText: talkText }).first()
      .innerText()).includes("あと"));
  check("talk schedule fires at time -> 送信済み",
    await waitStatus(talkText, "sent"));
  const talkAfter = await sendCount("/S4");
  check("exactly one talk sendMessage RPC", talkAfter === talkBefore + 1,
    `${talkBefore} -> ${talkAfter}`);
  await sleep(3000);
  check("no double send after extra wait",
    (await sendCount("/S4")) === talkAfter);

  // ---- 3. square schedule fires ----
  const sqText = uniq("オープンチャット");
  const sqBefore = await sendCount("/SQ1");
  await schedule(`square:${squareChat.squareChatMid}`, sqText, 3);
  check("square schedule fires -> 送信済み", await waitStatus(sqText, "sent"));
  check("exactly one square sendMessage RPC",
    (await sendCount("/SQ1")) === sqBefore + 1);
  const texts = await squareTexts();
  check("square text in mock state exactly once",
    texts.filter((t) => t === sqText).length === 1);

  // ---- 4. cancel before due ----
  const cancelText = uniq("取消");
  const cancelBefore = await sendCount("/S4");
  await schedule(`talk:${groupChat.chatMid}`, cancelText, 3);
  await itemAction(cancelText, "取消");
  check("cancelled item removed", (await itemStatus(cancelText)) === null);
  await sleep(4000);
  check("cancelled item never sent",
    (await sendCount("/S4")) === cancelBefore);

  // ---- 5. edit text + time ----
  const editText = uniq("編集前");
  const editedText = uniq("編集後");
  await schedule(`talk:${groupChat.chatMid}`, editText, 120);
  await itemAction(editText, "編集");
  await frame().locator("#text").fill(editedText);
  await frame().locator("#when").fill(await whenValue(3));
  await frame().locator("#save").click();
  await sleep(500);
  check("edit replaces item", (await itemStatus(editText)) === null &&
    (await itemStatus(editedText)) === "pending");
  check("edited item fires -> 送信済み", await waitStatus(editedText, "sent"));

  // ---- 6. past time -> overdue, discard / send now ----
  const pastText = uniq("過去破棄");
  const pastBefore = await sendCount("/S4");
  await schedule(`talk:${groupChat.chatMid}`, pastText, -60);
  check("past time saved as 期限超過", (await itemStatus(pastText)) === "overdue");
  await sleep(2500);
  check("overdue not auto-sent", (await sendCount("/S4")) === pastBefore &&
    (await itemStatus(pastText)) === "overdue");
  await itemAction(pastText, "破棄");
  check("overdue discarded", (await itemStatus(pastText)) === null);

  const pastSendText = uniq("過去送信");
  await schedule(`talk:${groupChat.chatMid}`, pastSendText, -60);
  await itemAction(pastSendText, "今すぐ送信");
  check("overdue 今すぐ送信 -> 送信済み",
    await waitStatus(pastSendText, "sent"));
  check("overdue manual send = one RPC",
    (await sendCount("/S4")) === pastBefore + 1);

  // ---- 7. failure + resend (square handler exception) ----
  const failText = uniq("失敗再送");
  await writeFile(failFlag, "1");
  await schedule(`square:${squareChat.squareChatMid}`, failText, 2);
  check("forced failure -> 送信失敗", await waitStatus(failText, "failed"));
  const failItemText = await frame().locator(".item", { hasText: failText })
    .first().innerText();
  check("failure reason shown", failItemText.includes("qa: forced") ||
    failItemText.length > failText.length + 10,
    failItemText.replace(/\n/g, " | ").slice(0, 160));
  await rm(failFlag, { force: true });
  await itemAction(failText, "再送");
  check("resend after failure -> 送信済み", await waitStatus(failText, "sent"));
  check("resent square text in mock state exactly once",
    (await squareTexts()).filter((t) => t === failText).length === 1);

  // ---- 8. pending survives reload ----
  const keepText = uniq("再起動保持");
  await schedule(`talk:${groupChat.chatMid}`, keepText, 180);
  await page.reload();
  await page.waitForSelector(".rail", { timeout: 30000 });
  await sleep(1500);
  await openPanel();
  check("pending item survives reload",
    (await itemStatus(keepText)) === "pending");
  const keepItemText = await frame().locator(".item", { hasText: keepText })
    .first().innerText();
  check("remaining shown after reload", keepItemText.includes("あと"));
  await itemAction(keepText, "取消");

  // ---- 9. expires while app closed -> overdue on return ----
  const closedText = uniq("閉鎖中期限");
  const closedBefore = await sendCount("/S4");
  await schedule(`talk:${groupChat.chatMid}`, closedText, 5);
  await page.goto("about:blank"); // app closed: timer cannot fire
  await sleep(8000);
  check("not sent while app closed",
    (await sendCount("/S4")) === closedBefore);
  await page.goto(`${appBase}/`);
  await page.waitForSelector(".rail", { timeout: 30000 });
  await sleep(2000);
  await openPanel();
  check("expired while closed -> 期限超過 (not auto-sent)",
    (await itemStatus(closedText)) === "overdue" &&
    (await sendCount("/S4")) === closedBefore);
  await itemAction(closedText, "今すぐ送信");
  check("overdue after restart sends on user action",
    await waitStatus(closedText, "sent") &&
    (await sendCount("/S4")) === closedBefore + 1);

  // ---- 10. leftover "sending" after restart -> failed, no resend ----
  // Seed extension storage directly (as a crash mid-send would leave
  // it), reload before the running guest persists anything else.
  const sendingText = uniq("送信中再起動");
  const sendingBefore = await sendCount("/S4");
  await page.evaluate(async ({ chatMid, text }) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("linejs-app-extensions");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const key = "scheduled-send\0schedules";
    const current = await new Promise((resolve, reject) => {
      const req = db.transaction("kv", "readonly").objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result ?? []);
      req.onerror = () => reject(req.error);
    });
    current.push({
      id: "qa-leftover-sending", kind: "talk", chatMid, chatName: "QA",
      text, sendAt: Date.now() - 1000, status: "sending",
      error: null, createdAt: Date.now() - 2000,
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(current, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }, { chatMid: groupChat.chatMid, text: sendingText });
  await page.reload();
  await page.waitForSelector(".rail", { timeout: 30000 });
  await sleep(2000);
  await openPanel();
  check("leftover sending -> 送信失敗 (result unknown), not resent",
    (await itemStatus(sendingText)) === "failed" &&
    (await sendCount("/S4")) === sendingBefore);
  const sendingItemText = await frame().locator(".item", { hasText: sendingText })
    .first().innerText();
  check("leftover sending reason warns about possible duplicate",
    sendingItemText.includes("届いたか分かりません"));
  await itemAction(sendingText, "破棄");

  // ---- 11. chat room menu entry presets destination ----
  await gotoHash(`#/chats/${groupChat.chatMid}`, ".talk-room");
  await page.locator('button[aria-label="その他の操作"]').first().click();
  await page.waitForSelector(".room-header-menu", { timeout: 8000 });
  const menuBtn = page.locator(
    '.room-header-menu button[title="予約送信"]',
  ).filter({ hasText: /^\s*予約送信\s*$/ }).first();
  await menuBtn.click();
  await page.waitForSelector(
    '.ext-panel[data-ext-id="scheduled-send"]:not([hidden])', { timeout: 8000 });
  await sleep(600);
  const preset = await frame().locator("#dest").inputValue();
  check("chat menu entry presets talk destination",
    preset === `talk:${groupChat.chatMid}`, preset);

  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  check("QA completed without exception", false,
    e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
  await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
}
console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
process.exit(failures ? 1 : 0);
