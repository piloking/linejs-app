"use strict";
async function copyMid(mid) {
  if (!mid) return;
  await lineext.clipboard.writeText(mid);
  await lineext.ui.toast("midをコピーしました: " + mid);
}

lineext.on("button.clicked", async ({ buttonId, context }) => {
  if (buttonId === "search-mid") {
    await lineext.ui.openPanel();
    return;
  }
  const mid = context.userMid
    || (context.message && context.message.from)
    || context.chatMid;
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
