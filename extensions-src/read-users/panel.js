"use strict";
// Records message.read events: reads[chatMid][messageId] = [{mid, at}]
// A read receipt means "read up to messageId", so a reader is also counted
// for earlier messages when displaying (message ids compare as BigInt when
// numeric, else by recorded order).
let context = null;

async function loadReads() {
  return (await lineext.storage.get("reads")) || {};
}
async function saveReads(reads) {
  await lineext.storage.set("reads", reads);
}

lineext.on("message.read", async ({ chatMid, messageId, readerMid, at }) => {
  if (!chatMid || !readerMid) return;
  const reads = await loadReads();
  const byMessage = (reads[chatMid] = reads[chatMid] || {});
  const key = messageId || "_latest";
  const list = (byMessage[key] = byMessage[key] || []);
  if (!list.some((r) => r.mid === readerMid)) list.push({ mid: readerMid, at: at || Date.now() });
  // Keep storage bounded: last 200 message keys per chat.
  const keys = Object.keys(byMessage);
  if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete byMessage[k];
  await saveReads(reads);
  if (context && context.chatMid === chatMid) render();
});

lineext.on("button.clicked", async ({ context: ctx }) => {
  context = ctx;
  await lineext.ui.openPanel();
  render();
});

function idLte(a, b) {
  try { return BigInt(a) <= BigInt(b); } catch { return a <= b; }
}

async function render() {
  const status = document.getElementById("status");
  const listEl = document.getElementById("list");
  listEl.textContent = "";
  if (!context || !context.chatMid) {
    status.textContent = "メッセージのメニュー「既読ユーザー」から開いてください。";
    return;
  }
  const reads = await loadReads();
  const byMessage = reads[context.chatMid] || {};
  const readers = new Map();
  for (const [messageId, list] of Object.entries(byMessage)) {
    if (context.messageId && messageId !== "_latest" && !idLte(context.messageId, messageId)) continue;
    for (const r of list) if (!readers.has(r.mid)) readers.set(r.mid, r);
  }
  // Resolve display names.
  const names = new Map();
  try {
    for (const f of await lineext.friends.list()) names.set(f.mid, f.displayName);
  } catch {}
  try {
    for (const m of await lineext.talk.listMembers(context.chatMid)) names.set(m.mid, m.displayName);
  } catch {}
  status.textContent = readers.size
    ? `既読 ${readers.size}人`
    : "このメッセージの既読記録はまだありません（拡張インストール後の既読イベントのみ記録されます）。";
  for (const r of readers.values()) {
    const row = document.createElement("div");
    row.className = "reader";
    const left = document.createElement("span");
    left.textContent = names.get(r.mid) || r.mid.slice(0, 12);
    const mid = document.createElement("span");
    mid.className = "mid";
    mid.textContent = new Date(r.at).toLocaleTimeString();
    row.append(left, mid);
    listEl.append(row);
  }
}

lineext.ready().then(render);
