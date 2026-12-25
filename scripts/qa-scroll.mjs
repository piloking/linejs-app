// QA: talk-room scroll vs stick-to-bottom ("常に最新") conflict.
// User report 2026-12-21: scrolling up in the talk room gets pulled
// back to the bottom. Real backend path (linejs) against
// legy-mock-proxy; dist/ served as-is with non-static paths proxied
// to the mock (same harness shape as qa-events.mjs).
// Checks: initial bottom, slow touch drag (2px x20) and pointerdown
// hold (scrollbar-drag equivalent) escape without scrollRef-init-
// bottom re-firing (2026-12-25 inline-ref bug), small-step wheel-up
// escapes and stays, incoming message while detached keeps position,
// viewport resize while detached keeps position, returning to bottom
// resumes follow, own send jumps to bottom, loadOlder prepend keeps
// position. Square room: initial bottom + wheel/pointer escape.
// Usage: node scripts/qa-scroll.mjs [mockPort]. No screenshots.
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
if (!(await portFree(mockPort))) mockPort = 18917;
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
const ken = state.friends[1];
const square = state.squares[0];
const squareChat = state.squareChats.find((c) => c.squareMid === square.mid);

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

const inject = async (body) => {
  const r = await fetch(`${mockBase}/__mock__/inject-message`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(`inject failed: ${JSON.stringify(j)}`);
};

const { browser, page } = await launchQaBrowser();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
// scrollRef-init-bottom must fire only on initial mount, never while
// the user is scrolling up slowly (inline-ref re-invocation bug).
let initBottomCount = 0;
const scrollDebugLog = [];
page.on("console", (msg) => {
  const text = msg.text();
  if (!text.includes("[scroll-debug]")) return;
  scrollDebugLog.push(text);
  if (text.includes("scrollRef-init-bottom")) initBottomCount++;
});

const pos = () => page.evaluate(() => {
  const el = document.querySelector(".room-scroll");
  if (!el) return null;
  return {
    scrollTop: Math.round(el.scrollTop),
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    distBottom: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
  };
});
const uniq = (tag) => `QAスクロール${tag}-${Date.now().toString(36)}`;
// Blank below the last rendered item: spacer bottom minus last
// virtual-item bottom. Only normal padding may remain, so this
// (inside the spacer) must be ~0 when settled at the bottom.
const blankPx = () => page.evaluate(() => {
  const spacer = document.querySelector(".room-scroll .virtual-spacer");
  const items = document.querySelectorAll(".room-scroll .virtual-item");
  if (!spacer || !items.length) return null;
  const last = items[items.length - 1];
  return Math.round(spacer.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom);
});
const checkBlank = async (name) => {
  const b = await blankPx();
  check(name, b !== null && Math.abs(b) <= 2, `blankPx=${b}`);
  if (b !== null && Math.abs(b) > 2) {
    const dbg = await page.evaluate(() => {
      const spacer = document.querySelector(".room-scroll .virtual-spacer");
      const win = document.querySelector(".room-scroll .virtual-window");
      const items = [...document.querySelectorAll(".room-scroll .virtual-item")];
      return {
        spacerH: spacer?.offsetHeight,
        transform: win?.style.transform,
        windowH: win?.offsetHeight,
        itemHs: items.map((i) => i.offsetHeight),
        sumItemH: items.reduce((a, i) => a + i.offsetHeight, 0),
      };
    });
    console.log(`  blank debug ${JSON.stringify(dbg)}`);
  }
};

// Slow upward touch drag: synthetic TouchEvents (2px per move, below
// the old per-event detach threshold) with scrollTop linked, the
// exact shape that used to be snapped back by scrollRef-init-bottom.
const slowTouchUp = (steps, stepPx) => page.evaluate(async ({ steps, stepPx }) => {
  const el = document.querySelector(".room-scroll");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const fire = (type, y) => {
    const touch = new Touch({ identifier: 1, target: el, clientX: 200, clientY: y });
    el.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true,
      touches: type === "touchend" ? [] : [touch],
      changedTouches: [touch],
    }));
  };
  let y = 400;
  fire("touchstart", y);
  for (let i = 0; i < steps; i++) {
    y += stepPx;
    fire("touchmove", y);
    el.scrollTop -= stepPx;
    await wait(60);
  }
  fire("touchend", y);
  await wait(300);
}, { steps, stepPx });
// Scrollbar-drag equivalent: pointer held down while scrollTop moves
// up in small steps (interacting, but no wheel/touch detach).
const pointerHoldUp = (steps, stepPx) => page.evaluate(async ({ steps, stepPx }) => {
  const el = document.querySelector(".room-scroll");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
  for (let i = 0; i < steps; i++) {
    el.scrollTop -= stepPx;
    await wait(60);
  }
  const held = Math.round(el.scrollHeight - el.scrollTop - el.clientHeight);
  window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
  await wait(300);
  return held;
}, { steps, stepPx });
const returnToBottom = async () => {
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(600);
};

