// Web extension QA: an external page (own origin) loads
// lineextweb.js and lineext.init()s against the host page
// (host.html + linejs-web-host.js, another origin, ?backend=mock).
// Covers: login UI in the host iframe (mock starts logged out),
// approval dialog (caller origin / scopes shown), approve ->
// lineext.talk.listChats() + profile.me() succeed, toast shows in
// the host iframe, remembered grant skips the dialog on a second
// page, reject -> host iframe removed and init promise left
// unsettled, second init -> error, and every failure path
// (client-side invalid manifest, host-side invalid manifest, host
// load failure) leaves no iframe behind.
// Usage: npm run build:webhost && node scripts/qa-webext.mjs
// (needs web/lineextweb.js too; both are checked up front)
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const artifacts = [
  [join(repoRoot, "dist-webhost", "linejs-web-host.js"), "npm run build:webhost"],
  [join(repoRoot, "web", "lineextweb.js"), "web/lineextweb.js (client) が必要です"],
  [join(repoRoot, "site", "host.html"), "site/host.html が必要です"],
];
const missing = artifacts.filter(([path]) => !existsSync(path));
if (missing.length) {
  for (const [path, hint] of missing) console.error(`missing: ${path}\n  -> ${hint}`);
  console.error("ビルド済み成果物が無いため QA を終了します");
  process.exit(1);
}

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, timeout = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn().catch(() => false)) return true;
    await sleep(200);
  }
  return false;
};

