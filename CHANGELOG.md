# Changelog

## 5.7.2 — 2026-12-30

GitHub API connectivity resilience (NAT64/IPv6 bypass) and Extension Host auth bridge sync:

- **IPv4-First DNS Ordering (`main.ts` & `exthost/host.ts`)**: Set `dns.setDefaultResultOrder("ipv4first")` in both Electron main process and Extension Host so GitHub API, Device Flow, Open VSX, and VS Code extensions (including `GitHub.vscode-github-actions`) prefer direct IPv4 over flaky NAT64/DNS64 IPv6 routes that trigger `ECONNRESET` / `Broken pipe`.
- **Transient Retry on Idempotent GitHub API Calls (`electron/github.ts`)**: Added up to 2 automatic retries (250ms/500ms backoff) on `GET`/`HEAD` requests hit by transient socket errors (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`, `EAI_AGAIN`, `UND_ERR_SOCKET`).
- **Extension Host Auth Bridge Fallback & Live Session Sync (`electron/exthost/manager.ts`, `host.ts`, `commands.ts`)**: Added `gh auth token --hostname github.com` fallback in `handleMainAuthGetSession` (strictly after capability + consent checks) when `github:token` is absent from OS Keychain, and broadcast `auth/sessionsChanged` to running Extension Hosts on login/logout.

## 5.7.1 — 2026-12-30

Post-Monaco `0.58.0` stabilization, GitHub login resilience, LSP/Extension Host parity, and backend security hardening:

- **Monaco Runtime, Highlighting & Diff Lifecycle**:
  - Scoped global `.main` and `.right` CSS rules away from Monaco's `.suggest-widget` rows and restored `.monaco-editor .codicon` font-family so autocomplete icons and labels render cleanly across light and dark themes (zero `!important`).
  - Restored JSON/JSONC synchronous main-thread tokenization (`modeConfiguration.tokens: true` with `json.worker` kept disabled) and registered a built-in Monarch highlighter for `.http`/`.rest` files.
  - Enabled `fixedOverflowWidgets: true` on `MiniEditor` and main editor options so Database SQL console autocomplete extends past split dividers without clipping.
  - Fixed `DiffEditorWidget` refcount leak (`"no diff result available"`) by explicitly creating and owning `IDiffEditorViewModel`, calling `setModel(null)` -> `viewModel.dispose()` -> `diffEditor.dispose()` -> synchronous model disposal, adding TSX/JSX fallback highlighting, and adding a **Unified / Side-by-Side** toggle in `CompareModal`.
- **GitHub Login Resilience (All 4 Layers)**:
  - Made browser-preview `mockGhAuth` stateful so login, repos, and logout persist consistently.
  - Wrapped OS Keychain `safeStorage.encryptString()` / round-trip `decryptString()` in `electron/secrets.ts` with safe session-memory fallback for ad-hoc macOS rebuilds whose CDHash changes.
  - Auto-answered `gh auth login --web` re-auth prompts, auto-copied device codes to clipboard, passed `childEnv()` to `gh` CLI calls, added transient network/5xx retry and `+500ms` polling buffer in Device Flow.
  - Shared `ghDeviceCode`/`ghWebLoginBusy` in global store so closing Settings or switching tabs preserves active codes, and allowed PAT submission to cancel an in-flight browser login cleanly.
- **LSP, Extension Host Bridge & `.cm-*` Cleanup**:
  - Replaced remaining `.cm-editor`/`.cm-tooltip`/`.cm-content` selectors across `exthost/commands.ts`, `NotebookView.tsx`, `BrowserTab.tsx`, `ReviewMode.tsx`, `Tour.tsx`, and `database-client.css`.
  - Added semantic tokens legend translation with delta preservation, accurate `codeAction/resolve` session routing, local `alexel.lsp.command` handling, `onRefresh` emitters (without `300`-char `lspShim` truncation), normalized doc paths, focus-safe `editAction()`, LSP-first Go to Definition, and idempotent local hover fallback.
- **Backend & Extension Host Security Hardening**:
  - Gated `Object.assign(wrappedReq, rawReq)` behind `hasFullUnrestrictedCaps(...)`, propagated workspace `isTrusted` into `api-workspace.ts` (replacing hardcoded `true`), removed fail-open `hasDiskSettings` fallbacks in `exthost/manager.ts`, and gated `ui/applyEdit` (blocking `/.git/(hooks|config)`), `ui/runTask`, `ui/terminalCreate`, and `ui/startDebugging`.
  - Expanded SQL write/risk detection in `electron/db/risk.ts` to flag `REPLACE INTO`, `COPY ... FROM/TO [PROGRAM]`, and `CALL`/`EXEC`/`EXECUTE`.
  - Updated hardcoded MCP version/user-agent strings to `5.7.1`.

## 5.6.2 — 2026-12-28

Deep multi-round adversarial audit and hardening across Extension Host, webview CSP parsing, Electron backend/IPC/services, IDE UI/UX, and website:

- **Extension Host, Sandbox & Webview Runtime**:
  - Assigned collision-proof `__alexel_sb_*` wrapper names via `tagSandboxWrapper` and normalized `SANDBOX_FILE_PATH` + `selfFilePath` checks in `resolveCallerExt()`, eliminating minified 1–2 letter wrapper name collisions in bundled `dist-electron/exthost.cjs`.
  - Scoped `createRequire` strictly to extension directories, tracked owned child PIDs (`extChildPids`) for `hardenedProcessKill`, preserved trailing callbacks on 3-arg and 4-arg `execFile` `ELECTRON_RUN_AS_NODE` rewrites (`rewriteExecArgs`) and wrapped `util.promisify.custom`, added `"wasi"` to full-cap exemptions, and exported `DebugConfigurationProviderTriggerKind` plus `vscode.tests.testResults` (fixing `ms-python.python` `updateTestResultMap` crash).
  - Preserved `Uri.parse()` raw query/fragment delimiters, guarded configuration lookups/inspects against `__proto__`/`constructor`/`prototype` traversal and flat polluted keys (`hasProtoSegment`), and fixed `retainContextWhenHidden` tab retention plus `ExtViews` slot layout and resolver ref guards.
  - Replaced regex `<meta>` CSP inspection with a strict fail-closed HTML5 `<head>`-only tokenizer (`parseMetaTags`, `metaAllowsUnsafeEval`) enforcing exact case-sensitive named entities, bogus comment handling, raw-text & foreign-content fail-closed rules, unclosed tag discard, ASCII-only whitespace/lowercasing (no `/i` `U+017F` folding), and CSP3 `script-src`/`default-src` comma-policy intersection.
  - Verified live against 10 installed extensions: 9/10 activated (`Anthropic.claude-code`, `saoudrizwan.claude-dev`, `openai.chatgpt`, `dbaeumer.vscode-eslint`, `PKief.material-icon-theme`, `ms-python.python`, `ms-vscode.powershell`, `GitHub.vscode-github-actions`, `sst-dev.opencode`) and 6/6 webviews resolved cleanly.
- **Electron Backend, IPC & Services**:
  - Preserved machine-local trust lists during `applySyncBundle`, enforced `requireSha256` on extension installs, scoped MCP Keychain secrets separately for global vs project configs, fixed SQLite/MySQL/Mongo/Postgres driver edge cases, and tightened SQL write detection (`AS into` / `SELECT into` vs `SELECT * INTO`).
  - Added `GH.withGitAuthEnv` around remote git ops, fixed `gitInteractiveRebase` temp dir retention, hardened DAP/Jupyter/TestRunner cancellation and buffer caps, passed command args to WSL/Docker exec, and wired `mcp_builtin_start`.
- **IDE Frontend & Website (`site/`)**:
  - Fixed lazy `codeAction/resolve`, `Overlays` Escape propagation, SettingsView sync hydration & Reset confirmation, theme accent/contrast tokens across all 8 designs, `EditorGroups` split drag scaling, remote SSH search opens, `BrowserTab` overlay clipping, and mobile lightbox/hash/keyboard UX on `site/`.
  - Passed full typecheck, ESLint, 95/96 Vitest suites (644 passed), static regression/UI surface auditors, and live desktop/mobile browser QA.

## 5.6.1 — 2026-12-27

Total backend, Extension Host, IDE UI/CSS, and website audit remediation:

- **Extension Host & Official AI Extensions (Claude Code / Cline / Codex)**:
  - Fixed `TypeError` Proxy invariant crash on locked `Module.createRequire` by replacing the direct `Module` Proxy with a callable shadow target (`wrapModuleBuiltin`).
  - Generalized full-capability trusted extension exemptions (`hasFullUnrestrictedCaps`) to allow `vm`, `worker_threads`, `diagnostics_channel`, `v8`, and `sqlite` ONLY for full-cap non-allowlisted trusted extensions while keeping restricted/allowlisted extensions strictly blocked.
  - Added `workspace.registerFileSystemProvider` integration into `workspace.fs.*`, `openTextDocument`, and `vscode.diff`, reactive `webviewView.webview.options` updates (`localResourceRoots`), `TabInputTextDiff`, stale `sharedEditors` refresh, ESM activation fallback, and real `ext.failError` propagation instead of misleading `"Tampilan ... belum terdaftar"` messages.
  - Retained resolved sidebar `<WebviewFrame>` iframes across tab switches and fixed `evalWhen` with a recursive-descent parser supporting parentheses and numeric comparisons.
- **IDE Menus, Surfaces, Modals & Contrast**:
  - Restored `.cz-pop`/`.overflow-tabs-pop`, `.chat-diff*`, `.link-btn`, `select.input.select`, opaque `select.input option`, and surviving `.ag-*` styles in `src/styles/components/ecosystem-mcp.css` (fixing transparent menus/cards after the v5.6.0 cleanup).
  - Portaled sidebar-mounted modals (`EcosystemHub`, `ConnectionDialog`, `InteractiveRebaseModal`) to `document.body` so Aurora Glass `backdrop-filter` no longer traps them inside the 248px sidebar.
  - Fixed `.cm-content` editor context menu targeting, menu/command/TERMINAL_SAFE parity, `AuroraShell` default tab state, `SettingsView`/StatusBar responsiveness, WCAG contrast tokens, and removed stale v5.5 copy from source and `src/i18n/en.ts`.
- **Backend, IPC & Security Hardening**:
  - Added `devcontainer` + `workdir` and optional WSL `distro` support in `electron/pty.ts`, plus synchronous POSIX `SIGTERM`/`SIGKILL` shutdown cleanup in `killAllPtys()`.
  - Made `assertScopedPath` fail-closed when no folders are open, re-validated SSE `postUrl` in `electron/agents/mcp.ts`, gated `fallbackCwd` with Workspace Trust, deduplicated `builtinMcp` startup, and added `ws://127.0.0.1:* http://127.0.0.1:*` to the `alexelweb://` CSP `connect-src`.
  - Added `exthost_webview_theme` IPC syncing and removed dead `worktree_*` wrappers/mocks.
- **Website (`site/`) Polish**:
  - Replaced all 6 raw `&nearr;` HTML5 entities with Unicode `↗`, made `.navbg` opaque at `scrollY = 0`, added `visibility: hidden` and keyboard isolation to closed `.drop-menu`/`.drawer`, added visible `×` close button + focus trap to `Lightbox`, scoped macOS `xattr -cr` instructions to the macOS tab, deleted orphan `v5-ai.webp`, fixed hash-jump opacity & digit hotkey guards, and corrected docs/ecosystem shortcuts and navigation paths.

## 5.6.0 — 2026-12-27

Major simplification, Extension Host upgrade for official AI extensions, and full website redesign:

- **Removed Built-in Custom AI Agents (~30k LOC slim-down)**: Deleted the custom built-in AI panel (`ClaudePanel`), CLI drivers (Claude Code, Codex, Antigravity, ACP), BYOK chat loop, Ollama FIM ghost-text autocomplete, `Cmd+K` inline AI edit, Fix-with-AI helper, AI commit-message generator, SQL/HTTP AI helpers, Arena, Orchestrator, checkpoints, and custom skills/plugins/memory/queue modules. Use official UI extensions from Open VSX / `.vsix` or run any CLI agent inside the native terminal instead.
- **Kept & Decoupled MCP Hub + `~/.claude/ide` Bridge**: Extracted `electron/workspaceDiagnostics.ts` and moved `McpManager` to `src/panels/McpManager.tsx` (`src/lib/mcpIpc.ts`, `src/lib/mcpGallery.ts`). The built-in IDE MCP Server, Live MCP Registry, OAuth 2.1, Tool Playground, and standalone `~/.claude/ide` WebSocket bridge remain available for external CLIs and extensions. Inlined `extractTar` into `electron/dap.ts` so the JS debugger remains independent.
- **Extension Host Upgrades for Official AI Extensions**:
  - Un-hid `anthropic.claude-code` and `openai.chatgpt` in `ExtContainerTabs.tsx` and removed the 6 native-AI-panel `ALTERNATIVES` redirects from `electron/extCompat.ts` (including Copilot, Continue, and Cline).
  - Implemented built-in `vscode.diff` command in both host (`electron/exthost/api.ts`, resolving open documents, `TextDocumentContentProvider` virtual URIs, and capability-checked `file:` URIs) and renderer (`src/exthost/handlers.ts` → `CompareModal`).
  - Wired `pty_pid` IPC and live `host/terminalsChanged` sync exposing `window.terminals`, `window.activeTerminal`, `onDidOpenTerminal`, `onDidCloseTerminal`, `onDidChangeActiveTerminal`, and deferred `terminal.processId`.
- **Cleaner Right Sidebar Default**: Narrowed `RightView` to `"extviews" | "git"` and collapsed the right sidebar by default across all 8 designs, with a crisp empty-state CTA to install extensions from Open VSX or `.vsix`. Legacy persisted `"claude"` layouts migrate cleanly to `"extviews"`.
- **Website Redesign (`site/`)**: Ported the Geist Obsidian Precision Instrument redesign with self-hosted `Geist` & `Geist Mono`, zero-seam unified-SDF backlit `AX` WebGL hero (auto-pauses past hero, DPR 1.0), zero `backdrop-filter` / `filter: blur` / Lenis, interactive 3-Way Git Merge & Open VSX/MCP workbench, and updated author credit (`Built by Alexander`).

## 5.5.1

Release bump packaging the full Alexel Studio rebrand, AI Agent sign-out & lightbulb quick-fix improvements, security/backend hardening, and CodeMirror 6 Beyond-Monaco upgrades:

- **AI Agent Sign Out & Quick Fix UX**: Fixed `agent_logout` across desktop CLI (`["auth", "logout"]` / `["logout"]` with `fallbackTerminal` fallback), renderer state cleanup (`warmed`, `modelsByAgent`, `byok` `profileId`, optimistic `loggedIn: false`), and browser preview mock (`demoLoggedIn`). Ensured clicking `💡` on a single AI fix action shows Quick Pick instead of jumping directly into the AI consent modal.
- **Full Rebrand & Pre-Release Security Hardening**: Aligned custom schemes (`app://alexel`, `alexelext://`, `alexelweb://`, `alexelpreview://`), `CFBundleURLTypes` (`alexel://`), Live Share origin checks, Extension Host sandbox hardening, PTY cleanup, and updated website download links pointing to `releases/latest`.
- **CodeMirror 6 Beyond-Monaco Parity**: Includes AST-aware sticky scroll, virtual-scroll minimap, multi-location Peek Definition, atomic Linked Editing, non-jitter lightbulb gutter, Type Hierarchy, User Snippet Manager, Screen Reader Mode, AST Smart Selection, and column rulers.

## 5.1.0

Major stabilization, full Alexel Studio rebrand, security hardening, and CodeMirror 6 parity & Beyond-Monaco upgrade:

- **Full Internal Rebrand (`Alexel Studio`)**: Migrated custom schemes (`app://alexel`, `alexelext://`, `alexelweb://`, `alexelpreview://`), preload bridge (`window.alexel`), IPC channels (`alexel:invoke`/`alexel:event`), `alexel-manifest.json`, virtual tab IDs (`alexel:*`), CSS/DnD identifiers, and demo workspace (`/Users/demo/alexel-project`) while keeping backward-compatible data/extension migrations and mascot **Nozi**. Declared `build.protocols` (`alexel://`) for macOS/Linux deep-links.
- **Security & Backend Fixes**: Fixed privileged scheme registration (`alexelpreview`/`alexelext`), fixed critical PTY zombie/orphan process leak on window close/quit/reload (`ptyKillWindow`, `killAllPtys`, `.unref()` timers, `SIGKILL` fallback), hardened Extension Host sandbox (`ChildProcess`, prototype network methods, deeper stack attribution), fixed Live Share origin gate for `app://alexel` (removed `"null"`), hardened `ext_remove` multi-window shutdown and `envCollectionsByWin` cleanup, injected authoritative `parentOrigin` + `frame-ancestors` in extension webviews, hardened updater URL/pubkey checks, and cleared all ESLint errors.
- **CodeMirror 6 Parity & Beyond-Monaco Upgrades**: Fixed >80 KB `occurrences` re-entrancy crash, split-view `moveGroupState` / `setDocIndent` sync, LSP async attach refresh for CodeLens/InlayHints/SemanticTokens, virtual-scroll minimap with draggable slider, AST-aware sticky scroll, multi-location Peek Definition with per-state `Escape`, full multi-cursor parity (`Mod+D`, `Mod+Shift+L`, `Mod+Alt+Up/Down`, configurable modifier), atomic Linked Editing (HTML/JSX/XML/Vue), non-jitter gutter Quick Fix Lightbulb, Type Hierarchy (LSP + local fallback), User Snippet Manager UI, Screen Reader Mode (`aria-live` + `.sr-only`), AST Smart Expand/Shrink Selection, Active Scope Indent Guides, Column Rulers, and local JS/TS hover/definition fallback.

## 5.0.1

Mini patch release focused on critical GitHub authentication, editor `Tab` autocomplete ergonomics, and deep security hardening:

- **GitHub Browser Login (OAuth Device Flow)**: `ghLoginWeb` now calls GitHub's official OAuth Device Flow API (`POST /login/device/code` + RFC 8628 polling) directly with `AbortController` deduplication and OS Keychain storage, keeping hardened `gh` CLI login as fallback. Added loading states in `GitHubPanel` and device-code display in `SettingsView`.
- **Instant `Tab` Autocomplete**: Bound `Tab` to `acceptCompletion` with high precedence in `documents.ts` (ahead of AI ghost-text, Emmet, snippets, and `indentWithTab`) and in `MiniEditor.tsx` so pressing `Tab` immediately accepts active completion suggestions.
- **Deep Security Hardening**: Hardened Live Share host authentication & relay authorization, MCP config/transport validation, BYOK/memory/sync/HTTP/PTY/DB/Redis boundary checks, and Remote Server daemon handling.

## 3.1.0

Comprehensive post-audit hardening, full end-to-end UI wiring for v3.0.0 pillars, and responsive UI/UX polish resolving **207 audit findings** (25 Critical, 77 High, 80 Medium, 25 Low) and **17 live UI/UX issues**:

- **End-to-End v3.0.0 Feature Wiring**:
  - **Orchestrator v2**: Wired all 7 IPC handlers & `orchestrator-event` live updates into `AgentArena` (mode tab + Command Palette) with Worktree Test-Gate verification and guarded merges.
  - **Remote Server v4**: Wired all 9 multiplexed daemon IPC channels (SSH, WSL, Docker, remote RPC, remote LSP & file watcher) directly into `RemotePanel` with proper error/retry handling and cache cleanup.
  - **Full MCP & ExtHost Parity**: Exposed Built-in IDE MCP status, MCP Resources & Prompts browser in `McpManager`; wired all 7 Phase 5 ExtHost RPC channels (`vscode.scm`, `vscode.comments`, `vscode.debug`, `environmentVariableCollection` -> PTY env); and implemented CRDT Live Share document/terminal/presence/review sync.
- **Security, Sandbox & Workspace Trust Hardening**:
  - Closed all 8 Node capability sandbox escape vectors in Extension Host (`process.getBuiltinModule`, ESM hooks, `node:module`, `worker_threads`/`vm`, `fs`, `__alexelVscode`), added `requireCapability` to `vscode.*` APIs, isolated GitHub keychain auth & `safeStorage` per extension, and enforced disk-backed `extCapabilities`/`trustedExts` authority.
  - Hardened BYOK (`auto` mode `Bash` policy, `isSensitiveFilePath` + symlink checks, `redirect: "error"` SSRF protection, fixed `/compact` IPC), Worktree/Git/HTTP/Jupyter/LSP/DAP/Rules Workspace Trust gates, SQL/Mongo/Redis destructive risk detection, CSV formula neutralization, and build-time Ed25519 update key embedding.
- **Data Integrity, Concurrency & Stability**:
  - Added SQLite `PRAGMA busy_timeout` + serialized embeddings (preventing WAL deletion on `SQLITE_BUSY`), transactional `editRow` multi-row rollback, WebSocket `error` & `baseVersion` conflict checks in Live Share, atomic extension install swap, per-document `saveDocument` mutex, `flushPersist()` on quit, `EnvTab` persistent drafts, and `NotebookView` unmount flush + kernel death recovery.
- **Responsive UI/UX, Accessibility & i18n Polish**:
  - Pure `computeFitLayout()` + ephemeral narrow-panel state (no longer destroying desktop sidebar/AI state on resize), auto-hide minimap on narrow panes (`<420px`), `ZenShell`/`AuroraShell` sidebar toggles & visible Settings close button, upgraded `useFocusTrap()` across all modals, WCAG AA contrast fixes across all 8 designs, inline `.demo-ribbon` in `StatusBar`, full EN/ID i18n parity, and curated browser-preview Extensions catalog.

## 3.0.0

Major hybrid local-first + optional cloud architecture release across 6 core pillars:

- **Phase 1 — Modular Core, Unified `@codemirror/merge` Diff Review & Signing Readiness**: Automated i18n parity & stale-agent quality gate (`src/i18n/i18n.test.ts`), modular component CSS & Claude helpers, unified `<CodeDiffView />` (Unified & Side-by-Side) across Review Mode, Agent Arena, and GitHub PR Review with direct `gh_pr_comment` posting, plus `build/entitlements.mac.plist` and conditional macOS/Windows CI signing hooks.
- **Phase 2 — Worker-Isolated AST + Hybrid Codebase Intelligence**: Dedicated `utilityProcess` indexer (`codebaseWorker.cjs`), persistent SQLite FTS5 + AST symbol/call-graph store with live `@parcel/watcher` incremental updates, Hybrid Local (Ollama `nomic-embed-text` / ONNX) & BYOK (OpenAI / Voyage / Gemini) embeddings with automatic BM25+AST fallback, `Cmd+T` Workspace Symbols, and Call Hierarchy tree (`Shift+Alt+H`).
- **Phase 3 — Autonomous Multi-Agent Orchestrator v2 & Full MCP**: Background Git Worktree runs with automated **Test-Gate** verification (`Vitest`, `Jest`, `Pytest`, `Go`, `Cargo`) before proposing merge to main, full MCP protocol support (`tools`, `resources`, `prompts`), and built-in Alexel Studio MCP server (in-process + loopback HTTP JSON-RPC 2.0) exposing live LSP diagnostics, AST call graphs, and test runner output.
- **Phase 4 — True Remote Server Architecture (SSH / WSL / Devcontainer v4)**: Multiplexed remote Node daemon deployed over SSH, `wsl.exe`, or `docker exec` supporting remote FS, file watching (`@parcel/watcher` / `fs.watch`), and concurrent remote LSP, DAP, Extension Host, and AI agent channels.
- **Phase 5 — VS Code Extension Host Parity & True Sandboxing**: Implemented `vscode.authentication` (OS Keychain + GitHub + custom providers), `vscode.scm`, `vscode.comments`, `vscode.debug` providers/breakpoints/sessions, semantic tokens, `context.environmentVariableCollection`, and Node-level module capability sandboxing (`fs`, `fs/promises`, `child_process`, `net`/`http`/`https`/`dns`, `os`) per extension ID.
- **Phase 6 — Real-Time Multiplayer Collaboration (CRDT Live Share)**: Shared editing sessions with multi-cursor presence, follow-mode, shared read/write terminal streams, and collaborative AI diff review over Hybrid WebRTC P2P DataChannel + self-hostable WebSocket signaling relay.

## 2.1.0

Live multi-agent model discovery, model-aware effort validation, and conflict-free CLI arguments across all 6 AI agents.

**Model Discovery & Effort Engine Fixes**

- **Live Auto-Warm for All 6 Agents**: Removed the `claude || byok` restriction across `ClaudePanel`, `claude.ts`, and `electron/agents/index.ts`. **Codex**, **Antigravity (`agy`)**, **Gemini CLI**, and **ACP** now automatically populate their live model lists as soon as you open the panel or switch agents—no longer stuck on `"Default"` until sending a first message. Model catalogs are cached per agent so creating a **New conversation** keeps discovered models intact.
- **Antigravity (`agy`) Grouped Models & Conflict Guard**: `agy models` effort-suffixed entries (`-low`, `-medium`, `-high`, `-xhigh`) are grouped cleanly under their base model (e.g. `Gemini 4 Hydrogen`, `Claude Opus 5.5`) with only genuinely supported effort levels, non-effort models (`Gemini Pro Orchestrator`) hide the Effort control (`supportsEffort: false`), and `agyArgs` normalizes legacy suffixed IDs and strips incompatible/unsupported `--effort` flags (preventing `conflicts with --effort=high`, `--effort is not supported`, and `has no "max" effort` errors).
- **Codex Live Paginated Discovery Without Ghost Threads**: Implemented paginated `model/list` (`nextCursor` loop) and lightweight `codexWarm` without calling `thread/start` (no empty ghost threads created in OpenAI/Codex history), resolved `"Default"` to `isDefault` when computing per-model efforts, and validated `effortFor()` against the selected model's actual capabilities.
- **Refresh Model List, Pagination, Non-Chat Filtering & Settings Sync**:
  - Added a **Refresh model list** button inside the Composer Model picker calling force-refresh (`force: true`).
  - Added pagination for Anthropic `/v1/models` and Gemini `/models`, and filtered non-chat OpenAI models (`embedding`, `whisper`, `tts`, `dall-e`, `moderation`, `sora`, etc.) in `byok.ts`; kept `byokStatus().efforts` consistent (`[]`).
  - Fixed ACP/Gemini resetting back to `"Default"` model/mode, relaxed overly strict `modelChoices` regex so versioned/hyphenated Claude IDs (`claude-sonnet-4-6`) aren't dropped, auto-reconciled incompatible effort to `"Auto"` when changing models or receiving live catalogs (both UI & backend), and synced `SettingsView` default Model & Effort selects to the selected active agent.

## 2.0.0

Complete AI Agent UX & Visual Identity overhaul across all 4 shells, plus download website refresh.

**AI Agent Experience Overhaul**

- **Unified Single `AI` Panel & Extension Tab Deduplication**: Consolidated the right panel into one clean `AI` tab across `StudioShell`, `AuroraShell`, `ZenShell`, and `ControlShell`. Open VSX extensions that already have native drivers (`anthropic.claude-code`, `openai.chatgpt`) are automatically hidden from the top tab bar to eliminate duplicate `CLAUDE | CLAUDE CODE | CODEX` tabs, while remaining accessible via **Native Extension UI** in the AI panel tools menu. Also fixed empty right-panel tab strips and `AuroraShell` activitybar duplication.
- **Per-Agent Vector `AgentIcon` System & Dynamic Accent Theming**: Retired the generic pixel-art crab mascot (`CrabMascot`/`Kepi`) across all 19 UI locations and introduced crisp brand SVG icons with dynamic `--agent-accent` theming for **Claude Code**, **Codex**, **Gemini CLI**, **Antigravity**, **ACP**, and automatic **BYOK sub-providers** (**Ollama**, **LM Studio**, **OpenRouter**, **OpenAI**, **Anthropic**, **Google Gemini**, Custom).
- **Visual Portal `AgentPicker` & Rich Empty/Setup State**: Replaced the flat text agent menu with a viewport-clamped visual portal popover showing per-agent icons, live readiness status (`Ready` / `Sign in required` / `Not installed`), fixed duplicate BYOK entry, and quick footer links. Setup and unauthenticated states now include one-click quick-switch chips to already-ready agents and BYOK/Ollama.
- **Multi-Agent Interactive CLI, Neutral Settings & StatusBar Fix**: Generalized interactive terminal launch (`openAgentInteractive`) to support Claude Code, Codex, Gemini CLI, and Antigravity; neutralized hardcoded `Claude Code` headings/labels in Settings and Command Palette; and fixed StatusBar readiness checks for non-Claude agents.

**Download Website (`site/index.html`)**

- Preserved the original light Nozi theme while updating release content to **v2.0.0**, syncing hero agent pills (`Antigravity`, `BYOK / Ollama`), adding the Fedora/RHEL **`.rpm`** download link, standardizing OS detection badges, adding unsigned build **macOS Gatekeeper (`xattr -cr`) & Windows SmartScreen** instructions, and fixing `og:image` to an absolute URL.

## 1.5.0

Major stability sweep (30+ UI/UX, CSS, editor, and Electron backend bug fixes) plus 6 flagship productivity & AI workflow features.

**New Features**

- **AI Ghost-Text Tab Autocomplete (FIM)**: Real-time inline code completion powered by local Ollama FIM (`/api/generate` with `prompt` + `suffix`), Codestral, OpenAI-compatible/OpenRouter, Gemini, and Anthropic endpoints. Includes smart debounce, LRU caching, instant cancellation, `Tab` (accept all), `Cmd+Right`/`Ctrl+Right` (accept word), `Esc` (dismiss), and a quick toggle in StatusBar & Settings.
- **Visual Browser-to-Agent Loop (`@browser`)**: Built-in Browser tabs now record console warnings/errors and failed network requests (`>= 400`), feature an interactive **Inspect Element for AI** picker, expose `BrowserScreenshot` & `BrowserLogs` tools to BYOK & IDE MCP, and let you type `@browser` in AI chat to attach live viewport screenshots, DOM metadata, and logs.
- **BYOK Pro Engine**: Automatic Anthropic Prompt Caching (`cache_control: ephemeral`), `/compact` slash command & old tool-output pruning, plus built-in `GetDiagnostics` (live LSP/Problems feed), `TodoWrite` (live progress card in `ClaudePanel`), and parallel read-only `Task` sub-agents.
- **Terminal AI (`Cmd+K` & Fix Error with AI)**: Press `Cmd+K` (`Ctrl+K` on Win/Linux) inside any terminal to generate OS/shell-aware commands from natural language (inserted into the prompt without pressing Enter) and click the floating **Fix Error with AI** button whenever a command fails.
- **Responsive UI/UX Overhaul, Prompt Queue & MCP Playground**: Adaptive `<OverflowTabs>` (`More ▾`) popovers for `AuroraShell` and `ZenShell`, narrow-screen AI auto-collapse (`< 960px`), portal-rendered unclipped AI Tools menu, floating **Merge Conflict Navigation Bar** with *Resolve All with AI*, per-tab composer drafts & follow-up **Prompt Queue** while streaming, side-by-side Worktree file diffs, and an **Interactive MCP Tool Playground** inside MCP Manager.
- **Remote SSH v2**: Integrated SSH port forwarding (`-L`) over `ControlMaster` displayed in both Remote SSH and bottom **Ports** panel with 1-click **Open in Browser Tab**, plus portable POSIX permission preservation, IPv6 bracketed hosts, and remote `mtime` conflict detection before overwriting.

**Bug Fixes & Hardening**

- **Frontend Crashes & Workflows**: Fixed `GitPanel` `<GraphCell>` crash after staging/committing, `U` (Untracked) mislabeled as Conflict, `Cmd+K` `RangeError` on empty lines, Docker/API relative path `ENOENT` & idle daemon polling, `EnvTab` `Cmd+S` & dirty close trap, Quick Open virtual `nozel:*` items, `SearchPanel` disk reload after `replaceAll`, live CodeMirror settings reconfiguration (`indentGuides`, `bracketColors`, `colorSwatches`, `stickyScroll`, `gitBlame`, `setDocLanguage`), Explorer root rename/delete keyboard guard, Windows `\` `basename()` handling, and full `mock.ts` parity.
- **CSS, Themes & Multi-Tab AI State**: Fixed dynamic WCAG contrast for custom accents (`--accent-fg`/`--accent-text`), global `.spin` animation, `.settings-top` sticky clipping, narrow-pane Settings/Terminal/BottomPanel layout overflow, popover viewport clamping, BYOK persistence in `sanitizeSettings`, per-tab AI mode/model/draft/permission isolation, `RulesEditor` dirty confirmation, and `McpManager` `cwd` + scoped probe keys.
- **Electron Backend & Security**: Attached `.on("error")` handlers to Postgres/MySQL/Redis drivers (preventing idle socket crashes), streamed `exportQuery` to disk, guarded Mongo `$out`/`$merge` pipelines, cleaned up all per-window processes/LSP/Jupyter/MCP on reload (`did-start-navigation`), upgraded `nozelweb://` origins to 128-bit SHA-256 & persisted `context.secrets` via `safeStorage`, enforced Workspace Trust & cross-origin header stripping in `.http` client, fixed BYOK anti-brick history (`reconcileHistory`), Gemini 2.5/3 `thoughtSignature` & thinking separation, OpenAI reasoning models (`max_completion_tokens`), permission hardening, MCP SSE streaming & dead-client eviction, Checkpoints denied-write safety, and Linux ARM64 AppImage auto-update support.

## 1.2.0

Major feature expansion, multi-window architecture, and comprehensive security & stability fixes.

**New Features**

- **Multi-Window Support**: Open multiple projects in separate Electron windows (`New window`, `Open folder in new window…`), with per-window IPC routing, terminals, file watchers, language servers, debugger sessions, browser tabs, and extension host isolation.
- **BYOK & Local LLM Agent**: Full tool-calling agent (`Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep` + MCP tools) supporting OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter, custom base URLs), Anthropic Messages API, and Google Gemini API with encrypted API key storage (`safeStorage`).
- **Multi-Tab Agent Sessions & Git Worktree Isolation**: Run multiple parallel AI chat sessions in tabs, with optional isolated `git worktree` workspaces per session (create, inspect diff, merge back, or remove).
- **Built-in MCP Server Manager & Project Rules UI**: Manage global and project `.alexel/mcp.json` servers (`stdio`, HTTP/SSE), probe and discover tools, forward MCP servers to ACP & BYOK agents, and edit `CLAUDE.md`, `AGENTS.md`, and `.alexel/rules/` directly from the AI panel.
- **Inline 3-Way Git Merge Conflict Resolver + Resolve with AI**: CodeMirror decoration and inline controls (`Accept Current`, `Accept Incoming`, `Accept Both`, `Resolve with AI`) for conflict markers (`<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`).
- **Universal `Cmd+K` & `agentOnce` + Rich `@` Mentions**: Inline Edit (`Cmd+K`), AI commit messages, DB/HTTP AI, and conflict resolution now run on the active agent (Claude, Codex, Gemini/ACP, Antigravity, or BYOK). `@file`, `@folder`, and `@git-log` mentions inject real workspace/git context.
- **Ripgrep Project Search & Open-Editor Search**: `searchProject` uses the bundled `rg` binary with standard include/exclude globs (`*.tsx, !dist/**`) and an option to search open files only.
- **Terminal Problem Matcher & One-Click AI Fix**: Automatically parses compiler, linter, and test errors (`tsc`, `eslint`, `vite`, `pytest`, `go`, `cargo`, etc.) from terminal output into the Problems panel with AI fix actions.
- **Auto-Install Popular Language Servers**: Expanded managed LSP support (`pyright`/`ruff`, `gopls`, `rust-analyzer`, `intelephense`, alongside YAML, Prisma, and Dockerfile) and per-server `lsp_remove`.

