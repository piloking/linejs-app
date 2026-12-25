// Profile popup QA: lineext.friends.profilePopup + mid-tools「mid入力」
// (PROFILE-POPUP-SPEC.md §10, mock-verifiable subset).
//
// Prerequisite: profilePopup host API + mid-tools 1.1.0 merged, and
// dist/ built from that tree. MockBackend (?backend=mock) seeds:
// friend u-aoi / non-friend u-stranger / official u-official /
// self u-self / member p-mock-member / own member p-mock-self /
// bot v-mock-bot. No screenshots.
//
// Run: npm run build && node scripts/qa-profile-popup.mjs
//
// Covers: install + approval scope text, manifest name/scopes,
// chatHeader「mid入力」-> panel, empty input, friend / non-friend /
// official / self / p member / own p / bot modal contents, cover,
// userMenu midコピー inside the modal, panel return + input kept,
// consecutive opens, unsupported prefixes (c/r/s/m/t), malformed
// mid, unknown u/p/v errors, callApi return shape (no profile
// data), searchByMid removal, scope-denied extension, non-friend
// トーク transition, and midコピー regression (friendMenu /
// chatHeader / messageMenu / clipboard-failure fallback).
// Not covered (real-server only, spec §10): unrelated-user /
// unjoined-Square / blocked-user responses, non-friend cover fetch.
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
  const url = new URL(req.url, "http://127.0.0.1");
  const path = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const file = normalize(join(distDir, path));
  if (!file.startsWith(distDir) || !existsSync(file)) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const appBase = `http://127.0.0.1:${server.address().port}`;
console.log(`serving dist at ${appBase}`);

const { browser, context, page } = await launchQaBrowser({ viewport: { width: 1400, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: appBase }).catch(() => {});
page.setDefaultTimeout(10000);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

// Toast recorder + toggleable clipboard failure (qa-bundled style).
await page.addInitScript(() => {
  if (window.top !== window) return;
  window.__qaToasts = [];
  const seen = new WeakSet();
  setInterval(() => {
    for (const el of document.querySelectorAll(".ext-toast")) {
      if (seen.has(el)) continue;
      seen.add(el);
      window.__qaToasts.push(el.textContent.replace(/\s+/g, " ").trim());
    }
  }, 80);
  window.__qaClipboardFail = false;
  try {
    const orig = navigator.clipboard;
    const wrapped = {
      writeText: async (t) => {
        if (window.__qaClipboardFail) throw new Error("QA forced clipboard failure");
        return orig.writeText(t);
      },
      write: async (items) => {
        if (window.__qaClipboardFail) throw new Error("QA forced clipboard failure");
        return orig.write(items);
      },
      readText: () => orig.readText(),
      read: () => orig.read(),
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => wrapped });
    window.__qaClipboardStub = true;
  } catch {
    window.__qaClipboardStub = false;
  }
});

