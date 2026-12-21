// v0.9.2 QA: group/Square notes (embedded comments, media-only
// placeholder, no comment/getList), albums (list/grid/create/add/
// delete), Square bot display.
// Real backend path (linejs) against legy-mock-proxy v0.5.8, same
// harness shape as qa-events.mjs: spawns the mock itself, serves the
// prebuilt dist/ with non-static paths reverse-proxied to the mock
// (same-origin), QR-logs in with obsMode=direct (OBS rewrites onto
// the mock origin) so album media add/download run end to end.
// Square bot: legy-mock-proxy has no bot seed and no getSquareBot
// (/BP1) handler, so name/icon/badge/profile are checked on the
// in-app MockBackend (?backend=mock, seeded bot) in a second
// context; the real-backend side injects a v...-sender square
// message and checks the placeholder sender, Bot badge in the
// member list / profile, and that getSquareBot was attempted
// (request log; the mock answers NOT_AVAILABLE_API).
// Usage: node scripts/qa-v092.mjs [mockPort]. No screenshots.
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
const info = (msg) => console.log(`INFO ${msg}`);

// ---- mock (legy-mock-proxy, plain HTTP) ----
async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/__mock__/health`, {
      signal: AbortSignal.timeout(800),
    });
    return false; // something already answers: do not hijack/reset it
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
const mockState = async () => (await fetch(`${mockBase}/__mock__/state`)).json();
const mockRequests = async () =>
  (await (await fetch(`${mockBase}/__mock__/requests`)).json()).requests;
const state0 = await mockState();
const group = state0.chats.find((c) => c.type === 0); // モック開発グループ
const square = state0.squares[0]; // モック開発スクエア (s...)
const squareChat = state0.squareChats.find((c) => c.squareMid === square.mid);
console.log(
  `mock ${mockBase} group=${group.chatName} square=${square.name} ` +
  `squareChat=${squareChat.name} notes=${state0.notes.length} albums=${state0.albums.length}`,
);

// ---- static dist server + reverse proxy to mock (qa-events shape) ----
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
const resourceErrors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error") resourceErrors.push(m.text()); });
  p.on("dialog", (d) => void d.accept());
};
watch(page);

const waitText = (p, text, timeout = 20000) =>
  p.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout })
    .then(() => true).catch(() => false);
const bodyText = (p) => p.locator("body").innerText().catch(() => "");
async function section(name, fn) {
  console.log(`--- ${name} ---`);
  try {
    await fn();
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: exception ${e?.stack ?? e}`);
    console.log("body text:", (await bodyText(page)).replace(/\n/g, " | ").slice(0, 500));
  }
}
const uniq = (tag) => `QA092${tag}-${Date.now().toString(36)}`;
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

