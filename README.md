<p align="center">
  <img src="build/icon.svg" alt="Alexel Studio" width="92" height="92" />
</p>

<h1 align="center">Alexel Studio</h1>

<p align="center">
  Free, open-source code editor with Claude Code, Codex, Gemini, and Antigravity built in.<br/>
  Run official CLI agents alongside a real terminal, LSP, DAP debugger, and line-by-line diff review.
</p>

<p align="center">
  <a href="https://github.com/Nozella-Alexiee/alexel-studio/releases/latest"><img src="https://img.shields.io/badge/release-v2.5.0-38BDF8?style=flat" alt="Latest Release" /></a>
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
  <img src="docs/screenshots/agent.jpg" alt="Alexel Studio interface with agent diff review" width="100%" />
</p>

Alexel Studio is an Electron + CodeMirror 6 editor built for working with autonomous coding agents without giving up control of your working tree.

- **Bring your own accounts**: Sign in directly with your Claude, OpenAI, or Google account. No API markup, no intermediary proxy.
- **Granular diff & command approval**: Every file edit and shell command is shown as an inline/side-by-side diff card before touching disk. Accept or reject per chunk, or allow commands for the current session only.
- **Per-message checkpoints**: Every prompt snapshots your working tree. Roll back to before any message in one click; files created during that turn are moved to the OS Trash.
- **Batteries included**: Native PTY terminal (`node-pty` / ConPTY), LSP, DAP debugger, Open VSX extensions, database & HTTP clients, Docker panel, Jupyter notebooks, and Remote SSH.
- **Zero telemetry**: No analytics, crash reporting, or tracking. Network requests go straight from your machine to your chosen provider.

---

## Supported AI Agents

Native drivers for major coding agents plus a stdio bridge for any **Agent Client Protocol (ACP)** agent:

| Agent | Provider | Account / Auth | Protocol | Permission Modes |
|---|---|---|---|---|
| **Claude Code** | Anthropic | Claude Pro / Team / Max | Stream-JSON CLI | Ask first, Edit automatically, Plan |
| **Codex** | OpenAI | ChatGPT Plus or OpenAI Key | `codex app-server` (JSON-RPC) | Ask first, Auto in folder, Read-only |
| **Gemini** | Google | Google Account or Gemini Key | ACP (stdio) | Agent-defined modes |
| **Antigravity** | Google | Google Account | `agy` CLI Stream-JSON | Edit automatically, Plan, Strict |
| **Any ACP Agent** | Community | Provider-specific | ACP (stdio) | Configurable in Settings |

Type `@problems`, `@terminal`, `@git-diff`, `@open-editors`, or `@db` in any prompt to attach live IDE context. Slash commands (`/compact`, etc.) pass through to the agent untouched.

Model-specific options (such as effort levels and Ultracode) sync from the selected model, and dangerous modes like *Skip all permissions* stay hidden until explicitly enabled in Settings.

---

## Features

### Debugger (DAP)

<p align="center">
  <img src="docs/screenshots/debug.jpg" alt="Multi-language DAP debugger" width="90%" />
</p>

Built on the **Debug Adapter Protocol** with conditional breakpoints, call stacks, variable watch, and an interactive Debug Console:

- **Python** (`debugpy`), **Node.js / TypeScript** (`js-debug`), **C / C++ / Rust** (`codelldb`), and **Go** (`delve`).
- Agents can attach to active debug sessions to inspect runtime exceptions.

### Extensions & Language Servers

<p align="center">
  <img src="docs/screenshots/ext.jpg" alt="Open VSX extension marketplace" width="90%" />
</p>

- **Open VSX Registry**: Browse 20,000+ extensions with sorting, pagination, README/changelog/version views, and project recommendations.
- **Up-front capability labels**: Extensions are marked as **Full** (themes, icons, snippets, grammars) or **Runs code (experimental)** before download. Code-running extensions execute in a separate extension host after you grant trust. Verified with Prettier, ESLint, Red Hat YAML, Prisma, Error Lens, Todo Tree, REST Client, and Code Spell Checker.
- **Built-in formatting & LSP**: Prettier (`Shift+Alt+F`) is bundled for JS/TS, JSON, CSS/SCSS/Less, HTML, Markdown, and YAML (respects `.prettierrc`, optional format-on-save). One-click SHA-256 verified language servers for YAML, Prisma, and Dockerfile.

### Themes & Editor

<p align="center">
  <img src="docs/screenshots/light.jpg" alt="Light theme" width="90%" />
</p>

