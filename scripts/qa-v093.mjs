// v0.9.3 QA: note URL preview (additionalContents) + long-title
// list-card overflow. Real backend path against legy-mock-proxy.
// Real backend path (linejs) against legy-mock-proxy v0.5.8, same
// harness shape as qa-events.mjs: spawns the mock itself, serves the
// prebuilt dist/ with non-static paths reverse-proxied to the mock
// (same-origin), QR-logs in with obsMode=direct (OBS rewrites onto
// the mock origin) so album media add/download run end to end.
// Square bot: legy-mock-proxy has no bot seed and no getSquareBot
// (/BP1) handler, so name/icon/badge/profile are checked on the
// in-app MockBackend (?backend=mock, seeded bot) in a second
// context; the real-backend side injects a v...-sender square
// message and checks the placeholder sender, Bot badge in the
// member list / profile, and that getSquareBot was attempted
// (request log; the mock answers NOT_AVAILABLE_API).
// Usage: node scripts/qa-v093.mjs [mockPort]. No screenshots.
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
const mockState = async () => (await fetch(`${mockBase}/__mock__/state`)).json();
const mockRequests = async () =>
  (await (await fetch(`${mockBase}/__mock__/requests`)).json()).requests;
const state0 = await mockState();
const group = state0.chats.find((c) => c.type === 0); // モック開発グループ
const square = state0.squares[0]; // モック開発スクエア (s...)
const squareChat = state0.squareChats.find((c) => c.squareMid === square.mid);
console.log(
  `mock ${mockBase} group=${group.chatName} square=${square.name} ` +
  `squareChat=${squareChat.name} notes=${state0.notes.length} albums=${state0.albums?.length ?? "?"}`,
);

// ---- static dist server + reverse proxy to mock (qa-events shape) ----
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

const { browser, page } = await launchQaBrowser();
const errors = [];
const resourceErrors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error") resourceErrors.push(m.text()); });
  p.on("dialog", (d) => void d.accept());
};
watch(page);

const waitText = (p, text, timeout = 20000) =>
  p.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout })
    .then(() => true).catch(() => false);
