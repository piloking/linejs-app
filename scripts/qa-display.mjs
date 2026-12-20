// Display check: legy-mock-proxy /sn error page + bookmarklet bundle injection.
// Usage: node scripts/qa-display.mjs [legyMockBaseUrl]
// Screenshots go to /tmp/linejs-app-qa/ (internal verification only).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const shotDir = "/tmp/linejs-app-qa";
mkdirSync(shotDir, { recursive: true });

// Static server for the bookmarklet bundle (cross-origin script load is fine).
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const bundle = await readFile(new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url));
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "access-control-allow-origin": "*" });
  res.end(bundle);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const bundleUrl = `http://127.0.0.1:${server.address().port}/linejs-app-${version}.js`;

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));
page.on("request", (r) => console.log("REQ", r.method(), r.url()));
page.on("requestfailed", (r) => console.log("REQFAIL", r.method(), r.url(), r.failure()?.errorText));
const step = async (name, fn) => { await fn(); await page.screenshot({ path: `${shotDir}/${name}.png` }); console.log("OK", name); };

try {
  await page.goto(`${mockBase}/sn`);
  console.log("error page title:", await page.title());
  // Preset connection settings on the legy origin, then inject like a bookmarklet.
  await page.evaluate((endpoint) => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: "127.0.0.1:8917", endpoint, legyMode: "never",
      legyEndpoint: "https://gf.line.naver.jp/enc", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, mockBase);
  await page.evaluate(async (url) => { await import(url); }, bundleUrl);
  await step("01-login", async () => {
    await page.waitForSelector("text=QR", { timeout: 15000 });
  });
  // QR login against legy-mock-proxy (auto-verified by mock).
  const qrBtn = page.locator("button", { hasText: "QRコードログイン" }).last();
  await qrBtn.click();
  await step("02-qr", async () => { await page.waitForTimeout(1500); });
  await step("03-chats", async () => {
    await page.waitForSelector("text=トーク", { timeout: 30000 });
    await page.waitForTimeout(2000);
  });
  console.log("title after login:", await page.title());
  console.log("body excerpt:", (await page.locator("body").innerText()).slice(0, 600).replace(/\n+/g, " | "));
  // Open first chat room.
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(1000);
  const firstChat = page.locator("[class*=chat] a, [class*=row]").first();
  await firstChat.click().catch(() => {});
  await step("04-room", async () => { await page.waitForTimeout(2000); });
  console.log("room excerpt:", (await page.locator("body").innerText()).slice(0, 600).replace(/\n+/g, " | "));
  // Send a message.
  const box = page.locator("textarea").first();
  if (await box.count()) {
    await box.fill("表示確認メッセージ");
    await box.press("Enter");
    await page.waitForTimeout(2000);
  }
  await step("05-sent", async () => {});
  console.log("sent excerpt:", (await page.locator("body").innerText()).slice(-400).replace(/\n+/g, " | "));
  // Friends + settings (connection).
  await page.evaluate(() => { location.hash = "#/friends"; });
  await step("06-friends", async () => { await page.waitForTimeout(1500); });
  await page.evaluate(() => { location.hash = "#/settings/connection"; });
  await step("07-settings", async () => { await page.waitForTimeout(1000); });
  console.log("settings excerpt:", (await page.locator("body").innerText()).slice(0, 800).replace(/\n+/g, " | "));
} finally {
  console.log("console errors:", errors.length ? errors.slice(0, 10) : "(none)");
  await browser.close();
  server.close();
}
