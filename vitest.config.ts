import { defineConfig } from "vitest/config";
import preact from "@preact/preset-vite";
import { fileURLToPath } from "node:url";

// Tests run in Node against the same vendored browser-standard linejs.
const linejsRoot = fileURLToPath(new URL("./vendor/linejs/base", import.meta.url));
const linejsTypes = fileURLToPath(new URL("./vendor/linejs/types", import.meta.url));
export default defineConfig({
  plugins: [preact()],
  resolve: { alias: [
    { find: /^@evex-dev\/linejs$/, replacement: `${linejsRoot}/mod.ts` },
    { find: /^@evex-dev\/linejs\/base$/, replacement: `${linejsRoot}/mod.ts` },
    { find: /^@evex-dev\/linejs\/service$/, replacement: `${linejsRoot}/service/mod.ts` },
    { find: /^@evex-dev\/linejs\/storage$/, replacement: `${linejsRoot}/storage/mod.ts` },
    { find: /^@evex-dev\/linejs\/thrift$/, replacement: `${linejsRoot}/thrift/mod.ts` },
    { find: /^@evex-dev\/linejs-types$/, replacement: `${linejsTypes}/line_types.ts` },
    { find: /^@evex-dev\/linejs-types\/thrift$/, replacement: `${linejsTypes}/thrift.ts` },
  ]},
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx", "src/**/*.test.ts"] },
});
