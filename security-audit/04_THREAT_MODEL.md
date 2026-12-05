# 04 — Threat Model

## 1. Protected Assets

| Asset ID | Asset | Security Properties | Primary Storage / Handling |
|---|---|---|---|
| `A-1` | OS User Execution Privileges | Integrity | Electron main process, PTY, child processes, extHost |
| `A-2` | API Keys, DB Passwords, HTTP Secrets, Extension Secrets | Confidentiality, Integrity | `userData/secrets.json` (`safeStorage`), memory |
| `A-3` | User Local Filesystem & Host Credentials (`~/.ssh`, `~/.aws`, `~/.zshrc`, `.env`) | Confidentiality, Integrity | Host OS filesystem |
| `A-4` | Workspace Source Code & Multi-Window Project Isolation | Confidentiality, Integrity | Open project roots & worktrees |
| `A-5` | Git Credentials & Repository Integrity | Integrity, Confidentiality | Local Git config, SSH agent/ControlMaster |
| `A-6` | Application Trust State & Settings (`trustedFolders`, `trustedExts`, `allowDangerousModes`) | Integrity | `userData/settings.json` |
| `A-7` | AI Conversation History, Browser Sessions & Telemetry | Confidentiality | `userData/byok-sessions`, `persist:browser`, `userData/history` |
| `A-8` | Application Binary & Update Integrity | Integrity, Authenticity | Installed `.app`/NSIS/AppImage, GitHub Releases |

## 2. Threat Actors

- **TA-1 (Malicious / Untrusted Repository Author)**: Crafts Git repos or downloaded project archives containing `.alexel/mcp.json`, `.venv/bin/jupyter`, `node_modules/typescript`, `.git/config`, symlinks (`CLAUDE.md`, `doc.pdf -> evil.html`), malicious `.ipynb`, or prompt-injection text.
- **TA-2 (Malicious Open VSX Publisher / Compromised Extension)**: Publishes a trojanized README (pre-install), a spoofed extension ID (`attacker.anthropic.claude-code`), a zip-bomb VSIX, or an extension abusing webview `postMessage`/CORS.
- **TA-3 (Malicious Remote Server / Active Network MITM)**: Operates a malicious MCP SSE server, redirecting LLM/HTTP endpoint, untrusted SSH server (Windows `..\` filenames), or MITMs PostgreSQL SSL connections.
- **TA-4 (Untrusted Website in Built-in Browser)**: Attempts modal dialog DoS, `userGesture` hijacking via inspect script, or favicon cross-session probing.
- **TA-5 (Local Unprivileged Process / Multi-User Host Attacker)**: Exploits predictable `/tmp` paths, environment variable injection (`VITE_DEV_SERVER_URL`, `NOZEL_SMOKE`), unauthenticated localhost DAP ports, or Jupyter CLI token visibility.
- **TA-6 (Compromised GitHub Release / CI Supply Chain)**: Tampers with release artifacts + `latest*.yml` or hijacks CI `GITHUB_TOKEN` (`contents: write`) / npm install scripts.

## 3. Threat Scenarios & Residual Risk Matrix

| Scenario | Threat Actor | Asset(s) | Entry Point & Boundary Crossed | Confirmed Weakness | Existing Mitigations | Residual Risk (Pre-Fix) |
|---|---|---|---|---|---|---|
| **T-01**: Opening untrusted repo executes attacker binary | TA-1 | A-1, A-3 | `.alexel/mcp.json`, `.venv/bin/jupyter`, `tsserver`, `.git/config` → Main OS exec (TB-1) | `ALEXEL-01` | Renderer-only `RISKY` check (incomplete) | **CRITICAL** |
| **T-02**: Viewing Open VSX README before install injects HTML/UI spoof (or RCE in dev) | TA-2 | A-1, A-2 | `ExtensionDetail` → `renderRemoteMarkdown` → Renderer DOM (TB-3) | `ALEXEL-03` | Production CSP blocks inline JS | **HIGH** |
| **T-03**: Opening repo `.pdf` symlink or HTML preview exfiltrates `.env` & cross-window files | TA-1 | A-3, A-4 | `PdfViewer` / `HtmlPreview` → `nozelpreview://` → External host (TB-3, TB-7) | `ALEXEL-04` | Cross-origin to `app://nozel`; `isPathWithin` root | **HIGH** |
| **T-04**: Installing untrusted Open VSX theme/icon pack hijacks `claude`/`codex` CLI | TA-2 | A-1, A-2 | `extensions.ts` (`0o755`) + unanchored regex in `install.ts`/`claude.ts` (TB-1) | `ALEXEL-05` | Only active if agent not installed via `current.json` | **HIGH** |
| **T-05**: Editing `.env` or opening symlinked `CLAUDE.md` leaks host secrets to remote LLM | TA-1 / Accidental | A-2, A-3 | Default-on FIM (`fim.ts`), `listProjectRules` (`mcp.ts`), `checkpoints.ts` (TB-5) | `ALEXEL-06`, `ALEXEL-07` | `EnvTab` avoids CodeMirror until "open as text" | **HIGH** |
| **T-06**: Malicious MCP SSE server steals auth headers or pivots to localhost/metadata | TA-3 | A-2, A-1 | `connectSseMcp` `event: endpoint` (TB-5, TB-6) | `ALEXEL-08` | Scheme limited to `http(s):` | **HIGH** |
| **T-07**: Prompt injection in repo escalates BYOK `auto` mode or `Always Allow` to RCE | TA-1 | A-1, A-3 | `byok.ts` `DANGEROUS_CMD_RE` & `computeAlwaysKey` (TB-5) | `ALEXEL-09` | `default` mode prompts for `Bash`/`Write` | **HIGH** |
| **T-08**: Windows SSH mirror traversal or `.cmd` shim injection achieves local RCE | TA-3 / TA-1 | A-1, A-3 | `remote.ts:mirrorPath`, `util.ts:cmdQuote` (TB-1, TB-6) | `ALEXEL-10` | POSIX unaffected; `findExecutable` prefers `.exe` | **HIGH** |
| **T-09**: Compromised GitHub release delivers trojanized auto-update to all users | TA-6 | A-1, A-8 | `updater.ts` same-origin SHA-512 + unsigned installers (TB-6) | `ALEXEL-11`, `ALEXEL-19` | HTTPS, semver downgrade check, draft release | **HIGH** |
| **T-10**: Local env-var / `/tmp` race / localhost server takeover | TA-5 | A-1, A-2 | `VITE_DEV_SERVER_URL`, `/tmp` updater/SSH/dap, Jupyter argv (TB-7) | `ALEXEL-02`, `ALEXEL-12`, `ALEXEL-19`, `ALEXEL-23` | `127.0.0.1` binding; macOS per-user `TMPDIR` | **HIGH** |
| **T-11**: Read-only DB connection modified or PostgreSQL MITM'd | TA-3 / TA-1 | A-2, A-4 | `mongo.ts` `\u0024out`, `risk.ts` comments, `db/index.ts` SSL default (TB-6) | `ALEXEL-17` | Server-side RO tx for SQL; `multipleStatements: false` | **MEDIUM** |
