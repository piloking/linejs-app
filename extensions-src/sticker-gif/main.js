"use strict";
// Sticker -> GIF copy.
// Animated LINE stickers are APNG. This extension parses the APNG, decodes
// each frame with createImageBitmap/OffscreenCanvas (Worker), composites
// frames, quantizes to a 255-color palette (+transparency) and encodes a
// GIF89a with LZW. No external library.
// Note: clipboard image/gif write support depends on the browser; when it
// is rejected we fall back to copying a PNG frame and say so in a toast.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function readU32(data, offset) {
  return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
}
function chunkType(data, offset) {
  return String.fromCharCode(data[offset], data[offset + 1], data[offset + 2], data[offset + 3]);
}
function makeChunk(type, payload) {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(out.subarray(4, 8 + payload.length)));
  return out;
}
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Parse an APNG (or plain PNG).
 * Returns { width, height, numPlays, frames: [{width,height,x,y,delayMs,
 * disposeOp, blendOp, png: Uint8Array (standalone PNG of the frame)}] }
 */
function parseApng(data) {
  if (data.length < 8 || PNG_SIGNATURE.some((b, i) => data[i] !== b)) {
    throw new Error("not a PNG");
  }
  let offset = 8;
  let ihdr = null;
  let plte = null;
  let trns = null;
  let numPlays = 0;
  const frames = [];
  let current = null;
  let seenIdat = false;

  while (offset + 8 <= data.length) {
    const length = readU32(data, offset);
    const type = chunkType(data, offset + 4);
    const payload = data.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      ihdr = {
        width: readU32(payload, 0),
        height: readU32(payload, 4),
        bitDepth: payload[8],
        colorType: payload[9],
        compression: payload[10],
        filter: payload[11],
        interlace: payload[12],
      };
    } else if (type === "PLTE") plte = new Uint8Array(payload);
    else if (type === "tRNS") trns = new Uint8Array(payload);
    else if (type === "acTL") {
      numPlays = readU32(payload, 4);
    } else if (type === "fcTL") {
      const delayNum = (payload[20] << 8) | payload[21];
      const delayDen = (payload[22] << 8) | payload[23];
      current = {
        width: readU32(payload, 4),
        height: readU32(payload, 8),
        x: readU32(payload, 12),
        y: readU32(payload, 16),
        delayMs: Math.round((delayNum / (delayDen || 100)) * 1000),
        disposeOp: payload[24],
        blendOp: payload[25],
        idatParts: [],
      };
      frames.push(current);
    } else if (type === "IDAT") {
      seenIdat = true;
      if (current && frames.length === 1 && current.idatParts.length === 0) {
        current.idatParts.push(new Uint8Array(payload));
      } else if (current && !current.fromFdat) {
        current.idatParts.push(new Uint8Array(payload));
      } else if (!current) {
        // Static PNG (or default image not part of the animation).
        current = {
          width: ihdr.width, height: ihdr.height, x: 0, y: 0,
          delayMs: 0, disposeOp: 0, blendOp: 0, idatParts: [new Uint8Array(payload)],
        };
        frames.push(current);
      }
    } else if (type === "fdAT") {
      if (current) {
        current.fromFdat = true;
        current.idatParts.push(new Uint8Array(payload.subarray(4))); // strip seq
      }
    } else if (type === "IEND") break;
  }
  if (!ihdr) throw new Error("PNG without IHDR");
  void seenIdat;

  for (const frame of frames) {
    const ihdrPayload = new Uint8Array(13);
    const view = new DataView(ihdrPayload.buffer);
    view.setUint32(0, frame.width);
    view.setUint32(4, frame.height);
    ihdrPayload[8] = ihdr.bitDepth;
    ihdrPayload[9] = ihdr.colorType;
    ihdrPayload[10] = ihdr.compression;
    ihdrPayload[11] = ihdr.filter;
    ihdrPayload[12] = ihdr.interlace;
    const parts = [PNG_SIGNATURE, makeChunk("IHDR", ihdrPayload)];
    if (plte) parts.push(makeChunk("PLTE", plte));
    if (trns) parts.push(makeChunk("tRNS", trns));
    for (const part of frame.idatParts) parts.push(makeChunk("IDAT", part));
    parts.push(makeChunk("IEND", new Uint8Array(0)));
    const total = parts.reduce((sum, p) => sum + p.length, 0);
    const png = new Uint8Array(total);
    let pos = 0;
    for (const part of parts) { png.set(part, pos); pos += part.length; }
    frame.png = png;
    delete frame.idatParts;
    delete frame.fromFdat;
  }
  return { width: ihdr.width, height: ihdr.height, numPlays, frames };
}

