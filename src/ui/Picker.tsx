// Sticker / emoji picker.
//
// Stickers: package tabs from backend.listStickerPackages() (owned
// packages; empty when the shop fetch fails — then recent/favorites
// and manual package-id entry still work), recently used, favorites.
// Images display through the persistent media cache
// (backend/media-cache.ts, query-removed keys like the official
// extension): cache hit shows an object URL, miss shows the direct
// <img> URL (stickershop.line-scdn.net, referrerpolicy=no-referrer)
// while the body is saved in the background. Sending is unchanged.
// Emoji: LINE emoji (sticon) packages only (Unicode emoji selection
// was removed 2026-12-21; typing/pasting Unicode emoji into the
// composer still works as plain text). They insert a "(emoji)"
// placeholder and are sent with REPLACE metadata (see backend
// SendOptions.lineEmojis).

import type { ComponentChild } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { useVirtualList } from "./virtual";
import { stickerCacheKey, useCachedImageUrl } from "../backend/media-cache";
import type { CombinationLayout, LineBackend, StickerPackageDto } from "../backend/types";
import { Icon } from "./icons";
import { tt } from "./format";

export interface RecentSticker { packageId: string; stickerId: string; imageUrl: string }

/**
 * Sticker/emoji <img> backed by the media cache (query-removed key):
 * object URL on a hit, direct URL + background save on a miss.
 */
function CachedImg({ src, alt, class: className, style, draggable, onError,
  onPointerDown, onPointerMove, onPointerUp }: {
  src: string;
  alt: string;
  class?: string;
  style?: Record<string, string | number>;
  draggable?: boolean;
  onError?: (e: Event) => void;
  onPointerDown?: (e: PointerEvent) => void;
  onPointerMove?: (e: PointerEvent) => void;
  onPointerUp?: (e: PointerEvent) => void;
}) {
  const url = useCachedImageUrl(stickerCacheKey(src), src, "sticker");
  return (
    <img
      src={url}
      alt={alt}
      class={className}
      style={style}
      loading="lazy"
      draggable={draggable}
      referrerPolicy="no-referrer"
      onError={onError}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    />
  );
}

