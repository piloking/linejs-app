// Headless-Chrome QA for the extension system + mobile folded layout.
// Uses MockBackend only (no real server / account).
// Usage: npm run build && npm run build:bookmarklet && node scripts/qa-extensions.mjs
// The legy-mock-proxy section runs when LEGY_MOCK_URL is reachable
// (default http://127.0.0.1:8917); it is skipped otherwise.
// Screenshots go to /tmp/linejs-app-qa/ (internal verification only).
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist", import.meta.url));
const shotDir = "/tmp/linejs-app-qa";
await mkdir(shotDir, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const server = createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path === "/") path = "/index.html";
    const file = normalize(join(distDir, path));
    if (!file.startsWith(distDir)) throw new Error("traversal");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

async function loginMock(page) {
  await page.goto(`${base}/?backend=mock`);
  await page.getByRole("tab", { name: "トークン" }).click();
  await page.locator("textarea").fill("mock-token");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

async function installBundled(page, name) {
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 10000 });
  const row = page.locator(".ext-row", { hasText: name }).first();
  await row.getByRole("button", { name: /インストール/ }).click();
  await page.waitForSelector(".popup[role=dialog]", { timeout: 10000 });
  const modalText = await page.locator(".popup[role=dialog]").innerText();
  await page.getByRole("button", { name: /承認して/ }).click();
  await page.waitForSelector(".notice-box", { timeout: 10000 });
  return modalText;
}

