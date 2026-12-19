"use strict";
lineext.hook("beforeSend", async ({ text, memberCount }) => {
  const opts = await lineext.optionsApi.getAll();
  const min = opts.minMembers || 5;
  const count = memberCount || 0;
  const needsConfirm = count >= min || (opts.confirmGroups && count >= 3);
  if (!needsConfirm) return { action: "allow" };
  const ok = await lineext.ui.confirm({
    title: count + "人のトークに送信しますか？",
    body: text.length > 200 ? text.slice(0, 200) + "…" : text,
  });
  return { action: ok ? "allow" : "cancel" };
});
