import { defineConfig } from "vite";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const iconSizes = [16, 32, 64];
const manifest = {
  manifest_version: 3,
  name: "Shim — Userscript Manager",
  version: "0.9.1",
  description: "A modular userscript manager for Firefox.",
  icons: {
    16: "assets/shim_icon_16.png",
    32: "assets/shim_icon_32.png",
    64: "assets/shim_icon_64.png"
  },
  browser_specific_settings: {
    gecko: { id: "shim-userscript-manager@haloha277.dev", strict_min_version: "136.0" },
    gecko_android: { strict_min_version: "138.0" }
  },
  content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'; connect-src http: https:" },
  permissions: ["storage", "tabs", "notifications", "webNavigation"],
  optional_permissions: ["userScripts", "downloads", "clipboardWrite"],
  optional_host_permissions: ["<all_urls>"],
  background: { scripts: ["background.js"] },
  action: {
    default_title: "Shim",
    default_popup: "popup.html",
    default_icon: {
      16: "assets/shim_icon_16.png",
      32: "assets/shim_icon_32.png",
      64: "assets/shim_icon_64.png"
    }
  },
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
      for (const size of iconSizes) {
        const fileName = `assets/shim_icon_${size}.png`;
        this.emitFile({ type: "asset", fileName, source: readFileSync(resolve(root, fileName)) });
      }
    }
  }]
});
