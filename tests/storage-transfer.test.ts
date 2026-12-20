// storage JSON export/import: format round trip + validation.
// Values here are fictional; error messages must never contain values.
import { describe, expect, it } from "vitest";
import {
  parseStorageExport,
  serializeStorageExport,
} from "../src/backend/linejs/storage-transfer";

const ENTRIES = {
  authToken: "fictional-token",
  refreshToken: "fictional-refresh",
  expire: 12345,
  flag: true,
  nothing: null,
  reqseq: { talk: 3, square: [1, 2] },
  e2eeKeys: { "u-self": { privKey: "AAAA", keyId: 7 } },
  list: ["a", 1, false, null, { nested: [true] }],
};

describe("storage export format", () => {
  it("round-trips every JSON value kind, authToken included", () => {
    const text = serializeStorageExport(ENTRIES, {
      exportedAt: "2026-12-21T00:00:00.000Z",
      appVersion: "0.8.3",
    });
    const parsed = parseStorageExport(text);
    expect(parsed.enveloped).toBe(true);
    expect(parsed.exportedAt).toBe("2026-12-21T00:00:00.000Z");
    expect(parsed.entries).toEqual(ENTRIES);
  });

  it("accepts a bare entries object", () => {
    const parsed = parseStorageExport(JSON.stringify({ authToken: "x", n: 1 }));
    expect(parsed.enveloped).toBe(false);
    expect(parsed.entries).toEqual({ authToken: "x", n: 1 });
  });

  it("rejects malformed files without touching entries", () => {
    expect(() => parseStorageExport("not json")).toThrow(/JSON/);
    expect(() => parseStorageExport("[1,2]")).toThrow();
    expect(() => parseStorageExport('"str"')).toThrow();
    expect(() => parseStorageExport(JSON.stringify({ format: "other", version: 1, entries: {} }))).toThrow(/format/);
    expect(() => parseStorageExport(JSON.stringify({ format: "linejs-app-storage", version: 99, entries: {} }))).toThrow(/version/);
    expect(() => parseStorageExport(JSON.stringify({ format: "linejs-app-storage", version: 1, entries: [1] }))).toThrow(/entries/);
    expect(() => parseStorageExport('{"__proto__": {"polluted": true}}')).toThrow(/__proto__/);
    expect(() => parseStorageExport('{"a": {"__proto__": 1}}')).toThrow(/__proto__/);
    expect(() => parseStorageExport(JSON.stringify({ "": 1 }))).toThrow();
  });

  it("refuses to export non-JSON values instead of corrupting them", () => {
    expect(() => serializeStorageExport({ big: 10n })).toThrow(/big/);
    expect(() => serializeStorageExport({ when: new Date() })).toThrow(/when/);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => serializeStorageExport({ circular })).toThrow();
    // Error messages name keys only, never values.
    try {
      serializeStorageExport({ authToken: 10n });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain("10");
    }
  });
});
