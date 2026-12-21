// LIFF liff:// navigation QA (APK behaviour):
// - liff://app/<own liffId>?... from the displayed LIFF page is
//   ignored: no re-issue, no restart, the iframe (URL and
//   access_token included) stays exactly as it was. Checked for
//   both an anchor click (#liff-scheme-link) and location.assign
//   (#liff-scheme-assign).
// - liff://app/<different liffId>?feature_token=<carried>&foo=bar
//   &baz=qux (#liff-scheme-link-other) transitions: the view is
//   re-issued, the ready (endpoint/scopes) confirmation is shown
//   again, and after proceeding the other app is displayed with
//   every query parameter carried over: search keeps
//   feature_token/foo/baz and the hash feature_token is the
//   carried value. All token values here are mock dummies.
//
// Form under test: "web" (bookmarklet bundle on the mock origin).
// Web form cannot inject the extension bridge
// (registerContentScripts), so if capture lives in
// extension/liff-bridge.js it would never fire here. The mock LIFF
// page is same-origin with the host page, so this script injects
// the real bridge script directly into the iframe (same technique
// as the second half of qa-liff.mjs) to simulate the extension
// injection; host-side handling in Liff.tsx is then exercised for
// real. What stays unverified: registerContentScripts timing /
// DNR / real Chrome extension behaviour (see qa-liff.mjs header).
// If same-app navigation is not ignored yet (host fix not merged),
// the two ignore checks FAIL with diagnostics and the script still
// continues to the different-app check; it does not fake a pass.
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
const OTHER_LIFF_ID = "mock-other-liff";
const CARRIED = "mock-carried-feature"; // dummy, matches mock page
const SCHEME_URL = `liff://app/${LIFF_ID}?feature_token=${CARRIED}&foo=bar&baz=qux`;
const OTHER_SCHEME_URL =
  `liff://app/${OTHER_LIFF_ID}?feature_token=${CARRIED}&foo=bar&baz=qux`;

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
const hashParam = (src, name) => {
  try {
    return new URLSearchParams(new URL(src).hash.replace(/^#/, "")).get(name);
  } catch {
    return null;
  }
};
const carriedOk = (src, liffId) => {
  try {
    const u = new URL(src);
    const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
    return u.pathname.endsWith(`/liff-app/${liffId}`) &&
      u.searchParams.get("foo") === "bar" &&
      u.searchParams.get("baz") === "qux" &&
      u.searchParams.get("feature_token") === CARRIED &&
      hash.get("feature_token") === CARRIED &&
      Boolean(hash.get("access_token"));
  } catch {
    return false;
  }
};
// No auto-wait: during issuing/ready phases the iframe is
// unmounted, and a bare getAttribute would block for Playwright's
// default 30s timeout before returning null.
const iframeSrc = async () => {
  const frame = page.locator(".liff-frame");
  if ((await frame.count()) === 0) return null;
  return frame.getAttribute("src", { timeout: 2000 }).catch(() => null);
};
const liffFrame = () =>
  page.frames().find((f) => f.url().includes("/liff-app/"));
const getMarker = async () =>
  liffFrame()?.evaluate(() => window.__qaMarker ?? null)
    .catch(() => "unreadable") ?? "no-frame";
const setMarker = async () => {
  await liffFrame()?.evaluate(() => { window.__qaMarker = 1; });
};
const visibleOverlayButton = async (label) => {
  const btn = page.locator(".liff-overlay button", { hasText: label }).first();
  return (await btn.count()) > 0 &&
    (await btn.isVisible().catch(() => false)) ? btn : null;
};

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

const waitFrameProbe = async (timeoutMs = 15000) => {
  const frame = page.frameLocator(".liff-frame");
  await frame.locator("#profile").filter({ hasText: "モック 自分" })
    .waitFor({ timeout: timeoutMs });
  return frame;
};

// Same-app liff:// navigation must be ignored: watch for a while
// and report the first deviation (iframe src change/unmount,
// confirm/ready phase, page reload losing the marker). The mock
// issue endpoint answers immediately, so a re-issue/restart would
// show up well inside the window.
const observeIgnored = async (baselineSrc, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await page.locator(".liff-overlay").count()) === 0) {
      return { ok: false, deviation: "overlay closed" };
    }
    const src = await iframeSrc();
    if (src !== baselineSrc) {
      return {
        ok: false,
        deviation: `iframe src changed: ${summarize(src ?? "(none)")}`,
      };
    }
    for (const label of ["トークンを発行する", "表示する"]) {
      if (await visibleOverlayButton(label)) {
        return { ok: false, deviation: `confirm/ready phase shown (${label})` };
      }
    }
    const marker = await getMarker();
    if (marker !== 1) {
      return { ok: false, deviation: `page reloaded (marker=${marker})` };
    }
    await page.waitForTimeout(100);
  }
  return { ok: true, deviation: "" };
};

