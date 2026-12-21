// v0.9.10 QA: [scroll-debug] console logs for JS-driven scrollTop /
// total-height changes in the talk room (initial display, injected
// new message, history prepend), and liff-sample panel iframe showing
// the hash-carrying LIFF endpoint page.
// Real backend path (linejs) against legy-mock-proxy.
// Usage: node scripts/qa-v0910.mjs [mockPort]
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
const mockPost = (path, body) => fetch(`${mockBase}${path}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body ?? {}),
});
await mockPost("/__mock__/reset");
const state = await (await fetch(`${mockBase}/__mock__/state`)).json();
const selfMid = state.profile.mid;
const hana = state.friends[0];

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
    res.on("close", () => { if (!res.writableEnded) upstream.destroy(); });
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
const scrollLogs = [];
page.on("pageerror", (e) => {
  const stack = String(e.stack ?? e);
  // The mock LIFF page's own getProfile fetch fails CORS from the
  // panel sandbox's opaque origin; that is the nested page, not app.
  if (stack.includes("/liff-app/")) return;
  errors.push(stack);
});
page.on("console", (m) => {
  const text = m.text();
  if (text.startsWith("[scroll-debug]")) scrollLogs.push(text);
});
const waitFor = async (fn, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn()) return true;
    await sleep(200);
  }
  return false;
};

try {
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
  check("login: chat list shown (QR auto-approve)",
    await waitFor(async () => (await page.locator(".chat-row").count()) > 0, 30000));

  // ---- scroll-debug: open the 1:1 room with hana ----
  scrollLogs.length = 0;
  await page.evaluate((mid) => { location.hash = `#/chats/${mid}`; }, hana.mid);
  check("room: opened", await waitFor(async () =>
    (await page.locator(".room-scroll").count()) > 0));
  await sleep(2500);
  const initial = [...scrollLogs];
  console.log(initial.slice(0, 8).join("\n"));
  check("scroll-debug: totalHeight change logged on initial display",
    initial.some((l) => l.includes("totalHeight") && l.includes("cause=")),
    `${initial.length} logs`);
  check("scroll-debug: programmatic scrollTop change logged",
    initial.some((l) => /scrollTop [\d.]+ -> [\d.]+/.test(l) &&
      l.includes("scrollHeight=") && l.includes("clientHeight=")),
    initial.find((l) => l.includes("scrollTop")) ?? "none");

  // ---- scroll-debug: injected new message while pinned to bottom ----
  scrollLogs.length = 0;
  await mockPost("/__mock__/inject-message",
    { from: hana.mid, to: selfMid, text: "scroll-debug QA new message" });
  check("inject: message rendered", await waitFor(async () =>
    page.evaluate(() => document.body.innerText.includes("scroll-debug QA new message"))));
  await sleep(1500);
  const afterInject = [...scrollLogs];
  console.log(afterInject.slice(0, 8).join("\n"));
  check("scroll-debug: totalHeight/keys change logged on new message",
    afterInject.some((l) => l.includes("totalHeight")),
    `${afterInject.length} logs`);
  check("scroll-debug: stick-bottom scrollTop logged on new message",
    afterInject.some((l) => l.includes("stick-bottom") || l.includes("measure")),
    afterInject.join(" | ").slice(0, 300));

  // ---- scroll-debug: history prepend (scroll to top) ----
  scrollLogs.length = 0;
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = 0;
  });
  await sleep(3000);
  const afterTop = [...scrollLogs];
  console.log(afterTop.slice(0, 8).join("\n"));
  check("scroll-debug: prepend-anchor or totalHeight logged on history load",
    afterTop.some((l) => l.includes("prepend-anchor") || l.includes("totalHeight")),
    `${afterTop.length} logs`);

  // ---- invite links: paste execution -> confirmation -> join ----
  const pasteExecute = async (link) => {
    await page.evaluate(() => { location.hash = "#/addFriend"; });
    await page.waitForSelector("input[aria-label='リンクを貼り付けて実行']",
      { timeout: 15000 });
    await page.locator("input[aria-label='リンクを貼り付けて実行']").fill(link);
    await page.locator("button", { hasText: /^実行$/ }).first().click();
    await page.waitForSelector(".popup", { timeout: 8000 });
    await sleep(1200);
    return page.locator(".popup").last().innerText();
  };
  await page.evaluate(() => { location.hash = "#/addFriend"; });
  await page.waitForSelector("input[aria-label='リンクを貼り付けて実行']",
    { timeout: 15000 });
  check("invite: no dedicated group-join section on add-friend screen",
    !(await page.evaluate(() =>
      document.body.innerText.includes("グループ招待リンクから参加"))));
  const groupDialog = await pasteExecute(
    "https://line.me/R/ti/g/mock-group-ticket-1");
  check("invite group: confirmation dialog with preview",
    groupDialog.includes("グループに参加") && groupDialog.includes("参加しますか"),
    groupDialog.replace(/\s+/g, " ").slice(0, 160));
  await page.locator(".popup button", { hasText: /^参加する$/ }).last().click();
  check("invite group: joined and navigated to the group room",
    await waitFor(async () =>
      (await page.locator(".room-scroll").count()) > 0 &&
      page.url().includes("#/chats/"), 10000), page.url());

  const squareDialog = await pasteExecute(
    "line://ti/g2/mock-square-ticket-joinable");
  check("invite square: confirmation dialog with join method",
    squareDialog.includes("参加方式") && squareDialog.includes("参加する"),
    squareDialog.replace(/\s+/g, " ").slice(0, 200));
  await page.locator(".popup button", { hasText: /^参加する$/ }).last().click();
  check("invite square: joined and navigated to squares list",
    await waitFor(async () => page.url().includes("#/squares"), 10000),
    page.url());

  // Age-verification error: thrift reason shown verbatim.
  const ageGroup = await pasteExecute(
    "https://line.me/R/ti/g/mock-group-ticket-age");
  check("invite group age: thrift reason shown verbatim",
    ageGroup.includes(
      "年齢確認が完了していないため、このグループに参加できません。年齢確認を行ってください。"),
    ageGroup.replace(/\s+/g, " ").slice(0, 200));
  await page.locator(".popup button", { hasText: /閉じる|キャンセル/ }).last().click();
  await sleep(500);
  const ageSquare = await pasteExecute(
    "https://line.me/ti/g2/mock-square-ticket-age");
  check("invite square age: thrift reason shown verbatim",
    ageSquare.includes(
      "年齢確認が完了していないため、このオープンチャットに参加できません。年齢確認を行ってください。"),
    ageSquare.replace(/\s+/g, " ").slice(0, 200));
  await page.locator(".popup button", { hasText: /閉じる|キャンセル/ }).last().click();
  await sleep(500);

  // ---- liff-sample: install, open panel, host overlay display ----
  // v0.9.11: display moved from panel-nested iframe (opaque origin,
  // storage SecurityError) to host overlay via lineext.liff.open.
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: "LIFFトークン サンプル" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await sleep(1000);
  const tab = page.locator(".rail-custom-tab", { hasText: "LIFF" }).first();
  check("liff-sample: custom tab shown",
    await waitFor(async () => (await tab.count()) > 0));
  await tab.click();
  const frame = page.frameLocator('.ext-panel[data-ext-id="liff-sample"] iframe');
  await frame.locator("#open").waitFor({ timeout: 10000 });
  check("liff-sample: liffId input defaults to the sample id",
    (await frame.locator("#liffId").inputValue()) === "1656508316-k7jNojXm");
  await frame.locator("#open").click();
  await page.waitForSelector("text=承認して表示", { timeout: 10000 });
  await page.locator("button", { hasText: "承認して表示" }).click();
  await page.waitForSelector(".liff-overlay button.btn-primary", { timeout: 15000 });
  await page.locator(".liff-overlay button.btn-primary").first().click();
  const iframeSrc = await waitFor(async () => {
    const src = await page.locator(".liff-frame").getAttribute("src").catch(() => null);
    return Boolean(src && src.includes("/liff-app/1656508316-k7jNojXm"));
  }).then(async (ok) => ok
    ? page.locator(".liff-frame").getAttribute("src")
    : null);
  check("liff-sample: host overlay iframe src is endpoint URL", Boolean(iframeSrc),
    (iframeSrc ?? "none").replace(/(access_token|context_token|id_token)=[^&]+/g, "$1=<redacted>"));
  check("liff-sample: iframe hash carries access_token",
    Boolean(iframeSrc && iframeSrc.includes("#access_token=")));
  check("liff-sample: iframe hash carries context_token",
    Boolean(iframeSrc && iframeSrc.includes("context_token=")));
  const liffFrame = page.frameLocator(".liff-frame");
  check("liff-sample: mock LIFF page rendered in overlay iframe",
    await waitFor(async () =>
      (await liffFrame.locator("body").innerText({ timeout: 1000 }).catch(() => ""))
        .includes("モックLIFFアプリ"), 10000));
  check("liff-sample: storage probe ok",
    await waitFor(async () =>
      (await liffFrame.locator("#storage").innerText({ timeout: 1000 }).catch(() => ""))
        === "storage: ok", 10000));
  await page.locator(".liff-overlay .liff-header button").first().click();
  await sleep(500);

  // Specified liffId: approval again per id, overlay uses that id.
  await frame.locator("#liffId").fill("1234567890-AbCdEfGh");
  await frame.locator("#open").click();
  await page.waitForSelector("text=承認して表示", { timeout: 10000 });
  check("liff-sample: approval dialog shows the specified liffId",
    (await page.locator("body").innerText()).includes("1234567890-AbCdEfGh"));
  await page.locator("button", { hasText: "承認して表示" }).click();
  await page.waitForSelector(".liff-overlay button.btn-primary", { timeout: 15000 });
  await page.locator(".liff-overlay button.btn-primary").first().click();
  check("liff-sample: overlay iframe src uses the specified liffId",
    await waitFor(async () => {
      const src = await page.locator(".liff-frame")
        .getAttribute("src").catch(() => null);
      return Boolean(src && src.includes("/liff-app/1234567890-AbCdEfGh") &&
        src.includes("#access_token="));
    }, 10000));
  await page.locator(".liff-overlay .liff-header button").first().click();
  await sleep(500);

  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