// ------------------------------------------------------------- helpers ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
async function section(name, fn) {
  console.log(`--- ${name} ---`);
  try { await fn(); } catch (e) {
    check(`${name}: completed`, false, String(e).split("\n")[0].slice(0, 300));
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function login() {
  await page.goto(`${appBase}/?backend=mock`);
  try {
    await page.waitForSelector(".rail", { timeout: 5000 });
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

/** Install a bundled extension; returns the approval dialog text. */
async function installBundled(id, nameRe) {
  await gotoHash("#/settings/extensions", ".ext-page");
  const sectionEl = page.locator("details.ext-section", {
    has: page.locator("summary", { hasText: "同梱拡張" }),
  });
  const row = sectionEl.locator(".ext-row", { hasText: nameRe }).first();
  await row.locator("button", { hasText: "インストール" }).first().click();
  await page.waitForSelector("text=承認してインストール", { timeout: 10000 });
  const approvalText = await page.locator("body").innerText();
  await page.locator("button", { hasText: "承認してインストール" }).click();
  await page.waitForFunction(
    (extId) => window.__lineextHost?.records().some((r) => r.id === extId),
    id, { timeout: 10000 },
  );
  await page.waitForFunction(
    (extId) => window.__lineextHost?.isGuestReady(extId),
    id, { timeout: 15000 },
  ).catch(() => {});
  await sleep(250);
  return approvalText;
}

const panelFrame = () =>
  page.frameLocator('.ext-panel[data-ext-id="mid-tools"] iframe');

async function panelText() {
  return panelFrame().locator("body").innerText({ timeout: 2000 }).catch(() => "");
}
async function panelVisible() {
  return page.locator('.ext-panel[data-ext-id="mid-tools"]:not([hidden])')
    .isVisible().catch(() => false);
}
async function waitPanel(regex, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < deadline) {
    text = await panelText();
    if ((await panelVisible()) && regex.test(text)) return text;
    await sleep(200);
  }
  throw new Error(`panel did not show ${regex}; text: ${text.replace(/\s+/g, " ").slice(0, 240)}`);
}
async function closePanel() {
  const btn = page.locator('.ext-panel[data-ext-id="mid-tools"]:not([hidden]) .ext-panel-header button');
  if (await btn.count()) {
    await btn.first().click().catch(() => {});
    await sleep(300);
  }
}

async function toastCount() {
  return page.evaluate(() => window.__qaToasts?.length ?? 0).catch(() => 0);
}
async function waitToast(regex, since, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let all = [];
  while (Date.now() < deadline) {
    all = await page.evaluate(() => window.__qaToasts ?? []).catch(() => []);
    const hit = all.slice(since).find((t) => regex.test(t));
    if (hit) return hit;
    await sleep(150);
  }
  throw new Error(`toast ${regex} not seen; toasts since: ${JSON.stringify(all.slice(since))}`);
}

/** Click a button with exact label (and optional title=extName) in scope. */
async function clickExact(scope, label, title) {
  const base = title
    ? page.locator(`${scope} button[title="${title}"]`)
    : page.locator(`${scope} button`);
  const btn = base.filter({ hasText: new RegExp(`^\\s*${escRe(label)}\\s*$`) }).first();
  await btn.waitFor({ timeout: 8000 });
  await btn.click();
  await sleep(300);
}
async function rightClickMenu(locator, menuScope) {
  await locator.click({ button: "right" });
  await page.waitForSelector(menuScope, { timeout: 8000 });
  await sleep(250);
  return page.locator(menuScope).first().innerText().catch(() => "");
}

// ------------------------------------------------------- profile modal ----
async function modalInfo() {
  return page.evaluate(() => {
    const modal = document.querySelector(".profile-modal");
    if (!modal) return null;
    const text = (sel) => modal.querySelector(sel)?.textContent?.trim() ?? null;
    const bg = modal.querySelector(".profile-background");
    return {
      mid: modal.getAttribute("data-mid"),
      name: text(".profile-name"),
      badges: [...modal.querySelectorAll(".profile-self-badge")].map((e) => e.textContent.trim()),
      status: text(".profile-status"),
      meta: modal.querySelector(".profile-meta")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      chatButton: text(".profile-chat-button"),
      editButton: text(".profile-edit-button"),
      extButtons: [...modal.querySelectorAll(".ext-touch-btn")].map((b) => ({
        label: b.textContent.trim(), title: b.title,
      })),
      hasCover: Boolean(bg?.classList.contains("has-cover")),
      background: bg?.style?.backgroundImage ?? "",
    };
  });
}
async function waitModal(mid, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let info = null;
  while (Date.now() < deadline) {
    info = await modalInfo();
    if (info?.mid === mid) return info;
    await sleep(200);
  }
  throw new Error(`profile modal for ${mid} did not open; last=${JSON.stringify(info)} panel=${(await panelText()).replace(/\s+/g, " ").slice(0, 200)}`);
}
async function closeModal() {
  await page.locator(".profile-modal .profile-close").first().click();
  await page.waitForFunction(() => !document.querySelector(".profile-modal"), null, { timeout: 8000 });
  await sleep(250);
}

/** Open the mid入力 panel from a chat room header. Returns button label used. */
let EXT_NAME = "midコピー / mid入力";
async function openPanelFromRoom(chatMid = "c-group-dev") {
  await gotoHash(`#/chats/${chatMid}`, ".talk-room");
  const labels = await page.evaluate(() =>
    [...document.querySelectorAll(".room-actions button")].map((b) => b.textContent.trim()));
  const label = labels.includes("mid入力") ? "mid入力"
    : labels.includes("mid検索") ? "mid検索" : null;
  assert(label, `chatHeader has no mid入力/mid検索 button: ${labels.join("|")}`);
  await clickExact(".room-actions", label, EXT_NAME);
  await waitPanel(/mid入力|mid検索/);
  return label;
}

async function panelInput() {
  const frame = panelFrame();
  for (const sel of ['input[placeholder*="mid"]', "#mid", "input:not([readonly])"]) {
    const loc = frame.locator(sel).first();
    if (await loc.count().catch(() => 0)) return loc;
  }
  throw new Error("panel mid input not found");
}

/** Fill + submit the panel; wait for modal or a settled panel message. */
async function submitMid(mid) {
  const before = await panelText();
  const input = await panelInput();
  await input.fill(mid);
  const frame = panelFrame();
  const submit = frame.locator("button")
    .filter({ hasText: /^\s*(表示|検索)\s*$/ }).first();
  if (await submit.count().catch(() => 0)) await submit.click();
  else await input.press("Enter");
  const started = Date.now();
  const deadline = started + 8000;
  while (Date.now() < deadline) {
    const info = await modalInfo();
    if (info?.mid === mid.trim()) return { modal: info, panel: await panelText() };
    const text = await panelText();
    const settled = !/表示中|検索中/.test(text);
    // Identical error text as the previous case (e.g. m… then t…):
    // settled error wording after a grace period counts as done.
    if (settled && Date.now() - started > 1500
      && /profilePopup:|midを入力してください/.test(text)) {
      return { modal: null, panel: text };
    }
    if (settled && text !== before && text.trim()) {
      // Give a late modal a brief chance before calling it an error.
      await sleep(400);
      const late = await modalInfo();
      return { modal: late?.mid === mid.trim() ? late : null, panel: await panelText() };
    }
    await sleep(200);
  }
  return { modal: await modalInfo(), panel: await panelText() };
}

/** Submit expecting success; assert modal basics; leave modal open. */
async function expectPopup(mid, { name, status, metaIncludes, metaExcludes, chatButton, badge } = {}) {
  const { modal, panel } = await submitMid(mid);
  assert(modal?.mid === mid, `modal not opened for ${mid}; panel=${panel.replace(/\s+/g, " ").slice(0, 200)}`);
  if (name) check(`${mid}: name`, modal.name === name, modal.name);
  if (status !== undefined) check(`${mid}: status`, modal.status === status, String(modal.status));
  for (const s of metaIncludes ?? []) {
    check(`${mid}: meta includes ${s}`, modal.meta.includes(s), modal.meta);
  }
  for (const s of metaExcludes ?? []) {
    check(`${mid}: meta excludes ${s}`, !modal.meta.includes(s), modal.meta);
  }
  if (chatButton !== undefined) {
    check(`${mid}: chat button`, modal.chatButton === chatButton,
      `got ${JSON.stringify(modal.chatButton)} want ${JSON.stringify(chatButton)}`);
  }
  if (badge !== undefined) {
    check(`${mid}: badge ${badge}`, badge === null
      ? modal.badges.length === 0
      : modal.badges.includes(badge), modal.badges.join("|"));
  }
  check(`${mid}: mid shown in meta`, modal.meta.includes(mid), modal.meta);
  return modal;
}

/** Close modal; panel must return with the input value kept. */
async function closeModalCheckPanel(mid) {
  await closeModal();
  check(`${mid}: panel returns after modal close`, await panelVisible());
  const value = await (await panelInput()).inputValue().catch(() => null);
  check(`${mid}: panel input kept`, value === mid, JSON.stringify(value));
}

// ----------------------------------------------------------------- run ----
try {
  await login();
  check("mock login", true);

  await section("install mid-tools + approval scope", async () => {
    const approval = await installBundled("mid-tools", /midコピー \/ mid(入力|検索)/);
    check("approval mentions profile popup scope",
      /プロフィールポップアップ/.test(approval),
      approval.replace(/\s+/g, " ").slice(0, 200));
    const rec = await page.evaluate(() => {
      const r = window.__lineextHost.records().find((x) => x.id === "mid-tools");
      return r && {
        name: r.manifest.name, version: r.manifest.version,
        scopes: r.manifest.scopes, description: r.manifest.description,
        ready: window.__lineextHost.isGuestReady("mid-tools"),
      };
    });
    EXT_NAME = rec.name;
    check("mid-tools name is midコピー / mid入力", rec.name === "midコピー / mid入力", rec.name);
    check("mid-tools version 1.1.0", rec.version === "1.1.0", rec.version);
    check("scopes include ui.profilePopup", rec.scopes.includes("ui.profilePopup"),
      rec.scopes.join(","));
    check("scopes drop friends.read", !rec.scopes.includes("friends.read"),
      rec.scopes.join(","));
    check("guest ready", rec.ready === true);
  });

  await section("chatHeader mid入力 -> panel", async () => {
    const label = await openPanelFromRoom();
    check("chatHeader label is mid入力", label === "mid入力", label);
    const headerLabels = await page.evaluate(() =>
      [...document.querySelectorAll(".room-actions button")]
        .filter((b) => b.title.startsWith("midコピー"))
        .map((b) => b.textContent.trim()));
    check("chatHeader mid copy button kept", headerLabels.includes("mid"),
      headerLabels.join("|"));
    const panelTitle = await page.locator(
      '.ext-panel[data-ext-id="mid-tools"]:not([hidden]) .ext-panel-header',
    ).innerText().catch(() => "");
    check("panel title mid入力", panelTitle.includes("mid入力"),
      panelTitle.replace(/\s+/g, " "));
    const input = await panelInput();
    const placeholder = await input.getAttribute("placeholder").catch(() => null);
    check("input placeholder", placeholder === "midを入力", String(placeholder));
    const buttons = await panelFrame().locator("button").allInnerTexts().catch(() => []);
    check("表示 button", buttons.some((b) => b.trim() === "表示"), buttons.join("|"));
  });

  await section("empty input rejected in panel", async () => {
    const { modal, panel } = await submitMid("");
    check("no modal on empty input", modal === null);
    check("panel asks for mid", panel.includes("midを入力してください"),
      panel.replace(/\s+/g, " ").slice(0, 160));
    const spaces = await submitMid("   ");
    check("no modal on spaces-only input", spaces.modal === null);
    check("panel asks for mid (spaces)", spaces.panel.includes("midを入力してください"),
      spaces.panel.replace(/\s+/g, " ").slice(0, 160));
  });

  await section("friend u-aoi popup", async () => {
    const modal = await expectPopup("u-aoi", {
      name: "佐藤 葵", status: "よろしく！",
      metaIncludes: ["友だち"], metaExcludes: ["友だち一覧にいません"],
      chatButton: "トーク", badge: null,
    });
    // Cover arrives async (profileCoverFetcher); wait for it.
    let cover = modal;
    for (let i = 0; i < 15 && !cover.hasCover; i++) {
      await sleep(200);
      cover = await modalInfo();
    }
    check("u-aoi: cover shown", cover.hasCover && cover.background.includes("mock-user-cover"),
      cover.background.slice(0, 120));
    check("u-aoi: userMenu midコピー button in modal",
      modal.extButtons.some((b) => b.label === "midコピー" && b.title === EXT_NAME),
      JSON.stringify(modal.extButtons));
    const since = await toastCount();
    await page.locator(".profile-modal .ext-touch-btn", { hasText: "midコピー" }).first().click();
    try {
      const toast = await waitToast(/midをコピーしました: u-aoi/, since, 5000);
      check("u-aoi: modal midコピー toast", true, toast);
    } catch {
      const text = await waitPanel(/コピーできませんでした/, 3000).catch(() => "");
      check("u-aoi: modal midコピー fallback panel", Boolean(text),
        text.replace(/\s+/g, " ").slice(0, 120));
    }
    await closeModalCheckPanel("u-aoi");
  });

  await section("non-friend u-stranger popup", async () => {
    const modal = await expectPopup("u-stranger", {
      name: "非友達ユーザー（モック）",
      status: "友だち一覧にはいないモックユーザー",
      metaIncludes: ["友だち一覧にいません"],
      chatButton: "トーク", badge: null,
    });
    let cover = modal;
    for (let i = 0; i < 15 && !cover.hasCover; i++) {
      await sleep(200);
      cover = await modalInfo();
    }
    check("u-stranger: cover shown",
      cover.hasCover && cover.background.includes("mock-stranger-cover"),
      cover.background.slice(0, 120));
    await closeModalCheckPanel("u-stranger");
  });

  await section("official u-official popup", async () => {
    await expectPopup("u-official", {
      name: "公式アカウント（モック）",
      metaIncludes: ["友だち一覧にいません"],
      chatButton: "トーク",
    });
    await closeModalCheckPanel("u-official");
  });

  await section("self u-self popup", async () => {
    const modal = await expectPopup("u-self", {
      name: "自分（モック）", chatButton: "Keepメモ", badge: "自分",
      metaExcludes: ["友だち一覧にいません"],
    });
    console.log(`INFO u-self: profile edit button = ${JSON.stringify(modal.editButton)} (wiring-dependent)`);
    await closeModalCheckPanel("u-self");
  });

  await section("member p-mock-member popup", async () => {
    const modal = await expectPopup("p-mock-member", {
      name: "オープンチャットメンバー（モック）",
      status: null, chatButton: null, badge: null,
      metaExcludes: ["友だち", "種別"],
    });
    check("p-mock-member: no cover", !modal.hasCover);
    await closeModalCheckPanel("p-mock-member");
  });

  await section("own member p-mock-self popup", async () => {
    await expectPopup("p-mock-self", {
      name: "自分（モック）", status: null,
      chatButton: "Keepメモ", badge: "自分",
    });
    await closeModalCheckPanel("p-mock-self");
  });

  await section("bot v-mock-bot popup", async () => {
    await expectPopup("v-mock-bot", {
      name: "お知らせBot（モック）",
      status: "ステータスメッセージはありません",
      metaIncludes: ["種別", "オープンチャット Bot"],
      chatButton: null, badge: "Bot",
    });
    await closeModalCheckPanel("v-mock-bot");
  });

  await section("consecutive opens replace modal", async () => {
    await expectPopup("u-ken", { name: "鈴木 健" });
    await closeModalCheckPanel("u-ken");
    await expectPopup("u-rin", { name: "伊藤 凛" });
    await closeModalCheckPanel("u-rin");
  });

  await section("unsupported / malformed / unknown mid errors", async () => {
    const cases = [
      ["c-group-dev", /グループのmidはプロフィール表示未対応/],
      ["r-mock-room", /ルームのmidはプロフィール表示未対応/],
      ["s-hobby", /オープンチャットのmidはプロフィール表示未対応/],
      ["m-hobby-talk", /オープンチャットトークのmidはプロフィール表示未対応/],
      ["t-dev-qa", /オープンチャットトークのmidはプロフィール表示未対応/],
      ["x-unknown", /mid の形式が不正です/],
      ["u aoi", /mid の形式が不正です/],
      [`u${"a".repeat(140)}`, /mid の形式が不正です/],
      ["u-unknown", /プロフィールを取得できませんでした/],
      ["p-unknown", /メンバーを取得できませんでした/],
      ["v-unknown", /Botを取得できませんでした/],
    ];
    for (const [mid, re] of cases) {
      const { modal, panel } = await submitMid(mid);
      check(`${mid.slice(0, 24)}: no modal`, modal === null,
        modal ? `opened ${modal.mid}` : "");
      check(`${mid.slice(0, 24)}: panel error`, re.test(panel),
        panel.replace(/\s+/g, " ").slice(0, 160));
    }
  });

  await section("callApi return shape / searchByMid removal / scope denied", async () => {
    const call = (extId, method, params) => page.evaluate(
      async ({ extId, method, params }) => {
        try {
          return { ok: true, value: await window.__lineextHost.callApi(extId, method, params) };
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      }, { extId, method, params });

    const user = await call("mid-tools", "friends.profilePopup", { mid: " u-aoi " });
    check("profilePopup resolves {mid,kind,opened}",
      user.ok && user.value.mid === "u-aoi" && user.value.kind === "user"
        && user.value.opened === true,
      JSON.stringify(user));
    check("profilePopup returns no profile data",
      user.ok && Object.keys(user.value).sort().join(",") === "kind,mid,opened",
      JSON.stringify(user.value));
    const opened = await modalInfo();
    check("callApi opened the modal", opened?.mid === "u-aoi", JSON.stringify(opened?.mid));
    if (opened) await closeModal();

    const member = await call("mid-tools", "friends.profilePopup", { mid: "p-mock-member" });
    check("p kind is squareMember",
      member.ok && member.value.kind === "squareMember", JSON.stringify(member));
    if (await modalInfo()) await closeModal();
    const bot = await call("mid-tools", "friends.profilePopup", { mid: "v-mock-bot" });
    check("v kind is squareBot",
      bot.ok && bot.value.kind === "squareBot", JSON.stringify(bot));
    if (await modalInfo()) await closeModal();

    const empty = await call("mid-tools", "friends.profilePopup", { mid: "" });
    check("empty mid param error",
      !empty.ok && /parameter mid \(string\) is required/.test(empty.error),
      JSON.stringify(empty));

    const removed = await call("mid-tools", "friends.searchByMid", { mid: "u-aoi" });
    check("searchByMid removed (unknown method)",
      !removed.ok && /unknown method: friends\.searchByMid/.test(removed.error),
      JSON.stringify(removed));

    await installBundled("raw-thrift", /生thriftデータ表示/);
    const denied = await call("raw-thrift", "friends.profilePopup", { mid: "u-aoi" });
    check("scope-denied extension rejected",
      !denied.ok && /scope not granted: ui\.profilePopup/.test(denied.error),
      JSON.stringify(denied));
    check("scope-denied opened no modal", (await modalInfo()) === null);
  });

  await section("non-friend トーク transition", async () => {
    await openPanelFromRoom();
    await expectPopup("u-stranger", { name: "非友達ユーザー（モック）" });
    await page.locator(".profile-chat-button").click();
    await page.waitForFunction(
      () => location.hash.includes("u-stranger"), null, { timeout: 8000 });
    await sleep(600);
    const title = await page.evaluate(() =>
      document.querySelector(".room-title")?.textContent ?? "");
    check("opens 1:1 room with non-friend name",
      title.includes("非友達ユーザー（モック）"), title);
    check("modal closed after トーク", (await modalInfo()) === null);
  });

  await section("midコピー regression: friendMenu", async () => {
    await closePanel();
    await gotoHash("#/friends", ".friendlist-item");
    const menu = await rightClickMenu(
      page.locator('.friendlist-item[data-mid="u-ken"]').first(), ".list-menu-overlay");
    check("friendMenu has midコピー", menu.includes("midコピー"),
      menu.replace(/\n/g, "|"));
    const since = await toastCount();
    await clickExact(".list-menu-overlay", "midコピー", EXT_NAME);
    try {
      const toast = await waitToast(/midをコピーしました: u-ken/, since, 5000);
      check("friendMenu copy toast", true, toast);
    } catch {
      const text = await waitPanel(/コピーできませんでした/, 3000);
      check("friendMenu copy fallback panel", true,
        text.replace(/\s+/g, " ").slice(0, 120));
    }
    await closePanel();
  });

  await section("midコピー regression: clipboard failure fallback", async () => {
    const stubbed = await page.evaluate(() => window.__qaClipboardStub);
    assert(stubbed, "clipboard stub unavailable; fallback not exercised");
    await page.evaluate(() => { window.__qaClipboardFail = true; });
    try {
      await gotoHash("#/friends", ".friendlist-item");
      await rightClickMenu(
        page.locator('.friendlist-item[data-mid="u-aoi"]').first(), ".list-menu-overlay");
      const since = await toastCount();
      await clickExact(".list-menu-overlay", "midコピー", EXT_NAME);
      const text = await waitPanel(/コピーできませんでした/);
      const value = await panelFrame().locator('input[aria-label="mid"]').inputValue();
      check("fallback input shows mid", value === "u-aoi", value);
      const toast = await waitToast(/パネルに表示しました/, since);
      check("fallback toast", true, toast);
      check("fallback panel text", text.includes("手動でコピーしてください"),
        text.replace(/\s+/g, " ").slice(0, 120));
    } finally {
      await page.evaluate(() => { window.__qaClipboardFail = false; });
    }
    await closePanel();
  });

  await section("midコピー regression: chatHeader + messageMenu", async () => {
    await gotoHash("#/chats/c-group-dev", ".talk-room");
    await sleep(500);
    let since = await toastCount();
    await clickExact(".room-actions", "mid", EXT_NAME);
    try {
      const toast = await waitToast(/midをコピーしました: c-group-dev/, since, 5000);
      check("chatHeader mid copy toast", true, toast);
    } catch {
      await waitPanel(/コピーできませんでした/, 3000);
      check("chatHeader mid copy fallback panel", true);
    }
    await closePanel();

    const msg = page.locator(".msg-row", { hasText: "LINE絵文字引用への返信です" }).last();
    const menu = await rightClickMenu(msg, ".msg-menu-overlay");
    check("messageMenu has 送信者midコピー", menu.includes("送信者midコピー"),
      menu.replace(/\n/g, "|").slice(0, 200));
    since = await toastCount();
    await clickExact(".msg-menu-overlay", "送信者midコピー", EXT_NAME);
    try {
      const toast = await waitToast(/midをコピーしました: u-ken/, since, 5000);
      check("messageMenu copy toast", true, toast);
    } catch {
      await waitPanel(/コピーできませんでした/, 3000);
      check("messageMenu copy fallback panel", true);
    }
    await closePanel();
  });

  check("no page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 300));
} catch (e) {
  check("fatal", false, e instanceof Error ? e.stack ?? e.message : String(e));
} finally {
  await browser.close().catch(() => {});
  server.close();
}
console.log(failures ? `FAILURES: ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