// After a deviation (host not yet ignoring same-app navigation),
// wait for the redisplay to settle so later checks can still run:
// click through confirm/ready phases if they appear and wait for
// the mock page probe. Returns the settled iframe src.
const settleRedisplay = async (timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const label of ["トークンを発行する", "表示する"]) {
      const btn = await visibleOverlayButton(label);
      if (btn) {
        await btn.click().catch(() => {});
        break;
      }
    }
    const src = await iframeSrc();
    if (src) {
      const probed = await waitFrameProbe(1000).then(() => true, () => false);
      if (probed) return src;
    }
    await page.waitForTimeout(250);
  }
  return null;
};

// Different-app liff:// navigation: wait for the ready
// confirmation, proceed through it, and wait for the other app to
// be displayed with the carried params.
const waitOtherRedisplay = async (timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs;
  let readySeen = false;
  while (Date.now() < deadline) {
    const src = await iframeSrc();
    if (src && carriedOk(src, OTHER_LIFF_ID)) return { src, readySeen };
    if ((await page.locator(".liff-overlay").count()) === 0) {
      return { src: null, readySeen };
    }
    const readyBtn = await visibleOverlayButton("表示する");
    if (readyBtn) {
      readySeen = true;
      await readyBtn.click().catch(() => {});
    } else {
      const issueBtn = await visibleOverlayButton("トークンを発行する");
      if (issueBtn) await issueBtn.click().catch(() => {});
    }
    await page.waitForTimeout(250);
  }
  return { src: null, readySeen };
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
    Boolean(initialSrc) && !carriedOk(initialSrc, LIFF_ID),
    summarize(initialSrc ?? ""));

  const href = await frame.locator("#liff-scheme-link").getAttribute("href");
  check("mock #liff-scheme-link href (same app)", href === SCHEME_URL,
    href ?? "(none)");
  const hrefOther =
    await frame.locator("#liff-scheme-link-other").getAttribute("href");
  check("mock #liff-scheme-link-other href (different app)",
    hrefOther === OTHER_SCHEME_URL, hrefOther ?? "(none)");
  check("mock #liff-scheme-assign exists",
    (await frame.locator("#liff-scheme-assign").count()) === 1);
  await page.screenshot({ path: `${shotDir}/42-liff-scheme-before.png` });

  const injected = await injectBridge();
  console.log(`bridge injection into iframe: ${injected} ` +
    "(web form has no registerContentScripts; simulating extension)");

  // ---- (1a) Same-app link click -> ignored, display maintained ----
  let baselineSrc = initialSrc;
  await setMarker();
  await frame.locator("#liff-scheme-link").click();
  const sameLink = await observeIgnored(baselineSrc);
  const afterSameLinkSrc = await iframeSrc();
  check("same-app liff:// link ignored (no re-issue, display maintained)",
    sameLink.ok && afterSameLinkSrc === baselineSrc &&
      hashParam(afterSameLinkSrc, "access_token") ===
        hashParam(baselineSrc, "access_token"),
    sameLink.ok
      ? `iframe URL + access_token unchanged: ${summarize(afterSameLinkSrc ?? "")}`
      : sameLink.deviation);
  if (!sameLink.ok) {
    // Host not yet on the new spec: let the restart settle and
    // re-inject so the remaining checks still exercise their paths.
    baselineSrc = await settleRedisplay();
    console.log(`settled after same-app restart: ${summarize(baselineSrc ?? "(none)")}; ` +
      `bridge re-injection: ${await injectBridge()}`);
  }

  // ---- (1b) Same-app location.assign -> also ignored ----
  // Diagnostic: Chrome marks Location.assign/href LegacyUnforgeable,
  // so capture relies on the bridge's Navigation API listener;
  // print the descriptors so a FAIL below is attributable (capture
  // impossible vs host not ignoring).
  const assignDesc = await liffFrame()?.evaluate(() => {
    const own = Object.getOwnPropertyDescriptor(window.location, "assign");
    const proto = Object.getOwnPropertyDescriptor(Location.prototype, "assign");
    const fmt = (d) => d
      ? `configurable=${d.configurable} writable=${d.writable} hasValue=${"value" in d}`
      : "(none)";
    return `location.assign own: ${fmt(own)}; prototype: ${fmt(proto)}`;
  }).catch((e) => `descriptor unreadable: ${e}`);
  console.log(assignDesc);
  baselineSrc = await iframeSrc();
  await setMarker();
  await page.frameLocator(".liff-frame")
    .locator("#liff-scheme-assign").click().catch(() => {});
  const sameAssign = await observeIgnored(baselineSrc);
  const afterSameAssignSrc = await iframeSrc();
  check("same-app location.assign liff:// ignored (no re-issue, display maintained)",
    sameAssign.ok && afterSameAssignSrc === baselineSrc &&
      hashParam(afterSameAssignSrc, "access_token") ===
        hashParam(baselineSrc, "access_token"),
    sameAssign.ok
      ? `iframe URL + access_token unchanged: ${summarize(afterSameAssignSrc ?? "")}`
      : sameAssign.deviation);
  if (!sameAssign.ok) {
    baselineSrc = await settleRedisplay();
    console.log(`settled after same-app assign restart: ${summarize(baselineSrc ?? "(none)")}; ` +
      `bridge re-injection: ${await injectBridge()}`);
  }

  // ---- (2) Different-app link click -> ready -> re-issue -> redisplay ----
  baselineSrc = await iframeSrc();
  const accessBeforeOther = hashParam(baselineSrc, "access_token");
  await setMarker();
  await page.frameLocator(".liff-frame")
    .locator("#liff-scheme-link-other").click();
  const { src: otherSrc, readySeen } = await waitOtherRedisplay();
  check("different-app liff:// goes through ready confirmation", readySeen,
    readySeen ? "表示する shown and clicked" : "no ready phase observed");
  check("different-app liff:// re-issued and redisplayed with carried params",
    Boolean(otherSrc),
    otherSrc ? summarize(otherSrc)
      : `no redisplay; overlay=${await page.locator(".liff-overlay").count()} ` +
        `iframe=${summarize((await iframeSrc()) ?? "(none)")}`);
  if (otherSrc) {
    const u = new URL(otherSrc);
    const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
    check("search carries foo/baz/feature_token",
      u.searchParams.get("foo") === "bar" &&
      u.searchParams.get("baz") === "qux" &&
      u.searchParams.get("feature_token") === CARRIED, u.search);
    check("hash feature_token is the carried value + access_token re-issued",
      hash.get("feature_token") === CARRIED &&
      Boolean(hash.get("access_token")) &&
      hash.get("access_token") !== accessBeforeOther,
      `hashFeature=${hash.get("feature_token")} accessTokenChanged=` +
        `${hash.get("access_token") !== accessBeforeOther}`);
    const frame2 = await waitFrameProbe();
    const status = await frame2.locator("#status").innerText();
    const href2 = await frame2.locator("#liff-scheme-link").getAttribute("href");
    const hrefOther2 =
      await frame2.locator("#liff-scheme-link-other").getAttribute("href");
    const marker = await getMarker();
    check("redisplayed other app loaded in-client (probe + marker gone)",
      status.includes("in-client") && href2 === OTHER_SCHEME_URL &&
        hrefOther2 === OTHER_SCHEME_URL && marker === null,
      `status=${status.slice(0, 60)} marker=${marker}`);
    await page.screenshot({ path: `${shotDir}/43-liff-scheme-after.png` });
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
