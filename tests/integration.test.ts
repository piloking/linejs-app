// Integration checks against legy-mock-proxy (separate project, ~/workspace/legy-mock-proxy).
// Skipped unless LEGY_MOCK_URL is set, e.g.:
//   LEGY_MOCK_URL=http://127.0.0.1:PORT npm run test:integration
//
// legy-mock-proxy emulates the legy error pages the bookmarklet launches on:
// /sn etc. return an HTML error page, and responses carry no CORS headers
// (so cross-origin fetch from another origin would be blocked, exactly like
// the real legy hosts measured 2026-12-19).
import { describe, expect, it } from "vitest";

const base = process.env.LEGY_MOCK_URL?.replace(/\/+$/, "");

describe.skipIf(!base)("legy-mock-proxy integration", () => {
  it("GET /sn returns an HTML error page", async () => {
    const res = await fetch(`${base}/sn`);
    expect([400, 404]).toContain(res.status);
    expect(res.headers.get("content-type") ?? "").toContain("text/html");
    const body = await res.text();
    expect(body.toLowerCase()).toContain("<html");
  });

  it("error page paths /eg and /ext/note/nt also return HTML", async () => {
    for (const path of ["/eg", "/ext/note/nt"]) {
      const res = await fetch(`${base}${path}`);
      expect([400, 404]).toContain(res.status);
      expect(res.headers.get("content-type") ?? "").toContain("text/html");
      await res.text();
    }
  });

  it("no CORS headers for a cross-origin request (bookmarklet must be same-origin)", async () => {
    const res = await fetch(`${base}/sn`, {
      headers: { Origin: "https://example.com" },
    });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    await res.text();

    const preflight = await fetch(`${base}/S4`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://example.com",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "x-line-application",
      },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
    await preflight.text();
  });

  it("empty POST /enc is rejected like the real hosts (404, no CORS)", async () => {
    const res = await fetch(`${base}/enc`, {
      method: "POST",
      headers: { Origin: "https://example.com" },
      body: new Uint8Array(0),
    });
    expect([400, 404, 405]).toContain(res.status);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    await res.text();
  });
});
