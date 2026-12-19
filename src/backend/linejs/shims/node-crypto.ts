// Browser shim for `node:crypto`, covering exactly the API surface linejs
// (base/) and its pure-JS dependencies actually call:
//
//   createCipheriv/createDecipheriv  aes-{128,256}-{cbc,ecb,ctr,gcm}
//                                    (+ setAutoPadding/setAAD/getAuthTag/setAuthTag)
//   createHash                       sha256 (e2ee), md5 (timeline)
//   createHmac                       sha1 (auth_token), sha256 (e2ee signData)
//   hkdf                             sha256 callback form (e2ee key material)
//   randomBytes / randomUUID         e2ee, legy, obs, node-bignumber rng
//   timingSafeEqual                  e2ee media tag check
//   publicEncrypt                    RSA-OAEP(SHA-1) for the LEGY x-lcs header
//                                    and RSA PKCS#1 v1.5
//
// Everything is synchronous, matching node:crypto: AES/hash/HMAC/HKDF come
// from @noble/ciphers + @noble/hashes, randomness from WebCrypto
// getRandomValues, and RSA public-key encryption is done with BigInt
// modexp + hand-rolled OAEP/PKCS#1 v1.5 encoding (WebCrypto subtle would be
// async, which the synchronous linejs call sites cannot await).
//
// Cipher objects buffer update() chunks and run the whole transform in
// final(); linejs always feeds a single chunk, and buffering keeps
// multi-chunk callers correct too.

import { Buffer } from "buffer";
import { cbc, ctr, ecb, gcm } from "@noble/ciphers/aes.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { hmac } from "@noble/hashes/hmac.js";
import { hkdf as nobleHkdf } from "@noble/hashes/hkdf.js";
import type { CHash } from "@noble/hashes/utils.js";

type Bytes = Uint8Array;

const toBytes = (data: Bytes | string, encoding?: string): Bytes => {
  if (typeof data === "string") return new Uint8Array(Buffer.from(data, (encoding ?? "utf8") as BufferEncoding));
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
};
const toBuffer = (data: Bytes): Buffer => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

// ---------------------------------------------------------------- random ---

export function randomBytes(size: number): Buffer {
  const out = new Uint8Array(size);
  // getRandomValues caps at 65536 bytes per call.
  for (let offset = 0; offset < size; offset += 65536) {
    globalThis.crypto.getRandomValues(out.subarray(offset, Math.min(size, offset + 65536)));
  }
  return toBuffer(out);
}

export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}

export function getRandomValues<T extends ArrayBufferView>(array: T): T {
  return globalThis.crypto.getRandomValues(array as never);
}

