// v0.9.9 QA: QR login auto-start on the login screen, no QR login
// button, cancel/switch aborts the read wait (mock request log shows
// the aborted checkQrCodeVerified and no further polling), expiry
// auto-reissue, manual approve completes login.
// Real backend path (linejs) against legy-mock-proxy QR control API.
// Usage: node scripts/qa-v099.mjs [mockPort]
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
const mockPost = (path, body) => fetch(`${mockBase}${path}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body ?? {}),
});
const qrState = async () => (await fetch(`${mockBase}/__mock__/qr-login`)).json();
const requests = async () =>
  (await (await fetch(`${mockBase}/__mock__/requests`)).json()).requests;
const checkRows = async () =>
  (await requests()).filter((r) => (r.method ?? r.rpc ?? r.name) === "checkQrCodeVerified");

await mockPost("/__mock__/reset");
// Manual approval, long interval so the wait stays pending.
await mockPost("/__mock__/qr-login", {
  mode: "manual", pinMode: "manual",
  longPollingMaxCount: 12, longPollingIntervalSec: 30,
});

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
    // Propagate client abort (QR wait cancellation) to the mock.
    res.on("close", () => { if (!res.writableEnded) upstream.destroy(); });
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
const waitFor = async (fn, timeout = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn()) return true;
    await sleep(200);
  }
  return false;
};
const bodyHas = (text) =>
  page.evaluate((t) => document.body.innerText.includes(t), text);
const btnLabels = () => page.evaluate(() =>
  [...document.querySelectorAll("button:not([role=tab])")]
    .map((b) => b.textContent.trim()));
const clickLabel = async (label) => {
  await page.evaluate((label) => {
    const btn = [...document.querySelectorAll("button")]
      .find((b) => b.textContent.trim() === label);
    if (!btn) throw new Error(`button not found: ${label}`);
    btn.click();
  }, label);
  await sleep(500);
};

try {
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

  // 1. QR shown automatically, no QR login button, wait pending.
  check("startup: QR image shown without button press",
    await waitFor(async () =>
      (await page.locator("img.qr-image").count()) > 0));
  const labels = await btnLabels();
  check("startup: no QR login button",
    !labels.some((l) => l.includes("QRコードログイン") && !l.includes("キャンセル")),
    labels.join("/"));
  check("startup: cancel button present",
    labels.some((l) => l.includes("キャンセル")), labels.join("/"));
  check("startup: checkQrCodeVerified pending in mock",
    await waitFor(async () => (await qrState()).pending.qr > 0));

  // 2. Explicit cancel aborts the wait; no further polling.
  await clickLabel("読み取り待ちをキャンセル");
  check("cancel: mock sees aborted check",
    await waitFor(async () =>
      (await checkRows()).some((r) => r.aborted || r.outcome === "aborted")));
  const countAfterCancel = (await qrState()).counts.checkQrCodeVerified;
  await sleep(2500);
  check("cancel: no further polling",
    (await qrState()).counts.checkQrCodeVerified === countAfterCancel,
    `${countAfterCancel} -> ${(await qrState()).counts.checkQrCodeVerified}`);
  check("cancel: reissue button shown",
    (await btnLabels()).some((l) => l.includes("再発行")));

  // 3. Reissue, then switch to email tab: wait aborted again.
  await clickLabel("QRコードを再発行");
  check("reissue: QR shown again",
    await waitFor(async () => (await page.locator("img.qr-image").count()) > 0));
  check("reissue: wait pending again",
    await waitFor(async () => (await qrState()).pending.qr > 0));
  const abortedBefore = (await qrState()).counts.aborted;
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll("[role=tab]")]
      .find((b) => b.textContent.includes("メール"));
    tab?.click();
  });
  await sleep(500);
  check("tab switch: email form shown", await bodyHas("メールアドレス"));
  check("tab switch: QR wait aborted",
    await waitFor(async () => (await qrState()).counts.aborted > abortedBefore));
  const countAfterSwitch = (await qrState()).counts.checkQrCodeVerified;
  await sleep(2000);
  check("tab switch: no further QR polling",
    (await qrState()).counts.checkQrCodeVerified === countAfterSwitch);

  // 4. Back to QR tab: reissued. Expiry mode -> auto reissue.
  await mockPost("/__mock__/qr-login", {
    mode: "expired", longPollingMaxCount: 2, longPollingIntervalSec: 1,
  });
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll("[role=tab]")]
      .find((b) => b.textContent.includes("QR"));
    tab?.click();
  });
  check("expiry: auto-reissue notice shown",
    await waitFor(() => bodyHas("有効期限が切れたため"), 30000));
  check("expiry: new QR issued (createSession again)",
    (await requests()).filter((r) =>
      (r.method ?? r.rpc ?? r.name) === "createSession").length >= 3);

  // 5. Approve manually: login completes.
  await mockPost("/__mock__/qr-login", {
    mode: "manual", pinMode: "manual",
    longPollingMaxCount: 12, longPollingIntervalSec: 30,
  });
  // Current attempt may be in expiry backoff; cancel + reissue to get a
  // fresh manual wait, then approve QR and PIN.
  if ((await btnLabels()).some((l) => l.includes("キャンセル"))) {
    await clickLabel("読み取り待ちをキャンセル");
  }
  if ((await btnLabels()).some((l) => l.includes("再発行"))) {
    await clickLabel("QRコードを再発行");
  }
  check("approve: wait pending",
    await waitFor(async () => (await qrState()).pending.qr > 0));
  await mockPost("/__mock__/qr-login/approve", { target: "qr" });
  check("approve: PIN shown or login done",
    await waitFor(async () =>
      (await bodyHas("PINコード")) ||
      (await page.locator(".chat-row").count()) > 0));
  await mockPost("/__mock__/qr-login/approve", { target: "pin" });
  check("approve: login completes (chat list)",
    await waitFor(async () =>
      (await page.locator(".chat-row").count()) > 0, 30000));

  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
