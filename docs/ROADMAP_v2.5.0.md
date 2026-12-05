# Alexel Studio v2.5.0 — Master Blueprint & Phased Execution Plan

**Baseline**: `v2.1.0` + Full Security Hardening (`ALEXEL-01`–`26`, 0 prod CVEs, 525 passing tests)  
**Official Website**: `https://alexel-studio.netlify.app/` (Netlify via `netlify.toml`)  
**Primary Built-in Agents**: Claude Code, Codex, Antigravity (`agy`), BYOK (Gemini CLI moved to Custom ACP preset)

---

## Locked Product Decisions (from Design Review)

1. **All 4 Strategic Pillars** are in scope for `v2.5.0`, delivered in **4 strict, testable phases** so each phase ships with 0 TypeScript errors, 0 ESLint errors, and 100% passing Vitest suites.
2. **Agent Roster Simplification**: Focus the primary agent switcher on **Claude Code**, **Codex**, **Antigravity**, and **BYOK**; move **Gemini CLI** to the Custom ACP preset list so existing users retain compatibility without cluttering the primary UI.
3. **Zero-Telemetry / Zero-Proxy Principle Preserved**:
   - `@codebase` indexing runs **100% locally** (AST/symbol + BM25/FTS, no mandatory cloud vector DB).
   - GitHub PR & Issues integration uses local `gh` CLI (no central OAuth proxy).
   - Settings & Skills Sync uses encrypted user-owned Git repo / GitHub Gist.
4. **Canonical Website URL**: Unify all references (`README.md`, `README.id.md`, `site/`, release workflow notes, and GitHub About metadata) to `https://alexel-studio.netlify.app/` (removing the broken `alexel-studio.vercel.app` 404 link and the `alexel-stdio.netlify.app` typo).

---

## Phase 1 — Release Infra, Security UX, Performance & Website Fix

**Goal**: Close all remaining architecture/release polish items, fix broken public links & CI status, and establish the Trust/Performance foundation for Phases 2–4.

### 1.1 Website, Docs & CI Stabilization
- Fix broken website links in `README.md`, `README.id.md`, and `site/index.html` → `https://alexel-studio.netlify.app/`.
- Refresh `site/` feature highlights and version badges for `v2.5.0`.
- Investigate & resolve the failing CI check (`×`) on `main` (`55fe872`).
- Wire `scripts/sign-release.mjs` into `.github/workflows/release.yml` (conditional on `secrets.ALEXEL_UPDATE_PRIVATE_KEY` being set) so signed `latest*.yml.sig` files publish automatically once the owner adds the key.

### 1.2 Interactive Security & Trust Center UI
- Build a dedicated **Security & Trust Center** modal/settings view (`src/panels/SecurityCenter.tsx`) backed by main-process IPC:
  - Manage `trustedFolders` (add/revoke workspace trust).
  - Manage `trustedExts` (grant/revoke code-running & agent-binary extension trust).
  - Inspect & toggle MCP server scopes (`global` vs `project`) and permission audit log.
  - Display updater signature status (SHA-512 + Ed25519 key status) & OS keychain persistence state.

### 1.3 Startup & Renderer Bundle Performance
- Resolve the Vite `INEFFECTIVE_DYNAMIC_IMPORT` warnings across `src/App.tsx`, `src/app/actions.ts`, `src/app/commands.ts`, `src/claude/claude.ts`, `src/editor/documents.ts`, and `src/app/run.ts` to properly split heavy panels (Database, Notebook, Docker, Debugger, Extensions, Browser) into true lazy chunks.
- Defer non-critical startup scans (`projects`, `lsp_status`, `ext_updates`) until after first paint.

### 1.4 Electron Fuses & `utilityProcess` Worker Migration (`ALEXEL-19` Architecture)
- Migrate internal Node-hosted workers (`electron/exthost/manager.ts`, `electron/lsp.ts`, `electron/dap.ts`, `electron/agents/acp.ts`, `electron/extractor.ts`) from `ELECTRON_RUN_AS_NODE=1` to `Electron.utilityProcess.fork()`.
- Add `@electron/fuses` `afterPack` hook disabling `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments`, and enabling `OnlyLoadAppFromAsar` / `EnableEmbeddedAsarIntegrityValidation` (while keeping ad-hoc unsigned builds working when no OS signing cert is present).

