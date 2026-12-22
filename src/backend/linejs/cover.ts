// User / group cover (背景画像) adapter over linejs' home cover API.
//
// Wire details live in linejs (PROFILE-COVER.md): user cover is
// GET /hm/api/v1/home/cover.json?homeId=<mid>, group cover is
// GET /hm/api/v1/home/groupprofile.json?homeId=<groupMid>, both
// returning the ProfileCover shape { coverObsInfo, videoCoverObsInfo,
// isDefaultCover }. Thrift Chat/Profile/Contact carry no background
// field, so this REST form is the only source.
//
// The vendored linejs does not have the getters yet: linejs
// browser-standard f866ac9 adds base.timeline.getHomeCover(homeId,
// options?) / getGroupCover(groupMid) -> Promise<HomeCover | null>
// with HomeCover.url as the display URL, and the vendor refresh
// lands at merge time. Until then they are received through an
// intersection type (album.ts / note.ts pattern); while absent,
// every lookup resolves null and the UI keeps its previous display
// (icon backdrop / gradient). HomeCover.url is the primary result
// field; the normalization below also accepts the raw ProfileCover
// shape so a shape change in linejs degrades to the same URL
// instead of breaking the screen.
//
// Cache policy follows the profile / chat-detail refresh: 24h TTL,
// fetched only when a profile / group cover is opened, never from
// list display. A resolved null (default cover / unset) is cached
// too; a failed fetch is not, so the next open retries. Failures
// resolve null instead of rejecting: a cover is decoration and must
// never break the profile screen.

import type { Timeline } from "@evex-dev/linejs/base";

/** Same TTL as CONTACT_TTL_MS / CHAT_DETAIL_TTL_MS in backend.ts. */
export const COVER_TTL_MS = 24 * 60 * 60 * 1000;

/** Cover OBS object reference (ProfileCover.coverObsInfo). */
interface CoverObsInfoWire {
  type?: string;
  objectId?: string;
  serviceName?: string;
  obsNamespace?: string;
  /** Direct display URL, when linejs resolves one itself. */
  url?: string;
}

/** ProfileCover as returned by cover.json / groupprofile.json. */
interface ProfileCoverWire {
  homeId?: string;
  coverObsInfo?: CoverObsInfoWire | null;
  videoCoverObsInfo?: CoverObsInfoWire | null;
  /** True = no cover set (server default); never displayed. */
  isDefaultCover?: boolean;
  /** Direct display URL, when linejs resolves one itself. */
  coverUrl?: string;
  backgroundUrl?: string;
  url?: string;
}

/** HomeCover as returned by linejs (browser-standard f866ac9). */
interface HomeCoverWire {
  /** Display URL of the cover image. */
  url?: string;
  [key: string]: unknown;
}

/**
 * Cover getters added to linejs Timeline after the vendor pin
 * (browser-standard f866ac9). Drop this intersection once
 * vendor/linejs is refreshed past that commit.
 */
type CoverTimeline = Timeline & {
  getHomeCover?(homeId: string, options?: unknown): Promise<HomeCoverWire | null>;
  getGroupCover?(groupMid: string): Promise<HomeCoverWire | null>;
};

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : null;

function directUrl(value: unknown): string | null {
  return typeof value === "string" && /^(https?:|data:|blob:)/.test(value)
    ? value
    : null;
}

/**
 * Display URL for a cover OBS object. vyline live-verified form:
 * https://obs.line-apps.com/r/<serviceName>/<obsNamespace>/<objectId>
 * (serviceName "myhome", obsNamespace "c" for user covers). The APK
 * connInfo key cdn_user_profile_obs may name another CDN host; that
 * resolution belongs in linejs, and a url field on the result (see
 * coverUrlFromResult) wins over this construction.
 */
function obsInfoUrl(info: CoverObsInfoWire | null | undefined): string | null {
  if (!info) return null;
  const direct = directUrl(info.url);
  if (direct) return direct;
  const { serviceName, obsNamespace, objectId } = info;
  if (!serviceName || !obsNamespace || !objectId) return null;
  const seg = (s: string) => encodeURIComponent(s);
  return `https://obs.line-apps.com/r/${seg(serviceName)}/${seg(obsNamespace)}/${seg(objectId)}`;
}

