<p align="center">
  <img src="build/icon.svg" alt="Alexel Studio" width="92" height="92" />
</p>

<h1 align="center">Alexel Studio</h1>

<p align="center">
  Minimalist, fast, local-first open-source code editor &amp; IDE for macOS, Windows, and Linux.<br/>
  Zero-lag CodeMirror 6 editor, real PTY terminal, LSP, DAP debugger, Git diff review, built-in dev tools, connected multi-registry Open VSX/.vsix &amp; Live MCP ecosystem, and optional native CLI agents.
</p>

<p align="center">
  <a href="https://github.com/Nozella-Alexiee/alexel-studio/releases/latest"><img src="https://img.shields.io/badge/release-v5.0.0-38BDF8?style=flat" alt="Latest Release" /></a>
  <a href="#download"><img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-0284C7?style=flat" alt="Platforms" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10B981?style=flat" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.id.md">Bahasa Indonesia</a> ·
  <a href="https://alexel-studio.netlify.app/">Website</a> ·
  <a href="#download">Download</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="docs/AGENTS.md">Agent Protocols</a>
</p>

---

<p align="center">
  <img src="docs/screenshots/light.jpg" alt="Alexel Studio clean local-first code editor interface" width="100%" />
</p>

Alexel Studio **v5.0.0** is an Electron + CodeMirror 6 desktop code editor & IDE crafted to stay fast, minimalist, and local-first — putting your code, terminal, debugger, Git diffs, everyday dev tools, and a connected open ecosystem in one clean window without accounts, telemetry, or background network calls.

- **Zero-lag CodeMirror 6 editor**: Decoupled cursor micro-store, 10 incremental compartments, split editors, sticky scroll, indent guides, bracket pair colors, Emmet, minimap, and Prettier formatting.
- **Real native PTY terminal, LSP & DAP**: Split `node-pty` / ConPTY terminals (`zsh`, `bash`, `powershell.exe`), bundled & one-click verified language servers, and a multi-language Debug Adapter Protocol debugger.
- **Git & unified diff review**: Side-by-side and unified `@codemirror/merge` diffs across Review Mode, commit graph, gutter stage/revert, inline blame, stash/merge/rebase/cherry-pick, and GitHub PR review.
- **Built-in dev tools in one window**: 5-engine Database client (with direct local SQL execution and streaming exports), `.http` API client, Docker & `.env` masked table editor, Jupyter notebooks, isolated dev-server browser tab, Remote Server v4 (SSH/WSL/Devcontainer), and CRDT Live Share.
- **Connected Open Ecosystem (v5.0.0)**: Multi-registry Open VSX & self-hosted mirrors, direct local/HTTPS `.vsix` installs with SHA-256 verification & dependency/pack resolution, expanded VS Code ExtHost parity (`createQuickPick`/`createInputBox`, `CustomExecution`, `vscode.lm`/`chat`/`notebooks`, `tabGroups`, `alexel://`) inside a domain-allowlisted Node sandbox, Live MCP Registry + Remote MCP Streamable HTTP & OAuth 2.1, and a 4-in-1 Unified Ecosystem Hub (`agentskills.io` Skills + `marketplace.json` Plugins).
- **Optional native CLI AI agents**: Bring Claude Code, Codex, Gemini, Antigravity (`agy`), Ollama, BYOK, or any ACP agent whenever you choose — closed by default, with real dynamic `/` slash command pass-through, clean opt-in file context, line-by-line diff approval, and per-message checkpoints.
- **Zero telemetry & zero background network**: No analytics, no crash reporting, no silent update polling, and no account required. Registries, remote MCP servers, and cloud agents only connect on demand.

---

## Core IDE Features

### Editor, Layouts & 8 WCAG AA Designs

- **8 adaptive designs**: Studio (Dark & Light), Aurora Glass, Zen Paper, Control Room, Antartika, Tuxedo, and Kawanan — each adapts the workspace layout (not just colors) with full WCAG AA contrast in English and Indonesian.
- **Fast local workspace engine**: Worker-isolated SQLite FTS5 + AST symbol index (`⌘T` Workspace Symbols & Call Hierarchy), multi-root `.code-workspace`, settings profiles, PDF preview, hex viewer, and Workspace Trust.
- **Real PTY terminals**: Split terminals, problem matchers feeding the Problems panel, port & process monitor, and Smart Run auto-detection (`package.json`, `Cargo.toml`, `Makefile`, `composer.json`, `go.mod`, etc.).

