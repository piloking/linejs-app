// URL preview QA (MockBackend): seed text message with a URL ->
// pageinfo/get is intercepted -> linkbox card with title/description.
// Usage: npm run build && node scripts/qa-url-preview.mjs
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(join(distDir, "index.html"))) {
  console.error("missing dist/index.html -> npm run build");
  process.exit(1);
}
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  const file = normalize(join(distDir, path === "/" ? "/index.html" : decodeURIComponent(path)));
  if (!file.startsWith(distDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
const pageinfoRequests = [];
await page.route("**/sc/api/v2/pageinfo/get**", async (route) => {
  pageinfoRequests.push(route.request().url());
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify({ result: { title: "モック記事タイトル", summary: "モック記事の概要です。", image_source: "" } }),
  });
});

try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.evaluate(() => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: "legy-jp.line-apps.com", endpoint: "http://127.0.0.1:8917",
      legyMode: "never", legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "", backendKind: "mock",
    }));
  });
  await page.goto(`${appBase}/?backend=mock`);
  try { await page.waitForSelector(".rail", { timeout: 5000 }); }
  catch {
    await page.waitForSelector("text=トークン", { timeout: 15000 });
    await page.locator("button", { hasText: "トークン" }).first().click();
    await page.locator("textarea").first().fill("mock-token");
    await page.locator("button", { hasText: "ログイン" }).last().click();
    await page.waitForSelector(".rail", { timeout: 15000 });
  }
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".url-preview-card", { timeout: 15000 });
  check("preview card shown", (await page.locator(".url-preview-card").count()) >= 1);
  check("card title", (await page.locator(".linkbox-title").first().innerText()) === "モック記事タイトル");
  check("card description", (await page.locator(".linkbox-description").first().innerText()) === "モック記事の概要です。");
  check("pageinfo caller param", pageinfoRequests.some((u) => u.includes("caller=LINE_CHROME") && u.includes(encodeURIComponent("https://example.com/article"))), pageinfoRequests[0] ?? "none");
  check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
} catch (e) {
  failures++;
  console.log(`FAIL exception ${e?.stack ?? e}`);
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `FAILURES ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