const RECENT_KEY = "linejs-app:recentStickers";
const FAVORITE_KEY = "linejs-app:favoriteStickers";
const CUSTOM_PACKAGES_KEY = "linejs-app:customStickerPackages";

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function saveJson(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

/**
 * Row-virtualized picker grid on top of useVirtualList: items are
 * chunked into rows of `columns` (derived from the measured container
 * width and minCellWidth, like CSS auto-fill) and only the visible
 * rows (+ overscan) are in the DOM, so owning many packages does not
 * mean rendering every cell. Row height is fixed (rowHeight includes
 * the row gap), which suits fixed-size cells (paid reactions 40px,
 * LINE emoji 44px); aspect-ratio cells whose height follows the
 * column width (stickers) must not use this as-is.
 *
 * The container itself is the scrollport: give it a height via CSS
 * (class prop). Remount with a key when the item set changes identity
 * (e.g. package tab switch) to reset the scroll position.
 */
export function VirtualPickerGrid<T extends { key: string }>({
  items, minCellWidth, gap = 6, rowHeight, fallbackColumns = 6,
  contentInset = 0, class: className, ariaLabel, renderItem,
}: {
  items: T[];
  minCellWidth: number;
  gap?: number;
  rowHeight: number;
  /** Columns before the container width is measured (first paint / jsdom). */
  fallbackColumns?: number;
  /** Horizontal padding of the container, excluded from the column math. */
  contentInset?: number;
  class?: string;
  ariaLabel?: string;
  renderItem: (item: T) => ComponentChild;
}) {
  const [width, setWidth] = useState(0);
  const columns = width > contentInset
    ? Math.max(1, Math.floor((width - contentInset + gap) / (minCellWidth + gap)))
    : fallbackColumns;
  const rows = useMemo(() => {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += columns) out.push(items.slice(i, i + columns));
    return out;
  }, [items, columns]);
  const rowKeys = useMemo(() => rows.map((_, i) => `row-${i}`), [rows]);
  const estimateRowHeight = useCallback(() => rowHeight, [rowHeight]);
  const virtual = useVirtualList({
    keys: rowKeys,
    estimateHeight: estimateRowHeight,
    overscanPx: rowHeight * 4,
    anchorPrepend: false,
  });
  const elRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = virtual.scrollRef;
  const setRef = useCallback((el: HTMLDivElement | null) => {
    elRef.current = el;
    scrollRef(el);
    if (el) setWidth(el.clientWidth);
  }, [scrollRef]);
  useEffect(() => {
    const el = elRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div class={`picker-virtual ${className ?? ""}`} aria-label={ariaLabel} ref={setRef}>
      <div class="virtual-spacer" style={{ height: virtual.range.totalHeight }}>
        <div class="virtual-window" style={{ transform: `translateY(${virtual.range.offsetTop}px)` }}>
          {rows.slice(virtual.range.start, virtual.range.end).map((row, i) => {
            const rowKey = rowKeys[virtual.range.start + i];
            return (
              <div key={rowKey} ref={virtual.measureRef(rowKey)} class="picker-virtual-row"
                style={{
                  height: rowHeight, gap,
                  gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                }}>
                {row.map(renderItem)}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function loadRecentStickers(): RecentSticker[] {
  return loadJson<RecentSticker[]>(RECENT_KEY, []);
}
export function recordRecentSticker(s: RecentSticker): RecentSticker[] {
  const next = [s, ...loadRecentStickers().filter(
    (x) => !(x.packageId === s.packageId && x.stickerId === s.stickerId),
  )].slice(0, 24);
  saveJson(RECENT_KEY, next);
  return next;
}
export function loadFavoriteStickers(): RecentSticker[] {
  return loadJson<RecentSticker[]>(FAVORITE_KEY, []);
}
export function toggleFavoriteSticker(s: RecentSticker): RecentSticker[] {
  const cur = loadFavoriteStickers();
  const exists = cur.some((x) => x.packageId === s.packageId && x.stickerId === s.stickerId);
  const next = exists
    ? cur.filter((x) => !(x.packageId === s.packageId && x.stickerId === s.stickerId))
    : [s, ...cur].slice(0, 48);
  saveJson(FAVORITE_KEY, next);
  return next;
}

/** Package built from a manually entered package id (sticker ids 1..40). */
export function customPackage(packageId: string, emoji = false): StickerPackageDto {
  return {
    packageId,
    name: `${emoji ? tt("chat.btn.emoji", "絵文字") : tt("chat.btn.sticker", "スタンプ")} ${packageId}`,
    ...(emoji ? { emoji: true } : {}),
    stickers: Array.from({ length: 40 }, (_, i) => ({
      stickerId: String(i + 1),
      imageUrl: emoji
        ? `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${packageId}/android/${i + 1}.png`
        : `https://stickershop.line-scdn.net/stickershop/v1/sticker/${i + 1}/android/sticker.png`,
    })),
  };
}

interface PickerProps {
  backend: LineBackend;
  mode: "sticker" | "emoji" | "combination";
  onSendSticker: (packageId: string, stickerId: string, imageUrl: string) => void;
  onInsertLineEmoji: (productId: string, sticonId: string) => void;
  onSendCombination?: (layouts: CombinationLayout[]) => void;
}

export function Picker({ backend, mode, onSendSticker, onInsertLineEmoji, onSendCombination }: PickerProps) {
  const [packages, setPackages] = useState<StickerPackageDto[] | null>(null);
  const [tab, setTab] = useState<string>("recent");
  const [recent, setRecent] = useState<RecentSticker[]>(() => loadRecentStickers());
  const [favorites, setFavorites] = useState<RecentSticker[]>(() => loadFavoriteStickers());
  const [customIds, setCustomIds] = useState<{ id: string; emoji: boolean }[]>(
    () => loadJson(CUSTOM_PACKAGES_KEY, []),
  );
  const [addId, setAddId] = useState("");
  const [emojiTab, setEmojiTab] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    backend.listStickerPackages()
      .then((list) => { if (!cancelled) setPackages(list); })
      .catch(() => { if (!cancelled) setPackages([]); });
    return () => { cancelled = true; };
  }, [backend]);

  const allPackages = useMemo(() => {
    const owned = packages ?? [];
    const custom = customIds
      .filter((c) => !owned.some((p) => p.packageId === c.id))
      .map((c) => customPackage(c.id, c.emoji));
    return [...owned, ...custom];
  }, [packages, customIds]);

  const stickerPackages = allPackages.filter((p) => !p.emoji);
  const emojiPackages = allPackages.filter((p) => p.emoji);

  const isFavorite = (s: RecentSticker) =>
    favorites.some((x) => x.packageId === s.packageId && x.stickerId === s.stickerId);

  const stickerCell = (s: RecentSticker) => (
    <span key={`${s.packageId}:${s.stickerId}`} class="sticker-cell-wrap">
      <button
        type="button"
        class="sticker-cell"
        aria-label={`スタンプ ${s.stickerId}`}
        onClick={() => {
          setRecent(recordRecentSticker(s));
          onSendSticker(s.packageId, s.stickerId, s.imageUrl);
        }}
      >
        <CachedImg src={s.imageUrl} alt=""
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
      </button>
      <button
        type="button"
        class={`sticker-fav ${isFavorite(s) ? "active" : ""}`}
        aria-label={isFavorite(s) ? "お気に入りから外す" : tt("talk.menu.addfavorite", "お気に入りに追加")}
        aria-pressed={isFavorite(s)}
        onClick={() => setFavorites(toggleFavoriteSticker(s))}
      >
        <Icon name="heart" size={14} />
      </button>
    </span>
  );

  if (mode === "combination") {
    return (
      <CombinationCanvas
        packages={stickerPackages}
        loading={packages === null}
        onSend={(layouts) => onSendCombination?.(layouts)}
      />
    );
  }

  if (mode === "emoji") {
    const linePkg = emojiPackages.find((p) => p.packageId === emojiTab) ?? emojiPackages[0];
    return (
      <div class="picker picker-emoji" aria-label="LINE絵文字">
        <div class="picker-tabs" role="tablist" aria-label="LINE絵文字パッケージ">
          {emojiPackages.map((p) => (
            <button key={p.packageId} type="button" role="tab" aria-selected={linePkg?.packageId === p.packageId}
              class={linePkg?.packageId === p.packageId ? "active" : ""}
              onClick={() => setEmojiTab(p.packageId)}>{p.name}</button>
          ))}
        </div>
        {packages === null && <div class="muted picker-empty">パッケージを読み込み中...</div>}
        {packages !== null && emojiPackages.length === 0 && (
          <div class="muted picker-empty">保有LINE絵文字がありません</div>
        )}
        {linePkg && linePkg.stickers.length === 0 && (
          <span class="muted picker-empty">このパッケージの絵文字を取得できませんでした</span>
        )}
        {linePkg && linePkg.stickers.length > 0 && (
          <VirtualPickerGrid
            key={linePkg.packageId}
            class="picker-grid-virtual"
            ariaLabel="LINE絵文字"
            items={linePkg.stickers.map((s) => ({ key: s.stickerId, ...s }))}
            minCellWidth={44}
            gap={6}
            rowHeight={50}
            fallbackColumns={8}
            renderItem={(s) => (
              <button key={s.key} type="button" class="emoji-cell line-emoji-cell"
                aria-label={`LINE絵文字 ${s.stickerId}`}
                onClick={() => onInsertLineEmoji(linePkg.packageId, s.stickerId)}>
                <CachedImg src={s.imageUrl} alt=""
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
              </button>
            )}
          />
        )}
      </div>
    );
  }

  const activePackage = stickerPackages.find((p) => p.packageId === tab);
  const shownStickers: RecentSticker[] = tab === "recent"
    ? recent
    : tab === "favorites"
      ? favorites
      : (activePackage?.stickers.map((s) => ({
          packageId: activePackage.packageId,
          stickerId: s.stickerId,
          imageUrl: s.imageUrl,
        })) ?? []);

  return (
    <div class="picker" aria-label={tt("chat.btn.sticker", "スタンプ")}>
      <div class="picker-tabs" role="tablist" aria-label="スタンプパッケージ">
        <button type="button" role="tab" aria-selected={tab === "recent"}
          class={tab === "recent" ? "active" : ""} onClick={() => setTab("recent")}>{tt("desktop.calendar.button.recent", "最近")}</button>
        <button type="button" role="tab" aria-selected={tab === "favorites"}
          class={tab === "favorites" ? "active" : ""} onClick={() => setTab("favorites")}>{tt("talk.label.favorite.title", "お気に入り")}</button>
        {stickerPackages.map((p) => (
          <button key={p.packageId} type="button" role="tab" aria-selected={tab === p.packageId}
            class={tab === p.packageId ? "active" : ""} onClick={() => setTab(p.packageId)}>{p.name}</button>
        ))}
      </div>
      {packages === null && <div class="muted picker-empty">パッケージを読み込み中...</div>}
      {packages !== null && packages.length === 0 && (
        <div class="muted picker-empty">
          所有パッケージを取得できませんでした。パッケージIDを指定して追加できます。
        </div>
      )}
      <div class="picker-grid picker-grid-sticker">
        {shownStickers.map(stickerCell)}
        {shownStickers.length === 0 && packages !== null && (
          <span class="muted picker-empty">{tab === "recent" ? "最近使ったスタンプはありません" : tab === "favorites" ? "お気に入りはありません" : "このパッケージのスタンプを取得できませんでした"}</span>
        )}
      </div>
      <form
        class="picker-add"
        onSubmit={(e) => {
          e.preventDefault();
          const id = addId.trim();
          if (!id) return;
          const next = [...customIds.filter((c) => c.id !== id), { id, emoji: false }];
          setCustomIds(next);
          saveJson(CUSTOM_PACKAGES_KEY, next);
          setAddId("");
          setTab(id);
        }}
      >
        <input
          type="text"
          inputMode="numeric"
          placeholder="パッケージIDで追加"
          aria-label="パッケージIDで追加"
          value={addId}
          onInput={(e) => setAddId((e.currentTarget as HTMLInputElement).value)}
        />
        <button type="submit" class="btn btn-small btn-outline">{tt("desktop.addchatpopup.button.add", "追加")}</button>
      </form>
    </div>
  );
}

/**
 * Combination sticker (スタンプアレンジ) canvas: up to 6 stickers,
 * drag to move (pointer events, touch friendly), sliders for scale /
 * rotation of the selected sticker. Packages with
 * availableForCombinationSticker=false or useType=FORBIDDEN are
 * excluded; SAME_PACKAGE packages restrict the canvas to that package.
 */
export function CombinationCanvas({ packages, loading, onSend }: {
  packages: StickerPackageDto[];
  loading: boolean;
  onSend: (layouts: CombinationLayout[]) => void;
}) {
  const usable = packages.filter(
    (p) => p.availableForCombinationSticker !== false && p.combinationUseType !== "FORBIDDEN",
  );
  const [layouts, setLayouts] = useState<CombinationLayout[]>([]);
  const [selected, setSelected] = useState(0);
  const [notice, setNotice] = useState("");
  const dragRef = useRef<{ index: number; dx: number; dy: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const add = (pkg: StickerPackageDto, stickerId: string, imageUrl: string) => {
    if (layouts.length >= 6) { setNotice("最大6個までです"); return; }
    const samePackage = layouts.some((l) => {
      const owner = usable.find((p) => p.packageId === l.packageId);
      return owner?.combinationUseType === "SAME_PACKAGE";
    });
    if ((samePackage || pkg.combinationUseType === "SAME_PACKAGE") &&
        layouts.length && layouts[0].packageId !== pkg.packageId) {
      setNotice("このパッケージは同一パッケージ内でのみ組み合わせできます");
      return;
    }
    setNotice("");
    const offset = layouts.length * 24;
    setLayouts([...layouts, {
      packageId: pkg.packageId, stickerId, imageUrl,
      x: 90 + offset, y: 70 + offset, width: 140, height: 140, rotation: 0,
    }]);
    setSelected(layouts.length);
  };

  const update = (index: number, patch: Partial<CombinationLayout>) => {
    setLayouts(layouts.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  };

  const sel = layouts[selected];
  return (
    <div class="picker picker-combination" aria-label={tt("desktop.arrangedsticker.title.stickerarranging", "スタンプアレンジ")}>
      <div class="combination-canvas" ref={canvasRef} aria-label="アレンジキャンバス">
        {layouts.map((l, i) => (
          <CachedImg
            key={i}
            src={l.imageUrl}
            alt={`スタンプ ${l.stickerId}`}
            class={`combination-item ${i === selected ? "selected" : ""}`}
            style={{
              left: `${(l.x / 370) * 100}%`, top: `${(l.y / 320) * 100}%`,
              width: `${(l.width / 370) * 100}%`,
              transform: `rotate(${l.rotation}deg)`,
              zIndex: i + 1,
            }}
            draggable={false}
            onPointerDown={(e) => {
              setSelected(i);
              const rect = canvasRef.current?.getBoundingClientRect();
              if (!rect) return;
              dragRef.current = {
                index: i,
                dx: ((e.clientX - rect.left) / rect.width) * 370 - l.x,
                dy: ((e.clientY - rect.top) / rect.height) * 320 - l.y,
              };
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const drag = dragRef.current;
              const rect = canvasRef.current?.getBoundingClientRect();
              if (!drag || drag.index !== i || !rect) return;
              update(i, {
                x: Math.max(0, Math.min(330, ((e.clientX - rect.left) / rect.width) * 370 - drag.dx)),
                y: Math.max(0, Math.min(280, ((e.clientY - rect.top) / rect.height) * 320 - drag.dy)),
              });
            }}
            onPointerUp={() => { dragRef.current = null; }}
          />
        ))}
        {layouts.length === 0 && (
          <span class="muted combination-empty">下からスタンプを選んで配置（最大6個）</span>
        )}
      </div>
      {sel && (
        <div class="combination-controls">
          <label>大きさ
            <input type="range" min={40} max={300} value={sel.width} aria-label="大きさ"
              onInput={(e) => {
                const v = Number((e.currentTarget as HTMLInputElement).value);
                update(selected, { width: v, height: v });
              }} />
          </label>
          <label>回転
            <input type="range" min={-180} max={180} value={sel.rotation} aria-label="回転"
              onInput={(e) => update(selected, {
                rotation: Number((e.currentTarget as HTMLInputElement).value),
              })} />
          </label>
          <button type="button" class="btn btn-ghost btn-small"
            onClick={() => {
              setLayouts(layouts.filter((_, i) => i !== selected));
              setSelected(0);
            }}>取り除く</button>
        </div>
      )}
      <div class="combination-actions">
        <span class="muted">{layouts.length} / 6</span>
        {notice && <span role="alert">{notice}</span>}
        <button type="button" class="btn btn-ghost btn-small" disabled={!layouts.length}
          onClick={() => { setLayouts([]); setSelected(0); }}>クリア</button>
        <button type="button" class="btn btn-primary btn-small" disabled={!layouts.length}
          onClick={() => onSend(layouts)}>アレンジして送信</button>
      </div>
      {loading && <div class="muted picker-empty">パッケージを読み込み中...</div>}
      {!loading && usable.length === 0 && (
        <div class="muted picker-empty">アレンジ可能なスタンプパッケージがありません</div>
      )}
      <div class="picker-grid picker-grid-sticker">
        {usable.flatMap((pkg) => pkg.stickers.map((st) => (
          <button key={`${pkg.packageId}:${st.stickerId}`} type="button" class="sticker-cell"
            aria-label={`アレンジに追加 スタンプ ${st.stickerId}`}
            onClick={() => add(pkg, st.stickerId, st.imageUrl)}>
            <CachedImg src={st.imageUrl} alt="" />
          </button>
        )))}
      </div>
    </div>
  );
}