### Debugger (DAP)

<p align="center">
  <img src="docs/screenshots/debug.jpg" alt="Multi-language DAP debugger" width="90%" />
</p>

Built on the **Debug Adapter Protocol** with conditional breakpoints, call stacks, variable watch, hover inspection, and an interactive Debug Console:

- **Python** (`debugpy`), **Node.js / TypeScript** (`js-debug`), **C / C++ / Rust** (`codelldb`), and **Go** (`delve`).

### Git & Unified Diff Review

- **Side-by-side & unified diffs**: Powered by `@codemirror/merge` across Review Mode (branch diff), GitHub PR Review (with direct PR commenting), and staging/commit inspection.
- **Complete Git workflow**: Stash, fetch, merge/rebase/cherry-pick/revert with inline conflict resolution, branch/tag management, gutter stage/revert hunks, inline blame, and commit graph.

### Built-in Dev Tools

- **Database Client**: PostgreSQL, MySQL/MariaDB, SQLite, MongoDB (`7.10`), and Redis — direct local `.sql` execution (`Mod+Enter`), schema autocomplete, streaming query exports, table editing, ER diagrams, OS keychain password encryption, and risky-query checks.
- **HTTP / API Client**: `.http`/`.rest` files, environments, encrypted secrets, cURL import/export, and visual request builder.
- **Docker & `.env` Editor**: Container/compose management and structured `.env` table editor with secret masking (including multiline keys) and `.gitignore` warnings.
- **Notebooks & In-App Browser**: Jupyter `.ipynb` with local kernel execution and an isolated dev-server browser tab (`WebContentsView`) with device presets and DevTools.
- **Remote Server v4 & Live Share**: Multiplexed remote daemon over SSH, WSL, or Devcontainer (running remote LSP, DAP, file watcher, and terminals with per-window isolation) plus real-time CRDT Live Share over WebRTC P2P.

### Connected Open Ecosystem (v5.0.0)

<p align="center">
  <img src="docs/screenshots/ext.jpg" alt="Alexel Studio Unified Ecosystem Hub" width="90%" />
</p>

- **Multi-Registry Open VSX & Direct `.vsix` Installer**: Search and federate public Open VSX alongside custom self-hosted or enterprise mirrors (`eclipse-openvsx/openvsx`) with priority routing, transparent source badges, and hard Microsoft Marketplace ToS guards. Install local `.vsix` files or explicit HTTPS `.vsix` URLs with mandatory SHA-256 verification, pre-install manifest inspection, and automatic `extensionDependencies` / `extensionPack` resolution.
- **Expanded VS Code Extension Host Parity & `alexel://`**: Up-front compatibility tiers (**Full**, **Host-Supported**, **Host-Partial**) backed by stateful `window.createQuickPick` & `createInputBox` wizards, `tasks.CustomExecution` Pseudoterminals, `vscode.lm` / `vscode.chat` / `mcpServerDefinitionProviders`, `vscode.notebooks`, live `tabGroups` / `visibleTextEditors`, `workspace.registerTextDocumentContentProvider`, multi-provider `vscode.authentication`, and OS-level `alexel://` protocol routing (`window.registerUriHandler` & OAuth callbacks).
- **Per-Extension Node Capability Sandbox**: Code-running extensions execute in an isolated Extension Host with opt-in Workspace Trust, per-extension capability gates (`filesystem`, `network`, `terminal`, `env`), **per-extension network domain allowlists**, symlink-aware asset guards, and OS Keychain secret isolation.
- **Live MCP Registry, Streamable HTTP & OAuth 2.1**: Discover and configure MCP servers in 1 click from the Official MCP Registry (`registry.modelcontextprotocol.io`) or custom team registries (`npm`, `pypi`, `oci`, and `remotes` via `server.json`), with modern Streamable HTTP (`MCP-Protocol-Version`, `Mcp-Session-Id` auto-reinit, SSE fallback), full **OAuth 2.1** (RFC 9728, RFC 8414, DCR, PKCE & RFC 8707 audience binding) stored exclusively in OS Keychain, upgraded loopback-only Built-in IDE MCP (`POST`/`GET`/`DELETE`), strict SSRF CIDR guards, and mandatory confirmation for remote or open-world tools.
- **Unified 4-in-1 Ecosystem Hub, `agentskills.io` & Agent Plugins**: Manage **Extensions**, **MCP Servers**, **Skills & Commands** (`agentskills.io` frontmatter + `references/`/`assets/`/`scripts/` with progressive disclosure via `ReadSkill` and explicit script approval), and **Agent Plugins** (`marketplace.json` / `plugin.json` bundles) in one cohesive IDE hub.
- **Strict Local-First Defaults & Verified Updates**: Zero background catalog polling, opt-in manual update checks (`extAutoCheckUpdates: false` default), no silent grammar downloads, bundled Prettier (`Shift+Alt+F`), one-click SHA-256 verified language servers (YAML, Prisma, Dockerfile), and SHA-512 / Ed25519 verified app updates (**Settings → Check now**).

