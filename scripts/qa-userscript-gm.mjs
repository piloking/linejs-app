// Userscript GM-bridge QA (fetch router, USERSCRIPT-DISTRIBUTION.md §9).
//
// The bookmarklet bundle is loaded on legy-mock-proxy's /sn page (the
// userscript launch page equivalent) after installing a mock GM bridge
// exactly as the loader contract specifies:
//   window.__linejsGmFetch = (details) => GM_xmlhttpRequest(details)
//   window.__linejsGmInfo  = { scriptHandler: "Tampermonkey" | ... }
// The mock bridge records every details object and emulates the GM
// background fetch with a page fetch; cross-origin destinations are
// Playwright-route fulfilled (no real server is ever contacted):
//   piloking.github.io     builtin theme (404; GM routing is the point)
//   obs-proxy.qa.example   OBS user-proxy target, forwarded to the mock
//   dl.shop.line.naver.jp  theme STORE http (icon checks + theme.zip)
//   w.line.me              noliff poll target (token header echo)
// Anything else external is aborted and recorded as a failure.
//
// Phases:
//  A Tampermonkey + linejs backend: bridge globals deleted after load,
//    obsMode disabled->direct migration, same-origin RPC/PUSH stay
//    native (no GM calls to the mock origin, push inject renders),
//    builtin theme cross-origin goes GM, OBS direct upload works.
//  B Tampermonkey + OBS proxy cross-origin: upload goes GM with an
//    indeterminate progress bar; cancel aborts the GM request; retry
//    succeeds through GM.
//  C Tampermonkey + mock backend: theme STORE http install via
//    network.fetch->GM, network.fetch error shape (TypeError),
//    noliff token (requestToken) + network.fetch redirect:"error"
//    passed to GM.
//  D Violentmonkey: credential network.fetch fails closed before GM.
//
// Usage: npm run build:bookmarklet && node scripts/qa-userscript-gm.mjs [legyMockBaseUrl]
// Requires legy-mock-proxy mock on 8917 (or the given base URL).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const mockBase = process.argv[2] ?? "http://127.0.0.1:8917";
const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const bundlePath = fileURLToPath(
  new URL(`../dist-bookmarklet/linejs-app-${version}.js`, import.meta.url),
);
if (!existsSync(bundlePath)) {
  console.error(`missing ${bundlePath} -> npm run build:bookmarklet`);
  process.exit(1);
}
const zipPath = fileURLToPath(new URL(
  "../../line-apk-census/theme-download/Theme-aea628c8-7a94-43f3-ae46-61d202cf3c54-61-ANDROID.zip",
  import.meta.url,
));
const zipBytes = existsSync(zipPath) ? await readFile(zipPath) : null;

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Mock must be up; this QA never talks to a real LINE server.
try {
  // /sn is the legy error page (HTTP 400 by design); probe state instead.
  const res = await fetch(`${mockBase}/__mock__/state`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (e) {
  console.error(`legy-mock-proxy not reachable at ${mockBase}: ${e.message}`);
  console.error("start it first: (cd ../legy-mock-proxy && npm start)");
  process.exit(1);
}
await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });

// Local server for the bundle only (loader equivalent).
const bundleBytes = await readFile(bundlePath);
const server = createServer((req, res) => {
  if (new URL(req.url, "http://127.0.0.1").pathname === "/bundle.js") {
    res.writeHead(200, {
      "content-type": "text/javascript",
      "access-control-allow-origin": "*",
    });
    res.end(bundleBytes);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;

const { browser, page } = await launchQaBrowser({
  proxy: "",
  args: ["--no-sandbox"],
  viewport: { width: 1280, height: 900 },
});
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

const CORS = { "access-control-allow-origin": "*" };
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

// Catch-all first (specific routes registered later win): external
// traffic that is not explicitly faked below must not leave the box.
const externalAttempts = [];
await page.route("**/*", async (route) => {
  const url = route.request().url();
  if (url.startsWith(mockBase) || url.startsWith(appBase) ||
    url.startsWith("blob:") || url.startsWith("data:")) {
    await route.continue();
    return;
  }
  if (route.request().resourceType() === "image") {
    // <img> display loads are out of router scope; serve a pixel.
    await route.fulfill({ status: 200, contentType: "image/png", body: PNG_1PX });
    return;
  }
  externalAttempts.push(`${route.request().method()} ${url}`);
  await route.abort("blockedbyclient");
});

// Builtin theme cache on github.io: 404 is fine (CSS fallback), the GM
// routing of the cross-origin fetch is what is being verified.
await page.route("https://piloking.github.io/**", async (route) => {
  await route.fulfill({ status: 404, headers: CORS, body: "not found" });
});

// Media-cache background saves (DTO profile/chat images) via GM.
await page.route("https://profile.line-scdn.net/**", async (route) => {
  await route.fulfill({
    status: 200,
    headers: { ...CORS, "content-type": "image/png" },
    body: PNG_1PX,
  });
});

// OBS user-proxy target: forward to the mock's /r/* from Node, with an
// optional delay so cancel/indeterminate progress can be observed.
let obsProxyDelayMs = 0;
const obsProxyRequests = [];
await page.route("https://obs-proxy.qa.example/**", async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  obsProxyRequests.push(`${req.method()} ${url.pathname}`);
  if (req.method() === "OPTIONS") {
    await route.fulfill({
      status: 204,
      headers: {
        ...CORS,
        "access-control-allow-methods": "GET,POST,PUT,DELETE,HEAD,OPTIONS",
        "access-control-allow-headers": "*",
      },
    });
    return;
  }
  if (obsProxyDelayMs) await sleep(obsProxyDelayMs);
  const headers = { ...req.headers() };
  delete headers.host;
  delete headers.origin;
  delete headers.referer;
  delete headers["content-length"];
  try {
    const upstream = await fetch(`${mockBase}${url.pathname}${url.search}`, {
      method: req.method(),
      headers,
      body: ["GET", "HEAD"].includes(req.method())
        ? undefined
        : req.postDataBuffer() ?? undefined,
    });
    await route.fulfill({
      status: upstream.status,
      headers: { ...CORS, "content-type": upstream.headers.get("content-type") ?? "application/octet-stream" },
      body: Buffer.from(await upstream.arrayBuffer()),
    });
  } catch {
    await route.abort("failed").catch(() => {});
  }
});

// Theme STORE http target (versions 1..3 exist, like qa-theme-store).
const shopRequests = [];
await page.route("http://dl.shop.line.naver.jp/**", async (route) => {
  const url = new URL(route.request().url());
  shopRequests.push(`${route.request().method()} ${url.pathname}`);
  if (url.pathname.includes("qa-error")) {
    await route.abort("failed");
    return;
  }
  const m = url.pathname.match(/\/(\d+)\/ANDROID\/(icon_86x123\.png|theme\.zip)$/);
  const v = m ? Number(m[1]) : 0;
  if (!m || v < 1 || v > 3 || (m[2] === "theme.zip" && !zipBytes)) {
    await route.fulfill({ status: 404, headers: CORS, body: "not found" });
  } else if (m[2] === "theme.zip") {
    await route.fulfill({
      status: 200,
      headers: { ...CORS, "content-type": "application/zip" },
      body: zipBytes,
    });
  } else {
    await route.fulfill({
      status: 200,
      headers: { ...CORS, "content-type": "image/png" },
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    });
  }
});

// noliff poll target: echoes the token header the extension attached.
await page.route("https://w.line.me/**", async (route) => {
  const req = route.request();
  if (req.method() === "OPTIONS") {
    await route.fulfill({
      status: 204,
      headers: {
        ...CORS,
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "*",
      },
    });
    return;
  }
  await route.fulfill({
    status: 200,
    headers: { ...CORS, "content-type": "application/json" },
    body: JSON.stringify({ ok: true, echo: req.headers()["x-liff-token"] ?? "" }),
  });
});

/** Install the mock GM bridge + settings on /sn, then load the bundle. */
async function launchOnSn({ scriptHandler, settings }) {
  await page.goto(`${mockBase}/sn`);
  await page.evaluate(({ handler, settings: s, endpoint }) => {
    window.__gmCalls = [];
    window.__gmAborts = 0;
    window.__linejsGmFetch = (details) => {
      window.__gmCalls.push({
        method: details.method,
        url: details.url,
        headers: details.headers,
        anonymous: details.anonymous,
        responseType: details.responseType,
        redirect: details.redirect ?? null,
        dataSize: details.data?.size ?? null,
      });
      const controller = new AbortController();
      let aborted = false;
      (async () => {
        try {
          const res = await fetch(details.url, {
            method: details.method,
            headers: details.headers,
            body: details.data,
            credentials: "omit",
            redirect: details.redirect ?? "follow",
            signal: controller.signal,
          });
          const buf = await res.arrayBuffer();
          if (aborted) return;
          details.onload({
            status: res.status,
            statusText: res.statusText,
            responseHeaders: [...res.headers.entries()]
              .map(([k, v]) => `${k}: ${v}`).join("\r\n"),
            finalUrl: res.url,
            response: buf,
          });
        } catch (e) {
          if (aborted) details.onabort({ status: 0 });
          else details.onerror({ status: 0, error: String(e) });
        }
      })();
      return {
        abort() {
          aborted = true;
          window.__gmAborts++;
          controller.abort();
        },
      };
    };
    window.__linejsGmInfo = { scriptHandler: handler };
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host,
      endpoint,
      legyMode: "never",
      legyEndpoint: "",
      device: "IOSIPAD",
      loginV3: "follow",
      obsProxyUrl: "",
      ...s,
    }));
  }, { handler: scriptHandler, settings, endpoint: mockBase });
  await page.evaluate(async (url) => { await import(url); }, `${appBase}/bundle.js`);
}

