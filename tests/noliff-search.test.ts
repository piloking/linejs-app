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
    const fetchMock = vi.fn(async (req: { url: string }) => {
      urls.push(req.url);
      const ct = Number(new URL(req.url).searchParams.get("ct") ?? 0);
      const items = ct === 0 ? pageItems(1, 20) : pageItems(21, 5);
      return { status: 200, ok: true, bodyText: JSON.stringify({ squares: items }) };
    });
    (globalThis as Record<string, unknown>).lineext = {
      on: () => {},
      hook: () => {},
      ui: { toast: async () => {}, openPanel: async () => {} },
      liff: { fetch: fetchMock },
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
