// Unit tests for the linejs backend adapter: crypto shim vectors, storage
// fallback, fetch rewriting, DTO mapping. No network, no real account.

import { describe, expect, it, vi } from "vitest";
import { Buffer } from "buffer";
import { DEFAULT_SETTINGS } from "../types";
import { LinejsBackend } from "./index";
import { BrowserStorage } from "./storage";
import { createLineFetch, ObsDisabledError, resolveEndpoint } from "./fetch";
import { messageToDto } from "./dto";
import * as shim from "./shims/node-crypto";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("node-crypto shim", () => {
  it("aes-128-cbc matches the NIST vector and round-trips (LEGY shape)", () => {
    const key = Buffer.from("2b7e151628aed2a6abf7158809cf4f3c", "hex");
    const iv = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
    const plain = Buffer.from("6bc1bee22e409f96e93d7e117393172a", "hex");
    const cipher = shim.createCipheriv("aes-128-cbc", key, iv);
    cipher.setAutoPadding(false);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    expect(hex(encrypted)).toBe("7649abac8119b246cee98e9b12e9197d");
    const decipher = shim.createDecipheriv("aes-128-cbc", key, iv);
    decipher.setAutoPadding(false);
    expect(hex(Buffer.concat([decipher.update(encrypted), decipher.final()]))).toBe(hex(plain));
  });

  it("aes-256-cbc/ecb/ctr with default padding round-trip", () => {
    const key = shim.randomBytes(32);
    const iv = shim.randomBytes(16);
    const data = Buffer.from("hello e2ee world, hello padding");
    for (const [algorithm, cipherIv] of [
      ["aes-256-cbc", iv],
      ["aes-256-ecb", null],
      ["aes-256-ctr", iv],
    ] as const) {
      const cipher = shim.createCipheriv(algorithm, key, cipherIv);
      const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
      const decipher = shim.createDecipheriv(algorithm, key, cipherIv);
      expect(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString()).toBe(
        data.toString(),
      );
    }
  });

  it("aes-256-gcm exposes the auth tag separately like node", () => {
    const key = shim.randomBytes(32);
    const nonce = shim.randomBytes(12);
    const aad = Buffer.from("aad-data");
    const cipher = shim.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(Buffer.from("secret text")), cipher.final()]);
    const tag = cipher.getAuthTag();
    expect(tag.length).toBe(16);
    expect(encrypted.length).toBe("secret text".length);
    const decipher = shim.createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAuthTag(tag);
    decipher.setAAD(aad);
    expect(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString()).toBe(
      "secret text",
    );
    const tampered = shim.createDecipheriv("aes-256-gcm", key, nonce);
    tampered.setAuthTag(Buffer.alloc(16));
    tampered.setAAD(aad);
    expect(() => Buffer.concat([tampered.update(encrypted), tampered.final()])).toThrow();
  });

  it("hash/hmac/hkdf match known vectors", () => {
    expect(shim.createHash("sha256").update("abc").digest("hex")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(shim.createHash("md5").update("abc").digest("hex")).toBe(
      "900150983cd24fb0d6963f7d28e17f72",
    );
    expect(
      shim.createHmac("sha256", Buffer.from("key")).update("The quick brown fox jumps over the lazy dog").digest("hex"),
    ).toBe("f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
    // RFC 5869 test case 1 (SHA-256)
    const okm = shim.hkdfSync(
      "sha256",
      Buffer.alloc(22, 0x0b),
      Buffer.from("000102030405060708090a0b0c", "hex"),
      Buffer.from("f0f1f2f3f4f5f6f7f8f9", "hex"),
      42,
    );
    expect(hex(okm)).toBe(
      "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
    );
  });

  it("randomBytes/randomUUID/timingSafeEqual behave", () => {
    expect(shim.randomBytes(32).length).toBe(32);
    expect(shim.randomUUID()).toMatch(/^[0-9a-f-]{36}$/);
    expect(shim.timingSafeEqual(Buffer.from("aa"), Buffer.from("aa"))).toBe(true);
    expect(shim.timingSafeEqual(Buffer.from("aa"), Buffer.from("ab"))).toBe(false);
    expect(() => shim.timingSafeEqual(Buffer.from("a"), Buffer.from("aa"))).toThrow();
  });

  it("publicEncrypt RSA-OAEP(SHA-1) decrypts with WebCrypto (LEGY x-lcs shape)", async () => {
    const keyPair = await globalThis.crypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = await globalThis.crypto.subtle.exportKey("spki", keyPair.publicKey);
    const pem = [
      "-----BEGIN PUBLIC KEY-----",
      Buffer.from(spki).toString("base64").replace(/(.{64})/g, "$1\n"),
      "-----END PUBLIC KEY-----",
    ].join("\n");
    const aesKey = shim.randomBytes(16);
    const encrypted = shim.publicEncrypt(
      { key: pem, padding: shim.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" },
      aesKey,
    );
    expect(encrypted.length).toBe(256);
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: "RSA-OAEP" },
      keyPair.privateKey,
      new Uint8Array(encrypted),
    );
    expect(hex(new Uint8Array(decrypted))).toBe(hex(aesKey));
  });

  it("publicEncrypt RSA PKCS#1 v1.5 produces a well-formed block", async () => {
    const keyPair = await globalThis.crypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["encrypt", "decrypt"],
    );
    const spki = await globalThis.crypto.subtle.exportKey("spki", keyPair.publicKey);
    const jwk = await globalThis.crypto.subtle.exportKey("jwk", keyPair.privateKey);
    const message = Buffer.from("credentials");
    const encrypted = shim.publicEncrypt(
      { key: new Uint8Array(spki), padding: shim.constants.RSA_PKCS1_PADDING },
      message,
    );
    // Raw RSA private operation with BigInt, then inspect the padding.
    const b64urlToBigInt = (value: string) => {
      const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
      return BigInt(`0x${Buffer.from(padded, "base64").toString("hex") || "0"}`);
    };
    const n = b64urlToBigInt(jwk.n!);
    const d = b64urlToBigInt(jwk.d!);
    let result = 1n;
    let base = BigInt(`0x${encrypted.toString("hex")}`) % n;
    let exp = d;
    while (exp > 0n) {
      if (exp & 1n) result = (result * base) % n;
      exp >>= 1n;
      base = (base * base) % n;
    }
    const block = Buffer.from(result.toString(16).padStart(512, "0"), "hex");
    expect(block[0]).toBe(0);
    expect(block[1]).toBe(2);
    const separator = block.indexOf(0, 2);
    expect(separator).toBeGreaterThanOrEqual(10);
    expect(block.subarray(separator + 1).toString()).toBe("credentials");
  });
});

