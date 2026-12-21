// Album ZIP download QA (MockBackend): album detail -> ZIPダウンロード
// -> browser download is a zip containing all seed media (3 images +
// 1 video), named after the album.
// Usage: npm run build && node scripts/qa-album-zip.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  await page.evaluate(() => { location.hash = "#/albums/c-group-dev"; });
  await page.waitForSelector(".album-card", { timeout: 15000 });
  await page.locator(".album-card", { hasText: "合宿の写真" }).first().click();
  await page.waitForSelector(".album-media-cell", { timeout: 15000 });
  check("album detail 4 media", (await page.locator(".album-media-cell").count()) === 4);
  const button = page.locator(".album-zip-download");
  check("zip button present+enabled", (await button.count()) === 1 && await button.isEnabled());

  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20000 }),
    button.click(),
  ]);
  check("download filename is album title.zip",
    download.suggestedFilename() === "合宿の写真.zip", download.suggestedFilename());
  const path = await download.path();
  const bytes = await readFile(path);
  check("zip magic PK", bytes[0] === 0x50 && bytes[1] === 0x4b, `${bytes.length}B`);
  const text = bytes.toString("latin1");
  for (const entry of ["001-", "002-", "003-", "004-"]) {
    check(`zip contains ${entry}*`, text.includes(entry));
  }
  check("zip contains svg images", (text.match(/\.svg/g) ?? []).length >= 3);
  await page.waitForFunction(
    () => document.body.innerText.includes("4件をZIPでダウンロードしました"),
    null, { timeout: 10000 },
  ).then(() => check("completion notice", true))
    .catch(() => check("completion notice", false));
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
