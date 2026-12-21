#!/usr/bin/env node
// Assemble dist-extension/ from the vite build (dist/) + extension/, and
// validate the MV3 manifest (JSON, required keys, referenced files exist,
// host_permissions stay minimal).
//
// Usage:
//   node scripts/build-extension.mjs [--dist <dir>] [--extension <dir>]
//                                    [--out <dir>] [--skip-build]
// If dist/index.html is missing and --skip-build is not given, `vite build`
// is run first.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const distDir = resolve(repoRoot, argValue("--dist") ?? "dist");
const extensionDir = resolve(repoRoot, argValue("--extension") ?? "extension");
const outDir = resolve(repoRoot, argValue("--out") ?? "dist-extension");
const skipBuild = process.argv.includes("--skip-build");

// scripting + declarativeNetRequestWithHostAccess are for LIFF in-app
// display only (bridge injection + framing-header strip, scoped to the
// LIFF endpoint origin at runtime; see src/ui/Liff.tsx).
const REQUIRED_PERMISSIONS = [
  "storage", "notifications", "downloads",
  "scripting", "declarativeNetRequestWithHostAccess",
];
const ALLOWED_HOST_SUFFIXES = [
  "legy.line-apps.com",
  "legy-jp.line-apps.com",
  "legy-backup.line-apps.com",
  "gw.line.naver.jp",
  "obs.line-apps.com",
  "obs-jp.line-apps.com",
  "obs.line-scdn.net",
  "stickershop.line-scdn.net",
  "profile.line-scdn.net",
  // liff.fetch proxy destinations (poll / square search APIs).
  "w.line.me",
  "square-api.line.me",
  // theme store download (theme extension network.fetch).
  "dl.shop.line.naver.jp",
];

function fail(errors) {
  console.error("build-extension failed:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

// 1. Ensure the vite build exists.
if (!existsSync(join(distDir, "index.html"))) {
  if (skipBuild) fail([`${distDir}/index.html not found and --skip-build given`]);
  console.log("dist/index.html not found; running vite build...");
  const viteBin = join(repoRoot, "node_modules", ".bin", "vite");
  const result = spawnSync(viteBin, ["build"], { cwd: repoRoot, stdio: "inherit" });
  if (result.status !== 0) fail([`vite build exited with ${result.status}`]);
  if (!existsSync(join(distDir, "index.html"))) {
    fail([`vite build did not produce ${distDir}/index.html`]);
  }
}
if (!existsSync(join(extensionDir, "manifest.json"))) {
  fail([`${extensionDir}/manifest.json not found`]);
}

// 2. Assemble: dist/ first, then extension/ on top (manifest, SW, icons).
if (outDir === repoRoot || outDir === distDir || outDir === extensionDir) {
  fail([`refusing to use ${outDir} as output directory`]);
}
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
cpSync(distDir, outDir, { recursive: true });
cpSync(extensionDir, outDir, { recursive: true });

// 3. Validate the assembled manifest.
const errors = [];
let manifest;
try {
  manifest = JSON.parse(readFileSync(join(outDir, "manifest.json"), "utf8"));
} catch (e) {
  fail([`manifest.json is not valid JSON: ${e.message}`]);
}

if (manifest.manifest_version !== 3) errors.push("manifest_version must be 3");
if (!manifest.name) errors.push("name is required");
if (!manifest.version) errors.push("version is required");
if (!manifest.action) errors.push("action is required");

const serviceWorker = manifest.background?.service_worker;
if (!serviceWorker) {
  errors.push("background.service_worker is required");
} else if (!existsSync(join(outDir, serviceWorker))) {
  errors.push(`background.service_worker file missing in output: ${serviceWorker}`);
}

const permissions = manifest.permissions ?? [];
for (const p of REQUIRED_PERMISSIONS) {
  if (!permissions.includes(p)) errors.push(`permissions must include "${p}"`);
}

const hostPermissions = manifest.host_permissions ?? [];
if (hostPermissions.length === 0) errors.push("host_permissions is required");
// optional_host_permissions is only for user-configured endpoints/proxy
// and LIFF endpoint origins, requested at runtime via
// chrome.permissions.request (never default). http is localhost-only
// (legy-mock-proxy development).
const ALLOWED_OPTIONAL = ["https://*/*", "http://127.0.0.1/*", "http://localhost/*"];
for (const pattern of manifest.optional_host_permissions ?? []) {
  if (!ALLOWED_OPTIONAL.includes(pattern)) {
    errors.push(`optional_host_permissions not in allowlist: ${pattern}`);
  }
}
for (const pattern of hostPermissions) {
  if (pattern === "*://*/*" || pattern.includes("*://")) {
    errors.push(`host_permissions must not use a wildcard scheme: ${pattern}`);
    continue;
  }
  const host = pattern.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  // http は dl.shop.line.naver.jp のみ（https証明書エラー回避のテーマ取得）。
  if (pattern.startsWith("http://") && host !== "dl.shop.line.naver.jp") {
    errors.push(`host_permissions http not allowed except dl.shop.line.naver.jp: ${pattern}`);
    continue;
  }
  if (!ALLOWED_HOST_SUFFIXES.includes(host)) {
    errors.push(`host_permissions host not in allowlist: ${pattern}`);
  }
}

// Every file the manifest references must exist in the output.
const referenced = new Set();
for (const icon of Object.values(manifest.icons ?? {})) referenced.add(icon);
for (const icon of Object.values(manifest.action?.default_icon ?? {})) referenced.add(icon);
if (manifest.action?.default_popup) referenced.add(manifest.action.default_popup);
for (const page of [manifest.options_page, manifest.devtools_page]) {
  if (page) referenced.add(page);
}
for (const file of referenced) {
  if (!existsSync(join(outDir, file))) {
    errors.push(`manifest references missing file: ${file}`);
  }
}
if (!existsSync(join(outDir, "liff-bridge.js"))) {
  errors.push("liff-bridge.js (LIFF bridge content script) missing in output");
}
// UA OS-token files registered before the bridge, one per device
// setting (src/ui/Liff.tsx liffUaOsFile).
for (const device of ["iosipad", "androidsecondary", "desktopwin", "desktopmac"]) {
  if (!existsSync(join(outDir, `liff-ua-${device}.js`))) {
    errors.push(`liff-ua-${device}.js (LIFF UA OS token) missing in output`);
  }
}
// App-language hand-off files registered before the bridge, one per
// UI locale (src/ui/Liff.tsx liffLangFile).
for (const locale of ["ja", "en", "ko", "th", "ru", "id", "tr", "es", "es_419", "es_ES", "zh_CN", "zh_TW"]) {
  if (!existsSync(join(outDir, `liff-lang-${locale}.js`))) {
    errors.push(`liff-lang-${locale}.js (LIFF app language) missing in output`);
  }
}
if (!existsSync(join(outDir, "index.html"))) {
  errors.push("index.html (app page) missing in output");
}

if (errors.length > 0) fail(errors);

// 4. Report.
function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel));
    else out.push({ rel, size: statSync(join(dir, entry.name)).size });
  }
  return out;
}
const files = listFiles(outDir).sort((a, b) => a.rel.localeCompare(b.rel));
const total = files.reduce((sum, f) => sum + f.size, 0);
console.log(`dist-extension assembled at ${outDir} (${files.length} files, ${total} bytes)`);
for (const f of files) console.log(`  ${f.rel} (${f.size} bytes)`);
console.log("manifest validation: OK");
