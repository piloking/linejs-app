import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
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

/** Extract + decode the base64url payload from a generated loader. */
function decodeLoader(loader: string): string {
  const match = loader.match(/const b="([A-Za-z0-9_-]+)"/);
  expect(match, "base64url payload present").not.toBeNull();
  return Buffer.from(match![1], "base64url").toString("utf8");
}

describe("bookmarklet/make-loader.mjs", () => {
  it("primary output is base64url data form wrapping a script-tag loader", () => {
    const { result, out } = runLoader([
      "--bundle-url",
      "https://piloking.github.io/linejs-app/linejs-app-0.1.0.js",
    ]);
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader).not.toContain("\n");
    expect(loader.startsWith("javascript:")).toBe(true);
    // No plain bundle URL / Japanese text in the output itself: it all
    // lives inside the base64url payload (copy-safe).
    expect(loader).not.toContain("piloking.github.io");
    expect(loader).not.toMatch(/[^\x00-\x7f]/);
    expect(loader).toContain("atob(");
    expect(loader).toContain("eval(");

    const code = decodeLoader(loader);
    expect(code).toContain("https://piloking.github.io/linejs-app/linejs-app-0.1.0.js");
    // Classic script tag (no CORS needed), not dynamic import().
    expect(code).toContain('document.createElement("script")');
    expect(code).not.toContain("import(");
    expect(code).toContain("onerror");
    expect(code).toContain('s.charset="utf-8"');
    expect(code).toContain("alert(");
    expect(code).toContain("Date.now()"); // cache-bust so re-click toggles
  });

  it("defaults to the GitHub Pages bundle URL", () => {
    const { result, out } = runLoader([]);
    expect(result.status, result.stderr).toBe(0);
    const code = decodeLoader(readFileSync(out, "utf8").trim());
    expect(code).toContain("https://piloking.github.io/linejs-app/linejs-app-");
    expect(code).toMatch(/linejs-app-\d+\.\d+\.\d+\.js/);
  });

  it("--plain emits the plain loader (secondary form)", () => {
    const { result, out } = runLoader([
      "--bundle-url",
      "https://cdn.example.com/linejs-app-0.1.0.js",
      "--plain",
    ]);
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader.startsWith("javascript:")).toBe(true);
    expect(loader).toContain("https://cdn.example.com/linejs-app-0.1.0.js");
    expect(loader).toContain('document.createElement("script")');
    expect(loader).not.toContain("import(");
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
