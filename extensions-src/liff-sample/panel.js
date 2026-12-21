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
  const frame = document.getElementById("liffFrame");
  result.textContent = "要求中...";
  try {
    // Display needs the contextToken in the hash (LIFF SDK in-client
    // hand-off), so always request it here; the approval dialog
    // discloses that.
    const token = await requestToken(true);
    const url = new URL(token.endpointUrl);
    const hash = new URLSearchParams();
    hash.set("access_token", token.accessToken);
    if (token.contextToken) hash.set("context_token", token.contextToken);
    if (token.idToken) hash.set("id_token", token.idToken);
    url.hash = hash.toString();
    frame.hidden = false;
    frame.src = url.toString();
    showToken(token);
  } catch (e) {
    result.textContent = "表示できませんでした: " + e.message;
  }
});
