"use strict";
// Records read events for Talk groups and Square chats:
// reads[chatMid][messageId] = [{mid, at}] (Square: chatMid is the
// squareChatMid, mid is the squareMemberMid).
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

// Read receipts for one message arrive in a burst; serialize the
// load-modify-save cycle so concurrent events do not overwrite each other.
let recordQueue = Promise.resolve();
function recordRead(event) {
  recordQueue = recordQueue.then(() => recordReadNow(event)).catch(() => {});
  return recordQueue;
}

async function recordReadNow({ chatMid, messageId, readerMid, at, self }) {
  if (!chatMid || !readerMid || self) return;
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
}

lineext.on("message.read", recordRead);
lineext.on("square.message.read", recordRead);

lineext.on("button.clicked", async ({ context: ctx }) => {
  context = ctx;
  await lineext.ui.openPanel();
  render();
});

function idLte(a, b) {
  try { return BigInt(a) <= BigInt(b); } catch { return a <= b; }
}

function isSquareContext() {
  // Host sets context.square; fall back to the squareChatMid prefix
  // (m/t) for older hosts.
  return Boolean(context && (context.square || /^[mt]/.test(context.chatMid || "")));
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
  // Resolve display names. Square readers are squareMemberMids, resolved
  // via square.listMembers (SquareMember shape); Talk via friends/members.
  const names = new Map();
  if (isSquareContext()) {
    try {
      for (const m of await lineext.square.listMembers(context.chatMid)) {
        names.set(m.squareMemberMid, m.displayName);
      }
    } catch {}
  } else {
    try {
      for (const f of await lineext.friends.list()) names.set(f.mid, f.displayName);
    } catch {}
    try {
      for (const m of await lineext.talk.listMembers(context.chatMid)) names.set(m.mid, m.displayName);
    } catch {}
  }
  // The message's own readCount covers reads from before this extension
  // was installed; recorded readers may be fewer.
  const readCount = context.message && typeof context.message.readCount === "number"
    ? context.message.readCount
    : null;
  if (readers.size) {
    status.textContent = readCount !== null && readCount > readers.size
      ? `既読 ${readCount}人（うち記録あり ${readers.size}人）`
      : `既読 ${readers.size}人`;
  } else if (readCount) {
    status.textContent = `既読 ${readCount}人（拡張インストール前の既読のため、誰かは記録されていません）`;
  } else {
    status.textContent = "このメッセージの既読記録はまだありません（拡張インストール後の既読イベントのみ記録されます）。";
  }
  for (const r of [...readers.values()].sort((a, b) => a.at - b.at)) {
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
