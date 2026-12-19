// Must be imported before any linejs module: the thrift package (and parts
// of linejs' dependency tree) reference the bare global `Buffer`, which
// browsers do not provide. ESM evaluates imports in order, so index.ts
// imports this module first.

import { Buffer } from "buffer";

const globalScope = globalThis as { Buffer?: typeof Buffer };
if (!globalScope.Buffer) {
  globalScope.Buffer = Buffer;
}

export { Buffer };
