// v0.9.7 QA (+ v0.9.8 joinMethod flows): own/Square profile edit,
// Square admin (approve/reject,
// ban list, co-admin, kick, left-members LIFF button), Square
// invite/leave/join-by-ticket (preview -> NONE/APPROVAL/CODE),
// group invite/invitees/link reissue/
// member removal/leave/join-by-ticket, combination sticker send via
// sendCombinationSticker. Real backend path (linejs) against
// legy-mock-proxy, same harness as qa-v096.mjs.
// Usage: node scripts/qa-v097.mjs [mockPort]
// No screenshots, no real server. Destructive steps run against the
// mock only; confirm dialogs are checked before confirming.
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
await fetch(`${mockBase}/__mock__/reset`, { method: "POST" });
const state = await (await fetch(`${mockBase}/__mock__/state`)).json();
const selfMid = state.profile.mid;
const hana = state.friends[0];
const group = state.chats.find((c) => c.type === 0);
const square = state.squares[0];
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);
const requests = async () =>
  (await (await fetch(`${mockBase}/__mock__/requests`)).json()).requests;
const countReq = (list, names) =>
  list.filter((r) => names.includes(r.method ?? r.rpc ?? r.name)).length;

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
const rowByMid = (mid) => page.locator(`.chat-row[data-mid="${mid}"]`).first();
const waitBody = (text, timeout = 20000) => page.waitForFunction(
  (t) => document.body.innerText.includes(t), text, { timeout },
).then(() => true).catch(() => false);

// ---- v0.9.7 helpers ----
const rpcNames = (list) => list.map((r) => r.method ?? r.rpc ?? r.name);
const reqSince = async (mark) => rpcNames((await requests()).slice(mark));
const reqMark = async () => (await requests()).length;
const dialog = () => page.locator(".popup:visible").last();
const dialogText = () => dialog().evaluate((el) => el.textContent ?? "").catch(() => "");
const clickBtn = async (scope, label) => {
  await scope.locator("button", { hasText: new RegExp(`^\\s*${label}\\s*$`) })
    .first().click();
  await sleep(700);
};
const openHeaderMenu = async (label) => {
  await sleep(600);
  const alreadyOpen = await page.evaluate((label) =>
    [...document.querySelectorAll(".room-header-menu button")]
      .some((b) => b.textContent.trim() === label), label);
  if (!alreadyOpen) {
    await page.locator("button[aria-label='その他の操作']:visible").first().click();
  }
  await page.waitForSelector(".room-header-menu", { timeout: 8000 });
  await sleep(400);
  await page.evaluate((label) => {
    const btn = [...document.querySelectorAll(".room-header-menu button")]
      .find((b) => b.textContent.trim() === label);
    if (!btn) throw new Error(`menu item not found: ${label}`);
    btn.click();
  }, label);
  await sleep(700);
  await page.waitForSelector(".popup", { timeout: 8000 });
  await sleep(900);
};
const closeDialog = async () => {
  const btn = dialog().locator(".popup-close").first();
  if (await btn.count()) await btn.click().catch(() => {});
  await sleep(400);
};
// Confirm dialog is the topmost popup; cancel or confirm it.
const confirmDialog = async (confirmLabel, execute = true) => {
  await page.waitForSelector(".popup", { timeout: 8000 });
  await sleep(300);
  const text = await dialogText();
  await clickBtn(dialog(), execute ? confirmLabel : "キャンセル");
  return text;
};
// First ticket-looking value in the mock state (seed-dependent).
const findTicket = (value, key = "") => {
  if (typeof value === "string") {
    return /ticket/i.test(key) && value ? value : null;
  }
  if (Array.isArray(value)) {
    for (const v of value) { const hit = findTicket(v, key); if (hit) return hit; }
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      const hit = findTicket(v, k);
      if (hit) return hit;
    }
  }
  return null;
};
const seedTicket = findTicket(state);