const bodyText = (p) => p.locator("body").innerText().catch(() => "");
async function section(name, fn) {
  console.log(`--- ${name} ---`);
  try {
    await fn();
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: exception ${e?.stack ?? e}`);
    console.log("body text:", (await bodyText(page)).replace(/\n/g, " | ").slice(0, 500));
  }
}
const uniq = (tag) => `QA092${tag}-${Date.now().toString(36)}`;
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

try {
  // ---- login (QR, real linejs backend -> mock via dist origin) ----
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.clear();
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, appBase);
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1500);
  check("login + talk list", true);

  // ---- chat category tabs + reaction images ----
  await section("chat category tabs / reaction images", async () => {
    const tabs = await page.locator(".chat-category-tabs [data-category]").allInnerTexts();
    check("category tabs present", tabs.length === 5, tabs.join("/"));
    await page.locator('.chat-category-tabs [data-category="groups"]').click();
    await page.waitForTimeout(400);
    const groupRows = await page.evaluate(() =>
      [...document.querySelectorAll(".chat-row")].map((e) => e.dataset.mid));
    check("groups category only c/r chats",
      groupRows.length > 0 && groupRows.every((m) => m.startsWith("c") || m.startsWith("r")),
      groupRows.join(","));
    const persisted = await page.evaluate(() => localStorage.getItem("linejs-app:chatCategory"));
    check("category persisted", persisted === "groups", String(persisted));
    await page.locator('.chat-category-tabs [data-category="openchats"]').click();
    await page.waitForSelector(".chat-row", { timeout: 15000 });
    await page.waitForTimeout(400);
    const squareRows = await page.evaluate(() =>
      [...document.querySelectorAll(".chat-row")].map((e) => e.dataset.mid));
    check("openchats category lists squareChats (m…)",
      squareRows.length > 0 && squareRows.every((m) => m.startsWith("m")),
      squareRows.join(","));
    await page.locator(".chat-row").first().click();
    await page.waitForTimeout(800);
    check("openchat row opens square room", page.url().includes("#/squares/"), page.url());
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.waitForSelector(".chat-category-tabs", { timeout: 15000 });
    await page.locator('.chat-category-tabs [data-category="all"]').click();
    await page.waitForTimeout(400);
    // Reaction picker: 6 standard reactions are official images.
    await page.locator(`.chat-row[data-mid="${group.chatMid}"]`).first().click();
    await page.waitForSelector(".msg-row", { timeout: 15000 });
    await page.locator(".msg-row").first().click({ button: "right" });
    await page.waitForSelector(".msg-menu-reactions", { timeout: 10000 });
    const imgs = await page.evaluate(() =>
      [...document.querySelectorAll(".msg-menu-reactions img.reaction-img")]
        .map((e) => e.dataset.reactionType));
    check("reaction picker 6 official images", imgs.length === 6, imgs.join(","));
    await page.keyboard.press("Escape");
  });

  // ---- group notes: URL preview + long title overflow ----
  await section("group notes url preview / long title", async () => {
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.locator(`.chat-row[data-mid="${group.chatMid}"]`).first().click();
    await page.waitForSelector(".msg-row", { timeout: 15000 });
    await page.locator('button[aria-label="ノート"]').first().click();
    await page.waitForSelector(".note-card", { timeout: 20000 });
    await page.waitForTimeout(500);
    const cards = await page.locator(".note-card").allInnerTexts();
    info(`cards=${cards.length}`);
    check("list: url preview card shows title/desc/host",
      cards.some((c) => c.includes("Example Page Title") && c.includes("Example description") && c.includes("example.com")));
    const overflow = await page.evaluate(() => {
      const bad = [];
      for (const el of document.querySelectorAll(".note-card, .note-link-preview")) {
        if (el.scrollWidth > el.clientWidth + 1) bad.push(`${el.className}:${el.scrollWidth}>${el.clientWidth}`);
      }
      const bodyBad = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
      return { bad, bodyBad };
    });
    check("list: no card/title overflow", overflow.bad.length === 0 && !overflow.bodyBad,
      JSON.stringify(overflow));
    const titleStyle = await page.evaluate(() => {
      const els = [...document.querySelectorAll(".note-card-title")];
      const long = els.find((e) => e.textContent.length > 100);
      if (!long) return null;
      const cs = getComputedStyle(long);
      return { ellipsis: cs.textOverflow, nowrap: cs.whiteSpace, scrollW: long.scrollWidth, clientW: long.clientWidth };
    });
    const titleRect = await page.evaluate(() => {
      const els = [...document.querySelectorAll(".note-card-title")];
      const long = els.find((e) => e.textContent.length > 100);
      const card = long?.closest(".note-card");
      if (!long || !card) return null;
      const t = long.getBoundingClientRect(), c = card.getBoundingClientRect();
      return { inside: t.left >= c.left && t.right <= c.right + 1, tw: t.width, cw: c.width };
    });
    check("list: long title rect inside card", !!titleRect?.inside, JSON.stringify(titleRect));
    check("list: long title ellipsized in one line",
      !!titleStyle && titleStyle.ellipsis === "ellipsis" && titleStyle.nowrap === "nowrap",
      JSON.stringify(titleStyle));

    // Detail: preview is a safe external link.
    await page.locator(".note-card", { hasText: "Example Page Title" }).first().click();
    await page.waitForSelector(".note-detail .note-link-preview", { timeout: 20000 });
    const link = await page.evaluate(() => {
      const a = document.querySelector(".note-detail a.note-link-preview");
      return a ? { href: a.getAttribute("href"), target: a.getAttribute("target"), rel: a.getAttribute("rel"), text: a.innerText } : null;
    });
    check("detail: preview link href/target/rel",
      !!link && link.href === "https://example.com/article" && link.target === "_blank" &&
      link.rel.includes("noopener") && link.text.includes("Example Page Title"),
      JSON.stringify(link));

    // Long-title detail: no overflow.
    await page.locator("button", { hasText: "ノート一覧" }).first().click();
    await page.waitForSelector(".note-card", { timeout: 15000 });
    await page.evaluate(() => {
      const els = [...document.querySelectorAll(".note-card")];
      const long = els.find((e) => e.querySelector(".note-card-title")?.textContent.length > 100);
      long?.click();
    });
    await page.waitForSelector(".note-detail", { timeout: 20000 });
    await page.waitForTimeout(500);
    const detailOverflow = await page.evaluate(() => {
      const el = document.querySelector(".note-detail");
      return { scrollW: el.scrollWidth, clientW: el.clientWidth,
        bodyBad: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
    });
    check("detail: long title no overflow",
      detailOverflow.scrollW <= detailOverflow.clientW + 1 && !detailOverflow.bodyBad,
      JSON.stringify(detailOverflow));
    const reqs = await mockRequests();
    check("request log: no comment/getList",
      !reqs.some((r) => r.noteApi?.includes("comment/getList")));
  });
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
