#!/usr/bin/env node
// Assemble the GitHub Pages site into docs/ (Pages source: main branch,
// /docs folder). Run via `npm run build:pages`, which first builds the
// bookmarklet bundle into dist-bookmarklet/.
//
// Why docs/ in this repo instead of GitHub Actions / gh-pages:
// the bundle build needs the sibling linejs checkout (../linejs, a
// separate private repo), which Actions cannot check out with the
// default GITHUB_TOKEN. Building here — where the checkout exists —
// and committing the versioned bundle + landing page needs no extra
// secret. Old versioned bundles stay in docs/ so previously registered
// bookmarklets keep working; delete them manually when obsolete.
//
// Output:
//   docs/index.html          landing page (drag-to-bookmark link)
//   docs/loader.txt          plain javascript: bookmarklet (latest)
//   docs/linejs-app.js       fixed-name copy of the latest bundle; the
//                            default loader points here (cache-busted
//                            per click) so registered bookmarklets
//                            always run the newest release
//   docs/linejs-app-<ver>.js versioned bundle (pinned / rollback use;
//                            old versions stay so previously
//                            registered bookmarklets keep working)
//   docs/linejs-app-<ver>.crx + docs/linejs-app-extension-<ver>.zip
//     Chrome extension downloads (copied from releases/, built by
//     `npm run build:crx` first; old versions stay like bundles)
//   docs/theme-basic.js / docs/theme-black.js
//                            ライト（標準）/ブラック着せ替えzipの
//                            base64キャッシュ (themes/ からコピー、
//                            ブックマークレット用)
//   docs/linejs-app.user.js  Tampermonkey/Violentmonkey userscript
//                            loader (bookmarklet/make-userscript.mjs);
//                            auto-starts on legy-jp /sn and hands the
//                            bundle a GM_xmlhttpRequest bridge
//   docs/linejs-app.meta.js  userscript metadata only (@updateURL
//                            target for update checks)
//   docs/lineextweb.js       web extension client (web/lineextweb.js);
//                            extension pages load it and are installed
//                            into linejs-app from their URL
//   docs/WEB-EXTENSIONS.md   web extension docs (already in docs/;
//                            copied only for a different --out)
// Served as https://piloking.github.io/linejs-app/…
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLoader, defaultBundleUrl } from "../bookmarklet/make-loader.mjs";
import { buildUserscript, buildUserscriptMeta } from "../bookmarklet/make-userscript.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const version = pkg.version ?? "0.1.0";
const bundleName = `linejs-app-${version}.js`;
const bundleSrc = join(repoRoot, "dist-bookmarklet", bundleName);
const outDir = resolve(argValue("--out") ?? join(repoRoot, "docs"));
// Default loader target: the fixed-name latest bundle. An explicit
// --bundle-url / BUNDLE_URL overrides the main loader (and the base the
// pinned-version loaders are derived from).
const bundleUrl = argValue("--bundle-url") ?? process.env.BUNDLE_URL ?? defaultBundleUrl();
const bundleBaseUrl = bundleUrl.replace(/\/[^/]*$/, "");

