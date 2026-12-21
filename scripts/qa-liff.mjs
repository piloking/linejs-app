// LIFF QA: bookmarklet-form fallback dialog from a message link, plus
// the bridge script protocol against the mock LIFF test app page.
// Real extension injection (registerContentScripts/DNR) cannot run in
// headless-shell Chromium; that path is covered by tests/liff-ui.test.tsx
// with stubbed chrome.* APIs and stays unverified in real Chrome.
//
// Usage: node scripts/qa-liff.mjs [legyMockBaseUrl]
// Requires: npm run build:bookmarklet, mock on 8917.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const shotDir = "/tmp/linejs-app-qa";
mkdirSync(shotDir, { recursive: true });
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const bundlePath = new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url).pathname;
const bridgePath = new URL("../extension/liff-bridge.js", import.meta.url).pathname;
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

try {
  // ---- Bookmarklet form: LIFF link opens external-fallback dialog ----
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
  await page.waitForTimeout(800);
  await page.locator('.msg-link[href="line://app/1656508316-k7jNojXm"]').click();
  await page.waitForSelector(".liff-overlay", { timeout: 10000 });
  const overlayText = await page.locator(".liff-overlay").innerText();
  // On the mock origin (not line-apps.com) the form is "web":
  // confirm dialog offers issue + external-browser fallback.
  check("web LIFF confirm dialog", overlayText.includes("内蔵表示で開きます")
    && overlayText.includes("外部ブラウザで開く"), overlayText.slice(0, 120));
  await page.screenshot({ path: `${shotDir}/40-liff-bookmarklet.png` });
  await page.locator(".liff-overlay button", { hasText: "キャンセル" }).click();
  await page.waitForTimeout(500);
  check("overlay closes", (await page.locator(".liff-overlay").count()) === 0);

  // ---- Bridge protocol against the mock LIFF test app page ----
  await page.goto(
    `${mockBase}/liff-app/1656508316-k7jNojXm#access_token=mock-liff-access-1656508316-k7jNojXm` +
    `&feature_token=mock-liff-feature-token&context_token=mock-liff-context-token`,
  );
  await page.waitForFunction(
    () => document.getElementById("profile")?.textContent?.includes("モック 自分"),
    { timeout: 15000 },
  );
  check("mock LIFF page in-client + getProfile fetch", true);
  // Inject the real bridge script (extension uses registerContentScripts)
  // and act as the host parent: answer calls, approve send confirmation.
  await page.evaluate(async (bridgeUrl) => {
    window.__hostCalls = [];
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (!data || data.source !== "linejs-app-liff-bridge") return;
      window.__hostCalls.push(data);
      if (data.type === "call") {
        const error = data.apiName.startsWith("iap")
          ? { code: "NOT_SUPPORTED", message: "iap not supported" }
          : undefined;
        window.postMessage({
          source: "linejs-app-liff-host",
          type: "response",
          apiName: data.apiName,
          callbackId: data.callbackId,
          ...(error ? { error } : { data: {} }),
        }, "*");
      } else if (data.type === "confirm-send") {
        window.postMessage({
          source: "linejs-app-liff-host",
          type: "confirm-result",
          confirmId: data.confirmId,
          ok: true,
        }, "*");
      }
    });
    // App-language hand-off as liff-lang-<locale>.js would set it
    // (non-default locale, to prove the setting is what answers).
    window.__linejsAppLiffLang = "ko";
    const code = await (await fetch(bridgeUrl)).text();
    eval(code);
  }, `${appBase}/liff-bridge.js`);
  const features = await page.evaluate(() => window._liff?.features);
  check("bridge features exposed", Array.isArray(features) && features.includes("closeWindow"),
    JSON.stringify(features));

  // Bridge UA spoof (iPad + " Line/<version> LIFF") must also flip
  // UA-based detection in LIFF apps: poll's desktop check and the
  // LIFF SDK's getOS() equivalent.
  const ua = await page.evaluate(() => navigator.userAgent);
  check("bridge UA carries iPad + Line LIFF tokens",
    /\biPad\b/.test(ua) && / Line\/[\d.]+ LIFF\b/.test(ua), ua);
  const desktop = !/\b(ios|iphone|ipad|ipod|android)\b/i.test(ua);
  check("poll desktop detection is false for bridge UA", desktop === false,
    `desktop=${desktop}`);
  const liffOs = /iphone|ipad|ipod/.test(ua.toLowerCase()) ? "ios" : "web";
  check("LIFF getOS equivalent resolves to ios", liffOs === "ios", `os=${liffOs}`);

  // getAppLanguage on iOS is window.prompt("LIFF:GET_APP_LANGUAGE")
  // intercepted synchronously; it must return the handed-over locale
  // with no dialog (a real dialog would block/hang this evaluate).
  const appLang = await page.evaluate(() => window.prompt("LIFF:GET_APP_LANGUAGE"));
  check("GET_APP_LANGUAGE prompt answered with setting locale, no dialog",
    appLang === "ko", `lang=${appLang}`);
  const langGlobalGone = await page.evaluate(
    () => !("__linejsAppLiffLang" in window),
  );
  check("app-language hand-off global deleted by bridge", langGlobalGone);

  await page.locator("#btn-send").click();
  await page.waitForFunction(
    () => document.getElementById("result")?.textContent?.includes("sendMessages status=200"),
    { timeout: 15000 },
  );
  const hostCalls = await page.evaluate(() => window.__hostCalls.map((c) => c.type));
  check("sendMessages held for host confirmation", hostCalls.includes("confirm-send"),
    hostCalls.join(","));
  const state = await (await fetch(`${mockBase}/__mock__/state`)).json();
  check("share recorded on mock after approval", state.liffShares.length === 1);

  await page.locator("#btn-iap").click();
  await page.waitForFunction(
    () => document.getElementById("result")?.textContent?.includes("NOT_SUPPORTED"),
    { timeout: 15000 },
  );
  check("iap bridge error response", true);

  await page.locator("#btn-close").click();
  await page.waitForFunction(
    () => document.getElementById("result")?.textContent?.includes("closeWindow"),
    { timeout: 15000 },
  );
  check("closeWindow bridge response", true);
  await page.screenshot({ path: `${shotDir}/41-liff-mock-app.png` });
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
