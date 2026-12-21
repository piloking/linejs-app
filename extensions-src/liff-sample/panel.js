"use strict";
let badge = 0;
lineext.on("tab.clicked", async () => {
  await lineext.ui.openPanel();
});
document.getElementById("badge").addEventListener("click", async () => {
  badge += 1;
  await lineext.ui.setTabBadge("liff", badge);
});
document.getElementById("request").addEventListener("click", async () => {
  const result = document.getElementById("result");
  const chatMid = document.getElementById("chatMid").value.trim();
  const includeContextToken = document.getElementById("includeContextToken").checked;
  result.textContent = "要求中...";
  try {
    const context = chatMid
      ? (chatMid.startsWith("m") || chatMid.startsWith("t")
          ? { squareChatMid: chatMid } : { chatMid })
      : undefined;
    const token = await lineext.liff.requestToken({
      liffId: "mock-liff-1",
      scopes: ["profile", "openid"],
      context,
      includeContextToken,
    });
    // Never display raw tokens in full; show lengths + context JSON.
    result.textContent = JSON.stringify({
      liffId: token.liffId,
      scopes: token.scopes,
      accessToken: `(${token.accessToken.length} chars)`,
      idToken: token.idToken ? `(${token.idToken.length} chars)` : undefined,
      contextToken: token.contextToken ? `(${token.contextToken.length} chars)` : undefined,
      context: token.context,
      endpointUrl: token.endpointUrl,
    }, null, 2);
  } catch (e) {
    result.textContent = "取得できませんでした: " + e.message
      + "\n（mock-liff-1はモック用liffIdです。実サーバーでは実在するliffIdをmanifestに宣言した拡張が必要です）";
  }
});
