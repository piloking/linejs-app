// Sticker / emoji picker.
//
// Stickers: package tabs from backend.listStickerPackages() (owned
// packages; empty when the shop fetch fails — then recent/favorites
// and manual package-id entry still work), recently used, favorites.
// Images load directly via <img> (stickershop.line-scdn.net,
// referrerpolicy=no-referrer).
// Emoji: Unicode categories + search + recent, inserted into the
// composer text. LINE emoji (sticon) packages from the same package
// list insert a "(emoji)" placeholder and are sent with REPLACE
// metadata (see backend SendOptions.lineEmojis).

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CombinationLayout, LineBackend, StickerPackageDto } from "../backend/types";
import { Icon } from "./icons";

export interface RecentSticker { packageId: string; stickerId: string; imageUrl: string }

const RECENT_KEY = "linejs-app:recentStickers";
const FAVORITE_KEY = "linejs-app:favoriteStickers";
const RECENT_EMOJI_KEY = "linejs-app:recentEmojis";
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
export function loadRecentEmojis(): string[] {
  return loadJson<string[]>(RECENT_EMOJI_KEY, []);
}
export function recordRecentEmoji(emoji: string): string[] {
  const next = [emoji, ...loadRecentEmojis().filter((e) => e !== emoji)].slice(0, 24);
  saveJson(RECENT_EMOJI_KEY, next);
  return next;
}

/** Package built from a manually entered package id (sticker ids 1..40). */
export function customPackage(packageId: string, emoji = false): StickerPackageDto {
  return {
    packageId,
    name: `${emoji ? "絵文字" : "スタンプ"} ${packageId}`,
    ...(emoji ? { emoji: true } : {}),
    stickers: Array.from({ length: 40 }, (_, i) => ({
      stickerId: String(i + 1),
      imageUrl: emoji
        ? `https://stickershop.line-scdn.net/sticonshop/v1/sticon/${packageId}/android/${i + 1}.png`
        : `https://stickershop.line-scdn.net/stickershop/v1/sticker/${i + 1}/android/sticker.png`,
    })),
  };
}

export const EMOJI_CATEGORIES: { id: string; label: string; emojis: [string, string][] }[] = [
  { id: "face", label: "顔", emojis: [
    ["😀", "笑顔 にこにこ"], ["😁", "笑顔 歯"], ["😂", "笑い泣き"], ["🤣", "爆笑"], ["😊", "ほほえみ"],
    ["😍", "ハート目"], ["😘", "キス"], ["😎", "サングラス"], ["🤔", "考える"], ["😅", "苦笑い 汗"],
    ["😭", "泣く 号泣"], ["😱", "悲鳴"], ["🥺", "お願い"], ["😴", "眠い"], ["🤗", "ハグ"],
    ["😡", "怒り"], ["🥳", "パーティー"], ["😇", "天使"], ["🤩", "スター"], ["😋", "おいしい"],
  ] },
  { id: "gesture", label: "手・人", emojis: [
    ["👍", "いいね"], ["👎", "だめ"], ["👏", "拍手"], ["🙏", "お願い 感謝"], ["💪", "筋肉"],
    ["👀", "目"], ["🙌", "万歳"], ["👋", "手振り"], ["✌️", "ピース"], ["🤝", "握手"],
    ["👌", "OK"], ["🫶", "ハート手"], ["💃", "ダンス"], ["🏃", "走る"], ["🧑", "人"],
  ] },
  { id: "heart", label: "ハート・記号", emojis: [
    ["❤️", "ハート 赤"], ["💔", "失恋"], ["🔥", "炎"], ["✨", "きらきら"], ["🎉", "クラッカー"],
    ["✅", "チェック"], ["❌", "バツ"], ["❓", "疑問"], ["❗", "感嘆"], ["💯", "100点"],
    ["⭐", "星"], ["💦", "汗"], ["💤", "zzz 眠い"], ["🎵", "音楽"], ["💡", "ひらめき"],
  ] },
  { id: "food", label: "食べ物", emojis: [
    ["🍺", "ビール"], ["🍜", "ラーメン"], ["☕", "コーヒー"], ["🎂", "ケーキ"], ["🍣", "寿司"],
    ["🍙", "おにぎり"], ["🍔", "バーガー"], ["🍦", "アイス"], ["🍎", "りんご"], ["🍓", "いちご"],
  ] },
  { id: "nature", label: "自然・動物", emojis: [
    ["🌸", "桜"], ["🐶", "犬"], ["🐱", "猫"], ["🌧️", "雨"], ["☀️", "晴れ"],
    ["🌙", "月"], ["🌊", "波"], ["🍀", "クローバー"], ["🐰", "うさぎ"], ["🦊", "きつね"],
  ] },
];

export function searchEmojis(query: string): string[] {
  const q = query.trim();
  if (!q) return [];
  const out: string[] = [];
  for (const cat of EMOJI_CATEGORIES) {
    for (const [emoji, keywords] of cat.emojis) {
      if (keywords.includes(q) || emoji === q) out.push(emoji);
    }
  }
  return out;
}

