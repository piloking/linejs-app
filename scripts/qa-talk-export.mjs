// Talk history download QA: header … menu -> txt / thrift JSON.
// Usage: npm run build && node scripts/qa-talk-export.mjs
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

async function login() {
  try { await page.waitForSelector(".rail", { timeout: 5000 }); return; }
  catch { /* login form */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

async function downloadFromMenu(label) {
  await page.locator(".button-more").first().click();
  await page.waitForSelector(".room-header-menu", { timeout: 10000 });
  const item = page.locator(".room-header-menu button", { hasText: label });
  check(`menu item ${label}`, (await item.count()) === 1);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 30000 }),
    item.first().click(),
  ]);
  const path = await download.path();
  return { name: download.suggestedFilename(), body: await readFile(path, "utf8") };
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
  await page.waitForSelector(".room-scroll", { timeout: 15000 });
  await sleep(800);

  const txt = await downloadFromMenu("トーク履歴をtxtでダウンロード");
  check("txt filename", txt.name === "開発チーム.txt", txt.name);
  const lines = txt.body.trimEnd().split("\n");
  check("txt first line is date header", /^\d{4}\.\d{2}\.\d{2} [日月火水木金土]曜日$/.test(lines[0]), lines[0]);
  check("txt message line form", lines.some((l) => /^\d{2}:\d{2} .+ 明日のレビュー、10時からでいいですか？$/.test(l)),
    lines.slice(0, 4).join(" / "));
  check("txt image label", lines.some((l) => /^\d{2}:\d{2} .+ 画像$/.test(l)));
  check("txt sticker label", lines.some((l) => /^\d{2}:\d{2} .+ スタンプ$/.test(l)));
  check("txt video label", lines.some((l) => /^\d{2}:\d{2} .+ 動画$/.test(l)));
  check("txt unsent body hidden", !txt.body.includes("取り消される元メッセージ")
    && txt.body.includes("送信を取り消しました"));

  const json = await downloadFromMenu("トーク履歴をthrift JSONでダウンロード");
  check("json filename", json.name === "開発チーム.json", json.name);
  const parsed = JSON.parse(json.body);
  check("json is array", Array.isArray(parsed) && parsed.length > 10, `len=${parsed.length}`);
  check("json has no chunks", !json.body.includes('"chunks"'));
  check("json raw fields", parsed.every((m) => m.id && m.from && m.createdTime),
    JSON.stringify(parsed[0]).slice(0, 160));

  check("no page errors", pageErrors.length === 0, pageErrors.join("; ").slice(0, 200));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
