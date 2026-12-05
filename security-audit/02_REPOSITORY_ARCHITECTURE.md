# 02 — Repository Architecture & Trust Boundaries

## 1. Technology Stack (Verified from `package.json` & `package-lock.json`)

| Layer | Technology | Exact Locked Version |
|---|---|---|
| Desktop Runtime | Electron (`contextIsolation: true`, `sandbox: true`) | `44.7.2` |
| Renderer UI | React + React DOM + Zustand + CodeMirror 6 + xterm.js 6 | React `19.3.0`, Zustand `5.0.15`, xterm `6.0.0` |
| Markdown / Sanitizer | `marked` + `dompurify` | `18.1.1` / `3.4.17` |
| Build Tooling | Vite + esbuild + TypeScript + electron-builder | Vite `8.3.4`, esbuild `0.28.2`, TS `~6.0.3`, electron-builder `26.15.3` |
| Native Modules | `node-pty`, `@parcel/watcher`, bundled `ripgrep` (`15.2.0`) | `1.1.0`, `2.6.0` |
| Database Drivers | `pg` / `pg-cursor`, `mysql2`, `mongodb`, `ioredis`, Node built-in `node:sqlite` | `8.23.1`, `3.24.6`, `6.21.0`, `5.11.1` |
| Local Services / RPC | `ws`, `typescript-language-server`, `fflate`, `prettier` | `8.22.0`, `6.0.2`, `0.8.3`, `3.9.10` |
| Testing & Linting | Vitest (`78` test files, `522` tests), ESLint | Vitest `5.0.3`, ESLint `10.13.0` |

## 2. Process & Entry-Point Architecture

```mermaid
flowchart TB
  subgraph Main["Electron Main Process (Full OS User Privileges) — electron/main.ts"]
    IPC["nozel:invoke / nozel:event\nelectron/commands.ts (184 cmds)"]
    PROTO["Custom Protocols\napp:// | nozelpreview:// | nozelext:// | nozelweb://"]
    SECRETS["Secrets Store\nsafeStorage -> userData/secrets.json (0600)"]
    SUBSYS["OS Subsystems\nPTY, FS, Git, Runner, DB, HTTP, Docker,\nRemote SSH, Jupyter, LSP, DAP, Updater"]
    AI["AI Drivers\nClaude, Codex, Antigravity, ACP, BYOK, FIM, MCP"]
    IDE["Local IDE MCP WS Server\n127.0.0.1 + ~/.claude/ide/*.lock"]
  end

  subgraph Renderer["Renderer Process (Sandboxed, No Node) — app://nozel"]
    PRELOAD["electron/preload.ts\nwindow.nozel.{invoke,on,pathForFile}"]
    UI["React 19 App (src/)\nCodeMirror, xterm, AI Panel, DB, HTTP, Notebook, Extensions"]
    IFRAMES["Sandboxed/Unsandboxed Iframes\nnozelpreview:// (HTML/PDF) & nozelweb:// (Ext Webviews)"]
  end

  subgraph BrowserTab["Embedded Browser WebContentsView — persist:browser"]
    BPRE["electron/browserPreload.ts\ndialog & inspect IPC"]
    WEBPAGE["Untrusted Web Pages (http/https)"]
  end

  subgraph ExtHost["Extension Host Child Process (ELECTRON_RUN_AS_NODE=1)"]
    EXT["Trusted Open VSX Code Extensions\nelectron/exthost/host.ts"]
  end

  UI <--> PRELOAD
  PRELOAD <--> IPC
  IFRAMES -.->|HTTP fetch / postMessage| PROTO
  UI <-->|postMessage| IFRAMES
  WEBPAGE <--> BPRE
  BPRE <-->|alexel-browser:*| Main
  Main <-->|Structured-Clone IPC| ExtHost
  Main <-->|Subprocess / HTTP / SSE| AI
  IDE <-->|127.0.0.1 WS| AI
```

## 3. Core Trust Boundaries

1. **TB-1: Untrusted Workspace / Git Repository → Main Process**: Opening a repository must not execute arbitrary code, load untrusted MCP servers, spawn workspace binaries (`.venv`, `node_modules`), or follow symlinks outside the workspace without explicit Workspace Trust.
2. **TB-2: Renderer Process (`app://nozel`) → Main Process (`electron/commands.ts`)**: Mediated by `preload.ts` (`contextBridge`) and `isTrustedSender()` on `nozel:invoke`. Security-critical state (`trustedFolders`, `trustedExts`, `allowDangerousModes`, `secrets.json`) must remain main-process authoritative.
3. **TB-3: Untrusted Content inside Renderer (Open VSX README, `.ipynb`, AI output, Preview/Webview Iframes) → Renderer DOM & Workspace Files**: Mediated by `DOMPurify`, CSP, `sandbox` attributes, and custom protocol origin isolation (`nozelpreview://`, `nozelweb://`).
4. **TB-4: Embedded Browser (`persist:browser`) → Main Process & `defaultSession`**: Mediated by separate session partition, `sandbox: true`, permission deny-all (except clipboard-write/fullscreen), and narrow `browserPreload.ts`.
5. **TB-5: AI Agents / MCP Servers / Prompt Context → Host OS & Secrets**: Mediated by permission modes (`default`/`plan`/`auto`), `secrets.ts` isolation, and tool approval prompts.
6. **TB-6: Remote Network / Update & Registry Infrastructure → Installed Binary & `userData`**: Mediated by HTTPS, checksum verification, and OS code signing/fuses.
7. **TB-7: Multi-Window & Multi-User Local OS Isolation**: Window A resources (PTY, browser tabs, agents, LSP, Jupyter, preview origins) should be isolated from Window B; `/tmp` and `userData` files should resist local multi-user tampering.
