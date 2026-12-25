#!/usr/bin/env node
// Generate the Tampermonkey / Violentmonkey userscript loader
// (linejs-app.user.js) and its update-check metadata file
// (linejs-app.meta.js, metadata block only). Same shape as
// make-loader.mjs: the userscript is a small loader that injects the
// fixed-name latest bundle (linejs-app.js, cache-busted) as a classic
// <script>, so the app itself always runs the newest release and the
// userscript only needs an update when the loader changes.
//
// Unlike the bookmarklet, the loader runs automatically when
// https://legy-jp.line-apps.com/sn is opened (@match is an exact path
// match, so API responses under /sn/... never trigger it), and it
// hands the bundle a GM_xmlhttpRequest bridge before injecting it:
//
//   window.__linejsGmFetch = (details) => GM_xmlhttpRequest(details)
//   window.__linejsGmInfo = { scriptHandler: ... }
//
// The bundle grabs both and deletes them immediately, so the bridge is
// only exposed on window until the bundle starts. With @sandbox raw
// (Tampermonkey) / @inject-into page (Violentmonkey) the loader runs
// in the page realm, so the bundle keeps the bookmarklet's origin,
// storage, and DOM behaviour; the bridge only adds cross-origin
// requests (OBS, theme store, ...) that plain fetch cannot do.
// GM_info needs no @grant (both managers always provide it).
// In a manager without GM_xmlhttpRequest the bridge is simply not
// set and the bundle degrades to bookmarklet-equivalent behaviour.
//
// Usage:
//   node bookmarklet/make-userscript.mjs [--bundle-url <url>]
//                                        [--out-dir <dir>]
// Version is read mechanically from package.json (@version must stay
// in sync with the release for @updateURL checks to work).
// build-pages.mjs imports the builders below and writes both files
// into docs/ alongside the bundle.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LATEST_BUNDLE_URL, PAGES_BASE_URL } from "./make-loader.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

export const USERSCRIPT_NAME = "linejs-app.user.js";
export const USERSCRIPT_META_NAME = "linejs-app.meta.js";

/**
 * Known cross-origin hosts the bundle may reach through
 * GM_xmlhttpRequest, declared individually so managers can pre-allow
 * them without a confirmation dialog. The trailing "*" covers
 * arbitrary hosts (lineext network.fetch, media-cache CDN URLs);
 * Tampermonkey still asks once per undeclared domain there.
 * localhost / private IPs are deliberately not enumerated.
 */
export const CONNECT_HOSTS = [
  "obs.line-apps.com",
  "obs-jp.line-apps.com",
  "obs.line-scdn.net",
  "dl.shop.line.naver.jp",
  "piloking.github.io",
  "stickershop.line-scdn.net",
  "profile.line-scdn.net",
  "w.line.me",
  "square-api.line.me",
  "api.line.me",
  "access.line.me",
  "legy-jp.line-apps.com",
  "legy.line-apps.com",
  "legy-backup.line-apps.com",
  "gf.line.naver.jp",
  "*",
];

function assertVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    throw new Error(`userscript @version must be x.y.z, got: ${version}`);
  }
}

/**
 * Metadata block (==UserScript== ... ==/UserScript==).
 * updateURL/downloadURL are derived from the bundle URL's directory,
 * which is the Pages base by default:
 *   https://piloking.github.io/linejs-app/linejs-app.meta.js
 *   https://piloking.github.io/linejs-app/linejs-app.user.js
 */
