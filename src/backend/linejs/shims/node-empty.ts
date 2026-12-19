// Browser shim for Node builtins that must not exist in the browser build:
// node:dgram / node:net / node:tls / node:fs / node:path / node:os and the
// opusscript package. linejs base/ only touches node:fs inside FileStorage
// (never constructed here; storage is IndexedDB/localStorage), and the call
// feature (UDP/Opus) is not imported at all. Every export throws a clear
// error if actually called, so an accidental use fails loudly instead of
// silently behaving like an empty module.

function unavailable(name: string): (...args: never[]) => never {
  return () => {
    throw new Error(`${name} is not available in the browser build`);
  };
}

// dgram / net / tls
export const createSocket = unavailable("dgram.createSocket");
export const createServer = unavailable("net.createServer");
export const createConnection = unavailable("net.createConnection");
export const connect = unavailable("net.connect");
export class Socket {
  constructor() {
    throw new Error("net.Socket is not available in the browser build");
  }
}
export class Server {
  constructor() {
    throw new Error("net.Server is not available in the browser build");
  }
}

// fs
export const readFileSync = unavailable("fs.readFileSync");
export const writeFileSync = unavailable("fs.writeFileSync");
export const readFile = unavailable("fs.readFile");
export const writeFile = unavailable("fs.writeFile");
export const existsSync = (): boolean => false;
export const mkdirSync = unavailable("fs.mkdirSync");
export const readdirSync = unavailable("fs.readdirSync");
export const statSync = unavailable("fs.statSync");
export const createReadStream = unavailable("fs.createReadStream");
export const createWriteStream = unavailable("fs.createWriteStream");
export const promises = {
  readFile: unavailable("fs.promises.readFile"),
  writeFile: unavailable("fs.promises.writeFile"),
  mkdir: unavailable("fs.promises.mkdir"),
  readdir: unavailable("fs.promises.readdir"),
  stat: unavailable("fs.promises.stat"),
};

// path (pure string helpers are cheap to provide correctly)
export const sep = "/";
export const delimiter = ":";
export function join(...parts: string[]): string {
  return parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/");
}
export function resolve(...parts: string[]): string {
  const joined = join(...parts);
  return joined.startsWith("/") ? joined : `/${joined}`;
}
export function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}
export function basename(path: string, ext?: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base;
}
export function extname(path: string): string {
  const base = basename(path);
  const index = base.lastIndexOf(".");
  return index <= 0 ? "" : base.slice(index);
}
export function isAbsolute(path: string): boolean {
  return path.startsWith("/");
}
export function normalize(path: string): string {
  return join(path);
}

// os
export const platform = (): string => "browser";
export const arch = (): string => "wasm";
export const homedir = (): string => "/";
export const tmpdir = (): string => "/tmp";
export const hostname = (): string => "browser";
export const networkInterfaces = (): Record<string, never[]> => ({});
export const cpus = (): never[] => [];
export const EOL = "\n";

const empty = {
  createSocket,
  createServer,
  createConnection,
  connect,
  Socket,
  Server,
  readFileSync,
  writeFileSync,
  readFile,
  writeFile,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  createReadStream,
  createWriteStream,
  promises,
  sep,
  delimiter,
  join,
  resolve,
  dirname,
  basename,
  extname,
  isAbsolute,
  normalize,
  platform,
  arch,
  homedir,
  tmpdir,
  hostname,
  networkInterfaces,
  cpus,
  EOL,
};

export default empty;
