// Headless-Chrome QA: 自分のQRコード card on the AddFriend screen
// (own user ticket via generateUserTicket). MockBackend only -- no
// real-server connection. Covers: card present, no auto-issue on
// display, explicit-button issuance -> QR image + https://line.me/ti/p/
// <mock-user-ticket-*> link + raw expiration/maxUseCount display,
// copy notice, and reissue changing the link.
// Not covered (real-server only): Ticket.id form / ti/p embedding,
// expirationTime unit, old-ticket invalidation on reissue.
// Usage: npm run build && node scripts/qa-my-qr.mjs
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(join(distDir, "index.html"))) {
  console.error("dist/index.html missing; run `npm run build` first");
  process.exit(2);
}
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};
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

const { browser, context, page } = await launchQaBrowser({ viewport: { width: 1280, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base }).catch(() => {});
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
try {
  await page.goto(`${base}/?backend=mock`);
  await page.getByRole("tab", { name: "トークン" }).click();
  await page.locator("textarea").fill("mock-token");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await page.waitForSelector(".rail", { timeout: 15000 });

  await page.evaluate(() => { location.hash = "#/addFriend"; });
  await page.waitForSelector(".my-qr-card", { timeout: 10000 });
  const card = page.locator(".my-qr-card");
  check("card title", (await card.locator(".add-card-title").textContent())?.includes("自分のQRコード") ?? false);
  check("no auto-issue on display (no link yet)",
    (await card.locator('input[aria-label="友だち追加リンク"]').count()) === 0);

  await card.getByRole("button", { name: "自分のQRコードを発行" }).click();
  const linkInput = card.locator('input[aria-label="友だち追加リンク"]');
  await linkInput.waitFor({ timeout: 10000 });
  const firstLink = await linkInput.inputValue();
  check("link form https://line.me/ti/p/mock-user-ticket-<seq>",
    /^https:\/\/line\.me\/ti\/p\/mock-user-ticket-\d+$/.test(firstLink), firstLink);
  await page.waitForFunction(() => {
    const img = document.querySelector(".my-qr-card img.qr-image");
    return img && img.src.startsWith("data:image");
  }, null, { timeout: 10000 });
  check("QR image rendered", true);
  const meta = await card.locator(".my-qr-meta").textContent();
  check("raw expiration/maxUseCount shown",
    !!meta && meta.includes("999999") && meta.includes("回数上限"), (meta ?? "").replace(/\s+/g, " ").trim());

  await card.getByRole("button", { name: "コピー", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector(".my-qr-card")?.textContent?.includes("コピーしました"),
    null, { timeout: 10000 },
  ).catch(() => {});
  check("copy notice", (await card.textContent())?.includes("コピーしました") ?? false);

  await card.getByRole("button", { name: "再発行", exact: true }).click();
  await page.waitForFunction((prev) => {
    const input = document.querySelector('.my-qr-card input[aria-label="友だち追加リンク"]');
    return input && input.value !== prev;
  }, firstLink, { timeout: 10000 });
  const secondLink = await linkInput.inputValue();
  check("reissue changes link",
    /^https:\/\/line\.me\/ti\/p\/mock-user-ticket-\d+$/.test(secondLink) && secondLink !== firstLink,
    `${firstLink} -> ${secondLink}`);
} finally {
  await browser.close();
  server.close();
}
check("no page errors", pageErrors.length === 0, pageErrors.join("; "));
console.log(failures ? `${failures} FAILURES` : "ALL PASS");
process.exit(failures ? 1 : 0);
