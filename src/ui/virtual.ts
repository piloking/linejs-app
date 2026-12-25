// Variable-height virtual list for Preact.
//
// Only the visible window (+ overscan) is rendered; item heights are
// estimated first and then measured with ResizeObserver, cached by
// item key. Scroll anchoring keeps the viewport stable when measured
// heights change above it and when older items are prepended
// (history loading). Stick-to-bottom is opt-in for chat rooms.
//
// Stick-to-bottom follow state (stickBottomRef) is owned here once
// the user scrolls: an upward gesture (wheel / touch drag / scrollbar
// drag / keys) detaches synchronously, before the scroll itself, and
// scrolling more than STICK_BOTTOM_PX away from the bottom detaches
// in the scroll handler (also synchronous, not rAF). Touch detach is
// judged by cumulative travel from touchstart, so a slow drag in
// sub-threshold steps still detaches. Follow resumes only when
// scrolling back down to within STICK_BOTTOM_PX of the bottom. While
// detached, appends / re-renders / resizes never move scrollTop.
// Callers may still force the flag (initial load, own send,
// scroll-down button, jump/loadOlder clearing it).
//
// The initial bottom landing (scrollRef-init-bottom) fires only on
// the first attach of a container element, never on a re-attach of
// the same element and never mid-gesture: an inline ref callback is
// re-invoked by Preact on every render (null, then the same element),
// and treating that as initialization snapped slow upward scrolling
// (touch / scrollbar drag, < STICK_BOTTOM_PX per step) back to the
// bottom before detach could ever fire (2026-12-25).
//
// The pure range/offset math is exported for unit tests.

/** Distance from the bottom (px) within which follow (re)attaches. */
export const STICK_BOTTOM_PX = 48;

// Scroll-bug investigation logging (2026-12-21): every JS-driven
// scrollTop change and total-height (scrollHeight) change in a
// debug-labelled list goes to console.log with a [scroll-debug]
// prefix so it can be filtered. Manual user scrolling is not
// logged; only programmatic changes are, and only when the value
// actually moves (stick-to-bottom re-asserts every render).
const fmtPx = (n: number) => Math.round(n * 10) / 10;

