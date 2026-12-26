// Rich message (contentType RICH=17) rendering: initialScene image
// draws + rectangular touch listeners only (design §3 / decision 11;
// scene transition and video playback are not implemented).
//
// MARKUP_JSON is sender JSON, so every field is validated
// defensively: a malformed markup, a missing/expired scene, a
// disallowed image URL or an image load failure all fall back to
// "[リッチメッセージ] ALT_TEXT" instead of breaking the room.
// Tap actions follow the Flex policy: web goes through links.ts
// (handleLink; URI hooks apply, dangerous schemes never open),
// sendMessage/postback are never sent (notice only -- sending them
// would let a sender's rich message act as the user), clipboard
// copies + notice, transition/app/unknown report unsupported.

import { useState } from "preact/hooks";
import type { MessageDto } from "../backend/types";
import { copyText } from "./components";
import { handleLink } from "./links";

type Obj = Record<string, unknown>;

const asObj = (value: unknown): Obj | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Obj)
    : undefined;

const asNum = (value: unknown): number | undefined => {
  const num = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof num === "number" && Number.isFinite(num) ? num : undefined;
};

const asStr = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * Sender image URLs are loaded only over https, with one local
 * exception: http://localhost / http://127.0.0.1 (legy-mock-proxy
 * serves its seed RICH images from http://127.0.0.1). Every other
 * http URL and every other scheme (javascript:, data:, ...) is
 * rejected. Hostname comparison is exact after URL parsing, so
 * localhost.evil.example and localhost@evil.example do not pass.
 */
export function isRichImageUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:"
    && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