export function randomInt(max: number): number;
export function randomInt(min: number, max: number): number;
export function randomInt(minOrMax: number, maybeMax?: number): number {
  const min = maybeMax === undefined ? 0 : minOrMax;
  const max = maybeMax === undefined ? minOrMax : maybeMax;
  if (!(max > min)) throw new RangeError("randomInt: max must be greater than min");
  const range = max - min;
  const limit = Math.floor(0x100000000 / range) * range;
  const buf = new Uint32Array(1);
  do {
    globalThis.crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return min + (buf[0] % range);
}

export function timingSafeEqual(a: Bytes, b: Bytes): boolean {
  if (a.byteLength !== b.byteLength) {
    throw new RangeError("Input buffers must have the same byte length");
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ------------------------------------------------------------ hash / hmac ---

const HASHES: Record<string, CHash> = {
  sha1,
  sha256,
  sha384,
  sha512,
  md5,
  "sha-1": sha1,
  "sha-256": sha256,
  "sha-384": sha384,
  "sha-512": sha512,
};

function hashFn(algorithm: string): CHash {
  const fn = HASHES[algorithm.toLowerCase()];
  if (!fn) throw new Error(`node-crypto shim: unsupported hash algorithm "${algorithm}"`);
  return fn;
}

class HashShim {
  #state: ReturnType<CHash["create"]>;
  constructor(algorithm: string) {
    this.#state = hashFn(algorithm).create();
  }
  update(data: Bytes | string, encoding?: string): this {
    this.#state.update(toBytes(data, encoding));
    return this;
  }
  digest(encoding?: string): Buffer {
    const out = toBuffer(this.#state.digest());
    return (encoding ? out.toString(encoding as BufferEncoding) : out) as Buffer;
  }
}

class HmacShim {
  #state: ReturnType<typeof hmac.create>;
  constructor(algorithm: string, key: Bytes | string) {
    this.#state = hmac.create(hashFn(algorithm), toBytes(key));
  }
  update(data: Bytes | string, encoding?: string): this {
    this.#state.update(toBytes(data, encoding));
    return this;
  }
  digest(encoding?: string): Buffer {
    const out = toBuffer(this.#state.digest());
    return (encoding ? out.toString(encoding as BufferEncoding) : out) as Buffer;
  }
}

export function createHash(algorithm: string): HashShim {
  return new HashShim(algorithm);
}

export function createHmac(algorithm: string, key: Bytes | string): HmacShim {
  return new HmacShim(algorithm, key);
}

export function hkdf(
  digest: string,
  ikm: Bytes | string,
  salt: Bytes | string,
  info: Bytes | string,
  keylen: number,
  callback: (err: Error | null, derivedKey: Buffer) => void,
): void {
  try {
    const derived = nobleHkdf(hashFn(digest), toBytes(ikm), toBytes(salt), toBytes(info), keylen);
    callback(null, toBuffer(derived));
  } catch (err) {
    callback(err instanceof Error ? err : new Error(String(err)), Buffer.alloc(0));
  }
}

export function hkdfSync(
  digest: string,
  ikm: Bytes | string,
  salt: Bytes | string,
  info: Bytes | string,
  keylen: number,
): Buffer {
  return toBuffer(nobleHkdf(hashFn(digest), toBytes(ikm), toBytes(salt), toBytes(info), keylen));
}

// ----------------------------------------------------------------- cipher ---

class CipherShim {
  #algorithm: string;
  #key: Bytes;
  #iv: Bytes | null;
  #encrypt: boolean;
  #autoPadding = true;
  #aad: Bytes | null = null;
  #authTag: Bytes | null = null;
  #chunks: Bytes[] = [];

  constructor(algorithm: string, key: Bytes, iv: Bytes | null, encrypt: boolean) {
    this.#algorithm = algorithm.toLowerCase();
    this.#key = toBytes(key);
    this.#iv = iv && iv.byteLength > 0 ? toBytes(iv) : null;
    this.#encrypt = encrypt;
  }

  setAutoPadding(autoPadding = true): this {
    this.#autoPadding = autoPadding;
    return this;
  }

  setAAD(aad: Bytes): this {
    this.#aad = toBytes(aad);
    return this;
  }

  setAuthTag(tag: Bytes): this {
    this.#authTag = toBytes(tag);
    return this;
  }

  getAuthTag(): Buffer {
    if (!this.#authTag) throw new Error("node-crypto shim: getAuthTag() before final()");
    return toBuffer(this.#authTag);
  }

  update(data: Bytes | string, inputEncoding?: string, outputEncoding?: string): Buffer {
    this.#chunks.push(toBytes(data, inputEncoding));
    const empty = Buffer.alloc(0);
    return (outputEncoding
      ? empty.toString(outputEncoding as BufferEncoding)
      : empty) as Buffer;
  }

  final(outputEncoding?: string): Buffer {
    const input = concatBytes(this.#chunks);
    this.#chunks = [];
    const out = toBuffer(this.#run(input));
    return (outputEncoding ? out.toString(outputEncoding as BufferEncoding) : out) as Buffer;
  }

  #run(input: Bytes): Bytes {
    const match = /^aes-(128|192|256)-(cbc|ecb|ctr|gcm)$/.exec(this.#algorithm);
    if (!match) throw new Error(`node-crypto shim: unsupported cipher "${this.#algorithm}"`);
    const mode = match[2];
    const key = this.#key;
    if (mode === "gcm") {
      if (!this.#iv) throw new Error("node-crypto shim: aes-gcm requires an IV/nonce");
      const cipher = gcm(key, this.#iv, this.#aad ?? undefined);
      if (this.#encrypt) {
        // noble returns ciphertext || tag; node exposes the tag separately.
        const sealed = cipher.encrypt(input);
        this.#authTag = sealed.subarray(sealed.length - 16);
        return sealed.subarray(0, sealed.length - 16);
      }
      if (!this.#authTag) throw new Error("node-crypto shim: aes-gcm decrypt requires setAuthTag()");
      return cipher.decrypt(concatBytes([input, this.#authTag]));
    }
    if (mode === "ctr") {
      if (!this.#iv) throw new Error("node-crypto shim: aes-ctr requires an IV");
      const cipher = ctr(key, this.#iv);
      return this.#encrypt ? cipher.encrypt(input) : cipher.decrypt(input);
    }
    const opts = { disablePadding: !this.#autoPadding };
    if (mode === "ecb") {
      const cipher = ecb(key, opts);
      return this.#encrypt ? cipher.encrypt(input) : cipher.decrypt(input);
    }
    // cbc
    if (!this.#iv) throw new Error("node-crypto shim: aes-cbc requires an IV");
    const cipher = cbc(key, this.#iv, opts);
    return this.#encrypt ? cipher.encrypt(input) : cipher.decrypt(input);
  }
}

function concatBytes(parts: Bytes[]): Bytes {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function createCipheriv(algorithm: string, key: Bytes, iv: Bytes | null): CipherShim {
  return new CipherShim(algorithm, key, iv, true);
}

export function createDecipheriv(algorithm: string, key: Bytes, iv: Bytes | null): CipherShim {
  return new CipherShim(algorithm, key, iv, false);
}

// ------------------------------------------------------------- RSA public ---

// OpenSSL padding constants (values from node:crypto `constants`).
export const constants = {
  RSA_PKCS1_PADDING: 1,
  RSA_NO_PADDING: 3,
  RSA_PKCS1_OAEP_PADDING: 4,
  RSA_X931_PADDING: 2,
  RSA_PKCS1_PSS_PADDING: 6,
} as const;

interface RsaPublicKey {
  n: bigint;
  e: bigint;
  /** Modulus size in bytes. */
  k: number;
}

function bytesToBigInt(bytes: Bytes): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function bigIntToBytes(value: bigint, length: number): Bytes {
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0 && value > 0n; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = base % modulus;
  let exp = exponent;
  while (exp > 0n) {
    if (exp & 1n) result = (result * b) % modulus;
    exp >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

// Minimal DER reader: enough for SubjectPublicKeyInfo and PKCS#1 RSAPublicKey.
class DerReader {
  #bytes: Bytes;
  #offset = 0;
  constructor(bytes: Bytes) {
    this.#bytes = bytes;
  }
  get done(): boolean {
    return this.#offset >= this.#bytes.length;
  }
  /** Reads one TLV, returns [tag, contentBytes]. */
  read(): [number, Bytes] {
    const tag = this.#bytes[this.#offset++];
    let length = this.#bytes[this.#offset++];
    if (length & 0x80) {
      const octets = length & 0x7f;
      length = 0;
      for (let i = 0; i < octets; i++) length = (length << 8) | this.#bytes[this.#offset++];
    }
    const content = this.#bytes.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return [tag, content];
  }
}

function parseRsaPublicKeyDer(der: Bytes): RsaPublicKey {
  // SPKI: SEQUENCE { SEQUENCE { OID rsaEncryption, NULL }, BIT STRING { RSAPublicKey } }
  // PKCS#1: SEQUENCE { INTEGER n, INTEGER e }
  const top = new DerReader(der);
  const [topTag, topContent] = top.read();
  if (topTag !== 0x30) throw new Error("node-crypto shim: public key is not a DER SEQUENCE");
  const inner = new DerReader(topContent);
  const [firstTag, firstContent] = inner.read();
  let keyReader: DerReader;
  if (firstTag === 0x30) {
    // SPKI algorithm identifier; next element is the BIT STRING.
    const [bitTag, bitContent] = inner.read();
    if (bitTag !== 0x03 || bitContent[0] !== 0) {
      throw new Error("node-crypto shim: malformed SPKI BIT STRING");
    }
    const rsaSeq = new DerReader(bitContent.subarray(1));
    const [seqTag, seqContent] = rsaSeq.read();
    if (seqTag !== 0x30) throw new Error("node-crypto shim: malformed RSAPublicKey");
    keyReader = new DerReader(seqContent);
  } else if (firstTag === 0x02) {
    // PKCS#1: first element already is the modulus; re-read from the start.
    keyReader = new DerReader(topContent);
    void firstContent;
  } else {
    throw new Error("node-crypto shim: unsupported public key DER");
  }
  const [nTag, nBytes] = keyReader.read();
  const [eTag, eBytes] = keyReader.read();
  if (nTag !== 0x02 || eTag !== 0x02) throw new Error("node-crypto shim: malformed RSA integers");
  const n = bytesToBigInt(nBytes);
  const e = bytesToBigInt(eBytes);
  const k = Math.ceil(n.toString(16).length / 2);
  return { n, e, k };
}

function parsePublicKey(key: string | Bytes): RsaPublicKey {
  if (typeof key !== "string") return parseRsaPublicKeyDer(toBytes(key));
  const pem = /-----BEGIN (?:RSA )?PUBLIC KEY-----([A-Za-z0-9+/=\s]+)-----END (?:RSA )?PUBLIC KEY-----/.exec(key);
  if (!pem) throw new Error("node-crypto shim: publicEncrypt key must be a PEM/DER RSA public key");
  return parseRsaPublicKeyDer(new Uint8Array(Buffer.from(pem[1].replace(/\s/g, ""), "base64")));
}

function mgf1(seed: Bytes, length: number, hash: CHash): Bytes {
  const out = new Uint8Array(length);
  let offset = 0;
  for (let counter = 0; offset < length; counter++) {
    const counterBytes = new Uint8Array(4);
    new DataView(counterBytes.buffer).setUint32(0, counter);
    const digest = hash(concatBytes([seed, counterBytes]));
    const take = Math.min(digest.length, length - offset);
    out.set(digest.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

function xorBytes(a: Bytes, b: Bytes): Bytes {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

/** RSAES-OAEP-ENCRYPT (RFC 8017 §7.1.1), label empty unless given. */
function oaepEncode(message: Bytes, k: number, hash: CHash, label: Bytes): Bytes {
  const hLen = hash.outputLen;
  if (message.length > k - 2 * hLen - 2) throw new Error("node-crypto shim: data too large for key size");
  const lHash = hash(label);
  const ps = new Uint8Array(k - message.length - 2 * hLen - 2);
  const db = concatBytes([lHash, ps, new Uint8Array([1]), message]);
  const seed = new Uint8Array(randomBytes(hLen));
  const maskedDb = xorBytes(db, mgf1(seed, k - hLen - 1, hash));
  const maskedSeed = xorBytes(seed, mgf1(maskedDb, hLen, hash));
  return concatBytes([new Uint8Array([0]), maskedSeed, maskedDb]);
}

/** RSAES-PKCS1-v1_5-ENCRYPT (RFC 8017 §7.2.1). */
function pkcs1v15Encode(message: Bytes, k: number): Bytes {
  if (message.length > k - 11) throw new Error("node-crypto shim: data too large for key size");
  const psLength = k - message.length - 3;
  const ps = new Uint8Array(psLength);
  // Padding string must be non-zero random bytes.
  let filled = 0;
  while (filled < psLength) {
    for (const byte of randomBytes(psLength - filled)) {
      if (byte !== 0 && filled < psLength) ps[filled++] = byte;
    }
  }
  return concatBytes([new Uint8Array([0, 2]), ps, new Uint8Array([0]), message]);
}

export interface PublicEncryptOptions {
  key: string | Bytes;
  padding?: number;
  oaepHash?: string;
  oaepLabel?: Bytes | string;
}

export function publicEncrypt(
  keyOrOptions: string | Bytes | PublicEncryptOptions,
  data: Bytes | string,
): Buffer {
  const options: PublicEncryptOptions =
    typeof keyOrOptions === "string" || keyOrOptions instanceof Uint8Array
      ? { key: keyOrOptions as string | Bytes }
      : keyOrOptions;
  const { n, e, k } = parsePublicKey(options.key);
  const message = toBytes(data);
  const padding = options.padding ?? constants.RSA_PKCS1_OAEP_PADDING;
  let encoded: Bytes;
  if (padding === constants.RSA_PKCS1_OAEP_PADDING) {
    const hash = hashFn(options.oaepHash ?? "sha1");
    const label = options.oaepLabel ? toBytes(options.oaepLabel) : new Uint8Array(0);
    encoded = oaepEncode(message, k, hash, label);
  } else if (padding === constants.RSA_PKCS1_PADDING) {
    encoded = pkcs1v15Encode(message, k);
  } else if (padding === constants.RSA_NO_PADDING) {
    if (message.length > k) throw new Error("node-crypto shim: data too large for key size");
    encoded = concatBytes([new Uint8Array(k - message.length), message]);
  } else {
    throw new Error(`node-crypto shim: unsupported RSA padding ${padding}`);
  }
  const cipher = modPow(bytesToBigInt(encoded), e, n);
  return toBuffer(bigIntToBytes(cipher, k));
}

// -------------------------------------------------------------- unsupported ---

function unsupported(name: string): () => never {
  return () => {
    throw new Error(`node-crypto shim: ${name} is not implemented in the browser build`);
  };
}

export const createSign = unsupported("createSign");
export const createVerify = unsupported("createVerify");
export const privateDecrypt = unsupported("privateDecrypt");
export const privateEncrypt = unsupported("privateEncrypt");
export const publicDecrypt = unsupported("publicDecrypt");
export const generateKeyPairSync = unsupported("generateKeyPairSync");
export const createECDH = unsupported("createECDH");
export const diffieHellman = unsupported("diffieHellman");

export const subtle = globalThis.crypto?.subtle;
export const webcrypto = globalThis.crypto;

const nodeCrypto = {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdf,
  hkdfSync,
  randomBytes,
  randomUUID,
  randomInt,
  getRandomValues,
  timingSafeEqual,
  publicEncrypt,
  createSign,
  createVerify,
  privateDecrypt,
  privateEncrypt,
  publicDecrypt,
  generateKeyPairSync,
  createECDH,
  diffieHellman,
  subtle,
  webcrypto,
};

export default nodeCrypto;