**Phase 1 Exit Gate**: `npm run typecheck && npm run lint && npm test && npm run build` pass cleanly; zero `INEFFECTIVE_DYNAMIC_IMPORT` warnings; zero broken website links.

---

## Phase 2 — AI Agent Power-Up & Multi-Agent Orchestration

**Goal**: Make Alexel Studio's multi-agent experience best-in-class while staying local-first and trust-gated.

### 2.1 Agent Roster Cleanup (Deprecate Gemini CLI from Primary Tabs)
- Update `src/agents/registry.ts` and agent tabs so primary UI shows **Claude Code**, **Codex**, **Antigravity**, and **BYOK**.
- Keep Gemini CLI accessible under **Custom ACP** preset in Settings.

### 2.2 Custom Skills & Slash Commands (`.alexel/skills/` & `.alexel/commands/`)
- Add main-process loader (`electron/agents/skills.ts`) with `isTrustedWorkspace()` + `isRealPathWithin()` symlink safety (reusing `electron/util.ts`).
- Discover global (`<userData>/skills/`, `<userData>/commands/`) and trusted workspace (`.alexel/skills/*/SKILL.md`, `.alexel/commands/*.md`) definitions.
- Surface custom `/commands` and skills directly in Composer `/` autocomplete (`src/claude/Composer.tsx`) with argument substitution and preview before send.

### 2.3 Local `@codebase` Context Index (AST/Symbol + BM25)
- Build an incremental local index (`electron/codebaseIndex.ts`) using existing `walkFiles` + ripgrep + lightweight regex/Tree-sitter-free symbol extraction (functions, classes, exports, headings, imports) + BM25 ranking.
- Wire `@codebase` mention in `src/claude/mentions.ts` (respecting `.gitignore` and `isSensitiveFilePath()` so `.env`/keys are NEVER indexed).

### 2.4 Persistent Project Memory (`.alexel/memory/`)
- Structured local Markdown/JSON memory store (`electron/agents/memory.ts`) for architecture decisions, conventions, and user preferences per repo (trust-gated, human-editable UI panel in AI Settings, never auto-loads symlinks or secrets).

### 2.5 Parallel Agent Arena (Multi-Worktree Orchestrator)
- Extend `electron/agents/worktree.ts` with a multi-run orchestrator (`electron/agents/arena.ts`) that launches 2–3 selected agents (e.g., Claude + Codex + Antigravity) on the same prompt in isolated Git Worktrees.
- Add **Arena Diff Compare View** (`src/panels/AgentArena.tsx`): live streaming side-by-side progress, file diff comparison across winners, 1-click merge winner + automatic cleanup of losing worktrees.

### 2.6 Background Autonomous Tasks & Queue
- Add a per-workspace task queue (`electron/agents/queue.ts`) allowing users to enqueue follow-up agent prompts with automatic per-task checkpointing, pause/cancel controls, and OS/toast completion notifications.

**Phase 2 Exit Gate**: Unit + integration tests for skills loader (including untrusted/symlink rejection), BM25 `@codebase` index (confirming `.env` exclusion), memory store, arena worktree lifecycle, and task queue.

---

## Phase 3 — Developer Core & IDE Depth

**Goal**: Close every high-impact gap in `README.md` Known Limitations without introducing cloud dependencies.

### 3.1 Built-in Test Runner UI & `@test-fail` Context
- Auto-detect test frameworks (`vitest`, `jest`, `pytest`, `go test`, `cargo test`) in `electron/testRunner.ts`.
- Add CodeMirror gutter Play/Debug decorations (`src/editor/testGutter.ts`) + **Test Explorer Panel** (`src/panels/TestPanel.tsx`) showing pass/fail/duration tree and failure stack traces.
- Wire `@test-fail` mention in `src/claude/mentions.ts` for 1-click "Fix failing test with AI".

