import { describe, expect, it } from "vitest";
import { buildLiffIframeUrl } from "../src/ui/Liff";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS } from "../src/backend/types";

describe("LIFF", () => {
  it("iframe URL carries tokens in hash and launch path/query", () => {
    const url = buildLiffIframeUrl(
      {
        liffId: "123-abc",
        url: "https://example.com/liff",
        accessToken: "at",
        contextToken: "ct",
        featureToken: "ft",
        idToken: "it",
        scopes: ["profile"],
        features: [],
      },
      { liffId: "123-abc", path: "/sub", query: "x=1" },
    );
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/liff/sub");
    expect(parsed.searchParams.get("x")).toBe("1");
    const hash = new URLSearchParams(parsed.hash.slice(1));
    expect(hash.get("access_token")).toBe("at");
    expect(hash.get("context_token")).toBe("ct");
    expect(hash.get("feature_token")).toBe("ft");
  });

  it("MockBackend issues a mock LIFF view on the mock endpoint", async () => {
    const backend = new MockBackend({
      ...DEFAULT_SETTINGS,
      endpoint: "http://127.0.0.1:8917",
    });
    const view = await backend.issueLiffView("mock-liff-1");
    expect(view.url).toBe("http://127.0.0.1:8917/liff-app/mock-liff-1");
    expect(view.accessToken).toContain("mock-liff-access-");
    expect(view.scopes).toContain("profile");
  });
});
