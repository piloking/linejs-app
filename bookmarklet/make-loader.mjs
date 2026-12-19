#!/usr/bin/env node
// Generate bookmarklet/loader.txt: a one-line `javascript:` URL that
// dynamic-imports the hosted, versioned bookmarklet bundle.
//
// Usage:
//   node bookmarklet/make-loader.mjs [--bundle-url <url>] [--out <path>]
//   BUNDLE_URL=https://host/linejs-app-0.1.0.js node bookmarklet/make-loader.mjs
//
// The bundle must be served over HTTPS with `Access-Control-Allow-Origin`
// (dynamic import() of a cross-origin module requires CORS). The default
// URL is a placeholder: replace it with the real hosting URL before use.
// Each click cache-busts with a timestamp so the bundle re-executes and
// its mount() toggles the app on/off.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const VERSION = pkg.version ?? "0.1.0";
// Versioned bundle file name, matching vite.bookmarklet.config.ts output.
const DEFAULT_BUNDLE_URL = `https://example.com/linejs-app/linejs-app-${VERSION}.js`;
const bundleUrl = argValue("--bundle-url") ?? process.env.BUNDLE_URL ?? DEFAULT_BUNDLE_URL;
const outPath = resolve(argValue("--out") ?? join(here, "loader.txt"));

if (!/^https:\/\//.test(bundleUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(bundleUrl)) {
  console.error(`bundle URL must be https:// (or http://127.0.0.1 for local dev): ${bundleUrl}`);
  process.exit(1);
}
if (!bundleUrl.includes(VERSION)) {
  console.warn(`warning: bundle URL does not contain version ${VERSION}: ${bundleUrl}`);
}

const loader =
  `javascript:(()=>{const u=${JSON.stringify(bundleUrl)};` +
  `import(u+(u.includes("?")?"&":"?")+"t="+Date.now())` +
  `.catch(e=>alert("linejs-app の読み込みに失敗しました: "+e));})()`;

writeFileSync(outPath, loader + "\n");
console.log(`wrote ${outPath}`);
console.log(loader);
if (bundleUrl === DEFAULT_BUNDLE_URL) {
  console.warn("note: placeholder bundle URL; pass --bundle-url <https://...> for real use");
}