// External test page: auto-inits on load, records the outcome on
// window.__qa for the driver to poll.
const testPage = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>qa-webext external</title></head>
<body>
<h1>external page</h1>
<script src="/lineextweb.js"></script>
<script>
const params = new URLSearchParams(location.search);
const hostUrl = params.get("host");
const manifest = {
  manifestVersion: 1,
  id: params.get("id") || "qa-webext",
  name: "QA Web拡張",
  version: "1.0.0",
  description: "qa-webext test extension",
  scopes: ["profile.read", "talk.read", "ui.toast"],
};
// badmanifest=client: unsupported scope, caught before embedding.
// badmanifest=host: id passes the client's shallow check but fails
// the host's strict validation.
if (params.get("badmanifest") === "client") manifest.scopes = ["ui.panel"];
if (params.get("badmanifest") === "host") manifest.id = "QA_Bad!";
const initOptions = { hostUrl };
if (params.get("timeout")) initOptions.timeoutMs = Number(params.get("timeout"));
window.__qa = { status: "pending" };
window.__qaCallSettles = async () => {
  // "pending" if an API call does not settle within 1.5s.
  return Promise.race([
    lineext.talk.listChats().then(() => "resolved", () => "rejected"),
    new Promise((r) => setTimeout(() => r("pending"), 1500)),
  ]);
};
window.__qaInitAgain = async () => {
  // Same manifest would return the same promise; a different one
  // must be rejected (one init per page / host load).
  try {
    await lineext.init({ ...manifest, id: manifest.id + "-again" }, { hostUrl });
    return "ok";
  } catch (e) {
    return "error: " + String((e && e.message) || e);
  }
};
(async () => {
  try {
    await lineext.init(manifest, initOptions);
    const chats = await lineext.talk.listChats();
    const profile = await lineext.profile.me();
    window.__qa = {
      status: "ok",
      chatCount: Array.isArray(chats) ? chats.length : -1,
      chatsJson: JSON.stringify(chats).slice(0, 500),
      profileName: (profile && (profile.displayName || profile.name)) || "",
    };
    if (params.get("toast") === "1") {
      try {
        await lineext.ui.toast("QA toast");
        window.__qa.toast = "ok";
      } catch (e) {
        window.__qa.toast = "error: " + String((e && e.message) || e);
      }
    }
  } catch (e) {
    window.__qa = { status: "error", error: String((e && e.message) || e) };
  }
})();
</script>
</body></html>`;

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
function serve(routes) {
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      const route = routes[path];
      if (!route) { res.writeHead(404).end("not found"); return; }
      const body = route.body ?? await readFile(route.file);
      const type = path.endsWith(".js") ? MIME[".js"] : MIME[".html"];
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(500).end("error");
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

// Host origin: host.html + bundle (+ client, as on Pages).
const host = await serve({
  "/host.html": { file: join(repoRoot, "site", "host.html") },
  "/linejs-web-host.js": { file: join(repoRoot, "dist-webhost", "linejs-web-host.js") },
  "/lineextweb.js": { file: join(repoRoot, "web", "lineextweb.js") },
});
// External origin: test page + client script.
const ext = await serve({
  "/": { body: testPage },
  "/index.html": { body: testPage },
  "/lineextweb.js": { file: join(repoRoot, "web", "lineextweb.js") },
});
const hostUrl = `${host.base}/host.html?backend=mock`;
const extUrl = (extra = "") =>
  `${ext.base}/?host=${encodeURIComponent(hostUrl)}${extra}`;
console.log(`host origin: ${host.base} / external origin: ${ext.base}`);

const { browser, context, page } = await launchQaBrowser({
  viewport: { width: 1280, height: 800 },
});
const errors = [];
const watch = (p) => {
  p.on("pageerror", (e) => {
    errors.push(String(e.stack ?? e));
    console.log("PAGEERROR", String(e.stack ?? e).slice(0, 300));
  });
  p.on("console", (m) => {
    if (m.type() === "error") console.log("CONSOLE", m.text().slice(0, 300));
  });
};
watch(page);

const qaState = (p) => p.evaluate(() => window.__qa).catch(() => null);
const hostFrame = async (p) => {
  let frame = null;
  await waitFor(async () => {
    frame = p.frames().find((f) => f.url().startsWith(host.base)) ?? null;
    return frame !== null;
  }, 15000);
  return frame;
};
// The client embeds the host iframe; find its element box on the
// external page (shown as overlay while host UI is visible).
const iframeBox = (p) => p.evaluate((hostBase) => {
  const el = [...document.querySelectorAll("iframe")]
    .find((f) => f.src.startsWith(hostBase)) ?? document.querySelector("iframe");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return { width: r.width, height: r.height, display: style.display, visibility: style.visibility };
}, host.base).catch(() => null);
const iframeShown = async (p) => {
  const box = await iframeBox(p);
  return Boolean(box && box.width > 0 && box.height > 0 &&
    box.display !== "none" && box.visibility !== "hidden");
};

/**
 * Drive one init flow: mock login (token tab) when the login UI
 * shows, then approve/reject when the approval dialog shows.
 * Returns { approvalText, sawLogin, sawApproval }.
 */
async function driveInit(p, { approve = true, remember = false } = {}) {
  const frame = await hostFrame(p);
  if (!frame) throw new Error("host iframe not found");
  let sawLogin = false;
  let sawApproval = false;
  let approvalText = "";
  let loginDone = false;
  let approvalDone = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const state = await qaState(p);
    if (state && state.status !== "pending") break;
    // Denial leaves init pending forever; once the reject click is
    // done there is nothing more to drive.
    if (approvalDone && !approve) break;
    if (!loginDone && (await frame.locator(".webext-login").count().catch(() => 0)) > 0) {
      sawLogin = true;
      await frame.getByRole("tab", { name: "トークン" }).click();
      await frame.locator("textarea").fill("mock-token");
      await frame.getByRole("button", { name: "ログイン", exact: true }).click();
      loginDone = true;
      continue;
    }
    if (!approvalDone && (await frame.locator(".webext-approval").count().catch(() => 0)) > 0) {
      sawApproval = true;
      approvalText = await frame.locator(".webext-approval").innerText();
      if (remember) {
        await frame.locator(".webext-approval input[type=checkbox]").check();
      }
      await frame.locator(".webext-approval")
        .getByRole("button", { name: approve ? "承認する" : "拒否", exact: true })
        .click();
      approvalDone = true;
      continue;
    }
    await sleep(250);
  }
  return { frame, sawLogin, sawApproval, approvalText };
}

try {
  // ---- approve flow (login + approval + API + toast) ----
  await page.goto(extUrl("&toast=1"));
  const first = await driveInit(page, { approve: true, remember: true });
  check("approve: login UI shown in host iframe (mock logged out)", first.sawLogin);
  check("approve: approval dialog shown", first.sawApproval);
  check("approve: dialog shows caller origin",
    first.approvalText.includes(ext.base), first.approvalText.split("\n")[0]);
  check("approve: dialog shows extension name and scopes",
    first.approvalText.includes("QA Web拡張") &&
    first.approvalText.includes("talk.read") &&
    first.approvalText.includes("profile.read"));
  check("approve: init resolved",
    await waitFor(async () => (await qaState(page))?.status === "ok", 15000),
    JSON.stringify(await qaState(page)).slice(0, 300));
  const qa1 = await qaState(page);
  check("approve: talk.listChats() returned chats",
    qa1?.chatCount > 0, `count=${qa1?.chatCount} ${qa1?.chatsJson ?? ""}`.slice(0, 300));
  check("approve: profile.me() returned profile",
    Boolean(qa1?.profileName), qa1?.profileName ?? "");
  check("toast: shown in host iframe",
    await waitFor(async () =>
      (await first.frame.locator("body").innerText()).includes("QA toast"), 8000));
  check("toast: host iframe visible while toast shown", await iframeShown(page));
  check("ui: host iframe hidden again after toast",
    await waitFor(async () => !(await iframeShown(page)), 10000));

  // Second init on the same page must error (host accepts one init).
  const again = await page.evaluate(() => window.__qaInitAgain());
  check("second init rejected", String(again).startsWith("error"), String(again).slice(0, 200));

  // ---- remembered grant: second page, login again (mock session
  // is per-iframe) but no approval dialog ----
  const page2 = await context.newPage();
  watch(page2);
  await page2.goto(extUrl());
  const second = await driveInit(page2, { approve: true });
  check("remembered grant: init resolved without approval dialog",
    (await qaState(page2))?.status === "ok" && !second.sawApproval,
    `sawApproval=${second.sawApproval} ${JSON.stringify(await qaState(page2)).slice(0, 200)}`);
  await page2.close();

  // ---- reject flow (fresh context: no remembered grant) ----
  const context2 = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page3 = await context2.newPage();
  watch(page3);
  await page3.goto(extUrl());
  const third = await driveInit(page3, { approve: false });
  check("reject: approval dialog shown", third.sawApproval);
  check("reject: host iframe removed after rejection",
    await waitFor(async () => (await iframeBox(page3)) === null, 8000));
  await sleep(2000);
  check("reject: init promise left unsettled (no rejection)",
    (await qaState(page3))?.status === "pending",
    JSON.stringify(await qaState(page3)).slice(0, 300));
  check("reject: API call after rejection never settles",
    (await page3.evaluate(() => window.__qaCallSettles())) === "pending");
  await context2.close();

  // ---- failure paths leave no iframe behind ----
  const failureCase = async (name, url) => {
    const p = await context.newPage();
    watch(p);
    await p.goto(url);
    const rejected = await waitFor(
      async () => (await qaState(p))?.status === "error", 15000);
    check(`${name}: init rejected`, rejected,
      JSON.stringify(await qaState(p)).slice(0, 300));
    check(`${name}: no iframe left behind`,
      await waitFor(async () => (await iframeBox(p)) === null, 8000));
    await p.close();
  };
  await failureCase("bad manifest (client)", extUrl("&badmanifest=client"));
  await failureCase("bad manifest (host)", extUrl("&badmanifest=host"));
  // Host URL 404s: the page loads but never announces ready, so the
  // ready timeout (capped by timeoutMs) fires and removes it.
  await failureCase("host load failure",
    `${ext.base}/?host=${encodeURIComponent(`${host.base}/no-such-host.html`)}&timeout=2000`);

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 400));
} finally {
  await browser.close().catch(() => {});
  host.server.close();
  ext.server.close();
}
console.log(failures === 0 ? "ALL PASS" : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
