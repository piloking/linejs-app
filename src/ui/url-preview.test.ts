import { describe, expect, it } from "vitest";
import { extractPreviewUrls, pageInfoUrl, parsePageInfo } from "./url-preview";

describe("url preview", () => {
  it("extracts http/https urls, deduped, max 5", () => {
    expect(extractPreviewUrls("見て https://example.com/a と https://example.com/a、line://ti/g/x")).toEqual(["https://example.com/a"]);
    const many = Array.from({ length: 7 }, (_, i) => `https://example.com/${i}`).join(" ");
    expect(extractPreviewUrls(many)).toHaveLength(5);
    expect(extractPreviewUrls("urlなし")).toEqual([]);
  });

  it("builds the official pageinfo URL", () => {
    expect(pageInfoUrl("legy-jp.line-apps.com", "https://example.com/a?b=1"))
      .toBe("https://legy-jp.line-apps.com/sc/api/v2/pageinfo/get?url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&caller=LINE_CHROME");
    expect(pageInfoUrl("http://127.0.0.1:8917/", "https://example.com/"))
      .toBe("http://127.0.0.1:8917/sc/api/v2/pageinfo/get?url=https%3A%2F%2Fexample.com%2F&caller=LINE_CHROME");
  });

  it("parses result.title/summary/image_source", () => {
    expect(parsePageInfo({ result: { title: "T", summary: "S", image_source: "https://img.example/x.png" } }, "https://example.com/"))
      .toEqual({ title: "T", description: "S", image: "https://img.example/x.png", url: "https://example.com/" });
    expect(parsePageInfo({ result: {} }, "https://example.com/")).toBeNull();
    expect(parsePageInfo(null, "https://example.com/")).toBeNull();
  });
});