interface PickerProps {
  backend: LineBackend;
  mode: "sticker" | "emoji" | "combination";
  onSendSticker: (packageId: string, stickerId: string, imageUrl: string) => void;
  onInsertEmoji: (emoji: string) => void;
  onInsertLineEmoji: (productId: string, sticonId: string) => void;
  onSendCombination?: (layouts: CombinationLayout[]) => void;
}

export function Picker({ backend, mode, onSendSticker, onInsertEmoji, onInsertLineEmoji, onSendCombination }: PickerProps) {
  const [packages, setPackages] = useState<StickerPackageDto[] | null>(null);
  const [tab, setTab] = useState<string>("recent");
  const [recent, setRecent] = useState<RecentSticker[]>(() => loadRecentStickers());
  const [favorites, setFavorites] = useState<RecentSticker[]>(() => loadFavoriteStickers());
  const [customIds, setCustomIds] = useState<{ id: string; emoji: boolean }[]>(
    () => loadJson(CUSTOM_PACKAGES_KEY, []),
  );
  const [addId, setAddId] = useState("");
  const [emojiCat, setEmojiCat] = useState("face");
  const [emojiQuery, setEmojiQuery] = useState("");
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => loadRecentEmojis());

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
        <img src={s.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer"
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
      </button>
      <button
        type="button"
        class={`sticker-fav ${isFavorite(s) ? "active" : ""}`}
        aria-label={isFavorite(s) ? "お気に入りから外す" : "お気に入りに追加"}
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
    const searched = searchEmojis(emojiQuery);
    const shown = emojiQuery.trim()
      ? searched
      : emojiCat === "recent"
        ? recentEmojis
        : emojiCat.startsWith("line:")
          ? []
          : (EMOJI_CATEGORIES.find((c) => c.id === emojiCat)?.emojis.map(([e]) => e) ?? []);
    const linePkg = emojiCat.startsWith("line:")
      ? emojiPackages.find((p) => p.packageId === emojiCat.slice(5))
      : undefined;
    return (
      <div class="picker picker-emoji" aria-label="絵文字">
        <div class="picker-tabs" role="tablist" aria-label="絵文字カテゴリ">
          <button type="button" role="tab" aria-selected={emojiCat === "recent"}
            class={emojiCat === "recent" ? "active" : ""} onClick={() => setEmojiCat("recent")}>最近</button>
          {EMOJI_CATEGORIES.map((c) => (
            <button key={c.id} type="button" role="tab" aria-selected={emojiCat === c.id}
              class={emojiCat === c.id ? "active" : ""} onClick={() => setEmojiCat(c.id)}>{c.label}</button>
          ))}
          {emojiPackages.map((p) => (
            <button key={p.packageId} type="button" role="tab" aria-selected={emojiCat === `line:${p.packageId}`}
              class={emojiCat === `line:${p.packageId}` ? "active" : ""}
              onClick={() => setEmojiCat(`line:${p.packageId}`)}>{p.name}</button>
          ))}
        </div>
        <input
          class="picker-search"
          type="search"
          placeholder="絵文字を検索"
          aria-label="絵文字を検索"
          value={emojiQuery}
          onInput={(e) => setEmojiQuery((e.currentTarget as HTMLInputElement).value)}
        />
        <div class="picker-grid">
          {linePkg && !emojiQuery.trim()
            ? linePkg.stickers.map((s) => (
              <button key={s.stickerId} type="button" class="emoji-cell line-emoji-cell"
                aria-label={`LINE絵文字 ${s.stickerId}`}
                onClick={() => onInsertLineEmoji(linePkg.packageId, s.stickerId)}>
                <img src={s.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
              </button>
            ))
            : shown.map((e) => (
              <button key={e} type="button" class="emoji-cell"
                onClick={() => { setRecentEmojis(recordRecentEmoji(e)); onInsertEmoji(e); }}>{e}</button>
            ))}
          {shown.length === 0 && !linePkg && <span class="muted picker-empty">該当なし</span>}
        </div>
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
    <div class="picker" aria-label="スタンプ">
      <div class="picker-tabs" role="tablist" aria-label="スタンプパッケージ">
        <button type="button" role="tab" aria-selected={tab === "recent"}
          class={tab === "recent" ? "active" : ""} onClick={() => setTab("recent")}>最近</button>
        <button type="button" role="tab" aria-selected={tab === "favorites"}
          class={tab === "favorites" ? "active" : ""} onClick={() => setTab("favorites")}>お気に入り</button>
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
          <span class="muted picker-empty">{tab === "recent" ? "最近使ったスタンプはありません" : tab === "favorites" ? "お気に入りはありません" : "スタンプがありません"}</span>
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
        <button type="submit" class="btn btn-small btn-outline">追加</button>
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
    <div class="picker picker-combination" aria-label="スタンプアレンジ">
      <div class="combination-canvas" ref={canvasRef} aria-label="アレンジキャンバス">
        {layouts.map((l, i) => (
          <img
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
            referrerPolicy="no-referrer"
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
            <img src={st.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
          </button>
        )))}
      </div>
    </div>
  );
}
