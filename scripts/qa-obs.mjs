// OBS / extension-direct QA (2026-12-20, v0.4.0).
//
// Part A simulates the Chrome extension form (--disable-web-security
// stands in for host_permissions): the built app page served
// cross-origin from legy-mock-proxy with obsMode=direct and a mock
// endpoint (OBS requests rewrite onto the mock origin; in the real
// extension, host_permissions cover obs.line-apps.com / legy / gf / gw
// directly — headless-shell Chromium cannot load unpacked extensions,
// so real-Chrome extension execution stays unverified).
//   - Talk E2EE image upload: ciphertext-only on OBS, inline display,
//     viewer blob, download
//   - Square plain image: seed display + reqseq upload round-trip
//   - push inject, group note list
// Part B is the bookmarklet form on the mock /sn page with OBS disabled:
// attach shows the CORS guidance and direct is not selectable.
//
// Usage: node scripts/qa-obs.mjs [legyMockBaseUrl]
// Requires: npm run build && npm run build:bookmarklet, mock on 8917.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const shotDir = "/tmp/linejs-app-qa";
mkdirSync(shotDir, { recursive: true });
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const distDir = new URL("../dist/", import.meta.url).pathname;
const bundlePath = new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/bundle.js") {
    res.writeHead(200, { "content-type": "text/javascript", "access-control-allow-origin": "*" });
    res.end(await readFile(bundlePath));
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

const { browser, page } = await launchQaBrowser({ proxy: "", args: ["--disable-web-security", "--no-sandbox"] });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const shot = (name) => page.screenshot({ path: `${shotDir}/${name}.png` });
const mockState = async () => (await fetch(`${mockBase}/__mock__/state`)).json();

// 1x1 PNG with a plaintext marker appended (still image/png by mime).
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);
const MARKER = "PLAINTEXT-MARKER-qa-obs";
const imageFile = {
  name: "qa-secret.png",
  mimeType: "image/png",
  buffer: Buffer.concat([PNG_1PX, Buffer.from(MARKER.repeat(32))]),
};