try {
  // ---- login (QR, real linejs backend -> mock via dist origin) ----
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.clear();
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, appBase);
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1500);
  check("login + talk list", true);

  // ---- 1. group notes: list -> detail, embedded comments, media-only ----
  await section("1. group notes", async () => {
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.locator(`.chat-row[data-mid="${group.chatMid}"]`).first().click();
    await page.waitForSelector(".msg-row", { timeout: 15000 });
    await page.locator('button[aria-label="ノート"]').first().click();
    await page.waitForSelector(".note-card", { timeout: 20000 });
    await page.waitForTimeout(500);
    const cards = await page.locator(".note-card").allInnerTexts();
    info(`group note cards: ${cards.map((c) => c.replace(/\n/g, " | ")).join(" ;; ")}`);
    check("group note list shows 5 seed notes", cards.length === 5, `${cards.length}`);
    check("group note list: title + author (佐藤 花)",
      cards.some((c) => c.includes("グループノートのサンプル") && c.includes("佐藤 花")));
    check("group note list: media-only note is （メディア） + author 鈴木 健",
      cards.some((c) => c.includes("（メディア）") && c.includes("鈴木 健")));

    // Detail of the text note: author, body, embedded comment.
    await page.locator(".note-card", { hasText: "グループノートのサンプル" }).first().click();
    await page.waitForSelector(".note-detail", { timeout: 20000 });
    await page.waitForTimeout(500);
    const detail = await page.locator(".note-detail").innerText();
    check("group note detail: author name shown", detail.includes("佐藤 花"),
      detail.replace(/\n/g, " | ").slice(0, 200));
    check("group note detail: body shown",
      detail.includes("グループnoteの表示確認用本文です。"));
    check("group note detail: embedded comment shown (text + author)",
      detail.includes("コメントのサンプルです") && detail.includes("モック 自分"));
    check("group note detail: 1 embedded comment element",
      (await page.locator(".note-comment").count()) === 1);

    // Comment post.
    const commentText = uniq("コメント");
    await page.locator(".note-comment-form input").fill(commentText);
    await page.locator(".note-comment-form button[type=submit]").click();
    check("comment post renders in detail", await waitText(page, commentText));
    await page.waitForTimeout(500);
    const st = await mockState();
    const note1 = st.notes.find((n) => n.postId === "mock-note-1");
    check("comment post stored in mock state",
      note1?.comments?.some((c) => c.text === commentText),
      JSON.stringify(note1?.comments?.map((c) => c.text)));
    let reqs = await mockRequests();
    check("request log: comment/create called",
      reqs.some((r) => r.noteApi?.includes("comment/create")),
      reqs.filter((r) => r.noteApi).map((r) => `${r.method} ${r.noteApi}`).join(", "));

    // Media-only note detail: （メディア） placeholder, no media body.
    await page.locator("button", { hasText: "ノート一覧" }).first().click();
    await page.waitForSelector(".note-card", { timeout: 15000 });
    await page.locator(".note-card", { hasText: "（メディア）" }).first().click();
    await page.waitForSelector(".note-detail", { timeout: 20000 });
    await page.waitForTimeout(800);
    const mediaBody = (await page.locator(".note-body-text").innerText()).trim();
    check("media-only note detail body is （メディア）", mediaBody === "（メディア）",
      mediaBody);
    const mediaDetail = await page.locator(".note-detail").innerText();
    check("media-only note detail: author + embedded comment",
      mediaDetail.includes("鈴木 健") && mediaDetail.includes("画像ノートへのコメント"));
    const mediaEls = await page.evaluate(() => {
      const root = document.querySelector(".note-detail");
      if (!root) return { nonAvatarImg: -1, video: -1, mediaSrc: -1 };
      return {
        nonAvatarImg: root.querySelectorAll("img:not(.avatar)").length,
        video: root.querySelectorAll("video").length,
        mediaSrc: [...root.querySelectorAll("[src]")]
          .filter((el) => (el.getAttribute("src") ?? "").includes("mock-note-media")).length,
      };
    });
    check("media-only note detail: no media body element (img/video/src)",
      mediaEls.nonAvatarImg === 0 && mediaEls.video === 0 && mediaEls.mediaSrc === 0,
      JSON.stringify(mediaEls));

    reqs = await mockRequests();
    const getList = reqs.filter((r) =>
      r.noteApi?.includes("comment/getList") || r.path?.includes("comment/getList"));
    check("request log: comment/getList never called (group notes)",
      getList.length === 0, `${getList.length}`);
    const groupNoteReqs = reqs.filter((r) => r.noteApi && !r.square);
    info(`group noteApi log: ${groupNoteReqs.map((r) =>
      `${r.method} ${r.noteApi} homeId=${r.homeId?.slice(0, 6)}… sourceType=${r.sourceType}`).join(" ;; ")}`);
    check("request log: group note homeId is the group mid",
      groupNoteReqs.length > 0 && groupNoteReqs.every((r) => r.homeId === group.chatMid));
  });

  // ---- 3. albums: talk room -> list -> grid -> create -> add -> delete ----
  await section("3. albums", async () => {
    await page.evaluate((mid) => { location.hash = `#/chats/${mid}`; }, group.chatMid);
    await page.waitForSelector(".msg-row", { timeout: 15000 });
    await page.locator('button[aria-label="アルバム"]').first().click();
    await page.waitForSelector(".album-card", { timeout: 20000 });
    await page.waitForTimeout(500);
    const cards = await page.locator(".album-card").allInnerTexts();
    info(`album cards: ${cards.map((c) => c.replace(/\n/g, " | ")).join(" ;; ")}`);
    check("album list shows seed albums",
      cards.some((c) => c.includes("モック旅行アルバム")) &&
      cards.some((c) => c.includes("空のアルバム")), `${cards.length} cards`);
    check("album list: seed photo count shown",
      cards.some((c) => c.includes("モック旅行アルバム") && /写真\s*3/.test(c)));

    // Detail grid of the seed album (3 photos, thumbs via OBS download).
    await page.locator(".album-card", { hasText: "モック旅行アルバム" }).first().click();
    await page.waitForSelector(".album-media-cell", { timeout: 20000 });
    const cells = await page.locator(".album-media-cell").count();
    check("album detail grid shows 3 seed media", cells === 3, `${cells}`);
    const thumbOk = await page.waitForFunction(
      () => document.querySelectorAll(".album-thumb-img").length >= 3,
      null, { timeout: 20000 },
    ).then(() => true).catch(() => false);
    check("album detail thumbnails load (img.album-thumb-img x3)", thumbOk,
      `${await page.locator(".album-thumb-img").count()}`);
    // Viewer opens from a thumb.
    await page.locator(".album-media-thumb").first().click();
    const viewerOk = await page.waitForSelector(".media-viewer", { timeout: 10000 })
      .then(() => true).catch(() => false);
    check("album media viewer opens", viewerOk);
    if (viewerOk) {
      await page.locator(".media-viewer-close").first().click();
      await page.waitForTimeout(400);
    }

    // Create a new album from the list.
    await page.locator(".albums-header button", { hasText: "アルバム" }).first().click();
    await page.waitForSelector(".album-card", { timeout: 15000 });
    await page.locator("button", { hasText: "アルバム作成" }).first().click();
    const title = uniq("アルバム");
    await page.locator('.album-name-form input[aria-label="アルバム名"]').fill(title);
    await page.locator(".album-name-form button[type=submit]").click();
    check("album create lands on detail with title", await waitText(page, title));
    await page.waitForTimeout(800);
    check("new album detail is empty",
      (await bodyText(page)).includes("追加されたコンテンツはありません"));
    let st = await mockState();
    const created = st.albums.find((a) => a.title === title);
    check("album create stored in mock state", Boolean(created),
      created ? `albumId=${created.albumId}` : "not found");

    // Add media (OBS upload + photos/create).
    await page.locator('input[type="file"][aria-label="写真を追加"]')
      .setInputFiles({ name: "qa-v092.png", mimeType: "image/png", buffer: PNG_1PX });
    const added = await page.waitForFunction(
      () => document.querySelectorAll(".album-media-cell").length === 1,
      null, { timeout: 30000 },
    ).then(() => true).catch(() => false);
    check("album media add shows 1 cell", added,
      (await bodyText(page)).replace(/\n/g, " | ").slice(0, 300));
    const addedThumb = await page.waitForFunction(
      () => document.querySelectorAll(".album-thumb-img").length >= 1,
      null, { timeout: 20000 },
    ).then(() => true).catch(() => false);
    check("added album media thumbnail loads", addedThumb);
    st = await mockState();
    const afterAdd = st.albums.find((a) => a.title === title);
    check("album media add stored in mock state (1 photo)",
      afterAdd?.photos?.length === 1, `${afterAdd?.photos?.length}`);

    // Delete the added media (confirm auto-accepted).
    await page.locator(".album-media-delete").first().click();
    const deleted = await page.waitForFunction(
      () => document.querySelectorAll(".album-media-cell").length === 0,
      null, { timeout: 20000 },
    ).then(() => true).catch(() => false);
    check("album media delete empties grid", deleted);
    st = await mockState();
    const afterDelete = st.albums.find((a) => a.title === title);
    check("album media delete stored in mock state (0 photos)",
      afterDelete?.photos?.length === 0, `${afterDelete?.photos?.length}`);

    const reqs = await mockRequests();
    const albumReqs = reqs.filter((r) => r.albumApi);
    info(`albumApi log: ${albumReqs.map((r) =>
      `${r.lhm} ${r.albumApi} chatId=${r.chatId?.slice(0, 6)}…`).join(" ;; ")}`);
    const has = (frag) => albumReqs.some((r) => r.albumApi.includes(frag));
    check("request log: album list/photos/create/photos-create/photos-delete",
      has("/api/v6/albums") && has("/photos") && has("/api/v6/albums/create") &&
      has("photos/create") && has("photos/delete"));
    check("request log: album chatId is the group mid",
      albumReqs.length > 0 && albumReqs.every((r) => !r.chatId || r.chatId === group.chatMid));
    check("request log: album OBS download/upload hit /r/album/",
      reqs.some((r) => r.obsDownload?.includes("/album/") || r.path?.includes("/r/album/")) &&
      reqs.some((r) => r.obsUpload?.includes("/album/") || r.path?.includes("/oa/r/album/")),
      reqs.filter((r) => r.obsUpload || r.obsDownload)
        .map((r) => r.obsUpload ?? r.obsDownload).join(", "));
  });

  // ---- 2. Square (OpenChat) notes: list -> detail, homeId = s... ----
  await section("2. square notes", async () => {
    await page.evaluate(() => { location.hash = "#/squares"; });
    await page.locator(`.chat-row[data-mid="${square.mid}"]`).first().click();
    await page.locator(`.chat-row[data-mid="${squareChat.squareChatMid}"]`).first().click();
    await page.waitForSelector(".msg-row", { timeout: 20000 });
    await page.locator('button[aria-label="ノート"]').first().click();
    await page.waitForSelector(".note-card", { timeout: 20000 });
    await page.waitForTimeout(500);
    const cards = await page.locator(".note-card").allInnerTexts();
    info(`square note cards: ${cards.map((c) => c.replace(/\n/g, " | ")).join(" ;; ")}`);
    check("square note list shows seed notes + author",
      cards.some((c) => c.includes("スクエアノートのサンプル") && c.includes("佐藤 花")) &&
      cards.some((c) => c.includes("お知らせ（モック）")), `${cards.length} cards`);

    await page.locator(".note-card", { hasText: "スクエアノートのサンプル" }).first().click();
    await page.waitForSelector(".note-detail", { timeout: 20000 });
    await page.waitForTimeout(500);
    const detail = await page.locator(".note-detail").innerText();
    check("square note detail: author + body + embedded comment",
      detail.includes("佐藤 花") &&
      detail.includes("Square noteの表示確認用本文です。") &&
      detail.includes("スクエア側コメント") && detail.includes("鈴木 健"),
      detail.replace(/\n/g, " | ").slice(0, 250));

    const reqs = await mockRequests();
    const sqNoteReqs = reqs.filter((r) => r.noteApi && r.square);
    info(`square noteApi log: ${sqNoteReqs.map((r) =>
      `${r.method} ${r.noteApi} homeId=${r.homeId} sourceType=${r.sourceType}`).join(" ;; ")}`);
    check("request log: square note homeId is the Square mid (s...)",
      sqNoteReqs.length > 0 &&
      sqNoteReqs.every((r) => r.homeId === square.mid && r.homeId.startsWith("s")),
      sqNoteReqs.map((r) => r.homeId).join(","));
    check("request log: square note homeId is never the squareChatMid (m...)",
      !sqNoteReqs.some((r) => r.homeId === squareChat.squareChatMid));
    const getList = reqs.filter((r) =>
      r.noteApi?.includes("comment/getList") || r.path?.includes("comment/getList"));
    check("request log: comment/getList never called (all notes)",
      getList.length === 0, `${getList.length}`);
  });

  // ---- 4a. Square bot, real backend: inject v... sender ----
  await section("4a. square bot (real backend, injected v... sender)", async () => {
    await page.evaluate(
      ({ s, m }) => { location.hash = `#/squares/${s}/${m}`; },
      { s: square.mid, m: squareChat.squareChatMid },
    );
    await page.waitForSelector(".msg-row", { timeout: 20000 });
    await page.waitForTimeout(800);
    const botMid = "v" + "b07".padStart(32, "0");
    const botText = uniq("Bot発言");
    const r = await fetch(`${mockBase}/__mock__/inject-square-message`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: botMid, to: squareChat.squareChatMid, text: botText }),
    });
    check("inject bot square message accepted by mock", r.ok, `${r.status}`);
    check("bot message rendered in square room", await waitText(page, botText));
    await page.waitForTimeout(2500); // getSquareBot attempt + member reload
    const sender = page.locator(`.msg-sender[data-mid="${botMid}"]`).first();
    const senderName = (await sender.count())
      ? (await sender.innerText()).trim() : "";
    info(`real-backend bot sender name shown: "${senderName}" (mock has no getSquareBot, placeholder expected)`);
    check("bot sender row present with placeholder name (no mock profile)",
      senderName === botMid.slice(0, 8) || senderName === botMid.slice(0, 12),
      senderName);
    const avatarHtml = await page
      .locator(`.msg-avatar[data-mid="${botMid}"]`).first()
      .innerHTML().catch(() => "");
    info(`real-backend bot avatar html: ${avatarHtml.slice(0, 160)}`);
    const reqs = await mockRequests();
    const botRpc = reqs.filter((x) => x.rpc === "getSquareBot");
    info(`getSquareBot log: ${JSON.stringify(botRpc)}`);
    check("request log: getSquareBot attempted for bot sender",
      botRpc.length >= 1, `${botRpc.length}`);
    if (botRpc.length && botRpc[0].exception) {
      info(`mock getSquareBot exception (mock gap, not app): ${JSON.stringify(botRpc[0].exception).slice(0, 200)}`);
    }
    // Member list: bot entry + Bot badge; profile modal badge.
    await page.locator(".room-name-button").first().click();
    const li = page.locator(`.member-list li[data-mid="${botMid}"]`).first();
    const liOk = await li.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check("bot appears in square member list", liOk);
    if (liOk) {
      const liText = await li.innerText();
      check("member list bot entry has Bot badge", liText.includes("Bot"),
        liText.replace(/\n/g, " | "));
      await li.locator("button").first().click();
      const modal = page.locator(`.profile-modal[data-mid="${botMid}"]`).first();
      const modalOk = await modal.waitFor({ timeout: 10000 })
        .then(() => true).catch(() => false);
      check("bot profile modal opens", modalOk);
      if (modalOk) {
        const modalText = await modal.innerText();
        check("bot profile modal has Bot badge, no talk button",
          modalText.includes("Bot") &&
          (await modal.locator(".profile-chat-button").count()) === 0,
          modalText.replace(/\n/g, " | ").slice(0, 200));
        await modal.locator(".profile-close").first().click();
        await page.waitForTimeout(400);
      }
    }
  });

  // ---- 4b. Square bot, in-app MockBackend seed (name/icon/badge) ----
  await section("4b. square bot (MockBackend seed)", async () => {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const p = await ctx.newPage();
    watch(p);
    try {
      await p.goto(`${appBase}/?backend=mock`);
      try {
        await p.locator(".chat-row").first().waitFor({ timeout: 4000 });
      } catch {
        await p.waitForSelector("text=トークン", { timeout: 15000 });
        await p.locator("button", { hasText: "トークン" }).first().click();
        await p.locator("textarea").first().fill("mock-token");
        await p.locator("button", { hasText: "ログイン" }).last().click();
        await p.waitForSelector(".chat-row", { timeout: 15000 });
      }
      await p.evaluate(() => { location.hash = "#/squares"; });
      await p.locator('.chat-row[data-mid="s-hobby"]').first().click();
      await p.locator('.chat-row[data-mid="m-hobby-talk"]').first().click();
      check("bot message rendered (MockBackend)",
        await waitText(p, "Botからのお知らせです（モック）"));
      await p.waitForTimeout(800);
      const sender = p.locator('.msg-sender[data-mid="v-mock-bot"]').first();
      check("bot sender name shown",
        (await sender.count()) > 0 &&
        (await sender.innerText()).includes("お知らせBot（モック）"),
        (await sender.innerText().catch(() => "")).trim());
      const avatar = p.locator('.msg-avatar[data-mid="v-mock-bot"] img.avatar').first();
      const avatarSrc = (await avatar.count())
        ? await avatar.getAttribute("src") : null;
      check("bot sender icon is an img avatar", Boolean(avatarSrc),
        (avatarSrc ?? "").slice(0, 60));
      // Profile modal from sender name.
      await sender.click();
      const modal = p.locator('.profile-modal[data-mid="v-mock-bot"]').first();
      const modalOk = await modal.waitFor({ timeout: 10000 })
        .then(() => true).catch(() => false);
      check("bot profile modal opens (MockBackend)", modalOk);
      if (modalOk) {
        const modalText = await modal.innerText();
        check("bot profile: name + Bot badge + icon, no talk button",
          modalText.includes("お知らせBot（モック）") &&
          modalText.includes("Bot") &&
          (await modal.locator("img.avatar").count()) > 0 &&
          (await modal.locator(".profile-chat-button").count()) === 0,
          modalText.replace(/\n/g, " | ").slice(0, 200));
        await modal.locator(".profile-close").first().click();
        await p.waitForTimeout(400);
      }
      // Member list: bot entry + badge; count excludes bot (5 members, 4人).
      await p.locator(".room-name-button").first().click();
      const li = p.locator('.member-list li[data-mid="v-mock-bot"]').first();
      const liOk = await li.waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      check("bot in member list (MockBackend)", liOk);
      if (liOk) {
        const liText = await li.innerText();
        check("member list bot: name + Bot badge + icon",
          liText.includes("お知らせBot（モック）") && liText.includes("Bot") &&
          (await li.locator("img.avatar").count()) > 0,
          liText.replace(/\n/g, " | "));
        const popupText = await p.locator("body").innerText();
        check("member count excludes bot (メンバー（4人）)",
          popupText.includes("メンバー（4人）"));
      }
    } finally {
      await ctx.close().catch(() => {});
    }
  });

  check("no page errors", errors.length === 0,
    [...new Set(errors)].slice(0, 5).join(" | ").slice(0, 300));
} catch (e) {
  failures++;
  console.log(`FAIL exception: ${e?.stack ?? e}`);
  console.log("body text:", (await bodyText(page)).replace(/\n/g, " | ").slice(0, 500));
} finally {
  console.log("page errors:", [...new Set(errors)].slice(0, 10).join(" || ") || "none");
  console.log("resource/console errors:",
    [...new Set(resourceErrors)].slice(0, 10).join(" || ") || "none");
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
