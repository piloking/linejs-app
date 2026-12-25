// QA: bundled noliff extension (投票 / オープンチャット検索 panel).
// Same harness shape as qa-bundled.mjs: dist/ served under the MV3
// extension-page CSP, ext-sandbox.html under the manifest sandbox CSP,
// chrome.runtime stub, MockBackend (?backend=mock). No screenshots.
//
// Checks: noliff appears in 設定 > 拡張機能 > 同梱拡張, installs through
// the approval UI, guest-ready, custom tab opens the panel, 投票 /
// オープンチャット検索 tabs switch, search uses the fixed path
// /smw/api/v2p/sm/search?query=…&limit=20 (ct= for continuation, no
// path input). Poll list / search fetch go through
// liff.requestToken (context-scoped token cache) + network.fetch;
// their outcome depends on the real LINE API reachability from the
// QA page, so only "status settles" is asserted. A second poll list
// fetch within the token lifetime must not raise another approval
// dialog (token cache reuse).
// The beforeOpenUri hook is probed via window.__lineextHost when the
// host exposes a URI-open entry point; otherwise that section is SKIP.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { launchQaBrowser } from "../../browser-ide/scripts/qa-browser.mjs";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));
const sandboxFile = fileURLToPath(new URL("../extension/ext-sandbox.html", import.meta.url));
const APP_CSP = "script-src 'self'; object-src 'self'";
// Mirrors extension/manifest.json content_security_policy.sandbox.
const SANDBOX_CSP = "sandbox allow-scripts allow-forms; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; object-src 'self'";
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
};

let sandboxHits = 0;
const notFound = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  if (path === "/ext-sandbox.html") {
    sandboxHits++;
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": SANDBOX_CSP });
    res.end(await readFile(sandboxFile));
    return;
  }
  const file = normalize(join(distDir, path));
  if (!file.startsWith(distDir) || !existsSync(file)) {
    notFound.push(path);
    res.writeHead(404, { "content-security-policy": APP_CSP });
    res.end();
    return;
  }
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "content-security-policy": APP_CSP,
  });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;
console.log(`serving dist at ${appBase} with CSP: ${APP_CSP}`);

const results = []; // {name, ok, detail}
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} [noliff] ${name}${detail ? ` — ${detail}` : ""}`);
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { browser, context, page } = await launchQaBrowser({ viewport: { width: 1400, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: appBase }).catch(() => {});

const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e}`));
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") {
    consoleErrors.push(`${m.type()}: ${m.text()}`);
  }
});

// chrome.runtime stub (top frame only), as in qa-bundled.mjs.
await page.addInitScript((base) => {
  if (window.top !== window) return;
  try {
    Object.defineProperty(window, "chrome", {
      configurable: true,
      value: {
        runtime: {
          id: "qa-noliff-extension-id",
          getURL: (p) => `${base}/${String(p).replace(/^\//, "")}`,
        },
      },
    });
  } catch { /* app falls back to srcdoc; checks below will fail loudly */ }
}, appBase);

async function attempt(name, fn) {
  try {
    const detail = await fn();
    record(name, true, detail ?? "");
    return true;
  } catch (e) {
    record(name, false, e instanceof Error ? e.message : String(e));
    return false;
  }
}

async function login() {
  if (await page.locator(".rail").isVisible().catch(() => false)) return;
  try {
    await page.waitForSelector(".rail", { timeout: 30000 });
    return;
  } catch { /* need login form */ }
  await page.waitForSelector("text=トークン", { timeout: 15000 });
  await page.locator("button", { hasText: "トークン" }).first().click();
  await page.locator("textarea").first().fill("mock-token");
  await page.locator("button", { hasText: "ログイン" }).last().click();
  await page.waitForSelector(".rail", { timeout: 15000 });
}

async function gotoHash(hash, selector) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  if (selector) await page.waitForSelector(selector, { timeout: 15000 });
  await sleep(350);
}

function panelFrame() {
  return page.frameLocator('.ext-panel[data-ext-id="noliff"] iframe');
}

async function panelText() {
  return panelFrame().locator("body").innerText({ timeout: 2000 }).catch(() => "");
}

async function waitPanel(regex, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < deadline) {
    const visible = await page.locator('.ext-panel[data-ext-id="noliff"]:not([hidden])')
      .isVisible().catch(() => false);
    text = await panelText();
    if (visible && regex.test(text)) return text;
    await sleep(200);
  }
  throw new Error(`panel did not show ${regex}; visible text: ${text.replace(/\s+/g, " ").slice(0, 240)}`);
}