- **8 WCAG AA themes**: Studio (Dark & Light), Aurora, Zen, Control Room, Antartika, Tuxedo, and Kawanan, plus the reactive mascot (Nozi).
- **Editor & Git**: Indent guides, bracket pair colors, Emmet, color picker, sticky scroll, pinned tabs, split terminals (`powershell.exe` ConPTY on Windows; POSIX PTY on macOS/Linux), PDF preview, hex viewer, multi-root `.code-workspace`, settings profiles, and Workspace Trust.
- **Git**: Stash, fetch, merge/rebase/cherry-pick/revert with conflict banner, branch/tag management, gutter stage/revert, inline blame, commit graph, and AI commit messages (with automatic `.env`/secret/lockfile filtering).

### Built-in Dev Tools

- **Database**: PostgreSQL, MySQL/MariaDB, SQLite, MongoDB, and Redis with table editing, `.sql` execution (`Mod+Enter`), schema autocomplete, ER diagrams, OS keychain password encryption, and risky-query checks.
- **HTTP client**: `.http`/`.rest` files, environments, encrypted secrets, cURL import/export, and request builder.
- **Docker & `.env`**: Container/compose panel and `.env` table editor with `.gitignore` warnings.
- **Notebooks, Browser & Remote SSH**: Jupyter `.ipynb` with a local kernel, an isolated dev-server browser tab with DevTools/device presets, and lightweight Remote SSH file browsing/terminals via your local `ssh` config.
- **Updates**: In-app updater (**Settings → Check now**) downloads SHA-512 verified installers from GitHub Releases (macOS, Windows, Linux AppImage; deb/rpm update via `apt`/`dnf`).

### Known Limitations

- No full remote development yet (remote file browsing, search, & Git via SSH are supported; remote LSP daemon is planned for v3.0.0)
- No real-time multiplayer collaboration yet (planned for v3.0.0; encrypted Settings & Skills Sync via GitHub Gist / Private Git is supported)
- macOS and Windows binaries are currently unsigned
- UI is available in English and Indonesian only
- Extension API is partial, so some VS Code extensions only work partially

---

## Architecture

```mermaid
flowchart TD
    subgraph UI["Renderer Process (Electron + CodeMirror 6 + Zustand)"]
        Editor["CodeMirror 6 Editor & Tabs"]
        AgentUI["Agent Composer & Diff Cards"]
        TerminalUI["xterm.js Terminal"]
        ThemeEngine["Theme Engine"]
    end

    subgraph IPC["Whitelisted IPC Bridge (Context Isolation)"]
        Events["Agent Event Stream (JSON-RPC)"]
        FSBridge["File System & Diff Service"]
        PtyBridge["PTY Stream Bridge"]
    end

    subgraph Main["Node.js Main Process"]
        AgentRouter["Agent Router"]
        LSPManager["LSP Hub"]
        DAPManager["DAP Host"]
        CheckpointEngine["Checkpoint Engine"]
        ProcessTree["Process Tree Killer"]
    end

    subgraph Drivers["External Agents & Shell"]
        Claude["Claude Code (Stream-JSON)"]
        Codex["OpenAI Codex (JSON-RPC)"]
        Gemini["Google Gemini (ACP)"]
        Antigravity["Google Antigravity (agy CLI)"]
        NativePTY["ConPTY / node-pty"]
    end

    UI <--> IPC
    IPC <--> Main
    AgentRouter --> Claude
    AgentRouter --> Codex
    AgentRouter --> Gemini
    AgentRouter --> Antigravity
    Main --> NativePTY
    Main --> LSPManager
    Main --> DAPManager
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
| Command Palette | `⌘ ⇧ P` | `Ctrl + Shift + P` |
| Quick Open File | `⌘ P` | `Ctrl + P` |
| Toggle AI Agent Panel | `⌘ ⎋` | `Ctrl + Esc` |
| Inline AI Edit | `⌘ K` | `Ctrl + K` |
| Toggle Terminal | `Ctrl + \`` | `Ctrl + \`` |
| Start / Continue Debug | `F5` | `F5` |

---

## Build from Source

Requires **Node.js** 20/22 LTS, **npm** 10+, **Python 3**, and C++ build tools (for `node-pty`).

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
├── electron/       # Electron main process (agents, DAP, LSP, PTY, git, runner)
├── public/         # Static public assets
├── scripts/        # Build and release helper scripts
├── site/           # Product website (alexel-studio.netlify.app)
├── src/            # Renderer process (React 19, CodeMirror 6, Zustand)
├── package.json
└── vite.config.ts
```

---

## License

Licensed under the [MIT License](LICENSE).

*Claude Code is a trademark of Anthropic PBC. ChatGPT and Codex are trademarks of OpenAI. Gemini and Antigravity are trademarks of Google LLC. Alexel Studio is an independent open-source project and is not affiliated with Anthropic, OpenAI, or Google.*
