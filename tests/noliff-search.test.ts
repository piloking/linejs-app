// @vitest-environment jsdom
// noliff オープンチャット検索: 固定パス
// GET /smw/api/v2p/sm/search?query=…&limit=20、追加取得は &ct=<取得済み>
// （ct=20 で21件目から）。panel.js をそのまま読み込んで検証する。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const panelHtml = readFileSync(
  join(process.cwd(), "extensions-src/noliff/panel.html"), "utf8");
const panelJs = readFileSync(
  join(process.cwd(), "extensions-src/noliff/panel.js"), "utf8");

function pageItems(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    name: `square-${start + i}`,
    memberCount: start + i,
    emid: `emid-${start + i}`,
  }));
}

describe("noliff search fixed path + ct continuation", () => {
  it("limit=20 で検索し、ct=20 で21件目から追加取得する", async () => {
    document.body.innerHTML = panelHtml
      .replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, "")
      .replace(/<script[\s\S]*?<\/script>/g, "");
    const urls: string[] = [];
    const inits: { headers?: Record<string, string>; redirect?: string }[] = [];
    const fetchMock = vi.fn(async (url: string, init: typeof inits[number]) => {
      urls.push(url);
      inits.push(init);
      const ct = Number(new URL(url).searchParams.get("ct") ?? 0);
      const items = ct === 0 ? pageItems(1, 20) : pageItems(21, 5);
      return { status: 200, ok: true, bodyText: JSON.stringify({ squares: items }) };
    });
    const requestToken = vi.fn(async () => ({
      accessToken: "mock-access-token",
      accessTokenExpiresIn: 3600,
    }));
    (globalThis as Record<string, unknown>).lineext = {
      on: () => {},
      hook: () => {},
      ui: { toast: async () => {}, openPanel: async () => {} },
      liff: { requestToken },
      network: { fetch: fetchMock },
    };
    // panel.js はトップレベルでイベント登録する素のスクリプト。
    new Function(panelJs)();

    const keyword = document.getElementById("search-keyword") as HTMLInputElement;
    keyword.value = "テスト";
    (document.getElementById("search-run") as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelectorAll(".square-item")).toHaveLength(20);
    });
    expect(urls[0]).toBe(
      "https://square-api.line.me/smw/api/v2p/sm/search?query="
      + `${encodeURIComponent("テスト")}&limit=20`);
    const more = document.getElementById("search-more") as HTMLButtonElement;
    expect(more.hidden).toBe(false);
    expect(document.getElementById("search-status")?.textContent)
      .toContain("20件を表示しました");

    more.click();
    await vi.waitFor(() => {
      expect(document.querySelectorAll(".square-item")).toHaveLength(25);
    });
    expect(urls[1]).toBe(`${urls[0]}&ct=20`);
    // tokenはcontext毎に保持され、期限内は再発行しない。
    expect(requestToken).toHaveBeenCalledTimes(1);
    expect(inits[0].headers?.["x-line-channeltoken"]).toBe("mock-access-token");
    expect(inits[0].redirect).toBe("error");
    // 5件（limit未満）で終端。もっと見るは消える。
    expect(more.hidden).toBe(true);
    expect(document.getElementById("search-status")?.textContent)
      .toContain("25件を表示しました");
    const names = [...document.querySelectorAll(".square-item .name")]
      .map((el) => el.textContent);
    expect(names[0]).toBe("square-1");
    expect(names[24]).toBe("square-25");
  });
});

describe("noliff token cache 401 retry", () => {
  it("401でtokenを破棄・再取得して1回再試行する", async () => {
    document.body.innerHTML = panelHtml
      .replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, "")
      .replace(/<script[\s\S]*?<\/script>/g, "");
    let tokenSeq = 0;
    const requestToken = vi.fn(async () => ({
      accessToken: `mock-token-${++tokenSeq}`,
      accessTokenExpiresIn: 3600,
    }));
    const seenTokens: (string | undefined)[] = [];
    const fetchMock = vi.fn(async (_url: string, init: { headers?: Record<string, string> }) => {
      seenTokens.push(init.headers?.["x-line-channeltoken"]);
      if (seenTokens.length === 1) {
        return { status: 401, ok: false, bodyText: "{}" };
      }
      return {
        status: 200, ok: true,
        bodyText: JSON.stringify({ squares: pageItems(1, 3) }),
      };
    });
    (globalThis as Record<string, unknown>).lineext = {
      on: () => {},
      hook: () => {},
      ui: { toast: async () => {}, openPanel: async () => {} },
      liff: { requestToken },
      network: { fetch: fetchMock },
    };
    new Function(panelJs)();
    const keyword = document.getElementById("search-keyword") as HTMLInputElement;
    keyword.value = "テスト";
    (document.getElementById("search-run") as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelectorAll(".square-item")).toHaveLength(3);
    });
    expect(requestToken).toHaveBeenCalledTimes(2);
    expect(seenTokens).toEqual(["mock-token-1", "mock-token-2"]);
  });
});
