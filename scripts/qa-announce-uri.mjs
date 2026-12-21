// Talk announcement URI QA: the URI is not displayed; tapping the
// announcement fires it (handleLink -> window.open for https).
// MockBackend (?backend=mock), seed announcement in c-group-dev
// carries link https://example.com/announce.
// Usage: npm run build && node scripts/qa-announce-uri.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const file = normalize(join(distDir, path));
  if (!file.startsWith(distDir) || !existsSync(file)) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

const { browser, page } = await launchQaBrowser({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".announce-bar-head", { timeout: 15000 });
  await page.locator(".announce-bar-head").click();
  await page.waitForSelector(".announce-item", { timeout: 10000 });

  const itemText = await page.locator(".announce-item").first().innerText();
  check("uri not displayed", !itemText.includes("example.com"), itemText.replace(/\n/g, " / "));
  check("no uri link button", (await page.locator(".announce-item-link").count()) === 0);
  check("tap target present", (await page.locator("button.announce-item-tap").count()) === 1);

  await page.evaluate(() => {
    window.__opened = [];
    window.open = (u) => { window.__opened.push(String(u)); return null; };
  });
  await page.locator("button.announce-item-tap").click();
  await page.waitForTimeout(300);
  const opened = await page.evaluate(() => window.__opened);
  check("tap fires uri", opened.length === 1 && opened[0] === "https://example.com/announce",
    JSON.stringify(opened));
  check("no page errors", errors.length === 0, errors.join("; "));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
