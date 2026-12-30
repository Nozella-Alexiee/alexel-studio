# Alexel Studio Pro — Development Blueprint & Graduation Plan

**Date**: 2026-12-30  
**Repository**: `Nozella-Alexiee/alexel-studio` (`/Users/mac/Project-Alex/alexel-studio`)  
**Active Branch**: `pro` (`v0.3.0-beta.1`, Monaco Editor `0.58.0`, Electron `45.8.2`)  
**Stable Baseline**: `main` at `b8e4463` (`v5.6.2`, CodeMirror 6)  
**Companion Docs**:
- [AUDIT_MONACO_ELECTRON_v0.3.0.md](./AUDIT_MONACO_ELECTRON_v0.3.0.md)
- [ROADMAP_PRO_v0.3.0.md](./ROADMAP_PRO_v0.3.0.md)

---

## 1. Strategic Vision

**Alexel Studio Pro** is the isolated beta testbed for replacing CodeMirror 6 with **Monaco Editor**.

- **Beta Phase (Now)**: Ship & dogfood `Alexel Studio Pro` side-by-side with stable `Alexel Studio` (`v5.6.2`) using separate bundle ID, protocol, `userData`, and auto-updater channel (`pro-v*`).
- **Graduation Phase (Target `v6.0.0`)**: Once daily-driver QA proves Monaco stability, merge `pro` into `main` so **Alexel Studio itself becomes 100% Monaco** — one codebase, one editor engine, zero double maintenance.

---

## 2. Isolation & Identity Config

| Setting | Stable (`main`) | Pro Beta (`pro`) |
|---|---|---|
| Version | `5.6.2` | `0.3.0-beta.1` |
| `releaseChannel` | `stable` | `pro` |
| `appId` | `dev.alexel.studio` | `dev.alexel.studio.pro` |
| `productName` | `Alexel Studio` | `Alexel Studio Pro` |
| URL Protocol | `alexel://` | `alexel-pro://` *(also handles `alexel://`)* |
| Auto-Updater Tags | `v*` | `pro-v*` *(rejects `v5.x` to prevent SemVer cross-update)* |
| macOS App Path | `/Applications/Alexel Studio.app` | `/Applications/Alexel Studio Pro.app` |
| Installer Artifact | `Alexel-Studio-mac-arm64.dmg` | `release/Alexel-Studio-Pro-mac-arm64.dmg` (`125 MB`) |
| `userData` | Standard `Alexel Studio` | Separate Pro dir + one-time carry-over (`electron/store.ts`) |

**Local macOS Install Status (Verified 2026-12-30)**:
- Installed side-by-side at `/Applications/Alexel Studio Pro.app` (`299 MB`, Apple Silicon `arm64`).
- Pinned in macOS Dock right next to `/Applications/Alexel Studio.app`.
- Signed with `Apple Development: christiannozella@gmail.com` (`notarize: false`).
- `codesign --verify --deep --strict`: valid on disk / satisfies Designated Requirement.
- Electron Fuses verified on installed binary: `RunAsNode: DISABLE`, `EnableCookieEncryption: ENABLE`, `EnableNodeOptionsEnvironmentVariable: DISABLE`, `EnableNodeCliInspectArguments: DISABLE`, `OnlyLoadAppFromAsar: ENABLE`.

---

## 3. Completed Architecture (`v0.3.0-beta.1`)