**Security & Stability**

- **HTTP Client**: Validate `bodyFile` (`< /path/to/file`) against workspace boundaries (`isWithin`) and Workspace Trust; fix UTF-8 / non-Latin1 encoding in Basic Auth.
- **Database Guards**: Handle `\'` escapes, PostgreSQL dollar-quoting (`$$...$$`), write CTEs (`WITH ... DELETE/UPDATE/INSERT`), and `EXPLAIN ANALYZE` writes in `risk.ts`; add `sslVerify` option for Postgres; tighten MongoDB (`findOneAndDelete`, `findOneAndReplace`, `bulkWrite`, `runCommand`) and Redis (`CONFIG\s+SET`, `EVAL`, `RESTORE`, `RENAME`) guards plus pre-execution `isWrite` enforcement.
- **Protocol & FS**: Wrap `decodeURIComponent` in `try/catch` and normalize path boundary checks in `main.ts`, `preview.ts`, `fsOps.ts`, and `exthost/webviews.ts`.
- **Git & Checkpoints**: Fix untracked directory handling (`--untracked-files=normal`) across `GitPanel` and Explorer `gitMarks`, show staged index diffs via `git_show_index` (`:0:file`), add `push -u` fallback in `gitAutoCommitFile`, queue `gitAutoCommit` saves to avoid `.git/index.lock` races, fix `fromInput` snapshot order in `checkpoints.ts`, and add Git Shadow Snapshots for `Bash` and `extraRoots` edits.
- **Editor, LSP, Search & Agents**: Support `extraRoots` and preserve split-editor LSP sessions on tab close/switch; remove `Prec.high` `Mod+Enter` hijacking in `agentReview.ts`; fix `acp.ts` `ready`/restart races; reset agent sessions on project switch; fix search/replace parity for `^`/`$`, CRLF, and empty matches; verify `Alexel-Studio-mac-{arm64,x64}.zip` in release CI.

