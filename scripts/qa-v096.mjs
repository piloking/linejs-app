// v0.9.6 QA: official-form reaction display (individual icons max 6
// + more, reactor list popup, Talk + open chat), LIFF sample real
// liffId + non-GitHub icon, and TTL refresh only on room/profile
// open (never from list display; mock request log).
// Real backend path (linejs) against legy-mock-proxy, same harness
// as qa-v095.mjs. Usage: node scripts/qa-v096.mjs [mockPort]
// No screenshots, no real server.
import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/__mock__/health`, {
      signal: AbortSignal.timeout(800),
    });
    return false;
  } catch {
    return true;
  }
}
let mockPort = Number(process.argv[2] ?? 8917);
if (!(await portFree(mockPort))) {
  console.log(`port ${mockPort} already in use; falling back to 18917`);
  mockPort = 18917;
}
const mockBase = `http://127.0.0.1:${mockPort}`;
const mock = spawn(
  "node",
  ["../legy-mock-proxy/bin/legy-mock-proxy.mjs", "--port", String(mockPort)],
  { cwd: new URL("..", import.meta.url).pathname, stdio: "ignore" },
);
for (let i = 0; ; i++) {
  try {
    const r = await fetch(`${mockBase}/__mock__/health`);
    if (r.ok) break;
  } catch { /* not up yet */ }
  if (i > 40) throw new Error("legy-mock-proxy did not start");
  await new Promise((r) => setTimeout(r, 250));
}
await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
const state = await (await fetch(`${mockBase}/__mock__/state`)).json();
const selfMid = state.profile.mid;
const hana = state.friends[0];
const group = state.chats.find((c) => c.type === 0);
const square = state.squares[0];
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);
const requests = async () =>
  (await (await fetch(`${mockBase}/__mock__/requests`)).json()).requests;
const countReq = (list, names) =>
  list.filter((r) => names.includes(r.method ?? r.rpc ?? r.name)).length;

