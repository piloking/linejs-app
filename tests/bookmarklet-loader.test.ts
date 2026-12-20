import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function runLoader(args: string[]) {
  const tmp = mkdtempSync(join(tmpdir(), "linejs-app-loader-"));
  const out = join(tmp, "loader.txt");
  const result = spawnSync(
    "node",
    [join(repoRoot, "bookmarklet/make-loader.mjs"), ...args, "--out", out],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return { result, out };
}

describe("bookmarklet/make-loader.mjs", () => {
  it("primary output is plain javascript: form wrapping a script-tag loader", () => {
    const { result, out } = runLoader([
      "--bundle-url",
      "https://piloking.github.io/linejs-app/linejs-app-0.1.0.js",
    ]);
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader).not.toContain("\n");
    expect(loader.startsWith("javascript:")).toBe(true);
    // Plain readable form: bundle URL and code as-is, no base64/eval.
    expect(loader).toContain("https://piloking.github.io/linejs-app/linejs-app-0.1.0.js");
    expect(loader).not.toContain("atob(");
    expect(loader).not.toContain("eval(");
    // Classic script tag (no CORS needed), not dynamic import().
    expect(loader).toContain('document.createElement("script")');
    expect(loader).not.toContain("import(");
    expect(loader).toContain("onerror");
    expect(loader).toContain('s.charset="utf-8"');
    expect(loader).toContain("alert(");
    expect(loader).toContain("Date.now()"); // cache-bust so re-click toggles
  });

  it("defaults to the fixed-name latest bundle URL (always newest)", () => {
    const { result, out } = runLoader([]);
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader).toContain(
      'const u="https://piloking.github.io/linejs-app/linejs-app.js"',
    );
    // Not pinned to a version, and cache-busted per click so the
    // fixed-name URL never serves a stale bundle.
    expect(loader).not.toMatch(/linejs-app-\d+\.\d+\.\d+\.js/);
    expect(loader).toContain('"t="+Date.now()');
  });

  it("a versioned --bundle-url pins that version (rollback)", () => {
    const { result, out } = runLoader([
      "--bundle-url",
      "https://piloking.github.io/linejs-app/linejs-app-0.7.0.js",
    ]);
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader).toContain(
      'const u="https://piloking.github.io/linejs-app/linejs-app-0.7.0.js"',
    );
  });

  it("rejects a non-HTTPS bundle URL", () => {
    const result = spawnSync(
      "node",
      [
        join(repoRoot, "bookmarklet/make-loader.mjs"),
        "--bundle-url",
        "http://cdn.example.com/linejs-app-0.1.0.js",
        "--out",
        join(tmpdir(), "linejs-app-loader-should-not-exist.txt"),
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(result.status).toBe(1);
  });
});

describe("scripts/build-pages.mjs", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  const version: string = pkg.version;
  const bundleSrc = join(repoRoot, "dist-bookmarklet", `linejs-app-${version}.js`);
  // Needs the built bookmarklet bundle + committed releases/ CRX/zip;
  // skip on a checkout where `npm run build:bookmarklet` has not run.
  it.skipIf(!existsSync(bundleSrc))(
    "publishes fixed-name latest bundle + latest loader, keeps pinned versions",
    () => {
      const outDir = mkdtempSync(join(tmpdir(), "linejs-app-pages-"));
      // Pre-existing old versioned bundles must survive and be listed.
      writeFileSync(join(outDir, "linejs-app-0.1.0.js"), "// old\n");
      writeFileSync(join(outDir, "linejs-app-0.10.0.js"), "// newer old\n");
      const result = spawnSync(
        "node",
        [join(repoRoot, "scripts/build-pages.mjs"), "--out", outDir],
        { cwd: repoRoot, encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);

      const bundle = readFileSync(bundleSrc);
      // Versioned bundle (pinned / old bookmarklets) and fixed-name
      // latest bundle are the same bytes.
      expect(readFileSync(join(outDir, `linejs-app-${version}.js`))).toEqual(bundle);
      expect(readFileSync(join(outDir, "linejs-app.js"))).toEqual(bundle);
      expect(readFileSync(join(outDir, "linejs-app-0.1.0.js"), "utf8")).toBe("// old\n");

      // loader.txt is the always-latest loader.
      const loaderTxt = readFileSync(join(outDir, "loader.txt"), "utf8").trim();
      expect(loaderTxt).toContain(
        'const u="https://piloking.github.io/linejs-app/linejs-app.js"',
      );
      expect(loaderTxt).not.toMatch(/linejs-app-\d+\.\d+\.\d+\.js/);

      // Extension downloads + update manifest unchanged in shape.
      expect(existsSync(join(outDir, `linejs-app-${version}.crx`))).toBe(true);
      expect(existsSync(join(outDir, `linejs-app-extension-${version}.zip`))).toBe(true);
      expect(readFileSync(join(outDir, "updates.xml"), "utf8")).toContain(
        `linejs-app-${version}.crx`,
      );

      const html = readFileSync(join(outDir, "index.html"), "utf8");
      expect(html).not.toMatch(/__[A-Z_]+__/); // all placeholders replaced
      // Main drag link / loader display: latest.
      expect(html).toContain("linejs-app 最新版");
      expect(html).toContain("https://piloking.github.io/linejs-app/linejs-app.js");
      // Pinned: current version loader plus old versions, newest first
      // (numeric sort: seeded 0.10.0 is newer than the current version,
      // so it leads; 0.1.0 trails).
      expect(html).toContain(`linejs-app ${version} 固定版`);
      expect(html).toContain(
        `https://piloking.github.io/linejs-app/linejs-app-${version}.js`,
      );
      const iCurrent = html.indexOf(`linejs-app ${version} 固定版（現行）`);
      const i010 = html.indexOf("linejs-app 0.10.0 固定版");
      const i0100 = html.indexOf("linejs-app 0.1.0 固定版");
      expect(i010).toBeGreaterThan(-1);
      expect(iCurrent).toBeGreaterThan(i010);
      expect(i0100).toBeGreaterThan(iCurrent);
    },
    // Spawns node + copies the ~2MB bundle/CRX; allow for loaded CI/VM.
    60_000,
  );
});