## 1.0.1

A maintenance release that closes the findings left open by the 1.0.0 audit. No new features.

**Security**

- Extension installs now enforce a checksum policy: when Open VSX provides a SHA-256 it must match;
  when it says one exists but it can't be fetched (network error, timeout, bad status or content), the
  install is cancelled with a "try again" message before the package is downloaded. Packages that
  Open VSX publishes without a checksum still install, marked as unverified, with a warning in Output.
- Open VSX metadata requests time out after 20 seconds and package downloads after 10 minutes, with a
  clear error instead of hanging.
- Extension webview resources (`nozelweb://`) are checked against the real path on both sides:
  symlinks inside an extension that point outside its folders are rejected, while symlinked
  `node_modules` (pnpm) and linked extension folders keep working.
- HTTP client history is stored from the request template (before `{{variables}}` are filled in), so
  private environment values and response tokens are no longer written to local storage. Sensitive
  header values (Authorization, Cookie, API keys, tokens) and query parameters are cleared unless
  they are placeholders; existing history entries are cleaned when loaded. Secrets typed directly into
  a request body (`"password": "…"`, `api_key=…` in form bodies, nested JSON too) are cleared as well,
  and reopening such an entry shows a hint to fill them in again.

**Stability**

- `alert()`/`confirm()`/`prompt()` in a browser tab no longer freezes the main process: the dialog is
  asynchronous, only the page waits for the answer, and closing the tab cancels the dialog.
