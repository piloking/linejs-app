"use strict";
// Raw thrift viewer: button.clicked context -> debug.getRaw target ->
// JSON tree (expand/collapse, search, copy, download).
// Binary arrives as {$binary:{length,hex,base64}}, Int64 as
// {$int64:"..."}, chunks as [{$chunk:{length}}] (host-sanitized).
let current = null;
let currentLabel = "";
const expanded = new Set(["$"]);

function targetOf(context) {
  switch (context.location) {
    case "messageMenu":
      return { kind: "message", chatMid: context.chatMid, messageId: context.messageId, square: Boolean(context.square) };
    case "friendMenu":
    case "userMenu":
      return { kind: "user", mid: context.userMid };
    case "groupMenu":
      return { kind: "group", chatMid: context.chatMid };
    case "squareMenu":
      return { kind: "square", squareMid: context.squareMid };
    case "squareChatMenu":
      return { kind: "squareChat", squareChatMid: context.squareChatMid || context.chatMid, squareMid: context.squareMid };
    default:
      if (context.square) {
        return { kind: "squareChat", squareChatMid: context.chatMid, squareMid: context.squareMid };
      }
      return { kind: "chat", chatMid: context.chatMid };
  }
}

function displayValue(value) {
  const base64 = document.getElementById("binary-base64").checked;
  if (value && typeof value === "object" && value.$binary) {
    const b = value.$binary;
    return `[binary ${b.length} bytes ${base64 ? "base64" : "hex"}: ${base64 ? b.base64 : b.hex}${b.truncated ? "…" : ""}]`;
  }
  if (value && typeof value === "object" && value.$int64 !== undefined) return `${value.$int64}n`;
  if (value && typeof value === "object" && value.$chunk) return `[chunk ${value.$chunk.length} bytes]`;
  return null;
}

function render() {
  const tree = document.getElementById("tree");
  const query = document.getElementById("search").value.trim().toLowerCase();
  tree.textContent = "";
  if (current === null) return;
  const build = (value, path) => {
    const wrap = document.createElement("div");
    wrap.className = "node";
    const special = displayValue(value);
    if (special !== null || value === null || typeof value !== "object") {
      const span = document.createElement("span");
      span.className = typeof value === "string" ? "str" : "num";
      span.textContent = special !== null ? special : JSON.stringify(value);
      if (query && span.textContent.toLowerCase().includes(query)) span.className += " hit";
      wrap.append(span);
      return wrap;
    }
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v])
      : Object.entries(value);
    const isOpen = expanded.has(path) || Boolean(query);
    const toggle = document.createElement("span");
    toggle.className = "toggle";
    toggle.textContent = `${isOpen ? "▼" : "▶"} ${Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}`;
    toggle.addEventListener("click", () => {
      if (expanded.has(path)) expanded.delete(path); else expanded.add(path);
      render();
    });
    wrap.append(toggle);
    if (isOpen) {
      for (const [key, v] of entries) {
        const row = document.createElement("div");
        row.className = "node";
        const keyEl = document.createElement("span");
        keyEl.className = "key" + (query && key.toLowerCase().includes(query) ? " hit" : "");
        keyEl.textContent = `${key}: `;
        row.append(keyEl, build(v, `${path}.${key}`));
        wrap.append(row);
      }
    }
    return wrap;
  };
  tree.append(build(current, "$"));
}

lineext.on("button.clicked", async ({ context }) => {
  const status = document.getElementById("status");
  try {
    await lineext.ui.openPanel();
  } catch (e) {
    status.textContent = "パネルを開けませんでした: " + e.message;
    try { await lineext.ui.toast("生データ表示を開けませんでした: " + e.message); } catch {}
    return;
  }
  const target = targetOf(context);
  // Label with the target's own id: a squareChat target also carries
  // squareMid, which must not win over squareChatMid.
  const targetId = target.squareChatMid || target.chatMid || target.mid || target.squareMid || "";
  currentLabel = `${target.kind} ${targetId}`;
  // Drop the previous target's tree so a slow/failed fetch never leaves
  // stale data under the new label.
  current = null;
  render();
  status.textContent = `取得中: ${currentLabel}`;
  try {
    current = await lineext.debug.getRaw(target);
    expanded.clear();
    expanded.add("$");
    status.textContent = currentLabel;
    render();
  } catch (e) {
    status.textContent = "取得できませんでした: " + e.message;
  }
});

document.getElementById("search").addEventListener("input", render);
document.getElementById("binary-base64").addEventListener("change", render);
document.getElementById("expand").addEventListener("click", () => {
  const walk = (v, path) => {
    if (v && typeof v === "object") {
      expanded.add(path);
      for (const [k, child] of Object.entries(v)) walk(child, `${path}.${k}`);
    }
  };
  walk(current, "$");
  render();
});
document.getElementById("collapse").addEventListener("click", () => {
  expanded.clear();
  expanded.add("$");
  render();
});
document.getElementById("copy").addEventListener("click", async () => {
  if (current === null) return;
  try {
    await lineext.clipboard.writeText(JSON.stringify(current, null, 2));
    await lineext.ui.toast("生データをコピーしました");
  } catch (e) {
    document.getElementById("status").textContent =
      "コピーできませんでした（ダウンロードを使ってください）: " + e.message;
  }
});
document.getElementById("download").addEventListener("click", () => {
  if (current === null) return;
  const blob = new Blob([JSON.stringify(current, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "raw-thrift.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
