// v0.9.5 QA: official-account category (userType BOT seed: in
// 公式アカウント + すべて, not in 友だち,判定 kept after reload) and
// unsent messages keep their body in the host DB; the
// plain rendering hides it, renderMessage receives the message
// itself, and unsend-keep (ui.render only) shows body + [取消済]
// even for messages received/unsent while it was not installed.
// Real backend path (linejs) against legy-mock-proxy, same harness
// as qa-events.mjs. Usage: node scripts/qa-v095.mjs [mockPort]
// No screenshots.
import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- mock (legy-mock-proxy, plain HTTP) ----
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
let mockPort = Number(process.argv[2] ?? 8917);
if (!(await portFree(mockPort))) {
  console.log(`port ${mockPort} already in use; falling back to 18917`);
  mockPort = 18917;
}
const mockBase = `http://127.0.0.1:${mockPort}`;
const mock = spawn(
  "node",
  ["../legy-mock-proxy/bin/legy-mock-proxy.mjs", "--port", String(mockPort)],
  { cwd: new URL("..", import.meta.url).pathname, stdio: "ignore" },
);
for (let i = 0; ; i++) {
  try {
    const r = await fetch(`${mockBase}/__mock__/health`);
    if (r.ok) break;
  } catch { /* not up yet */ }
  if (i > 40) throw new Error("legy-mock-proxy did not start");
  await new Promise((r) => setTimeout(r, 250));
}
await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
const state = await (await fetch(`${mockBase}/__mock__/state`)).json();
const selfMid = state.profile.mid;
const hana = state.friends[0];
const square = state.squares[0];
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);
const official = state.friends.find((f) => f.official);

// ---- static dist server (non-static proxied to the mock) ----
const distDir = new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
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

