#!/usr/bin/env node
// 基本（標準）/ ブラック着せ替えの theme.zip を base64入りJSとして
// themes/ にキャッシュする。build:pages が docs/ へコピーし、
// https://piloking.github.io/linejs-app/theme-basic.js / theme-black.js
// として配信される。ブックマークレット形態は dl.shop.line.naver.jp
// への http 取得が mixed content でブロックされるため、https の
// このキャッシュから読む（theme拡張panelの「標準（基本）を適用」/
// 「ブラックを適用」ボタン）。
//
// 取得元は http（https は証明書エラー ERR_CERT_COMMON_NAME_INVALID）。
// version は所持一覧 getOwnedProductSummaries の latestVersion 実測値。
// 更新時は version を上げて再実行する。
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const THEMES = [
  { id: "basic", name: "基本", productId: "3e261192-3a69-4849-b35d-35aeddd5a368", version: 5 },
  { id: "black", name: "ブラック", productId: "34afc5b4-f330-40bc-a2ea-fae94207847a", version: 334 },
];

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(repoRoot, "themes");
mkdirSync(outDir, { recursive: true });

for (const theme of THEMES) {
  const { productId, version } = theme;
  const url =
    "http://dl.shop.line.naver.jp/themeshop/v1/products/" +
    `${productId.slice(0, 2)}/${productId.slice(2, 4)}/${productId.slice(4, 6)}/` +
    `${productId}/${version}/ANDROID/theme.zip`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${theme.id}: HTTP ${res.status} ${url}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error(`${theme.id}: not a zip`);
  const zipBase64 = Buffer.from(bytes).toString("base64");
  const js =
    `// ${theme.name}着せ替え theme.zip キャッシュ（base64）。生成: scripts/fetch-theme-cache.mjs\n` +
    `(globalThis.__linejsThemeCache ??= {})[${JSON.stringify(theme.id)}] = ` +
    `${JSON.stringify({ ...theme, zipBase64 })};\n`;
  const out = join(outDir, `theme-${theme.id}.js`);
  writeFileSync(out, js);
  console.log(`${out}: zip ${bytes.length}B -> js ${js.length}B (version ${version})`);
}
