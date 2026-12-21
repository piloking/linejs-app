// LIFF liff:// self-relaunch QA: a LIFF app navigating to
// liff://app/<own liffId>?feature_token=<carried>&foo=bar&baz=qux
// (SquareMain-style restart) must be captured by the host overlay,
// re-issued, and redisplayed with every query param carried over:
// search keeps feature_token/foo/baz and the hash feature_token is
// the carried value. All token values here are mock dummies.
//
// Form under test: "web" (bookmarklet bundle on the mock origin).
// Web form cannot inject the extension bridge
// (registerContentScripts), so if capture lives in
// extension/liff-bridge.js it would never fire here. The mock LIFF
// page is same-origin with the host page, so this script injects
// the real bridge script directly into the iframe (same technique
// as the second half of qa-liff.mjs) to simulate the extension
// injection; host-side capture in Liff.tsx is then exercised for
// real. What stays unverified: registerContentScripts timing /
// DNR / real Chrome extension behaviour (see qa-liff.mjs header).
// If capture is not implemented, the click is a no-op unknown-
// scheme navigation and this script FAILs with diagnostics; it
// does not fake a pass.
//
// The location.assign variant (#liff-scheme-assign) is attempted
// after the link check and reported as PASS/WARN only: the
// required verification is the link, and whether assign can be
// captured at all depends on the host implementation mechanism.
//
// Usage: node scripts/qa-liff-scheme.mjs [legyMockBaseUrl]
// Requires: npm run build:bookmarklet, mock on 8917
// (cd ~/workspace/legy-mock-proxy && npm start).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const shotDir = "/tmp/linejs-app-qa";
mkdirSync(shotDir, { recursive: true });
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const bundlePath = new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url).pathname;
const bridgePath = new URL("../extension/liff-bridge.js", import.meta.url).pathname;
if (!existsSync(bundlePath)) {
  console.log(`FAIL bundle missing: ${bundlePath} (run npm run build:bookmarklet)`);
  process.exit(1);
}
try {
  const res = await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (e) {
  console.log(`FAIL mock unreachable at ${mockBase}: ${e} (cd ~/workspace/legy-mock-proxy && npm start)`);
  process.exit(1);
}

const LIFF_ID = "1656508316-k7jNojXm";
const CARRIED = "mock-carried-feature"; // dummy, matches mock page
const SCHEME_URL = `liff://app/${LIFF_ID}?feature_token=${CARRIED}&foo=bar&baz=qux`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/bundle.js" || url.pathname === "/liff-bridge.js") {
    res.writeHead(200, {
      "content-type": "text/javascript",
      "access-control-allow-origin": "*",
    });
    res.end(await readFile(url.pathname === "/bundle.js" ? bundlePath : bridgePath));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser({ proxy: "" });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const warn = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "WARN"} ${name}${detail ? ` (${detail})` : ""}`);
};

// Summarize an iframe URL without printing token values beyond the
// known mock dummies needed for the assertions.
const summarize = (src) => {
  try {
    const u = new URL(src);
    const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
    return `path=${u.pathname} search=${u.search} ` +
      `hashKeys=${[...hash.keys()].join(",")} ` +
      `hashFeature=${hash.get("feature_token") ?? "(none)"}`;
  } catch {
    return `unparsable src: ${String(src).slice(0, 120)}`;
  }
};
const carriedOk = (src) => {
  try {
    const u = new URL(src);
    const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
    return u.pathname.endsWith(`/liff-app/${LIFF_ID}`) &&
      u.searchParams.get("foo") === "bar" &&
      u.searchParams.get("baz") === "qux" &&
      u.searchParams.get("feature_token") === CARRIED &&
      hash.get("feature_token") === CARRIED &&
      Boolean(hash.get("access_token"));
  } catch {
    return false;
  }
};
const iframeSrc = async () =>
  page.locator(".liff-frame").getAttribute("src").catch(() => null);
const liffFrame = () =>
  page.frames().find((f) => f.url().includes("/liff-app/"));

// Inject the real bridge into the (same-origin) mock iframe,
// simulating the extension's registerContentScripts injection.
const injectBridge = async () => {
  const frame = liffFrame();
  if (!frame) return "no-frame";
  return frame.evaluate(async (bridgeUrl) => {
    if (window._liff?.__linejsAppBridge) return "already";
    const code = await (await fetch(bridgeUrl)).text();
    eval(code);
    return window._liff?.__linejsAppBridge ? "injected" : "failed";
  }, `${appBase}/liff-bridge.js`);
};

// After a liff:// navigation, wait for re-issue + redisplay.
// Implementations may redisplay automatically or pass through the
// confirm/ready phases again; click through those if they appear.
const waitRedisplay = async (timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const src = await iframeSrc();
    if (src && carriedOk(src)) return src;
    if ((await page.locator(".liff-overlay").count()) === 0) return null;
    for (const label of ["トークンを発行する", "表示する"]) {
      const btn = page.locator(".liff-overlay button", { hasText: label }).first();
      if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click().catch(() => {});
        break;
      }
    }
    await page.waitForTimeout(250);
  }
  return null;
};
const waitFrameProbe = async (timeoutMs = 15000) => {
  const frame = page.frameLocator(".liff-frame");
  await frame.locator("#profile").filter({ hasText: "モック 自分" })
    .waitFor({ timeout: timeoutMs });
  return frame;
};

try {
  // ---- Login -> talk -> line://app link -> web overlay -> display ----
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
  await page.waitForTimeout(800);
  await page.locator(`.msg-link[href="line://app/${LIFF_ID}"]`).click();
  await page.waitForSelector(".liff-overlay", { timeout: 10000 });
  await page.locator(".liff-overlay button", { hasText: "トークンを発行する" }).click();
  await page.locator(".liff-overlay button", { hasText: "表示する" })
    .waitFor({ timeout: 15000 });
  await page.locator(".liff-overlay button", { hasText: "表示する" }).click();
  await page.waitForSelector(".liff-frame", { timeout: 15000 });
  const frame = await waitFrameProbe();
  const initialSrc = await iframeSrc();
  check("web overlay displays mock LIFF iframe", Boolean(initialSrc),
    summarize(initialSrc ?? ""));
  check("initial iframe has no carried params yet",
    Boolean(initialSrc) && !carriedOk(initialSrc), summarize(initialSrc ?? ""));

  const href = await frame.locator("#liff-scheme-link").getAttribute("href");
  check("mock #liff-scheme-link href", href === SCHEME_URL, href ?? "(none)");
  check("mock #liff-scheme-assign exists",
    (await frame.locator("#liff-scheme-assign").count()) === 1);
  await page.screenshot({ path: `${shotDir}/42-liff-scheme-before.png` });

  // ---- liff:// link click -> capture -> re-issue -> redisplay ----
  const injected = await injectBridge();
  console.log(`bridge injection into iframe: ${injected} ` +
    "(web form has no registerContentScripts; simulating extension)");
  await liffFrame()?.evaluate(() => { window.__qaMarker = 1; });
  await frame.locator("#liff-scheme-link").click();
  const redisSrc = await waitRedisplay(20000);
  check("liff:// link captured, re-issued, redisplayed with carried params",
    Boolean(redisSrc),
    redisSrc ? summarize(redisSrc)
      : `no redisplay; overlay=${await page.locator(".liff-overlay").count()} ` +
        `iframe=${summarize((await iframeSrc()) ?? "(none)")}`);
  if (redisSrc) {
    const u = new URL(redisSrc);
    const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
    check("search carries foo/baz/feature_token",
      u.searchParams.get("foo") === "bar" &&
      u.searchParams.get("baz") === "qux" &&
      u.searchParams.get("feature_token") === CARRIED, u.search);
    check("hash feature_token is the carried value + access_token re-issued",
      hash.get("feature_token") === CARRIED && Boolean(hash.get("access_token")),
      `hashFeature=${hash.get("feature_token")}`);
    const frame2 = await waitFrameProbe();
    const status = await frame2.locator("#status").innerText();
    const href2 = await frame2.locator("#liff-scheme-link").getAttribute("href");
    const marker = await liffFrame()?.evaluate(() => window.__qaMarker ?? null)
      .catch(() => "unreadable");
    check("redisplayed page reloaded in-client (probe + marker gone)",
      status.includes("in-client") && href2 === SCHEME_URL && marker === null,
      `status=${status.slice(0, 60)} marker=${marker}`);
    await page.screenshot({ path: `${shotDir}/43-liff-scheme-after.png` });

    // ---- location.assign variant (informational) ----
    const injected2 = await injectBridge();
    console.log(`bridge re-injection after redisplay: ${injected2}`);
    // Diagnostic: Chrome marks Location.assign/href LegacyUnforgeable,
    // so the bridge hook may be impossible; print the descriptors so
    // a WARN below is attributable (hook forbidden vs host bug).
    const assignDesc = await liffFrame()?.evaluate(() => {
      const own = Object.getOwnPropertyDescriptor(window.location, "assign");
      const proto = Object.getOwnPropertyDescriptor(Location.prototype, "assign");
      const fmt = (d) => d
        ? `configurable=${d.configurable} writable=${d.writable} hasValue=${"value" in d}`
        : "(none)";
      return `location.assign own: ${fmt(own)}; prototype: ${fmt(proto)}`;
    }).catch((e) => `descriptor unreadable: ${e}`);
    console.log(assignDesc);
    await liffFrame()?.evaluate(() => { window.__qaMarker = 1; });
    await frame2.locator("#liff-scheme-assign").click().catch(() => {});
    let assignOk = false;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !assignOk) {
      const src = await iframeSrc();
      const m = await liffFrame()?.evaluate(() => window.__qaMarker ?? null)
        .catch(() => "unreadable");
      // Same URL as before, so a reload (marker gone) with the
      // carried params still present is the signal; the probe
      // check below distinguishes redisplay from an error page.
      if (src && carriedOk(src) && m === null) assignOk = true;
      else {
        for (const label of ["トークンを発行する", "表示する"]) {
          const btn = page.locator(".liff-overlay button", { hasText: label }).first();
          if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
            await btn.click().catch(() => {});
            break;
          }
        }
        await page.waitForTimeout(250);
      }
    }
    if (assignOk) {
      await waitFrameProbe().catch(() => { assignOk = false; });
    }
    warn("location.assign liff:// also captured + redisplayed", assignOk,
      assignOk ? summarize((await iframeSrc()) ?? "")
        : "not captured (link capture is the required path)");
  }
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