const gmCalls = () => page.evaluate(() => window.__gmCalls ?? []);
const bridgeGlobalsGone = () => page.evaluate(() =>
  window.__linejsGmFetch === undefined && window.__linejsGmInfo === undefined);

async function loginLinejs() {
  try {
    await page.waitForSelector(".chat-row", { timeout: 8000 });
    return;
  } catch { /* QR login below */ }
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
}

async function loginMock() {
  try {
    await page.waitForSelector(".rail", { timeout: 8000 });
    return;
  } catch { /* token login below */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

const imageFile = {
  name: "qa-gm.png",
  mimeType: "image/png",
  buffer: PNG_1PX,
};

try {
  // ---- Phase A: Tampermonkey, linejs backend, OBS direct migration --
  await launchOnSn({
    scriptHandler: "Tampermonkey",
    settings: { obsMode: "disabled", backendKind: "linejs" },
  });
  check("A bridge globals deleted after bundle load", await bridgeGlobalsGone());
  await loginLinejs();
  await page.waitForTimeout(1500);
  const storedObsMode = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("linejs-app:settings") ?? "{}").obsMode);
  check("A obsMode disabled->direct migration in GM form",
    storedObsMode === "direct", `stored=${storedObsMode}`);
  let calls = await gmCalls();
  check("A builtin theme cross-origin via GM",
    calls.some((c) => c.url.startsWith("https://piloking.github.io/") &&
      c.anonymous === true && c.responseType === "arraybuffer"),
    calls.map((c) => c.url).join(" | "));
  check("A same-origin RPC not sent via GM",
    !calls.some((c) => c.url.startsWith(mockBase)),
    calls.map((c) => c.url).join(" | "));

  // PUSH same-origin native: inject and see it render live.
  await page.locator(".chat-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await fetch(`${mockBase}/__mock__/inject-message`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "push注入GM QA" }),
  });
  await page.waitForFunction(
    () => document.querySelector(".room-scroll")?.textContent?.includes("push注入GM QA"),
    { timeout: 15000 },
  ).catch(() => {});
  check("A PUSH inject rendered (same-origin streaming intact)",
    (await page.locator(".room-scroll").innerText()).includes("push注入GM QA"));

  // OBS direct upload (rewritten onto the mock origin, same-origin).
  await page.locator(".file-input-hidden").setInputFiles(imageFile);
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForFunction(
    () => !document.querySelector(".upload-list"), { timeout: 20000 });
  check("A OBS direct upload completed", true);
  calls = await gmCalls();
  check("A OBS direct (same-origin mock rewrite) not via GM",
    !calls.some((c) => c.url.includes("/r/talk/")),
    calls.map((c) => c.url).join(" | "));

  // Settings UI: direct selectable in GM form.
  await page.evaluate(() => { location.hash = "#/settings/connection"; });
  await page.waitForTimeout(1000);
  const directState = await page.evaluate(() => {
    const select = [...document.querySelectorAll("select")].find((s) =>
      [...s.options].some((o) => o.value === "direct"));
    const option = select?.querySelector('option[value="direct"]');
    return { disabled: option?.disabled ?? null, value: select?.value ?? null };
  });
  check("A settings direct enabled + selected",
    directState.disabled === false && directState.value === "direct",
    JSON.stringify(directState));

  // ---- Phase B: OBS proxy cross-origin via GM, cancel + retry -------
  await launchOnSn({
    scriptHandler: "Tampermonkey",
    settings: {
      obsMode: "proxy",
      obsProxyUrl: "https://obs-proxy.qa.example",
      backendKind: "linejs",
    },
  });
  check("B bridge globals deleted after bundle load", await bridgeGlobalsGone());
  await loginLinejs();
  await page.locator(".chat-row", { hasText: "佐藤 花" }).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });

  obsProxyDelayMs = 4000;
  await page.locator(".file-input-hidden").setInputFiles(imageFile);
  await page.waitForSelector(".upload-list", { timeout: 10000 });
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForSelector(".upload-progress", { timeout: 10000 });
  await page.waitForTimeout(600);
  const progress = await page.evaluate(() => {
    const bar = document.querySelector(".upload-progress-bar");
    return {
      hasValue: bar?.hasAttribute("value") ?? null,
      label: document.querySelector(".upload-progress-label")?.textContent ?? "",
    };
  });
  check("B GM upload progress is indeterminate",
    progress.hasValue === false && !progress.label.includes("%"),
    JSON.stringify(progress));
  await page.locator("button.button-cancel").first().click();
  await page.waitForTimeout(1000);
  const gmAborts = await page.evaluate(() => window.__gmAborts ?? 0);
  check("B cancel aborts the GM request", gmAborts >= 1, `aborts=${gmAborts}`);
  const cancelShown = (await page.locator("body").innerText())
    .includes("送信をキャンセルしました");
  check("B cancel surfaces as AbortError UI state", cancelShown);

  obsProxyDelayMs = 0;
  await page.locator("button", { hasText: "送信（1件）" }).click();
  await page.waitForFunction(
    () => !document.querySelector(".upload-list"), { timeout: 20000 });
  calls = await gmCalls();
  const obsGm = calls.filter((c) => c.url.startsWith("https://obs-proxy.qa.example/r/"));
  check("B OBS cross-origin upload via GM",
    obsGm.length >= 1 && obsGm.every((c) => c.anonymous === true) &&
      obsGm.some((c) => (c.dataSize ?? 0) > 0),
    JSON.stringify(obsGm.map((c) => `${c.method} ${c.url} data=${c.dataSize}`)));
  check("B GM headers carry no forbidden names",
    obsGm.every((c) => !Object.keys(c.headers).some((h) =>
      ["host", "origin", "cookie", "user-agent"].includes(h.toLowerCase()))),
    JSON.stringify(obsGm.map((c) => Object.keys(c.headers))));
  check("B OBS proxy route actually received the upload",
    obsProxyRequests.some((r) => r.startsWith("POST /r/")),
    obsProxyRequests.join(" | "));

  // ---- Phase C: mock backend, theme STORE http + noliff token (TM) ---
  await launchOnSn({
    scriptHandler: "Tampermonkey",
    settings: { obsMode: "direct", backendKind: "mock" },
  });
  await loginMock();
  await page.evaluate(() => { location.hash = "#/settings/extensions"; });
  await page.waitForSelector(".ext-page", { timeout: 15000 });

  async function installBundled(name) {
    const installed = await page.evaluate((n) =>
      window.__lineextHost?.records().some((r) => r.manifest.name === n), name);
    if (installed) return;
    const section = page.locator("details.ext-section", {
      has: page.locator("summary", { hasText: "同梱拡張" }),
    });
    const row = section.locator(".ext-row", { hasText: name }).first();
    await row.locator("button", { hasText: "インストール" }).first().click();
    await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
    await page.locator("button", { hasText: "承認してインストール" }).click();
    await page.waitForFunction(
      (n) => window.__lineextHost?.records().some((r) => r.manifest.name === n),
      name, { timeout: 10000 });
    await sleep(500);
  }

  await installBundled("着せ替え（ローカルテーマ）");
  if (zipBytes) {
    const installed = page.locator(".ext-installed", {
      hasText: "着せ替え（ローカルテーマ）",
    }).first();
    await installed.locator("button", { hasText: "パネルを開く" }).first().click();
    const frame = page.frameLocator('.ext-panel[data-ext-id="theme"] iframe');
    await frame.locator("#store-url").waitFor({ timeout: 10000 });
    await frame.locator("#store-url").fill(
      "https://store.line.me/themeshop/product/aea628c8-7a94-43f3-ae46-61d202cf3c54/ja");
    // The settings page overlays the panel in the bookmarklet root;
    // dispatch the click directly in the guest document.
    await frame.locator("#store-install").evaluate((el) => el.click());
    // Applied into the extension-theme store; the display mode stays
    // light (standard) in this form, so assert the panel status.
    await frame.locator("#store-status").filter({ hasText: "適用しました" })
      .waitFor({ timeout: 30000 }).catch(async (e) => {
        const status = await frame.locator("#store-status").innerText()
          .catch(() => "(no status)");
        console.log("theme store status:", status);
        console.log("shop requests:", shopRequests.join(" | "));
        console.log("gm dl.shop calls:", (await gmCalls())
          .filter((c) => c.url.includes("dl.shop")).map((c) => c.url).join(" | "));
        throw e;
      });
    check("C theme STORE http install applied", true);
    calls = await gmCalls();
    check("C theme STORE http fetched via GM (network.fetch)",
      calls.some((c) => c.url.startsWith("http://dl.shop.line.naver.jp/") &&
        c.url.endsWith("/3/ANDROID/theme.zip")),
      calls.filter((c) => c.url.includes("dl.shop")).map((c) => c.url).join(" | "));
    check("C shop route saw icon checks + zip",
      shopRequests.some((r) => r.includes("icon_86x123.png")) &&
        shopRequests.some((r) => r.endsWith("/3/ANDROID/theme.zip")),
      shopRequests.join(" | "));
  } else {
    check("C theme STORE http install applied", false, "theme zip fixture missing");
  }

  // network.fetch error shape: GM onerror -> TypeError at the caller.
  const netError = await page.evaluate(async () => {
    try {
      await window.__lineextHost.callApi("theme", "network.fetch", {
        url: "http://dl.shop.line.naver.jp/qa-error",
      });
      return null;
    } catch (e) {
      return { name: e?.name ?? "", message: String(e?.message ?? e) };
    }
  });
  check("C network.fetch GM error is TypeError-shaped",
    netError?.name === "TypeError" && /Failed to fetch/.test(netError.message),
    JSON.stringify(netError));

  // noliff under Tampermonkey: requestToken hands the token to the
  // extension, which attaches it via network.fetch redirect:"error".
  await installBundled("noliff");
  const tokenCall = page.evaluate(async () => {
    try {
      const result = await window.__lineextHost.callApi("noliff", "liff.requestToken", {
        liffId: "1477715170-Pl2JnXpR",
        scopes: ["profile", "openid"],
      });
      return { ok: true, result };
    } catch (e) {
      return { ok: false, name: e?.name ?? "", message: String(e?.message ?? e) };
    }
  });
  await page.waitForSelector("text=LIFFトークンの要求", { timeout: 15000 });
  const dialogText = await page.locator("body").innerText();
  check("C approval dialog labels userscript GM form",
    dialogText.includes("userscript版（GM）"));
  check("C approval dialog says token is handed to the extension",
    dialogText.includes("accessToken"));
  await page.locator("button", { hasText: "承認して渡す" }).click();
  const tokenResult = await tokenCall;
  check("C requestToken returns accessToken to the extension",
    tokenResult.ok === true && typeof tokenResult.result?.accessToken === "string" &&
      tokenResult.result.accessToken.length > 0,
    JSON.stringify(tokenResult).slice(0, 200));
  const liffResult = await page.evaluate(async (accessToken) => {
    try {
      const result = await window.__lineextHost.callApi("noliff", "network.fetch", {
        url: "https://w.line.me/poll/ajax/qa",
        init: {
          method: "GET",
          headers: { "X-Liff-Token": `Bearer ${accessToken}` },
          redirect: "error",
        },
      });
      return { ok: true, result };
    } catch (e) {
      return { ok: false, name: e?.name ?? "", message: String(e?.message ?? e) };
    }
  }, tokenResult.result?.accessToken ?? "");
  check("C noliff network.fetch succeeds via GM (TM)",
    liffResult.ok === true && liffResult.result?.status === 200,
    JSON.stringify(liffResult).slice(0, 200));
  check("C extension-attached token header reached the API",
    typeof liffResult.result?.bodyText === "string" &&
      liffResult.result.bodyText.includes(
        `Bearer ${tokenResult.result?.accessToken ?? ""}`),
    liffResult.result?.bodyText ?? "");
  calls = await gmCalls();
  const liffGm = calls.filter((c) => c.url.startsWith("https://w.line.me/"));
  check("C network.fetch GM details carry redirect:error",
    liffGm.length === 1 && liffGm[0].redirect === "error",
    JSON.stringify(liffGm.map((c) => `${c.method} ${c.url} redirect=${c.redirect}`)));

  // ---- Phase D: Violentmonkey credential fetch fails closed ----------
  await launchOnSn({
    scriptHandler: "Violentmonkey",
    settings: { obsMode: "direct", backendKind: "mock" },
  });
  check("D bridge globals deleted after bundle load", await bridgeGlobalsGone());
  await loginMock();
  await page.waitForFunction(
    () => window.__lineextHost?.records().some((r) => r.id === "noliff"),
    null, { timeout: 15000 });
  const vmResult = await page.evaluate(async () => {
    try {
      const result = await window.__lineextHost.callApi("noliff", "network.fetch", {
        url: "https://w.line.me/poll/ajax/qa-vm",
        init: {
          method: "GET",
          headers: { "X-Liff-Token": "Bearer qa-dummy" },
          redirect: "error",
        },
      });
      return { ok: true, result };
    } catch (e) {
      return { ok: false, name: e?.name ?? "", message: String(e?.message ?? e) };
    }
  });
  // The fetch router fails closed before any GM call (VM always
  // follows redirects, so the token header could leak).
  check("D Violentmonkey credential network.fetch fails closed",
    vmResult.ok === false && /redirect/.test(vmResult.message),
    JSON.stringify(vmResult).slice(0, 200));
  calls = await gmCalls();
  check("D no GM call was made for the poll target",
    !calls.some((c) => c.url.startsWith("https://w.line.me/")),
    calls.map((c) => c.url).join(" | "));

  check("no unrouted external traffic", externalAttempts.length === 0,
    externalAttempts.slice(0, 5).join(" | "));
  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join("; "));
} catch (e) {
  failures++;
  console.log(`FAIL exception ${e?.stack ?? e}`);
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `FAILURES ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
