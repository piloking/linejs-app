// Minimal zip reader/writer (no dependency).
// Reader: store + deflate (DecompressionStream), CRC-32 verified, path
// traversal / absolute paths / duplicates / oversize rejected.
// Writer: store method only (used for bundled extensions and tests).

export const MAX_ZIP_BYTES = 5 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 512;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Reject traversal, absolute, drive, backslash and empty-segment paths. */
export function validateEntryPath(path: string): string | null {
  if (!path || path.length > 512) return "path too long or empty";
  if (path.startsWith("/") || path.startsWith("\\")) return "absolute path";
  if (/^[a-zA-Z]:/.test(path)) return "drive path";
  if (path.includes("\\")) return "backslash in path";
  if (path.includes("\0")) return "NUL in path";
  const segments = path.split("/");
  for (const seg of segments) {
    if (seg === ".." || seg === ".") return "path traversal";
    if (seg === "") return "empty path segment";
  }
  return null;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const buf = await new Response(
    new Blob([data as BlobPart]).stream().pipeThrough(stream),
  ).arrayBuffer();
  return new Uint8Array(buf);
}

export async function readZip(input: Uint8Array): Promise<Record<string, Uint8Array>> {
  if (input.length > MAX_ZIP_BYTES) throw new Error(`zip too large (>${MAX_ZIP_BYTES} bytes)`);
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  // Find End Of Central Directory.
  let eocd = -1;
  for (let i = input.length - 22; i >= Math.max(0, input.length - 22 - 65536); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file (no end of central directory)");
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count > MAX_FILES) throw new Error(`too many files in zip (>${MAX_FILES})`);

  const files: Record<string, Uint8Array> = {};
  let total = 0;
  let pos = cdOffset;
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > input.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error("corrupt zip central directory");
    }
    const method = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(input.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue; // directory entry
    const pathError = validateEntryPath(name);
    if (pathError) throw new Error(`invalid path in zip: ${name} (${pathError})`);
    if (name in files) throw new Error(`duplicate path in zip: ${name}`);
    total += size;
    if (total > MAX_UNPACKED_BYTES) throw new Error(`unpacked size too large (>${MAX_UNPACKED_BYTES} bytes)`);

    // Local header: data follows name+extra there (may differ from central).
    if (localOffset + 30 > input.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`corrupt zip local header: ${name}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = input.subarray(dataStart, dataStart + compressedSize);
    if (compressed.length !== compressedSize) throw new Error(`truncated zip entry: ${name}`);

    let data: Uint8Array;
    if (method === 0) data = new Uint8Array(compressed);
    else if (method === 8) data = await inflateRaw(new Uint8Array(compressed));
    else throw new Error(`unsupported zip compression method ${method}: ${name}`);
    if (data.length !== size) throw new Error(`size mismatch in zip entry: ${name}`);
    if (crc32(data) !== expectedCrc) throw new Error(`CRC mismatch in zip entry: ${name}`);
    files[name] = data;
  }
  return files;
}

/** Build a store-method zip. Deterministic (fixed timestamp). */
export function createZip(files: Record<string, Uint8Array | string>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (chunk: Uint8Array) => { chunks.push(chunk); offset += chunk.length; };

  for (const [name, raw] of Object.entries(files)) {
    const pathError = validateEntryPath(name);
    if (pathError) throw new Error(`invalid path: ${name} (${pathError})`);
    const data = typeof raw === "string" ? encoder.encode(raw) : raw;
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // store
    local.setUint16(10, 0, true);
    local.setUint16(12, 0x21, true); // 1980-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    const localOffset = offset;
    push(new Uint8Array(local.buffer));
    push(nameBytes);
    push(data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, 0x21, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, localOffset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);
  }
  const cdOffset = offset;
  for (const chunk of central) push(chunk);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  const count = Object.keys(files).length;
  eocd.setUint16(8, count, true);
  eocd.setUint16(10, count, true);
  eocd.setUint32(12, offset - cdOffset, true);
  eocd.setUint32(16, cdOffset, true);
  push(new Uint8Array(eocd.buffer));

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}
