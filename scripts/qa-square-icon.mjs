// Square obs icon QA (legy-mock-proxy seed hashes -> profile CDN URLs).
// Covers: Square list, SquareChat list, room header, member list /
// message sender avatars, hash-less chat/member initial fallback, and
// the getSquare/getSquareChat backfill for a persisted pre-icon
// squareSync state (pictureUrl stripped, syncToken kept, so create
// events do not replay). profile.line-scdn.net is intercepted and
// answered with a 1x1 PNG so "displayed" (naturalWidth) is checked
// without touching the real CDN. No screenshots.
// Prerequisite: npm run build:bookmarklet
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const MOCK_PORT = 18931;
const mid = (prefix, n) => prefix + n.toString(16).padStart(32, "0");
const SQ1 = mid("s", 200), SQ2 = mid("s", 201);
const CH1 = mid("m", 400), CH2 = mid("m", 401), CH3 = mid("m", 402);
const MEM_HASHLESS = mid("p", 303);
const CDN = "https://profile.line-scdn.net/";
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

const mock = spawn("node", ["../legy-mock-proxy/bin/legy-mock-proxy.mjs", "--port", String(MOCK_PORT)], {
  cwd: new URL("..", import.meta.url).pathname, stdio: "ignore",
});
await new Promise((r) => setTimeout(r, 1500));

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const bundle = readFileSync(new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url));
const bundleServer = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "access-control-allow-origin": "*" });
  res.end(bundle);
});
await new Promise((r) => bundleServer.listen(0, "127.0.0.1", r));
const bundleUrl = `http://127.0.0.1:${bundleServer.address().port}/linejs-app-${version}.js`;
const { buildLoader } = await import("../bookmarklet/make-loader.mjs");
const loader = buildLoader(bundleUrl);

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

const iconRequests = [];
await page.route("https://profile.line-scdn.net/**", async (route) => {
  iconRequests.push(route.request().url());
  await route.fulfill({ status: 200, contentType: "image/png", body: PNG_1PX });
});
let sqRpcCount = 0;
page.on("request", (r) => { if (r.url().includes("/SQ1")) sqRpcCount++; });

const avatarOf = (selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return null;
  return {
    tag: el.tagName,
    src: el.getAttribute("src"),
    naturalWidth: el.naturalWidth ?? null,
    text: el.textContent?.trim() ?? "",
  };
}, selector);
const waitAvatarSrc = async (selector, src) => {
  await page.waitForFunction(
    ([sel, want]) => document.querySelector(sel)?.getAttribute("src") === want,
    [selector, src],
    { timeout: 20000 },
  ).catch(() => {});
  return avatarOf(selector);
};

