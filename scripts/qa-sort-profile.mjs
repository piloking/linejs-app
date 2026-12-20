// v0.8.7 QA: chat-list descending order (held last-message object),
// one-line latest-message previews, and profile -> talk button.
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
page.setDefaultTimeout(10000);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
async function section(name, fn) {
  console.log(`--- ${name} ---`);
  try { await fn(); } catch (e) {
    check(`${name}: completed`, false, String(e).split("\n")[0].slice(0, 240));
  }
}
async function gotoHash(hash, selector) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  if (selector) await page.waitForSelector(selector, { timeout: 10000 });
  await page.waitForTimeout(500);
}
const rowData = () => page.evaluate(() =>
  [...document.querySelectorAll(".chat-row")].map((r) => ({
    mid: r.getAttribute("data-mid"),
    time: r.querySelector("time.date")?.getAttribute("datetime") ?? "",
    pinned: Boolean(r.querySelector(".pin-mark")),
    preview: r.querySelector(".list-row-preview")?.textContent ?? null,
    previewStyle: (() => {
      const el = r.querySelector(".list-row-preview");
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        whiteSpace: cs.whiteSpace,
        overflow: cs.overflow,
        textOverflow: cs.textOverflow,
        height: el.getBoundingClientRect().height,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    })(),
    rowHeight: r.getBoundingClientRect().height,
  })),
);
const descending = (rows) => {
  const times = rows.filter((r) => !r.pinned && r.time).map((r) => Date.parse(r.time));
  return times.every((t, i) => i === 0 || times[i - 1] >= t);
};

try {
  await page.goto(`${appBase}/?backend=mock`);
  try {
    await page.locator(".chat-row").first().waitFor({ timeout: 4000 });
  } catch {
    await page.waitForSelector("text=トークン", { timeout: 15000 });
    await page.locator("button", { hasText: "トークン" }).first().click();
    await page.locator("textarea").first().fill("mock-token");
    await page.locator("button", { hasText: "ログイン" }).last().click();
    await page.waitForSelector(".chat-row", { timeout: 15000 });
  }
  await page.waitForTimeout(600);

  await section("talk list descending + preview", async () => {
    for (const label of ["未読順", "最終更新順", "未読のみ"]) {
      await page.locator(".sort-switch button", { hasText: label }).click();
      await page.waitForTimeout(400);
      const rows = await rowData();
      check(`${label}: rows present`, rows.length > 0, `${rows.length}`);
      if (label === "最終更新順") {
        check("最終更新順: newest first (pinned excepted)", descending(rows),
          rows.map((r) => `${r.mid}@${r.time}`).join(","));
      }
      if (label === "未読のみ") {
        const badges = await page.locator(".chat-row .badge").count();
        check("未読のみ: every row unread", badges === rows.length, `${badges}/${rows.length}`);
      }
      check(`${label}: preview spans`, rows.every((r) => r.preview !== null));
    }
    await page.locator(".sort-switch button", { hasText: "最終更新順" }).click();
    await page.waitForTimeout(400);
    const rows = await rowData();
    const st = rows[0].previewStyle;
    check("preview one-line style",
      st.whiteSpace === "nowrap" && st.overflow === "hidden" && st.textOverflow === "ellipsis",
      JSON.stringify(st));
    check("preview height is one line", st.height < 24, `${st.height}px`);
  });

  await section("long multiline preview stays one line", async () => {
    await gotoHash("#/chats/c-ken", ".composer-input");
    const long = `一行目\n二行目 ${"長いテキスト".repeat(40)}`;
    await page.locator(".composer-input").fill(long);
    await page.locator(".composer-input").press("Enter");
    await page.waitForTimeout(800);
    await gotoHash("#/chats", ".chat-row");
    const rows = await rowData();
    const ken = rows.find((r) => r.mid === "c-ken");
    check("sent chat preview updated", Boolean(ken?.preview?.includes("一行目")), ken?.preview?.slice(0, 40));
    check("multiline preview one line",
      ken.previewStyle.height < 24 && ken.previewStyle.scrollWidth > ken.previewStyle.clientWidth,
      JSON.stringify(ken.previewStyle));
    check("row height not grown", ken.rowHeight < 90, `${ken.rowHeight}px`);
  });

  await section("profile -> talk (friend / self)", async () => {
    await gotoHash("#/friends", ".friendlist-item");
    await page.locator('[data-mid="u-sho"] .button-friendlist-item').click();
    await page.waitForSelector(".profile-modal");
    const btn = page.locator(".profile-chat-button");
    check("friend profile has トーク button", (await btn.count()) === 1);
    await btn.click();
    await page.waitForTimeout(600);
    check("opens 1:1 room (new chat, not created yet)",
      (await page.evaluate(() => location.hash)).includes("u-sho"),
      await page.evaluate(() => location.hash));
    await gotoHash("#/friends", ".friendlist-item");
    await page.locator(".profile-row").click();
    await page.waitForSelector(".profile-modal");
    check("self profile has Keepメモ button",
      (await page.locator(".profile-chat-button").innerText()).includes("Keepメモ"));
    await page.locator(".profile-chat-button").click();
    await page.waitForTimeout(600);
    check("self opens Keepメモ room",
      (await page.evaluate(() => document.querySelector(".room-title")?.textContent ?? "")).includes("Keepメモ"));
  });

  await section("profile -> talk (group sender)", async () => {
    await gotoHash("#/chats/c-group-dev", ".msg-row");
    await page.locator('.msg-row[data-mid="u-ken"] .msg-avatar, .msg-row[data-mid="u-ken"] button').first().click();
    await page.waitForSelector(".profile-modal", { timeout: 5000 }).catch(() => {});
    const has = await page.locator(".profile-chat-button").count();
    check("sender profile has トーク button", has === 1);
    if (has) {
      await page.locator(".profile-chat-button").click();
      await page.waitForTimeout(600);
      check("sender opens 1:1 room",
        (await page.evaluate(() => location.hash)).includes("c-ken"),
        await page.evaluate(() => location.hash));
    }
  });

  await section("square lists descending + preview", async () => {
    await gotoHash("#/squares", ".chat-row");
    let rows = await rowData();
    check("square list newest first", descending(rows),
      rows.map((r) => `${r.mid}@${r.time}`).join(","));
    check("square preview spans", rows.every((r) => r.preview !== null));
    await page.locator('.chat-row[data-mid="s-hobby"]').click();
    await page.waitForTimeout(600);
    rows = await rowData();
    check("square chat list newest first", descending(rows),
      rows.map((r) => `${r.mid}@${r.time}`).join(","));
    check("square chat preview spans", rows.every((r) => r.preview !== null));
  });

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 240));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `FAILURES: ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
