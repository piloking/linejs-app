import { readFileSync } from "node:fs";
import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config";

const version = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

// Single-file IIFE bundle for bookmarklet injection (versioned file name,
// served from GitHub Pages: https://piloking.github.io/linejs-app/).
export default mergeConfig(base, defineConfig({
  build: {
    outDir: "dist-bookmarklet",
    lib: { entry: "src/bookmarklet-entry.ts", formats: ["iife"], name: "LinePreact", fileName: () => `linejs-app-${version}.js` },
    cssCodeSplit: false,
  },
}));
