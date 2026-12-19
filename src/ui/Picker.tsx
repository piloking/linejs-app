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

import { useEffect, useMemo, useState } from "preact/hooks";
import type { LineBackend, StickerPackageDto } from "../backend/types";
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
  mode: "sticker" | "emoji";
  onSendSticker: (packageId: string, stickerId: string, imageUrl: string) => void;
  onInsertEmoji: (emoji: string) => void;
  onInsertLineEmoji: (productId: string, sticonId: string) => void;
}

export function Picker({ backend, mode, onSendSticker, onInsertEmoji, onInsertLineEmoji }: PickerProps) {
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
