import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs generator, no type declarations
import { buildUserscript, buildUserscriptMeta, CONNECT_HOSTS } from "../bookmarklet/make-userscript.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const version: string = pkg.version;

const userJs: string = buildUserscript({ version });
const metaJs: string = buildUserscriptMeta({ version });

/** Parse the ==UserScript== block into key -> values (in order). */
function parseMetadata(source: string): Map<string, string[]> {
  const block = /\/\/ ==UserScript==\n([\s\S]*?)\n\/\/ ==\/UserScript==/.exec(source);
  expect(block, "metadata block present").not.toBeNull();
  const meta = new Map<string, string[]>();
  for (const line of block![1].split("\n")) {
    const m = /^\/\/\s+(@\S+)\s+(.*)$/.exec(line);
    expect(m, `metadata line parses: ${line}`).not.toBeNull();
    const values = meta.get(m![1]) ?? [];
    values.push(m![2].trim());
    meta.set(m![1], values);
  }
  return meta;
}

/**
 * Chrome match-pattern semantics for the single @match used here:
 * scheme and host must match exactly (no wildcards in our pattern),
 * the path must match exactly, and the query string is not compared.
 */
function matchPatternMatches(pattern: string, url: string): boolean {
  const pm = /^(\*|https?):\/\/([^/]+)(\/.*)$/.exec(pattern);
  expect(pm, `match pattern parses: ${pattern}`).not.toBeNull();
  const [, scheme, host, path] = pm!;
  const u = new URL(url);
  if (scheme !== "*" && u.protocol !== `${scheme}:`) return false;
  if (host !== "*" && u.hostname !== host) return false;
  // Path glob: "*" matches any suffix; our pattern has none, so this
  // is an exact-path comparison.
  const pathRe = new RegExp(
    "^" + path.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$",
  );
  return pathRe.test(u.pathname);
}

describe("bookmarklet/make-userscript.mjs metadata", () => {
  const meta = parseMetadata(userJs);

  it("has the required identity / update fields, version synced to package.json", () => {
    expect(meta.get("@name")).toEqual(["linejs-app"]);
    expect(meta.get("@namespace")).toEqual(["https://piloking.github.io/linejs-app/"]);
    expect(meta.get("@version")).toEqual([version]);
    expect(meta.get("@updateURL")).toEqual([
      "https://piloking.github.io/linejs-app/linejs-app.meta.js",
    ]);
    expect(meta.get("@downloadURL")).toEqual([
      "https://piloking.github.io/linejs-app/linejs-app.user.js",
    ]);
    expect(meta.get("@run-at")).toEqual(["document-end"]);
  });

  it("@match is the exact /sn path only (never /sn/api/...)", () => {
    expect(meta.get("@match")).toEqual(["https://legy-jp.line-apps.com/sn"]);
    const pattern = meta.get("@match")![0];
    expect(matchPatternMatches(pattern, "https://legy-jp.line-apps.com/sn")).toBe(true);
    // Query strings are outside match-pattern comparison.
    expect(matchPatternMatches(pattern, "https://legy-jp.line-apps.com/sn?x=1")).toBe(true);
    expect(matchPatternMatches(pattern, "https://legy-jp.line-apps.com/sn/api/v2/x")).toBe(false);
    expect(matchPatternMatches(pattern, "https://legy-jp.line-apps.com/sn/")).toBe(false);
    expect(matchPatternMatches(pattern, "https://legy-jp.line-apps.com/")).toBe(false);
    expect(matchPatternMatches(pattern, "http://legy-jp.line-apps.com/sn")).toBe(false);
    expect(matchPatternMatches(pattern, "https://legy.line-apps.com/sn")).toBe(false);
  });

  it("grants GM_xmlhttpRequest in the page realm, @connect lists known hosts + *", () => {
    expect(meta.get("@grant")).toEqual(["GM_xmlhttpRequest"]);
    expect(meta.get("@sandbox")).toEqual(["raw"]);
    expect(meta.get("@inject-into")).toEqual(["page"]);
    expect(meta.get("@connect")).toEqual(CONNECT_HOSTS);
    for (const host of [
      "obs.line-apps.com",
      "obs-jp.line-apps.com",
      "obs.line-scdn.net",
      "dl.shop.line.naver.jp",
      "piloking.github.io",
      "stickershop.line-scdn.net",
      "w.line.me",
      "square-api.line.me",
      "api.line.me",
      "access.line.me",
      "legy-backup.line-apps.com",
      "legy.line-apps.com",
      "gf.line.naver.jp",
      "*",
    ]) {
      expect(meta.get("@connect")).toContain(host);
    }
  });

  it(".meta.js is the metadata block only, identical to the .user.js block", () => {
    const blockOf = (s: string) =>
      /\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/.exec(s)![0];
    expect(metaJs.trim()).toBe(blockOf(userJs));
    expect(metaJs).not.toContain("__linejsGmFetch");
  });

  it("CLI writes both files with the package.json version", () => {
    const outDir = mkdtempSync(join(tmpdir(), "linejs-app-userscript-"));
    const result = spawnSync(
      "node",
      [join(repoRoot, "bookmarklet/make-userscript.mjs"), "--out-dir", outDir],
      { cwd: repoRoot, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(outDir, "linejs-app.user.js"), "utf8")).toBe(userJs);
    expect(readFileSync(join(outDir, "linejs-app.meta.js"), "utf8")).toBe(metaJs);
  });
});

