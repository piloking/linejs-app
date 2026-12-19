"use strict";
async function aliases() {
  return (await lineext.storage.get("aliases")) || {};
}

lineext.hook("displayName", async ({ mid, name }) => {
  const map = await aliases();
  return map[mid] ? { name: map[mid] } : undefined;
});

lineext.on("button.clicked", async () => {
  await lineext.ui.openPanel();
  render();
});

async function render() {
  const listEl = document.getElementById("list");
  listEl.textContent = "";
  const map = await aliases();
  let friends = [];
  try { friends = await lineext.friends.list(); } catch {}
  if (!friends.length) {
    listEl.textContent = "友だち一覧を取得できませんでした（ログイン後に開いてください）。";
    return;
  }
  for (const friend of friends) {
    const row = document.createElement("div");
    row.className = "row";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = friend.displayName;
    const input = document.createElement("input");
    input.value = map[friend.mid] || "";
    input.placeholder = "別名";
    input.setAttribute("aria-label", friend.displayName + " の別名");
    const save = document.createElement("button");
    save.textContent = "保存";
    save.addEventListener("click", async () => {
      const next = await aliases();
      if (input.value.trim()) next[friend.mid] = input.value.trim();
      else delete next[friend.mid];
      await lineext.storage.set("aliases", next);
      await lineext.ui.toast("表示名を保存しました");
    });
    row.append(name, input, save);
    listEl.append(row);
  }
}
lineext.ready().then(render);
