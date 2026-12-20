// v0.8.5 QA: group notes via linejs Timeline API (vyline wire form)
// against legy-mock-proxy, OBS encrypted token attached by linejs
// base.obs, and the always-latest bookmarklet loader form.
// Mock only; no screenshots. Requires: npm run build:bookmarklet.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";
import { buildLoader, defaultBundleUrl, LATEST_BUNDLE_URL } from "../bookmarklet/make-loader.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

check("default loader bundle is fixed-name latest",
  defaultBundleUrl() === "https://piloking.github.io/linejs-app/linejs-app.js" &&
  LATEST_BUNDLE_URL === defaultBundleUrl());
check("default loader is plain javascript: with cache-busting",
  buildLoader(defaultBundleUrl()).startsWith("javascript:") &&
  buildLoader(defaultBundleUrl()).includes("linejs-app.js") &&
  buildLoader(defaultBundleUrl()).includes("Date.now()"));

const MOCK_PORT = 18919;
const mock = spawn("node", ["../legy-mock-proxy/bin/legy-mock-proxy.mjs", "--port", String(MOCK_PORT)], {
  cwd: new URL("..", import.meta.url).pathname, stdio: "ignore",
});
await new Promise((r) => setTimeout(r, 1500));
await fetch(`http://127.0.0.1:${MOCK_PORT}/__mock__/reset`, { method: "POST" }).catch(() => {});

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const bundle = readFileSync(new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url));
// Serve the bundle under the fixed latest name, like Pages does.
const bundleServer = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "access-control-allow-origin": "*" });
  res.end(bundle);
});
await new Promise((r) => bundleServer.listen(0, "127.0.0.1", r));
const latestUrl = `http://127.0.0.1:${bundleServer.address().port}/linejs-app.js`;

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const noteRequests = [];
const obsRequests = [];
page.on("request", (r) => {
  const u = r.url();
  if (u.includes("/ext/note/nt/") || u.includes("/sn/api/")) {
    noteRequests.push({
      method: r.method(), url: u, headers: r.headers(), body: r.postData() ?? "",
    });
  }
  if (u.includes("/r/talk/") || u.includes("/r/g2/")) {
    obsRequests.push({ method: r.method(), url: u, headers: r.headers() });
  }
});
try {
  await page.goto(`http://127.0.0.1:${MOCK_PORT}/sn`);
  await page.evaluate(async (port) => {
    localStorage.clear();
    await new Promise((r) => { const q = indexedDB.deleteDatabase("linejs-app"); q.onsuccess = q.onerror = q.onblocked = () => r(); });
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: `127.0.0.1:${port}`, endpoint: `http://127.0.0.1:${port}`,
      legyMode: "off", legyEndpoint: "", device: "DESKTOPWIN",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, MOCK_PORT);
  const loader = buildLoader(latestUrl);
  await page.evaluate((code) => { eval(code.slice("javascript:".length)); }, loader);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  check("latest-name bundle loader boots + QR login", true);

  await page.locator(".chat-row", { hasText: "モック開発グループ" }).first().click();
  await page.waitForSelector(".room-notes-btn", { timeout: 15000 });
  await page.locator(".room-notes-btn").click();
  await page.waitForSelector("text=グループノートのサンプル", { timeout: 15000 });
  const listText = await page.locator(".notes-body").innerText();
  check("seed group notes listed", listText.includes("議事メモ（モック）"), listText.slice(0, 120).replace(/\n/g, " | "));

  // Create
  await page.locator("button", { hasText: "新規作成" }).click();
  check("note form has no title field",
    (await page.locator('input[placeholder="ノートのタイトル"]').count()) === 0);
  await page.locator('textarea[placeholder="ノートの本文"]').fill("QAノート\n\nQA本文です");
  await page.locator("button", { hasText: "保存" }).last().click();
  await page.waitForSelector(".note-detail", { timeout: 15000 });
  let detail = await page.locator(".note-detail").innerText();
  check("note created + detail shows text", detail.includes("QAノート") && detail.includes("QA本文です"));

  // Like
  await page.locator("button", { hasText: "いいね" }).first().click();
  await page.waitForTimeout(800);
  detail = await page.locator(".note-detail").innerText();
  check("like applied", /いいね\s*1/.test(detail), detail.replace(/\n/g, " | ").slice(0, 160));

  // Comment
  const commentInput = page.locator(".note-comment-form input, .note-comment-form textarea").first();
  await commentInput.fill("QAコメント");
  await page.locator(".note-comment-form button").last().click();
  await page.waitForSelector("text=QAコメント", { timeout: 15000 });
  check("comment posted", true);

  // Edit
  await page.locator("button", { hasText: "編集" }).first().click();
  await page.locator('textarea[placeholder="ノートの本文"]').fill("編集後の本文");
  await page.locator("button", { hasText: "保存" }).last().click();
  await page.waitForSelector("text=編集後の本文", { timeout: 15000 });
  check("note edited", true);

  // Unlike + delete
  await page.locator("button", { hasText: "いいね" }).first().click();
  await page.waitForTimeout(800);
  page.once("dialog", (d) => d.accept());
  await page.locator("button.note-delete").click();
  await page.waitForSelector("text=グループノートのサンプル", { timeout: 15000 });
  const afterDelete = await page.locator(".notes-body").innerText();
  check("note deleted", !afterDelete.includes("QAノート"));

  // Wire-form assertions from captured requests (values not printed).
  const list = noteRequests.find((r) => r.url.includes("/post/list.json"));
  check("list uses homeId + GROUPHOME",
    !!list && list.url.includes("homeId=") && list.url.includes("sourceType=GROUPHOME") && !list.url.includes("chatMid="),
    list?.url.split("?")[1] ?? "none");
  check("channel token is channelAccessToken form",
    (list?.headers["x-line-channeltoken"] ?? "").startsWith("mock-channel-access-token-1341209850"));
  const create = noteRequests.find((r) => r.url.includes("/post/create.json"));
  const createBody = create ? JSON.parse(create.body) : {};
  check("create body is postInfo/contents with text as-is",
    createBody.contents?.text === "QAノート\n\nQA本文です" &&
    createBody.postInfo?.readPermission?.type === "ALL" &&
    create.url.includes("ruid=") && create.url.includes("sourceType=GROUPHOME"));
  const del = noteRequests.find((r) => r.url.includes("/post/delete.json"));
  check("delete is POST query form, no body, x-lhm GET",
    !!del && del.method === "POST" && del.body === "" && del.headers["x-lhm"] === "GET");
  const like = noteRequests.find((r) => r.url.includes("/like/create.json"));
  check("like body GROUPHOME_END/1003",
    !!like && JSON.parse(like.body).sourceType === "GROUPHOME_END" && JSON.parse(like.body).likeType === "1003");

  // OBS: upload an image in the group room; linejs base.obs must
  // attach the encrypted access token itself.
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(800);
  await page.locator(".chat-row", { hasText: "モック開発グループ" }).first().click();
  await page.waitForSelector(".file-input-hidden", { timeout: 15000, state: "attached" });
  const PNG_1PX = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  );
  await page.locator(".file-input-hidden").setInputFiles({
    name: "qa-note.png", mimeType: "image/png", buffer: PNG_1PX,
  });
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForTimeout(3000);
  const obsUpload = obsRequests.find((r) => r.method === "POST");
  check("OBS upload carries encrypted access token from linejs",
    (obsUpload?.headers["x-line-access"] ?? "").startsWith("mock-encrypted-access-2-"),
    obsUpload ? obsUpload.url : "no OBS request captured");
} finally {
  console.log("page errors:", errors.length ? errors.slice(0, 5) : "(none)");
  await browser.close();
  bundleServer.close();
  mock.kill();
}
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