---

## Optional Pluggable AI Agents

AI tools in Alexel Studio are modular and stay closed until you open them (`⌘⌥B` / `Ctrl+Alt+B`). Use native drivers for official CLI agents, local models (Ollama / LM Studio), BYOK APIs, or any **Agent Client Protocol (ACP)** agent — backed by the Live MCP Registry, Remote MCP OAuth 2.1, `agentskills.io` Skills, and `marketplace.json` Agent Plugins:

<p align="center">
  <img src="docs/screenshots/agent.jpg" alt="Alexel Studio optional AI agent diff review" width="90%" />
</p>

| Agent | Provider | Account / Auth | Protocol | Permission Modes |
|---|---|---|---|---|
| **Claude Code** | Anthropic | Claude Pro / Team / Max | Stream-JSON CLI | Ask first, Edit automatically, Plan |
| **Codex** | OpenAI | ChatGPT Plus or OpenAI Key | `codex app-server` (JSON-RPC) | Ask first, Auto in folder, Read-only |
| **Gemini** | Google | Google Account or Gemini Key | ACP (stdio) | Agent-defined modes |
| **Antigravity** | Google | Google Account | `agy` CLI Stream-JSON | Edit automatically, Plan, Strict |
| **BYOK / Local LLM** | Ollama, LM Studio, OpenRouter, OpenAI, Anthropic, Gemini | Local or API Key | HTTP / SSE | Ask first, Auto, Read-only |
| **Any ACP Agent** | Community | Provider-specific | ACP (stdio) | Configurable in Settings |

- **Native zero-hardcode `/` slash integration**: Real dynamic slash command & skill discovery with raw pass-through (including `/compact`) across Antigravity (`agy`), Codex, Claude Code, and ACP — categorized cleanly (`CLI`, `Skill`, `MCP Prompt`, `IDE`) in composer autocomplete.
- **Clean opt-in file context**: Open file attachment defaults to **off** — regular prompts send cleanly as typed instead of auto-dumping file contents, while `@problems`, `@terminal`, `@git-diff`, `@open-editors`, `@db`, or explicit file chips attach live context on demand.
- **Bring your own accounts**: Connect directly to your local model or chosen provider with no API markup and no intermediary proxy.
- **Granular diff & command approval**: Every file edit and shell command is shown as a diff card before touching disk. Accept or reject per chunk, or run parallel tasks in isolated Git Worktrees with **Orchestrator v2** and automatic **Test-Gate** verification.
- **Per-message checkpoints**: Every prompt snapshots your working tree so you can roll back in one click; files created during that turn move to the OS Trash.

### Known Limitations

