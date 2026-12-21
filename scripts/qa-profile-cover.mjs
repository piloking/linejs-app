// Profile / group cover (背景画像) QA: ProfileModal background and
// GroupCoverOverlay background switch to the seed cover images
// fetched on open (MockBackend getUserCover / getGroupCover), and
// users/groups without a cover keep the previous display (icon
// backdrop / gradient, no has-cover class).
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
const coverState = (selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return {
    present: Boolean(el),
    hasCover: el?.classList.contains("has-cover") ?? false,
    backgroundImage: el ? getComputedStyle(el).backgroundImage : "",
  };
}, selector);
async function waitCover(selector, marker) {
  await page.waitForFunction(
    ({ sel, mark }) => {
      const el = document.querySelector(sel);
      return el?.classList.contains("has-cover")
        && getComputedStyle(el).backgroundImage.includes(mark);
    },
    { sel: selector, mark: marker },
    { timeout: 10000 },
  );
}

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

  await section("profile cover (seeded user)", async () => {
    await gotoHash("#/friends", ".friendlist-item");
    await page.locator('[data-mid="u-aoi"] .button-friendlist-item').click();
    await page.waitForSelector(".profile-modal");
    await waitCover(".profile-background", "mock-user-cover");
    const st = await coverState(".profile-background");
    check("profile background is the seed cover", st.hasCover
      && st.backgroundImage.includes("mock-user-cover"),
      st.backgroundImage.slice(0, 120));
    await page.locator(".profile-close").click();
    await page.waitForTimeout(400);
    check("profile modal closed",
      (await page.locator(".profile-modal").count()) === 0);
  });

  await section("profile without cover keeps previous display", async () => {
    await page.locator('[data-mid="u-ken"] .button-friendlist-item').click();
    await page.waitForSelector(".profile-modal");
    await page.waitForTimeout(800);
    const st = await coverState(".profile-background");
    check("no cover class / no seed image", st.present && !st.hasCover
      && !st.backgroundImage.includes("mock-"),
      st.backgroundImage.slice(0, 120));
    await page.locator(".profile-close").click();
    await page.waitForTimeout(400);
  });

  await section("group cover (seeded group)", async () => {
    await gotoHash("#/chats/c-group-dev", ".room-name-button");
    await page.locator(".room-name-button").click();
    await page.waitForSelector(".group-cover");
    await waitCover(".group-cover", "mock-group-cover");
    const st = await coverState(".group-cover");
    check("group background is the seed cover", st.hasCover
      && st.backgroundImage.includes("mock-group-cover"),
      st.backgroundImage.slice(0, 120));
    await page.locator('.group-cover button[aria-label="閉じる"]').click();
    await page.waitForTimeout(400);
    check("group cover closed",
      (await page.locator(".group-cover").count()) === 0);
  });

  await section("group without cover keeps gradient", async () => {
    await gotoHash("#/chats/c-group-family", ".room-name-button");
    await page.locator(".room-name-button").click();
    await page.waitForSelector(".group-cover");
    await page.waitForTimeout(800);
    const st = await coverState(".group-cover");
    check("no cover class / gradient background", st.present && !st.hasCover
      && st.backgroundImage.includes("linear-gradient")
      && !st.backgroundImage.includes("mock-"),
      st.backgroundImage.slice(0, 120));
    await page.locator('.group-cover button[aria-label="閉じる"]').click();
    await page.waitForTimeout(400);
  });

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 240));
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `FAILURES: ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