const inject = async (path, body) => {
  const r = await fetch(`${mockBase}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(`${path} failed: ${JSON.stringify(j)}`);
  return j;
};

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

const rowByMid = (mid) => page.locator(`.chat-row[data-mid="${mid}"]`).first();
const bodyText = () => page.locator("body").innerText();
const waitBody = (text, timeout = 20000) => page.waitForFunction(
  (t) => document.body.innerText.includes(t), text, { timeout },
).then(() => true).catch(() => false);
const waitBodyGone = (text, timeout = 20000) => page.waitForFunction(
  (t) => !document.body.innerText.includes(t), text, { timeout },
).then(() => true).catch(() => false);
const uniq = (tag) => `QA取消保持${tag}-${Date.now().toString(36)}`;

async function openHanaRoom() {
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await rowByMid(hana.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await sleep(800);
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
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
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1500);

  // ---- Official account category ----
  const clickCategory = async (cat) => {
    await page.locator(`.chat-category-tabs [data-category="${cat}"]`).click();
    await sleep(600);
  };
  const rowPresent = async (mid) => (await rowByMid(mid).count()) > 0;
  await clickCategory("official");
  check("official account shown in 公式アカウント category",
    await rowPresent(official.mid), official.displayName);
  await clickCategory("friends");
  check("official account absent from 友だち category",
    !(await rowPresent(official.mid)));
  await clickCategory("all");
  check("official account shown in すべて", await rowPresent(official.mid));
  await page.reload();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1500);
  await clickCategory("official");
  check("official判定 kept after reload (DB restore)",
    await rowPresent(official.mid));
  await clickCategory("all");

  // ---- long message: truncate -> popup -> close ----
  await page.locator(".chat-row", { hasText: "鈴木 健" }).first().click();
  await page.waitForSelector(".room-header", { timeout: 10000 });
  const moreBtn = page.locator(".long-text-more");
  const longBubble = page.locator(".msg-text", { hasText: "長文seed開始" }).first();
  check("long message truncated with 続きを読む, tail hidden in bubble",
    await moreBtn.first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false) &&
    !(await longBubble.innerText()).includes("長文seed末尾"));
  check("short messages have no 続きを読む (only the long one)",
    (await moreBtn.count()) === 1, `count=${await moreBtn.count()}`);
  await moreBtn.first().click();
  const popup = page.locator(".long-text-full");
  check("popup shows full text incl. tail",
    await popup.waitFor({ timeout: 5000 }).then(() => true).catch(() => false) &&
    (await popup.innerText()).includes("長文seed末尾"));
  await page.keyboard.press("Escape");
  check("popup closes with Esc",
    await popup.waitFor({ state: "detached", timeout: 5000 }).then(() => true).catch(() => false));
  await moreBtn.first().click();
  await popup.waitFor({ timeout: 5000 });
  await page.locator(".popup-backdrop").click({ position: { x: 5, y: 5 } });
  check("popup closes with outside click",
    await popup.waitFor({ state: "detached", timeout: 5000 }).then(() => true).catch(() => false));
  await page.goBack().catch(() => {});
  await page.waitForSelector(".chat-row", { timeout: 10000 }).catch(() => {});

  // ---- Talk: receive + unsend while unsend-keep is NOT installed ----
  await openHanaRoom();
  // Seed unsent message (history UNSENT="true" + body): plain
  // rendering hides the body.
  const seedUnsentText = "取消済みseedメッセージ（モック）";
  check("seed UNSENT history message: body hidden (no extension)",
    await waitBody("送信を取り消しました") && !(await bodyText()).includes(seedUnsentText));
  // Bubble look unified with official reply form.
  const bubbleStyles = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const before = getComputedStyle(el, "::before");
      return { bg: cs.backgroundColor, radius: cs.borderTopLeftRadius,
        pad: cs.padding, tail: before.content, tailW: before.width,
        colMax: getComputedStyle(el.closest(".msg-col")).maxWidth };
    };
    return { other: pick(".bubble-other:not(.bubble-sticker)"),
      own: pick(".bubble-own:not(.bubble-sticker)") };
  });
  check("other bubble #efefef / radius 17.5px / padding 10px 12px / tail 12px",
    bubbleStyles.other?.bg === "rgb(239, 239, 239)" &&
    bubbleStyles.other?.radius === "17.5px" &&
    bubbleStyles.other?.pad === "10px 12px" &&
    bubbleStyles.other?.tailW === "12px", JSON.stringify(bubbleStyles.other));
  check("own bubble #c3f69d / radius 17.5px / tail 12px",
    bubbleStyles.own?.bg === "rgb(195, 246, 157)" &&
    bubbleStyles.own?.radius === "17.5px" &&
    bubbleStyles.own?.tailW === "12px", JSON.stringify(bubbleStyles.own));
  const darkStyles = await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    const bg = (sel) => getComputedStyle(document.querySelector(sel)).backgroundColor;
    const out = { other: bg(".bubble-other:not(.bubble-sticker)"),
      own: bg(".bubble-own:not(.bubble-sticker)") };
    delete document.documentElement.dataset.theme;
    return out;
  });
  check("dark theme bubbles use dark tokens (other #2a2a2a / own #2f7d3b)",
    darkStyles.other === "rgb(42, 42, 42)" && darkStyles.own === "rgb(47, 125, 59)",
    JSON.stringify(darkStyles));
  const talkText = uniq("Talk");
  const injected = await inject("/__mock__/inject-message",
    { from: hana.mid, to: selfMid, text: talkText });
  check("talk message rendered", await waitBody(talkText));
  await inject("/__mock__/inject-unsend",
    { to: hana.mid, messageId: injected.messageId });
  check("unsent rendering hides the body (no extension)",
    await waitBodyGone(talkText) && await waitBody("送信を取り消しました"));

  // ---- reload: DB keeps body+flag, plain rendering still hides ----
  await page.reload();
  await page.waitForSelector(".chat-row, .msg-row", { timeout: 30000 });
  await sleep(1500);
  await openHanaRoom();
  check("after reload: plain unsent rendering, body hidden",
    await waitBody("送信を取り消しました") && !(await bodyText()).includes(talkText));

  // ---- install unsend-keep (after the fact) ----
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: "送信取り消し無効化" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "unsend-keep"),
    null, { timeout: 10000 },
  );
  const scopes = await page.evaluate(() =>
    window.__lineextHost.records().find((r) => r.id === "unsend-keep")?.manifest.scopes);
  check("unsend-keep scopes are ui.render only",
    JSON.stringify(scopes) === JSON.stringify(["ui.render"]), JSON.stringify(scopes));
  await page.waitForFunction(
    () => window.__lineextHost.isGuestReady("unsend-keep"), null, { timeout: 10000 });

  await openHanaRoom();
  const kept = page.locator(".ext-unsent-kept", { hasText: talkText });
  check("unsend-keep shows retained body + [取消済] (received while not installed)",
    await kept.first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false) &&
    (await kept.first().innerText()).includes("取消済"));

  const seedKept = page.locator(".ext-unsent-kept", { hasText: seedUnsentText });
  check("seed UNSENT history message: body + [取消済] with unsend-keep",
    await seedKept.first().waitFor({ timeout: 10000 }).then(() => true).catch(() => false) &&
    (await seedKept.first().innerText()).includes("取消済"));

  // ---- disable: back to plain unsent rendering ----
  await page.evaluate(() => window.__lineextHost.setEnabled("unsend-keep", false));
  check("disabled: body hidden again",
    await waitBodyGone(talkText) && await waitBody("送信を取り消しました"));
  await page.evaluate(() => window.__lineextHost.setEnabled("unsend-keep", true));
  await page.waitForFunction(
    () => window.__lineextHost.isGuestReady("unsend-keep"), null, { timeout: 10000 });
  check("re-enabled: body + badge back", await waitBody(talkText));

  // ---- Square: inject + unsend, kept; reload keeps it ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), square.name,
    { timeout: 20000 },
  );
  await sleep(800);
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await sleep(800);
  const sqText = uniq("Square");
  const sqInjected = await inject("/__mock__/inject-square-message",
    { to: squareChat.squareChatMid, text: sqText });
  check("square message rendered", await waitBody(sqText));
  await inject("/__mock__/inject-unsend",
    { to: squareChat.squareChatMid, messageId: sqInjected.messageId });
  const sqKept = page.locator(".ext-unsent-kept", { hasText: sqText });
  const sqKeptOk = await sqKept.first().waitFor({ timeout: 20000 })
    .then(() => true).catch(() => false);
  if (!sqKeptOk) {
    console.log("square room text:", (await bodyText()).replace(/\n/g, " | ").slice(-600));
  }
  check("square unsent kept with [取消済]",
    sqKeptOk && (await sqKept.first().innerText()).includes("取消済"));

  await page.reload();
  await page.waitForSelector(".chat-row, .msg-row", { timeout: 30000 });
  await sleep(2000);
  // Hash route survives reload; the square room reopens from DB/history.
  const sqKeptAfter = page.locator(".ext-unsent-kept", { hasText: sqText });
  check("square unsent body retained after reload",
    await sqKeptAfter.first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false));

  check("no page errors", errors.length === 0,
    [...new Set(errors)].slice(0, 5).join(" | ").slice(0, 300));
} catch (e) {
  failures++;
  console.log(`FAIL exception: ${e?.stack ?? e}`);
  console.log("body text:", (await bodyText().catch(() => ""))
    .replace(/\n/g, " | ").slice(0, 500));
} finally {
  console.log("page errors:",
    [...new Set(errors)].slice(0, 10).join(" || ") || "none");
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
