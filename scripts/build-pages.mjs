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
//   docs/loader.txt          base64url-form bookmarklet (primary form)
//   docs/linejs-app-<ver>.js versioned bundle
// Served as https://piloking.github.io/linejs-app/…
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLoader, defaultBundleUrl } from "../bookmarklet/make-loader.mjs";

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
const bundleUrl = argValue("--bundle-url") ?? process.env.BUNDLE_URL ?? defaultBundleUrl(version);

if (!existsSync(bundleSrc)) {
  console.error(`bundle not found: ${bundleSrc}\nrun \`npm run build:bookmarklet\` first (or \`npm run build:pages\`)`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(bundleSrc, join(outDir, bundleName));

const loader = buildLoader(bundleUrl);
writeFileSync(join(outDir, "loader.txt"), loader + "\n");

const escapeAttr = (s) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const template = readFileSync(join(repoRoot, "site", "index.html"), "utf8");
const html = template
  .replaceAll("__VERSION__", version)
  .replaceAll("__BUNDLE_URL__", escapeAttr(bundleUrl))
  .replaceAll("__LOADER_HREF__", escapeAttr(loader));
writeFileSync(join(outDir, "index.html"), html);

console.log(`wrote ${join(outDir, "index.html")}`);
console.log(`wrote ${join(outDir, "loader.txt")} (base64url form, bundle ${bundleUrl})`);
console.log(`copied ${bundleName}`);
