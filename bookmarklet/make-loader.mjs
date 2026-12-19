#!/usr/bin/env node
// Generate bookmarklet/loader.txt: a one-line `javascript:` URL that loads
// the hosted, versioned bookmarklet bundle.
//
// Usage:
//   node bookmarklet/make-loader.mjs [--bundle-url <url>] [--out <path>] [--plain]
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
// Output format: the primary output is base64url "data" form — the
// loader code (Japanese alert text, quotes, …) is base64url-encoded and
// the bookmarklet body is a small ASCII decode-and-eval wrapper, so the
// whole URL is copy-safe URL-safe characters. `--plain` emits the plain
// loader instead (debugging only; not the primary form).
//
// Default bundle URL assumes GitHub Pages hosting:
//   https://piloking.github.io/linejs-app/linejs-app-<version>.js
// Override with --bundle-url / BUNDLE_URL. Each click cache-busts with a
// timestamp so the bundle re-executes and its mount() toggles on/off.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

export const PAGES_BASE_URL = "https://piloking.github.io/linejs-app";

export function defaultBundleUrl(version) {
  return `${PAGES_BASE_URL}/linejs-app-${version}.js`;
}

/** Plain loader code (the payload that gets base64url-encoded). */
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

export function encodeBase64Url(text) {
  return Buffer.from(text, "utf8").toString("base64url");
}

export function decodeBase64Url(data) {
  return Buffer.from(data, "base64url").toString("utf8");
}

/**
 * Primary output: `javascript:` URL whose body is a decode-and-eval
 * wrapper around the base64url-encoded loader code. The payload alphabet
 * is [A-Za-z0-9_-] only (no padding), so copying cannot break escapes.
 */
export function buildLoader(bundleUrl) {
  const data = encodeBase64Url(buildPlainLoaderCode(bundleUrl));
  return (
    `javascript:(()=>{const b="${data}";` +
    `const s=atob(b.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-b.length%4)%4));` +
    `eval(new TextDecoder().decode(Uint8Array.from(s,c=>c.charCodeAt(0))));})()`
  );
}

export function buildPlainLoader(bundleUrl) {
  return `javascript:${buildPlainLoaderCode(bundleUrl)}`;
}

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const version = pkg.version ?? "0.1.0";
  const bundleUrl =
    argValue("--bundle-url") ?? process.env.BUNDLE_URL ?? defaultBundleUrl(version);
  const outPath = resolve(argValue("--out") ?? join(here, "loader.txt"));
  const plain = process.argv.includes("--plain");

  if (!/^https:\/\//.test(bundleUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(bundleUrl)) {
    console.error(`bundle URL must be https:// (or http://127.0.0.1 for local dev): ${bundleUrl}`);
    process.exit(1);
  }
  if (!bundleUrl.includes(version)) {
    console.warn(`warning: bundle URL does not contain version ${version}: ${bundleUrl}`);
  }

  const loader = plain ? buildPlainLoader(bundleUrl) : buildLoader(bundleUrl);
  writeFileSync(outPath, loader + "\n");
  console.log(`wrote ${outPath}${plain ? " (plain form; primary output is base64url)" : " (base64url form)"}`);
  console.log(loader);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