// ------------------------------------------------------------- desktop ----
{
  const { browser, context, page } = await launchQaBrowser({ viewport: { width: 1280, height: 800 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base }).catch(() => {});
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("console:", m.type(), m.text()); });
  try {
    await loginMock(page);
    check("desktop: mock login + rail", true);

    // Install all bundled extensions through the approval UI.
    for (const name of [
      "既読ユーザーの表示", "既読を隠す", "送信取り消し無効化", "表示名変更",
      "タブ管理", "送信操作確認", "Markdown有効化", "midコピー / mid入力",
      "スタンプをgifコピー", "着せ替え（ローカルテーマ）",
    ]) {
      const modal = await installBundled(page, name);
      check(`install ${name}`, modal.includes("権限"), modal.split("\n")[0]);
    }
    const installed = await page.evaluate(() => window.__lineextHost.records().map((r) => r.id));
    check("10 extensions installed", installed.length === 10, installed.join(","));
    const running = await page.evaluate(() =>
      window.__lineextHost.records().filter((r) => window.__lineextHost.isRunning(r.id)).length);
    check("all extensions running (worker/iframe)", running === 10, `${running}/10`);
    await page.screenshot({ path: `${shotDir}/ext-desktop-settings.png` });

    // Scope enforcement from inside a guest is covered by unit tests; here
    // verify host-side rejection + malicious manifest rejection.
    const scopeResult = await page.evaluate(async () => {
      try {
        await window.__lineextHost.callApi("markdown", "talk.sendText", { chatMid: "c", text: "x" });
        return "allowed";
      } catch (e) { return e.message; }
    });
    check("scope-out API rejected", scopeResult.includes("scope not granted"), scopeResult);

    // Open group chat, send markdown, expect rendered <strong>.
    await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
    await page.waitForSelector(".talk-room", { timeout: 10000 });
    await page.locator(".composer-input").fill("**太字** テスト");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    // send-confirm: group has 5 members -> confirm dialog appears.
    const confirmVisible = await page.locator(".popup[role=dialog]").waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
    check("send-confirm dialog for 5-member group", confirmVisible);
    if (confirmVisible) await page.locator(".popup[role=dialog]").getByRole("button", { name: "OK" }).click();
    await page.waitForSelector(".md-body strong", { timeout: 10000 });
    check("markdown rendered", true);

    // hide-read: opening the room must not have sent read receipts for the
    // seeded messages... (mock markRead is internal; verify via pending
    // storage through the host API instead)
    const pending = await page.evaluate(async () => {
      const host = window.__lineextHost;
      return host.callApi("hide-read", "storage.get", { key: "pending" });
    });
    check("hide-read flushed pending reads on reply", pending && Object.keys(pending).length === 0, JSON.stringify(pending));

    // Unsend own message -> unsend-keep shows [取消済] + preserved text.
    await page.waitForTimeout(500);
    const ownRow = page.locator(".msg-row.own").last();
    await ownRow.click({ button: "right" });
    await page.waitForSelector(".msg-menu", { timeout: 5000 });
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll(".msg-menu button")].find((b) => b.textContent.trim() === "送信取消");
      btn?.click();
    });
    await page.waitForFunction(
      () => [...document.querySelectorAll(".ext-unsent-kept")]
        .some((e) => e.textContent.includes("太字")),
      null, { timeout: 10000 });
    const keptText = await page.evaluate(() =>
      [...document.querySelectorAll(".ext-unsent-kept")]
        .map((e) => e.textContent).find((t) => t.includes("太字")) ?? "");
    check("unsend-keep preserves text with badge", keptText.includes("取消済") && keptText.includes("太字"), keptText.replace(/\n/g, " "));

    // Send another message and wait for the mock peers' read receipts.
    await page.locator(".composer-input").fill("既読テスト");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    const confirm2 = await page.locator(".popup[role=dialog]").waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
    if (confirm2) await page.locator(".popup[role=dialog]").getByRole("button", { name: "OK" }).click();
    await page.waitForTimeout(3500);

    // read-users panel via chatMenu (⋯ menu) button.
    await page.locator('button[aria-label="その他の操作"]').first().click();
    await page.waitForSelector(".room-header-menu", { timeout: 8000 });
    await page.locator(".room-header-menu").getByRole("menuitem", { name: "既読", exact: true }).click();
    await page.waitForSelector('.ext-panel[data-ext-id="read-users"]:not([hidden])', { timeout: 10000 });
    check("read-users panel opens", true);
    const panelText = await page.frameLocator('.ext-panel[data-ext-id="read-users"] iframe')
      .locator("body").innerText();
    check("read-users panel lists readers", /既読 \d+人/.test(panelText), panelText.replace(/\n/g, " "));

    // display-name: alias via storage + restart -> friends list reflects it.
    await page.evaluate(async () => {
      const host = window.__lineextHost;
      await host.callApi("display-name", "storage.set", { key: "aliases", value: { "u-ken": "健さん" } });
      host.restart("display-name");
    });
    await page.evaluate(() => { location.hash = "#/friends"; });
    await page.waitForFunction(() => document.body.innerText.includes("健さん"), null, { timeout: 10000 });
    check("display-name alias applied", true);
    await page.screenshot({ path: `${shotDir}/ext-desktop-panel.png` });
    await page.locator('.ext-panel[data-ext-id="read-users"] .ext-panel-header button').click();

    // Theme panel: apply sakura, check CSS var changed.
    await page.evaluate(() => { location.hash = "#/settings/extensions"; });
    await page.waitForSelector(".ext-page");
    await page.evaluate(() => window.__lineextHost.callApi("theme", "ui.openPanel", {}));
    await page.waitForSelector('.ext-panel[data-ext-id="theme"]:not([hidden])');
    const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
    await frame.getByRole("button", { name: "ランダム適用" }).click();
    await page.waitForTimeout(800);
    const green = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--green").trim());
    check("theme applied (CSS var changed)", green !== "" && green !== "#06c755", green);

    // Tab manager: hide Square tab via option, verify rail.
    await page.evaluate(async () => {
      await window.__lineextHost.setOption("tab-manager", "showSquares", false);
    });
    await page.waitForTimeout(500);
    const railText = await page.locator(".rail").innerText();
    check("tab-manager hides オープンチャット tab", !railText.includes("オープンチャット"), railText.replace(/\n/g, " "));
    await page.evaluate(async () => {
      await window.__lineextHost.setOption("tab-manager", "showSquares", true);
    });

    // mid-tools: copy chat mid from header.
    await page.evaluate(() => { location.hash = "#/chats/c-group-dev"; });
    await page.waitForSelector(".talk-room");
    await page.getByRole("button", { name: "mid", exact: true }).click();
    await page.waitForTimeout(800);
    const toast = await page.locator(".ext-toasts").innerText().catch(() => "");
    check("mid copy toast", toast.includes("c-group-dev"), toast.replace(/\n/g, " "));

    // Persistence: reload, extensions still installed (IndexedDB).
    await page.reload();
    await page.waitForSelector(".rail", { timeout: 15000 }).catch(async () => {
      await loginMock(page);
    });
    await page.waitForFunction(() => window.__lineextHost?.records().length === 10, null, { timeout: 15000 });
    check("extensions persist across reload (IndexedDB)", true);

    check("no page errors (desktop)", errors.length === 0, errors.join(" | "));
  } finally {
    await browser.close();
  }
}