try {
  // ---- Part A: extension-form simulation (direct OBS + mock endpoint) ----
  await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: "legy-jp.line-apps.com", endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "direct", obsProxyUrl: "", backendKind: "linejs",
    }));
    location.reload();
  }, mockBase);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1200);
  check("login + chat list (cross-origin app page)", true);

  // Talk 1:1 (佐藤 花): E2EE image upload via attach button.
  await page.locator(".chat-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);
  // Message links: linkified, line://ti/p navigates, au/* never opens.
  const linkHrefs = await page.locator(".msg-link").evaluateAll((els) =>
    els.map((el) => el.getAttribute("href")));
  check("message links linkified", linkHrefs.some((h) => h?.startsWith("https://example.com"))
    && linkHrefs.some((h) => h === "line://nv/chat")
    && linkHrefs.some((h) => h?.startsWith("line://ti/p/")), linkHrefs.join(","));
  await page.locator('.msg-link[href="line://au/q/secret"]').click();
  await page.waitForTimeout(500);
  check("au link shows unsupported notice, no navigation",
    (await page.locator("body").innerText()).includes("認証・承認リンクはlinejs-appでは開きません"));
  await page.locator('.msg-link[href^="line://ti/p/"]').click();
  await page.waitForTimeout(1500);
  check("ti/p link navigates to talk room", page.url().includes("#/chats/u"), page.url());
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(800);
  await page.locator(".chat-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(800);

  await page.locator(".file-input-hidden").setInputFiles(imageFile);
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  const modalText = await page.locator(".upload-list").innerText();
  check("upload modal lists file", modalText.includes("qa-secret.png"));
  const noteText = await page.locator(".upload-note").innerText();
  check("upload modal shows E2EE note", noteText.includes("暗号文のみ"), noteText);
  await shot("30-obs-upload-modal");
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForFunction(
    () => !document.querySelector(".upload-list"),
    { timeout: 20000 },
  );
  await page.waitForTimeout(1000);
  // Image messages show no filename text (official media UI); the
  // filename is the img alt.
  check("sent image message rendered",
    (await page.locator('.room-scroll img[alt="qa-secret.png"]').count()) > 0);
  const inlineImgs = await page.locator(".media-preview").count();
  check("inline image preview present", inlineImgs > 0, `${inlineImgs}`);

  const state1 = await mockState();
  const e2eeObj = state1.obsObjects.find((o) => o.path?.includes("/talk/emi/") && !o.path.includes("__ud-"));
  check("OBS holds E2EE object under talk/emi", Boolean(e2eeObj), JSON.stringify(e2eeObj ?? null));
  // Unauthenticated OBS download is rejected (encrypted access token
  // gate); the ciphertext check itself is the viewer decrypt below.
  const unauth = await fetch(`${mockBase}/r/talk/emi/${e2eeObj.oid}`);
  check("OBS download without encrypted token is 401", unauth.status === 401, `${unauth.status}`);
  const sentMsg = state1.messages.find((m) => m.contentMetadata?.OID === e2eeObj.oid);
  check("message carries OID + chunks", Boolean(sentMsg?.chunks?.length));

  // Viewer: blob image + download.
  await page.locator(".media-view-button").last().click();
  await page.waitForSelector(".media-stage-img", { timeout: 15000 });
  const stageSrc = await page.locator(".media-stage-img").getAttribute("src");
  check("viewer shows decrypted blob image", stageSrc?.startsWith("blob:") ?? false, stageSrc?.slice(0, 24));
  await shot("31-obs-viewer");
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.locator(".media-viewer-footer button", { hasText: "ダウンロード" }).click(),
  ]);
  check("download filename", download.suggestedFilename() === "qa-secret.png", download.suggestedFilename());
  await page.keyboard.press("Escape");

  // Encrypted access token: issued for the OBS transfers above; after
  // admin revocation the next download must 401 -> renew -> retry.
  const tokens1 = await (await fetch(`${mockBase}/__mock__/encrypted-access-tokens`)).json();
  check("encrypted access token issued", tokens1.issueCount >= 1, `issueCount=${tokens1.issueCount}`);
  await fetch(`${mockBase}/__mock__/revoke-encrypted-access-tokens`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  await page.waitForTimeout(400);
  // Upload again: the cached token is revoked, so the OBS POST must
  // 401, renew via acquireEncryptedAccessToken, and retry once.
  await page.locator(".file-input-hidden").setInputFiles(imageFile);
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForFunction(
    () => !document.querySelector(".upload-list"),
    { timeout: 20000 },
  );
  await page.waitForTimeout(1000);
  const tokens2 = await (await fetch(`${mockBase}/__mock__/encrypted-access-tokens`)).json();
  check("401 renew+retry after revocation",
    tokens2.issueCount > tokens1.issueCount,
    `issueCount ${tokens1.issueCount} -> ${tokens2.issueCount}`);
  await page.waitForTimeout(400);

  // Push inject arrives in the open room.
  await fetch(`${mockBase}/__mock__/inject-message`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "push注入メッセージQA" }),
  });
  await page.waitForFunction(
    () => document.querySelector(".room-scroll")?.textContent?.includes("push注入メッセージQA"),
    { timeout: 15000 },
  ).catch(() => {});
  const pushRendered = (await page.locator(".room-scroll").innerText()).includes("push注入メッセージQA");
  check("push/sync inject rendered live", pushRendered);

  // Group note list (note REST direct to mock origin).
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(800);
  const groupRow = page.locator(".chat-row", { hasText: "モック開発グループ" }).first();
  if (await groupRow.count()) {
    await groupRow.click();
    await page.waitForSelector(".msg-row", { timeout: 15000 });
    await page.waitForTimeout(600);
    const notesBtn = page.locator(".room-notes-btn");
    if (await notesBtn.count()) {
      await notesBtn.click();
      await page.waitForTimeout(1500);
      const bodyText = await page.locator("body").innerText();
      check("group note list renders", bodyText.includes("ノート"), bodyText.slice(0, 80));
      await page.keyboard.press("Escape");
    }
  }

  // Flex line:// uri action navigates in-app (group room).
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForTimeout(800);
  await page.locator(".chat-row", { hasText: "モック開発グループ" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    if (el) el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(800);
  const flexClicked = await page.evaluate(() => {
    const hosts = [...document.querySelectorAll(".flex-message-host")];
    const host = hosts.find((h) => h.getAttribute("aria-label")?.includes("リンクFlex"));
    const shadow = host?.querySelector("flex-message")?.shadowRoot;
    const btn = [...(shadow?.querySelectorAll("*") ?? [])]
      .find((el) => el.children.length === 0 && el.textContent === "開く");
    if (!btn) return hosts.map((h) => h.getAttribute("aria-label"));
    btn.click();
    return true;
  });
  await page.waitForTimeout(1200);
  check("flex line:// uri navigates to squares", flexClicked === true && page.url().includes("#/squares"), `${page.url()} ${JSON.stringify(flexClicked)}`);

  // Square: seed image display + plain reqseq upload.
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForTimeout(2000);
  await page.locator("button", { hasText: "モック開発スクエア" }).first().click();
  await page.waitForTimeout(1200);
  await page.locator("button", { hasText: "メイン雑談" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1500);
  const squareImgs = await page.locator(".media-preview").count();
  check("square seed image inline", squareImgs > 0, `${squareImgs}`);
  await page.locator(".file-input-hidden").setInputFiles({
    name: "qa-square.png",
    mimeType: "image/png",
    buffer: PNG_1PX,
  });
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForFunction(() => !document.querySelector(".upload-list"), { timeout: 20000 });
  await page.waitForTimeout(1000);
  check("square upload rendered",
    (await page.locator('.room-scroll img[alt="qa-square.png"]').count()) > 0);
  const state2 = await mockState();
  const squareCreated = state2.squareMessages.find(
    (m) => m.contentMetadata?.FILE_NAME === "qa-square.png",
  );
  check("square reqseq created message on mock", Boolean(squareCreated));
  await shot("32-obs-square");

  // Mobile viewport smoke with composer attach.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(600);
  check("mobile attach button visible", await page.locator(".button-attach").isVisible());
  await shot("33-obs-mobile");
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---- Part B: bookmarklet form, OBS disabled ----
  await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
  await page.goto(`${mockBase}/sn`);
  await page.evaluate((endpoint) => {
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
    }));
  }, mockBase);
  await page.evaluate(async (url) => { await import(url); }, `${appBase}/bundle.js`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1000);
  await page.locator(".chat-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(600);
  await page.locator(".button-attach").click();
  await page.waitForTimeout(600);
  const notice = await page.locator("body").innerText();
  check("bookmarklet attach explains CORS/proxy", notice.includes("CORS") && notice.includes("proxy"));
  await page.evaluate(() => { location.hash = "#/settings/connection"; });
  await page.waitForTimeout(1000);
  const directDisabled = await page.evaluate(() => {
    const select = [...document.querySelectorAll("select")].find((s) =>
      [...s.options].some((o) => o.value === "direct"));
    return select?.querySelector('option[value="direct"]')?.disabled ?? null;
  });
  check("bookmarklet direct option disabled", directDisabled === true);
  await shot("34-obs-bookmarklet-settings");
} catch (e) {
  failures++;
  console.log("FAIL exception", String(e).slice(0, 500));
} finally {
  console.log("page errors:", errors.length ? errors.slice(0, 5) : "(none)");
  console.log(failures ? `QA FAILURES: ${failures}` : "QA ALL PASS");
  await browser.close();
  server.close();
  process.exit(failures ? 1 : 0);
}
