"use strict";
// Save incoming messages; when one is unsent, renderMessage returns the
// saved text with a [取消済] badge. Only messages seen while this extension
// was running can be preserved.
async function save(chatMid, message) {
  if (!message || !message.id) return;
  const saved = (await lineext.storage.get("messages")) || {};
  saved[chatMid + ":" + message.id] = {
    text: message.text || "",
    contentType: message.contentType,
    from: message.from,
    at: Date.now(),
  };
  const opts = await lineext.optionsApi.getAll();
  const max = opts.maxSaved || 1000;
  const keys = Object.keys(saved);
  if (keys.length > max) {
    keys.sort((a, b) => saved[a].at - saved[b].at);
    for (const k of keys.slice(0, keys.length - max)) delete saved[k];
  }
  await lineext.storage.set("messages", saved);
}

lineext.on("message.received", ({ chatMid, message }) => save(chatMid, message));
lineext.on("square.message.received", ({ chatMid, squareMessage }) =>
  save(chatMid, squareMessage && squareMessage.message));

lineext.hook("renderMessage", async ({ chatMid, message, squareMessage, unsent }) => {
  if (!unsent) return undefined;
  const msg = message || (squareMessage && squareMessage.message);
  if (!msg) return undefined;
  const saved = (await lineext.storage.get("messages")) || {};
  const entry = saved[chatMid + ":" + msg.id];
  if (!entry) return { badges: ["取消済"] };
  const text = entry.text || ("[" + String(entry.contentType || "メッセージ") + "]");
  return { badges: ["取消済"], text };
});