describe("BrowserStorage", () => {
  it("round-trips values through the available backend", async () => {
    const storage = new BrowserStorage();
    await storage.set("authToken", "token-value");
    await storage.set("expire", 12345);
    await storage.set("reqseq", JSON.stringify({ talk: 3 }));
    expect(await storage.get("authToken")).toBe("token-value");
    expect(await storage.get("expire")).toBe(12345);
    expect(await storage.get("missing")).toBeUndefined();
    await storage.delete("authToken");
    expect(await storage.get("authToken")).toBeUndefined();
    await storage.clear();
    expect(await storage.get("expire")).toBeUndefined();
  });
});

describe("fetch rewriting", () => {
  it("resolves endpoint forms", () => {
    expect(resolveEndpoint(DEFAULT_SETTINGS)).toEqual({
      host: "legy-jp.line-apps.com",
      rewriteOrigin: null,
    });
    expect(
      resolveEndpoint({ ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" }),
    ).toEqual({ host: "127.0.0.1:8917", rewriteOrigin: "http://127.0.0.1:8917" });
    expect(
      resolveEndpoint({ ...DEFAULT_SETTINGS, endpoint: "legy.line-apps.com" }),
    ).toEqual({ host: "legy.line-apps.com", rewriteOrigin: null });
  });

  it("rewrites mock endpoint requests to http", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push(request.url);
      return new Response("ok");
    });
    try {
      const fetchFn = createLineFetch({ ...DEFAULT_SETTINGS, endpoint: "http://127.0.0.1:8917" });
      await fetchFn(new Request("https://127.0.0.1:8917/S4", { method: "POST", body: "x" }));
      expect(seen).toEqual(["http://127.0.0.1:8917/S4"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("blocks OBS when disabled and rewrites to the user proxy otherwise", async () => {
    const disabled = createLineFetch(DEFAULT_SETTINGS);
    await expect(
      disabled(new Request("https://obs.line-apps.com/r/talk/m/123")),
    ).rejects.toBeInstanceOf(ObsDisabledError);

    const seen: { url: string; access: string | null }[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
      seen.push({ url: request.url, access: request.headers.get("x-line-access") });
      return new Response("ok");
    });
    try {
      const proxy = createLineFetch({
        ...DEFAULT_SETTINGS,
        obsMode: "proxy",
        obsProxyUrl: "https://obs-proxy.example.com/base/",
      });
      await proxy(
        new Request("https://obs.line-apps.com/r/talk/m/123", {
          headers: { "x-line-access": "token" },
        }),
      );
      expect(seen).toEqual([
        { url: "https://obs-proxy.example.com/base/r/talk/m/123", access: "token" },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("DTO mapping", () => {
  it("maps sticker and reaction metadata", () => {
    const dto = messageToDto(
      {
        id: "123",
        from: "u1",
        to: "u2",
        toType: "USER",
        createdTime: 1700000000000,
        deliveredTime: 1700000000000,
        text: "",
        contentType: "STICKER",
        contentMetadata: { STKPKGID: "10", STKID: "20", STKOPT: "A" },
        reactions: [{ fromUserMid: "u2", atMillis: 1, reactionType: "LOVE" }],
      } as never,
      { chatMid: "u2", e2eeState: "plain" },
    );
    expect(dto.kind).toBe("sticker");
    expect(dto.sticker?.imageUrl).toBe(
      "https://stickershop.line-scdn.net/stickershop/v1/sticker/20/android/sticker.png",
    );
    expect(dto.sticker?.animationUrl).toContain("sticker_animation.png");
    expect(dto.reactions).toEqual([{ mid: "u2", reaction: "❤️" }]);
  });
});

describe("LinejsBackend session", () => {
  it("restoreSession with no stored token is logged-out", async () => {
    const backend = new LinejsBackend(DEFAULT_SETTINGS);
    await expect(backend.restoreSession()).resolves.toEqual({ status: "logged-out" });
    backend.dispose();
  });

  it("applySettings with a mock endpoint does not throw while logged out", async () => {
    const backend = new LinejsBackend(DEFAULT_SETTINGS);
    await backend.applySettings({
      ...DEFAULT_SETTINGS,
      endpoint: "http://127.0.0.1:8917",
      legyMode: "never",
    });
    await expect(backend.restoreSession()).resolves.toEqual({ status: "logged-out" });
    backend.dispose();
  });
});
