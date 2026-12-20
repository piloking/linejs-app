// Action popup: shows unread count / login / sync state from the
// service worker (which asks the app tab when one is open, else uses
// the last reported state), and dispatches button actions to it.
const $ = (id) => document.getElementById(id);
let state = { unread: 0, loggedIn: false, syncStopped: false, appTabOpen: false };

function render() {
  $("unread").innerHTML = `未読 <b>${state.unread > 999 ? "999+" : state.unread}</b> 件`;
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
  if (action === "talk" || action === "settings" || action === "auth") {
    window.close();
    return;
  }
  render();
}

$("talk").addEventListener("click", () => void act("talk"));
$("settings").addEventListener("click", () => void act("settings"));
$("sync").addEventListener("click", () => void act(state.syncStopped ? "resume" : "stop"));
$("auth").addEventListener("click", () => void act(state.loggedIn ? "logout" : "login"));
void refresh();