try {
  await page.goto(`${appBase}/`);
  await page.evaluate((endpoint) => {
    localStorage.clear();
    localStorage.setItem("linejs-app:settings", JSON.stringify({
      launchHost: new URL(endpoint).host, endpoint, legyMode: "never",
      legyEndpoint: "", device: "IOSIPAD",
      loginV3: "follow", obsMode: "disabled", obsProxyUrl: "",
      backendKind: "linejs",
    }));
  }, appBase);
  await page.goto(`${appBase}/`);
  await page.waitForSelector("text=QR", { timeout: 15000 });
  await page.locator("button", { hasText: "QRコードログイン" }).last().click();
  await page.waitForSelector(".chat-row", { timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.locator(`.chat-row[data-mid="${hana.mid}"]`).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1500); // DB instant + page load + measure settle

  let p = await pos();
  console.log(`initial ${JSON.stringify(p)}`);
  check("initial display at bottom", !!p && p.distBottom <= 48, `distBottom=${p?.distBottom}`);
  check("room is scrollable", !!p && p.scrollHeight > p.clientHeight + 600,
    `scrollHeight=${p?.scrollHeight} clientHeight=${p?.clientHeight}`);
  await checkBlank("no blank below last item (initial)");
  const initBottomBaseline = initBottomCount;
  console.log(`init-bottom count after initial mount=${initBottomBaseline}`);

  // Slow touch drag 2px x20 from the bottom: distBottom must grow to
  // ~40 and stay (cumulative detach), never snapped back to 0, and
  // scrollRef-init-bottom must not fire again.
  await slowTouchUp(20, 2);
  p = await pos();
  console.log(`after slow touch 2px x20 ${JSON.stringify(p)} init-bottom=${initBottomCount}`);
  check("slow touch drag escapes bottom (not snapped back)",
    !!p && p.distBottom >= 30, `distBottom=${p?.distBottom}`);
  check("no scrollRef-init-bottom during slow touch",
    initBottomCount === initBottomBaseline,
    `count ${initBottomBaseline}->${initBottomCount}`);

  // Pointerdown hold (scrollbar drag) 4px x10 from the bottom.
  await returnToBottom();
  p = await pos();
  check("back at bottom before pointer hold", !!p && p.distBottom <= 48,
    `distBottom=${p?.distBottom}`);
  const heldDist = await pointerHoldUp(10, 4);
  p = await pos();
  console.log(`after pointer hold 4px x10 heldDist=${heldDist} ${JSON.stringify(p)} init-bottom=${initBottomCount}`);
  check("pointerdown hold scroll-up not snapped back",
    heldDist >= 30 && !!p && p.distBottom >= 30,
    `heldDist=${heldDist} distBottom=${p?.distBottom}`);
  check("no scrollRef-init-bottom during pointer hold",
    initBottomCount === initBottomBaseline,
    `count ${initBottomBaseline}->${initBottomCount}`);

  // Small wheel steps from the bottom (10px x10).
  await returnToBottom();
  const roomBox = await page.locator(".room-scroll").boundingBox();
  await page.mouse.move(roomBox.x + roomBox.width / 2, roomBox.y + roomBox.height / 2);
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, -10);
    await page.waitForTimeout(70);
  }
  await page.waitForTimeout(600);
  p = await pos();
  console.log(`after wheel -10 x10 ${JSON.stringify(p)} init-bottom=${initBottomCount}`);
  check("small-step wheel-up escapes bottom", !!p && p.distBottom >= 60,
    `distBottom=${p?.distBottom}`);
  check("no scrollRef-init-bottom during small wheel",
    initBottomCount === initBottomBaseline,
    `count ${initBottomBaseline}->${initBottomCount}`);

  // Small-step wheel up: each step stays inside the old 80px atBottom
  // threshold, which is exactly how a trackpad user got pulled back.
  const box = await page.locator(".room-scroll").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 15; i++) {
    await page.mouse.wheel(0, -40);
    await page.waitForTimeout(90);
  }
  await page.waitForTimeout(900);
  p = await pos();
  console.log(`after wheel-up x15 ${JSON.stringify(p)}`);
  check("wheel-up escapes bottom and stays", !!p && p.distBottom > 300,
    `distBottom=${p?.distBottom}`);
  const detachedTop = p.scrollTop;

  // Incoming message while detached: position maintained, not snapped.
  const t1 = uniq("離脱中新着");
  await inject({ from: hana.mid, to: selfMid, text: t1 });
  await page.waitForTimeout(1800);
  p = await pos();
  console.log(`after inject while detached ${JSON.stringify(p)}`);
  check("incoming while detached keeps position",
    !!p && p.distBottom > 300 && Math.abs(p.scrollTop - detachedTop) < 120,
    `distBottom=${p?.distBottom} scrollTop ${detachedTop}->${p?.scrollTop}`);

  // Viewport resize while detached must not snap either.
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width, height: Math.max(420, vp.height - 160) });
  await page.waitForTimeout(700);
  p = await pos();
  console.log(`after resize while detached ${JSON.stringify(p)}`);
  check("resize while detached keeps position", !!p && p.distBottom > 200,
    `distBottom=${p?.distBottom}`);
  await page.setViewportSize(vp);
  await page.waitForTimeout(500);

  // Return to bottom -> follow resumes on next incoming.
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(600);
  p = await pos();
  check("scrolled back to bottom", !!p && p.distBottom <= 48, `distBottom=${p?.distBottom}`);
  const t2 = uniq("追従再開");
  await inject({ from: hana.mid, to: selfMid, text: t2 });
  const followed = await page.waitForFunction(
    (t) => document.body.innerText.includes(t), t2, { timeout: 15000 },
  ).then(() => true).catch(() => false);
  await page.waitForTimeout(800);
  p = await pos();
  console.log(`after inject while following ${JSON.stringify(p)}`);
  check("follow resumes at bottom (incoming rendered + pinned)",
    followed && !!p && p.distBottom <= 48, `distBottom=${p?.distBottom}`);
  await checkBlank("no blank below last item (after incoming)");

  // Detach again, then own send jumps to bottom.
  for (let i = 0; i < 15; i++) {
    await page.mouse.wheel(0, -40);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(700);
  p = await pos();
  check("detached again before own send", !!p && p.distBottom > 300,
    `distBottom=${p?.distBottom}`);
  const t3 = uniq("自分送信");
  await page.locator(".composer-input").click();
  await page.locator(".composer-input").fill(t3);
  await page.keyboard.press("Enter");
  const sent = await page.waitForFunction(
    (t) => document.body.innerText.includes(t), t3, { timeout: 15000 },
  ).then(() => true).catch(() => false);
  await page.waitForTimeout(800);
  p = await pos();
  console.log(`after own send ${JSON.stringify(p)}`);
  check("own send jumps to bottom", sent && !!p && p.distBottom <= 48,
    `distBottom=${p?.distBottom}`);

  // loadOlder: jump near top, older page prepends, no snap to bottom.
  const beforeOlder = await pos();
  // Capture the message at the viewport top before the prepend
  // resolves; after anchoring it must sit at the same offset.
  // (Pixel equality on scrollTop/distBottom does not hold: prepended
  // rows are estimated first, then measure-anchor corrects.)
  const anchorBefore = await page.evaluate(async () => {
    const el = document.querySelector(".room-scroll");
    el.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 200));
    const top = el.getBoundingClientRect().top;
    for (const row of document.querySelectorAll(".room-scroll .msg-row")) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > top) return { id: row.dataset.messageId, offset: Math.round(rect.top - top) };
    }
    return null;
  });
  await page.waitForTimeout(2500);
  p = await pos();
  console.log(`after scroll-to-top ${JSON.stringify(p)} before=${JSON.stringify(beforeOlder)}`);
  check("loadOlder prepends without snapping to bottom",
    !!p && p.scrollHeight > beforeOlder.scrollHeight && p.distBottom > 600,
    `scrollHeight ${beforeOlder.scrollHeight}->${p?.scrollHeight} distBottom=${p?.distBottom}`);
  // Prepend anchoring keeps the previously-top message at the same
  // viewport offset (load-older button removal may shift it a bit).
  console.log(scrollDebugLog.filter((l) => l.includes("prepend-anchor")).join("\n"));
  const anchorAfter = await page.evaluate((id) => {
    const el = document.querySelector(".room-scroll");
    const row = document.querySelector(`.room-scroll .msg-row[data-message-id="${id}"]`);
    if (!el || !row) return null;
    return Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
  }, anchorBefore?.id);
  check("loadOlder prepend keeps position (anchor message offset)",
    !!anchorBefore && anchorAfter !== null && Math.abs(anchorAfter - anchorBefore.offset) < 100,
    `anchor offset ${anchorBefore?.offset}->${anchorAfter}`);
  // Back to bottom after loadOlder + resize: still no blank.
  await page.evaluate(() => {
    const el = document.querySelector(".room-scroll");
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(700);
  const vp2 = page.viewportSize();
  await page.setViewportSize({ width: vp2.width, height: Math.max(420, vp2.height - 120) });
  await page.waitForTimeout(700);
  p = await pos();
  check("bottom kept after resize while following", !!p && p.distBottom <= 48,
    `distBottom=${p?.distBottom}`);
  await checkBlank("no blank below last item (after loadOlder + resize)");
  await page.setViewportSize(vp2);
  await page.waitForTimeout(500);
  // Whole talk-room session (scrolling, incoming, own send,
  // loadOlder, resizes): init-bottom fired only at initial mount.
  check("no scrollRef-init-bottom after initial mount (talk room)",
    initBottomCount === initBottomBaseline,
    `count ${initBottomBaseline}->${initBottomCount}`);
  if (initBottomCount !== initBottomBaseline) {
    console.log(scrollDebugLog.filter((l) => l.includes("scrollRef-init-bottom")).join("\n"));
  }

  // Image room (ken): bottom blank + wheel escape.
  await page.evaluate(() => { location.hash = "#/chats"; });
  await page.waitForSelector(".chat-row", { timeout: 10000 });
  await page.waitForTimeout(600);
  await page.locator(`.chat-row[data-mid="${ken.mid}"]`).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1500);
  p = await pos();
  console.log(`image room ${JSON.stringify(p)}`);
  await checkBlank("no blank below last item (image room)");

  // Open-chat room: same virtual list path.
  await page.evaluate(() => { location.hash = "#/squares"; });
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), square.name,
    { timeout: 20000 },
  );
  await page.waitForTimeout(800);
  await page.locator(`.chat-row[data-mid="${square.mid}"]`).first().click();
  await page.waitForFunction(
    (name) => document.body.innerText.includes(name), squareChat.name,
    { timeout: 15000 },
  );
  await page.waitForTimeout(600);
  await page.locator(`.chat-row[data-mid="${squareChat.squareChatMid}"]`).first().click();
  await page.waitForSelector(".msg-row", { timeout: 15000 });
  await page.waitForTimeout(1500);
  p = await pos();
  console.log(`square room ${JSON.stringify(p)}`);
  check("square room initial at bottom", !!p && p.distBottom <= 48,
    `distBottom=${p?.distBottom}`);
  await checkBlank("no blank below last item (square room)");
  if (p && p.scrollHeight > p.clientHeight + 400) {
    const sbox = await page.locator(".room-scroll").boundingBox();
    await page.mouse.move(sbox.x + sbox.width / 2, sbox.y + sbox.height / 2);
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, -40);
      await page.waitForTimeout(70);
    }
    await page.waitForTimeout(800);
    p = await pos();
    check("square room wheel-up escapes and stays", !!p && p.distBottom > 200,
      `distBottom=${p?.distBottom}`);
    // Same TalkRoom component: pointer-hold slow scroll must not
    // snap back in the square room either.
    const squareInitBaseline = initBottomCount;
    await returnToBottom();
    const squareHeld = await pointerHoldUp(10, 4);
    p = await pos();
    check("square room pointer hold not snapped back",
      squareHeld >= 30 && !!p && p.distBottom >= 30,
      `heldDist=${squareHeld} distBottom=${p?.distBottom}`);
    check("no scrollRef-init-bottom during square pointer hold",
      initBottomCount === squareInitBaseline,
      `count ${squareInitBaseline}->${initBottomCount}`);
  }

  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
} finally {
  await browser.close().catch(() => {});
  server.close();
  mock.kill();
}
console.log(failures ? `FAILURES=${failures}` : "ALL PASS");
process.exit(failures ? 1 : 0);
