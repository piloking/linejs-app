// Flex Message rendering via line-flex-message-preview (MIT).
//
// Library choice: compared PamornT/flex2html (MIT, not on npm, last
// commit 2024-04, known unescaped-text XSS) and flex-render (npm, MIT,
// v1.0.0). line-flex-message-preview (npm, MIT, v0.2.0, no runtime
// deps) renders into a shadow DOM via the <flex-message> custom
// element, never writes sender JSON into markup/CSS as-is, and reports
// actions as events instead of following them — the safest fit for
// sender-derived flex JSON. We set the `message` property (no
// innerHTML with sender data) and handle `flex-message-action` here:
// uri actions open only http/https in a new tab with
// noopener/noreferrer; message/postback/etc. are never sent, only
// reported via onNotice. Unrenderable flex falls back to altText.

import { useEffect, useRef, useState } from "preact/hooks";
import { defineFlexMessageElement } from "line-flex-message-preview/element";
import { validate } from "line-flex-message-preview";
import type { MessageDto } from "../backend/types";

let defined = false;
function ensureDefined(): boolean {
  if (defined) return true;
  try {
    defineFlexMessageElement();
    defined = true;
    return true;
  } catch {
    return false;
  }
}

/** True when the flex contents look renderable (bubble/carousel). */
export function isRenderableFlex(contents: unknown): boolean {
  if (!contents || typeof contents !== "object") return false;
  const type = (contents as { type?: unknown }).type;
  return type === "bubble" || type === "carousel";
}

export function FlexMessageView({
  message,
  onNotice,
}: {
  message: MessageDto;
  onNotice?: (text: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const flex = message.flex;
  const renderable = !!flex && isRenderableFlex(flex.contents) && !failed;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !flex || !isRenderableFlex(flex.contents)) return;
    if (!ensureDefined()) {
      setFailed(true);
      return;
    }
    const el = document.createElement("flex-message") as HTMLElement & { message: unknown };
    el.className = "flex-message-el";
    const onAction = (e: Event) => {
      const detail = (e as CustomEvent).detail as { action?: Record<string, unknown> } | undefined;
      const action = detail?.action;
      if (!action) return;
      if (action.type === "uri" && typeof action.uri === "string") {
        let url: URL | null = null;
        try { url = new URL(action.uri); } catch { /* invalid */ }
        if (url && (url.protocol === "https:" || url.protocol === "http:")) {
          window.open(url.href, "_blank", "noopener,noreferrer");
        } else {
          onNotice?.("このFlexリンクは開けません（http/https以外）");
        }
      } else {
        onNotice?.(`Flexアクション「${String(action.type ?? "")}」は送信しません`);
      }
    };
    const onRender = (e: Event) => {
      const issues = (e as CustomEvent).detail?.issues as { severity?: string }[] | undefined;
      if (issues?.some((i) => i.severity === "error")) setFailed(true);
    };
    el.addEventListener("flex-message-action", onAction);
    el.addEventListener("flex-message-render", onRender);
    host.replaceChildren(el);
    try {
      el.message = flex.contents;
    } catch {
      setFailed(true);
    }
    return () => {
      el.removeEventListener("flex-message-action", onAction);
      el.removeEventListener("flex-message-render", onRender);
      el.remove();
    };
  }, [flex, onNotice]);

  if (!renderable) {
    return (
      <span class="msg-text flex-fallback">
        [Flex] {flex?.altText || message.text || "Flex Message"}
      </span>
    );
  }
  return <div class="flex-message-host" ref={hostRef} aria-label={flex.altText || "Flex Message"} />;
}

// Re-exported for tests: structural validation without DOM.
export { validate as validateFlex };
