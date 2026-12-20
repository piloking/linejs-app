#!/usr/bin/env node
// Generate bookmarklet/loader.txt: a one-line `javascript:` URL that loads
// the hosted bookmarklet bundle. By default it loads the fixed-name
// latest bundle (linejs-app.js), so a registered bookmarklet always runs
// the newest release without re-registering; pass a versioned bundle URL
// (--bundle-url) to pin a specific version.
//
// Usage:
//   node bookmarklet/make-loader.mjs [--bundle-url <url>] [--out <path>]
//   BUNDLE_URL=https://host/linejs-app-0.1.0.js node bookmarklet/make-loader.mjs
//
// Loading mechanism: the loader inserts a classic <script> element.
// Classic-script execution is not subject to CORS (no-cors), so the
// hosting side does NOT need Access-Control-Allow-Origin — unlike a
// dynamic import() of a cross-origin module, which does. (The bundle is
// a single-file IIFE, so it runs as a classic script.) HTTPS hosting is
// still required (mixed content), and the host error page must not send
// a CSP that blocks external scripts (legy-jp error pages send none, as
// measured 2026-12-19). SRI cannot be used without CORS, so integrity
// rests on the HTTPS host. Load failures surface via script.onerror as
// an alert; the error detail is opaque in no-cors mode.
//
// Output format: plain `javascript:` URL with the readable loader
// code as-is (returned to the normal form 2026-12-20).
//
// Default bundle URL assumes GitHub Pages hosting and points at the
// fixed-name latest bundle:
//   https://piloking.github.io/linejs-app/linejs-app.js
// (build-pages.mjs copies each release bundle to that name in addition
// to the versioned linejs-app-<version>.js, which stays for pinned /
// rollback bookmarklets.) Override with --bundle-url / BUNDLE_URL, e.g.
// a versioned URL to pin. Each click cache-busts with a timestamp so
// the fixed-name URL never serves a stale cached bundle, the bundle
// re-executes, and its mount() toggles on/off.
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const PAGES_BASE_URL = "https://piloking.github.io/linejs-app";

/** Fixed-name bundle URL that always serves the latest release. */
export const LATEST_BUNDLE_URL = `${PAGES_BASE_URL}/linejs-app.js`;

/** Versioned (pinned) bundle URL for a specific release. */
export function versionedBundleUrl(version) {
  return `${PAGES_BASE_URL}/linejs-app-${version}.js`;
}

/**
 * Default bundle URL: the fixed-name latest bundle, so the default
 * loader always picks up the newest release. The version argument is
 * accepted (and ignored) for callers written against the old
 * versioned-default signature.
 */
export function defaultBundleUrl(_version) {
  return LATEST_BUNDLE_URL;
}

/** Loader code (plain, readable). */
export function buildPlainLoaderCode(bundleUrl) {
  return (
    `(()=>{const u=${JSON.stringify(bundleUrl)};` +
    `const s=document.createElement("script");` +
    // Force UTF-8: a classic script otherwise inherits the host error
    // page's encoding (no charset -> mojibake for Japanese strings).
    `s.charset="utf-8";` +
    `s.src=u+(u.includes("?")?"&":"?")+"t="+Date.now();` +
    `s.onload=()=>s.remove();` +
    `s.onerror=()=>{s.remove();alert("linejs-app の読み込みに失敗しました（詳細は取得できません。配信URLとHTTPSを確認してください）");};` +
    `document.head.appendChild(s);})()`
  );
}

/** Primary output: plain `javascript:` URL. */
export function buildLoader(bundleUrl) {
  return `javascript:${buildPlainLoaderCode(bundleUrl)}`;
}

export function buildPlainLoader(bundleUrl) {
  return buildLoader(bundleUrl);
}

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const bundleUrl =
    argValue("--bundle-url") ?? process.env.BUNDLE_URL ?? defaultBundleUrl();
  const outPath = resolve(argValue("--out") ?? join(here, "loader.txt"));

  if (!/^https:\/\//.test(bundleUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(bundleUrl)) {
    console.error(`bundle URL must be https:// (or http://127.0.0.1 for local dev): ${bundleUrl}`);
    process.exit(1);
  }
  const loader = buildLoader(bundleUrl);
  writeFileSync(outPath, loader + "\n");
  console.log(`wrote ${outPath} (plain javascript: form)`);
  console.log(loader);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
