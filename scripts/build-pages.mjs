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
//   docs/loader.txt          plain javascript: bookmarklet
//   docs/linejs-app-<ver>.js versioned bundle
//   docs/linejs-app-<ver>.crx + docs/linejs-app-extension-<ver>.zip
//     Chrome extension downloads (copied from releases/, built by
//     `npm run build:crx` first; old versions stay like bundles)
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
console.log(`wrote ${join(outDir, "loader.txt")} (plain javascript: form, bundle ${bundleUrl})`);
console.log(`copied ${bundleName}`);
