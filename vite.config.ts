import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";

// linejs is the browser-standard build vendored under vendor/linejs/
// (piloking/linejs browser-standard branch, pinned in VENDOR.json;
// refresh with scripts/vendor-linejs.mjs). It needs no Node shims:
// thrift and crypto are in-house, Buffer/node:* are gone from base/.
const linejsRoot = fileURLToPath(new URL("./vendor/linejs/base", import.meta.url));
const linejsTypes = fileURLToPath(new URL("./vendor/linejs/types", import.meta.url));

export default defineConfig({
  plugins: [preact()],
  resolve: {
    alias: [
      { find: /^@evex-dev\/linejs\/base$/, replacement: `${linejsRoot}/mod.ts` },
      { find: /^@evex-dev\/linejs\/service$/, replacement: `${linejsRoot}/service/mod.ts` },
      { find: /^@evex-dev\/linejs\/storage$/, replacement: `${linejsRoot}/storage/mod.ts` },
      { find: /^@evex-dev\/linejs\/thrift$/, replacement: `${linejsRoot}/thrift/mod.ts` },
      { find: /^@evex-dev\/linejs-types$/, replacement: `${linejsTypes}/line_types.ts` },
      { find: /^@evex-dev\/linejs-types\/thrift$/, replacement: `${linejsTypes}/thrift.ts` },
    ],
  },
  build: { target: "es2022", chunkSizeWarningLimit: 4096 },
});
