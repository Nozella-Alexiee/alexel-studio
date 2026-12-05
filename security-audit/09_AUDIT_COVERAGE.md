# 09 — Audit Coverage & Limitations

## 1. Audited Components & Completed Agents

| Agent / Phase | Domain | Files & Subsystems Inspected | Status |
|---|---|---|---|
| **Orchestrator (Phase 0–1, 3)** | Discovery, Architecture, Lockfile, Secret Scan, Tests | `package.json`, `package-lock.json` (636 pkgs), full `electron/` & `src/` tree, git history, `tsc`, `eslint`, `vitest` (`512/522` pass, 10 skipped) | Complete |
| **Agent 01** | Electron Core Security | `main.ts`, `preload.ts`, `browser.ts`, `browserPreload.ts`, `preview.ts`, `exthost/webviews.ts`, `index.html`, `BinaryViews.tsx`, `Previews.tsx` | Complete |
| **Agent 02** | IPC & Privilege Boundaries | `commands.ts` (all 184 IPC commands), `preload.ts`, `ide.ts`, `src/ide/ide.ts`, `projects.ts`, `exthost/` RPC, `store.ts` | Complete |
| **Agent 03** | Frontend & Renderer Security | `src/lib/markdown.ts`, `ExtensionDetail.tsx`, `NotebookView.tsx`, `ChatItems.tsx`, `Previews.tsx`, `BinaryViews.tsx`, `exthost/webview.ts`, `exthost/features.ts`, `db/`, `http/`, `site/index.html` | Complete |
| **Agent 04** | System Access & Execution | `fsOps.ts`, `util.ts`, `search.ts`, `history.ts`, `checkpoints.ts`, `git.ts`, `agents/worktree.ts`, `remote.ts`, `docker.ts`, `jupyter.ts`, `dap.ts`, `lsp.ts`, `managedServers.ts`, `extensions.ts`, `extractor.ts`, `db/*`, `pty.ts`, `runner.ts`, `system.ts` | Complete |
| **Agent 05** | AI Integration, Network & Privacy | `claude.ts`, `agents/{index,byok,codex,antigravity,acp,fim,mcp,install}.ts`, `secrets.ts`, `http.ts`, `store.ts`, `db/detect.ts` | Complete |
| **Agent 06** | Dependency, Build & Release | `package.json`, `package-lock.json`, `.github/workflows/*`, `scripts/*`, `updater.ts`, `update.ts`, `updateFeed.ts`, `netlify.toml`, `release/mac-arm64/Alexel Studio.app` (`codesign`, `@electron/fuses`) | Complete |
| **Independent Reviewer (Phase 4)** | Adversarial Verification | Verified all 15 finding groups directly against source; calibrated severities (`FE-01` downgraded Critical→High under prod CSP); confirmed 0 false positives | Complete |

## 2. Unavailable Checks & Coverage Limitations

1. **Live Online Vulnerability Advisory Lookup**: `npm audit` against `registry.npmjs.org` was not executed during the offline audit phase; exact locked versions are documented in `06_DEPENDENCY_AUDIT.md` for CI execution.
2. **Windows & Linux Runtime Dynamic Execution**: Audit host is macOS Apple Silicon (`arm64`). Windows-only (`cmdQuote`, `mirrorPath`, NSIS) and Linux-only (`AppImage`, `/tmp` multi-user) behaviors were validated via static source inspection and unit tests rather than live Windows/Linux VM runs.
3. **External Infrastructure Not Owned in Repo**: Netlify DNS/subdomain ownership (`alexel-stdio.netlify.app`), GitHub branch protection rules, and external Open VSX/npm/GitHub CDN configurations lie outside repository visibility.
4. **Skipped Integration Tests**: `electron/db/integration.test.ts` (6 tests) and 4 environment-dependent tests in Vitest are skipped locally when external DB containers/CLIs are absent.
