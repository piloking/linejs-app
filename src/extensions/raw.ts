// Raw thrift struct sanitizing for the debug.raw scope.
//
// The struct shape is preserved (linejs-types), but:
//  - token / auth / secret / E2EE-key fields are masked,
//  - message `chunks` are reduced to lengths only: chunks carry the
//    E2EE key material and ciphertext, so their bytes never leave the
//    host (the panel shows chunk count + byte lengths instead),
//  - other binary fields become { $binary: { length, hex, base64 } }
//    (capped) so the panel can toggle hex/base64,
//  - Int64 (bigint) becomes { $int64: "<decimal>" }.

const SENSITIVE_KEY =
  /token|auth|secret|passw|credential|cookie|keymaterial|sharedsecret|privatekey/i;
const MAX_BINARY = 64 * 1024;

function hexOf(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function sanitizeRaw(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 12) return "[depth limit]";
  if (typeof value === "bigint") return { $int64: value.toString() };
  if (value instanceof Uint8Array) {
    const shown = value.subarray(0, MAX_BINARY);
    return {
      $binary: {
        length: value.length,
        hex: hexOf(shown),
        base64: base64Of(shown),
        ...(value.length > MAX_BINARY ? { truncated: true } : {}),
      },
    };
  }
  if (value instanceof ArrayBuffer) return sanitizeRaw(new Uint8Array(value), depth, seen);
  if (Array.isArray(value)) {
    return value.slice(0, 1000).map((v) => sanitizeRaw(v, depth + 1, seen));
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (key === "chunks" && Array.isArray(v)) {
        // Lengths only -- see header comment.
        out[key] = v.map((chunk) => ({
          $chunk: {
            length:
              chunk instanceof Uint8Array
                ? chunk.length
                : typeof chunk === "string"
                  ? chunk.length
                  : null,
          },
        }));
      } else if (SENSITIVE_KEY.test(key)) {
        out[key] = "***";
      } else {
        out[key] = sanitizeRaw(v, depth + 1, seen);
      }
    }
    return out;
  }
  return value;
}
