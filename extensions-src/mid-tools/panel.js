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
  if (buttonId === "input-mid") {
    // Keep any manual-copy fallback display; submit overwrites it.
    try {
      await lineext.ui.openPanel();
    } catch (e) {
      try { await lineext.ui.toast("mid入力を開けませんでした: " + e.message); } catch {}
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

let showing = false;
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (showing) return;
  const mid = document.getElementById("mid").value.trim();
  const result = document.getElementById("result");
  if (!mid) {
    result.textContent = "midを入力してください";
    return;
  }
  const submit = document.getElementById("submit");
  showing = true;
  submit.disabled = true;
  result.textContent = "表示中…";
  try {
    await lineext.friends.profilePopup(mid);
    // The profile modal opens above the panel; keep the input for reuse.
    result.textContent = "";
  } catch (e) {
    result.textContent = (e && e.message) || String(e);
  } finally {
    showing = false;
    submit.disabled = false;
  }
});
