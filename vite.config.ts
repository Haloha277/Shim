import { defineConfig } from "vite";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const manifest = {
  manifest_version: 3,
  name: "Shim — Userscript Manager",
  version: "0.9.1",
  description: "A modular userscript manager for Firefox.",
  icons: { 64: "assets/shim_icon_64.png" },
  browser_specific_settings: { gecko: { id: "shim-userscript-manager@haloha277.dev", strict_min_version: "136.0" } },
  permissions: ["storage", "tabs", "notifications"],
  optional_permissions: ["userScripts", "downloads"],
  optional_host_permissions: ["<all_urls>"],
  background: { scripts: ["background.js"] },
  action: { default_title: "Shim", default_popup: "popup.html", default_icon: "assets/shim_icon_64.png" },
  options_ui: { page: "options.html", open_in_tab: true }
};

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        background: resolve(root, "src/background/index.ts"),
        content: resolve(root, "src/content/index.ts"),
        popup: resolve(root, "src/ui/popup.html"),
        options: resolve(root, "src/ui/options.html")
      },
      output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js", assetFileNames: "assets/[name]-[hash][extname]" }
    }
  },
  plugins: [{
    name: "emit-firefox-manifest",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(manifest, null, 2) });
      this.emitFile({ type: "asset", fileName: "assets/shim_icon_64.png", source: readFileSync(resolve(root, "assets/shim_icon_64.png")) });
    }
  }]
});