// v0.8.3 QA: 設定 > storage JSON export/import against MockBackend.
// Seeds IndexedDB directly, captures the export download, imports it
// back (replace + merge), and checks invalid files are refused.
// No screenshots; fictional values only.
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

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const dialogs = [];
page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept(); });
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

const readIdb = () => page.evaluate(async () => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("linejs-app", 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = db.transaction("linejs-storage", "readonly");
  const store = tx.objectStore("linejs-storage");
  const keys = await new Promise((r) => { store.getAllKeys().onsuccess = (e) => r(e.target.result); });
  const values = await new Promise((r) => { store.getAll().onsuccess = (e) => r(e.target.result); });
  db.close();
  return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
});

try {
  await page.goto(`${appBase}/?backend=mock`);
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 15000 });

  // Seed storage (direct structured-clone values, like the real backend).
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("linejs-app", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("linejs-storage");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("linejs-storage", "readwrite");
    const store = tx.objectStore("linejs-storage");
    store.clear();
    store.put("qa-fictional-token", "authToken");
    store.put({ talk: 3 }, "reqseq");
    store.put(12345, "expire");
    store.put(true, "flag");
    await new Promise((r) => { tx.oncomplete = r; });
    db.close();
  });

  await page.evaluate(() => { location.hash = "#/settings/storage"; });
  await page.waitForSelector("text=storageをエクスポート", { timeout: 15000 });
  const warning = await page.locator(".warning-box").first().textContent();
  check("credential warning shown", warning.includes("authToken") && warning.includes("認証情報"));

  // Export (confirm dialog auto-accepted, message recorded).
  const downloadPromise = page.waitForEvent("download", { timeout: 15000 });
  await page.locator("button", { hasText: "storageをエクスポート" }).click();
  const download = await downloadPromise;
  check("export filename", /^linejs-app-storage-.*\.json$/.test(download.suggestedFilename()), download.suggestedFilename());
  const exportPath = await download.path();
  const exported = JSON.parse(await readFile(exportPath, "utf8"));
  check("export format", exported.format === "linejs-app-storage" && exported.version === 1);
  check("export includes authToken + typed values",
    exported.entries.authToken === "qa-fictional-token" &&
    exported.entries.reqseq.talk === 3 &&
    exported.entries.expire === 12345 &&
    exported.entries.flag === true);
  check("export confirm warned", dialogs.some((m) => m.includes("authToken") && m.includes("認証情報")));
  const bodyText = await page.locator("body").textContent();
  check("token value not rendered", !bodyText.includes("qa-fictional-token"));

  // Invalid file is refused and storage is untouched.
  await page.locator('input[type="file"]').setInputFiles({
    name: "bad.json", mimeType: "application/json", buffer: Buffer.from("not json"),
  });
  await page.waitForSelector("text=取り込めません", { timeout: 15000 });
  check("invalid file refused", true);
  check("storage untouched after invalid file", (await readIdb()).authToken === "qa-fictional-token");

  // Mutate storage, then import the export back with replace (default).
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open("linejs-app", 1);
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("linejs-storage", "readwrite");
    tx.objectStore("linejs-storage").put("stale", "staleKey");
    tx.objectStore("linejs-storage").put("changed", "authToken");
    await new Promise((r) => { tx.oncomplete = r; });
    db.close();
  });
  await page.locator('input[type="file"]').setInputFiles(exportPath);
  await page.waitForSelector("text=authToken含む", { timeout: 15000 });
  check("import summary shows key count + authToken", (await page.locator("body").textContent()).includes("4件のキー"));
  await page.locator("button", { hasText: "インポートを実行" }).click();
  await page.waitForSelector("text=再読み込みして反映", { timeout: 15000 });
  const afterReplace = await readIdb();
  check("replace import restores entries, drops stale",
    afterReplace.authToken === "qa-fictional-token" &&
    afterReplace.reqseq.talk === 3 &&
    !("staleKey" in afterReplace));
  check("import confirm warned", dialogs.filter((m) => m.includes("認証情報")).length >= 2);

  // Merge import keeps unrelated keys.
  await page.locator('input[type="file"]').setInputFiles({
    name: "merge.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "linejs-app-storage", version: 1, entries: { expire: 999 } })),
  });
  await page.waitForSelector("text=1件のキー", { timeout: 15000 });
  await page.locator("label", { hasText: "上書きマージ" }).click();
  await page.locator("button", { hasText: "インポートを実行" }).click();
  await page.waitForTimeout(500);
  const afterMerge = await readIdb();
  check("merge import overwrites one key, keeps rest",
    afterMerge.expire === 999 && afterMerge.authToken === "qa-fictional-token");

  check("no pageerror", errors.length === 0, errors.join("; "));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