describe("userscript loader body", () => {
  const body = userJs.slice(userJs.indexOf("// ==/UserScript=="));

  it("sets the GM bridge globals before injecting the fixed-name bundle", () => {
    expect(body).toContain(
      "window.__linejsGmFetch = (details) => GM_xmlhttpRequest(details);",
    );
    expect(body).toContain(
      'window.__linejsGmInfo = { scriptHandler: (typeof GM_info !== "undefined" && GM_info && GM_info.scriptHandler) || null };',
    );
    expect(body).toContain('"https://piloking.github.io/linejs-app/linejs-app.js"');
    expect(body).toContain('document.createElement("script")');
    expect(body).toContain('s.charset = "utf-8"');
    expect(body).toContain("Date.now()"); // cache-bust
    // Bridge handoff happens before the script element is appended.
    expect(body.indexOf("__linejsGmFetch")).toBeLessThan(body.indexOf("appendChild"));
    // No toggle/restore button: auto-start only.
    expect(body).not.toContain('createElement("button")');
  });

  /** Run the loader body against a fake page; returns what it did. */
  function runBody(globals: Record<string, unknown>) {
    const appended: Array<Record<string, unknown>> = [];
    const fakeWindow: Record<string, unknown> = { ...(globals.window as object) };
    const sandbox: Record<string, unknown> = {
      window: fakeWindow,
      document: {
        createElement: () => ({ remove() {} }),
        head: { appendChild: (el: Record<string, unknown>) => appended.push(el) },
        documentElement: { appendChild: (el: Record<string, unknown>) => appended.push(el) },
      },
      alert: () => {},
      ...globals,
    };
    delete sandbox.window;
    sandbox.window = fakeWindow;
    runInNewContext(body, sandbox);
    return { fakeWindow, appended };
  }

  it("with GM_xmlhttpRequest: bridge passes details through, bundle injected", () => {
    const calls: unknown[] = [];
    const { fakeWindow, appended } = runBody({
      GM_xmlhttpRequest: (details: unknown) => {
        calls.push(details);
        return "handle";
      },
      GM_info: { scriptHandler: "Tampermonkey" },
    });
    expect(typeof fakeWindow.__linejsGmFetch).toBe("function");
    expect((fakeWindow.__linejsGmFetch as (d: unknown) => unknown)({ url: "x" })).toBe("handle");
    expect(calls).toEqual([{ url: "x" }]);
    expect(fakeWindow.__linejsGmInfo).toEqual({ scriptHandler: "Tampermonkey" });
    expect(appended).toHaveLength(1);
    expect(String(appended[0].src)).toMatch(
      /^https:\/\/piloking\.github\.io\/linejs-app\/linejs-app\.js\?t=\d+$/,
    );
    expect(appended[0].charset).toBe("utf-8");
  });

  it("without GM_xmlhttpRequest: no throw, bridge unset, bundle still injected", () => {
    const { fakeWindow, appended } = runBody({});
    expect(fakeWindow.__linejsGmFetch).toBeUndefined();
    expect(fakeWindow.__linejsGmInfo).toEqual({ scriptHandler: null });
    expect(appended).toHaveLength(1);
  });

  it("already running (__linePreactBookmarklet set): injects nothing", () => {
    const { fakeWindow, appended } = runBody({
      window: { __linePreactBookmarklet: { mounted: true } },
      GM_xmlhttpRequest: () => {},
      GM_info: { scriptHandler: "Violentmonkey" },
    });
    expect(appended).toHaveLength(0);
    expect(fakeWindow.__linejsGmFetch).toBeUndefined();
  });
});

describe("scripts/build-pages.mjs userscript output", () => {
  const bundleSrc = join(repoRoot, "dist-bookmarklet", `linejs-app-${version}.js`);
  // Needs the built bookmarklet bundle; skip where it has not run.
  it.skipIf(!existsSync(bundleSrc))(
    "publishes linejs-app.user.js/.meta.js and links them from the landing page",
    () => {
      const outDir = mkdtempSync(join(tmpdir(), "linejs-app-pages-userscript-"));
      const result = spawnSync(
        "node",
        [join(repoRoot, "scripts/build-pages.mjs"), "--out", outDir],
        { cwd: repoRoot, encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(outDir, "linejs-app.user.js"), "utf8")).toBe(userJs);
      expect(readFileSync(join(outDir, "linejs-app.meta.js"), "utf8")).toBe(metaJs);

      const html = readFileSync(join(outDir, "index.html"), "utf8");
      expect(html).toContain('href="linejs-app.user.js"');
      expect(html).toContain("Allow User Scripts");
      expect(html).toContain("開発者モード");
      expect(html).toContain("Firefox");
      expect(html).toContain("Android");
      expect(html).toContain("Safari");
      expect(html).toContain("有料");
      // Bookmarklet distribution stays alongside.
      expect(html).toContain("linejs-app 最新版");
      expect(html).not.toMatch(/__[A-Z_]+__/);
    },
    60_000,
  );
});
