import { defineConfig } from "vitest/config";
import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";

// Tests run in Node: do NOT apply the browser node:* shims from vite.config.ts.
const linejsRoot = fileURLToPath(new URL("../linejs/packages/linejs", import.meta.url));
const linejsTypes = fileURLToPath(new URL("../linejs/packages/types", import.meta.url));
export default defineConfig({
  plugins: [preact()],
  resolve: { alias: [
    { find: /^@evex-dev\/linejs$/, replacement: `${linejsRoot}/client/mod.ts` },
    { find: /^@evex-dev\/linejs\/base$/, replacement: `${linejsRoot}/base/mod.ts` },
    { find: /^@evex-dev\/linejs\/service$/, replacement: `${linejsRoot}/base/service/mod.ts` },
    { find: /^@evex-dev\/linejs\/storage$/, replacement: `${linejsRoot}/base/storage/mod.ts` },
    { find: /^@evex-dev\/linejs\/thrift$/, replacement: `${linejsRoot}/base/thrift/mod.ts` },
    { find: /^@evex-dev\/linejs-types$/, replacement: `${linejsTypes}/line_types.ts` },
    { find: /^@evex-dev\/linejs-types\/thrift$/, replacement: `${linejsTypes}/thrift.ts` },
  ]},
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "src/**/*.test.ts"] },
});