/** Log one programmatic scrollTop change (before -> current). */
export function logScrollDebug(
  label: string,
  el: HTMLElement,
  tag: string,
  beforeTop: number,
): void {
  const afterTop = el.scrollTop;
  if (Math.abs(afterTop - beforeTop) < 0.01) return;
  console.log(
    `[scroll-debug] ${label} ${tag} scrollTop ${fmtPx(beforeTop)} -> ${fmtPx(afterTop)}` +
    ` (Δ${fmtPx(afterTop - beforeTop)}) scrollHeight=${el.scrollHeight}` +
    ` clientHeight=${el.clientHeight}` +
    ` distBottom=${fmtPx(el.scrollHeight - afterTop - el.clientHeight)}`,
  );
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

export interface VirtualRange {
  start: number;
  end: number; // exclusive
  offsetTop: number;
  totalHeight: number;
}

export function prefixOffsets(heights: number[]): number[] {
  const offsets = new Array<number>(heights.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + heights[i];
  return offsets;
}

/** Index of the item containing scrollTop (binary search over offsets). */
export function indexAtOffset(offsets: number[], scrollTop: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= scrollTop) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function computeRange(
  offsets: number[],
  scrollTop: number,
  viewportHeight: number,
  overscanPx: number,
): VirtualRange {
  const count = offsets.length - 1;
  const totalHeight = offsets[count] ?? 0;
  if (count <= 0) return { start: 0, end: 0, offsetTop: 0, totalHeight: 0 };
  const top = Math.max(0, scrollTop - overscanPx);
  const bottom = scrollTop + Math.max(viewportHeight, 0) + overscanPx;
  const start = indexAtOffset(offsets, top);
  let end = indexAtOffset(offsets, Math.min(bottom, Math.max(totalHeight - 1, 0))) + 1;
  if (bottom >= totalHeight) end = count;
  end = Math.min(count, Math.max(end, start + 1));
  return { start, end, offsetTop: offsets[start], totalHeight };
}

export interface VirtualListOptions {
  keys: string[];
  estimateHeight: (index: number) => number;
  overscanPx?: number;
  /** Keep pinned to the bottom on append/resize while this ref is true. */
  stickBottomRef?: { current: boolean };
  /**
   * Shift scrollTop when items are prepended (history loading).
   * Chat/friend lists opt out: a new or re-sorted-to-top entry must
   * stay visible instead of being anchored above the viewport.
   */
  anchorPrepend?: boolean;
  /** Called when scrolled near the top (history loading trigger). */
  onNearTop?: () => void;
  nearTopPx?: number;
  onScrollState?: (state: { scrollTop: number; atBottom: boolean }) => void;
  /**
   * When set, programmatic scrollTop / total-height changes are
   * logged to console.log as `[scroll-debug] <label> ...`
   * (scroll-bug investigation; chat rooms only).
   */
  debugLabel?: string;
}

export interface VirtualList {
  scrollRef: (el: HTMLDivElement | null) => void;
  range: VirtualRange;
  /** Ref callback for each rendered item wrapper. */
  measureRef: (key: string) => (el: HTMLElement | null) => void;
  scrollToBottom: () => void;
  /**
   * Re-read container scrollTop/clientHeight into state. Call after
   * moving scrollTop programmatically outside this hook (jump to a
   * message): the rendered window must follow without waiting for
   * the scroll event. (Previously an inline scrollRef re-invoked on
   * every render happened to sync this; the ref is stable now.)
   */
  syncScrollState: () => void;
  /** Height currently assumed for an item (measured or estimated). */
  heightOf: (index: number) => number;
}

export function useVirtualList(options: VirtualListOptions): VirtualList {
  const { keys, estimateHeight, overscanPx = 600, stickBottomRef, onNearTop, nearTopPx = 240, anchorPrepend = true, debugLabel } = options;
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Element the initial bottom landing already ran for. Kept across
  // the synchronous null -> same-element sequence of an inline ref
  // re-invocation; cleared on a later microtask if the container
  // really unmounted, so a genuine remount initializes again.
  const initElRef = useRef<HTMLDivElement | null>(null);
  const measuredRef = useRef(new Map<string, number>());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const prevKeysRef = useRef<string[]>([]);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  // Pointer/touch drag in progress: suppress follow snaps until the
  // gesture ends, then settle from the real scroll position.
  const interactingRef = useRef(false);
  const lastAtBottomRef = useRef<boolean | null>(null);

  const distToBottom = (el: HTMLDivElement) =>
    el.scrollHeight - el.scrollTop - el.clientHeight;

  // Programmatic scrollTop assignment with [scroll-debug] logging.
  // Also syncs the scrollTop state so the rendered window follows
  // immediately, without waiting for the scroll event.
  const setScrollTopDebug = useCallback(
    (el: HTMLDivElement, value: number, tag: string) => {
      const before = el.scrollTop;
      el.scrollTop = value;
      if (containerRef.current === el) setScrollTop(el.scrollTop);
      if (debugLabel) logScrollDebug(debugLabel, el, tag, before);
    },
    [debugLabel],
  );

  const syncScrollState = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight);
    setScrollTop(el.scrollTop);
  }, []);

  // Set follow state and notify onScrollState when it flips.
  const setStick = useCallback((el: HTMLDivElement, stick: boolean) => {
    const ref = optionsRef.current.stickBottomRef;
    if (!ref) return;
    ref.current = stick;
    if (lastAtBottomRef.current !== stick) {
      lastAtBottomRef.current = stick;
      optionsRef.current.onScrollState?.({ scrollTop: el.scrollTop, atBottom: stick });
    }
  }, []);

  const heights = useMemo(
    () =>
      keys.map((key, i) => measuredRef.current.get(key) ?? Math.max(1, estimateHeight(i))),
    // measureVersion: re-read measured cache after ResizeObserver updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keys, estimateHeight, measureVersion],
  );
  const offsets = useMemo(() => prefixOffsets(heights), [heights]);
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const keysRef = useRef(keys);
  keysRef.current = keys;
  // Heights the current render assumed (measured or estimated), by
  // key. ResizeObserver compares against these, not the measured
  // cache: measureRef writes the cache synchronously on mount, so
  // comparing cache-vs-observed would see "no change" and the spacer
  // would keep the (over-)estimated total height — blank space below
  // the last item.
  const assumedRef = useRef(new Map<string, number>());
  assumedRef.current = new Map(keys.map((key, i) => [key, heights[i]]));

  const range = computeRange(offsets, scrollTop, viewportHeight, overscanPx);

  const scrollToBottom = useCallback((tag = "scrollToBottom") => {
    const el = containerRef.current;
    if (el) setScrollTopDebug(el, el.scrollHeight, tag);
  }, [setScrollTopDebug]);

  // [scroll-debug] total-height (spacer / scrollHeight) changes,
  // tagged by cause: key count change (append/prepend) vs measured
  // height updates. Layout effect so el.scrollHeight is post-render.
  const prevTotalRef = useRef<{ total: number; keys: number; measure: number } | null>(null);
  useLayoutEffect(() => {
    if (!debugLabel) return;
    const total = range.totalHeight;
    const prev = prevTotalRef.current;
    prevTotalRef.current = { total, keys: keys.length, measure: measureVersion };
    if (!prev || Math.abs(total - prev.total) < 0.01) return;
    const causes: string[] = [];
    if (keys.length !== prev.keys) causes.push(`keys ${prev.keys}->${keys.length}`);
    if (measureVersion !== prev.measure) causes.push(`measure v${prev.measure}->v${measureVersion}`);
    const el = containerRef.current;
    console.log(
      `[scroll-debug] ${debugLabel} totalHeight ${fmtPx(prev.total)} -> ${fmtPx(total)}` +
      ` (Δ${fmtPx(total - prev.total)}) cause=${causes.join("+") || "estimate"}` +
      (el
        ? ` scrollTop=${fmtPx(el.scrollTop)} scrollHeight=${el.scrollHeight} clientHeight=${el.clientHeight}`
        : " (no container)"),
    );
  }, [debugLabel, range.totalHeight, keys.length, measureVersion]);

  // Prepend anchoring: when new keys appear before the previous first
  // key, shift scrollTop by their height so the same content stays put.
  useLayoutEffect(() => {
    const prev = prevKeysRef.current;
    const el = containerRef.current;
    if (anchorPrepend && el && prev.length && keys.length > prev.length) {
      const firstPrevIndex = keys.indexOf(prev[0]);
      if (firstPrevIndex > 0) {
        setScrollTopDebug(
          el,
          el.scrollTop + offsetsRef.current[firstPrevIndex],
          `prepend-anchor (+${firstPrevIndex} keys, +${fmtPx(offsetsRef.current[firstPrevIndex])}px)`,
        );
      }
    }
    prevKeysRef.current = keys;
  }, [keys, anchorPrepend, setScrollTopDebug]);

  // Stick to bottom on append / height change while pinned. Never
  // while the user is dragging (scrollbar/touch): the gesture-end
  // settle decides follow from the final position.
  useLayoutEffect(() => {
    if (stickBottomRef?.current && !interactingRef.current) scrollToBottom("stick-bottom");
  }, [keys.length, offsets, stickBottomRef, scrollToBottom]);

  const itemObserverRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef(new Map<HTMLElement, string>());
  const getItemObserver = useCallback(() => {
    if (!itemObserverRef.current && typeof ResizeObserver !== "undefined") {
      itemObserverRef.current = new ResizeObserver((entries) => {
        let changed = false;
        let aboveDelta = 0;
        let totalDelta = 0;
        let changedCount = 0;
        const el = containerRef.current;
        const currentScrollTop = el?.scrollTop ?? 0;
        for (const entry of entries) {
          const key = observedRef.current.get(entry.target as HTMLElement);
          if (!key) continue;
          const height = entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight;
          if (!height) continue;
          const assumed = assumedRef.current.get(key);
          measuredRef.current.set(key, height);
          if (assumed === undefined || Math.abs(assumed - height) > 0.5) {
            changed = true;
            changedCount++;
            if (assumed !== undefined) totalDelta += height - assumed;
            // Anchor: growth/shrinkage above the viewport shifts content.
            const index = keysRef.current.indexOf(key);
            if (index >= 0 && offsetsRef.current[index] < currentScrollTop && assumed !== undefined) {
              aboveDelta += height - assumed;
            }
          }
        }
        if (changed) {
          if (debugLabel) {
            console.log(
              `[scroll-debug] ${debugLabel} measure entries=${entries.length} changed=${changedCount}` +
              ` totalDelta=${fmtPx(totalDelta)} aboveDelta=${fmtPx(aboveDelta)}` +
              (el
                ? ` scrollTop=${fmtPx(el.scrollTop)} scrollHeight=${el.scrollHeight} clientHeight=${el.clientHeight}`
                : " (no container)"),
            );
          }
          if (el && aboveDelta !== 0 && !stickBottomRef?.current) {
            setScrollTopDebug(el, el.scrollTop + aboveDelta, "measure-anchor");
          }
          setMeasureVersion((v) => v + 1);
        }
      });
    }
    return itemObserverRef.current;
  }, [stickBottomRef, debugLabel, setScrollTopDebug]);

  const measureRef = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      const observer = getItemObserver();
      if (!observer) return;
      for (const [node, nodeKey] of observedRef.current) {
        if (nodeKey === key && node !== el) {
          observer.unobserve(node);
          observedRef.current.delete(node);
        }
      }
      if (el) {
        observedRef.current.set(el, key);
        observer.observe(el);
        const height = el.offsetHeight;
        if (height && measuredRef.current.get(key) !== height) {
          measuredRef.current.set(key, height);
        }
      }
    },
    [getItemObserver],
  );

  const scrollRef = useCallback((el: HTMLDivElement | null) => {
    containerRef.current = el;
    if (!el) {
      // Inline-ref churn re-attaches the same element synchronously;
      // only a container still gone on the next microtask counts as
      // unmounted and may initialize again on remount.
      queueMicrotask(() => {
        if (!containerRef.current) initElRef.current = null;
      });
      return;
    }
    setViewportHeight(el.clientHeight);
    setScrollTop(el.scrollTop);
    // Initial bottom landing only for a newly attached element and
    // never while the user is dragging: re-attaching the same
    // element (inline ref re-invoked per render) must not snap a
    // slow upward scroll back to the bottom.
    const isNewEl = initElRef.current !== el;
    initElRef.current = el;
    if (isNewEl && !interactingRef.current && optionsRef.current.stickBottomRef?.current) {
      setScrollTopDebug(el, el.scrollHeight, "scrollRef-init-bottom");
    }
  }, [setScrollTopDebug]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let raf = 0;
    let prevScrollTop = el.scrollTop;
    const hasStick = () => Boolean(optionsRef.current.stickBottomRef);
    // Follow state updates synchronously in the scroll handler. The
    // old rAF-deferred update (plus an 80px atBottom threshold) let
    // append/measure re-renders snap back to the bottom before the
    // flag cleared, so small-step upward scrolling never escaped.
    const onScroll = () => {
      const top = el.scrollTop;
      if (hasStick()) {
        const dist = distToBottom(el);
        if (dist > STICK_BOTTOM_PX) {
          setStick(el, false);
        } else if (top >= prevScrollTop) {
          // Moving down (or a programmatic snap) into the bottom
          // zone re-attaches. Moving up through the zone does not:
          // the gesture already detached and must stay detached.
          setStick(el, true);
        }
      }
      prevScrollTop = top;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setScrollTop(el.scrollTop);
        if (el.scrollTop < (optionsRef.current.nearTopPx ?? 240)) {
          optionsRef.current.onNearTop?.();
        }
      });
    };
    // Upward user gestures detach immediately, before the scroll
    // they cause, so no re-render can snap back mid-gesture. Only
    // when there is room to scroll up (short rooms stay attached).
    const detachOnGesture = () => {
      if (hasStick() && el.scrollTop > 0) setStick(el, false);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) detachOnGesture();
    };
    // Cumulative travel from touchstart, not per-event delta: a slow
    // drag in 2px steps must still detach once it adds up past 4px.
    let touchStartY: number | null = null;
    const onTouchStart = (e: TouchEvent) => {
      interactingRef.current = true;
      touchStartY = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      if (y !== undefined && touchStartY !== null && y - touchStartY > 4) detachOnGesture();
    };
    const settleGesture = () => {
      interactingRef.current = false;
      touchStartY = null;
      if (!hasStick()) return;
      // Respect where the user left the viewport: a drag/touch that
      // ends away from the very bottom stays detached (momentum
      // scroll after touchend still goes through onScroll and can
      // attach when it reaches the bottom zone moving down).
      setStick(el, distToBottom(el) <= 8);
    };
    const onPointerDown = () => { interactingRef.current = true; };
    const onPointerUp = () => { if (interactingRef.current) settleGesture(); };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") detachOnGesture();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", settleGesture, { passive: true });
    el.addEventListener("touchcancel", settleGesture, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    el.addEventListener("keydown", onKeyDown);
    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      let prevClientHeight = el.clientHeight;
      resizeObserver = new ResizeObserver(() => {
        const label = optionsRef.current.debugLabel;
        if (label && el.clientHeight !== prevClientHeight) {
          console.log(
            `[scroll-debug] ${label} viewport clientHeight ${prevClientHeight} -> ${el.clientHeight}` +
            ` scrollTop=${fmtPx(el.scrollTop)} scrollHeight=${el.scrollHeight}`,
          );
        }
        prevClientHeight = el.clientHeight;
        setViewportHeight(el.clientHeight);
        if (optionsRef.current.stickBottomRef?.current && !interactingRef.current) {
          setScrollTopDebug(el, el.scrollHeight, "container-resize-bottom");
        }
      });
      resizeObserver.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", settleGesture);
      el.removeEventListener("touchcancel", settleGesture);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("keydown", onKeyDown);
      cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
    };
  }, [keys.length > 0, setStick, setScrollTopDebug]);

  useEffect(
    () => () => {
      itemObserverRef.current?.disconnect();
    },
    [],
  );

  return {
    scrollRef,
    range,
    measureRef,
    scrollToBottom,
    syncScrollState,
    heightOf: (index) => heights[index] ?? estimateHeight(index),
  };
}