- macOS and Windows binaries are unsigned by default until Apple Developer / Windows EV certificates are configured in CI secrets (`build/entitlements.mac.plist` and signing hooks are included)
- UI is available in English and Indonesian only
- Under Microsoft Visual Studio Marketplace Terms of Use, Microsoft-only proprietary extensions (such as Pylance and C# Dev Kit) cannot be accessed from Microsoft's backend; Alexel Studio connects natively to Open VSX, custom self-hosted mirrors, direct `.vsix` packages, and broad VS Code Extension Host APIs

---

## Architecture

```mermaid
flowchart TD
    subgraph UI["Renderer Process (Electron + CodeMirror 6 + Zustand)"]
        Editor["CodeMirror 6 Editor & Cursor Micro-Store"]
        TerminalUI["xterm.js Terminal"]
        DevToolsUI["DB / HTTP / Docker / Notebook / Browser"]
        HubUI["4-in-1 Ecosystem Hub & Optional Agent Panel"]
    end

    subgraph IPC["Multiplexed IPC Bridge (Context Isolation)"]
        FSBridge["File System, Git & Diff Service"]
        PtyBridge["PTY Stream Bridge"]
        Events["O(1) Event Multiplexer"]
    end

    subgraph Main["Node.js Main Process & Utility Workers"]
        LSPManager["LSP & DAP Hub"]
        CodebaseWorker["SQLite FTS5 + AST Worker"]
        ExtHost["Sandboxed VS Code ExtHost + alexel://"]
        DevBackend["DB / Remote v4 / Live Share / Checkpoints"]
        AgentRouter["Live MCP + OAuth 2.1, Skills/Plugins & CLI Agents"]
    end

    subgraph External["Local Runtime & On-Demand Open Ecosystem"]
        NativePTY["ConPTY / node-pty"]
        LangServers["LSP / DAP Binaries"]
        Drivers["Local DBs / Open VSX Mirrors / Remote MCP / CLI Agents"]
    end

    UI <--> IPC
    IPC <--> Main
    Main --> NativePTY
    LSPManager --> LangServers
    DevBackend --> Drivers
    AgentRouter --> Drivers
```

---

## Download

Installers are published on the [Releases page](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest):

**macOS**
- Apple Silicon (`arm64`): [`Alexel-Studio-mac-arm64.dmg`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-mac-arm64.dmg)
- Intel (`x64`): [`Alexel-Studio-mac-x64.dmg`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-mac-x64.dmg)

```bash
# Clear quarantine flag on unsigned macOS builds if Gatekeeper blocks first launch
xattr -cr /Applications/Alexel\ Studio.app
```

**Windows**
- 64-bit (`x64`): [`Alexel-Studio-win-x64.exe`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-win-x64.exe)
- ARM64: [`Alexel-Studio-win-arm64.exe`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-win-arm64.exe)

**Linux**
- AppImage: [`Alexel-Studio-linux-x86_64.AppImage`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-linux-x86_64.AppImage)
- Debian / Ubuntu: [`Alexel-Studio-linux-amd64.deb`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-linux-amd64.deb)
- Fedora / RHEL: [`Alexel-Studio-linux-x86_64.rpm`](https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/Alexel-Studio-linux-x86_64.rpm)

---

## Keyboard Shortcuts

| Command | macOS | Windows / Linux |
|---|---|---|
| Quick Open File | `⌘ P` | `Ctrl + P` |
| Command Palette | `⌘ ⇧ P` | `Ctrl + Shift + P` |
| Toggle Terminal | `Ctrl + \`` | `Ctrl + \`` |
| Workspace Symbols | `⌘ T` | `Ctrl + T` |
| Start / Continue Debug | `F5` | `F5` |
| Toggle AI Agent Panel | `⌘ ⌥ B` / `⌘ ⎋` | `Ctrl + Alt + B` / `Ctrl + Alt + I` |
| Inline AI Edit | `⌘ K` | `Ctrl + K` |

---

## Build from Source

Requires **Node.js** 22/24+, **npm** 10+, **Python 3**, and C++ build tools (for `node-pty`).

```bash
git clone https://github.com/Nozella-Alexiee/alexel-studio.git
cd alexel-studio
npm install
npm run app
```

Package installers:

```bash
npm run dist        # macOS (.dmg)
npm run dist:win    # Windows (.exe)
npm run dist:linux  # Linux (.AppImage / .deb / .rpm)
```

---

## Project Layout

```text
alexel-studio/
├── build/          # App icons and packaging assets
├── docs/           # Documentation, agent protocol specs, and screenshots
├── electron/       # Electron main process (LSP, DAP, PTY, git, DB, ExtHost, remote, agents)
├── public/         # Static public assets
├── scripts/        # Build, verification, and release helper scripts
├── site/           # Product website (alexel-studio.netlify.app — strict CSP)
├── src/            # Renderer process (React 19, CodeMirror 6, Zustand)
├── package.json
└── vite.config.ts
```

---

## License

Licensed under the [MIT License](LICENSE).

*Claude Code is a trademark of Anthropic PBC. ChatGPT and Codex are trademarks of OpenAI. Gemini and Antigravity are trademarks of Google LLC. Alexel Studio is an independent open-source project and is not affiliated with Anthropic, OpenAI, or Google.*