export interface RichDraw {
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RichListener {
  /** Action type (web / postback / sendMessage / clipboard / ...). */
  type: string;
  /** Merged action fields (params flattened over the action). */
  params: Obj;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface RichSceneModel {
  canvasWidth: number;
  canvasHeight: number;
  draws: RichDraw[];
  listeners: RichListener[];
  /** Scene video preview image (allowed URL only); playback unsupported. */
  videoPreviewUrl?: string;
}

/** expireAt may be epoch ms or seconds; normalize to ms. */
function expireAtMs(value: unknown): number | undefined {
  const num = asNum(value);
  if (num === undefined || num <= 0) return undefined;
  return num < 1e11 ? num * 1000 : num;
}

function imageEntry(images: Obj, name: string | undefined): Obj | undefined {
  if (!name) return undefined;
  const entry = images[name];
  if (typeof entry === "string") return { imageUrl: entry };
  return asObj(entry);
}

/**
 * Validate MARKUP_JSON into a renderable initialScene model, or
 * null when the message must fall back to ALT_TEXT (parse failure
 * already left markup undefined in the DTO; this covers structural
 * problems, expiry, and no usable allowed image).
 */
export function richSceneModel(
  rich: MessageDto["rich"],
  now: number = Date.now(),
): RichSceneModel | null {
  const markup = asObj(rich?.markup);
  if (!markup) return null;
  const expires = expireAtMs(markup.expireAt);
  if (expires !== undefined && expires <= now) return null;
  const canvas = asObj(markup.canvas);
  const canvasWidth = asNum(canvas?.width);
  const canvasHeight = asNum(canvas?.height);
  if (!canvasWidth || !canvasHeight || canvasWidth <= 0 || canvasHeight <= 0) return null;
  const scenes = asObj(markup.scenes);
  const initialScene = asStr(canvas?.initialScene);
  const scene = initialScene ? asObj(scenes?.[initialScene]) : undefined;
  if (!scene) return null;
  const images = asObj(markup.images) ?? {};
  // Image base fallback: DOWNLOAD_URL + "/" + canvas width bucket.
  const baseUrl = isRichImageUrl(rich?.downloadUrl)
    ? `${rich.downloadUrl.replace(/\/+$/, "")}/${Math.round(canvasWidth)}`
    : undefined;

  const draws: RichDraw[] = [];
  const rawDraws = Array.isArray(scene.draws) ? scene.draws : [];
  // No draws: fall back to every named image (still initialScene
  // geometry from the images map).
  const drawSources: unknown[] = rawDraws.length
    ? rawDraws
    : Object.keys(images).map((name) => ({ image: name }));
  for (const raw of drawSources) {
    const draw = typeof raw === "string" ? { image: raw } : asObj(raw);
    if (!draw) continue;
    const name = asStr(draw.image) ?? asStr(draw.name) ?? asStr(draw.imageName);
    const entry = imageEntry(images, name);
    const url = [draw.imageUrl, entry?.imageUrl, baseUrl].find(isRichImageUrl);
    if (!url) continue;
    const x = asNum(draw.x) ?? asNum(entry?.x) ?? 0;
    const y = asNum(draw.y) ?? asNum(entry?.y) ?? 0;
    const w = asNum(draw.w) ?? asNum(draw.width) ?? asNum(entry?.w) ?? asNum(entry?.width)
      ?? canvasWidth - x;
    const h = asNum(draw.h) ?? asNum(draw.height) ?? asNum(entry?.h) ?? asNum(entry?.height)
      ?? canvasHeight - y;
    if (w <= 0 || h <= 0) continue;
    draws.push({ url, x, y, w, h });
  }

  const video = asObj(scene.video);
  const videoPreview = video
    ? [video.previewImageUrl, video.previewUrl, video.thumbnailUrl, video.imageUrl,
       asObj(video.preview)?.imageUrl, asStr(video.preview)].find(isRichImageUrl)
    : undefined;
  if (!draws.length && !videoPreview) return null;

  const actions = asObj(markup.actions) ?? {};
  const listeners: RichListener[] = [];
  for (const raw of Array.isArray(scene.listeners) ? scene.listeners : []) {
    const listener = asObj(raw);
    if (!listener) continue;
    if (listener.type !== undefined && listener.type !== "touch") continue;
    const actionRef = listener.action;
    const action = typeof actionRef === "string"
      ? asObj(actions[actionRef])
      : asObj(actionRef);
    if (!action || typeof action.type !== "string") continue;
    const params = asObj(listener.params);
    const value = Array.isArray(params?.value) ? params.value : undefined;
    const x1 = asNum(value?.[0]) ?? asNum(params?.x1) ?? asNum(params?.x);
    const y1 = asNum(value?.[1]) ?? asNum(params?.y1) ?? asNum(params?.y);
    const x2 = asNum(value?.[2])
      ?? (asNum(params?.x) !== undefined && asNum(params?.w) !== undefined
        ? asNum(params?.x)! + asNum(params?.w)! : undefined);
    const y2 = asNum(value?.[3])
      ?? (asNum(params?.y) !== undefined && asNum(params?.h) !== undefined
        ? asNum(params?.y)! + asNum(params?.h)! : undefined);
    if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) continue;
    if (x2 <= x1 || y2 <= y1) continue;
    listeners.push({
      type: action.type,
      params: { ...action, ...(asObj(action.params) ?? {}) },
      x1, y1, x2, y2,
    });
  }

  return { canvasWidth, canvasHeight, draws, listeners, videoPreviewUrl: videoPreview };
}

/** Virtual-list height estimate for a rich message body. */
export function richMessageHeight(message: MessageDto): number {
  const model = richSceneModel(message.rich);
  if (!model) return 56;
  const height = 320 * (model.canvasHeight / model.canvasWidth);
  return Math.min(428, Math.max(80, Math.round(height) + 8));
}

const ACTION_LABEL: Record<string, string> = {
  web: "リンクを開く",
  clipboard: "コピー",
  sendMessage: "メッセージ送信アクション",
  postback: "postbackアクション",
  transition: "シーン遷移アクション",
  app: "アプリ起動アクション",
};

export function RichMessageView({
  message,
  onNotice,
}: {
  message: MessageDto;
  onNotice?: (text: string) => void;
}) {
  // Image load failure -> ALT_TEXT fallback for this message only.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const model = failedFor === message.id ? null : richSceneModel(message.rich);
  const altText = message.rich?.altText || message.text || "";
  if (!model) {
    return (
      <span class="msg-text rich-fallback">
        [リッチメッセージ]{altText ? ` ${altText}` : ""}
      </span>
    );
  }
  const pctX = (v: number) => `${(v / model.canvasWidth) * 100}%`;
  const pctY = (v: number) => `${(v / model.canvasHeight) * 100}%`;

  const runAction = (listener: RichListener) => {
    const p = listener.params;
    switch (listener.type) {
      case "web": {
        const uri = asStr(p.linkUri) ?? asStr(p.httpUri) ?? asStr(p.uri) ?? asStr(p.url);
        if (uri) handleLink(uri, onNotice);
        else onNotice?.("リッチメッセージのリンクを開けませんでした");
        return;
      }
      case "clipboard": {
        const text = asStr(p.clipboardText) ?? asStr(p.text);
        if (!text) {
          onNotice?.("コピーできませんでした");
          return;
        }
        void copyText(text).then((ok) =>
          onNotice?.(ok ? "コピーしました" : "コピーできませんでした"));
        return;
      }
      case "sendMessage":
      case "postback":
        // Never sent (Flex policy): a sender's action must not act
        // as the user.
        onNotice?.(`リッチメッセージのアクション「${listener.type}」は送信しません`);
        return;
      default:
        onNotice?.(`リッチメッセージのアクション「${listener.type}」は未対応です`);
    }
  };

  return (
    <div
      class="rich-message"
      role="img"
      aria-label={altText || "リッチメッセージ"}
      style={{ aspectRatio: `${model.canvasWidth} / ${model.canvasHeight}` }}
    >
      {model.draws.map((draw, i) => (
        <img
          key={i}
          class="rich-draw"
          src={draw.url}
          alt=""
          loading="lazy"
          draggable={false}
          referrerPolicy="no-referrer"
          style={{
            left: pctX(draw.x), top: pctY(draw.y),
            width: pctX(draw.w), height: pctY(draw.h),
          }}
          onError={() => setFailedFor(message.id)}
        />
      ))}
      {model.videoPreviewUrl && !model.draws.length && (
        <img
          class="rich-draw rich-video-preview"
          src={model.videoPreviewUrl}
          alt=""
          loading="lazy"
          draggable={false}
          referrerPolicy="no-referrer"
          style={{ left: "0%", top: "0%", width: "100%", height: "100%" }}
          onError={() => setFailedFor(message.id)}
        />
      )}
      {model.listeners.map((listener, i) => (
        <button
          key={i}
          type="button"
          class="rich-listener"
          aria-label={ACTION_LABEL[listener.type] ?? "リッチメッセージのアクション"}
          style={{
            left: pctX(listener.x1), top: pctY(listener.y1),
            width: pctX(listener.x2 - listener.x1),
            height: pctY(listener.y2 - listener.y1),
          }}
          onClick={(e) => {
            e.stopPropagation();
            runAction(listener);
          }}
        />
      ))}
      {model.videoPreviewUrl && (
        <button
          type="button"
          class="rich-video-play"
          aria-label="動画（再生は未対応）"
          onClick={(e) => {
            e.stopPropagation();
            onNotice?.("リッチメッセージの動画再生は未対応です");
          }}
        >
          <span class="rich-video-play-icon" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
