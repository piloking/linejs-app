import { describe, expect, it, vi } from "vitest";
import {
  EncryptedAccessTokenManager,
  encryptedTokenMarginSeconds,
  parseEncryptedAccessToken,
} from "./obs-token";

describe("parseEncryptedAccessToken", () => {
  it("parses <ttl>\\x1e<token>, token is the whole remainder", () => {
    expect(parseEncryptedAccessToken("3600\x1eabc\x1fdef")).toEqual({
      ttlSeconds: 3600,
      token: "abc\x1fdef",
    });
  });

  it("rejects malformed responses", () => {
    for (const raw of ["", "no-separator", "\x1etoken", "3600\x1e", "x\x1etoken", "0\x1etoken"]) {
      expect(() => parseEncryptedAccessToken(raw)).toThrow(/format/);
    }
  });
});

describe("encryptedTokenMarginSeconds", () => {
  it("is max(30, min(600, ttl/20)) like Android", () => {
    expect(encryptedTokenMarginSeconds(100)).toBe(30);
    expect(encryptedTokenMarginSeconds(3600)).toBe(180);
    expect(encryptedTokenMarginSeconds(86400)).toBe(600);
  });
});

describe("EncryptedAccessTokenManager", () => {
  it("caches inside the refresh window and re-issues after ttl-margin", async () => {
    let now = 0;
    let issued = 0;
    const manager = new EncryptedAccessTokenManager(
      async () => `3600\x1etok-${++issued}`,
      { now: () => now, sleep: async () => {} },
    );
    expect(await manager.get()).toBe("tok-1");
    now = (3600 - 180 - 1) * 1000;
    expect(await manager.get()).toBe("tok-1");
    now = (3600 - 180) * 1000;
    expect(await manager.get()).toBe("tok-2");
    expect(issued).toBe(2);
  });

  it("single-flights concurrent requests per featureType", async () => {
    let issued = 0;
    const manager = new EncryptedAccessTokenManager(
      async (featureType) => {
        issued++;
        await new Promise((r) => setTimeout(r, 5));
        return `3600\x1etok-${featureType}-${issued}`;
      },
      { sleep: async () => {} },
    );
    const [a, b, c] = await Promise.all([manager.get(2), manager.get(2), manager.get(1)]);
    expect(a).toBe(b);
    expect(c).not.toBe(a);
    expect(issued).toBe(2);
  });

  it("retries up to 3 attempts, then falls back to the stale cache", async () => {
    let now = 0;
    let fail = false;
    const acquire = vi.fn(async () => {
      if (fail) throw new Error("rpc down");
      return "3600\x1etok-1";
    });
    const manager = new EncryptedAccessTokenManager(acquire, {
      now: () => now,
      sleep: async () => {},
    });
    expect(await manager.get()).toBe("tok-1");
    now = 3600 * 1000; // past refresh window
    fail = true;
    expect(await manager.get()).toBe("tok-1"); // stale fallback
    expect(acquire).toHaveBeenCalledTimes(1 + 3);
  });

  it("throws when re-issue fails with no cache; renew forces re-issue", async () => {
    let issued = 0;
    let fail = true;
    const manager = new EncryptedAccessTokenManager(
      async () => {
        if (fail) throw new Error("rpc down");
        return `3600\x1etok-${++issued}`;
      },
      { sleep: async () => {} },
    );
    await expect(manager.get()).rejects.toThrow("rpc down");
    fail = false;
    expect(await manager.get()).toBe("tok-1");
    expect(await manager.renew()).toBe("tok-2");
    manager.clear();
    expect(await manager.get()).toBe("tok-3");
  });
});
