"use strict";
async function copyMid(mid) {
  if (!mid) return;
  try {
    await lineext.clipboard.writeText(mid);
    await lineext.ui.toast("midをコピーしました: " + mid);
  } catch (e) {
    // Clipboard can fail on focus/permission; show the mid for manual copy.
    try { await lineext.ui.openPanel(); } catch {}
    const result = document.getElementById("result");
    result.textContent = "";
    const note = document.createElement("p");
    note.textContent = "コピーできませんでした（" + e.message + "）。手動でコピーしてください:";
    const input = document.createElement("input");
    input.value = mid;
    input.readOnly = true;
    input.setAttribute("aria-label", "mid");
    result.append(note, input);
    input.focus();
    input.select();
    try { await lineext.ui.toast("midをコピーできませんでした。パネルに表示しました"); } catch {}
  }
}

lineext.on("button.clicked", async ({ buttonId, context }) => {
  if (buttonId === "search-mid") {
    // Clear any stale clipboard-fallback display from a previous copy.
    document.getElementById("result").textContent = "";
    try {
      await lineext.ui.openPanel();
    } catch (e) {
      try { await lineext.ui.toast("mid検索を開けませんでした: " + e.message); } catch {}
    }
    return;
  }
  const mid = context.userMid
    || (context.message && context.message.from)
    || context.chatMid
    || context.squareChatMid
    || context.squareMid;
  await copyMid(mid);
});

document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const mid = document.getElementById("mid").value.trim();
  const result = document.getElementById("result");
  result.textContent = "検索中...";
  try {
    const found = await lineext.friends.searchByMid(mid);
    result.textContent = "";
    if (!found) {
      result.textContent = "友だち一覧・自分の中に見つかりませんでした（友だちでないユーザーのmid検索はAPI未対応です）。";
      return;
    }
    const name = document.createElement("p");
    name.textContent = found.displayName;
    const midEl = document.createElement("p");
    midEl.className = "muted";
    midEl.textContent = found.mid;
    const copy = document.createElement("button");
    copy.textContent = "midコピー";
    copy.addEventListener("click", () => copyMid(found.mid));
    result.append(name, midEl, copy);
  } catch (e) {
    result.textContent = "検索できませんでした: " + e.message;
  }
});