try {
  await page.goto(`http://127.0.0.1:${MOCK_PORT}/sn`);
  await page.evaluate(async (port) => {
    localStorage.clear();
    await new Promise((r) => { const q = indexedDB.deleteDatabase("linejs-app"); q.onsuccess = q.onerror = q.onblocked = () => r(); });
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: `127.0.0.1:${port}`, endpoint: `http://127.0.0.1:${port}`,
      legyMode: "off", legyEndpoint: "", device: "DESKTOPWIN",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, MOCK_PORT);
  await page.evaluate((code) => { eval(code.slice("javascript:".length)); }, loader);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });

  // Square list icons from profileImageObsHash.
  await page.evaluate(() => { location.hash = "#/squares"; });
  const sq1 = await waitAvatarSrc(`img.avatar[data-mid="${SQ1}"]`, `${CDN}mock-square-icon-1`);
  const sq2 = await waitAvatarSrc(`img.avatar[data-mid="${SQ2}"]`, `${CDN}mock-square-icon-2`);
  check("square list icon URLs from obs hash", sq1?.src === `${CDN}mock-square-icon-1` && sq2?.src === `${CDN}mock-square-icon-2`,
    JSON.stringify([sq1?.src, sq2?.src]));
  await page.waitForTimeout(500);
  const sq1Loaded = await avatarOf(`img.avatar[data-mid="${SQ1}"]`);
  check("square list icon displayed (naturalWidth>0)", (sq1Loaded?.naturalWidth ?? 0) > 0,
    `naturalWidth=${sq1Loaded?.naturalWidth}`);

  // SquareChat list icons from chatImageObsHash.
  await page.locator(`button[data-mid="${SQ1}"]`).first().click();
  const ch1 = await waitAvatarSrc(`img.avatar[data-mid="${CH1}"]`, `${CDN}mock-square-chat-icon-1`);
  const ch2 = await waitAvatarSrc(`img.avatar[data-mid="${CH2}"]`, `${CDN}mock-square-chat-icon-2`);
  check("square chat list icon URLs from obs hash",
    ch1?.src === `${CDN}mock-square-chat-icon-1` && ch2?.src === `${CDN}mock-square-chat-icon-2`,
    JSON.stringify([ch1?.src, ch2?.src]));

  // Room header + sender/member icons.
  await page.locator(`button[data-mid="${CH1}"]`).first().click();
  const header = await waitAvatarSrc(".room-header img.avatar", `${CDN}mock-square-chat-icon-1`);
  check("room header icon URL", header?.src === `${CDN}mock-square-chat-icon-1`, header?.src ?? "none");
  await page.waitForFunction(
    (want) => [...document.querySelectorAll("img.avatar")]
      .some((i) => i.getAttribute("src") === want),
    `${CDN}mock-square-member-icon-301`,
    { timeout: 20000 },
  ).catch(() => {});
  const senderSrcs = await page.evaluate(() =>
    [...document.querySelectorAll("img.avatar")].map((i) => i.getAttribute("src")));
  check("message sender member icon URL present",
    senderSrcs.includes(`${CDN}mock-square-member-icon-301`), JSON.stringify(senderSrcs));

  await page.locator(".room-name-button").first().click();
  await page.waitForSelector(".member-list", { timeout: 10000 });
  await page.waitForTimeout(500);
  const memberImgs = await page.evaluate(() =>
    [...document.querySelectorAll(".member-list img.avatar")].map((i) => i.getAttribute("src")));
  check("member list icon URLs from member hash",
    [300, 301, 302].every((n) => memberImgs.includes(`${CDN}mock-square-member-icon-${n}`)),
    JSON.stringify(memberImgs));
  const hashless = await avatarOf(`.member-list [data-mid="${MEM_HASHLESS}"] .avatar`);
  check("hash-less member falls back to initial",
    hashless?.tag === "SPAN" && hashless.text.length > 0, JSON.stringify(hashless));
  await page.keyboard.press("Escape").catch(() => {});

  // Hash-less SquareChat: initial in the list, Square icon in header.
  await page.evaluate((sq2) => { location.hash = `#/squares/${sq2}`; }, SQ2);
  await page.waitForSelector(`button[data-mid="${CH3}"]`, { timeout: 10000 });
  const ch3 = await avatarOf(`button[data-mid="${CH3}"] .avatar`);
  check("hash-less square chat list row falls back to initial",
    ch3?.tag === "SPAN" && ch3.text.length > 0, JSON.stringify(ch3));
  await page.locator(`button[data-mid="${CH3}"]`).first().click();
  const header3 = await waitAvatarSrc(".room-header img.avatar", `${CDN}mock-square-icon-2`);
  check("hash-less chat room header falls back to square icon",
    header3?.src === `${CDN}mock-square-icon-2`, header3?.src ?? "none");

  // Backfill: strip pictureUrl from the persisted squareSync (pre-icon
  // state) keeping the syncToken, reload, icons must return via
  // getSquare/getSquareChat single fetches.
  const stripped = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const q = indexedDB.open("linejs-app", 1);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    const keys = await new Promise((resolve, reject) => {
      const q = db.transaction("linejs-storage").objectStore("linejs-storage").getAllKeys();
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    const key = keys.find((k) => String(k).startsWith("squareSync:"));
    if (!key) return "no squareSync key";
    const value = await new Promise((resolve, reject) => {
      const q = db.transaction("linejs-storage").objectStore("linejs-storage").get(key);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    for (const sq of value.squares ?? []) delete sq.pictureUrl;
    for (const chat of value.chats ?? []) delete chat.pictureUrl;
    delete value.iconBackfillAttempted;
    await new Promise((resolve, reject) => {
      const tx = db.transaction("linejs-storage", "readwrite");
      tx.objectStore("linejs-storage").put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return `stripped ${value.squares?.length} squares / ${value.chats?.length} chats, syncToken=${value.syncToken ? "kept" : "missing"}`;
  });
  check("persisted squareSync stripped to pre-icon state", stripped.startsWith("stripped"), stripped);

  sqRpcCount = 0;
  await page.reload();
  await page.evaluate((code) => { eval(code.slice("javascript:".length)); }, loader);
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.evaluate(() => { location.hash = "#/squares"; });
  const sq1After = await waitAvatarSrc(`img.avatar[data-mid="${SQ1}"]`, `${CDN}mock-square-icon-1`);
  const sq2After = await waitAvatarSrc(`img.avatar[data-mid="${SQ2}"]`, `${CDN}mock-square-icon-2`);
  check("icons backfilled after reload (getSquare)",
    sq1After?.src === `${CDN}mock-square-icon-1` && sq2After?.src === `${CDN}mock-square-icon-2`,
    JSON.stringify([sq1After?.src, sq2After?.src]));
  await page.locator(`button[data-mid="${SQ1}"]`).first().click();
  const ch1After = await waitAvatarSrc(`img.avatar[data-mid="${CH1}"]`, `${CDN}mock-square-chat-icon-1`);
  check("chat icon backfilled after reload (getSquareChat)",
    ch1After?.src === `${CDN}mock-square-chat-icon-1`, ch1After?.src ?? "none");
  console.log(`SQ1 RPCs after reload: ${sqRpcCount}`);
  if (failures > 0) {
    console.log("debug body:", (await page.locator("body").innerText()).slice(0, 500).replace(/\n/g, " | "));
    console.log("debug avatars:", await page.evaluate(() =>
      [...document.querySelectorAll(".avatar")].map((el) =>
        `${el.tagName}[data-mid=${el.getAttribute("data-mid")}] src=${el.getAttribute("src")}`).join(" ; ")));
    console.log("debug persisted:", await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const q = indexedDB.open("linejs-app", 1);
        q.onsuccess = () => resolve(q.result);
      });
      const keys = await new Promise((resolve) => {
        const q = db.transaction("linejs-storage").objectStore("linejs-storage").getAllKeys();
        q.onsuccess = () => resolve(q.result);
      });
      const key = keys.find((k) => String(k).startsWith("squareSync:"));
      const value = await new Promise((resolve) => {
        const q = db.transaction("linejs-storage").objectStore("linejs-storage").get(key);
        q.onsuccess = () => resolve(q.result);
      });
      return JSON.stringify({
        squares: value.squares?.map((s) => [s.mid, s.pictureUrl]),
        chats: value.chats?.map((c) => [c.mid, c.pictureUrl]),
        attempted: value.iconBackfillAttempted,
      });
    }));
  }
  console.log(`profile CDN requests: ${JSON.stringify([...new Set(iconRequests)])}`);
  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
} catch (e) {
  failures++;
  console.log("FAIL exception", e instanceof Error ? e.message : String(e));
  console.log("body:", (await page.locator("body").innerText().catch(() => "")).slice(0, 600).replace(/\n/g, " | "));
} finally {
  await browser.close().catch(() => {});
  mock.kill();
  bundleServer.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
