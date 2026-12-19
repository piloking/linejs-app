"use strict";
const MARKERS = /(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|^#{1,3}\s|^>\s|^\s*[-*]\s|\[[^\]]+\]\(https?:\/\/)/m;
lineext.hook("renderMessage", async ({ message, squareMessage, unsent }) => {
  // Unsent: preserved text comes from another extension (unsend-keep);
  // still ask the host to render it as Markdown.
  if (unsent) return { markdown: true };
  const msg = message || (squareMessage && squareMessage.message);
  const text = msg && msg.text;
  if (!text) return undefined;
  const opts = await lineext.optionsApi.getAll();
  if (opts.onlyWhenMarked !== false && !MARKERS.test(text)) return undefined;
  return { markdown: true };
});
