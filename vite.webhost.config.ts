import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config";

// Single-file IIFE bundle for the web extension host page
// (site/host.html loads it; served from GitHub Pages next to
// lineextweb.js). Fixed file name: external pages embed host.html,
// which references this bundle by name.
export default mergeConfig(base, defineConfig({
  // No public/ copy: host.html + the single bundle are all that
  // build-pages ships (ja/en locale packs are bundled in the JS).
  publicDir: false,
  build: {
    outDir: "dist-webhost",
    lib: {
      entry: "src/web-host-entry.tsx",
      formats: ["iife"],
      name: "LineWebHost",
      fileName: () => "linejs-web-host.js",
    },
    cssCodeSplit: false,
  },
}));
