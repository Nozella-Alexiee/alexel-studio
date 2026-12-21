import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Renderer Alexel Studio. Di Electron produksi dilayani lewat protokol app://alexel
// (lihat electron/main.ts); saat dev lewat http://localhost:1420.
export default defineConfig(() => ({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/dist-electron/**", "**/release/**", "**/electron/**"] },
  },
  build: {
    target: "chrome130",
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/") || id.includes("node_modules/scheduler/")) {
            return "vendor-react";
          }
          if (
            id.includes("node_modules/@codemirror/state/") ||
            id.includes("node_modules/@codemirror/view/") ||
            id.includes("node_modules/@codemirror/language/") ||
            id.includes("node_modules/@codemirror/commands/") ||
            id.includes("node_modules/@codemirror/search/") ||
            id.includes("node_modules/@codemirror/autocomplete/") ||
            id.includes("node_modules/@codemirror/lint/") ||
            id.includes("node_modules/@lezer/common/") ||
            id.includes("node_modules/@lezer/highlight/")
          ) {
            return "vendor-codemirror";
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
