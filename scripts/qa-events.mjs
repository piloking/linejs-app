// v0.8.7 QA: incoming-event rendering + getMessageBoxes call count,
// real backend path (linejs) against legy-mock-proxy (plain HTTP).
// Spawns the mock itself (default port 8917; falls back if occupied),
// serves the prebuilt dist/ as-is (no rebuild), QR-logs in, then:
//   1. inject-message while the Talk room is open -> rendered
//   2. inject-message while the Talk list is open -> unread + last text
//   3. inject-square-message in Square room / Square chat list likewise
//   4. getMessageBoxes count (GET /__mock__/requests) at every stage:
//      login/list, room open, event, re-open, Square. Design (2026-12-21):
//      getMessageBoxes runs only on the initial sync (no DB); afterwards
//      boxes are updated from events only — so the total must stay 1.
//      (An older dist with the 30s boxes TTL will show a 2nd fetch after
//      ~30s; the stage table + fetch gap identify that case.)
//   5. Keepメモ row in the Talk list (only if the mock seed has a
//      self chat; reported as SKIP otherwise).
// Usage: node scripts/qa-events.mjs [mockPort]
// No screenshots.
//
// Serving note: the mock sends no CORS headers (same-origin only, per
// its README). Existing real-backend QAs inject the bookmarklet bundle
// on the mock origin, but dist-bookmarklet may lag dist/. So here the
// dist server reverse-proxies every non-static path to the mock and
// the app endpoint points at the dist origin: same-origin, current
// dist build, mock request log still counts the RPCs.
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
const skip = (name, detail = "") =>
  console.log(`SKIP ${name}${detail ? ` (${detail})` : ""}`);

