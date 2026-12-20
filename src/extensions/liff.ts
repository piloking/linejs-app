// LIFF token requests from extensions (liff.token scope).
//
// Design: the liffId and the maximum LIFF scopes are declared in the
// manifest (`liff.apps[]`, shown at install approval); the runtime API
// argument selects one declared app and a subset of its scopes. That
// keeps an extension from asking for arbitrary LIFF apps/scopes that
// were never reviewed, while still letting it request less than the
// declared maximum. Every request needs a runtime approval dialog
// (extension name, liffId, scopes, launch context, data returned);
// approval may be remembered per extension+liffId+scopes+context and
// revoked from 設定 > ログ. Tokens are never logged or persisted.

import type { LiffViewDto } from "../backend/types";

export const LIFF_SCOPE_DESCRIPTIONS: Record<string, string> = {
  profile: "プロフィール（表示名・画像）",
  openid: "ユーザーID（idToken）",
  email: "メールアドレス",
  "chat_message.write": "トークへのメッセージ送信（共有）",
  friendship: "友だち関係の確認",
};

export interface LiffAppDeclaration {
  liffId: string;
  scopes: string[];
}

export interface LiffContextRequest {
  chatMid?: string;
  squareChatMid?: string;
}

/** LIFF SDK getContext()-shaped JSON. */
export interface LiffContext {
  type: "utou" | "group" | "room" | "squareChat" | "external" | "none";
  viewType: string;
  userId?: string;
  utouId?: string;
  groupId?: string;
  roomId?: string;
  squareChatId?: string;
  /** Aliases so extension authors can correlate with linejs mids. */
  chatMid?: string;
  squareChatMid?: string;
  liffId: string;
}

function base64UrlDecodeJson(part: string): Record<string, unknown> | null {
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Expand a contextToken into getContext()-shaped JSON. The real token
 * format is not publicly documented (mock issues a JWT-shaped token);
 * when it is JWT-shaped its claims are mapped, otherwise the context
 * is synthesized from the requested chat / squareChat and own mid.
 * Claims never override the requested context ids.
 */
export function buildLiffContext(input: {
  view: LiffViewDto;
  requested?: LiffContextRequest;
  ownMid?: string;
}): LiffContext {
  const { view, requested, ownMid } = input;
  const contextMid = requested?.squareChatMid ?? requested?.chatMid;
  let claims: Record<string, unknown> | null = null;
  if (view.contextToken) {
    const parts = view.contextToken.split(".");
    if (parts.length === 3) claims = base64UrlDecodeJson(parts[1]);
  }
  const claimStr = (key: string): string | undefined => {
    const v = claims?.[key];
    return typeof v === "string" && v ? v : undefined;
  };
  const ctx: LiffContext = {
    type: "none",
    viewType: view.viewType || claimStr("viewType") || "full",
    liffId: view.liffId,
  };
  const userId = ownMid || claimStr("userId") || claimStr("sub");
  if (userId) ctx.userId = userId;
  if (contextMid) {
    if (contextMid.startsWith("u")) {
      ctx.type = "utou";
      ctx.utouId = contextMid;
      ctx.chatMid = contextMid;
    } else if (contextMid.startsWith("c")) {
      ctx.type = "group";
      ctx.groupId = contextMid;
      ctx.chatMid = contextMid;
    } else if (contextMid.startsWith("r")) {
      ctx.type = "room";
      ctx.roomId = contextMid;
      ctx.chatMid = contextMid;
    } else if (contextMid.startsWith("m") || contextMid.startsWith("t")) {
      ctx.type = "squareChat";
      ctx.squareChatId = contextMid;
      ctx.squareChatMid = contextMid;
    }
  } else if (claims) {
    const t = claimStr("type");
    if (t === "utou" || t === "group" || t === "room" || t === "squareChat" || t === "external") {
      ctx.type = t;
    }
    ctx.utouId = claimStr("utouId");
    ctx.groupId = claimStr("groupId");
    ctx.roomId = claimStr("roomId");
    ctx.squareChatId = claimStr("squareChatId");
    if (ctx.squareChatId) ctx.squareChatMid = ctx.squareChatId;
    const chatMid = ctx.utouId ?? ctx.groupId ?? ctx.roomId;
    if (chatMid) ctx.chatMid = chatMid;
  }
  return ctx;
}

// ------------------------------------------------------- grant memory --

export interface LiffGrant {
  extId: string;
  liffId: string;
  scopes: string[];
  contextMid: string;
  grantedAt: number;
}

const GRANT_KEY = "linejs-app:liffGrants";

export function grantKey(extId: string, liffId: string, scopes: string[], contextMid: string): string {
  return `${extId}|${liffId}|${[...scopes].sort().join(",")}|${contextMid}`;
}

export function loadLiffGrants(): LiffGrant[] {
  try {
    const raw = localStorage.getItem(GRANT_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? (list as LiffGrant[]) : [];
  } catch {
    return [];
  }
}

export function hasLiffGrant(extId: string, liffId: string, scopes: string[], contextMid: string): boolean {
  const key = grantKey(extId, liffId, scopes, contextMid);
  return loadLiffGrants().some(
    (g) => grantKey(g.extId, g.liffId, g.scopes, g.contextMid) === key,
  );
}

export function rememberLiffGrant(grant: LiffGrant): void {
  const key = grantKey(grant.extId, grant.liffId, grant.scopes, grant.contextMid);
  const next = loadLiffGrants().filter(
    (g) => grantKey(g.extId, g.liffId, g.scopes, g.contextMid) !== key,
  );
  next.push(grant);
  try { localStorage.setItem(GRANT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

export function revokeLiffGrant(key: string): void {
  const next = loadLiffGrants().filter(
    (g) => grantKey(g.extId, g.liffId, g.scopes, g.contextMid) !== key,
  );
  try { localStorage.setItem(GRANT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

export function revokeAllLiffGrants(): void {
  try { localStorage.removeItem(GRANT_KEY); } catch { /* ignore */ }
}