- Replace in Files runs user regexes with a time limit. A pattern that is too slow cancels the whole
  replace before any file is written.
- The update check follows semver precedence for pre-releases (`1.0.0-rc.2` < `1.0.0`, `rc.10` > `rc.2`);
  users on a stable version are not offered pre-releases.
- File history no longer fails when a snapshot is deleted while the list is being read.
- A notebook kernel that finishes starting after its tab was closed is shut down instead of left running.
- Errors from commands, whether run from a keyboard shortcut or the command palette, are shown as an
  error toast instead of being lost, including commands that load their code on demand.
- New regression tests cover the file watcher unwatch race, debug child sessions that fail to
  connect, and the architecture of bundled native terminal binaries for each installer target.

**Editor**

- Renaming or moving an open file reconnects everything tied to its path: language server, linter,
  debug gutter and breakpoints, Emmet/snippets, extension features, Git gutter and blame. Edits,
  selection and undo history are kept.
- Opening the same file twice at the same moment creates one document instead of two.
- Dragging the minimap ends correctly when the pointer is cancelled or loses capture.

**Panels**

- Terminal links: files created after a line was printed become links after a short delay, and
  `~/…` paths resolve to the home folder.
- HTTP client: a slow response from an earlier send no longer overwrites the newer one.
- Language server install/remove, query history, `.gitignore`/`.env.example` actions and cancelling
  the commit message agent now show an error when they fail.
