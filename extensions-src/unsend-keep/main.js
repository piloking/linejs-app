"use strict";
// The host keeps unsent message bodies in its DB and passes the
// message itself to renderMessage (unsent: true, text intact), so
// this extension only has to return that body with a [取消済]
// badge. No event subscription or storage: messages received and
// unsent while this extension was not running display too, as long
// as the host DB retained them.
const KIND_LABEL = {
  IMAGE: "[画像]",
  VIDEO: "[動画]",
  AUDIO: "[音声]",
  FILE: "[ファイル]",
  STICKER: "[スタンプ]",
  LOCATION: "[位置情報]",
  CONTACT: "[連絡先]",
  CALL: "[通話]",
  FLEX: "[Flex]",
};

lineext.hook("renderMessage", ({ message, squareMessage, unsent }) => {
  if (!unsent) return undefined;
  const msg = message || (squareMessage && squareMessage.message);
  if (!msg) return undefined;
  if (msg.text) return { badges: ["取消済"], text: msg.text };
  const label = KIND_LABEL[msg.contentType];
  // No retained body (never seen / server-cleared): badge only, the
  // host falls back to its plain unsent rendering.
  return label ? { badges: ["取消済"], text: label } : { badges: ["取消済"] };
});
