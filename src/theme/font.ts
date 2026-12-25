// 拡張着せ替えフォント（ui.setThemeFont）の検証と適用定数。
//
// フォントは拡張着せ替えデータの独立要素として本体が保持し、
// 拡張着せ替え表示中のみ @font-face + CSS変数 --font-family で
// 全体へ反映する（ライト（標準）/ダーク（ブラック）では無効）。
// 受け付けるのは woff2 / woff / ttf / otf のみで、拡張子や
// Blob.type ではなくマジックバイトで形式を判定する。

export type ThemeFontFormat = "woff2" | "woff" | "ttf" | "otf";

/** フォントファイルの上限（10MB）。日本語フォントの woff2 でも収まる大きさ。 */
export const MAX_THEME_FONT_BYTES = 10 * 1024 * 1024;

/** @font-face で登録する固定ファミリー名（拡張側の名前は表示用にだけ使う）。 */
export const THEME_FONT_FAMILY = "lineext-theme-font";

/** 既定フォントスタック（styles.css の --font-family 既定値と一致させる）。 */
export const DEFAULT_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Helvetica Neue", helvetica, "Hiragino Sans", arial, "MS PGothic", sans-serif';

export interface ThemeFont {
  blob: Blob;
  format: ThemeFontFormat;
  /** 表示名（ファイル名等）。CSS の font-family には使わない。 */
  name?: string;
}

const FONT_MIME: Record<ThemeFontFormat, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
};

export function themeFontMime(format: ThemeFontFormat): string {
  return FONT_MIME[format];
}

/** @font-face の format() ヒント。 */
export function themeFontCssFormat(format: ThemeFontFormat): string {
  return format === "ttf" ? "truetype" : format === "otf" ? "opentype" : format;
}

const ascii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/**
 * マジックバイトで形式を判定する。対応外・ヘッダ未満の短さは null。
 * - woff2: "wOF2"（ヘッダ48バイト）
 * - woff:  "wOFF"（ヘッダ44バイト）
 * - otf:   "OTTO"（sfnt ヘッダ12バイト）
 * - ttf:   0x00010000 / "true"（sfnt ヘッダ12バイト）
 * TTC（"ttcf"）は単一フォントではないため受け付けない。
 */
export function detectThemeFontFormat(bytes: Uint8Array): ThemeFontFormat | null {
  if (bytes.length < 12) return null;
  const tag = ascii(bytes, 0, 4);
  if (tag === "wOF2") return bytes.length >= 48 ? "woff2" : null;
  if (tag === "wOFF") return bytes.length >= 44 ? "woff" : null;
  if (tag === "OTTO") return "otf";
  if (tag === "true") return "ttf";
  if (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return "ttf";
  }
  return null;
}

/** 表示名の検証・整形。空・非文字列は undefined、長すぎるものは切り詰める。 */
export function sanitizeThemeFontName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // 制御文字は表示・ログを乱すため除く。
  const name = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
  return name || undefined;
}

/**
 * ui.setThemeFont の入力検証。Blob / ArrayBuffer / Uint8Array を受け、
 * サイズ上限とマジックバイトを確認して正規化した Blob を返す。
 * name 省略時は File.name（Blob が File の場合）を使う。
 */
export async function validateThemeFontInput(
  value: unknown,
  name?: unknown,
): Promise<ThemeFont> {
  let bytes: Uint8Array;
  let fileName: string | undefined;
  if (value instanceof Blob) {
    if (value.size > MAX_THEME_FONT_BYTES) {
      throw new Error(`theme font too large (>${MAX_THEME_FONT_BYTES} bytes)`);
    }
    fileName = (value as File).name;
    bytes = new Uint8Array(await value.arrayBuffer());
  } else if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else if (value instanceof Uint8Array) {
    bytes = value;
  } else {
    throw new Error("theme font must be a Blob");
  }
  if (!bytes.length) throw new Error("theme font is empty");
  if (bytes.length > MAX_THEME_FONT_BYTES) {
    throw new Error(`theme font too large (>${MAX_THEME_FONT_BYTES} bytes)`);
  }
  const format = detectThemeFontFormat(bytes);
  if (!format) {
    throw new Error("theme font must be a woff2 / woff / ttf / otf file");
  }
  const displayName = sanitizeThemeFontName(name) ?? sanitizeThemeFontName(fileName);
  return {
    blob: new Blob([bytes as BlobPart], { type: FONT_MIME[format] }),
    format,
    ...(displayName ? { name: displayName } : {}),
  };
}

/** 永続化されたフォントの検証（壊れていれば null で落とし、他要素は残す）。 */
export async function resolveSavedThemeFont(value: unknown): Promise<ThemeFont | null> {
  if (!value || typeof value !== "object") return null;
  const saved = value as Record<string, unknown>;
  try {
    return await validateThemeFontInput(saved.blob, saved.name);
  } catch {
    return null;
  }
}
