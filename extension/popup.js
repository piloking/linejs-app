// Action popup: shows Talk / オープンチャット unread counts (kept
// separate, never summed), login / sync state from the
// service worker (which asks the app tab when one is open, else uses
// the last reported state), and dispatches button actions to it.
const $ = (id) => document.getElementById(id);
let state = { unreadTalk: 0, unreadSquare: 0, loggedIn: false, syncStopped: false, appTabOpen: false };

function render() {
  // Legacy state without the split counts: show its total as Talk
  // until the app tab reports (the worker migrates the same way).
  const talk = state.unreadTalk ?? state.unread ?? 0;
  const square = state.unreadSquare ?? 0;
  const fmt = (n) => (n > 999 ? "999+" : n);
  $("unread").innerHTML =
    `トーク <b>${fmt(talk)}</b> 件 / オープンチャット <b>${fmt(square)}</b> 件`;
  const parts = [state.loggedIn ? "ログイン中" : "未ログイン"];
  parts.push(state.syncStopped ? "同期停止中" : "同期中");
  if (!state.appTabOpen) parts.push("アプリタブ未起動（最後の状態）");
  $("state").textContent = parts.join(" / ");
  $("sync").textContent = state.syncStopped ? "再開" : "停止";
  $("auth").textContent = state.loggedIn ? "ログアウト" : "ログイン";
  $("auth").classList.toggle("danger", state.loggedIn);
}

async function refresh() {
  try {
    const res = await chrome.runtime.sendMessage({ type: "linejs-app:popup-state" });
    if (res?.ok) state = { ...state, ...res.state };
  } catch { /* worker unavailable; keep defaults */ }
  render();
}

async function act(action) {
  try {
    const res = await chrome.runtime.sendMessage({ type: "linejs-app:popup-action", action });
    if (res?.state) state = { ...state, ...res.state };
  } catch { /* ignore */ }
  if (action === "talk" || action === "square" || action === "settings" || action === "auth") {
    window.close();
    return;
  }
  render();
}

$("talk").addEventListener("click", () => void act("talk"));
$("square").addEventListener("click", () => void act("square"));
$("settings").addEventListener("click", () => void act("settings"));
$("sync").addEventListener("click", () => void act(state.syncStopped ? "resume" : "stop"));
$("auth").addEventListener("click", () => void act(state.loggedIn ? "logout" : "login"));
void refresh();