if (!existsSync(bundleSrc)) {
  console.error(`bundle not found: ${bundleSrc}\nrun \`npm run build:bookmarklet\` first (or \`npm run build:pages\`)`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(bundleSrc, join(outDir, bundleName));
// Fixed-name latest bundle: the default loader loads this URL, so each
// release only has to overwrite it for registered bookmarklets to pick
// up the new version (the loader cache-busts per click).
copyFileSync(bundleSrc, join(outDir, "linejs-app.js"));
// Extension API type definitions (types/lineext.d.ts).
copyFileSync(join(repoRoot, "types", "lineext.d.ts"), join(outDir, "lineext.d.ts"));
// ライト（標準）/ブラック着せ替えのbase64キャッシュJS（themes/、
// 生成は scripts/build-light-theme.py と
// scripts/fetch-theme-cache.mjs）。ブックマークレット形態が
// mixed contentなしで https://piloking.github.io/linejs-app/
// theme-basic.js / theme-black.js から読む。
for (const name of ["theme-basic.js", "theme-black.js"]) {
  const src = join(repoRoot, "themes", name);
  if (!existsSync(src)) {
    console.error(`${name} not found: run \`node scripts/fetch-theme-cache.mjs\` first`);
    process.exit(1);
  }
  copyFileSync(src, join(outDir, name));
  console.log(`copied ${name} (cached theme zip)`);
}
console.log("copied lineext.d.ts (extension API types)");
console.log("copied linejs-app.js (fixed-name latest bundle)");

// Web extension client + docs. Extension pages load lineextweb.js
// from Pages and are installed into linejs-app from their URL.
for (const [src, name, hint] of [
  [join(repoRoot, "web", "lineextweb.js"), "lineextweb.js",
    "web/lineextweb.js is missing"],
  [join(repoRoot, "docs", "WEB-EXTENSIONS.md"), "WEB-EXTENSIONS.md",
    "docs/WEB-EXTENSIONS.md is missing"],
]) {
  if (!existsSync(src)) {
    console.error(`web extension file not found: ${src}\n${hint}`);
    process.exit(1);
  }
  const dest = join(outDir, name);
  // WEB-EXTENSIONS.md lives in docs/ already; copying it onto itself
  // would truncate it. Only copy when --out points elsewhere.
  if (resolve(src) === resolve(dest)) {
    console.log(`${name} already in place`);
    continue;
  }
  copyFileSync(src, dest);
  console.log(`copied ${name} (web extension)`);
}

// CRX + extension zip downloads. Require them so the landing page
// never links to missing files: run `npm run build:crx` first.
for (const name of [`linejs-app-${version}.crx`, `linejs-app-extension-${version}.zip`]) {
  const src = join(repoRoot, "releases", name);
  if (!existsSync(src)) {
    console.error(`release file not found: ${src}\nrun \`npm run build:crx\` first`);
    process.exit(1);
  }
  copyFileSync(src, join(outDir, name));
  console.log(`copied ${name}`);
}

// Self-hosted update manifest for policy-installed CRX
// (ExtensionInstallForcelist / ExtensionInstallSources). Chrome refuses
// direct .crx installs without a Web Store publisher proof
// (CRX_REQUIRED_PROOF_MISSING), but a policy force-install pointing at
// this updates.xml installs and auto-updates the developer-signed CRX.
// The appid must stay the ID derived from the signing key
// (extension/manifest.json "key" pins the same ID for unpacked installs).
const EXTENSION_ID = "fhfgppnobeaaphipihfaaibnhhijcnpf";
const updatesXml = `<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="${EXTENSION_ID}">
    <updatecheck codebase="https://piloking.github.io/linejs-app/linejs-app-${version}.crx" version="${version}" />
  </app>
</gupdate>
`;
writeFileSync(join(outDir, "updates.xml"), updatesXml);
console.log("wrote updates.xml (policy install / self-hosted update)");

// Main loader / loader.txt: always-latest (fixed-name bundle URL).
const loader = buildLoader(bundleUrl);
writeFileSync(join(outDir, "loader.txt"), loader + "\n");

// Userscript loader + update-check metadata. @version is the package
// version (mechanical sync); the loader body injects the same
// fixed-name latest bundle as the bookmarklet loader, so installed
// userscripts pick up new releases without an update of their own.
writeFileSync(join(outDir, "linejs-app.user.js"), buildUserscript({ version, bundleUrl }));
writeFileSync(join(outDir, "linejs-app.meta.js"), buildUserscriptMeta({ version, bundleUrl }));
console.log(`wrote linejs-app.user.js + linejs-app.meta.js (userscript loader, version ${version})`);

const escapeAttr = (s) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// Pinned loaders: one per versioned bundle present in the output dir
// (current release just copied above + old ones kept from before), so
// the landing page can offer rollback / fixed-version bookmarklets.
// Newest first; numeric compare so 0.10.0 sorts above 0.9.0.
const pinnedVersions = readdirSync(outDir)
  .map((name) => /^linejs-app-(\d+)\.(\d+)\.(\d+)\.js$/.exec(name))
  .filter(Boolean)
  .map((m) => ({ version: `${m[1]}.${m[2]}.${m[3]}`, parts: m.slice(1).map(Number) }))
  .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2])
  .map((v) => v.version);
if (!pinnedVersions.includes(version)) pinnedVersions.unshift(version);
// Same base as the main bundle URL (Pages by default), versioned name.
const pinnedBundleUrl = (v) => `${bundleBaseUrl}/linejs-app-${v}.js`;
const pinnedLoadersHtml = pinnedVersions
  .map((v) => {
    const url = pinnedBundleUrl(v);
    const href = escapeAttr(buildLoader(url));
    const current = v === version ? "（現行）" : "";
    return `  <li><a href="${href}">linejs-app ${v} 固定版${current}</a> <code>${escapeAttr(url)}</code></li>`;
  })
  .join("\n");

const template = readFileSync(join(repoRoot, "site", "index.html"), "utf8");
const html = template
  .replaceAll("__PINNED_LOADERS__", pinnedLoadersHtml)
  .replaceAll("__PINNED_LOADER_HREF__", escapeAttr(buildLoader(pinnedBundleUrl(version))))
  .replaceAll("__PINNED_BUNDLE_URL__", escapeAttr(pinnedBundleUrl(version)))
  .replaceAll("__VERSION__", version)
  .replaceAll("__BUNDLE_URL__", escapeAttr(bundleUrl))
  .replaceAll("__LOADER_HREF__", escapeAttr(loader));
writeFileSync(join(outDir, "index.html"), html);

console.log(`wrote ${join(outDir, "index.html")}`);
console.log(`wrote ${join(outDir, "loader.txt")} (plain javascript: form, bundle ${bundleUrl})`);
console.log(`copied ${bundleName}`);