### 3.2 GitHub PR & Issues Panel (via Local `gh` CLI)
- Add `electron/github.ts` wrapping local `gh` CLI (`gh pr list/view/diff/create`, `gh issue list/view`) with strict argument validation (`--`, no shell interpolation, `isTrustedWorkspace` check).
- Add **GitHub Panel** (`src/panels/GitHubPanel.tsx`) + `@pr` and `@issue` prompt mentions.

### 3.3 Remote SSH v3 (Remote Search & Remote Git)
- Extend `electron/remote.ts` (reusing existing POSIX `ControlMaster` & `sq()` quoting):
  - Remote search (`rg --json` with `grep -rn` fallback over SSH).
  - Remote Git status, diff, and branch inspection (`git -c core.fsmonitor=false ...` over SSH).

### 3.4 Advanced Git & Code Review
- Multi-file PR/Branch Diff Review mode (`src/panels/ReviewMode.tsx`) with file checklist and hunk-level navigation.
- Interactive Rebase visual helper (reorder/squash/reword/drop) backed by safe `GIT_SEQUENCE_EDITOR` script in `electron/git.ts`.
- Commit Graph search & filter (by author, branch, path, message).

### 3.5 Encrypted Git / GitHub Gist Settings & Skills Sync
- Add `electron/sync.ts` supporting export/import and push/pull of `settings.json`, `profiles.json`, global keybindings, and global skills to a user-owned private Git repo or GitHub Gist (via `gh gist`), with optional AES-256-GCM passphrase encryption and strict exclusion of plaintext secrets/API keys.

**Phase 3 Exit Gate**: Tests for test runner parsers, `gh` command builders, Remote SSH search/git parsers, Git rebase sequence generator, and sync redaction (ensuring secrets are never synced).

---

## Phase 4 — Ecosystem, Extensibility & Final Release Verification

**Goal**: Elevate extensibility, container/WSL workflows, and ship a rock-solid `v2.5.0`.

### 4.1 Curated One-Click MCP Gallery & Skill Pack Manager
- Built-in curated MCP server catalog (`src/agents/mcpGallery.ts` — Filesystem, GitHub, Postgres, Playwright, Context7, Fetch, etc.) with guided form UI, env secret binding via OS keychain (`secrets.ts`), and trust confirmation.
- Local & GitHub Skill Pack installer (`electron/agents/skillPacks.ts`) with manifest preview and SHA/path validation before extracting into `<userData>/skills/` or `.alexel/skills/`.

### 4.2 VS Code Extension Host API v2
- Expand `electron/exthost/` (`api-window.ts`, `api-languages.ts`, `api-workspace.ts`) to implement:
  - `window.registerTreeDataProvider` / `createTreeView`
  - `languages.registerCodeLensProvider` & `registerInlayHintsProvider`
  - `window.registerFileDecorationProvider`
  - `tasks.registerTaskProvider`

### 4.3 Open VSX Granular Extension Capability Permissions
- Extend `isTrustedExtension` in `electron/util.ts` and `electron/exthost/manager.ts` to support per-extension capability grants (`filesystem`, `network`, `terminal`, `env`) editable from the Phase 1 Security & Trust Center.

### 4.4 Devcontainer Lite & WSL Workspace Support
- **WSL (Windows)**: Detect installed WSL distros (`wsl.exe -l -q`), open `\\wsl$\...` or bridged workspaces, and route PTY terminal & build commands through `wsl.exe -d <distro>`.
- **Devcontainer Lite**: Parse `.devcontainer/devcontainer.json` and leverage existing `electron/docker.ts` to start/attach containers and open container-scoped PTY shells (`docker exec -it`).

### 4.5 Final v2.5.0 Release Checklist
- Full security regression review on every new Phase 1–4 IPC channel, file path, and subprocess invocation.
- Update `package.json` version → `2.5.0`, update `README.md`, `README.id.md`, `site/index.html`, and release notes with `https://alexel-studio.netlify.app/`.
- Run full verification gate: `npm audit --omit=dev`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, plus cross-platform CI green check.
