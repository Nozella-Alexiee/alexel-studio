# Alexel Studio v3.0.0 Major Update Roadmap

> **Status**: All 6 v3.0.0 Phases implemented and verified on `feat/v3.0.0` (ready for release packaging & signing).
> **Core Architecture Principle**: Hybrid (Local-First + Optional Cloud) — full offline local execution by default (Ollama/ONNX, SQLite FTS5, WebRTC P2P), with seamless optional BYOK cloud embeddings and self-hostable or managed Live Share relays.

---

## Strategic Pillars (7)

1. **Modular Core, CI i18n Guard, Unified Diff Engine & Enterprise Packaging**
2. **Worker-Isolated AST + Hybrid Codebase Intelligence**
3. **Autonomous Multi-Agent Orchestrator v2 (Test-Gated & Full MCP)**
4. **True Remote Server Architecture (SSH / WSL / Devcontainer v4)**
5. **VS Code Extension Host Parity & True Sandboxing**
6. **Real-Time Multiplayer Collaboration (CRDT Live Share)**
7. **Enterprise Distribution & Automated Release Signing/Notarization**

---

## Phase Breakdown

### Phase 1: Modular Core, Unified `@codemirror/merge` Review Engine & Enterprise Packaging Readiness
- **Automated i18n & Quality Gate (`src/i18n/i18n.test.ts`)**: Fail tests on any missing `en.ts` key or stale removed-agent references.
- **Modular Core Refactoring**:
  - Split `src/styles/components.css` into focused feature stylesheets under `src/styles/components/`.
  - Extract pure types and session helpers out of `src/claude/claude.ts` into modular units.
- **Unified `@codemirror/merge` Diff & Review Engine**:
  - Reusable `<CodeDiffView />` supporting **Unified** (`unifiedMergeView`) and **Side-by-Side** (`MergeView`) diff rendering with syntax highlighting and Light/Dark theme synchronization.
  - Integrated into **Review Mode**, **Agent Arena**, and **GitHub PR Review** with direct `gh_pr_comment` posting.
- **Signing & Entitlements Readiness**:
  - Add `build/entitlements.mac.plist` (`hardenedRuntime: true`) and conditional macOS Notarization / Windows Authenticode hooks in `.github/workflows/release.yml`.

### Phase 2: Worker-Isolated AST + Hybrid Codebase Intelligence
- Move `codebaseIndex.ts` indexing off the Electron main process into a dedicated `utilityProcess` worker.
- Persistent SQLite FTS5 + AST symbol/call-graph store with live file-watcher incremental updates.
- **Hybrid Semantic Retrieval**: Optional local embeddings (Ollama `nomic-embed-text` / ONNX) and BYOK cloud embeddings (OpenAI / Voyage / Gemini), with automatic BM25+AST fallback.
- **IDE Navigation**: `Cmd+T` Workspace Symbol search and Call Hierarchy tree powered by the worker graph.

### Phase 3: Autonomous Multi-Agent Orchestrator v2
- Background git-worktree runs with automated **Test-Gate** verification (`Vitest`, `Pytest`, `Go`, `Cargo`) before proposing merge to main.
- Full MCP protocol support: **`resources`** (live file/DB/doc attachments) and **`prompts`** (reusable slash prompts) alongside `tools`.
- Expose Alexel Studio's live LSP diagnostics, symbol references, and test runner output as built-in MCP tools for any connected agent.

### Phase 4: True Remote Server Architecture (SSH / WSL / Devcontainer v4)
- Lightweight multiplexed remote agent daemon deployed over SSH, `wsl.exe`, or `docker exec`.
- Run remote Language Servers (LSP), remote Debug Adapters (DAP), remote Extension Host, remote `@parcel/watcher`, and remote AI agents natively inside the target host or container.

### Phase 5: VS Code Extension Host Parity & True Sandboxing
- Implement `vscode.authentication` (backed by OS Keychain + GitHub login), `vscode.scm`, `vscode.comments`, `vscode.debug` providers, semantic tokens, and `environmentVariableCollection`.
- Node-level capability sandboxing (wrapping `fs`/`net`/`child_process`/`env` module resolution per extension ID) so extensions cannot bypass `vscode.*` permission gates.

### Phase 6: Real-Time Multiplayer Collaboration (CRDT Live Share)
- Shared editing sessions powered by `@codemirror/collab` / Yjs: multi-cursor presence, follow-mode, shared read/write terminal streams, and collaborative AI diff review.
- **Hybrid Transport**: Direct WebRTC P2P with ICE/TURN fallback and a lightweight self-hostable signaling relay (plus optional managed relay).
