// Media viewer header visibility QA: the dark viewer background must
// not be overridden by the theme section's `.popup` background (that
// left the white header text / close button invisible on light).
// MockBackend (?backend=mock), dist/ served as-is (build first).
// No screenshots.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = join(distDir, path);
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(15000);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

try {
  await page.goto(`${appBase}/?backend=mock#/chats/c-misaki`);
  try {
    await page.locator(".media-view-button").first().waitFor({ timeout: 5000 });
  } catch {
    await page.waitForSelector("text=トークン", { timeout: 15000 });
    await page.locator("button", { hasText: "トークン" }).first().click();
    await page.locator("textarea").first().fill("mock-token");
    await page.locator("button", { hasText: "ログイン" }).last().click();
    await page.waitForSelector(".chat-row", { timeout: 15000 });
    await page.evaluate(() => { location.hash = "#/chats/c-misaki"; });
    await page.waitForSelector(".media-view-button", { timeout: 15000 });
  }
  await page.locator(".media-view-button").first().click();
  await page.waitForSelector(".media-viewer-header .media-viewer-close", { timeout: 10000 });

  const styles = await page.evaluate(() => {
    const viewer = document.querySelector(".media-viewer");
    const header = document.querySelector(".media-viewer-header");
    const close = document.querySelector(".media-viewer-close");
    const name = document.querySelector(".media-info-name");
    const cs = (el) => getComputedStyle(el);
    return {
      viewerBg: cs(viewer).backgroundColor,
      headerBg: cs(header).backgroundColor,
      closeColor: cs(close).color,
      nameColor: cs(name).color,
      closeBox: (() => { const r = close.getBoundingClientRect(); return [r.width, r.height]; })(),
    };
  });
  check("viewer background is dark #1f1f1f", styles.viewerBg === "rgb(31, 31, 31)", styles.viewerBg);
  check("close button is white on dark", styles.closeColor === "rgb(255, 255, 255)", styles.closeColor);
  check("header name is white on dark", styles.nameColor === "rgb(255, 255, 255)", styles.nameColor);
  check("close button has a box", styles.closeBox[0] > 0 && styles.closeBox[1] > 0, styles.closeBox.join("x"));

  await page.locator(".media-viewer-close").hover();
  await page.waitForTimeout(300);
  const hoverBg = await page.evaluate(() =>
    getComputedStyle(document.querySelector(".media-viewer-close")).backgroundColor);
  check("close hover is translucent white (not light --bg-sub)",
    hoverBg === "rgba(255, 255, 255, 0.16)", hoverBg);

  await page.locator(".media-viewer-close").click();
  await page.waitForTimeout(300);
  check("close click closes viewer", (await page.locator(".media-viewer").count()) === 0);
  check("no page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 200));
} catch (e) {
  check("completed", false, String(e).split("\n")[0].slice(0, 240));
} finally {
  await browser.close();
  server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
