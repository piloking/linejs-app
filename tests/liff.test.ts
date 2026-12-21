import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLiffIframeUrl, liffLangFile, liffUaOsFile } from "../src/ui/Liff";
import { MockBackend } from "../src/backend/mock";
import { DEFAULT_SETTINGS, type DeviceKind } from "../src/backend/types";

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

  it("UA OS-token file per device drives poll desktop / getOS判定", () => {
    // w.line.me poll: desktop = no mobile OS token in UA; desktop
    // takes the dtLogin/token path. LIFF SDK getOS: ios/android/web
    // by UA substring. Mobile devices must be non-desktop; desktop
    // devices stay desktop by design (device alignment).
    const chromeUa =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    const cases: [DeviceKind, boolean, string][] = [
      ["IOSIPAD", false, "ios"],
      ["ANDROIDSECONDARY", false, "android"],
      ["DESKTOPWIN", true, "web"],
      ["DESKTOPMAC", true, "web"],
    ];
    for (const [device, desktop, os] of cases) {
      const file = liffUaOsFile(device);
      const code = readFileSync(
        new URL(`../extension/${file}`, import.meta.url),
        "utf8",
      );
      const token = code.match(/__linejsAppLiffUaOs = "([^"]+)"/)?.[1];
      expect(token, file).toBeTruthy();
      const ua = `${chromeUa} (${token}) Line/26.20.0 LIFF`;
      expect(!/\b(ios|iphone|ipad|ipod|android)\b/i.test(ua), device)
        .toBe(desktop);
      const lower = ua.toLowerCase();
      const getOS = /iphone|ipad|ipod/.test(lower)
        ? "ios"
        : /android/.test(lower)
          ? "android"
          : "web";
      expect(getOS, device).toBe(os);
      expect(/Line\/\d+\.\d+\.\d+ LIFF/.test(ua), device).toBe(true);
    }
  });

  it("app-language file per UI locale, unknown falls back to ja", () => {
    // getAppLanguage() on iOS is window.prompt("LIFF:GET_APP_LANGUAGE")
    // intercepted by the bridge; the locale comes from this file.
    for (const locale of ["ja", "en", "ko", "th", "ru", "id", "tr", "es", "es_419", "es_ES", "zh_CN", "zh_TW"]) {
      const file = liffLangFile(locale);
      expect(file).toBe(`liff-lang-${locale}.js`);
      const code = readFileSync(
        new URL(`../extension/${file}`, import.meta.url),
        "utf8",
      );
      expect(code.match(/__linejsAppLiffLang = "([^"]+)"/)?.[1]).toBe(locale);
    }
    expect(liffLangFile("xx")).toBe("liff-lang-ja.js");
    expect(liffLangFile("")).toBe("liff-lang-ja.js");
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