- Search and extension install errors are translated.

## 1.0.0

The first stable release. No new features: every part of the app was audited and the bugs found were
fixed, with regression tests for most of them.

**Security**

- Exporting MongoDB/Redis results to CSV/JSON no longer runs write commands (`deleteMany`, `DEL`,
  `runCommand`, `aggregate` with `$out`/`$merge`) without confirmation; read-only MongoDB connections
  also block `aggregate` with `$out`/`$merge`.
- Production database connections now check every statement: `SELECT 1; UPDATE …`, writing CTEs,
  `findOneAndUpdate` and multi-line Redis input with a write command all ask for confirmation.
- Imported profiles can no longer add trusted folders (Workspace Trust) or a custom ACP agent command.
- A mistyped `gitBot` value in `settings.json` no longer turns on auto-commit; `powerMode`, `accent`
  and `confirmDelete` are validated too.
- Switching branches never treats a branch name as a file path (which could discard that file's changes).
- Markdown preview images can't point outside the project through `../`; `file:`/`javascript:` links
  are ignored. Links in notebook cells no longer navigate the app window.
- Docker IDs starting with `-` and unknown container actions are rejected; SSH hosts named `.`/`..`
  are rejected; IPC command names can't reach object prototype properties.

**Stability**

- The main process no longer crashes when Jupyter or the extension host can't be started, or when a
  kernel WebSocket fails. Simultaneous Jupyter starts share one server; servers that never become
  ready are stopped.
- Extension RPC replies that can't be sent are answered with an error instead of hanging until timeout.
- Saving the same file twice at once no longer fails, and a failed write (disk full) leaves no temp file.
- Fixed races in the IDE server start (lockfile with port 0), update download (double click deleted
  the running download), file watcher (watching resumed after unwatch), debug child sessions and
  terminals closed while still starting (orphaned processes).
- macOS: `alexel .` and opening a file with no window open now open a window; browser tabs are
  destroyed with their window.
- Failed browser tabs, kernel restarts, run targets, formatters and SSH actions now show an error
  instead of failing silently; stopping a debug session while it starts no longer hangs. Remaining
  unhandled promise rejections are logged to Output.

**Editor**

- Renaming or moving a file with unsaved edits keeps the edits and undo history; image, PDF and binary
  tabs follow renames and close on delete.
- Stale agent reviews no longer come back when a file is reopened.
- Broken glob patterns from extensions (`*.{ts`, `[z-a]`) no longer throw.
- Corrupt `session.json` entries no longer stop session restore; file names like `..notes` are treated
  as inside the project; long code snapshots are capped at 400 lines.
- `deno.jsonc` tasks with comments are detected; language server URIs with a stray `%` are handled.

**Panels**

- The SSH terminal command uses PowerShell quoting on Windows, as do Docker panel commands.
- Image and hex viewers no longer show a previous file after switching quickly.
- More UI text is translated, and extension alternatives mention the built-in Remote SSH and Docker panel.

## 0.9.0

The tools you usually open next to your editor are now built in. This release also contains
everything listed under 0.8.0, which was not published separately.

- **Database client**: PostgreSQL, MySQL/MariaDB, SQLite, MongoDB and Redis. A Database panel
  (connection → schema → table → columns), one-click connections found in `.env`, Prisma,
  docker-compose and SQLite files, table tabs with paging, sorting, per-column filters, cell editing
  and add/delete row (primary-key based, confirmed), CSV/JSON export, a query console and `.sql`
  files that run the statement under the cursor with Mod+Enter, schema autocomplete, cancel, history,
  and an ER diagram (save as SVG). Risky statements (DROP, TRUNCATE, ALTER, DELETE/UPDATE without
  WHERE) need confirmation; read-only connections are enforced by the server; production
  connections are marked. Passwords are encrypted with the OS keychain.
- **AI for databases**: "Ask your data" turns a question into a query (shown, never run
  automatically), plus Explain and Optimize; `@db` gives an agent the schema of connected databases
  (no data, no passwords).
- **HTTP/API client**: `.http`/`.rest` files with "Send request" above each request, environments
  (`http-client.env.json`, `.private`, `rest-client.environmentVariables` in `.vscode/settings.json`), chained requests
  (`{{login.response.body.$.token}}`), dynamic variables, `{{$secret NAME}}` and `{{$dotenv NAME}}`
  resolved in the main process only; a request builder (params, headers, Bearer/Basic auth, JSON/form
  body), cURL import/export, response viewer (pretty JSON, tree, headers, HTML preview, images),
  history; AI can write `.http` requests from your route code.
- **Docker panel**: containers grouped by compose project, start/stop/restart/pause/remove, logs and
  shell in the terminal, CPU/memory stats, images, compose up/down/logs; database containers connect to
  the Database panel with the credentials from their environment.
- **.env manager**: edit `.env*` files as a table (comments and order kept, secret values masked),
  missing keys compared with `.env.example`, a warning with a one-click fix when `.env` is not
  git-ignored, and "Create .env.example" without values.
- **Browser tab**: a real browser (separate `persist:browser` session, sandboxed, no Node) with an
  address bar, device presets (iPhone, Pixel, iPad), DevTools, page screenshots; ports from the Ports
  and Docker panels open in it; page errors go to Output; `alert`/`confirm` use native dialogs.
- **Jupyter notebooks**: `.ipynb` opens as a notebook (code & markdown cells, outputs, images, HTML
  tables, errors) and runs cells on a local Jupyter Server found in the project's `.venv`/`venv` or
  PATH; saved in Jupyter's own format.
- **Remote SSH (lite)**: browse and edit files on a server through your system `ssh`
  (`~/.ssh/config`, agent, keys, known_hosts), saving uploads the file atomically, SSH terminals per
  host or folder. Language servers and extensions still run locally.
- New website with the interactive Nozi.

## 0.8.0

Closing everyday gaps for a full-featured IDE:

- **Git**: stash (list/push/apply/pop/drop), fetch, merge, rebase, cherry-pick and revert with a
  conflict banner (Continue / Abort), branch rename/delete, tags, stage or revert a single change from
  the editor gutter, current-line blame (optional), a commit graph for all branches, and a commit view
  with per-file diffs.
- **Editor**: indent guides, bracket pair colorization, Emmet (HTML/CSS/JSX, via the MIT `emmet`
  library), color swatches with a picker, sticky scroll, pinned tabs, split terminal, PDF preview and a
  read-only hex viewer for binary files.
- **Extensions**: CodeLens, inlay hints, document highlights, links (Cmd/Ctrl+click), folding ranges,
  color providers and inline completions (ghost text) are now shown in the editor; a **Tests** view
  for `vscode.tests` controllers; extension tasks (`vscode.tasks`) in Smart Run; ripgrep is bundled.
- **Official Claude Code & Codex extensions** look as their authors intended: each gets its own tab in the right
  panel (with its icon), activity-bar views (e.g. Claude Code sessions) get a rail icon, webviews get
  the full `--vscode-*` theme (700+ colors), and the reported API version is 1.106 so both use their
  secondary-sidebar layout.
- **Workspaces**: open `.code-workspace` files, several folders in the Explorer, search and Quick Open
  across all folders; save the workspace as a file.
- **Profiles**: save settings & shortcuts as named profiles, export/import them as JSON (with the
  extension list).
- **Workspace Trust** (light): folders with tasks/launch/run configuration open in restricted mode until
  you trust them; code extensions don't run there.
- **Accessibility**: labelled inputs, high-contrast (forced colors) support, and a static check that
  every icon button, input and image has an accessible name.
- **More AI extensions work as intended**: Cline, Roo Code, Continue and Kilo Code get their own
  activity-bar panels with icons; extension titles are translated from `package.nls.json`; webviews get
  the default webview styles, every `--vscode-*` color they use, and light/dark color schemes;
  `context.extension` is a full Extension object; the default Dark/Light Modern themes are available to
  extensions; node-pty is provided to extensions.
- **Extension images**: catalog icons (served from openvsx.eclipsecontent.org) and README images show up.
- New download page design.
- Fixes: `.txt` files are `plaintext` for extensions; an old extension host exiting late no longer
  clears the new host's UI; extension-host webview load race; completion offsets after import edits.

## 0.7.0

Extensions that look and behave as intended:

- **The official Claude Code and Codex extensions run in Alexel Studio** with their own UI (chat
  panel in an editor tab or the right-hand "Extension views" panel). Cline,
  Continue and Roo Code activate too. Installing picks the package built for your OS/architecture
  (they ship their own CLI binary, 100+ MB), extracted in a child process so the app stays responsive.
  Webviews run in sandboxed, per-extension origins. Experimental: not every extension feature works,
  and Codex is not on Open VSX for Windows.

- **Extension host** (experimental): extensions that contain code run in a separate Node process with a
  growing subset of the `vscode` API, *only after you trust them*. Verified with the real Prettier,
  ESLint, Red Hat YAML, Prisma, Error Lens, Todo Tree, REST Client, Code Spell Checker, Markdown All in
  One, Rainbow CSV, Tailwind CSS and Live Server. Covers commands & keybindings, status bar items,
  messages/quick pick/input box, completion, hover, definition, references, rename, formatting, code
  actions, diagnostics, decorations (Error Lens), settings, tree views, webviews, language-client
  based extensions, ESM extensions.
- Extension details page with **Details / Features / Changelog**, extension icons, per-extension
  **settings UI** (`contributes.configuration`), **recommendations for your project**, trust control,
  runtime status, and an "Extension views" sidebar for tree views.
- Pinned one-click language servers (YAML, Prisma, Dockerfile) and built-in Prettier remain.

Editor integration for agents:

- **Claude Code in the Alexel Studio terminal** now connects to the editor: it sees your
  selection, open files and problems, can open files, and shows diffs for you to accept or reject.
  Localhost-only MCP server with a random token + `~/.claude/ide` lockfile (`electron/ide.ts`); `claude`
  in any Alexel terminal auto-connects; **Cmd/Ctrl+Alt+K** sends the file/selection as an @-mention.
  (The panel's stream mode can't attach IDE servers, so the panel keeps sending its own context.)
- **Fast** and **Thinking** switches for Claude Code, applied live.

Run:

- File links in the terminal (`src/a.ts:12:5`, `a.ts(12,5)`, Python tracebacks, Rust `-->`) open on
  Cmd/Ctrl+click.
- Run targets from `.alexel/run.json`, `.vscode/tasks.json` and `.vscode/launch.json` (Node/Python).

Fixed/polish: Run & Debug in Zen/Control, TODO and Outline in the Studio rail, status bar no longer
clips on narrow windows, Tuxedo double borders.

## 0.6.2

New:

- **One-click language servers** for **YAML**, **Prisma** and **Dockerfile** (Settings → Language
  servers, or right after installing the matching extension from the catalog): autocomplete, hover,
  and diagnostics, no terminal install. Each is a pinned Open VSX package (version + SHA-256 are
  checked against values reviewed in this repo), only the server files are extracted, and you confirm
  before anything runs. Extension code (`extension.js`) is still never run.
- LSP client now answers server→client requests (`workspace/configuration`,
  `client/registerCapability`, …) instead of returning "method not found", which crashed some servers.
- Catalog badge **Full + language server** for those extensions.

## 0.6.1

New:

- **Update from inside the app.** When a new version is out, the notification now has **Install
  update**: the right installer for your system is downloaded from the GitHub release, checked
  against the SHA-512 in that release's `latest*.yml`, and installed when you restart (you are asked
  about unsaved files first). Windows: silent NSIS installer; macOS: the `.app` is replaced from the
  release zip; Linux: AppImage is replaced in place (deb/rpm keep using your package manager).
  Settings → General → *Check now*, or Help → Check for updates.
