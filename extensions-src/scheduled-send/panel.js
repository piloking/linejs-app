"use strict";
// Local-timer scheduled send. The panel iframe is kept alive while
// hidden, so a 1s interval here is the timer; nothing fires while
// the app is closed.
//
// Item: { id, kind: "talk"|"square", chatMid, chatName, text,
//         sendAt, status, error?, createdAt, sentAt? }
// status: "pending" (waiting) | "sending" | "overdue" | "failed"
//         | "sent"
// - "sending" is persisted BEFORE the send API call, so a restart
//   mid-send never auto-resends (double-send prevention). On
//   startup a leftover "sending" becomes "failed" (result unknown;
//   resend is the user's call).
// - On startup a "pending" item whose time has passed becomes
//   "overdue" and is NOT sent automatically; the user picks
//   今すぐ送信 or 破棄. Same when a past time is saved in the form.
// - While running, "pending" items fire when their time arrives.

let items = [];
let destinations = []; // {kind, chatMid, name}
let editingId = null;
let started = false;

// Serialize every mutation + send so storage writes and the send
// API never interleave (a tick and a button click cannot both send
// the same item).
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

async function persist() {
  await lineext.storage.set("schedules", items);
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function fmtDateTime(ts) {
  return new Date(ts).toLocaleString("ja-JP", {
    month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

function fmtRemaining(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d) return `あと${d}日${h}時間`;
  if (h) return `あと${h}時間${m}分`;
  if (m) return `あと${m}分${s}秒`;
  return `あと${s}秒`;
}

// datetime-local value (local time, second precision) for a timestamp.
function toLocalInput(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ------------------------------------------------------------ sending --
// Caller must go through enqueue(). No-op unless the item may send.
async function sendNow(item) {
  if (!item || item.status === "sending" || item.status === "sent") return;
  item.status = "sending";
  item.error = null;
  await persist(); // persisted before the API call: no double send
  renderList();
  try {
    if (item.kind === "square") {
      await lineext.square.sendText(item.chatMid, item.text);
    } else {
      await lineext.talk.sendText(item.chatMid, item.text);
    }
    item.status = "sent";
    item.sentAt = Date.now();
    await persist();
    await lineext.ui.toast(`予約送信しました: ${item.chatName}`).catch(() => {});
  } catch (e) {
    item.status = "failed";
    item.error = e instanceof Error ? e.message : String(e);
    await persist();
    await lineext.ui.toast(`予約送信に失敗しました: ${item.chatName}`).catch(() => {});
  }
  renderList();
}

function tick() {
  const now = Date.now();
  // Refresh countdowns without rebuilding the list (keeps focus).
  for (const el of document.querySelectorAll("[data-remaining]")) {
    const item = items.find((i) => i.id === el.dataset.remaining);
    if (item && item.status === "pending") {
      el.textContent = fmtRemaining(item.sendAt - now);
    }
  }
  const due = items.filter((i) => i.status === "pending" && i.sendAt <= now);
  for (const item of due) enqueue(() => sendNow(item));
}

// -------------------------------------------------------- destinations --
async function loadDestinations() {
  const dests = [];
  try {
    for (const chat of await lineext.talk.listChats()) {
      dests.push({
        kind: "talk",
        chatMid: chat.chatMid,
        name: chat.chatName || chat.name || chat.chatMid,
      });
    }
  } catch { /* talk list unavailable; square may still work */ }
  try {
    for (const chat of await lineext.square.listChats()) {
      dests.push({
        kind: "square",
        chatMid: chat.squareChatMid,
        name: chat.name || chat.squareChatMid,
      });
    }
  } catch { /* square list unavailable; talk may still work */ }
  destinations = dests;
  renderDestinations();
}

function destValue(kind, chatMid) {
  return `${kind}:${chatMid}`;
}

function renderDestinations(preset) {
  const select = document.getElementById("dest");
  const current = preset || select.value;
  select.textContent = "";
  for (const [kind, label] of [["talk", "トーク"], ["square", "オープンチャット"]]) {
    const group = destinations.filter((d) => d.kind === kind);
    if (!group.length) continue;
    const optgroup = document.createElement("optgroup");
    optgroup.label = label;
    for (const d of group) {
      const option = document.createElement("option");
      option.value = destValue(d.kind, d.chatMid);
      option.textContent = d.name;
      optgroup.append(option);
    }
    select.append(optgroup);
  }
  if (!destinations.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "宛先を取得できませんでした";
    select.append(option);
  }
  if (current && [...select.options].some((o) => o.value === current)) {
    select.value = current;
  }
}

// -------------------------------------------------------------- render --
const STATUS_LABEL = {
  pending: "予約中",
  sending: "送信中…",
  overdue: "期限超過",
  failed: "送信失敗",
  sent: "送信済み",
};

function actionButton(label, action, item) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.dataset.action = action;
  btn.addEventListener("click", () => onAction(action, item.id));
  return btn;
}

function renderList() {
  const listEl = document.getElementById("list");
  listEl.textContent = "";
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "予約はありません。";
    listEl.append(p);
    return;
  }
  const sorted = [...items].sort((a, b) => a.sendAt - b.sendAt);
  for (const item of sorted) {
    const row = document.createElement("div");
    row.className = "item";
    row.dataset.id = item.id;
    row.dataset.status = item.status;

    const head = document.createElement("div");
    head.className = "head";
    const dest = document.createElement("span");
    dest.className = "dest";
    dest.textContent = item.chatName;
    const status = document.createElement("span");
    status.className = `status ${item.status}`;
    status.textContent = STATUS_LABEL[item.status] || item.status;
    head.append(dest, status);
    if (item.status === "pending") {
      const remain = document.createElement("span");
      remain.className = "meta";
      remain.dataset.remaining = item.id;
      remain.textContent = fmtRemaining(item.sendAt - Date.now());
      head.append(remain);
    }
    row.append(head);

    const body = document.createElement("div");
    body.className = "body";
    body.textContent = item.text;
    row.append(body);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = item.status === "sent" && item.sentAt
      ? `${fmtDateTime(item.sentAt)} に送信（予定 ${fmtDateTime(item.sendAt)}）`
      : `予定 ${fmtDateTime(item.sendAt)}`;
    row.append(meta);

    if (item.status === "failed" && item.error) {
      const err = document.createElement("div");
      err.className = "error";
      err.textContent = item.error;
      row.append(err);
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    if (item.status === "overdue") {
      actions.append(actionButton("今すぐ送信", "send", item));
      actions.append(actionButton("編集", "edit", item));
      actions.append(actionButton("破棄", "delete", item));
    } else if (item.status === "failed") {
      actions.append(actionButton("再送", "send", item));
      actions.append(actionButton("編集", "edit", item));
      actions.append(actionButton("破棄", "delete", item));
    } else if (item.status === "pending") {
      actions.append(actionButton("編集", "edit", item));
      actions.append(actionButton("取消", "delete", item));
    } else if (item.status === "sent") {
      actions.append(actionButton("削除", "delete", item));
    }
    if (actions.children.length) row.append(actions);
    listEl.append(row);
  }
}

// ------------------------------------------------------------- actions --
function onAction(action, id) {
  const item = items.find((i) => i.id === id);
  if (!item) return;
  if (action === "send") {
    enqueue(() => sendNow(item));
  } else if (action === "delete") {
    enqueue(async () => {
      items = items.filter((i) => i.id !== id);
      if (editingId === id) resetForm();
      await persist();
      renderList();
    });
  } else if (action === "edit") {
    editingId = id;
    renderDestinations(destValue(item.kind, item.chatMid));
    document.getElementById("text").value = item.text;
    document.getElementById("when").value = toLocalInput(item.sendAt);
    document.getElementById("save").textContent = "変更を保存";
    document.getElementById("cancel-edit").hidden = false;
    showFormError("");
    document.getElementById("text").focus();
  }
}

function showFormError(message) {
  const el = document.getElementById("form-error");
  el.textContent = message;
  el.hidden = !message;
}

function resetForm() {
  editingId = null;
  document.getElementById("text").value = "";
  document.getElementById("when").value = toLocalInput(Date.now() + 10 * 60 * 1000);
  document.getElementById("save").textContent = "予約する";
  document.getElementById("cancel-edit").hidden = true;
  showFormError("");
}

function onSubmit(event) {
  event.preventDefault();
  const destRaw = document.getElementById("dest").value;
  const text = document.getElementById("text").value;
  const whenRaw = document.getElementById("when").value;
  const sendAt = whenRaw ? new Date(whenRaw).getTime() : NaN;
  const sep = destRaw.indexOf(":");
  const kind = sep > 0 ? destRaw.slice(0, sep) : "";
  const chatMid = sep > 0 ? destRaw.slice(sep + 1) : "";
  const dest = destinations.find((d) => d.kind === kind && d.chatMid === chatMid);
  if (!dest) return showFormError("宛先を選んでください。");
  if (!text.trim()) return showFormError("本文を入力してください。");
  if (!Number.isFinite(sendAt)) return showFormError("送信日時を入力してください。");
  showFormError("");
  const editing = editingId;
  enqueue(async () => {
    // A past time is never sent on save: it becomes 期限超過 and
    // waits for the user's 今すぐ送信 / 破棄, same as after restart.
    const status = sendAt <= Date.now() ? "overdue" : "pending";
    if (editing) {
      const item = items.find((i) => i.id === editing);
      if (!item || item.status === "sending" || item.status === "sent") return;
      Object.assign(item, {
        kind: dest.kind, chatMid: dest.chatMid, chatName: dest.name,
        text, sendAt, status, error: null,
      });
    } else {
      items.push({
        id: newId(), kind: dest.kind, chatMid: dest.chatMid,
        chatName: dest.name, text, sendAt, status,
        error: null, createdAt: Date.now(),
      });
    }
    await persist();
    resetForm();
    renderList();
    await lineext.ui.toast(
      status === "overdue"
        ? "時刻を過ぎているため「期限超過」として保存しました"
        : "予約しました",
    ).catch(() => {});
  });
}

// ---------------------------------------------------------------- init --
lineext.on("button.clicked", async ({ context }) => {
  await lineext.ui.openPanel().catch(() => {});
  const chatMid = context && (context.chatMid || context.squareChatMid);
  if (!chatMid) return;
  const kind = context.square || context.squareChatMid ? "square" : "talk";
  if (!destinations.some((d) => d.kind === kind && d.chatMid === chatMid)) {
    // Destination not in the loaded list yet (or no longer listed):
    // add it so the preset still works; name falls back to the mid
    // until the next list load resolves it.
    const name = (context.chat && (context.chat.chatName || context.chat.name)) ||
      (context.squareChat && context.squareChat.name) || chatMid;
    destinations.push({ kind, chatMid, name });
  }
  if (!editingId) renderDestinations(destValue(kind, chatMid));
  document.getElementById("text").focus();
});

lineext.on("panel.opened", () => {
  loadDestinations();
  renderList();
});

async function init() {
  if (started) return;
  started = true;
  const stored = await lineext.storage.get("schedules").catch(() => null);
  items = Array.isArray(stored) ? stored : [];
  const now = Date.now();
  let changed = false;
  for (const item of items) {
    if (item.status === "sending") {
      // Restarted mid-send: whether it was delivered is unknown.
      // Never auto-resend; the user decides via 再送.
      item.status = "failed";
      item.error = "送信中にアプリが終了したため、届いたか分かりません。再送すると二重に届く場合があります。";
      changed = true;
    } else if (item.status === "pending" && item.sendAt <= now) {
      item.status = "overdue";
      changed = true;
    }
  }
  if (changed) await persist();
  resetForm();
  renderList();
  await loadDestinations();
  renderList();
  setInterval(tick, 1000);
}

document.getElementById("form").addEventListener("submit", onSubmit);
document.getElementById("cancel-edit").addEventListener("click", resetForm);
lineext.ready().then(init);
