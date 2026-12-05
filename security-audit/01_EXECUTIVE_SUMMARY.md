# 01 — Executive Summary: Alexel Studio Full Security Audit

**Target**: Alexel Studio (`alexel-studio` v2.1.0, branch `main`, commit `55fe872`)  
**Repository**: `/Users/mac/Project-Alex/nozel-code`  
**Audit Date**: 2026-12-05  
**Methodology**: Multi-agent source-first defensive audit (6 specialist agents + independent security reviewer), safe static analysis, lockfile/secret scanning, and existing automated test verification (`512/522` passing, `0` ESLint/TSC errors).

---

## Overall Security Assessment

Alexel Studio demonstrates strong foundational desktop-security intent: the Electron renderer uses `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webviewTag: false`, a strict production `app://` Content Security Policy (`script-src 'self' 'wasm-unsafe-eval'`), OS-keychain-backed secret encryption (`safeStorage` with memory-only fallback), zero application telemetry, and isolated `persist:browser` tabs.

However, the audit identified **26 independently validated, deduplicated security findings** (1 Critical, 10 High, 10 Medium, 3 Low, 2 Informational) where real trust boundaries are broken in practice. The most severe issues concentrate around **missing main-process Workspace Trust enforcement** (enabling untrusted Git repositories to execute arbitrary commands via `.alexel/mcp.json`, `.venv/bin/jupyter`, `tsserver` fallback, or `.git/config`), **custom-protocol & preview/markdown sanitization bypasses**, **AI agent tool/secret isolation gaps**, **Windows-specific traversal and `cmd.exe` injection**, and **unsigned release/update supply-chain trust**.

---

## Risk Distribution (Validated Baseline Findings)

| Severity | Count | Key Finding IDs |
|---|---|---|
| **CRITICAL** | **1** | `ALEXEL-01` |
| **HIGH** | **10** | `ALEXEL-02` – `ALEXEL-11` |
| **MEDIUM** | **10** | `ALEXEL-12` – `ALEXEL-21` |
| **LOW** | **3** | `ALEXEL-22` – `ALEXEL-24` |
| **INFORMATIONAL** | **2** | `ALEXEL-25` – `ALEXEL-26` |
| **TOTAL** | **26** | All verified directly in source (0 false positives) |

---

## Most Important Risks

1. **Untrusted Repository Arbitrary Code Execution (`ALEXEL-01` — CRITICAL)**: Workspace Trust (`restricted` mode) is enforced almost exclusively in React UI, and `RISKY` omits `.alexel/mcp.json`, `.venv`, and `node_modules/typescript`. Opening an untrusted repo can trigger automatic command execution via `<root>/.alexel/mcp.json` (on BYOK/ACP chat or MCP probe), `<root>/.venv/bin/jupyter` (on viewing a notebook), workspace `tsserver` (`fallbackPath`), or crafted `.git/config`.
2. **Packaged Dev-URL Takeover & Pre-Install Markdown Sanitization Bypass (`ALEXEL-02`, `ALEXEL-03` — HIGH)**: `VITE_DEV_SERVER_URL` is honored even in packaged builds (`electron/main.ts:32`), granting arbitrary origins full preload IPC without CSP. In `src/lib/markdown.ts:27-40`, a post-DOMPurify regex and unescaped `<em>${alt}</em>` bypass DOMPurify on untrusted Open VSX extension READMEs before installation.
3. **Unsandboxed `PdfViewer` Symlink MIME Bypass & `nozelpreview://` Exfiltration (`ALEXEL-04` — HIGH)**: A repo symlink `doc.pdf -> payload.html` is served as `text/html` inside an unsandboxed `<iframe>`, while `nozelpreview://` sends `Access-Control-Allow-Origin: *` and `default-src *`, enabling workspace `.env` and cross-window file exfiltration.
4. **Untrusted Extension Binary Hijacking (`ALEXEL-05` — HIGH)**: Unanchored regexes (`/anthropic\.claude-code/i`, `/openai\.chatgpt/i`) scan `userData/extensions/` (extracted with `0o755` *before* user trust) and prioritize those binaries over system `claude`/`codex`.
5. **AI Credential & Workspace Escape Vectors (`ALEXEL-06`, `ALEXEL-07`, `ALEXEL-08`, `ALEXEL-09` — HIGH)**: Symlinks in `CLAUDE.md`/`.alexel/rules/*` and checkpoints escape workspace confinement; default-enabled FIM silently sends `.env`/key file buffers to cloud LLM providers; MCP SSE `event: endpoint` allows cross-origin SSRF & token theft; BYOK `auto` mode Bash denylist and `computeAlwaysKey` permit trivial privilege escalation.
6. **Windows Remote SSH Traversal & `cmd.exe` Injection (`ALEXEL-10` — HIGH)**: Backslashes in remote POSIX filenames traverse out of `userData/remote` on Windows, and `cmdQuote()` fails to neutralize `cmd.exe` metacharacters on `.cmd`/`.bat` shims.
7. **Unsigned Auto-Updater & Distribution (`ALEXEL-11`, `ALEXEL-19` — HIGH / MEDIUM)**: Updates verify SHA-512 only against `latest*.yml` from the same GitHub release without cryptographic signatures, binaries are unsigned across all OSes (`hardenedRuntime: false`), and Electron Fuses are unconfigured.

---

## Audit Scope & Important Limitations

- **In Scope**: Full Electron main process (`electron/`), preload scripts, React renderer (`src/`), custom protocol handlers, AI agent/MCP/FIM/BYOK drivers, DB/HTTP/Docker/Jupyter/LSP/DAP/Remote SSH/Git subsystems, extension host (`electron/exthost/`), static site (`site/`), CI/CD workflows (`.github/workflows/`), `package.json`, and `package-lock.json`.
- **Limitations**:
  - Live online advisory scanning (`npm audit` against npm registry) was intentionally skipped during audit-only discovery to obey zero-network-side-effect constraints; lockfile versions are inventoried in `06_DEPENDENCY_AUDIT.md` with exact reproduction commands.
  - Platform-specific runtime tests for Windows/Linux installers were evaluated via static analysis and packaging inspection on macOS Apple Silicon host.
  - Remediation execution (authorized separately by the project owner) is tracked in `08_REMEDIATION_ROADMAP.md` and `10_FINAL_SECURITY_REPORT.md`.
