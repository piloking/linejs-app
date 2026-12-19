"use strict";
// Suppress read receipts; flush them when the user replies in that chat.
// pending: { chatMid: messageId } (latest suppressed message per chat)
let myMid = null;
const memberCache = new Map();

async function exceptions() {
  const opts = await lineext.optionsApi.getAll();
  return new Set(opts.exceptionMids || []);
}

async function isException(chatMid) {
  const set = await exceptions();
  if (set.size === 0) return false;
  if (set.has(chatMid)) return true;
  // Group: exception if any member is listed.
  let members = memberCache.get(chatMid);
  if (!members) {
    try {
      members = (await lineext.talk.listMembers(chatMid)).map((m) => m.mid);
    } catch {
      members = [];
    }
    memberCache.set(chatMid, members);
    setTimeout(() => memberCache.delete(chatMid), 60000);
  }
  return members.some((mid) => set.has(mid));
}

lineext.hook("beforeMarkRead", async ({ chatMid, messageId }) => {
  if (await isException(chatMid)) return { action: "allow" };
  const pending = (await lineext.storage.get("pending")) || {};
  pending[chatMid] = messageId;
  await lineext.storage.set("pending", pending);
  return { action: "suppress" };
});

async function flush(chatMid) {
  const pending = (await lineext.storage.get("pending")) || {};
  const messageId = pending[chatMid];
  if (!messageId) return;
  delete pending[chatMid];
  await lineext.storage.set("pending", pending);
  // Extension-initiated markRead bypasses hooks (host guarantee).
  await lineext.talk.markRead(chatMid, messageId);
}

lineext.on("message.received", async ({ chatMid, message }) => {
  const opts = await lineext.optionsApi.getAll();
  if (opts.flushOnSend === false) return;
  if (!myMid) {
    try { myMid = (await lineext.profile.me()).mid; } catch { return; }
  }
  if (message && message.from === myMid) await flush(chatMid);
});