- Builds are still unsigned, so integrity rests on the checksum from the repository's own release.

Versions up to 0.6.0 can't update themselves: install 0.6.1 once from the Releases page, then updates
come from inside the app.

## 0.6.0

Extensions are no longer a short, category-locked list:

- **Search all of Open VSX** (20,000+) with no forced category; categories are now optional chips
  (All, Themes, Icons, Languages, Snippets, Formatters, Linters, Keymaps), plus sorting (relevance,
  downloads, rating, newest), a result count, and "Load more" paging.
- **A recommendations home**: popular themes, icon themes, languages and snippets without searching.
- **Compatibility badge before you download** (Full / Partial / Needs extension code), computed from
  the extension's `package.json` (a few KB) instead of failing after a 60 MB download. Unsupported
  results can't be installed and point to the built-in alternative (Prettier, Git panel, AI agents…).
- **Extension details tab**: README, changelog, rating, license, and a version picker.
- **Manage extensions**: Installed tab with enable/disable, update check with "Update all", atomic
  installs (a failed install leaves the previous version intact).
- **Language configuration** (`language-configuration.json`) is now read: comment toggling and
  bracket auto-closing work for TextMate-based languages (Svelte, Prisma, …), and extensions that only
  provide it can be installed.
- **Prettier built in**: Shift+Alt+F formats JS/TS, JSON, CSS/SCSS/Less, HTML, Markdown, YAML (uses
  `.prettierrc`); new "Format on save" setting.

