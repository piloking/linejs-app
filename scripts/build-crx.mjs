#!/usr/bin/env node
// Package dist-extension/ as a CRX3 file (self-implemented, no dependencies).
//
// Usage: node scripts/build-crx.mjs [--key ~/.config/piloking/linejs-app-crx-key.pem]
//                                   [--out releases/linejs-app-<version>.crx]
// The signing key is generated on first use (RSA-2048, mode 0600) and must
// stay outside the repository: the extension ID is derived from it, so keep
// using the same key for updates. Never commit the private key.
import { createHash, createSign, generateKeyPairSync, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const get = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const keyPath = resolve(get("--key", join(homedir(), ".config/piloking/linejs-app-crx-key.pem")));
const distDir = join(root, "dist-extension");
const manifest = JSON.parse(readFileSync(join(distDir, "manifest.json"), "utf8"));
const outPath = resolve(get("--out", join(root, "releases", `linejs-app-${manifest.version}.crx`)));

// ---- signing key -----------------------------------------------------------
let privateKeyPem;
if (existsSync(keyPath)) {
  privateKeyPem = readFileSync(keyPath, "utf8");
} else {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, privateKeyPem, { mode: 0o600 });
  chmodSync(keyPath, 0o600);
  console.log(`generated signing key: ${keyPath} (0600, keep private, reuse for updates)`);
}
const publicKeyDer = createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "der" });
const crxId = createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
const extensionId = [...crxId].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join("");

// ---- store-only zip --------------------------------------------------------
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function listFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}
function zipStore(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(relative(distDir, file).split("\\").join("/"));
    const data = readFileSync(file);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}
const zip = zipStore(listFiles(distDir));

// ---- CRX3 header (protobuf) -------------------------------------------------
const varint = (n) => {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
};
const field = (num, buf) => Buffer.concat([varint((num << 3) | 2), varint(buf.length), buf]);

// SignedData message: field 1 = crx_id (16 bytes)
const signedHeaderData = field(1, crxId);
const signedPrefix = Buffer.concat([
  Buffer.from("CRX3 SignedData\0"),
  (() => { const b = Buffer.alloc(4); b.writeUInt32LE(signedHeaderData.length); return b; })(),
  signedHeaderData,
]);
const signature = createSign("sha256").update(signedPrefix).update(zip).sign(privateKeyPem);
// AsymmetricKeyProof: field 1 = public_key, field 2 = signature
const proof = Buffer.concat([field(1, publicKeyDer), field(2, signature)]);
// CrxFileHeader: field 2 = sha256_with_rsa proof, field 10000 = signed_header_data
const header = Buffer.concat([field(2, proof), field(10000, signedHeaderData)]);

const prefix = Buffer.alloc(12);
prefix.write("Cr24", 0, "ascii");
prefix.writeUInt32LE(3, 4);
prefix.writeUInt32LE(header.length, 8);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, Buffer.concat([prefix, header, zip]));
console.log(`wrote ${outPath} (${prefix.length + header.length + zip.length} bytes)`);
// The CRX payload is a plain store-method zip of dist-extension/; also
// emit it standalone for unpacked (developer mode) loading and for
// the GitHub Pages download page. Same bytes, so contents match.
const zipPath = join(root, "releases", `linejs-app-extension-${manifest.version}.zip`);
mkdirSync(dirname(zipPath), { recursive: true });
writeFileSync(zipPath, zip);
console.log(`wrote ${zipPath} (${zip.length} bytes, CRX payload zip)`);
console.log(`extension ID: ${extensionId}`);
console.log(`signing key: ${keyPath} (outside repo, do not commit)`);
