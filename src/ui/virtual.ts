// Variable-height virtual list for Preact.
//
// Only the visible window (+ overscan) is rendered; item heights are
// estimated first and then measured with ResizeObserver, cached by
// item key. Scroll anchoring keeps the viewport stable when measured
// heights change above it and when older items are prepended
// (history loading). Stick-to-bottom is opt-in for chat rooms.
//
// The pure range/offset math is exported for unit tests.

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
}

export interface VirtualList {
  scrollRef: (el: HTMLDivElement | null) => void;
  range: VirtualRange;
  /** Ref callback for each rendered item wrapper. */
  measureRef: (key: string) => (el: HTMLElement | null) => void;
  scrollToBottom: () => void;
  /** Height currently assumed for an item (measured or estimated). */
  heightOf: (index: number) => number;
}

export function useVirtualList(options: VirtualListOptions): VirtualList {
  const { keys, estimateHeight, overscanPx = 600, stickBottomRef, onNearTop, nearTopPx = 240, anchorPrepend = true } = options;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measuredRef = useRef(new Map<string, number>());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const prevKeysRef = useRef<string[]>([]);
  const optionsRef = useRef(options);
  optionsRef.current = options;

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

  const range = computeRange(offsets, scrollTop, viewportHeight, overscanPx);

  const scrollToBottom = useCallback(() => {
    const el = containerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // Prepend anchoring: when new keys appear before the previous first
  // key, shift scrollTop by their height so the same content stays put.
  useLayoutEffect(() => {
    const prev = prevKeysRef.current;
    const el = containerRef.current;
    if (anchorPrepend && el && prev.length && keys.length > prev.length) {
      const firstPrevIndex = keys.indexOf(prev[0]);
      if (firstPrevIndex > 0) {
        el.scrollTop += offsetsRef.current[firstPrevIndex];
      }
    }
    prevKeysRef.current = keys;
  }, [keys, anchorPrepend]);

  // Stick to bottom on append / height change while pinned.
  useLayoutEffect(() => {
    if (stickBottomRef?.current) scrollToBottom();
  }, [keys.length, offsets, stickBottomRef, scrollToBottom]);

  const itemObserverRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef(new Map<HTMLElement, string>());
  const getItemObserver = useCallback(() => {
    if (!itemObserverRef.current && typeof ResizeObserver !== "undefined") {
      itemObserverRef.current = new ResizeObserver((entries) => {
        let changed = false;
        let aboveDelta = 0;
        const el = containerRef.current;
        const currentScrollTop = el?.scrollTop ?? 0;
        for (const entry of entries) {
          const key = observedRef.current.get(entry.target as HTMLElement);
          if (!key) continue;
          const height = entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight;
          if (!height) continue;
          const prev = measuredRef.current.get(key);
          if (prev === undefined || Math.abs(prev - height) > 0.5) {
            measuredRef.current.set(key, height);
            changed = true;
            // Anchor: growth/shrinkage above the viewport shifts content.
            const index = keysRef.current.indexOf(key);
            if (index >= 0 && offsetsRef.current[index] < currentScrollTop && prev !== undefined) {
              aboveDelta += height - prev;
            }
          }
        }
        if (changed) {
          if (el && aboveDelta !== 0 && !stickBottomRef?.current) {
            el.scrollTop += aboveDelta;
          }
          setMeasureVersion((v) => v + 1);
        }
      });
    }
    return itemObserverRef.current;
  }, [stickBottomRef]);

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
    if (!el) return;
    setViewportHeight(el.clientHeight);
    setScrollTop(el.scrollTop);
    if (optionsRef.current.stickBottomRef?.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setScrollTop(el.scrollTop);
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        optionsRef.current.onScrollState?.({ scrollTop: el.scrollTop, atBottom });
        if (el.scrollTop < (optionsRef.current.nearTopPx ?? 240)) {
          optionsRef.current.onNearTop?.();
        }
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        setViewportHeight(el.clientHeight);
        if (optionsRef.current.stickBottomRef?.current) el.scrollTop = el.scrollHeight;
      });
      resizeObserver.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
    };
  }, [keys.length > 0]);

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
    heightOf: (index) => heights[index] ?? estimateHeight(index),
  };
}