### Phase 1 — Core Monaco Foundation & Total Audit
- Upgraded `electron` `44.12.1` → **`45.8.2`**, `happy-dom` `20.0.11` → **`21.0.4`**, installed **`monaco-editor@0.58.0`**.
- Hardened `electron/main.ts` (`app://` `corsEnabled` + `stream`, strict `404 nosniff` for missing static assets, `alexel-pro://` deep-link routing + `mcpOAuth.ts`), `electron/store.ts`, `electron/update.ts`, and `electron/updater.ts`.
- Dual-layer DOMPurify **`3.5.2`** remediation (`package.json` override + Vite `monacoDompurifyOverride` plugin replacing Monaco's vendored `3.4.17`).
- Built `src/editor/monacoSetup.ts` (editor-only worker, built-in language workers disabled on both top-level `monaco.*` and legacy `monaco.languages.*`, Zero-Trust `registerLinkOpener` permitting `http`/`https` only), `src/editor/monacoTheme.ts` (dynamic 8-design hex bridge), and `src/editor/monacoLanguages.ts`.
- Rewrote `src/editor/documents.ts` around shared `ITextModel` (LF internal invariant, stale URI disposal, zero-leak disposal, per-group `ICodeEditorViewState`, headless Node fallback) and `src/editor/CodeEditor.tsx`.

### Phase 2 — LSP Bridge, Diff Editor & Gutters
- Built custom JSON-RPC 2.0 LSP bridge (`src/editor/monacoLsp.ts`) over Electron IPC — intentionally bypassing `monaco.lsp.MonacoLspClient` (hardcoded `rootUri: null` and forced URI lowercasing). Supports case-sensitive URIs, real `rootUri`, `initializationOptions`, `workspace/didChangeConfiguration`, `lspShim`, `registerEditorOpener` cross-file jumps, and all 12 Monaco language providers (including lazy `codeAction/resolve` and `codeLens/resolve`).
- Shared `mountMonacoDiff` (`src/editor/monacoDiff.ts`, ephemeral non-`file://` models) powering `CodeDiffView.tsx`, `IdeDiff.tsx`, and `compare.tsx`.
- Gutters & decorations (`src/editor/monacoDecorations.ts`): Git diff gutter + clickable hunk menu (Stage/Revert/Compare), inline Git blame, test runner `▶` glyph margin (with breakpoint toggle fallback), and inline merge conflict highlighting + clickable CodeLens (`Accept Current | Accept Incoming | Accept Both`).

### Phase 3 — ExtHost Parity, Secondary Editors & Full CM6 Removal
- Extension Host parity (`src/exthost/features.ts`, `src/exthost/editorExtras.ts`): completion, hover (`isTrusted: false`), diagnostics → Monaco markers, CSS-sanitized host decorations (`sanitizeCssValue` + `<style>` + `createDecorationsCollection`), CodeLens, inlay hints, document highlight, `http`/`https`-only links, folding, color, and inline completions.
- TextMate & snippets: `src/extensions/textmate.ts` (`vscode-textmate` + `onig.wasm` → Monaco `TokensProvider` + `LanguageConfiguration`), `src/extensions/registry.ts` + `src/editor/snippets.ts` (`SnippetEntry` + `registerMonacoSnippets`).
- Secondary editors & HTTP CodeLens: `src/db/MiniEditor.tsx`, `src/db/sqlText.ts`, `src/db/SqlBar.tsx`, `src/db/DbTab.tsx`, `src/notebook/NotebookView.tsx`, `src/http/lens.ts`, and `src/http/HttpBar.tsx`.
- Pure Live Share `applyChangesToContent` in `src/collab/liveShareClient.ts` (zero `@codemirror/state`).
- Stripped CM6 from active utility modules (`snapshot`, `mergeConflict`, `blame`, `testGutter`, `typeHierarchy`, `lsp`, `codeActions`, `semanticTokens`, `localSymbols`), deleted 23 dead CM6 files, removed `vendor-codemirror` chunk from `vite.config.ts`, and uninstalled all **29 `@codemirror/*` & `@lezer/*` packages** (58 packages total removed).

### Final Polish Pass
- **Emmet**: `src/editor/monacoEmmet.ts` (HTML/XML/SVG, CSS/SCSS/SASS/LESS, strict JSX/TSX, respects `settings.emmet`).
- **Color Swatches**: `defaultColorDecorators: "always" | "never"` in `src/editor/documents.ts`.
- **Offline Strict-JSON Validation**: `src/editor/monacoJsonLint.ts` (`langId === "json"` only; never flags `jsonc`).
- **Unused Worker Trim (~9.3 MB saved)**: `monacoStubUnusedWorkers()` in `vite.config.ts` stubs `ts`/`css`/`html`/`json` worker managers while preserving syntax tokenizers. Only `editor.worker` (`333 KB`) is emitted.
- **Branding & Hygiene**: Updated `index.html`, `src/panels/Dashboard.tsx`, `src/lib/mock.ts`, and cleaned stale `CodeMirror` comments.

---

## 4. Verified Baseline & Benchmarks

### Automated Verification Gates (All Green)
| Gate | Verified Result |
|---|---|
| `grep -rn "@codemirror\|@lezer" src electron vite.config.ts package.json` | **0 matches (`ZERO_CM6_REFS: OK`)** |
| `npm run typecheck` | **Exit 0** (0 errors) |
| `npm run lint` | **Exit 0** (0 errors, 0 warnings) |
| `npm run build` | **Exit 0** (`vendor-monaco` 4.56 MB / 1.16 MB gzip) |
| Emitted workers in `dist/assets/*.worker*.js` | **Only `editor.worker-9yALF1G_.js` (`333K`)** |
| `DOMPurify 3.4.17` in `dist/assets` | **Absent (`OK`)** |
| `npm test` (full 100-file suite) | **99 passed \| 1 skipped \| 0 failed** (`627 passed \| 10 skipped \| 0 failed`) |
| `npm audit --omit=dev` | **0 production vulnerabilities** |
| `alexel-studio-regression-auditor` | **0 issues** across all 7 checks |
| `exthost-compat-prober` | **0 `hardBlocked`** across all 10 installed VS Code extensions |

### Real macOS Benchmarks (Measured 2026-12-30 on Apple Silicon `arm64`)
| Metric | Alexel Studio Pro (`v0.3.0-beta.1`) | Alexel Studio (`v5.6.2`) | VS Code |
|---|---:|---:|---:|
| Disk Size (`.app`) | **299 MB** | 307 MB | **872 MB** *(~2.9x larger)* |
| Live Idle RAM (RSS) | **394.2 MB** *(16 procs)* | *not running* | **893.3 MB** *(11 procs, ~2.3x larger)* |
| Live Idle CPU | **0.0%** | — | **2.5%** |
| Core Code Size | `dist/` **11 MB** + `dist-electron/` **840 KB** (`main.cjs` 577 KB, `exthost.cjs` 183 KB) | — | Includes **98 built-in extensions** |

*Benchmark note: live RSS also depends on open workspace size and active extensions. Installing/activating identical heavy extensions (Claude Code, Cline, ChatGPT, Python LSP) will raise RAM accordingly, though Alexel Studio's baseline engine remains substantially leaner.*

**Why Alexel Studio is leaner than VS Code**:
1. Zero 98 built-in extensions loaded at startup (core Git, Search, DB, HTTP, Docker, Debug, Terminal, MCP Hub are integrated directly).
2. Unused Monaco language workers (`ts`/`css`/`html`/`json`) are stripped at build time; LSP servers spawn on-demand per opened file language.
3. Lightweight React + Zustand UI; document buffers live strictly inside Monaco `ITextModel` (typing never triggers global React re-renders).
4. `telemetry.telemetryLevel: "off"` + `powerMode` / `isSaver()` (relaxes file watcher polling `300ms` → `1500ms`, disables smooth scrolling/minimap).

---

## 5. Remote SSH & Server Architecture (2 Layers)

Alexel Studio ships **two** remote layers:

1. **Remote SSH Lite (`electron/remote.ts`)**:
   - Zero footprint on target server (uses system OpenSSH + POSIX shell + `ControlMaster=auto` `15m`).
   - Powers file browse, open/edit/upload (with mtime conflict checks), rename, delete, SSH terminal, and port forwarding (`-L`).
   - Uses **`BatchMode=yes`** deliberately: prevents hanging backend stdin on password prompts and refuses to silently accept unknown/changed host keys (anti-MITM).
2. **True Remote Server Daemon v4 (`electron/remoteServer.ts` + `electron/remoteDaemonSource.ts`)**:
   - Zero-dependency Node.js daemon (`v4.0.0`) bootstrapped over stdio (NDJSON JSON-RPC 2.0) across **SSH, WSL (`wsl.exe`), and Docker (`docker exec`)**.
   - Runs FS, file watching, LSP, DAP, Extension Host, and AI Agent channels natively on the target host (requires `node` on the remote target, no 150 MB `.vscode-server` tarball).

**Quick SSH Test References**:
- **Local isolated test (full read/write + POSIX + port forward)**: Docker/Colima container (`lscr.io/linuxserver/openssh-server`) on `dev@127.0.0.1:2222`.
- **Public read-only handshake test (Terminal only)**: `ssh demo@test.rebex.net` (password: `password`) or `ssh -p 2222 demo@demo.wftpserver.com` (password: `demo`).
- **Host key prompt error**: Normal `BatchMode=yes` protection; open the SSH terminal button on the host row once to verify & accept the fingerprint (`yes`), or remove stale keys with `ssh-keygen -R <host>`.

---

## 6. Product Tradeoffs Summary

### Alexel Studio Pro vs Alexel Studio (CM6 `v5.6.2`)
- **Pro wins**: VS Code-grade Monaco core, cleaner custom LSP bridge, newer Electron `45.8.2` + DOMPurify `3.5.2`, 29 fewer editor packages, 8 MB smaller `.app`, zero custom-CM6 maintenance burden.
- **Stable wins**: Battle-tested commit on `main`, slightly lighter raw JS editor chunk for minimal machines, inline "Resolve with AI" hook present in CM6 merge conflict widget.

### Alexel Studio Pro vs VS Code
- **Pro wins**: ~2.9x smaller on disk, ~2.3x lower idle RAM, built-in DB/ER/HTTP/Docker/Live Share/MCP Hub, telemetry off, capability-sandboxed Extension Host, Zero-Trust security defaults.
- **VS Code wins**: 100% Microsoft Marketplace compatibility (incl. extensions relying on private VS Code APIs/`worker_threads`/`vm`), full `.vscode-server` Remote-SSH with interactive password prompts & Dev Containers, official signed/notarized builds, massive community maturity.

---

## 7. Next Development Backlog

### P0 — Immediate (Before Expanding Beta)
- [ ] **Commit branch `pro` cleanly** (split logically: Core/Audit → LSP/Diff/Gutters → ExtHost/Zero-CM6 → Polish/Tests/Docs). Leave untracked `.serena/`, `docs/alexel-studio-flashback.mp4`, `docs/ig-*`, `site/mockup/` untouched.
- [ ] **Live Daily-Driver QA Checklist**:
  - [ ] Large files (5k–20k lines): scroll, search, folding, minimap, RAM usage.
  - [ ] Split-group tabs: open/edit/rename/close while LSP is attached.
  - [ ] Real Extension Host smoke tests (`Anthropic.claude-code`, `openai.chatgpt`, `saoudrizwan.claude-dev`, `dbaeumer.vscode-eslint`, `ms-python.python`, `ms-vscode.powershell`).
  - [ ] Secondary editors: DB `MiniEditor` + schema completion, Notebook `.ipynb` code/markdown cells, `.http` CodeLens (`Send` / `cURL`), diff viewers (`IdeDiff`, `CodeDiffView`, `compare`).
  - [ ] Keyboard & IME: dead keys, multi-cursor, `Mod+.`, `F2`, `F12`, `Alt+F12`, `Mod+Enter` in SQL/HTTP/Notebook.
  - [ ] Live Share sync between two sessions.

### P1 — High-Value Pro Upgrades
- [ ] **Interactive SSH Askpass / Host Key Trust Modal**: Add `SSH_ASKPASS` / modal prompt so password-based SSH hosts and first-time host key verification work directly from the Remote SSH sidebar without opening a separate terminal first.
- [ ] **Inline "Resolve with AI" Merge Conflict CodeLens**: Wire AI conflict resolution action alongside `Accept Current | Accept Incoming | Accept Both` in `src/editor/monacoDecorations.ts`.
- [ ] **True Remote Server UX Polish**: Make switching between Lite (`remote.ts`) and Daemon v4 (`remoteServer.ts`) explicit and smooth in `RemotePanel.tsx`, with clear Node.js availability diagnostics.
- [ ] **Cross-Platform Packaging & Notarization**: Verify Windows (`nsis`) & Linux (`AppImage`/`deb`/`rpm`) builds for `pro-v*`, add macOS notarization when shipping publicly, and verify `pro-v*` auto-updater feed end-to-end.
- [ ] **Optional `devDependencies` Cleanup**: Track `electron-builder` upgrades to resolve remaining dev-only `tar`/`minimatch`/`semver` advisories.

### P2 — Graduation Plan (`pro` → `main`, Target **`v6.0.0`**)
1. Freeze stable CM6 release on `main`: create tag `v5.6.2-legacy` (and optional branch `legacy-cm6`).
2. Merge `pro` into `main` as **`v6.0.0`** (major bump protects SemVer auto-updater for existing users).
3. Revert Pro-only identity overrides in the graduation commit:
   - `package.json`: `version` → `6.0.0`, `releaseChannel` → `stable`, `appId` → `dev.alexel.studio`, `productName` → `Alexel Studio`, `protocols` → `alexel`, `artifactName` → `Alexel-Studio-*`, `executableName` → `alexel-studio`.
   - `index.html` & `src/panels/Dashboard.tsx`: title/heading back to `Alexel Studio`.
   - `electron/store.ts`: remove Pro-from-Stable one-time `userData` carry-over migration.
   - `electron/main.ts` / `electron/update.ts`: verify default `stable` channel targets `v6.*` tags cleanly.
4. Re-run **all** verification gates + live smoke tests on macOS, Windows, and Linux before tagging `v6.0.0`.

---

## 8. Non-Negotiable Engineering Invariants

- **Zero CodeMirror**: `grep -rn "@codemirror\|@lezer" src electron vite.config.ts package.json` must remain **0 matches**.
- **Single Monaco Worker**: Only `editor.worker` may be emitted in `dist/assets/`.
- **DOMPurify Patch**: Never allow Monaco's vendored `DOMPurify 3.4.17` back into `dist/assets/`.
- **Zero-Trust Editor Surfaces**: Link opener permits `http:`/`https:` only; hover & Extension Host Markdown stay `isTrusted: false`; Extension Host CSS passes `sanitizeCssValue`.
- **LF Internal Invariant**: `ITextModel` runs `EndOfLineSequence.LF` internally; CRLF is restored only on save.
- **No `!important` Regression**: Keep `src/styles/components.css` passing `src/test/betaAuditFixes.test.ts`.
- **Safety**: Never touch `.env`, secrets, private keys, or unrelated untracked workspace files.
