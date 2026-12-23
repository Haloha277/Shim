import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL(".", import.meta.url)));
const manifest = {
  manifest_version: 3,
  name: "Shim Android Lifecycle E2E",
  version: "1.0.0",
  browser_specific_settings: {
    gecko: { id: "shim-android-lifecycle-e2e@haloha277.dev", strict_min_version: "138.0" },
    gecko_android: { strict_min_version: "138.0" }
  },
  content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'; connect-src http: https:" },
  permissions: ["tabs", "webNavigation", "storage"],
  host_permissions: ["<all_urls>"],
  optional_permissions: ["userScripts", "clipboardWrite"],
  optional_host_permissions: ["<all_urls>"],
  background: { scripts: ["background.js"] },
  action: { default_title: "Shim Android E2E", default_popup: "tests/e2e/android/popup.html" }
};

export default defineConfig({
  build: {
    outDir: "android-e2e-dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        background: resolve(root, "tests/e2e/android/background.ts"),
        popup: resolve(root, "tests/e2e/android/popup.html"),
        results: resolve(root, "tests/e2e/android/results.html")
      },
      output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js", assetFileNames: "assets/[name]-[hash][extname]" }
    }
  },
  plugins: [{
    name: "emit-android-e2e-manifest",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(manifest, null, 2) });
    }
  }]
});
