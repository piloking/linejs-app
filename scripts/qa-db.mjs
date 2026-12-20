// DB-cache QA (design: ~/workspace/line-apk-census/DB-CACHE.md §3.5).
// Real backend path (linejs) against legy-mock-proxy (plain HTTP),
// same harness as qa-events.mjs: spawns the mock itself (default port
// 8917; falls back if occupied), serves the prebuilt dist/ as-is (no
// rebuild) with non-static paths reverse-proxied to the mock, QR login.
// obsMode=direct so OBS media goes through the mock origin (/r/*).
//
// Verified items (numbering = task/design order; execution order is
// 1,2,3,4,5,8,6,7 because logout must be last and the blocked-RPC
// reload can disturb the session):
//   1. First login -> talk list: getMessageBoxes exactly 1.
//      (Square list is visited once here too, so the Square bootstrap
//      fetchMyEvents-without-syncToken happens in this phase; a lazy
//      Square bootstrap on first open is not a violation later.)
//   2. Reload (restart equivalent) -> talk list: getMessageBoxes +0,
//      fetchMyEvents added entries are syncToken-only (tokenless +0).
//   3. inject-message while talk list open: last message + unread
//      update, getMessageBoxes +0, unread time series never exceeds
//      before+1 (no transient double count).
//   4. Open room -> history, getMessageBoxes +0; re-open room:
//      getPreviousMessagesV2WithRequest delta is 0 or < first open.
//   5. Square list / chat list / room display + inject reflection
//      (unread series likewise), getMessageBoxes +0, tokenless
//      fetchMyEvents +0.
//   8. Media: re-displaying the same seed image (room re-open, then
//      after reload) adds no OBS GET for that path (requestLog).
//   6. DB instant display: all non-static requests aborted via route
//      interception, reload -> talk list still rendered from DB
//      (including the item-3 last message text).
//   7. Logout -> IndexedDB cache stores empty (chats/messages/
//      contacts/members/squares/squareChats/stickerPackages/
//      mediaMeta/notes) and Cache Storage has no
//      linejs-app-media-v1. A missing store counts as FAIL
//      (DB not implemented), reported per store.
// Each item prints PASS/FAIL with measured values; exit code is
// non-zero if any item fails. No screenshots.
//
// Mock dependency: requestLog RPC entries carry an argument summary
// (fetchMyEvents hasSyncToken, getPreviousMessagesV2WithRequest
// chatMid/count) — see legy-mock-proxy #rpcLogSummary. OBS downloads
// are counted from the generic {method,path} log entries (/r/*, /obs/*).
//
// Usage: node scripts/qa-db.mjs [mockPort]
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
const info = (msg) => console.log(`INFO ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const square = state.squares[0]; // モック開発スクエア
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);
console.log(
  `mock ${mockBase} self=${selfMid.slice(0, 6)}… peer=${hana.displayName} ` +
  `square=${square.name}/${squareChat.name}`,
);

// ---- static dist server + reverse proxy to mock (as qa-events) ----
const distDir = new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const isStaticPath = (p) => p === "/" || p === "/index.html" ||
  p.startsWith("/assets/") || p.startsWith("/i18n/") || p === "/favicon.ico";
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (!isStaticPath(url.pathname)) {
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

// ---- request counting (mock requestLog) ----
async function snapshot(label) {
  const { requests } = await (await fetch(`${mockBase}/__mock__/requests`)).json();
  const rpc = (name) => requests.filter((r) => r.rpc === name);
  const fetchMyEvents = rpc("fetchMyEvents");
  const obsGets = {};
  for (const r of requests) {
    if (r.method === "GET" && (r.path?.startsWith("/r/") || r.path?.startsWith("/obs/"))) {
      obsGets[r.path] = (obsGets[r.path] ?? 0) + 1;
    }
  }
  const row = {
    label,
    boxes: rpc("getMessageBoxes").length,
    fetchMyEvents: fetchMyEvents.length,
    fetchMyEventsTokenless: fetchMyEvents.filter((r) => !r.hasSyncToken).length,
    prevMsgs: rpc("getPreviousMessagesV2WithRequest"),
    obsGets,
    logSize: requests.length,
  };
  row.prevMsgsFor = (mid) => row.prevMsgs.filter((r) => r.chatMid === mid).length;
  console.log(
    `STAGE ${label}: getMessageBoxes=${row.boxes} ` +
    `fetchMyEvents=${row.fetchMyEvents}(tokenless=${row.fetchMyEventsTokenless}) ` +
    `getPreviousMessagesV2WithRequest=${row.prevMsgs.length} ` +
    `obsGets=${JSON.stringify(obsGets)} log=${row.logSize}`,
  );
  return row;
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
const errors = [];
const resourceErrors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") resourceErrors.push(m.text());
});

// Item 6 switch: abort every non-static request while blockRpc is on.
let blockRpc = false;
await page.route(`${appBase}/**`, async (route) => {
  const { pathname } = new URL(route.request().url());
  if (blockRpc && !isStaticPath(pathname)) return route.abort("failed");
  return route.continue();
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
const unreadOf = (mid) => page.evaluate((m) => {
  const badge = document.querySelector(`.chat-row[data-mid="${m}"] .badge`);
  return badge ? Number(badge.textContent) || 0 : 0;
}, mid).catch(() => -1);
const rowHasText = (mid, t) => page.evaluate(
  ({ m, text }) => document
    .querySelector(`.chat-row[data-mid="${m}"]`)?.textContent?.includes(text) ?? false,
  { m: mid, text: t },
).catch(() => false);
const waitBodyText = (text, timeout = 20000) => page.waitForFunction(
  (t) => document.body.innerText.includes(t), text, { timeout },
).then(() => true).catch(() => false);
const gotoHash = async (hash) => {
  await page.evaluate((h) => { location.hash = h; }, hash);
};
const uniq = (tag) => `QADB${tag}-${Date.now().toString(36)}`;

// After a reload the stored token should restore the session without
// a QR login. Returns "auto" | "qr" | "none".
async function ensureLoggedIn(timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.locator(".chat-row").count().catch(() => 0)) return "auto";
    const qr = page.locator("button", { hasText: "QRコードログイン" }).last();
    if (await qr.isVisible().catch(() => false)) {
      await qr.click();
      const ok = await page.waitForSelector(".chat-row", { timeout: 30000 })
        .then(() => true).catch(() => false);
      return ok ? "qr" : "none";
    }
    await sleep(300);
  }
  return "none";
}

// Poll the unread badge after an inject; returns the deduped series.
// Stops once the row shows the injected text and 2s have passed
// since, or at timeout.
async function unreadSeries(mid, text, timeout = 10000) {
  const series = [];
  const start = Date.now();
  let textAt = null;
  while (Date.now() - start < timeout) {
    const u = await unreadOf(mid);
    if (series.at(-1) !== u) series.push(u);
    if (textAt === null && await rowHasText(mid, text)) textAt = Date.now();
    if (textAt !== null && Date.now() - textAt > 2000) break;
    await sleep(120);
  }
  return { series, textShown: textAt !== null };
}

async function openSquareRoom() {
  await gotoHash("#/squares");
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), square.name,
    { timeout: 20000 },
  );
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await sleep(500);
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
}
async function showSeedImage() {
  // Seed image may sit anywhere in history; scroll through so a
  // visibility-lazy loader would trigger, then settle.
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = 0;
  });
  await sleep(700);
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
  const ok = await page.waitForSelector(".media-preview", { timeout: 10000 })
    .then(() => true).catch(() => false);
  await sleep(2000);
  return ok;
}

let talkListText = "";
try {
  // ---- 1. first login -> talk list (+ square bootstrap visit) ----
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.clear();
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, appBase); // endpoint = dist origin; non-static paths proxy to mock
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(2000);
  // Square bootstrap (fetchMyEvents without syncToken is expected here).
  await gotoHash("#/squares");
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), square.name,
    { timeout: 20000 },
  ).catch(() => {});
  await sleep(1500);
  await gotoHash("#/chats");
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await sleep(1000);
  const s1 = await snapshot("1-first-login");
  check("1. getMessageBoxes exactly 1 on first login/list",
    s1.boxes === 1, `count=${s1.boxes}`);
  info(`1. fetchMyEvents bootstrap: total=${s1.fetchMyEvents} tokenless=${s1.fetchMyEventsTokenless}`);

  // ---- 2. reload -> list, no boxes, syncToken-only fetchMyEvents ----
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  const relogin2 = await ensureLoggedIn();
  await sleep(2500); // settle: DB display + differential sync
  const s2 = await snapshot("2-after-reload");
  check("2. reload restores session without QR login",
    relogin2 === "auto", `mode=${relogin2}`);
  check("2. getMessageBoxes +0 after reload",
    s2.boxes - s1.boxes === 0, `${s1.boxes} -> ${s2.boxes}`);
  check("2. fetchMyEvents after reload is syncToken-only (tokenless +0)",
    s2.fetchMyEventsTokenless - s1.fetchMyEventsTokenless === 0,
    `tokenless ${s1.fetchMyEventsTokenless} -> ${s2.fetchMyEventsTokenless}, ` +
    `added total=${s2.fetchMyEvents - s1.fetchMyEvents}`);

  // ---- 3. inject while talk list open ----
  await gotoHash("#/chats");
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await sleep(800);
  const before3 = await rowInfo(hana.mid);
  const s3pre = await snapshot("3-pre-inject");
  talkListText = uniq("一覧");
  await inject("/__mock__/inject-message",
    { from: hana.mid, to: selfMid, text: talkListText });
  const series3 = await unreadSeries(hana.mid, talkListText);
  const after3 = await rowInfo(hana.mid);
  const s3 = await snapshot("3-after-inject");
  info(`3. unread series: ${series3.series.join(" -> ")} (before=${before3?.unread})`);
  check("3. inject updates talk list last message", series3.textShown,
    after3?.text ?? "row missing");
  check("3. unread +1 with no transient double count",
    !!before3 && series3.series.length > 0 &&
      Math.max(...series3.series) === before3.unread + 1 &&
      series3.series.at(-1) === before3.unread + 1,
    `before=${before3?.unread} series=[${series3.series.join(",")}]`);
  check("3. getMessageBoxes +0 on talk event",
    s3.boxes - s3pre.boxes === 0, `${s3pre.boxes} -> ${s3.boxes}`);

  // ---- 4. room open / re-open ----
  const s4pre = await snapshot("4-pre-room");
  await rowByMid(hana.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  const historyShown = await waitBodyText(talkListText, 15000);
  await sleep(1000);
  const s4a = await snapshot("4-room-open-1st");
  const prevDelta1 = s4a.prevMsgsFor(hana.mid) - s4pre.prevMsgsFor(hana.mid);
  check("4. room history shows injected message", historyShown);
  await gotoHash("#/chats");
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await sleep(800);
  const s4pre2 = await snapshot("4-pre-reopen");
  await rowByMid(hana.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await sleep(1000);
  const s4b = await snapshot("4-room-open-2nd");
  const prevDelta2 = s4b.prevMsgsFor(hana.mid) - s4pre2.prevMsgsFor(hana.mid);
  check("4. getMessageBoxes +0 across room open/re-open",
    s4b.boxes - s4pre.boxes === 0, `${s4pre.boxes} -> ${s4b.boxes}`);
  check("4. re-open fetches only the missing history (0 or < 1st open)",
    prevDelta2 === 0 || prevDelta2 < prevDelta1,
    `getPreviousMessagesV2WithRequest delta 1st=${prevDelta1} 2nd=${prevDelta2}`);

  // ---- 5. Square list / chat list / room + inject ----
  const s5pre = await snapshot("5-pre-square");
  await gotoHash("#/squares");
  const sqListShown = await page.waitForFunction(
    (name) => document.body.innerText.includes(name), square.name,
    { timeout: 20000 },
  ).then(() => true).catch(() => false);
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await sleep(800);
  const before5 = await rowInfo(squareChat.squareChatMid);
  const sqListText = uniq("Square一覧");
  await inject("/__mock__/inject-square-message",
    { to: squareChat.squareChatMid, text: sqListText });
  const series5 = await unreadSeries(squareChat.squareChatMid, sqListText);
  info(`5. square unread series: ${series5.series.join(" -> ")} (before=${before5?.unread})`);
  check("5. square list shows square", sqListShown, square.name);
  check("5. inject updates square chat list last message", series5.textShown,
    (await rowInfo(squareChat.squareChatMid))?.text ?? "row missing");
  check("5. square unread +1 with no transient double count",
    !!before5 && series5.series.length > 0 &&
      Math.max(...series5.series) === before5.unread + 1 &&
      series5.series.at(-1) === before5.unread + 1,
    `before=${before5?.unread} series=[${series5.series.join(",")}]`);
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  const sqHistoryShown = await waitBodyText(sqListText, 15000);
  const sqRoomText = uniq("Squareルーム");
  await inject("/__mock__/inject-square-message",
    { to: squareChat.squareChatMid, text: sqRoomText });
  const sqRoomShown = await waitBodyText(sqRoomText, 20000);
  await sleep(1000);
  const s5 = await snapshot("5-after-square");
  check("5. square room history + live inject rendered",
    sqHistoryShown && sqRoomShown,
    `history=${sqHistoryShown} live=${sqRoomShown}`);
  check("5. getMessageBoxes +0 across square display/inject",
    s5.boxes - s5pre.boxes === 0, `${s5pre.boxes} -> ${s5.boxes}`);
  check("5. tokenless fetchMyEvents +0 across square display/inject",
    s5.fetchMyEventsTokenless - s5pre.fetchMyEventsTokenless === 0,
    `tokenless ${s5pre.fetchMyEventsTokenless} -> ${s5.fetchMyEventsTokenless}`);

  // ---- 8. media: same image re-display adds no OBS GET ----
  // First display happens here (seed image in the square room).
  const seedShown1 = await showSeedImage();
  const s8a = await snapshot("8-media-1st-display");
  const seedPaths = Object.keys(s8a.obsGets);
  info(`8. OBS GET paths after 1st display: ${JSON.stringify(s8a.obsGets)}`);
  check("8. seed image displayed and OBS GET recorded (precondition)",
    seedShown1 && seedPaths.length > 0,
    `preview=${seedShown1} paths=${seedPaths.join(",") || "none"}`);
  await page.evaluate((mid) => { location.hash = `#/squares/${mid}`; }, square.mid);
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await sleep(800);
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  const seedShown2 = await showSeedImage();
  const s8b = await snapshot("8-media-reopen");
  const obsDeltaReopen = seedPaths.map(
    (p) => `${p}: ${s8a.obsGets[p]} -> ${s8b.obsGets[p] ?? 0}`);
  check("8. room re-open re-display adds no OBS GET",
    seedShown2 && seedPaths.every((p) => (s8b.obsGets[p] ?? 0) === s8a.obsGets[p]),
    obsDeltaReopen.join("; ") || "no seed path");
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  const relogin8 = await ensureLoggedIn();
  await openSquareRoom();
  const seedShown3 = await showSeedImage();
  const s8c = await snapshot("8-media-after-reload");
  const obsDeltaReload = seedPaths.map(
    (p) => `${p}: ${s8b.obsGets[p] ?? 0} -> ${s8c.obsGets[p] ?? 0}`);
  check("8. after reload, same image adds no OBS GET (media cache persists)",
    seedShown3 && seedPaths.every((p) => (s8c.obsGets[p] ?? 0) === (s8b.obsGets[p] ?? 0)),
    `relogin=${relogin8} ${obsDeltaReload.join("; ") || "no seed path"}`);

  // ---- 6. DB instant display with all RPC blocked ----
  await gotoHash("#/chats");
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await sleep(800);
  const s6pre = await snapshot("6-pre-block");
  blockRpc = true;
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  const dbRowShown = await page.waitForSelector(
    `.chat-row[data-mid="${hana.mid}"]`, { timeout: 15000 },
  ).then(() => true).catch(() => false);
  await sleep(1500);
  const dbRow = dbRowShown ? await rowInfo(hana.mid) : null;
  const bodyDuringBlock = (await page.locator("body").innerText().catch(() => ""))
    .replace(/\n/g, " | ").slice(0, 300);
  check("6. talk list rendered from DB with all RPC blocked",
    dbRowShown && !!dbRow && dbRow.text.includes(talkListText),
    dbRow ? dbRow.text : `no row; body: ${bodyDuringBlock}`);
  blockRpc = false;
  await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
  const relogin6 = await ensureLoggedIn();
  await sleep(2000);
  const s6 = await snapshot("6-after-unblock");
  info(`6. recovery after unblock: relogin=${relogin6} ` +
    `getMessageBoxes ${s6pre.boxes} -> ${s6.boxes} (info only)`);

  // ---- 7. logout clears cache stores + media Cache Storage ----
  await gotoHash("#/settings/basic");
  const logoutBtn = page.locator("button", { hasText: "ログアウト" }).first();
  await logoutBtn.waitFor({ timeout: 15000 });
  await logoutBtn.click();
  const backToLogin = await page.waitForSelector("text=QR", { timeout: 20000 })
    .then(() => true).catch(() => false);
  await sleep(1000);
  const cacheState = await page.evaluate(async () => {
    const CACHE_STORES = ["chats", "messages", "contacts", "members",
      "squares", "squareChats", "stickerPackages", "mediaMeta", "notes"];
    const out = { dbExists: false, stores: {}, cacheKeys: [] };
    const dbs = await indexedDB.databases().catch(() => []);
    out.dbExists = dbs.some((d) => d.name === "linejs-app");
    if (out.dbExists) {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("linejs-app");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      out.version = db.version;
      out.storeNames = [...db.objectStoreNames];
      for (const name of [...CACHE_STORES, "meta"]) {
        if (!db.objectStoreNames.contains(name)) {
          out.stores[name] = "missing";
          continue;
        }
        out.stores[name] = await new Promise((resolve) => {
          const req = db.transaction(name, "readonly").objectStore(name).count();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(`error:${req.error}`);
        });
      }
      db.close();
    }
    out.cacheKeys = await caches.keys().catch(() => []);
    return out;
  });
  info(`7. after logout: ${JSON.stringify(cacheState)}`);
  const CACHE_STORES = ["chats", "messages", "contacts", "members",
    "squares", "squareChats", "stickerPackages", "mediaMeta", "notes"];
  check("7. logout returns to login screen", backToLogin);
  check("7. IndexedDB cache stores empty after logout",
    cacheState.dbExists &&
      CACHE_STORES.every((n) => cacheState.stores[n] === 0),
    CACHE_STORES.map((n) => `${n}=${cacheState.stores[n] ?? "?"}`).join(" ") +
      (cacheState.dbExists ? "" : " (linejs-app DB absent)"));
  check("7. Cache Storage linejs-app-media-v1 absent after logout",
    !cacheState.cacheKeys.includes("linejs-app-media-v1"),
    `keys=[${cacheState.cacheKeys.join(",")}]`);

  const sFinal = await snapshot("final");
  info(`final getMessageBoxes total=${sFinal.boxes}`);
} catch (e) {
  failures++;
  console.log(`FAIL exception: ${e?.stack ?? e}`);
  console.log("body text:", (await page.locator("body").innerText().catch(() => ""))
    .replace(/\n/g, " | ").slice(0, 500));
  await snapshot("at-failure").catch(() => {});
} finally {
  blockRpc = false;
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
