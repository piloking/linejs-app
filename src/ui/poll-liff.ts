// Poll LIFF launch resolution.
//
// The liffId is resolved dynamically from getMyChatapps (the
// LINE-provided ChatApp list): the poll app is the entry whose
// chatappId / url channel is 1477715170, and its launch url carries
// the current liffId. Only when that lookup fails (API error or no
// matching entry) do we fall back to the last known hardcoded
// liffId; that fallback is NOT API-resolved, so the caller opens it
// with the usual confirm popup (trusted=false).
import type { ChatappDto, LineBackend } from "../backend/types";
import { OPEN_LIFF_EVENT, type LiffLaunch } from "./links";
import { currentRouteContext, type RouteContext } from "./router";

export const POLL_CHANNEL_ID = "1477715170";
export const POLL_FALLBACK_LIFF_ID = "1477715170-Pl2JnXpR";

/** Extract the liffId from a ChatApp launch url, if present. */
export function liffIdFromChatappUrl(url: string): string | null {
  const m = url.match(
    /(?:liff\.line\.me|line:\/\/app|liff:\/\/app)\/([A-Za-z0-9][A-Za-z0-9_-]*)/,
  );
  return m ? m[1] : null;
}

/** Pick the poll ChatApp and its liffId from a getMyChatapps list. */
export function pickPollLiffId(apps: ChatappDto[]): string | null {
  for (const app of apps) {
    const liffId = liffIdFromChatappUrl(app.url);
    if (!liffId) continue;
    if (
      app.chatappId === POLL_CHANNEL_ID ||
      liffId.startsWith(`${POLL_CHANNEL_ID}-`)
    ) {
      return liffId;
    }
  }
  return null;
}

let cached: Promise<string | null> | null = null;

/**
 * Resolve the poll liffId via the API (cached per session).
 * Returns null when the API lookup fails / finds nothing; the
 * caller then uses POLL_FALLBACK_LIFF_ID with confirm.
 */
export function resolvePollLiffId(backend: LineBackend): Promise<string | null> {
  cached ??= backend.getChatapps()
    .then((apps) => pickPollLiffId(apps))
    .catch(() => null);
  return cached;
}

/** Test hook: drop the cached resolution. */
export function resetPollLiffCache(): void {
  cached = null;
}

/**
 * Open the poll LIFF in the overlay. API-resolved launches are
 * LINE-provided, so they open without the confirm popup
 * (trusted=true); the hardcoded fallback keeps the confirm.
 * Context is inferred from the route at click time
 * (#/chats/c... / #/squares/s.../m...), or passed explicitly by
 * the room menu; it is fixed before the async liffId lookup so a
 * route change during resolution cannot retarget the poll. The
 * poll URI's ?chatId= value is encrypted, never a chatMid.
 */
export async function openPollLiff(
  backend: LineBackend, context?: RouteContext,
): Promise<void> {
  const fixedContext = context ?? currentRouteContext();
  const liffId = await resolvePollLiffId(backend);
  const launch: LiffLaunch = liffId
    ? { liffId, trusted: true, context: fixedContext }
    : { liffId: POLL_FALLBACK_LIFF_ID, context: fixedContext };
  window.dispatchEvent(
    new CustomEvent<LiffLaunch>(OPEN_LIFF_EVENT, { detail: launch }),
  );
}
