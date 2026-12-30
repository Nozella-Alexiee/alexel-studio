import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// Override Monaco 0.58.0's vendored DOMPurify 3.4.17 (GHSA-hrxw-jjj6-2g2j) with patched top-level dompurify.
const monacoDompurifyOverride = (): Plugin => ({
  name: "monaco-dompurify-override",
  enforce: "pre",
  resolveId(source) {
    if (source.endsWith("/dompurify/dompurify.js") || source === "monaco-editor/esm/vs/base/browser/dompurify/dompurify.js") {
      return path.resolve(import.meta.dirname, "node_modules/dompurify/dist/purify.es.mjs");
    }
    return null;
  },
});

// Stub unused built-in Monaco language worker managers (ts/css/html/json) so Vite omits ~9.3 MB
// of dead worker bundles while keeping syntax tokenizers intact and real LSP handling intelligence.
const DISABLED_WORKER_VIRTUAL_ID = "\0alexel-monaco-disabled-worker";
const monacoStubUnusedWorkers = (): Plugin => ({
  name: "monaco-stub-unused-workers",
  enforce: "pre",
  resolveId(source, importer) {
    const normImporter = importer?.replace(/\\/g, "/") ?? "";
    const normSource = source.replace(/\\/g, "/");
    if (
      (normImporter.includes("node_modules/monaco-editor/esm/vs/languages/features/") &&
        (normSource === "./workerManager.js" || normSource.endsWith("/workerManager.js"))) ||
      /monaco-editor\/esm\/vs\/languages\/features\/(typescript|css|html|json)\/workerManager\.js$/.test(normSource)
    ) {
      return DISABLED_WORKER_VIRTUAL_ID;
    }
    return null;
  },
  load(id) {
    if (id === DISABLED_WORKER_VIRTUAL_ID) {
      return 'export class WorkerManager { dispose() {} getLanguageServiceWorker() { return Promise.reject(new Error("Built-in Monaco language worker disabled")); } }';
    }
    return null;
  },
});

// Renderer Alexel Studio. Di Electron produksi dilayani lewat protokol app://alexel
// (lihat electron/main.ts); saat dev lewat http://localhost:1420.
export default defineConfig(() => ({
  plugins: [monacoDompurifyOverride(), monacoStubUnusedWorkers(), react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/dist-electron/**", "**/release/**", "**/electron/**"] },
  },
  build: {
    target: "chrome130",
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/monaco-editor/")) {
            return "vendor-monaco";
          }
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/") || id.includes("node_modules/scheduler/")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/marked/") || id.includes("node_modules/dompurify/")) {
            return "vendor-markdown";
          }
        },
      },
    },
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}", "electron/**/*.test.ts"],
    // Hilangkan ExperimentalWarning: localStorage pada Node 25/26 saat menjalankan worker Node.
    execArgv: ["--no-experimental-webstorage"],
    // Tes yang menjalankan PowerShell/proses nyata di runner CI Windows kadang >5 dtk saat beban tinggi.
    testTimeout: 30_000,
  },
}));
