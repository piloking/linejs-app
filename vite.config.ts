import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";

// linejs is consumed from the sibling checkout (read-only). Browser shims for
// Node builtins live in src/backend/linejs/shims/.
const linejsRoot = fileURLToPath(new URL("../linejs/packages/linejs", import.meta.url));
const linejsTypes = fileURLToPath(new URL("../linejs/packages/types", import.meta.url));

export default defineConfig({
  plugins: [preact()],
  resolve: {
    alias: [
      { find: /^@evex-dev\/linejs$/, replacement: `${linejsRoot}/client/mod.ts` },
      { find: /^@evex-dev\/linejs\/base$/, replacement: `${linejsRoot}/base/mod.ts` },
      { find: /^@evex-dev\/linejs\/service$/, replacement: `${linejsRoot}/base/service/mod.ts` },
      { find: /^@evex-dev\/linejs\/storage$/, replacement: `${linejsRoot}/base/storage/mod.ts` },
      { find: /^@evex-dev\/linejs\/thrift$/, replacement: `${linejsRoot}/base/thrift/mod.ts` },
      { find: /^@evex-dev\/linejs-types$/, replacement: `${linejsTypes}/line_types.ts` },
      { find: /^@evex-dev\/linejs-types\/thrift$/, replacement: `${linejsTypes}/thrift.ts` },
      // File path, not "buffer": vite externalizes the bare builtin name
      // before the alias result is re-resolved.
      { find: /^node:buffer$/, replacement: fileURLToPath(new URL("./node_modules/buffer/index.js", import.meta.url)) },
      { find: /^node:crypto$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-crypto.ts", import.meta.url)) },
      { find: /^node:events$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-events.ts", import.meta.url)) },
      { find: /^node:util$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-util.ts", import.meta.url)) },
      { find: /^node:stream$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-stream.ts", import.meta.url)) },
      { find: /^node:dgram$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^node:net$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^node:tls$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^node:fs$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^node:path$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^node:os$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^undici$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/undici.ts", import.meta.url)) },
      { find: /^opusscript$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      // Bare (non-node:) builtin specifiers used by linejs' CJS dependencies
      // (thrift: util/events, node-bignumber + tweetnacl: crypto).
      { find: /^buffer$/, replacement: fileURLToPath(new URL("./node_modules/buffer/index.js", import.meta.url)) },
      { find: /^crypto$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-crypto.ts", import.meta.url)) },
      { find: /^events$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-events.ts", import.meta.url)) },
      { find: /^util$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-util.ts", import.meta.url)) },
      { find: /^stream$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-stream.ts", import.meta.url)) },
      { find: /^fs$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^path$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^os$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^net$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^tls$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
      { find: /^dgram$/, replacement: fileURLToPath(new URL("./src/backend/linejs/shims/node-empty.ts", import.meta.url)) },
    ],
  },
  define: { "process.env": "{}", global: "globalThis" },
  build: { target: "es2022", chunkSizeWarningLimit: 4096 },
});
