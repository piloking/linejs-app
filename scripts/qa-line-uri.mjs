// line:// scheme QA:
// - Paste execution of line://square/createSquare?octid=mock-ref
//   opens the OpenChat creation form; creating navigates to the new
//   Square chat (legy-mock-proxy createSquare RPC).
// - A line:// navigation inside the displayed LIFF page
//   (#line-scheme-link on the mock LIFF page) is captured by the
//   bridge hooks, relayed to the host, and executed through the app
//   link handler: overlay closes, creation form opens with octid.
// Form under test: "web" (bookmarklet bundle on the mock origin);
// the real bridge script is injected into the same-origin mock
// iframe to simulate the extension injection (same technique as
// qa-liff-scheme.mjs). Web/bookmarklet forms cannot inject the
// bridge in production, so in-page line:// capture there stays
// unavailable; paste/message/Flex routes work in every form.
// Usage: node scripts/qa-line-uri.mjs [legyMockBaseUrl]
// Requires: npm run build:bookmarklet, mock on 8917.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const bundlePath = new URL(
  `../dist-bookmarklet/linejs-app-${version}.js`,
  import.meta.url,
).pathname;
const bridgePath = new URL("../extension/liff-bridge.js", import.meta.url)
  .pathname;
if (!existsSync(bundlePath)) {
  console.log(`FAIL bundle missing: ${bundlePath} (run npm run build:bookmarklet)`);
  process.exit(1);
}
try {
  const res = await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (e) {
  console.log(`FAIL mock unreachable at ${mockBase}: ${e}`);
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/bundle.js" || url.pathname === "/liff-bridge.js") {
    res.writeHead(200, {
      "content-type": "text/javascript",
      "access-control-allow-origin": "*",
    });
    res.end(
      await readFile(url.pathname === "/bundle.js" ? bundlePath : bridgePath),
    );
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser({ proxy: "" });
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const waitFor = async (fn, timeoutMs = 15000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await page.waitForTimeout(200);
  }
  return false;
};

try {
  await page.goto(`${mockBase}/sn`);
  await page.evaluate((endpoint) => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, mockBase);
  await page.evaluate(async (url) => { await import(url); }, `${appBase}/bundle.js`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1000);

  // ---- Paste: createSquare -> form -> create -> new chat ----
  await page.evaluate(() => { location.hash = "#/addFriend"; });
  await page.waitForSelector("input[aria-label='リンクを貼り付けて実行']", {
    timeout: 15000,
  });
  await page.locator("input[aria-label='リンクを貼り付けて実行']")
    .fill("line://square/createSquare?octid=mock-ref");
  await page.locator("button", { hasText: /^実行$/ }).first().click();
  check("paste createSquare opens creation form with octid",
    await waitFor(async () =>
      page.url().includes("#/squares/create?octid=mock-ref") &&
      (await page.locator(".square-create").count()) > 0),
    page.url());
  await page.locator("input[aria-label='オープンチャット名']")
    .fill("QA作成オープンチャット");
  await page.locator(".square-create button", { hasText: /^作成する$/ }).click();
  check("create navigates to the new Square chat",
    await waitFor(async () =>
      /#\/squares\/[^/]+\/[^/]+/.test(page.url()) &&
      (await page.locator(".room-scroll").count()) > 0, 20000),
    `${page.url()} body=${(await page.locator("body").innerText()).slice(0, 200).replace(/\n/g, " / ")}`);

  // ---- SquareChat room name -> joined cover variant ----
  await page.locator(".room-name-button").first().click();
  check("square room name opens cover without join button",
    await waitFor(async () =>
      (await page.locator(".square-cover").count()) > 0 &&
      (await page.locator(".square-cover-join-button").count()) === 0 &&
      (await page.locator(".square-cover-actions button", { hasText: "メンバー一覧" }).count()) > 0 &&
      (await page.locator(".square-cover-actions button", { hasText: "トーク" }).count()) > 0));
  await page.locator(".square-cover-actions button", { hasText: /^トーク$/ }).click();
  await waitFor(async () => (await page.locator(".square-cover").count()) === 0);

  // ---- Squares paste: ti/g2 -> native cover -> join popup -> join ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector("input[aria-label='招待リンクを貼り付け']", { timeout: 15000 });
  await page.locator("input[aria-label='招待リンクを貼り付け']")
    .fill("line://ti/g2/mock-square-ticket-joinable");
  await page.locator(".square-paste-form button", { hasText: /^開く$/ }).click();
  check("paste ti/g2 opens native cover with join button",
    await waitFor(async () =>
      page.url().includes("#/squares/cover?ticket=mock-square-ticket-joinable") &&
      (await page.locator(".square-cover-join-button").count()) > 0 &&
      (await page.locator("text=LINEを悪用した詐欺にご注意ください。").count()) === 0, 20000),
    page.url());
  await page.locator(".square-cover-join-button").click();
  await page.waitForSelector(".popup", { timeout: 10000 });
  check("join popup has name and icon picker",
    (await page.locator(".popup input[aria-label='表示名']").count()) > 0 &&
    (await page.locator(".popup button", { hasText: "アイコンを選ぶ" }).count()) > 0);
  await page.locator(".popup button", { hasText: /^参加する$/ }).click();
  check("join from cover navigates to Square chat",
    await waitFor(async () =>
      /#\/squares\/[^/]+\/[^/]+/.test(page.url()) &&
      (await page.locator(".room-scroll").count()) > 0, 20000),
    page.url());

  // ---- Group room name -> group cover ----
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.locator(".chat-row", { hasText: "モック開発グループ" }).first().click();
  await page.waitForSelector(".room-name-button", { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.locator(".room-name-button").first().click();
  check("group room name opens group cover in overlay frame",
    await waitFor(async () =>
      (await page.locator(".popup-backdrop .group-cover.modal").count()) > 0 &&
      (await page.locator(".group-cover-name").count()) > 0 &&
      (await page.locator(".group-cover-action", { hasText: "アルバム" }).count()) > 0));
  await page.locator(".group-cover-action", { hasText: /^トーク$/ }).click();
  await waitFor(async () => (await page.locator(".group-cover").count()) === 0);

  // ---- LIFF in-page line:// navigation ----
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await page.locator(".chat-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.locator('.msg-link[href="line://app/1656508316-k7jNojXm"]').click();
  await page.waitForSelector(".liff-overlay", { timeout: 10000 });
  await page.locator(".liff-overlay button", { hasText: "トークンを発行する" })
    .click();
  await page.locator(".liff-overlay button", { hasText: "表示する" })
    .waitFor({ timeout: 15000 });
  await page.locator(".liff-overlay button", { hasText: "表示する" }).click();
  await page.waitForSelector(".liff-frame", { timeout: 15000 });
  const frame = page.frameLocator(".liff-frame");
  await frame.locator("#profile").filter({ hasText: "モック 自分" })
    .waitFor({ timeout: 15000 });
  check("mock LIFF page has #line-scheme-link",
    (await frame.locator("#line-scheme-link").count()) === 1);
  const liffFrame = page.frames().find((f) => f.url().includes("/liff-app/"));
  const injected = await liffFrame.evaluate(async (bridgeUrl) => {
    if (window._liff?.__linejsAppBridge) return "already";
    const code = await (await fetch(bridgeUrl)).text();
    eval(code);
    return window._liff?.__linejsAppBridge ? "injected" : "failed";
  }, `${appBase}/liff-bridge.js`);
  console.log(`bridge injection into iframe: ${injected} (simulating extension)`);
  await frame.locator("#line-scheme-link").click();
  check("LIFF line:// captured: overlay closed, creation form opened",
    await waitFor(async () =>
      (await page.locator(".liff-overlay").count()) === 0 &&
      page.url().includes("#/squares/create?octid=mock-ref") &&
      (await page.locator(".square-create").count()) > 0),
    page.url());
} catch (e) {
  check("qa-line-uri completed without exception", false, String(e).slice(0, 300));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
