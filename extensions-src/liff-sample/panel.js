"use strict";
let badge = 0;
lineext.on("tab.clicked", async () => {
  await lineext.ui.openPanel();
});
document.getElementById("badge").addEventListener("click", async () => {
  badge += 1;
  await lineext.ui.setTabBadge("liff", badge);
});

async function requestToken(includeContextToken) {
  const chatMid = document.getElementById("chatMid").value.trim();
  const context = chatMid
    ? (chatMid.startsWith("m") || chatMid.startsWith("t")
        ? { squareChatMid: chatMid } : { chatMid })
    : undefined;
  const liffId = document.getElementById("liffId").value.trim();
  if (!liffId) throw new Error("liffIdを入力してください");
  return lineext.liff.requestToken({
    liffId,
    scopes: ["profile", "openid"],
    context,
    includeContextToken,
  });
}

function showToken(token) {
  // Never display raw tokens in full; show lengths + context JSON.
  document.getElementById("result").textContent = JSON.stringify({
    liffId: token.liffId,
    scopes: token.scopes,
    accessToken: `(${token.accessToken.length} chars)`,
    idToken: token.idToken ? `(${token.idToken.length} chars)` : undefined,
    contextToken: token.contextToken ? `(${token.contextToken.length} chars)` : undefined,
    context: token.context,
    endpointUrl: token.endpointUrl,
  }, null, 2);
}

document.getElementById("request").addEventListener("click", async () => {
  const result = document.getElementById("result");
  result.textContent = "要求中...";
  try {
    showToken(await requestToken(
      document.getElementById("includeContextToken").checked,
    ));
  } catch (e) {
    result.textContent = "取得できませんでした: " + e.message;
  }
});

document.getElementById("open").addEventListener("click", async () => {
  const result = document.getElementById("result");
  result.textContent = "要求中...";
  try {
    // Display goes through the host overlay (lineext.liff.open).
    // Nesting the LIFF page in this panel iframe breaks it: the
    // panel sandbox lacks allow-same-origin, so the nested page
    // gets an opaque origin and its JS dies on storage access.
    // The host issues its own token; none is returned here.
    const chatMid = document.getElementById("chatMid").value.trim();
    const context = chatMid
      ? (chatMid.startsWith("m") || chatMid.startsWith("t")
          ? { squareChatMid: chatMid } : { chatMid })
      : undefined;
    const liffId = document.getElementById("liffId").value.trim();
    if (!liffId) throw new Error("liffIdを入力してください");
    const opened = await lineext.liff.open({
      liffId,
      scopes: ["profile", "openid"],
      context,
    });
    result.textContent = JSON.stringify(opened, null, 2);
  } catch (e) {
    result.textContent = "表示できませんでした: " + e.message;
  }
});