Extension code is still never executed.

## 0.5.1

Fixed, in all eight designs:

- **Text contrast.** Every design now meets WCAG AA (4.5:1 text, 3:1 UI) for muted/subtle text, accents,
  line numbers, comments, terminal colors and warnings — checked by a test (`scripts/contrast.mjs`).
  Zen and Kawanan primary buttons and accent text were the worst offenders.
- **Selection is visible on the active line** (the active-line tint is now translucent).
- **Control and Tuxedo panels had stray padding** (a shared `.tile` class collided with the Dashboard);
  Dashboard tiles keep their border in Tuxedo.
- **Windows/Linux had no menu bar** in Aurora, Antartika, Zen, Kawanan, Control and Tuxedo: a ☰ menu
  now sits in the title bar (and replaces the menu bar in narrow Studio windows).
- **Settings, Split and Markdown/HTML Preview buttons** are reachable from the Aurora/Zen/Kawanan title bars.
- **Switching design or extension theme** no longer leaves the terminal on the old font, the editor on
  the old colors, or the window buttons in the wrong scheme.
- **Narrow windows:** sidebar and right panel shrink to keep the editor usable; the right panel hides
  when it cannot fit.
- Aurora/Antartika sidebar tabs no longer clip and include Run & Debug and Outline.
- Kawanan no longer doubles the gap between cards; its Markdown preview and chat use its own font.
- Light designs get a readable warning squiggle; Control uses the bundled mono font; Windows UI font
  fallbacks; toasts no longer cover the agent composer; Zen shows CRLF in the status bar.
