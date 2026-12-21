// Raw-data duplicate + member virtual list QA (MockBackend).
// Open-chat room header … menu must show 生データ exactly once
// (chatMenu + squareChatMenu merge), and the member popup must be
// a VirtualRows list.
// Usage: npm run build && node scripts/qa-rawvirt.mjs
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

  // Install raw-thrift through the approval UI.
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const section = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = section.locator(".ext-row", { hasText: "生thriftデータ表示" }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "raw-thrift"),
    null, { timeout: 10000 },
  );
  await page.waitForTimeout(500);

  // Open-chat room: header … menu merges chatMenu + squareChatMenu.
  await page.evaluate(() => { location.hash = "#/squares/s-hobby/m-hobby-talk"; });
  await page.waitForSelector(".button-more", { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.locator(".button-more").first().click();
  await page.waitForSelector(".room-header-menu", { timeout: 10000 });
  const labels = await page.locator(".room-header-menu button").allInnerTexts();
  const rawCount = labels.filter((t) => t.trim() === "生データ").length;
  check("square room menu 生データ exactly once", rawCount === 1,
    `count=${rawCount} labels=${JSON.stringify(labels)}`);

  // Member popup is virtualized.
  await page.locator(".room-header-menu button", { hasText: "メンバー" }).first().click();
  await page.waitForSelector(".member-virtual-list", { timeout: 10000 });
  const count = await page.locator(".member-virtual-list").getAttribute("data-virtual-count");
  const rendered = await page.locator(".member-virtual-list .member-list li").count();
  check("member list virtualized", Number(count) > 0 && rendered > 0 && rendered <= Number(count),
    `count=${count} rendered=${rendered}`);
  check("no page errors", errors.length === 0, errors.join("; "));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
