# Total Audit Report: Monaco Editor & Electron (Alexel Studio Pro `v0.3.0-beta.1`)

Date: 2026-12-29 · Branch: `pro`

## 1. Dependency & Binary Version Audit

| Package | Before (`main` v5.6.2) | After (`pro` v0.3.0-beta.1) | Audit Status |
|---|---|---|---|
| `electron` | `44.12.1` | `45.8.2` | Upgraded, `allowScripts` aligned, `Electron.app/Contents/MacOS/Electron` verified |
| `monaco-editor` | N/A (CodeMirror 6) | `0.58.0` | Installed & isolated (`editor.worker` only; built-in language workers disabled) |
| `dompurify` | `3.5.1` (top-level) | `3.5.2` (override + Vite alias) | Patched HIGH `GHSA-hrxw-jjj6-2g2j` & MODERATE `GHSA-qm7q-q8h9-jg8q` |
| `happy-dom` | `20.0.11` | `21.0.4` | Cleared HIGH advisory (`<=21.0.3`) |
| `node-pty` N-API | `1.1.0` | `1.1.0` | All 4 prebuilds (`win32-x64/arm64`, `darwin-x64/arm64`) verified passing |
| `@codemirror/*` & `@lezer/*` | 29 packages | **0 packages (removed)** | Phase 3 complete: zero remaining imports or references across `src/`, `electron/`, `vite.config.ts`, and `package.json` |

## 2. Electron Hardening & Pro Isolation Findings (E1–E5)

- **E1 — `app://` Privileged Scheme (`corsEnabled` + `stream`)**: Added `corsEnabled: true` and `stream: true` in [electron/main.ts](file:///Users/mac/Project-Alex/alexel-studio/electron/main.ts) so packaged builds cleanly allow Monaco `codicon.ttf` `@font-face` CORS loads, ESM worker sub-imports, and WASM streaming (`onig.wasm`).
- **E2 — Strict 404 on Missing Static Assets**: Updated `serveApp()` so missing files with extensions (`.js`, `.mjs`, `.css`, `.ttf`, `.wasm`, `.map`) return `404 text/plain` with `X-Content-Type-Options: nosniff` instead of `200 index.html`.
- **E3 — `alexel-pro://` Deep-Link Isolation**: Registered `alexel-pro` as the OS default protocol client without overwriting stable `Alexel Studio`, and accepted both `alexel-pro://` and `alexel://` across `routeAlexelUri`, `open-url`, `second-instance`, CLI launch args, and [mcpOAuth.ts](file:///Users/mac/Project-Alex/alexel-studio/electron/agents/mcpOAuth.ts).
- **E4 — Separate Identity & One-Time Carry-Over**: Configured `dev.alexel.studio.pro` / `Alexel Studio Pro` / `Alexel-Studio-Pro-*` artifacts in [package.json](file:///Users/mac/Project-Alex/alexel-studio/package.json), window/menu titles in `electron/main.ts`, and one-time read-only carry-over from stable `Alexel Studio` `userData` in [electron/store.ts](file:///Users/mac/Project-Alex/alexel-studio/electron/store.ts).
- **E5 — Cross-Channel Auto-Updater Protection**: Added `releaseChannel()` and `stripChannelTag()` in [electron/update.ts](file:///Users/mac/Project-Alex/alexel-studio/electron/update.ts) and [electron/updater.ts](file:///Users/mac/Project-Alex/alexel-studio/electron/updater.ts). Because `5.6.2 > 0.3.0-beta.1` in SemVer, Pro strictly filters for `pro-v*` tags and ignores stable `v5.x` releases.

## 3. Monaco Security & Reliability Hardening (M1–M6)

- **M1 — Worker Isolation**: [monacoSetup.ts](file:///Users/mac/Project-Alex/alexel-studio/src/editor/monacoSetup.ts) uses Monaco `0.58.0`'s strict package export `monaco-editor/editor/editor.worker.js?worker`, bundles only `editor.worker`, and disables built-in TS/JS/JSON/CSS/HTML workers and diagnostics on both `0.58.0` top-level (`monaco.typescript/json/css/html`) and legacy `monaco.languages.*` namespaces so they never throw `Missing requestHandler or method: getSyntacticDiagnostics` or conflict with Alexel Studio's real LSP servers.
- **M2 — Zero-Trust Link Opener**: Registered `monaco.editor.registerLinkOpener` permitting only `http:` and `https:` via `openExternal()`, explicitly blocking `javascript:`, `file:`, `data:`, `command:`, and any unknown scheme.
- **M3 — Strict Hex Theme Bridge**: [monacoTheme.ts](file:///Users/mac/Project-Alex/alexel-studio/src/editor/monacoTheme.ts) normalizes `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()` (comma and CSS Color 4 space/slash syntax), and `color-mix()` via 1x1 canvas fallback before calling `monaco.editor.defineTheme()`.
- **M4 — LF Offset Invariant & Duplicate URI Safety**: [documents.ts](file:///Users/mac/Project-Alex/alexel-studio/src/editor/documents.ts) disposes stale models occupying the same URI before `createModel`, enforces `EndOfLineSequence.LF` internally, and re-applies CRLF only on disk save.
- **M5 — Zero-Leak Disposal**: Content change listeners and `ITextModel` instances are tracked in `WeakMap`s and explicitly detached (`setModel(null)`) and disposed on `closeDocument` and `renameDocument`.
- **M6 — Dual-Layer DOMPurify `3.4.17` Remediation**: Added `"dompurify": "^3.5.2"` + `"overrides": { "dompurify": "^3.5.2" }` in `package.json` AND a Vite `resolveId` override plugin in [vite.config.ts](file:///Users/mac/Project-Alex/alexel-studio/vite.config.ts) replacing Monaco's vendored `esm/vs/base/browser/dompurify/dompurify.js` (v3.4.17) with patched `dompurify/dist/purify.es.mjs` (`3.5.2`).
- **M7 — Unused Language Worker Bundle Trim (~9.3 MB Saved)**: Added `monacoStubUnusedWorkers()` in [vite.config.ts](file:///Users/mac/Project-Alex/alexel-studio/vite.config.ts) to stub `workerManager.js` for built-in `ts`/`css`/`html`/`json` language features while preserving syntax tokenizers. Only `editor.worker` is emitted in `dist/assets/`.
- **M8 — Production Vulnerability Audit (`npm audit --omit=dev`)**: **0 production vulnerabilities**. Remaining advisories (`tar`, `minimatch`, `semver`) are dev-only transitive dependencies of `electron-builder` (not bundled in the app runtime).