// -------------------------------------------------------------- mobile ----
for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 800 }]) {
  const { browser, context, page } = await launchQaBrowser({ viewport });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base }).catch(() => {});
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const tag = `mobile ${viewport.width}x${viewport.height}`;
  try {
    await loginMock(page);
    // Bottom tab bar visible, list full width, no room.
    const railBox = await page.locator(".rail").boundingBox();
    check(`${tag}: bottom tab bar`, railBox.y > viewport.height - 120, `y=${Math.round(railBox.y)}`);
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.waitForSelector(".list-pane");
    const listBox = await page.locator(".list-pane").boundingBox();
    check(`${tag}: list full width`, listBox.width >= viewport.width - 2, `w=${Math.round(listBox.width)}`);

    // Install a panel extension + markdown from settings (folded sections).
    await installBundled(page, "既読ユーザーの表示");
    await installBundled(page, "Markdown有効化");
    check(`${tag}: install via settings`, true);
    await page.screenshot({ path: `${shotDir}/ext-mobile-${viewport.width}-settings.png` });

    // List -> room folds list + tab bar.
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.waitForSelector(".chat-row");
    await page.locator(".chat-row").first().click();
    await page.waitForSelector(".talk-room");
    const roomBox = await page.locator(".talk-room").boundingBox();
    const railVisible = await page.locator(".rail").isVisible();
    check(`${tag}: room full width, tab bar folded`, roomBox.width >= viewport.width - 2 && !railVisible,
      `w=${Math.round(roomBox.width)} rail=${railVisible}`);

    // Send a message.
    await page.locator(".composer-input").fill("スマホから **送信**");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await page.waitForSelector(".md-body strong", { timeout: 10000 });
    check(`${tag}: send + markdown`, true);
    await page.screenshot({ path: `${shotDir}/ext-mobile-${viewport.width}-room.png` });

    // Extension panel = bottom sheet (read-users via ⋯ menu).
    await page.locator('button[aria-label="その他の操作"]').first().click();
    await page.waitForSelector(".room-header-menu", { timeout: 8000 });
    await page.locator(".room-header-menu").getByRole("menuitem", { name: "既読", exact: true }).click();
    await page.waitForSelector('.ext-panel[data-ext-id="read-users"]:not([hidden])');
    const panelBox = await page.locator('.ext-panel[data-ext-id="read-users"]').boundingBox();
    check(`${tag}: panel bottom sheet full width`,
      panelBox.width >= viewport.width - 2 && panelBox.y + panelBox.height >= viewport.height - 2,
      `w=${Math.round(panelBox.width)} bottom=${Math.round(panelBox.y + panelBox.height)}`);
    await page.screenshot({ path: `${shotDir}/ext-mobile-${viewport.width}-panel.png` });
    await page.locator('.ext-panel[data-ext-id="read-users"] .ext-panel-header button').click();
    await page.waitForTimeout(300);
    check(`${tag}: panel closes`, !(await page.locator('.ext-panel[data-ext-id="read-users"]').isVisible()));

    // Back unfolds to the list.
    await page.locator(".room-back").click();
    await page.waitForSelector(".list-pane");
    check(`${tag}: back to list`, await page.locator(".rail").isVisible());

    // Square + notes reachable.
    await page.evaluate(() => { location.hash = "#/squares"; });
    await page.waitForSelector(".list-pane");
    check(`${tag}: square list`, (await page.locator(".list-pane").innerText()).includes("オープンチャット"));
    await page.evaluate(() => { location.hash = "#/notes/group/c-group-dev"; });
    await page.waitForSelector(".notes-page", { timeout: 10000 });
    check(`${tag}: notes page`, true);
    await page.screenshot({ path: `${shotDir}/ext-mobile-${viewport.width}-notes.png` });

    // Settings sections reachable.
    await page.evaluate(() => { location.hash = "#/settings/extensions"; });
    await page.waitForSelector(".ext-page");
    check(`${tag}: settings extensions`, (await page.locator(".ext-page").innerText()).includes("同梱拡張"));

    check(`${tag}: no page errors`, errors.length === 0, errors.join(" | "));
  } finally {
    await browser.close();
  }
}