// requestToken may raise a runtime-approval dialog; approve it if
// one appears while waiting for the panel status line to settle.
async function waitStatusSettled(statusId, busyRe, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < deadline) {
    const approve = page.locator("button", { hasText: /承認/ }).first();
    if (await approve.isVisible().catch(() => false)) {
      await approve.click().catch(() => {});
      await sleep(300);
      continue;
    }
    text = await panelFrame().locator(`#${statusId}`).innerText().catch(() => "");
    if (text && !busyRe.test(text)) return text;
    await sleep(250);
  }
  throw new Error(`#${statusId} did not settle; last text: ${text}`);
}

try {
  await page.goto(`${appBase}/?backend=mock`);
  await login();
  record("mock login under MV3 CSP + chrome.runtime stub", true);

  await attempt("同梱一覧に noliff が出る", async () => {
    await gotoHash("#/settings/extensions", ".ext-page");
    const section = page.locator("details.ext-section", {
      has: page.locator("summary", { hasText: "同梱拡張" }),
    });
    const row = section.locator(".ext-row", { hasText: "noliff" }).first();
    await row.waitFor({ timeout: 8000 });
    const text = await row.innerText();
    assert(text.includes("noliff"), `row text: ${text.replace(/\n/g, "|")}`);
    return text.replace(/\s+/g, " ").slice(0, 120);
  });

  const installed = await attempt("install via 設定>拡張機能 (noliff)", async () => {
    const section = page.locator("details.ext-section", {
      has: page.locator("summary", { hasText: "同梱拡張" }),
    });
    const row = section.locator(".ext-row", { hasText: "noliff" }).first();
    await row.locator("button", { hasText: "インストール" }).first().click();
    await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
    await page.locator("button", { hasText: "承認してインストール" }).click();
    await page.waitForFunction(
      () => window.__lineextHost?.records().some((r) => r.id === "noliff"),
      null, { timeout: 10000 },
    );
    await sleep(250);
    return "installed";
  });

  if (installed) {
    await attempt("guest-ready", async () => {
      const deadline = Date.now() + 12000;
      let state = null;
      while (Date.now() < deadline) {
        state = await page.evaluate(() => {
          const host = window.__lineextHost;
          return host
            ? { running: host.isRunning("noliff"), ready: host.isGuestReady("noliff") }
            : null;
        });
        if (state?.ready) break;
        await sleep(250);
      }
      assert(state?.ready, `running=${state?.running} ready=${state?.ready}`);
      return `running=${state.running} ready=${state.ready}`;
    });

    await attempt("custom tab noliff opens panel (投票タブ)", async () => {
      const tab = page.locator(".rail-custom-tab", { hasText: "noliff" }).first();
      await tab.waitFor({ timeout: 8000 });
      await tab.click();
      const text = await waitPanel(/投票/);
      assert(text.includes("オープンチャット検索"), "search tab label missing");
      assert(text.includes("一覧を取得"), "poll list button missing");
      assert(text.includes("投票を作成"), "poll create section missing");
      const frame = panelFrame();
      for (const id of ["chatMid", "squareChatMid", "squareMid", "pollId"]) {
        assert(await frame.locator(`#${id}`).count() === 1, `#${id} input missing`);
      }
      return "panel visible";
    });

    await attempt("オープンチャット検索タブ: 固定パス明記・パス入力なし", async () => {
      const frame = panelFrame();
      await frame.locator("#tab-search").click();
      await sleep(200);
      const text = await panelText();
      assert(text.includes("/smw/api/v2p/sm/search"), "fixed search path note missing");
      assert(text.includes("limit=20"), "limit=20 note missing");
      assert((await frame.locator("#search-path").count()) === 0,
        "search path input still present");
      assert(await frame.locator("#search-more").isHidden(),
        "search-more should be hidden before search");
      return "fixed path";
    });

    await attempt("検索: 固定パスで実行し status が確定する", async () => {
      const frame = panelFrame();
      await frame.locator("#search-keyword").fill("テスト");
      await frame.locator("#search-run").click();
      const status = await waitStatusSettled("search-status", /検索中/, 8000);
      assert(/件を表示|結果を取得|検索できませんでした/.test(status), `status: ${status}`);
      return status.slice(0, 160);
    });

    await attempt("投票一覧取得: requestToken+network.fetch 経由で status が確定する", async () => {
      const frame = panelFrame();
      await frame.locator("#tab-poll").click();
      await sleep(200);
      await frame.locator("#poll-list").click();
      const status = await waitStatusSettled("poll-status", /取得中/);
      return status.slice(0, 160);
    });

    await attempt("投票一覧再取得: 期限内token再利用で承認ダイアログが出ない", async () => {
      const frame = panelFrame();
      await frame.locator("#poll-list").click();
      const deadline = Date.now() + 20000;
      let status = "";
      while (Date.now() < deadline) {
        const approve = page.locator("button", { hasText: /承認/ }).first();
        assert(!(await approve.isVisible().catch(() => false)),
          "approval dialog reappeared; token cache not reused");
        status = await frame.locator("#poll-status").innerText().catch(() => "");
        if (status && !/取得中/.test(status)) break;
        await sleep(250);
      }
      assert(status && !/取得中/.test(status), `status did not settle: ${status}`);
      return status.slice(0, 160);
    });

    await attempt("beforeOpenUri フック: 投票LIFF URIでパネル表示", async () => {
      const probe = await page.evaluate(() => {
        const host = window.__lineextHost;
        if (!host) return { found: false, methods: [] };
        const names = new Set();
        let obj = host;
        while (obj && obj !== Object.prototype) {
          for (const n of Object.getOwnPropertyNames(obj)) names.add(n);
          obj = Object.getPrototypeOf(obj);
        }
        const methods = [...names].filter((n) => /uri|open/i.test(n));
        return { found: methods.length > 0, methods };
      });
      if (!probe.found) {
        return "SKIP: host に URI オープン入口が見つからない（本体側未実装/未特定）";
      }
      const called = await page.evaluate(async (methods) => {
        const host = window.__lineextHost;
        for (const name of methods.filter((n) => n === "beforeOpenUri")) {
          if (typeof host[name] !== "function") continue;
          try {
            const r = name === "beforeOpenUri"
              ? await host[name]("line://app/1477715170-Pl2JnXpR?pollId=123", "line")
              : await host[name]("line://app/1477715170-Pl2JnXpR?pollId=123");
            return { name, result: JSON.stringify(r ?? null).slice(0, 160) };
          } catch { /* try next candidate */ }
        }
        return null;
      }, probe.methods);
      assert(called, `no callable URI entry among ${probe.methods.join(",")}`);
      const text = await waitPanel(/LIFF起動を捕捉しました/);
      assert(text.includes("1477715170-Pl2JnXpR"), "hooked URI not shown");
      const pollId = await panelFrame().locator("#pollId").inputValue();
      assert(pollId === "123", `pollId not prefilled: ${pollId}`);
      return `${called.name} -> ${called.result}`;
    });

    await attempt("beforeOpenUri フック: liff.line.me 恒久リンクでパネル表示", async () => {
      // ?chatId= is an encrypted value, not a chatMid: context must
      // be inferred from the current route (#/squares/s.../m...),
      // which handleLink passes as payload.context (here supplied
      // explicitly, as the host entry point is called directly).
      const result = await page.evaluate(async () => {
        location.hash = "#/squares/s-hobby/m-hobby-talk";
        const host = window.__lineextHost;
        return host.beforeOpenUri(
          "https://liff.line.me/1477715170-Pl2JnXpR/view/456?chatId=ENCRYPTEDVALUE",
          "liff",
          { squareMid: "s-hobby", squareChatMid: "m-hobby-talk" },
        );
      });
      assert(result === "panel", `verdict: ${result}`);
      const text = await waitPanel(/LIFF起動を捕捉しました/);
      assert(text.includes("liff.line.me"), "hooked URI not shown");
      assert(!text.includes("ENCRYPTEDVALUE"), "encrypted chatId shown");
      const frame = panelFrame();
      assert((await frame.locator("#pollId").inputValue()) === "456",
        "pollId from /view/<id> not prefilled");
      assert((await frame.locator("#chatMid").inputValue()) === "",
        "encrypted chatId must not prefill chatMid");
      assert((await frame.locator("#squareChatMid").inputValue())
        === "m-hobby-talk",
        "route-inferred squareChatMid not prefilled");
      assert((await frame.locator("#squareMid").inputValue()) === "s-hobby",
        "route-inferred squareMid not prefilled");
      return "panel + pollId + route-inferred context (chatId ignored)";
    });
  }
} catch (e) {
  record("fatal", false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  console.log("\n=== console errors/warnings ===");
  console.log(consoleErrors.length ? [...new Set(consoleErrors)].join("\n") : "none");
  console.log(`sandboxHits=${sandboxHits} notFound=${JSON.stringify([...new Set(notFound)])}`);
  await browser.close().catch(() => {});
  server.close();
}

const failures = results.filter((r) => !r.ok);
console.log(`\n${failures.length ? "FAIL" : "PASS"} noliff: ${results.length - failures.length}/${results.length}` +
  (failures.length ? ` failed=[${failures.map((f) => f.name).join("; ")}]` : ""));
console.log(failures.length ? `${failures.length} FAILURES` : "ALL PASS");
process.exit(failures.length ? 1 : 0);
