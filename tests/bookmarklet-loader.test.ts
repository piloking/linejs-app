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

  it("defaults to the GitHub Pages bundle URL", () => {
    const { result, out } = runLoader([]);
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader).toContain("https://piloking.github.io/linejs-app/linejs-app-");
    expect(loader).toMatch(/linejs-app-\d+\.\d+\.\d+\.js/);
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