/**
 * Normalize a getHomeCover / getGroupCover result to a display URL,
 * or null when unset / default / unrecognized. Accepts a bare URL
 * string, a ProfileCover, a { coverUrl | backgroundUrl | url }
 * object, and one level of envelope ({ result } / { data }).
 */
export function coverUrlFromResult(result: unknown): string | null {
  const bare = directUrl(result);
  if (bare) return bare;
  let cover = asRecord(result) as ProfileCoverWire | null;
  if (!cover) return null;
  if (!cover.coverObsInfo && !cover.coverUrl && !cover.backgroundUrl && !cover.url) {
    const inner = asRecord((cover as Record<string, unknown>).result)
      ?? asRecord((cover as Record<string, unknown>).data);
    if (inner) cover = inner as ProfileCoverWire;
  }
  if (cover.isDefaultCover) return null;
  return (
    directUrl(cover.coverUrl)
    ?? directUrl(cover.backgroundUrl)
    ?? directUrl(cover.url)
    // coverObsInfo is the still/poster image even for video covers;
    // videoCoverObsInfo itself may point at a video file, which a
    // CSS background cannot show, so it is not used as a fallback.
    ?? obsInfoUrl(cover.coverObsInfo)
  );
}

interface CoverCacheEntry {
  url: string | null;
  fetchedAt: number;
}

export interface CoverAdapterDeps {
  /** linejs Timeline service (base.timeline) of the current client. */
  timeline: () => Timeline;
  /** Clock override (tests). */
  now?: () => number;
  /** Fetch-failure observer (logging); failures still resolve null. */
  onError?: (kind: "user" | "group", mid: string, error: unknown) => void;
}

export class CoverAdapter {
  #deps: CoverAdapterDeps;
  #cache = new Map<string, CoverCacheEntry>();
  #inFlight = new Map<string, Promise<string | null>>();

  constructor(deps: CoverAdapterDeps) {
    this.#deps = deps;
  }

  /** Drop cached covers (logout / storage import / account switch). */
  reset(): void {
    this.#cache.clear();
    this.#inFlight.clear();
  }

  /** Cached group cover URL when fresh, without fetching (DTO fill). */
  peekGroupCover(chatMid: string): string | undefined {
    const entry = this.#cache.get(`group:${chatMid}`);
    return entry && entry.url && !this.#stale(entry) ? entry.url : undefined;
  }

  /** User (u…) home cover URL, or null when unset / unavailable. */
  getUserCover(mid: string): Promise<string | null> {
    return this.#get("user", mid);
  }

  /** Group (c…) cover URL, or null when unset / unavailable. */
  getGroupCover(chatMid: string): Promise<string | null> {
    return this.#get("group", chatMid);
  }

  #stale(entry: CoverCacheEntry): boolean {
    return this.#now() - entry.fetchedAt >= COVER_TTL_MS;
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }

  #get(kind: "user" | "group", mid: string): Promise<string | null> {
    const key = `${kind}:${mid}`;
    const cached = this.#cache.get(key);
    if (cached && !this.#stale(cached)) return Promise.resolve(cached.url);
    const pending = this.#inFlight.get(key);
    if (pending) return pending;
    const promise = this.#fetch(kind, mid)
      .then((url) => {
        // Cache resolved values incl. null (default/unset, or the
        // getter not being in the vendor yet -- the cache is
        // in-memory, so a vendor refresh + reload refetches).
        this.#cache.set(key, { url, fetchedAt: this.#now() });
        return url;
      })
      .catch((error: unknown) => {
        // Not cached: the next open retries. The screen keeps its
        // previous display either way.
        this.#deps.onError?.(kind, mid, error);
        return null;
      })
      .finally(() => {
        if (this.#inFlight.get(key) === promise) this.#inFlight.delete(key);
      });
    this.#inFlight.set(key, promise);
    return promise;
  }

  async #fetch(kind: "user" | "group", mid: string): Promise<string | null> {
    const timeline = this.#deps.timeline() as CoverTimeline;
    const getter = kind === "user" ? timeline.getHomeCover : timeline.getGroupCover;
    if (typeof getter !== "function") return null;
    const result = await getter.call(timeline, mid);
    return coverUrlFromResult(result);
  }
}