// ------------------------------------------------------------ GIF encode --

function medianCutPalette(frames, maxColors) {
  const samples = [];
  for (const frame of frames) {
    const rgba = frame.rgba;
    const step = Math.max(1, Math.floor(rgba.length / 4 / 20000)) * 4;
    for (let i = 0; i < rgba.length; i += step) {
      if (rgba[i + 3] >= 128) samples.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    }
  }
  if (samples.length === 0) return [[0, 0, 0]];
  let boxes = [samples];
  while (boxes.length < maxColors) {
    // Split the box with the largest channel range.
    let bestIdx = -1;
    let bestRange = 0;
    let bestChannel = 0;
    boxes.forEach((box, idx) => {
      if (box.length < 2) return;
      for (let ch = 0; ch < 3; ch++) {
        let min = 255, max = 0;
        for (const px of box) { if (px[ch] < min) min = px[ch]; if (px[ch] > max) max = px[ch]; }
        if (max - min > bestRange) { bestRange = max - min; bestIdx = idx; bestChannel = ch; }
      }
    });
    if (bestIdx < 0 || bestRange === 0) break;
    const box = boxes[bestIdx].sort((a, b) => a[bestChannel] - b[bestChannel]);
    const mid = Math.floor(box.length / 2);
    boxes.splice(bestIdx, 1, box.slice(0, mid), box.slice(mid));
  }
  return boxes.map((box) => {
    const sum = [0, 0, 0];
    for (const px of box) { sum[0] += px[0]; sum[1] += px[1]; sum[2] += px[2]; }
    return sum.map((v) => Math.round(v / box.length));
  });
}

