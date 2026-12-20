#!/usr/bin/env node
// Vendor the browser-standard linejs (piloking/linejs, browser-standard
// branch) into vendor/linejs/ so this public repo builds reproducibly
// without a sibling checkout.
//
// Why vendoring instead of a git dependency: the branch is a research
// branch of a fork, its packages are not published, and the app only
// needs packages/linejs/base + packages/types sources (TypeScript,
// bundled by Vite). A committed copy pinned by commit hash is the
// simplest reproducible form; refresh it with this script.
//
// Usage:
//   node scripts/vendor-linejs.mjs [path-to-linejs-checkout]
// Default checkout: ../linejs. The checkout must be on the
// browser-standard branch; its HEAD is recorded in vendor/linejs/VENDOR.json.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checkout = resolve(process.argv[2] ?? join(repoRoot, "..", "linejs"));
const dest = join(repoRoot, "vendor", "linejs");

function git(args) {
  return execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
}

const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
const commit = git(["rev-parse", "HEAD"]);
const dirty = git(["status", "--porcelain"]);
if (branch !== "browser-standard") {
  console.error(`checkout is on ${branch}, expected browser-standard`);
  process.exit(1);
}
if (dirty) {
  console.error("checkout has uncommitted changes; commit them first so the pin is exact");
  process.exit(1);
}

function copyTree(srcDir, destDir, keep) {
  for (const entry of readdirSync(srcDir)) {
    const src = join(srcDir, entry);
    const dst = join(destDir, entry);
    if (statSync(src).isDirectory()) {
      copyTree(src, dst, keep);
    } else if (keep(src)) {
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
    }
  }
}

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });

// base sources only (no tests): the app imports base/mod.ts,
// base/service/mod.ts and base/storage/mod.ts.
copyTree(
  join(checkout, "packages/linejs/base"),
  join(dest, "base"),
  (p) => p.endsWith(".ts") && !p.endsWith(".test.ts"),
);
// types package: line_types.ts + thrift.ts (runtime Thrift definitions).
mkdirSync(join(dest, "types"), { recursive: true });
for (const name of ["line_types.ts", "thrift.ts"]) {
  copyFileSync(join(checkout, "packages/types", name), join(dest, "types", name));
}
// License (MIT) from the linejs repo root.
for (const name of ["LICENSE", "LICENSE.md", "LICENCE"]) {
  const src = join(checkout, name);
  if (existsSync(src)) copyFileSync(src, join(dest, "LICENSE"));
}

writeFileSync(
  join(dest, "VENDOR.json"),
  JSON.stringify(
    {
      repo: "https://github.com/piloking/linejs",
      branch,
      commit,
      paths: ["packages/linejs/base", "packages/types/line_types.ts", "packages/types/thrift.ts"],
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  join(dest, "README.md"),
  `# vendored linejs (browser-standard)

Copy of \`packages/linejs/base\` and \`packages/types\` from
[piloking/linejs](https://github.com/piloking/linejs) branch
\`browser-standard\` at commit \`${commit}\` (see VENDOR.json).
Browser-standard linejs: thrift TBinary/TCompact and crypto
(AES/MD5/SHA-1/SHA-256/RSA/X25519) are in-house implementations,
no Buffer / node:* / polyfill dependencies on the base path.

Do not edit by hand. Refresh with:

\`\`\`sh
git -C ../linejs checkout browser-standard
node scripts/vendor-linejs.mjs
\`\`\`

License: MIT (see LICENSE).
`,
);

let files = 0;
let bytes = 0;
(function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p);
    else {
      files++;
      bytes += statSync(p).size;
    }
  }
})(dest);
console.log(
  `vendored linejs ${branch}@${commit.slice(0, 7)} -> ${relative(repoRoot, dest)} (${files} files, ${bytes} bytes)`,
);