- Settings: layout thumbnails match the real layouts; the Nozi sidebar row only shows for Antartika.

## 0.5.0

New:

- **Ultracode** switch under Effort (shown when the agent CLI reports it available), applied live.
- **Effort follows the model.** Each model lists its own levels; models without effort hide the
  control; stored values a model doesn't support are no longer sent. The Codex-only "Ultra" level is
  gone from the other agents. Codex efforts are validated against the model's list.
- **Auto permission mode** (when the model and CLI support it); the mode list is limited to what the
  CLI's `--help` reports, so a mode the CLI would reject is never offered.
- **Effort changes apply to the running conversation** instead of restarting the process.
- **The agent starts when the panel opens**, so models, Ultracode and modes are correct before your
  first message.
- **Slash commands reach the agent untouched** (they used to be wrapped in file context and treated as
  plain text). `/ultracode` toggles Ultracode; Gemini's own slash commands show up in the `/` list.
- Antigravity gets an **Auto** mode.
- **Dangerous modes are opt-in:** Bypass permissions / full access / yolo only appear after enabling
  *Allow dangerous mode* in Settings (with a confirmation), never as the starting mode, and the
  desktop side refuses them otherwise. They are also left out of the Shift+Tab cycle.

## 0.4.1

Fixed:

- **File tree didn't scroll** in the default (Studio) and Control layouts.
- **Debug Console, Output and the agent chat can be selected and copied.** Right-click gives Copy /
  Copy all / Select all (and Clear in the Debug Console); Problems and Variables rows have Copy menus.
  Edit → Copy no longer jumps into the editor when the selection is elsewhere.
- **Antigravity sign-in.** The panel now detects when you're signed out and shows **Sign in**; signing
  in opens `agy` in a terminal and re-checks when you finish. A headless run that hits the OAuth wall
  stops with a clear error instead of hanging.
- **Run on Windows:**
  - PATH is read from the registry and refreshed, so tools installed after Alexel Studio started
    (winget, installers) are found; common install folders (Python, LLVM, MSYS2, Go, Git, .NET) are searched.
  - The terminal and Run use `-ExecutionPolicy Bypass`, so npm/npx work on stock Windows.
  - Python: `py -3`, a real `python.exe` (not the Microsoft Store stub) or the project's `.venv`; debugpy too.
  - New runners: `.ps1`, `.bat`/`.cmd`, `.sh` via Git Bash, `.cs`; gcc before clang; a unique temp `.exe` per run.
  - Exit codes are passed through; Stop is no longer reported as a failure; Ctrl+C copies when text is selected, Ctrl+V pastes.
  - ConPTY handles are released; the terminal explains itself if the shell never starts.
  - Ports → Stop uses `/F` and reports failures; the stray `Alexel-Studio-win.exe` installer is gone.
- **Run everywhere:** a missing toolchain now shows what to install instead of a doomed command; Run
  keeps focus in the editor so shortcuts keep working; running a server again restarts it; a failed
  save, a broken `launch.json` or an unsupported debug type is reported instead of silently ignored;
  the debugger passes `cwd`/`env` to integrated-terminal sessions.

## 0.4.0

New:

- **Checkpoints.** Every message to an agent is a checkpoint. "Restore files to before this
  message" puts back every file the agent changed since then; files it created go to the Trash.
  Works with every agent.
- **Review agent changes in the editor.** Changed parts are highlighted with Accept / Reject per
  part, plus Accept all / Reject all. A "files changed" card closes each turn.
- **AI commit messages.** ✨ in Source Control writes a message from the staged diff, following
  the style and language of your recent commits. Lockfiles and secret-looking files are not sent.
- **More context.** `@problems`, `@terminal`, `@git-diff` and `@open-editors` in the message box.
- **Fix with AI** from the Problems panel, the error tooltip, the editor context menu or `⌘.` / `Ctrl+.`.

Fixed:

- Windows: Gemini installed with npm (`gemini.cmd`) now starts; agent file paths open the right
  tab; Discard removes new files; Edit → Paste/Undo work in text fields; AltGr characters no
  longer trigger shortcuts; the AI panel shortcut is `Ctrl+Alt+I` (Ctrl+Esc opens the Start menu).
- Linux: commands no longer hang after a timeout; the Linux design shortcut no longer clashes
  with GNOME's terminal shortcut.
- The main process no longer crashes when an agent or language server exits mid-write.
- Closing the window on macOS stops agents, terminals, debuggers and language servers.
- Agent packages are extracted safely on every OS; registry versions are validated.
- A slow search regex can no longer freeze the app.
- Switching agents from `settings.json` closes the old session; Reset applies shortcuts and themes.
- Conversation history follows the selected agent; pending cards close when a turn ends.
- Git status recovers when you switch projects quickly; projects behind symlinks get file decorations.
- The English interface is complete, including prompts sent to agents.


## 0.3.0

First open source release under the name **Alexel Studio** (previously Nozel Code).

- AI agent panel for Claude Code, Codex, Gemini, Antigravity and any ACP agent, with
  approval cards that show diffs, model / effort / permission mode pickers, conversation
  history, @-mentions, images and streaming replies.
- Agents install from the Extensions view (official packages, checksums verified).
- Debugger (Debug Adapter Protocol) for JavaScript/TypeScript, Python, C/C++/Rust and Go.
- Classic IDE layout (Studio Dark and Studio Light), full menus on every platform, command
  palette, Outline, Output, editable shortcuts and `settings.json`.
- Shortcuts shown for your platform (⌘ on macOS, Ctrl on Windows and Linux).
- Builds for macOS (Apple Silicon, Intel), Windows (x64, ARM64) and Linux (AppImage, deb, rpm).
- Optional daily update check against GitHub Releases.
- Settings and history from Nozel Code are migrated automatically.
