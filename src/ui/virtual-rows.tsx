// Virtualized row list for member/friend pickers: only the visible
// window (+ overscan) is rendered, on top of useVirtualList. The
// scroll container is this component itself, so callers give it a
// bounded height via className (e.g. admin-scroll-list max-height).
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import { useVirtualList } from "./virtual";

export function VirtualRows<T>({ items, keyOf, estimateHeight = 56, className, listClassName, ariaLabel, renderItem }: {
  items: readonly T[];
  keyOf: (item: T) => string;
  estimateHeight?: number | ((item: T, index: number) => number);
  /** Scroll container class (bounds the height). */
  className?: string;
  /** Inner <ul> class. */
  listClassName?: string;
  ariaLabel?: string;
  renderItem: (item: T, index: number) => ComponentChildren;
}) {
  const keys = useMemo(() => items.map(keyOf), [items, keyOf]);
  const virtual = useVirtualList({
    keys,
    estimateHeight: (index) =>
      typeof estimateHeight === "function"
        ? estimateHeight(items[index], index)
        : estimateHeight,
    anchorPrepend: false,
  });
  return (
    <div
      class={`virtual-rows ${className ?? ""}`}
      ref={virtual.scrollRef}
      aria-label={ariaLabel}
      data-virtual-count={items.length}
      data-virtual-rendered={virtual.range.end - virtual.range.start}
    >
      <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
        <div
          class="virtual-window"
          style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}
        >
          <ul class={listClassName ?? "member-list"}>
            {items.slice(virtual.range.start, virtual.range.end).map((item, offset) => {
              const index = virtual.range.start + offset;
              const key = keys[index];
              return (
                <div key={key} ref={virtual.measureRef(key)} class="virtual-item">
                  {renderItem(item, index)}
                </div>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
