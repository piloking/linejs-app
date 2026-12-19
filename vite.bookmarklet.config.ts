import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config";

// Single-file IIFE bundle for bookmarklet injection (versioned file name).
export default mergeConfig(base, defineConfig({
  build: {
    outDir: "dist-bookmarklet",
    lib: { entry: "src/bookmarklet-entry.ts", formats: ["iife"], name: "LinePreact", fileName: () => "linejs-app-0.1.0.js" },
    cssCodeSplit: false,
  },
}));