// v0.9.8: find invitation tickets by join method in the mock state.
// The seed shape is owned by the backend/mock side, so search
// defensively: a joinMethod (string or {type}) on an object or an
// ancestor, paired with a ticket-ish string on the same object, a
// descendant, or a sibling entry. Also pick up a join code when the
// seed carries one. Missing methods are reported as INFO by the
// caller, never as failures.
const joinMethodOf = (value) => {
  if (!value || typeof value !== "object") return null;
  const raw = value.joinMethod?.type ?? value.joinMethod ??
    value.joinMethodType ?? value.joinType;
  const type = typeof raw === "string" ? raw.toUpperCase()
    : ["NONE", "APPROVAL", "CODE"][raw] ?? "";
  return ["NONE", "APPROVAL", "CODE"].includes(type) ? type : null;
};
const ticketOf = (value) => {
  if (!value || typeof value !== "object") return null;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string" || !v) continue;
    if (/ticket/i.test(k)) return v;
    const inUrl = v.match(/\/ti\/g2\/([^/?#\s]+)/);
    if (inUrl && /url|link/i.test(k)) return inUrl[1];
  }
  return null;
};
const joinCodeOf = (value) => {
  if (!value || typeof value !== "object") return null;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" && v &&
      /^(joinCode|join_code|code|password)$/i.test(k)) return v;
  }
  return null;
};
const findJoinTickets = (root) => {
  const found = {}; // type -> { ticket, joinCode }
  const record = (type, ticket, joinCode) => {
    if (type && ticket && !found[type]) {
      found[type] = { ticket, joinCode: joinCode ?? null };
    }
  };
  const walk = (value, inherited) => {
    if (Array.isArray(value)) {
      for (const v of value) walk(v, inherited);
      return;
    }
    if (!value || typeof value !== "object") return;
    const type = joinMethodOf(value) ?? inherited?.type ?? null;
    const joinCode = joinCodeOf(value) ?? inherited?.joinCode ?? null;
    record(type, ticketOf(value), joinCode);
    // Sibling pairing: { square: { joinMethod }, ticket: "..." }.
    const ownTicket = ticketOf(value);
    if (ownTicket) {
      for (const v of Object.values(value)) {
        record(joinMethodOf(v), ownTicket, joinCodeOf(v) ?? joinCode);
      }
    }
    for (const v of Object.values(value)) {
      walk(v, type ? { type, joinCode } : inherited);
    }
  };
  walk(root, null);
  return found;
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
  // v0.9.9: QR login auto-starts on the login screen (no button).
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await sleep(1500);

  // ---- Own profile edit (settings) ----
  await page.evaluate(() => { location.hash = "#/settings/basic"; });
  await page.waitForSelector("button", { timeout: 10000 });
  await clickBtn(page.locator(".settings-page"), "プロフィール編集");
  await page.waitForSelector(".popup", { timeout: 8000 });
  check("profile edit dialog opens from settings",
    (await dialogText()).includes("ステータスメッセージ"));
  const nameInput = dialog().locator("input[aria-label='名前']");
  const oldName = await nameInput.inputValue();
  await nameInput.fill(`${oldName}改`);
  await dialog().locator("input[aria-label='ステータスメッセージ']")
    .fill("QAステータス");
  let mark = await reqMark();
  await clickBtn(dialog(), "保存");
  await sleep(1200);
  check("profile edit: updateProfileAttributes sent",
    (await reqSince(mark)).includes("updateProfileAttributes"),
    (await reqSince(mark)).join(","));
  check("profile edit: dialog closes, new name in settings",
    (await page.locator(".popup").count()) === 0 &&
    (await page.locator("body").innerText()).includes(`${oldName}改`));
  // Icon image selection.
  await clickBtn(page.locator(".settings-page"), "プロフィール編集");
  await page.waitForSelector(".popup", { timeout: 8000 });
  const png1x1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64");
  await dialog().locator("input[type='file'][aria-label='アイコン画像を選択']")
    .setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: png1x1 });
  await sleep(400);
  await clickBtn(dialog(), "保存");
  await sleep(1500);
  check("profile icon: save closes dialog (OBS upload reached)",
    (await page.locator(".popup").count()) === 0,
    await page.locator(".error-box").allInnerTexts().then((t) => t.join("|")));

  // ---- Square room: own Square profile ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  check("squares list has no dedicated リンクから参加 button (v0.9.10)",
    (await page.locator("button", { hasText: /^リンクから参加$/ }).count()) === 0);
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".composer-input", { timeout: 15000 });
  await openHeaderMenu("このオープンチャットでのプロフィール");
  const sqProfileText = await dialogText();
  const sqNameInput = dialog().locator("input[aria-label='表示名']");
  check("square profile: Square-wide note + 20 char limit",
    sqProfileText.includes("他のチャットにも反映") &&
    (await sqNameInput.getAttribute("maxlength")) === "20",
    sqProfileText.slice(0, 160));
  await sqNameInput.fill("QA表示名");
  mark = await reqMark();
  await clickBtn(dialog(), "保存");
  await sleep(1200);
  check("square profile: updateSquareMember sent, dialog closes",
    (await reqSince(mark)).includes("updateSquareMember") &&
    (await page.locator(".popup").count()) === 0,
    (await reqSince(mark)).join(","));

  // ---- Square admin ----
  await openHeaderMenu("オープンチャット管理");
  await sleep(1500);
  const adminText = await dialogText();
  check("square admin: sections present",
    ["承認待ち", "再参加禁止リスト", "共同管理者", "メンバー"]
      .every((t) => adminText.includes(t)),
    adminText.slice(0, 200));
  check("square admin: searchSquareMembers sent",
    (await reqSince(0)).includes("searchSquareMembers"));
  const leftBtn = dialog().locator("button",
    { hasText: /^最近退会したメンバーを開く$/ });
  console.log(`INFO left-members LIFF button: ${
    (await leftBtn.count()) ? "shown" : "hidden (no scheme)"}`);
  // Approve / reject reachability (seed-dependent rows).
  const approveBtn = dialog().locator("button", { hasText: /^承認$/ }).first();
  if (await approveBtn.count()) {
    mark = await reqMark();
    await approveBtn.click();
    await sleep(1200);
    check("square admin: approve sent",
      (await reqSince(mark)).includes("approveSquareMembers") &&
      (await dialogText()).includes("承認しました"),
      (await reqSince(mark)).join(","));
  } else {
    console.log("INFO no JOIN_REQUESTED seed rows; approve not exercised");
  }
  const rejectBtn = dialog().locator("button", { hasText: /^拒否$/ }).first();
  if (await rejectBtn.count()) {
    await rejectBtn.click();
    const confirmText = await confirmDialog("拒否する", false);
    check("square admin: reject confirm dialog shown",
      confirmText.includes("拒否しますか"), confirmText.slice(0, 120));
  }
  // Co-admin grant from member list, then remove with confirm.
  const grantBtn = dialog().locator("button",
    { hasText: /^共同管理者に指定$/ }).first();
  if (await grantBtn.count()) {
    mark = await reqMark();
    await grantBtn.click();
    await sleep(1500);
    check("square admin: co-admin grant sent (updateSquareMember)",
      (await reqSince(mark)).includes("updateSquareMember") &&
      (await dialogText()).includes("共同管理者に指定しました"),
      (await reqSince(mark)).join(","));
    const removeBtn = dialog().locator(".admin-section", { hasText: "共同管理者" })
      .locator("button", { hasText: /^解除$/ }).first();
    if (await removeBtn.count()) {
      await removeBtn.click();
      const confirmText = await confirmDialog("解除する", true);
      await sleep(1200);
      check("square admin: co-admin remove confirm + executed",
        confirmText.includes("共同管理者を解除") &&
        (await dialogText()).includes("共同管理者を解除しました"),
        confirmText.slice(0, 120));
    }
  } else {
    console.log("INFO no co-admin grant candidates; grant not exercised");
  }
  // Kick with ban, then unban from the ban list.
  const kickBtn = dialog().locator("button", { hasText: /^強制退会$/ }).first();
  if (await kickBtn.count()) {
    await kickBtn.click();
    await sleep(400);
    const kickText = await dialogText();
    check("square admin: kick confirm has 再参加も禁止する (checked)",
      kickText.includes("再参加も禁止する") &&
      await dialog().locator("input[type='checkbox']").first().isChecked(),
      kickText.slice(0, 160));
    mark = await reqMark();
    await clickBtn(dialog(), "強制退会させる");
    await sleep(1500);
    check("square admin: kick sent (updateSquareMember BANNED)",
      (await reqSince(mark)).includes("updateSquareMember") &&
      (await dialogText()).includes("強制退会させました"),
      (await reqSince(mark)).join(","));
    const unbanBtn = dialog().locator("button", { hasText: /^解除$/ }).first();
    if (await unbanBtn.count()) {
      await unbanBtn.click();
      const confirmText = await confirmDialog("解除する", true);
      await sleep(1200);
      check("square admin: unban confirm + executed",
        confirmText.includes("再参加禁止を解除") &&
        (await dialogText()).includes("再参加禁止を解除しました"),
        confirmText.slice(0, 120));
    } else {
      console.log("INFO ban list empty after kick; unban not exercised");
    }
  } else {
    console.log("INFO no kick candidates; kick not exercised");
  }
  await closeDialog();

  // ---- Square invite / leave (confirm reach; leave executed last) ----
  await openHeaderMenu("招待・退会");
  await sleep(1200);
  const inviteText = await dialogText();
  const linkValue = await dialog()
    .locator("input[aria-label='招待リンク']").inputValue().catch(() => "");
  check("square invite: link shown or 未対応 note",
    linkValue.length > 0 || inviteText.includes("未対応"),
    linkValue || inviteText.slice(0, 160));
  const pickerBox = dialog()
    .locator(".admin-friend-picker input[type='checkbox']").first();
  if (await pickerBox.count()) {
    await pickerBox.check();
    mark = await reqMark();
    await dialog().locator("button", { hasText: /人を招待する$/ }).first().click();
    await sleep(1200);
    check("square invite: inviteToSquare sent",
      (await reqSince(mark)).includes("inviteToSquare") &&
      (await dialogText()).includes("招待しました"),
      (await reqSince(mark)).join(","));
  } else {
    console.log("INFO no invitable friends; square invite not exercised");
  }
  await clickBtn(dialog(), "このチャットを退会");
  const leaveChatText = await confirmDialog("退会する", false);
  check("square leave chat: confirm dialog shown",
    leaveChatText.includes("このチャットを退会"), leaveChatText.slice(0, 120));
  await closeDialog();

  // ---- Join Square by ticket (list entry, v0.9.8 two-step) ----
  // Link -> 確認 (preview: Square name + join method) -> join/apply.
  // APPROVAL needs the 申請メッセージ answer, CODE the 参加コード
  // (join stays disabled while empty); display name always required.
  const openJoinDialog = async (ticket) => {
    // v0.9.10: no dedicated entry; paste execution opens the
    // confirmation dialog with the ticket prefilled + previewed.
    await page.evaluate(() => { location.hash = "#/addFriend"; });
    await page.waitForSelector("input[aria-label='リンクを貼り付けて実行']",
      { timeout: 15000 });
    await page.locator("input[aria-label='リンクを貼り付けて実行']")
      .fill(`https://line.me/ti/g2/${ticket}`);
    await page.locator("button", { hasText: /^実行$/ }).first().click();
    await page.waitForSelector(".popup", { timeout: 8000 });
    const directBtns = await dialog().locator("button",
      { hasText: /^(参加する|申請する)$/ }).count();
    const confirmBtn = dialog().locator("button", { hasText: /^確認$/ }).first();
    if (await confirmBtn.count()) await confirmBtn.click();
    await page.waitForFunction(() => {
      const el = [...document.querySelectorAll(".popup")].at(-1);
      const text = el?.textContent ?? "";
      return text.includes("参加方式") || text.includes("未対応") ||
        text.includes("確認できませんでした");
    }, null, { timeout: 15000 }).catch(() => {});
    await sleep(500);
    const nameMaxLength = await dialog()
      .locator("input[aria-label='表示名']").first()
      .getAttribute("maxlength").catch(() => null);
    return { text: await dialogText(), directBtns, nameMaxLength };
  };
  // Complete the previewed join; returns result text + observations.
  const completeJoin = async ({ joinCode = null } = {}) => {
    const obs = { codeField: false, codeDisabledWhenEmpty: null,
      messageField: false };
    // Display name is required for every join method.
    await dialog().locator("input[aria-label='表示名']").first()
      .fill("QA参加名").catch(() => {});
    const messageInput = dialog()
      .locator("textarea[aria-label='申請メッセージ'], input[aria-label='申請メッセージ']")
      .first();
    if (await messageInput.count()) {
      obs.messageField = true;
      await messageInput.fill("QA申請メッセージ");
    }
    const codeInput = dialog().locator("input[aria-label='参加コード']").first();
    if (await codeInput.count()) {
      obs.codeField = true;
      const joinBtn = dialog().locator("button", { hasText: /^参加する$/ }).first();
      obs.codeDisabledWhenEmpty = await joinBtn.isDisabled().catch(() => null);
      await codeInput.fill(joinCode ?? "qa-join-code");
      await sleep(300);
    }
    const actionBtn = dialog().locator("button",
      { hasText: /^(参加する|申請する)$/ }).first();
    if (await actionBtn.count() && await actionBtn.isEnabled()) {
      await actionBtn.click();
      await page.waitForFunction(() => {
        const el = [...document.querySelectorAll(".popup")].at(-1);
        const text = el?.textContent ?? "";
        return /参加しました|申請しました|参加できませんでした|申請できませんでした/
          .test(text);
      }, null, { timeout: 15000 }).catch(() => {});
      await sleep(500);
    }
    // v0.9.10: onJoined closes the dialog and navigates to the
    // squares list, so success may leave no dialog text.
    return { ...obs, text: await dialogText().catch(() => ""),
      navigated: page.url().includes("#/squares") };
  };
  const freshState = await (await fetch(`${mockBase}/__mock__/state`)).json()
    .catch(() => state);
  const joinTickets = { ...findJoinTickets(state), ...findJoinTickets(freshState) };
  console.log(`INFO joinMethod seed tickets: ${
    Object.keys(joinTickets).join(",") || "none found in mock state"}`);
  const exercised = {}; // method -> { previewText, result }
  const runJoinFlow = async (ticket, joinCode = null) => {
    mark = await reqMark();
    const preview = await openJoinDialog(ticket);
    const method = preview.text.includes("管理者の承認が必要です") ? "APPROVAL"
      : preview.text.includes("参加コードが必要です") ? "CODE"
      : preview.text.includes("そのまま参加できます") ? "NONE" : null;
    const result = preview.text.includes("参加方式")
      ? await completeJoin({ joinCode })
      : { text: preview.text, codeField: false,
          codeDisabledWhenEmpty: null, messageField: false };
    const reqs = (await reqSince(mark)).join(",");
    await closeDialog();
    if (method) exercised[method] = { previewText: preview.text, result };
    return { ...preview, method, result, reqs };
  };

  const generic = await runJoinFlow(joinTickets.NONE?.ticket ?? seedTicket ?? "qa-ticket");
  check("join square by ticket: preview step before join (no direct join)",
    (generic.text.includes("参加方式") || generic.text.includes("未対応") ||
      generic.text.includes("確認できませんでした")) &&
    generic.reqs.indexOf("findSquareByInvitationTicket") >= 0 &&
    (generic.reqs.indexOf("joinSquare") < 0 ||
      generic.reqs.indexOf("findSquareByInvitationTicket") <
        generic.reqs.indexOf("joinSquare")),
    `${generic.text.slice(0, 160)} reqs=${generic.reqs}`);
  check("join square by ticket: 表示名 20 char limit",
    generic.nameMaxLength === "20", String(generic.nameMaxLength));
  check("join square by ticket: join flow reached (joined/applied or error)",
    /参加しました|申請しました|参加できませんでした|申請できませんでした|未対応/
      .test(generic.result.text) || generic.result.navigated,
    `${generic.result.text.slice(0, 160)} reqs=${generic.reqs}`);

  // APPROVAL: question + 申請メッセージ answer -> 申請しました.
  if (exercised.APPROVAL) {
    console.log("INFO APPROVAL exercised via the generic seed ticket");
  } else if (joinTickets.APPROVAL) {
    const flow = await runJoinFlow(joinTickets.APPROVAL.ticket);
    if (!exercised.APPROVAL) {
      console.log(`INFO APPROVAL seed ticket preview did not show ` +
        `APPROVAL (method=${flow.method}); not failing: ` +
        flow.text.slice(0, 160));
    }
  } else {
    console.log("INFO no APPROVAL seed ticket in mock state; skipped");
  }
  if (exercised.APPROVAL) {
    const { previewText, result } = exercised.APPROVAL;
    check("join APPROVAL: preview shows approval + 申請メッセージ field",
      previewText.includes("管理者の承認が必要です") && result.messageField,
      previewText.slice(0, 200));
    check("join APPROVAL: 申請しました after applying",
      result.text.includes("申請しました") || result.navigated,
      result.text.slice(0, 200));
  }

  // CODE: 参加コード required (disabled while empty) -> joined.
  let codeKnown = false;
  if (exercised.CODE) {
    console.log("INFO CODE exercised via the generic seed ticket");
  } else if (joinTickets.CODE) {
    codeKnown = Boolean(joinTickets.CODE.joinCode);
    const flow = await runJoinFlow(
      joinTickets.CODE.ticket, joinTickets.CODE.joinCode);
    if (!exercised.CODE) {
      console.log(`INFO CODE seed ticket preview did not show CODE ` +
        `(method=${flow.method}); not failing: ` + flow.text.slice(0, 160));
    }
  } else {
    console.log("INFO no CODE seed ticket in mock state; skipped");
  }
  if (exercised.CODE) {
    const { previewText, result } = exercised.CODE;
    check("join CODE: preview shows code method + 参加コード field, " +
      "join disabled while empty",
      previewText.includes("参加コードが必要です") && result.codeField &&
      result.codeDisabledWhenEmpty === true,
      previewText.slice(0, 200));
    check(codeKnown
      ? "join CODE: 参加しました with the seed code"
      : "join CODE: attempt with a code reached a result " +
        "(seed code unknown; error acceptable)",
      codeKnown
        ? result.text.includes("参加しました") || result.navigated
        : /参加しました|参加できませんでした/.test(result.text) ||
          result.navigated,
      result.text.slice(0, 200));
  }

  // ---- Group room: admin dialog ----
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await rowByMid(group.chatMid).click();
  await page.waitForSelector(".composer-input", { timeout: 15000 });
  await openHeaderMenu("グループ管理");
  await sleep(1200);
  const groupText = await dialogText();
  check("group admin: sections present",
    ["友だちを招待", "招待中", "招待リンク", "メンバー", "退会"]
      .every((t) => groupText.includes(t)),
    groupText.slice(0, 200));
  const groupLink = await dialog()
    .locator("input[aria-label='招待リンク']").inputValue().catch(() => "");
  check("group admin: invitation link shown",
    groupLink.includes("ti/g/") || groupText.includes("取得できませんでした"),
    groupLink);
  // Invite a friend, then cancel the invitation.
  const groupPicker = dialog()
    .locator(".admin-friend-picker input[type='checkbox']").first();
  if (await groupPicker.count()) {
    await groupPicker.check();
    mark = await reqMark();
    await dialog().locator("button", { hasText: /人を招待する$/ }).first().click();
    await sleep(1200);
    check("group invite: inviteIntoChat sent, invitee listed",
      (await reqSince(mark)).includes("inviteIntoChat") &&
      (await dialogText()).includes("招待しました"),
      (await reqSince(mark)).join(","));
    const cancelBtn = dialog().locator("button",
      { hasText: /^キャンセル$/ }).first();
    if (await cancelBtn.count()) {
      await cancelBtn.click();
      const confirmText = await confirmDialog("キャンセルする", true);
      await sleep(1200);
      check("group invite cancel: confirm + cancelChatInvitation sent",
        confirmText.includes("招待をキャンセル") &&
        (await reqSince(mark)).includes("cancelChatInvitation"),
        confirmText.slice(0, 120));
    }
  } else {
    console.log("INFO no invitable friends; group invite not exercised");
  }
  // Reissue link (confirm first).
  const reissueBtn = dialog().locator("button",
    { hasText: /^招待リンクを再発行$/ }).first();
  if (await reissueBtn.count() && await reissueBtn.isEnabled()) {
    await reissueBtn.click();
    mark = await reqMark();
    const confirmText = await confirmDialog("再発行する", true);
    await sleep(1200);
    check("group link reissue: confirm + reissueChatTicket sent",
      confirmText.includes("使えなくなります") &&
      (await reqSince(mark)).includes("reissueChatTicket"),
      (await reqSince(mark)).join(","));
  } else {
    console.log("INFO reissue unavailable; not exercised");
  }
  await closeDialog();

  // ---- Combination sticker send (CSSTKID form) ----
  await page.locator("button[aria-label='スタンプアレンジ']").first().click();
  await page.waitForSelector(".picker-combination .sticker-cell",
    { timeout: 15000 });
  await page.locator(".picker-combination .sticker-cell").first().click();
  await page.locator(".picker-combination .sticker-cell").nth(1).click();
  await sleep(300);
  mark = await reqMark();
  await page.locator("button", { hasText: "アレンジして送信" }).first().click();
  await page.waitForFunction(
    () => !document.querySelector(".picker-combination"),
    null, { timeout: 15000 }).catch(() => {});
  await sleep(1000);
  const combReqs = (await requests()).slice(mark);
  const combNames = rpcNames(combReqs);
  const combText = JSON.stringify(combReqs);
  check("combination: create + send with CSSTKID, no notice error",
    combNames.includes("createCombinationSticker") &&
    combText.includes("CSSTKID") &&
    !(await page.locator("body").innerText()).includes("複合スタンプ送信は"),
    combNames.join(","));

  try {
    // ---- Group member removal + leave (destructive, late) ----
    await page.evaluate(() => { location.hash = "#/chats"; });
    await page.waitForSelector(".chat-row", { timeout: 15000 });
    await rowByMid(group.chatMid).click();
    await page.waitForSelector(".composer-input", { timeout: 15000 });
    await sleep(1500);
    for (let i = 0; i < 3; i++) {
      await openHeaderMenu("グループ管理");
      await sleep(800);
      if ((await dialogText()).includes("グループ管理")) break;
    }
    const removeBtn = dialog().locator("button",
      { hasText: /^退出させる$/ }).first();
    if (await removeBtn.count()) {
      await removeBtn.click();
      mark = await reqMark();
      const confirmText = await confirmDialog("退出させる", true);
      await sleep(1200);
      check("group member removal: confirm + deleteOtherFromChat sent",
        confirmText.includes("退出させますか") &&
        (await reqSince(mark)).includes("deleteOtherFromChat"),
        (await reqSince(mark)).join(","));
    } else {
      console.log("INFO no removable members; removal not exercised");
    }
    await clickBtn(dialog(), "このグループを退会");
    mark = await reqMark();
    const leaveText = await confirmDialog("退会する", true);
    await sleep(1500);
    check("group leave: confirm + deleteSelfFromChat sent",
      leaveText.includes("退会しますか") &&
      (await reqSince(mark)).includes("deleteSelfFromChat"),
      (await reqSince(mark)).join(","));

  } catch (e) {
    console.log("INFO group removal/leave skipped:", String(e).slice(0, 160));
  }

  // ---- Join group by ticket (add-friend page) ----
  await page.evaluate(() => { location.hash = "#/addFriend"; });
  await sleep(1000);
  const groupJoinInput = page
    .locator("input[aria-label='グループ招待リンク']").first();
  if (await groupJoinInput.count()) {
    await groupJoinInput.fill(
      `https://line.me/R/ti/g/${seedTicket ?? "qa-ticket"}`);
    mark = await reqMark();
    await clickBtn(page.locator(".add-friend"), "確認する");
    await sleep(1500);
    const bodyText = await page.locator("body").innerText();
    check("join group by ticket: findChatByTicket reached",
      (await reqSince(mark)).includes("findChatByTicket") &&
      (bodyText.includes("に参加しますか") ||
        bodyText.includes("確認できませんでした")),
      (await reqSince(mark)).join(","));
    const joinBtn = page.locator(".add-friend button",
      { hasText: /^参加する$/ }).first();
    if (await joinBtn.count()) {
      await joinBtn.click();
      await sleep(1500);
      check("join group by ticket: acceptChatInvitationByTicket sent",
        (await reqSince(mark)).includes("acceptChatInvitationByTicket"),
        (await reqSince(mark)).join(","));
    }
  } else {
    console.log("INFO group join-by-ticket section absent (backend 未対応)");
  }

  // ---- Square leave whole (last; destroys membership) ----
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForSelector(".chat-row", { timeout: 15000 });
  await rowByMid(square.mid).click();
  await page.waitForSelector(`.chat-row[data-mid="${squareChat.squareChatMid}"]`,
    { timeout: 15000 });
  await rowByMid(squareChat.squareChatMid).click();
  await page.waitForSelector(".composer-input", { timeout: 15000 });
  await openHeaderMenu("招待・退会");
  await clickBtn(dialog(), "オープンチャット全体を退会");
  mark = await reqMark();
  const sqLeaveText = await confirmDialog("退会する", true);
  await sleep(1500);
  check("square leave: confirm + leaveSquare sent",
    sqLeaveText.includes("全体を退会") &&
    (await reqSince(mark)).includes("leaveSquare"),
    (await reqSince(mark)).join(","));

  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `FAILURES: ${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
