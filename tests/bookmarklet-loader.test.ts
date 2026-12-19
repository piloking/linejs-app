import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("bookmarklet/make-loader.mjs", () => {
  it("generates a one-line javascript: loader dynamic-importing the versioned bundle", () => {
    const tmp = mkdtempSync(join(tmpdir(), "linejs-app-loader-"));
    const out = join(tmp, "loader.txt");
    const result = spawnSync(
      "node",
      [
        join(repoRoot, "bookmarklet/make-loader.mjs"),
        "--bundle-url",
        "https://cdn.example.com/linejs-app-0.1.0.js",
        "--out",
        out,
      ],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    const loader = readFileSync(out, "utf8").trim();
    expect(loader).not.toContain("\n");
    expect(loader.startsWith("javascript:")).toBe(true);
    expect(loader).toContain("https://cdn.example.com/linejs-app-0.1.0.js");
    expect(loader).toContain("import(");
    expect(loader).toContain("Date.now()"); // cache-bust so re-click toggles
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