export function buildUserscriptMetadata({ version, bundleUrl = LATEST_BUNDLE_URL }) {
  assertVersion(version);
  const baseUrl = bundleUrl.replace(/\/[^/]*$/, "");
  const lines = [
    ["@name", "linejs-app"],
    ["@namespace", `${PAGES_BASE_URL}/`],
    ["@version", version],
    ["@description", "LINE Chrome拡張UIのPreact再実装。legy-jpの/snを開くと自動起動します。"],
    // Exact path match: /sn only, never /sn/api/... (query strings are
    // not part of match-pattern comparison, so /sn?x=1 still runs).
    ["@match", "https://legy-jp.line-apps.com/sn"],
    ["@run-at", "document-end"],
    ["@grant", "GM_xmlhttpRequest"],
    // Page-realm execution in both managers (see header comment).
    ["@sandbox", "raw"],
    ["@inject-into", "page"],
    ...CONNECT_HOSTS.map((host) => ["@connect", host]),
    ["@updateURL", `${baseUrl}/${USERSCRIPT_META_NAME}`],
    ["@downloadURL", `${baseUrl}/${USERSCRIPT_NAME}`],
  ];
  const width = Math.max(...lines.map(([key]) => key.length));
  return [
    "// ==UserScript==",
    ...lines.map(([key, value]) => `// ${key.padEnd(width)} ${value}`),
    "// ==/UserScript==",
  ].join("\n");
}

/** Loader body: GM bridge handoff + classic-script bundle injection. */
export function buildUserscriptBody(bundleUrl = LATEST_BUNDLE_URL) {
  return `(() => {
  "use strict";
  // Already running (e.g. started from the bookmarklet): injecting the
  // bundle again would toggle it off, so do nothing. There is no
  // restore button; disable the userscript and reload to restore.
  if (window.__linePreactBookmarklet) return;
  // GM bridge for the bundle, which grabs and deletes both globals as
  // soon as it starts. Without GM_xmlhttpRequest (manager without GM
  // support) the bridge is left unset and the bundle degrades to
  // bookmarklet-equivalent behaviour instead of failing here.
  if (typeof GM_xmlhttpRequest === "function") {
    window.__linejsGmFetch = (details) => GM_xmlhttpRequest(details);
  }
  window.__linejsGmInfo = { scriptHandler: (typeof GM_info !== "undefined" && GM_info && GM_info.scriptHandler) || null };
  const u = ${JSON.stringify(bundleUrl)};
  const s = document.createElement("script");
  // Force UTF-8: a classic script otherwise inherits the host error
  // page's encoding (no charset -> mojibake for Japanese strings).
  s.charset = "utf-8";
  // Cache-bust so the fixed-name URL never serves a stale bundle.
  s.src = u + (u.includes("?") ? "&" : "?") + "t=" + Date.now();
  s.onload = () => s.remove();
  s.onerror = () => {
    s.remove();
    alert("linejs-app の読み込みに失敗しました（詳細は取得できません。配信URLとHTTPSを確認してください）");
  };
  (document.head || document.documentElement).appendChild(s);
})();`;
}

/** Full .user.js content: metadata block + loader body. */
export function buildUserscript({ version, bundleUrl = LATEST_BUNDLE_URL }) {
  return `${buildUserscriptMetadata({ version, bundleUrl })}\n\n${buildUserscriptBody(bundleUrl)}\n`;
}

/** .meta.js content: metadata block only, for update checks. */
export function buildUserscriptMeta({ version, bundleUrl = LATEST_BUNDLE_URL }) {
  return `${buildUserscriptMetadata({ version, bundleUrl })}\n`;
}

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const version = pkg.version;
  const bundleUrl =
    argValue("--bundle-url") ?? process.env.BUNDLE_URL ?? LATEST_BUNDLE_URL;
  const outDir = resolve(argValue("--out-dir") ?? join(repoRoot, "docs"));

  if (!/^https:\/\//.test(bundleUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(bundleUrl)) {
    console.error(`bundle URL must be https:// (or http://127.0.0.1 for local dev): ${bundleUrl}`);
    process.exit(1);
  }
  mkdirSync(outDir, { recursive: true });
  const userPath = join(outDir, USERSCRIPT_NAME);
  const metaPath = join(outDir, USERSCRIPT_META_NAME);
  writeFileSync(userPath, buildUserscript({ version, bundleUrl }));
  writeFileSync(metaPath, buildUserscriptMeta({ version, bundleUrl }));
  console.log(`wrote ${userPath} (userscript loader, version ${version}, bundle ${bundleUrl})`);
  console.log(`wrote ${metaPath} (metadata only, for update checks)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