// ------------------------------------------------- legy-mock-proxy ------
// Same flow as qa-display.mjs: bookmarklet bundle injected on the mock's
// /sn error page, QR login against the mock, then extension install + send.
{
  const mockBase = process.env.LEGY_MOCK_URL ?? "http://127.0.0.1:8917";
  const reachable = await fetch(`${mockBase}/sn`).then(() => true).catch(() => false);
  if (!reachable) {
    console.log(`SKIP legy-mock section (${mockBase} unreachable)`);
  } else {
    const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
    const bundle = await readFile(new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url));
    const bundleServer = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "access-control-allow-origin": "*" });
      res.end(bundle);
    });
    await new Promise((r) => bundleServer.listen(0, "127.0.0.1", r));
    const bundleUrl = `http://127.0.0.1:${bundleServer.address().port}/linejs-app-${version}.js`;
    const { browser, page } = await launchQaBrowser({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    try {
      await page.goto(`${mockBase}/sn`);
      await page.evaluate((endpoint) => {
        localStorage.setItem("linejs-app:settings", JSON.stringify({
          launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
          legyEndpoint: "", device: "IOSIPAD",
          loginV3: "follow", obsMode: "disabled", obsProxyUrl: "", backendKind: "linejs",
        }));
      }, mockBase);
      await page.evaluate(async (url) => { await import(url); }, bundleUrl);
      await page.waitForSelector("text=QR", { timeout: 20000 });
      await page.locator("button", { hasText: "QRコードログイン" }).last().click();
      await page.waitForSelector(".rail", { timeout: 30000 });
      check("legy-mock: QR login via bookmarklet bundle", true);

      await installBundled(page, "Markdown有効化");
      await installBundled(page, "既読ユーザーの表示");
      check("legy-mock: extensions install", true);

      await page.evaluate(() => { location.hash = "#/chats"; });
      await page.waitForSelector(".chat-row", { timeout: 15000 });
      await page.locator(".chat-row").first().click();
      await page.waitForSelector(".talk-room", { timeout: 15000 });
      await page.locator(".composer-input").fill("**legy-mock** から送信");
      await page.getByRole("button", { name: "送信", exact: true }).click();
      await page.waitForSelector(".md-body strong", { timeout: 15000 });
      check("legy-mock: send + markdown via extension", true);
      await page.screenshot({ path: `${shotDir}/ext-legy-mock.png` });
      check("legy-mock: no page errors", errors.length === 0, errors.join(" | "));
    } finally {
      await browser.close();
      bundleServer.close();
    }
  }
}

server.close();
console.log(failures === 0 ? "ALL QA CHECKS PASSED" : `${failures} QA CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