// ---- mock (legy-mock-proxy, plain HTTP) ----
async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/__mock__/health`, {
      signal: AbortSignal.timeout(800),
    });
    return false; // something already answers: do not hijack/reset it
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
const hana = state.friends[0]; // 佐藤 花 (inject-message default sender)
const ken = state.friends[1];
const square = state.squares[0]; // モック開発スクエア
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);
const seedHasSelfChat = state.chats.some((c) => c.chatMid === selfMid);
console.log(
  `mock ${mockBase} self=${selfMid.slice(0, 6)}… peer=${hana.displayName} ` +
  `square=${square.name}/${squareChat.name} seedSelfChat=${seedHasSelfChat}`,
);

// ---- static dist server ----
const distDir = new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const isStatic = url.pathname === "/" || url.pathname === "/index.html" ||
    url.pathname.startsWith("/assets/") || url.pathname.startsWith("/i18n/");
  if (!isStatic) {
    // Reverse-proxy to the mock (streaming: /P4 long-poll must not buffer).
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

// ---- request counting ----
const t0 = Date.now();
const stages = [];
async function snapshot(label) {
  const { requests } = await (await fetch(`${mockBase}/__mock__/requests`)).json();
  const count = (rpc) => requests.filter((r) => r.rpc === rpc).length;
  const boxTimes = requests.filter((r) => r.rpc === "getMessageBoxes")
    .map((r) => r.at);
  const row = {
    label, boxTimes,
    atSec: ((Date.now() - t0) / 1000).toFixed(1),
    getMessageBoxes: count("getMessageBoxes"),
    getAllChatMids: count("getAllChatMids"),
    getChats: count("getChats"),
    sendChatChecked: count("sendChatChecked"),
  };
  stages.push(row);
  console.log(
    `STAGE ${label}: t=${row.atSec}s getMessageBoxes=${row.getMessageBoxes} ` +
    `getAllChatMids=${row.getAllChatMids} getChats=${row.getChats} sendChatChecked=${row.sendChatChecked}`,
  );
  return row;
}
// Design: getMessageBoxes only on initial sync, then event updates
// only. Any increase after login is a failure; if it happens ~30s
// after the previous fetch, the dist still has the old boxes TTL.
function checkBoxesDelta(name, prev, next) {
  const delta = next.getMessageBoxes - prev.getMessageBoxes;
  let detail = `${prev.getMessageBoxes} -> ${next.getMessageBoxes}`;
  if (delta > 0 && next.boxTimes.length >= 2) {
    const gapSec = (next.boxTimes.at(-1) - next.boxTimes.at(-2)) / 1000;
    detail += `, gap since previous fetch ${gapSec.toFixed(1)}s` +
      (gapSec >= 29 ? " (old 30s-TTL dist?)" : "");
  }
  check(name, delta === 0, detail);
}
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
const errors = []; // pageerror only
const resourceErrors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") resourceErrors.push(m.text());
});
page.on("response", (r) => {
  if (r.status() >= 400) {
    const u = new URL(r.url());
    resourceErrors.push(`${r.status()} ${u.origin}${u.pathname}`);
  }
});
page.on("requestfailed", (r) => {
  const u = new URL(r.url());
  resourceErrors.push(`FAILED ${u.origin}${u.pathname} ${r.failure()?.errorText}`);
});

const rowByMid = (mid) => page.locator(`.chat-row[data-mid="${mid}"]`).first();
async function rowInfo(mid) {
  const row = rowByMid(mid);
  if (!(await row.count())) return null;
  const badge = row.locator(".badge").first();
  return {
    text: (await row.innerText()).replace(/\n/g, " | "),
    unread: (await badge.count()) ? Number(await badge.innerText()) || 0 : 0,
  };
}
const waitBodyText = async (text, timeout = 20000) => {
  const start = Date.now();
  const ok = await page.waitForFunction(
    (t) => document.body.innerText.includes(t), text, { timeout },
  ).then(() => true).catch(() => false);
  console.log(`  render latency: ${((Date.now() - start) / 1000).toFixed(1)}s ok=${ok}`);
  return ok;
};
const uniq = (tag) => `QAイベント${tag}-${Date.now().toString(36)}`;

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
  }, appBase); // endpoint = dist origin; non-static paths proxy to mock
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(2000); // settle: initial list + sync baseline
  const sLogin = await snapshot("login+talk-list");

  // ---- Keepメモ ----
  const listNames = await page.locator(".chat-row .list-row-name").allInnerTexts();
  console.log(`talk list rows: ${listNames.map((n) => n.trim()).join(", ")}`);
  if (seedHasSelfChat) {
    check("Keepメモ shown for self chat in talk list",
      listNames.some((n) => n.includes("Keepメモ")));
  } else {
    skip("Keepメモ in talk list",
      "mock seed has no self chat (state.chats has no chatMid==profile.mid)");
  }

  // ---- 1. Talk room open + inject ----
  await rowByMid(hana.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1000);
  const sRoom = await snapshot("talk-room-open");
  checkBoxesDelta("room open does not refetch getMessageBoxes", sLogin, sRoom);

  const talkRoomText = uniq("ルーム");
  await inject("/__mock__/inject-message",
    { from: hana.mid, to: selfMid, text: talkRoomText });
  check("inject-message rendered in open Talk room",
    await waitBodyText(talkRoomText));
  await page.waitForTimeout(1500);
  const sRoomEvent = await snapshot("talk-room-event");
  checkBoxesDelta("talk event does not refetch getMessageBoxes", sRoom, sRoomEvent);

  // ---- 2. Talk list open + inject (unread + last message) ----
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 10000 });
  await page.waitForTimeout(800);
  const beforeList = await rowInfo(hana.mid);
  const sList = await snapshot("back-to-talk-list");
  const talkListText = uniq("一覧");
  await inject("/__mock__/inject-message",
    { from: hana.mid, to: selfMid, text: talkListText });
  const listUpdated = await page.waitForFunction(
    ({ mid, t }) => document
      .querySelector(`.chat-row[data-mid="${mid}"]`)?.textContent?.includes(t),
    { mid: hana.mid, t: talkListText }, { timeout: 20000 },
  ).then(() => true).catch(() => false);
  await page.waitForTimeout(800);
  const afterList = await rowInfo(hana.mid);
  check("inject-message updates talk list last message", listUpdated,
    afterList?.text ?? "row missing");
  // Immediate value can transiently double-count (differential patch +
  // listChats refetch); assert the settled value, log both.
  const immediateUnread = afterList?.unread;
  await page.waitForTimeout(2500);
  const settledList = await rowInfo(hana.mid);
  check("talk list unread increments on event (settled)",
    !!beforeList && !!settledList && settledList.unread === beforeList.unread + 1,
    `${beforeList?.unread} -> immediate ${immediateUnread} -> settled ${settledList?.unread}`);
  const sListEvent = await snapshot("talk-list-event");
  checkBoxesDelta("talk list event does not refetch getMessageBoxes", sList, sListEvent);

  // ---- room re-open x2 (other peer, then back) ----
  await rowByMid(ken.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(600);
  await rowByMid(hana.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);
  const sReopen = await snapshot("talk-room-reopen-x2");
  checkBoxesDelta("re-opening rooms does not refetch getMessageBoxes", sListEvent, sReopen);

  // ---- 3. Square room + inject ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), square.name,
    { timeout: 20000 },
  );
  await page.waitForTimeout(1000);
  const sSquareList = await snapshot("square-list");
  await rowByMid(square.mid).click();
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), squareChat.name,
    { timeout: 15000 },
  );
  await page.waitForTimeout(800);
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1000);
  const sSquareRoom = await snapshot("square-room-open");

  const sqRoomText = uniq("Squareルーム");
  await inject("/__mock__/inject-square-message",
    { to: squareChat.squareChatMid, text: sqRoomText });
  check("inject-square-message rendered in open Square room",
    await waitBodyText(sqRoomText));
  await page.waitForTimeout(1500);
  const sSquareEvent = await snapshot("square-room-event");
  checkBoxesDelta("square event does not refetch getMessageBoxes", sSquareRoom, sSquareEvent);

  // ---- 4. Square chat list + inject (unread + last message) ----
  await page.evaluate((mid) => { location.hash = `#/squares/${mid}`; }, square.mid);
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await page.waitForTimeout(800);
  const beforeSq = await rowInfo(squareChat.squareChatMid);
  const sqListText = uniq("Square一覧");
  await inject("/__mock__/inject-square-message",
    { to: squareChat.squareChatMid, text: sqListText });
  const sqListUpdated = await page.waitForFunction(
    ({ mid, t }) => document
      .querySelector(`.chat-row[data-mid="${mid}"]`)?.textContent?.includes(t),
    { mid: squareChat.squareChatMid, t: sqListText }, { timeout: 20000 },
  ).then(() => true).catch(() => false);
  await page.waitForTimeout(800);
  const afterSq = await rowInfo(squareChat.squareChatMid);
  check("inject-square-message updates square chat list last message",
    sqListUpdated, afterSq?.text ?? "row missing");
  check("square chat list unread increments on event",
    !!beforeSq && !!afterSq && afterSq.unread === beforeSq.unread + 1,
    `${beforeSq?.unread} -> ${afterSq?.unread}`);

  // Square top list reflects it too.
  await page.evaluate(() => { location.hash = "#/squares"; });
  const sqTopUpdated = await page.waitForFunction(
    ({ mid, t }) => document
      .querySelector(`.chat-row[data-mid="${mid}"]`)?.textContent?.includes(t),
    { mid: square.mid, t: sqListText }, { timeout: 15000 },
  ).then(() => true).catch(() => false);
  check("square top list shows injected last message", sqTopUpdated,
    (await rowInfo(square.mid))?.text ?? "row missing");

  const sFinal = await snapshot("final");
  console.log("getMessageBoxes by stage: " +
    stages.map((s) => `${s.label}=${s.getMessageBoxes}`).join(" "));
  check("getMessageBoxes total is exactly 1 (initial sync only)",
    sFinal.getMessageBoxes === 1, `total=${sFinal.getMessageBoxes} at t=${sFinal.atSec}s`);

  check("no page errors", errors.length === 0,
    [...new Set(errors)].slice(0, 5).join(" | ").slice(0, 300));
  console.log("resource/console errors:",
    [...new Set(resourceErrors)].slice(0, 10).join(" || ") || "none");
} catch (e) {
  failures++;
  console.log(`FAIL exception: ${e?.stack ?? e}`);
  console.log("body text:", (await page.locator("body").innerText().catch(() => ""))
    .replace(/\n/g, " | ").slice(0, 500));
  await snapshot("at-failure").catch(() => {});
} finally {
  console.log("page errors:",
    [...new Set(errors)].slice(0, 10).join(" || ") || "none");
  console.log("resource/console errors:",
    [...new Set(resourceErrors)].slice(0, 10).join(" || ") || "none");
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
