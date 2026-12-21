// Konfigurasi ESLint (flat config). Jalankan: npm run lint
import { defineConfig } from "eslint/config";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default defineConfig([
  // Hasil build, rilis, berkas pihak ketiga, dan situs statis tidak diperiksa.
  { ignores: ["dist/", "dist-electron/", "release/", "release-local/", "vendor/", "site/", "build/", "public/", "node_modules/"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      // `catch {}` dipakai untuk pemeriksaan best-effort (mis. mencari biner agen di beberapa lokasi).
      "no-empty": ["error", { allowEmptyCatch: true }],
      // Parameter berawalan "_" sengaja tidak dipakai (stub API ekstensi yang wajib punya signature lengkap).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
    },
  },
  {
    // Renderer: React di Chromium.
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    // Main process, preload, extension host, dan skrip build: Node.
    files: ["electron/**/*.ts", "scripts/**/*.{js,mjs,cjs}", "tests/**/*.{js,mjs,cjs,ts}", "*.{js,mjs,cjs,ts}"],
    languageOptions: { globals: globals.node },
  },
]);
