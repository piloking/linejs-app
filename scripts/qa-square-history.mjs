// v0.8.7 QA: オープンチャット history initial page + scroll-up paging,
// real backend path (linejs) against legy-mock-proxy (plain HTTP).
// Real-server form (measured 2026-12-21): initial fetchSquareChatEvents
// omits direction/syncToken (latest 50 ascending); older pages use
// direction BACKWARD anchored on the oldest fetched event's syncToken
// (descending, re-sorted ascending by the backend). BACKWARD without a
// token returns 0 events on the real server, so a regression to the old
// initial call shows an empty room here.
// Spawns the mock itself, serves dist/ (or argv distDir) with a reverse
// proxy to the mock (same-origin; see qa-events.mjs), QR-logs in, opens
// the seeded オープンチャット chat with 120+ history messages, then:
//   1. latest message rendered, "以前のトークを表示" present (cursor)
//   2. scroll to top repeatedly -> older pages prepend until
//      "これ以上前の履歴はありません" and the oldest message renders
//   3. paging reaches the oldest message; fetchSquareChatEvents
//      counts are info only since v0.9.0 (DB-held pages page locally)
// Usage: npm run build && node scripts/qa-square-history.mjs [distDir] [mockPort]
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
const info = (name, detail = "") => console.log(`INFO ${name} (${detail})`);

const distDir = process.argv[2] ?? new URL("../dist/", import.meta.url).pathname;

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
let mockPort = Number(process.argv[3] ?? 18921);
if (!(await portFree(mockPort))) {
  console.log(`port ${mockPort} already in use; falling back to 18922`);
  mockPort = 18922;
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
const square = state.squares[0];
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);
const msgs = state.squareMessages
  .filter((m) => m.to === squareChat.squareChatMid)
  .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
const oldestText = msgs[0].text;
const latestText = msgs.at(-1).text;
console.log(
  `mock ${mockBase} square=${square.name}/${squareChat.name} messages=${msgs.length} ` +
  `oldest=${JSON.stringify(oldestText)} latest=${JSON.stringify(latestText)}`,
);
const fetchCount = async () => {
  const { requests } = await (await fetch(`${mockBase}/__mock__/requests`)).json();
  return requests.filter((r) => r.rpc === "fetchSquareChatEvents").length;
};

// ---- static dist server + mock reverse proxy ----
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

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const bodyHas = (text) => page.evaluate(
  (t) => document.body.innerText.includes(t), text);
const waitBody = (text, timeout = 20000) => page.waitForFunction(
  (t) => document.body.innerText.includes(t), text, { timeout },
).then(() => true).catch(() => false);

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
  await page.waitForTimeout(1500);

  // ---- open the オープンチャット chat ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  check("square list shows seeded square", await waitBody(square.name));
  await page.locator(`.chat-row[data-mid="${square.mid}"]`).first().click();
  check("chat list shows seeded chat", await waitBody(squareChat.name));
  await page.locator(`.chat-row[data-mid="${squareChat.squareChatMid}"]`).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1000);

  check("initial page renders latest message", await waitBody(latestText));
  const initialFetches = await fetchCount();
  info("initial fetchSquareChatEvents count (0 = DB page)", initialFetches);
  check("load-older affordance present (cursor kept)",
    await page.locator(".load-older button").count() > 0);
  // Exact row match: the oldest text is a substring of newer history
  // texts (e.g. "履歴 1" inside "履歴 100"), so body text is not enough.
  const rowHasExact = (text) => page.evaluate(
    (t) => [...document.querySelectorAll(".msg-row")]
      .some((r) => r.innerText.split("\n").some((line) => line.trim() === t)),
    text);
  check("oldest message not in initial page", !(await rowHasExact(oldestText)));

  // ---- scroll up until history end ----
  let reachedEnd = false;
  for (let i = 0; i < 8; i++) {
    await page.evaluate(() => {
      const el = document.querySelector(".room-scroll");
      if (el) { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); }
    });
    await page.waitForTimeout(1200);
    if (await page.locator(".history-end").count()) { reachedEnd = true; break; }
    // Scroll trigger may not fire if the prepend kept us off the top;
    // nudge via the button so paging itself is still exercised.
    const btn = page.locator(".load-older button").first();
    if (await btn.count()) {
      await page.evaluate(() => {
        const el = document.querySelector(".room-scroll");
        if (el) el.scrollTop = 0;
      });
      await btn.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(1200);
      if (await page.locator(".history-end").count()) { reachedEnd = true; break; }
    }
  }
  check("scroll-up paging reaches history end", reachedEnd);
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); }
  });
  await page.waitForTimeout(800);
  check("oldest message rendered after paging", await rowHasExact(oldestText));
  const totalFetches = await fetchCount();
  info("fetchSquareChatEvents total (DB paging may fetch 0)",
    `initial=${initialFetches} total=${totalFetches}`);
  check("no history error shown",
    (await page.locator(".history-error").count()) === 0);
  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURE(S)` : "ALL PASS");
process.exit(failures ? 1 : 0);