function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let nextCode = eoiCode + 1;
  let codeSize = minCodeSize + 1;
  let dict = new Map();
  const resetDict = () => {
    dict = new Map();
    for (let i = 0; i < clearCode; i++) dict.set(String(i), i);
    nextCode = eoiCode + 1;
    codeSize = minCodeSize + 1;
  };
  resetDict();
  const bytes = [];
  let bitBuffer = 0;
  let bitCount = 0;
  const emit = (code) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };
  emit(clearCode);
  let prefix = [indices[0]];
  for (let i = 1; i < indices.length; i++) {
    const extended = [...prefix, indices[i]];
    const key = extended.join(",");
    if (dict.has(key)) {
      prefix = extended;
    } else {
      emit(dict.get(prefix.join(",")));
      if (nextCode < 4096) {
        dict.set(key, nextCode++);
        if (nextCode - 1 >= (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(clearCode);
        resetDict();
      }
      prefix = [indices[i]];
    }
  }
  emit(dict.get(prefix.join(",")));
  emit(eoiCode);
  if (bitCount > 0) bytes.push(bitBuffer & 0xff);
  return new Uint8Array(bytes);
}

/** frames: [{width,height,rgba,delayMs}] (all same size) -> GIF89a bytes */
function encodeGif(frames, numPlays = 0) {
  if (!frames.length) throw new Error("no frames");
  const { width, height } = frames[0];
  const palette = medianCutPalette(frames, 255);
  // Global color table: index 0 = transparent, then palette, padded to 256.
  const gct = new Uint8Array(256 * 3);
  palette.forEach((rgb, i) => gct.set(rgb, (i + 1) * 3));
  const nearestCache = new Map();
  const indexOf = (r, g, b) => {
    const key = (r >> 3) << 10 | (g >> 3) << 5 | (b >> 3);
    let idx = nearestCache.get(key);
    if (idx !== undefined) return idx;
    let best = 0;
    let bestDist = Infinity;
    palette.forEach((rgb, i) => {
      const dr = r - rgb[0], dg = g - rgb[1], db = b - rgb[2];
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    idx = best + 1;
    nearestCache.set(key, idx);
    return idx;
  };

  const chunks = [];
  const push = (bytes) => chunks.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const push16 = (v) => push([v & 0xff, (v >> 8) & 0xff]);
  push(new TextEncoder().encode("GIF89a"));
  push16(width); push16(height);
  push([0xf7, 0, 0]); // GCT present, 8-bit color res, 256 entries; bg=0
  push(gct);
  // NETSCAPE2.0 loop extension
  push([0x21, 0xff, 11]);
  push(new TextEncoder().encode("NETSCAPE2.0"));
  push([3, 1, numPlays & 0xff, (numPlays >> 8) & 0xff, 0]);

  for (const frame of frames) {
    const delayCs = Math.max(2, Math.round((frame.delayMs || 100) / 10));
    // Graphic Control Extension: disposal=2 (restore to bg), transparent idx 0
    push([0x21, 0xf9, 4, 0b00001001, delayCs & 0xff, (delayCs >> 8) & 0xff, 0, 0]);
    push([0x2c]);
    push16(0); push16(0); push16(width); push16(height);
    push([0]);
    const indices = new Uint8Array(width * height);
    const rgba = frame.rgba;
    for (let i = 0; i < width * height; i++) {
      indices[i] = rgba[i * 4 + 3] < 128 ? 0 : indexOf(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    }
    push([8]); // LZW minimum code size
    const compressed = lzwEncode(indices, 8);
    for (let i = 0; i < compressed.length; i += 255) {
      const block = compressed.subarray(i, i + 255);
      push([block.length]);
      push(block);
    }
    push([0]);
  }
  push([0x3b]);
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}

// ------------------------------------------------------------- APNG -> GIF --

async function apngToGif(data) {
  const apng = parseApng(data);
  if (apng.frames.length <= 1) throw new Error("not animated");
  const canvas = new OffscreenCanvas(apng.width, apng.height);
  const ctx = canvas.getContext("2d");
  const frames = [];
  let previous = null;
  for (const frame of apng.frames) {
    const bitmap = await createImageBitmap(new Blob([frame.png], { type: "image/png" }));
    if (frame.blendOp === 0) ctx.clearRect(frame.x, frame.y, frame.width, frame.height);
    ctx.drawImage(bitmap, frame.x, frame.y);
    bitmap.close();
    const imageData = ctx.getImageData(0, 0, apng.width, apng.height);
    frames.push({
      width: apng.width, height: apng.height,
      rgba: new Uint8ClampedArray(imageData.data),
      delayMs: frame.delayMs || 100,
    });
    if (frame.disposeOp === 1) ctx.clearRect(frame.x, frame.y, frame.width, frame.height);
    else if (frame.disposeOp === 2 && previous) ctx.putImageData(previous, 0, 0);
    previous = imageData;
  }
  return encodeGif(frames, apng.numPlays);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

globalThis.__apngGif = { parseApng, encodeGif, apngToGif, crc32 };

if (typeof lineext !== "undefined") {
  lineext.on("button.clicked", async ({ context }) => {
    const message = context && context.message;
    const metadata = (message && message.contentMetadata) || {};
    const stickerId = metadata.STKID;
    if (!stickerId) {
      await lineext.ui.toast("スタンプメッセージで使ってください");
      return;
    }
    const animated = metadata.STKOPT === "A";
    const opts = await lineext.optionsApi.getAll();
    try {
      const image = await lineext.talk.getStickerImage(stickerId, animated);
      if (animated && opts.preferGif !== false) {
        try {
          const gif = await apngToGif(base64ToBytes(image.dataBase64));
          await lineext.clipboard.writeImage("image/gif", bytesToBase64(gif));
          await lineext.ui.toast("GIFをコピーしました");
          return;
        } catch (e) {
          // Fall through to PNG copy; tell the user why.
          await lineext.ui.toast("GIFコピーに失敗したためPNGをコピーします: " + e.message);
        }
      }
      await lineext.clipboard.writeImage("image/png", image.dataBase64);
      await lineext.ui.toast(animated ? "PNG（静止画）をコピーしました" : "スタンプ画像をコピーしました");
    } catch (e) {
      await lineext.ui.toast("コピーできませんでした: " + e.message);
    }
  });
}