const distDir = new URL("../dist/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const isStatic = url.pathname === "/" || url.pathname === "/index.html" ||
    url.pathname.startsWith("/assets/") || url.pathname.startsWith("/i18n/");
  if (!isStatic) {
    const upstream = httpRequest(
      { host: "127.0.0.1", port: mockPort, path: req.url, method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${mockPort}` } },
      (up) => { res.writeHead(up.statusCode ?? 502, up.headers); up.pipe(res); },
    );
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
    return;
  }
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
const rowByMid = (mid) => page.locator(`.chat-row[data-mid="${mid}"]`).first();
const waitBody = (text, timeout = 20000) => page.waitForFunction(
  (t) => document.body.innerText.includes(t), text, { timeout },
).then(() => true).catch(() => false);

// Reaction row of the message whose bubble contains `text`.
const reactionRow = async (text) => page.evaluate((t) => {
  const rows = [...document.querySelectorAll(".msg-row")];
  const row = rows.find((r) => r.innerText.includes(t));
  const btn = row?.querySelector("button.reactions");
  if (!btn) return null;
  return {
    label: btn.getAttribute("aria-label"),
    text: btn.innerText,
    icons: [...btn.querySelectorAll(".reaction-icon")].map((el) => ({
      more: el.classList.contains("reaction-more"),
      type: el.querySelector("img")?.getAttribute("data-reaction-type") ?? null,
      paid: Boolean(el.querySelector("img.reaction-paid-img, img[src*='sticon'], img[src*='mock']"))
        && !el.querySelector("img")?.getAttribute("data-reaction-type"),
      w: el.querySelector("img")?.getBoundingClientRect().width ?? 0,
    })),
  };
}, text);
const clickReactionRow = async (text) => {
  await page.evaluate((t) => {
    const rows = [...document.querySelectorAll(".msg-row")];
    const row = rows.find((r) => r.innerText.includes(t));
    row?.querySelector("button.reactions")?.click();
  }, text);
  await page.waitForSelector(".reaction-popup", { timeout: 5000 });
  await sleep(300);
};
const popupInfo = () => page.evaluate(() => {
  const popup = document.querySelector(".reaction-popup");
  if (!popup) return null;
  const rect = popup.getBoundingClientRect();
  return {
    title: popup.querySelector(".popup-title, h2, .popup-header")?.innerText?.trim(),
    width: rect.width,
    height: rect.height,
    rows: [...popup.querySelectorAll(".reaction-list-row")].map((r) => ({
      name: r.querySelector(".reaction-list-name")?.innerText,
      type: r.querySelector(".reaction-list-icon img")
        ?.getAttribute("data-reaction-type") ?? "PAID",
      h: r.getBoundingClientRect().height,
    })),
  };
});

try {
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.clear();
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, appBase);
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1500);

  // ---- Talk group: 8 reactions, individual icons + more ----
  await rowByMid(group.chatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  check("group room shows reaction seed message",
    await waitBody("リアクション8件確認用メッセージ"));
  await sleep(800);
  const talk = await reactionRow("リアクション8件確認用メッセージ");
  check("talk: 6 individual icons + more, no count text",
    talk?.icons.length === 7 && talk.icons[6].more &&
    !/\d/.test(talk.text ?? ""), JSON.stringify(talk));
  check("talk: order atMillis desc, PaidReaction first",
    talk?.icons[0].type === "PAID" &&
    talk.icons.slice(1, 6).map((i) => i.type).join() ===
      "NICE,FUN,LOVE,SAD,AMAZING",
    JSON.stringify(talk?.icons));
  check("talk: icon 24px, aria-label リアクション 8",
    Math.round(talk?.icons[1].w ?? 0) === 24 &&
    (talk?.label ?? "").includes("8"), talk?.label);
  await clickReactionRow("リアクション8件確認用メッセージ");
  const talkPopup = await popupInfo();
  check("talk popup: header リアクション 8, 8 rows, 320px wide",
    (talkPopup?.title ?? "").includes("リアクション 8") &&
    talkPopup.rows.length === 8 &&
    Math.round(talkPopup.width) === 320,
    JSON.stringify(talkPopup));
  check("talk popup: rows newest-first with names/icons, 50px rows",
    talkPopup?.rows[0].type === "PAID" &&
    talkPopup.rows[1].type === "NICE" &&
    talkPopup.rows.every((r) => Math.round(r.h) === 50) &&
    talkPopup.rows.some((r) => r.name === "佐藤 花") &&
    talkPopup.rows.some((r) => /^u[0-9a-f]{32}$/.test(r.name)) &&
    talkPopup.rows.some((r) => r.name === "高橋 葵"),
    JSON.stringify(talkPopup?.rows));
  await page.keyboard.press("Escape");
  check("talk popup closes with Esc",
    await page.locator(".reaction-popup")
      .waitFor({ state: "detached", timeout: 5000 })
      .then(() => true).catch(() => false));
  await clickReactionRow("リアクション8件確認用メッセージ");
  await page.locator(".popup-backdrop").click({ position: { x: 5, y: 5 } });
  check("talk popup closes with outside click",
    await page.locator(".reaction-popup")
      .waitFor({ state: "detached", timeout: 5000 })
      .then(() => true).catch(() => false));

  // ---- Open chat: same form ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  check("open chat shows reaction seed message",
    await waitBody("既読とリアクションの確認用メッセージ"));
  await sleep(800);
  const sq = await reactionRow("既読とリアクションの確認用メッセージ");
  check("open chat: 6 individual icons + more, order desc",
    sq?.icons.length === 7 && sq.icons[6].more &&
    sq.icons.slice(0, 6).map((i) => i.type).join() ===
      "OMG,NICE,FUN,AMAZING,LOVE,SAD",
    JSON.stringify(sq?.icons));
  await clickReactionRow("既読とリアクションの確認用メッセージ");
  const sqPopup = await popupInfo();
  check("open chat popup: リアクション 8, 8 rows, member names resolved",
    (sqPopup?.title ?? "").includes("リアクション 8") &&
    sqPopup.rows.length === 8 &&
    sqPopup.rows.some((r) => r.name === "佐藤 花") &&
    sqPopup.rows.some((r) => r.name === "モック 自分"),
    JSON.stringify(sqPopup));
  await page.locator(".reaction-popup .popup-close").first().click();
  check("open chat popup closes with ×",
    await page.locator(".reaction-popup")
      .waitFor({ state: "detached", timeout: 5000 })
      .then(() => true).catch(() => false));

  // ---- TTL: expire group detail + hana contact in IDB, reload ----
  await page.evaluate(async ({ groupMid, hanaMid }) => {
    const old = Date.now() - 48 * 60 * 60 * 1000;
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("linejs-app", 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const put = (store, key, mutate) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      const os = tx.objectStore(store);
      const get = os.get(key);
      get.onsuccess = () => { os.put(mutate(get.result)); };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    await put("chats", groupMid, (r) => ({ ...r, detailFetchedAt: old }));
    await put("contacts", hanaMid, (r) => ({ ...r, updatedAt: old }));
    db.close();
  }, { groupMid: group.chatMid, hanaMid: hana.mid });
  const beforeReload = (await requests()).length;
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.reload();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(2500);
  const afterList = (await requests()).slice(beforeReload);
  check("list display: no TTL getChats/getContacts fetch",
    countReq(afterList, ["getChats", "getContacts", "getContactsV3",
      "getContactsV2", "getUserFriendIds"]) === 0,
    JSON.stringify(afterList.map((r) => r.method ?? r.rpc ?? r.name)));
  // Room open fetches just that chat.
  const beforeRoom = (await requests()).length;
  await rowByMid(group.chatMid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await sleep(2000);
  const roomReqs = (await requests()).slice(beforeRoom);
  check("room open: expired chat detail fetched (getChats)",
    countReq(roomReqs, ["getChats"]) >= 1,
    JSON.stringify(roomReqs.map((r) => r.method ?? r.rpc ?? r.name)));
  // Profile open fetches just that contact. (Re-expire hana: the
  // group room open above already refreshed member contacts.)
  await page.evaluate(async (hanaMid) => {
    const old = Date.now() - 48 * 60 * 60 * 1000;
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("linejs-app", 2);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("contacts", "readwrite");
      const os = tx.objectStore("contacts");
      const get = os.get(hanaMid);
      get.onsuccess = () => os.put({ ...get.result, updatedAt: old });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, hana.mid);
  await page.evaluate(() => { location.hash = "#/friends"; });
  await sleep(1000);
  const beforeProfile = (await requests()).length;
  await page.locator(`button[aria-label="${hana.displayName}のプロフィール"]`)
    .first().click();
  await page.waitForSelector(".profile-modal", { timeout: 10000 })
    .catch(() => {});
  await sleep(2000);
  const profileReqs = (await requests()).slice(beforeProfile);
  check("profile open: expired contact fetched (getContacts*)",
    countReq(profileReqs,
      ["getContacts", "getContactsV3", "getContactsV2"]) >= 1,
    JSON.stringify(profileReqs.map((r) => r.method ?? r.rpc ?? r.name)));
  await page.keyboard.press("Escape").catch(() => {});

  // ---- Pin/unpin per category + favorites UI removed ----
  const official = state.friends.find((f) => f.official);
  const clickCategory = async (cat) => {
    await page.locator(`.chat-category-tabs [data-category="${cat}"]`).click();
    await sleep(600);
  };
  const pinViaMenu = async (mid, label) => {
    await rowByMid(mid).click({ button: "right" });
    await page.locator(".list-menu-overlay button",
      { hasText: new RegExp(`^${label}$`) }).first().click();
    await sleep(1200);
  };
  const rowPinned = async (mid) =>
    (await rowByMid(mid).locator(".pin-mark").count()) > 0;
  const firstRowMid = () => page.evaluate(() =>
    document.querySelector(".chat-row")?.getAttribute("data-mid"));
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await clickCategory("groups");
  await pinViaMenu(group.chatMid, "ピン留め");
  check("groups: pin group -> mark + first row",
    await rowPinned(group.chatMid) &&
    (await firstRowMid()) === group.chatMid);
  const mockState1 = await (await fetch(`${mockBase}/__mock__/state`)).json();
  check("groups: server favoriteTimestamp set in mock",
    (mockState1.chats.find((c) => c.chatMid === group.chatMid)
      ?.favoriteTimestamp ?? 0) > 0);
  await page.reload();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1200);
  await clickCategory("groups");
  check("groups: pin kept after reload", await rowPinned(group.chatMid));
  await pinViaMenu(group.chatMid, "ピン留め解除");
  check("groups: unpin removes mark", !(await rowPinned(group.chatMid)));
  await clickCategory("friends");
  await pinViaMenu(hana.mid, "ピン留め");
  check("friends: pin 1:1 -> mark + first row",
    await rowPinned(hana.mid) && (await firstRowMid()) === hana.mid);
  const mockState2 = await (await fetch(`${mockBase}/__mock__/state`)).json();
  check("friends: server favoriteTime set in mock",
    (mockState2.friends.find((f) => f.mid === hana.mid)
      ?.favoriteTime ?? 0) > 0);
  await pinViaMenu(hana.mid, "ピン留め解除");
  check("friends: unpin removes mark", !(await rowPinned(hana.mid)));
  await clickCategory("official");
  await pinViaMenu(official.mid, "ピン留め");
  check("official: pin -> mark", await rowPinned(official.mid));
  await pinViaMenu(official.mid, "ピン留め解除");
  check("official: unpin removes mark", !(await rowPinned(official.mid)));
  await clickCategory("openchats");
  await pinViaMenu(squareChat.squareChatMid, "ピン留め");
  check("openchats: local pin -> mark + first row",
    await rowPinned(squareChat.squareChatMid) &&
    (await firstRowMid()) === squareChat.squareChatMid);
  await page.reload();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1200);
  await clickCategory("openchats");
  check("openchats: local pin kept after reload",
    await rowPinned(squareChat.squareChatMid));
  await pinViaMenu(squareChat.squareChatMid, "ピン留め解除");
  check("openchats: unpin removes mark",
    !(await rowPinned(squareChat.squareChatMid)));
  await clickCategory("all");
  await page.evaluate(() => { location.hash = "#/friends"; });
  await sleep(1000);
  check("favorites UI gone from friends list",
    (await page.locator(".fav-mark, .category-fav").count()) === 0);
  await page.locator(`button[aria-label="${hana.displayName}のプロフィール"]`)
    .first().click();
  await page.waitForSelector(".profile-modal", { timeout: 10000 });
  check("favorites UI gone from profile modal",
    (await page.locator(".button-favorite, .profile-fav-badge").count()) === 0);
  await page.keyboard.press("Escape");

  // ---- Local notification-off: badge/title exclusion ----
  const inject = async (path, body) => {
    const r = await fetch(`${mockBase}${path}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`${path} ${r.status}`);
    return r.json().catch(() => ({}));
  };
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await clickCategory("all");
  await inject("/__mock__/inject-message",
    { from: hana.mid, to: selfMid, text: "通知オフQA" });
  await sleep(2000);
  const titleWith = await page.title();
  const talkCount = Number(titleWith.match(/トーク(\d+)/)?.[1] ?? 0);
  check("unread counted in title before local mute", talkCount >= 1, titleWith);
  await rowByMid(hana.mid).click({ button: "right" });
  await page.locator(".list-menu-overlay button",
    { hasText: /^この端末で通知オフ$/ }).first().click();
  await sleep(800);
  const titleMuted = await page.title();
  const talkMuted = Number(titleMuted.match(/トーク(\d+)/)?.[1] ?? 0);
  check("local mute excludes unread from title/badge",
    talkMuted === talkCount - 1, `${titleWith} -> ${titleMuted}`);
  check("local mute mark shown on row",
    (await rowByMid(hana.mid).locator(".local-mute-mark").count()) > 0);
  await rowByMid(hana.mid).click({ button: "right" });
  await page.locator(".list-menu-overlay button",
    { hasText: /^この端末の通知オフ解除$/ }).first().click();
  await sleep(800);
  const titleBack = await page.title();
  check("unmute restores title count",
    Number(titleBack.match(/トーク(\d+)/)?.[1] ?? 0) === talkCount, titleBack);

  // ---- Sticker picker: no manual package-id entry ----
  await rowByMid(hana.mid).click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.locator('button[aria-label="スタンプ"]').first().click();
  await page.waitForSelector(".picker", { timeout: 10000 });
  await sleep(800);
  check("picker has no package-id add form",
    (await page.locator('.picker input[aria-label="パッケージIDで追加"]').count()) === 0 &&
    (await page.locator(".picker-add").count()) === 0);

  // ---- Paste link execution (all forms) + unknown-name mid ----
  const pasteAndRun = async (text) => {
    await page.evaluate(() => { location.hash = "#/addFriend"; });
    await page.waitForSelector('input[aria-label="リンクを貼り付けて実行"]',
      { timeout: 10000 });
    await page.locator('input[aria-label="リンクを貼り付けて実行"]').fill(text);
    await page.locator("button", { hasText: /^実行$/ }).first().click();
    await sleep(900);
    return page.evaluate(() => location.hash);
  };
  check("paste line:// executes", (await pasteAndRun("line://nv/chat")) === "#/chats");
  check("paste line.me/R executes",
    (await pasteAndRun("line.me/R/nv/friend")) === "#/friends");
  check("paste www.line.me/ti executes",
    (await pasteAndRun(`https://www.line.me/ti/p/${hana.mid}`))
      === `#/chats/${hana.mid}`);
  check("paste qr.line.naver.jp executes",
    (await pasteAndRun("https://qr.line.naver.jp/R/nv/chat")) === "#/chats");
  check("paste line.naver.jp/ti executes",
    (await pasteAndRun(`line.naver.jp/ti/p/${hana.mid}`))
      === `#/chats/${hana.mid}`);
  await pasteAndRun("https://example.com/unknown");
  check("paste invalid shows error, stays on addFriend",
    (await page.evaluate(() => location.hash)) === "#/addFriend" &&
    (await page.locator("body").innerText()).includes("実行できません"));
  check("QR scan button present",
    (await page.locator("button", { hasText: "QRコードをスキャン" }).count()) > 0);

  // ---- Open chat placeholder / p… profile / getContacts u-only ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".composer-input", { timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelector(".composer-input")
      ?.getAttribute("data-placeholder")?.includes("としてメッセージを入力"),
    null, { timeout: 10000 }).catch(() => {});
  const placeholder = await page.evaluate(() =>
    document.querySelector(".composer-input")?.getAttribute("data-placeholder"));
  check("open chat placeholder is {own name}としてメッセージを入力",
    placeholder === "モック 自分としてメッセージを入力", placeholder);
  // Open a p… member profile via the members panel.
  await page.locator(".room-name-button").first().click();
  await page.waitForSelector(".member-row", { timeout: 10000 });
  await page.locator(".member-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".profile-modal", { timeout: 8000 }).catch(() => {});
  const modalText = await page.locator(".profile-modal").innerText().catch(() => "");
  check("p… profile has no status/friend rows",
    modalText.length > 0 &&
    !modalText.includes("ステータスメッセージはありません") &&
    !modalText.includes("友だち一覧にいません"), modalText.slice(0, 160));
  await page.keyboard.press("Escape");
  const allReqs = await requests();
  const contactReqs = allReqs.filter((r) =>
    ["getContacts", "getContactsV2", "getContactsV3"].includes(r.rpc ?? r.method));
  const badMids = contactReqs.flatMap((r) => r.contactMids ?? [])
    .filter((mid) => !String(mid).startsWith("u"));
  check("getContacts args are u… only",
    contactReqs.length > 0 && badMids.length === 0 &&
    contactReqs.every((r) => Array.isArray(r.contactMids)),
    `reqs=${contactReqs.length} bad=${badMids.join(",")}`);

  // ---- Combination sticker create+send (strict mock form) ----
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await rowByMid(group.chatMid).click();
  await page.waitForSelector(".composer-input", { timeout: 15000 });
  await page.locator("button[aria-label='スタンプアレンジ']").first().click();
  await page.waitForSelector(".picker-combination .sticker-cell", { timeout: 15000 });
  await page.locator(".picker-combination .sticker-cell").first().click();
  await page.locator(".picker-combination .sticker-cell").nth(1).click();
  await sleep(300);
  const reqBeforeComb = await requests();
  await page.locator("button", { hasText: "アレンジして送信" }).first().click();
  await page.waitForFunction(
    () => !document.querySelector(".picker-combination"),
    null, { timeout: 15000 }).catch(() => {});
  await sleep(800);
  const reqAfterComb = await requests();
  const combReqs = reqAfterComb.slice(reqBeforeComb.length)
    .filter((r) => (r.rpc ?? r.method) === "createCombinationSticker");
  const combNotice = await page.locator(".notice, .error-box").allInnerTexts().catch(() => []);
  check("combination sticker create succeeds with strict mock",
    combReqs.length === 1 && !combNotice.join(" ").includes("複合スタンプの作成に失敗"),
    `reqs=${combReqs.length} notice=${combNotice.join("|").slice(0, 120)}`);

  // ---- Smartphone ext panel: header drag resize ----
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });
  const extSection = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const liffRow = extSection.locator(".ext-row",
    { hasText: "LIFFトークン サンプル" }).first();
  await liffRow.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await sleep(1500);
  const customTab = page.locator(".rail-custom-tab", { hasText: "LIFF" }).first();
  await customTab.waitFor({ timeout: 10000 });
  check("liff-sample custom tab: no img icon, initial L",
    (await customTab.locator("img").count()) === 0 &&
    (await customTab.locator(".custom-tab-icon-fallback").innerText()) === "L");
  await customTab.click();
  const panel = page.locator('.ext-panel[data-ext-id="liff-sample"]');
  await panel.waitFor({ timeout: 10000 });
  await sleep(800);
  const panelText = await page.frameLocator(
    '.ext-panel[data-ext-id="liff-sample"] iframe').locator("body").innerText();
  check("liff-sample panel shows real liffId",
    panelText.includes("1656508316-k7jNojXm"), panelText.slice(0, 120));
  const header = panel.locator(".ext-panel-header");
  const h0 = (await panel.boundingBox()).height;
  const hb = await header.boundingBox();
  await page.mouse.move(hb.x + 60, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + 60, hb.y - 200, { steps: 10 });
  await page.mouse.up();
  await sleep(300);
  const h1 = (await panel.boundingBox()).height;
  check("mobile panel: header drag up grows height",
    h1 > h0 + 150, `h0=${Math.round(h0)} h1=${Math.round(h1)}`);
  const hb2 = await header.boundingBox();
  await page.mouse.move(hb2.x + 60, hb2.y + hb2.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb2.x + 60, hb2.y + 400, { steps: 10 });
  await page.mouse.up();
  await sleep(300);
  const h2 = (await panel.boundingBox()).height;
  check("mobile panel: drag down shrinks, not below initial",
    h2 < h1 - 100 && h2 >= h0 - 2,
    `h0=${Math.round(h0)} h1=${Math.round(h1)} h2=${Math.round(h2)}`);
  await panel.locator(".ext-panel-header button", { hasText: "閉じる" }).click();
  check("mobile panel: close button still works",
    await panel.waitFor({ state: "hidden", timeout: 5000 })
      .then(() => true).catch(() => false));
  await page.setViewportSize({ width: 1280, height: 800 });

  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `FAILURES: ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
