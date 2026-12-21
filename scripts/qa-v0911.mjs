// v0.9.11 QA: liff-sample display via host overlay (lineext.liff.open).
// The LIFF page must NOT be nested in the panel sandbox iframe
// (opaque origin -> storage SecurityError -> page JS dies); it goes
// in the host overlay iframe (allow-same-origin) with hash tokens,
// and the mock LIFF page's storage probe must read "storage: ok".
// Approval is per liffId; specified id re-approves.
// Real backend path (linejs) against legy-mock-proxy.
// Usage: node scripts/qa-v0911.mjs [mockPort]
import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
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
page.on("pageerror", (e) => {
  errors.push(String(e.stack ?? e));
  console.log("PAGEERROR", String(e.stack ?? e).slice(0, 300));
});
page.on("console", (m) => {
  if (m.type() === "error") console.log("CONSOLE", m.text().slice(0, 300));
});
const waitFor = async (fn, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn()) return true;
    await sleep(200);
  }
  return false;
};

// Simulate the extension build's MAIN-world document_start bridge
// injection into the LIFF frame only (headless shell cannot load
// the real extension): prepend extension/liff-bridge.js to the
// mock LIFF page HTML.
const bridgeJs = readFileSync(
  new URL("../extension/liff-bridge.js", import.meta.url), "utf8");
await page.route("**/liff-app/**", async (route) => {
  const res = await route.fetch();
  const html = await res.text();
  await route.fulfill({
    status: res.status(),
    contentType: "text/html; charset=utf-8",
    body: html.replace("<script>", `<script>${bridgeJs}</script><script>`),
  });
});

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

  // ---- liff-sample: install, open panel ----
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
  check("liff-sample: no nested LIFF iframe in panel",
    (await frame.locator("#liffFrame").count()) === 0);

  // ---- open default id: approval -> host overlay -> iframe ----
  const openAndCheck = async (liffId) => {
    await frame.locator("#open").click();
    await page.waitForSelector("text=承認して表示", { timeout: 10000 });
    check(`liff open ${liffId}: approval dialog shows liffId`,
      (await page.locator("body").innerText()).includes(liffId));
    await page.locator("button", { hasText: "承認して表示" }).click();
    // Host overlay auto-issues, then endpoint/scopes confirm.
    await page.waitForSelector(".liff-overlay", { timeout: 10000 });
    await page.waitForSelector(".liff-overlay button.btn-primary", { timeout: 15000 });
    await page.locator(".liff-overlay button.btn-primary").first().click();
    const src = await waitFor(async () => {
      const s = await page.locator(".liff-frame").getAttribute("src").catch(() => null);
      return Boolean(s && s.includes(`/liff-app/${liffId}`));
    }).then(async (ok) => ok
      ? page.locator(".liff-frame").getAttribute("src")
      : null);
    check(`liff open ${liffId}: host overlay iframe src is endpoint URL`,
      Boolean(src), (src ?? "none").replace(/(access_token|context_token|id_token)=[^&]+/g, "$1=<redacted>"));
    check(`liff open ${liffId}: hash carries access_token + context_token`,
      Boolean(src && src.includes("#access_token=") && src.includes("context_token=")));
    const sandbox = await page.locator(".liff-frame").getAttribute("sandbox");
    check(`liff open ${liffId}: iframe sandbox has allow-same-origin`,
      Boolean(sandbox && sandbox.includes("allow-same-origin")), sandbox ?? "none");
    const liffFrame = page.frameLocator(".liff-frame");
    check(`liff open ${liffId}: mock LIFF page rendered`,
      await waitFor(async () =>
        (await liffFrame.locator("body").innerText({ timeout: 1000 }).catch(() => ""))
          .includes("モックLIFFアプリ"), 10000));
    check(`liff open ${liffId}: storage probe ok (JS not refused)`,
      await waitFor(async () =>
        (await liffFrame.locator("#storage").innerText({ timeout: 1000 }).catch(() => ""))
          === "storage: ok", 10000),
      await liffFrame.locator("#storage").innerText().catch(() => "none"));
    const probe = await liffFrame.locator("#result").innerText().catch(() => "");
    check(`liff open ${liffId}: isInClient true via Line UA + feature_token present`,
      probe.includes("isInClient=true") && probe.includes("featureToken=あり") &&
        /Line\/\d+\.\d+\.\d+ LIFF/.test(probe),
      probe.slice(0, 200));
    const status = await liffFrame.locator("#status").innerText().catch(() => "");
    check(`liff open ${liffId}: bridge features presented`,
      status.includes("features=closeWindow"), status.slice(0, 160));
    // closeWindow via bridge closes the overlay.
    await liffFrame.locator("#btn-close").click();
    check(`liff open ${liffId}: closeWindow closes overlay`,
      await waitFor(async () => (await page.locator(".liff-overlay").count()) === 0, 10000));
    await sleep(500);
  };
  await openAndCheck("1656508316-k7jNojXm");

  // Specified liffId: approval again per id, overlay uses that id.
  await frame.locator("#liffId").fill("1234567890-AbCdEfGh");
  await openAndCheck("1234567890-AbCdEfGh");

  // ---- header buttons: 生データ/既読 live in the ⋯ menu only ----
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  for (const name of ["既読ユーザーの表示", "生thriftデータ表示"]) {
    const r = section.locator(".ext-row", { hasText: name }).first();
    await r.locator("button", { hasText: "インストール" }).first().click();
    await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
    await page.locator("button", { hasText: "承認してインストール" }).click();
    await sleep(800);
  }
  await page.evaluate((mid) => { location.hash = `#/chats/${mid}`; }, hana.mid);
  await page.waitForSelector(".room-header", { timeout: 15000 });
  await sleep(1000);
  const headerButtons = await page.evaluate(() =>
    [...document.querySelectorAll(".room-header button")]
      .map((b) => b.textContent.trim()));
  check("header: no 生データ/既読 buttons on the top bar",
    !headerButtons.includes("生データ") && !headerButtons.includes("既読"),
    headerButtons.join(","));
  await page.locator(".room-header button[aria-label='その他の操作']").click();
  await page.waitForSelector(".room-header-menu", { timeout: 10000 });
  const menuItems = await page.evaluate(() =>
    [...document.querySelectorAll(".room-header-menu button")]
      .map((b) => b.textContent.trim()));
  check("header menu: 生データ and 既読 inside ⋯ menu, no duplicates",
    menuItems.filter((t) => t === "生データ").length === 1 &&
      menuItems.filter((t) => t === "既読").length === 1,
    menuItems.join(","));

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
