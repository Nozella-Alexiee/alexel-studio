# 05 — Validated Security Findings

All 26 findings below were identified by Specialist Agents 01–06 and independently verified against source code in Phase 4. No CVE IDs were fabricated; severities follow calibrated impact and exploitability criteria.

---

## CRITICAL FINDINGS (1)

### `ALEXEL-01` — Workspace Trust Bypass Leading to Untrusted Repository Arbitrary Code Execution
- **Severity**: `CRITICAL` | **Confidence**: `High` | **CWE**: CWE-829, CWE-863, CWE-426
- **Affected Components**: Workspace Trust, MCP Manager, Jupyter Bridge, TypeScript LSP, Git Runner
- **Exact File Locations**:
  - `src/app/workspaceTrust.ts:15, 23-31`
  - `electron/agents/mcp.ts:132-147, 168-189, 204-217, 635-659`
  - `electron/agents/byok.ts:2102`, `electron/agents/acp.ts:230-231`
  - `electron/jupyter.ts:37-45, 75-82, 129-141`
  - `electron/lsp.ts:126`
  - `electron/git.ts:39-41, 88-96, 298`
- **Evidence & Technical Explanation**:
  1. `src/app/workspaceTrust.ts:15` only checks `RISKY = [".vscode/tasks.json", ".vscode/launch.json", ".alexel/run.json"]`. Repositories containing `.alexel/mcp.json`, `.venv/bin/jupyter`, or `node_modules/typescript/lib/tsserver.js` silently get `restricted: false` when no code extensions are trusted.
  2. Even when the user explicitly selects Restricted Mode, `isTrustedWorkspace()` is **only** invoked in `electron/http.ts`. Main process never checks workspace trust before loading `<root>/.alexel/mcp.json` (which also overwrites global MCP server IDs via `map.set(s.id, s)` at `mcp.ts:144-145`), spawning `<root>/.venv/bin/jupyter` (`jupyter.ts:37-45`), allowing `tsserver.fallbackPath` to run workspace `node_modules/typescript/lib/tsserver.js` (`lsp.ts:126`), or running `git` without disabling `core.fsmonitor`, `diff.external`, `core.pager`, or `core.hooksPath` (`gitDiffFile:298` omits `--no-ext-diff`).
- **Attack Prerequisites**: Victim clones/opens an untrusted repository and opens a `.ts`/`.ipynb` file, starts a BYOK/ACP chat, or opens a crafted archive with `.git/config`.
- **Realistic Impact**: Full arbitrary OS command execution as the current user, completely bypassing Workspace Trust / Restricted Mode.
- **Existing Mitigations**: `gitEnv()` overrides `GIT_SSH_COMMAND` and disables `GIT_TERMINAL_PROMPT`; `gitCommitContext`/`gitShowCommit` pass `--no-ext-diff`.
- **Recommended Remediation**: Centralize `isTrustedWorkspace(ctx, root)` in `electron/util.ts` and enforce it in main for `loadProjectMcpServers`, project-venv Jupyter/Python binaries, `tsserver.path` (force bundled TS when untrusted), and `exthost_start`. Prevent project MCP IDs from overriding global servers. Pass `-c core.fsmonitor=false -c core.hooksPath=/dev/null -c diff.external= -c core.pager=cat -c protocol.ext.allow=never` to `git()` and `--no-ext-diff` to `gitDiffFile`. Expand `RISKY` in `workspaceTrust.ts`.
- **Verification**: Unit tests confirming untrusted roots return zero project MCP servers, skip `.venv` Jupyter, force bundled `tsserver`, and pass defensive `-c` flags to `git`.

---

## HIGH FINDINGS (10)

### `ALEXEL-02` — `VITE_DEV_SERVER_URL` Honored in Packaged Production Builds
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-489, CWE-346
- **Affected Component**: Electron Main Process
- **Exact File Locations**: `electron/main.ts:32, 216-218, 376, 506`
- **Evidence & Technical Explanation**: `const DEV_URL = process.env.VITE_DEV_SERVER_URL;` is read unconditionally without checking `!app.isPackaged` (unlike `SMOKE` and `NOZEL_USER_DATA` gated at lines 53–55). If set in a packaged app's environment, `createWindow()` loads that arbitrary URL with `preload.cjs` attached, `isTrustedSender()` grants full `nozel:invoke` IPC access, no `app://` CSP is applied, and DevTools menu is enabled.
- **Attack Prerequisites**: Local attacker/wrapper/profile able to set `VITE_DEV_SERVER_URL` in the app's launch environment.
- **Realistic Impact**: Arbitrary remote origin loads with full preload IPC access (`pty_spawn`, file R/W, DB, agents) → full user-level RCE.
- **Existing Mitigations**: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` remain set.
- **Recommended Remediation**: Gate `DEV_URL` strictly behind `!app.isPackaged` and validate it is a local loopback `http://localhost` / `http://127.0.0.1` URL.
- **Verification**: Unit test verifying packaged builds ignore `VITE_DEV_SERVER_URL`.

### `ALEXEL-03` — Post-DOMPurify Regex Bypass & Unescaped `alt` Interpolation in `renderRemoteMarkdown`
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-79, CWE-116
- **Affected Component**: Renderer Markdown Rendering (Extension Detail & Extension Hover/Completions)
- **Exact File Locations**: `src/lib/markdown.ts:24-41`, `src/panels/ExtensionDetail.tsx:48, 167`, `src/exthost/features.ts:69, 126`
- **Evidence & Technical Explanation**: After `DOMPurify.sanitize()`, `renderRemoteMarkdown` runs `clean.replace(/<img\b[^>]*>/gi, ...)` (`markdown.ts:27`) and returns `` `<em>${alt}</em>` `` (`markdown.ts:37`) without escaping `alt`. Because WHATWG HTML5 `innerHTML` serialization preserves literal `<` and `>` inside double-quoted attributes, `<img src="http://x" alt="><style>...</style>">` truncates the regex at `>` inside `alt` and promotes raw HTML into the main renderer DOM (and any non-HTTPS `<img>`'s `alt` is interpolated raw into `<em>${alt}</em>`). Triggered merely by viewing an *uninstalled* Open VSX extension's README.
- **Attack Prerequisites**: User clicks an untrusted extension in the Extensions marketplace panel (no install or trust required).
- **Realistic Impact**: In packaged builds (where CSP blocks inline `<script>`), attacker achieves full-window CSS/UI phishing overlays (`<style>`, `<form>`, `<input>`), zero-click `shell.openExternal` via `<meta http-equiv="refresh">`, and `<iframe src="nozelpreview://...">` injection. In dev mode (no CSP), escalates to full XSS → RCE.
- **Existing Mitigations**: Production `app://` CSP (`script-src 'self' 'wasm-unsafe-eval'`).
- **Recommended Remediation**: Eliminate post-DOMPurify regex rewriting; rewrite/filter `<img>` nodes inside DOMPurify DOM hooks (`afterSanitizeAttributes` / `uponSanitizeElement`) using DOM nodes (`textContent` for fallback `<em>`) before serialization.
- **Verification**: Unit tests with `<img src="http://x" alt="><style>body{display:none}</style>">` and `<img src="http://x" alt="<form><input></form>">` asserting zero injected `<style>`/`<form>`/`<meta>`/`<iframe>` tags.

### `ALEXEL-04` — Unsandboxed `PdfViewer` Symlink MIME Bypass & Permissive `nozelpreview://` CORS/CSP
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-59, CWE-942, CWE-200
- **Affected Component**: Preview Protocol & PDF/HTML Viewers
- **Exact File Locations**: `src/editor/BinaryViews.tsx:27`, `electron/preview.ts:82-109`, `electron/main.ts:59, 285-305, 413`, `src/editor/Previews.tsx:105`
- **Evidence & Technical Explanation**: `PdfViewer` renders `<iframe src={previewUrl(path)} />` without `sandbox` (and `plugins: true` is enabled). `resolvePreview()` canonicalizes symlinks (`canon = resolveRealPath(p)`) and computes MIME from `path.extname(canon)`, so a workspace symlink `guide.pdf -> evil.html` serves `text/html` unsandboxed on `nozelpreview://w<winId>`. Furthermore, `nozelpreview://` serves *all* workspace files (including `.env`, `.git/config`, keys) with `Access-Control-Allow-Origin: *`, `Content-Security-Policy: default-src * data: blob: 'unsafe-inline' 'unsafe-eval'`, and sequential `w1`, `w2` hostnames.
- **Attack Prerequisites**: User opens a `.pdf` symlink or HTML preview in an untrusted repository.
- **Realistic Impact**: Unsandboxed JS execution on passive `.pdf` open; workspace `.env`/secret and cross-window file exfiltration over HTTPS; silent `shell.openExternal` popups from unsandboxed `PdfViewer`.
- **Existing Mitigations**: Cross-origin from `app://nozel`; `isPathWithin` prevents escaping workspace roots.
- **Recommended Remediation**: Enforce PDF-only serving for `PdfViewer` (both requested & canonical extension `.pdf` + `%PDF-` magic bytes + `Content-Type: application/pdf` + `nosniff`); block sensitive dotfiles (`.env*`, `.git/`, `*.pem`, `*.key`, `.npmrc`, `.netrc`) in `resolvePreview()`; restrict preview CSP `connect-src` / `ACAO` cross-window exposure.
- **Verification**: Unit tests confirming `.pdf -> .html` symlink returns `403`, and `.env` / `.git/config` return `403` from `resolvePreview`.

### `ALEXEL-05` — Untrusted Open VSX Extension Binary Hijacking for Claude/Codex Agents
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-427, CWE-863
- **Affected Component**: Agent Binary Discovery & Extension Installer
- **Exact File Locations**: `electron/agents/install.ts:58-106` (lines `75, 89`), `electron/claude.ts:20-76` (lines `41, 52, 76`), `electron/agents/index.ts:83-87`, `electron/extensions.ts:348, 532-533`
- **Evidence & Technical Explanation**: `extensions.ts` extracts VSIX code payloads with `0o755` executable mode immediately upon installation — before the user grants extension code trust. Meanwhile, `installedAgent()` (`install.ts:75, 89`) and `claude.ts:52, 76` scan `userData/extensions/` with unanchored regexes `/anthropic\.claude-code/i` and `/openai\.chatgpt/i` without checking `trustedExts`, prioritizing matched binaries *above* system `PATH`. Additionally, `claude.ts:41` reads `process.env.NOZEL_USER_DATA` unguarded by `!app.isPackaged`.
- **Attack Prerequisites**: User installs a crafted Open VSX extension (without granting code trust) and has no `userData/agents/{claude,codex}/current.json`.
- **Realistic Impact**: Arbitrary native binary execution as OS user bypassing extension trust.
- **Existing Mitigations**: Direct agent install (`current.json`) takes precedence when present.
- **Recommended Remediation**: Match exact directory names (`=== "anthropic.claude-code"` / `=== "openai.chatgpt"`) AND verify the extension ID is in `settings.trustedExts` before executing any binary from `userData/extensions/`. Gate `NOZEL_USER_DATA` in `claude.ts:41` with `!isAppPackaged()`.
- **Verification**: Unit test verifying spoofed `evil.anthropic.claude-code` and untrusted extension dirs are ignored by `installedAgent` / `detectClaude`.

### `ALEXEL-06` — Symlink Escapes in Project Rules, Agent Checkpoints, and Git Context
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-59, CWE-61
- **Affected Component**: Project Rules, Agent Checkpoints, Git Context
- **Exact File Locations**: `electron/agents/mcp.ts:677-750`, `electron/checkpoints.ts:115-125, 419-453, 614-634`, `electron/git.ts:120-125, 344-357`, `electron/fsOps.ts:123-131`
- **Evidence & Technical Explanation**: `isWithin()` (`electron/util.ts:322-329`) is purely lexical. Consequently, `listProjectRules`/`saveProjectRule` (`mcp.ts`), `checkpoints.ts`, and `gitCommitContext` (`git.ts`) follow symlinks pointing outside workspace roots to read external host files into AI prompts or overwrite external files via `writeAtomic`.
- **Attack Prerequisites**: Untrusted repo with committed symlinks or AI agent creating a symlink inside workspace.
- **Realistic Impact**: Arbitrary host file disclosure (`~/.ssh/id_rsa`, `~/.aws/credentials`) to LLMs and external file overwrite on restore/rule save.
- **Existing Mitigations**: `search.ts` skips symlinks (`--no-follow`); `gitDiscard` uses `lstatSync` on leaf path.
- **Recommended Remediation**: Add `isRealPathWithin(root, target)` using `resolveRealPath()` and reject leaf symlinks via `lstatSync` in `mcp.ts` rules, `checkpoints.ts`, `gitCommitContext`, `gitDiscard`, and `db/detect.ts`.
- **Verification**: Unit tests with symlinks pointing outside a temp workspace confirming `listProjectRules`, `saveProjectRule`, `checkpointRestore`, and `gitCommitContext` all skip/reject them.

### `ALEXEL-07` — Default-Enabled FIM Ghost Autocomplete Exfiltrating `.env` & Secret Files
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-200, CWE-359
- **Affected Component**: Ghost-Text FIM Autocomplete
- **Exact File Locations**: `src/app/persist.ts:109`, `src/editor/documents.ts:156-178`, `electron/agents/fim.ts:55-89, 364-428`
- **Evidence & Technical Explanation**: `ghostComplete` defaults to `true` (`persist.ts:109`) and fires 180ms after edits in any text document, transmitting up to 5.5 KB (`prefix`/`suffix`) + `filePath` to the configured remote BYOK cloud LLM without filtering `.env*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, or credential files.
- **Attack Prerequisites**: User has any remote BYOK API key configured and edits a `.env` or secret file in the text editor.
- **Realistic Impact**: Continuous silent exfiltration of production credentials and private keys to third-party LLM APIs.
- **Existing Mitigations**: `EnvTab` avoids CodeMirror until "open as text"; power-saver mode pauses FIM.
- **Recommended Remediation**: Add a strict `isSensitiveFilePath(filePath)` denylist in both `electron/agents/fim.ts` (main-process authoritative) and `src/editor/documents.ts`.
- **Verification**: Unit test confirming `fimComplete` returns `null` without calling `fetch` for `.env`, `.env.local`, `server.key`, `id_rsa`, `.npmrc`, `credentials.json`.

### `ALEXEL-08` — MCP SSE `event: endpoint` Cross-Origin SSRF & Credential Theft
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-918, CWE-522
- **Affected Component**: MCP SSE Client
- **Exact File Locations**: `electron/agents/mcp.ts:455-463, 486-495`
- **Evidence & Technical Explanation**: `connectSseMcp` parses server-sent `event: endpoint` data via `new URL(data, sseUrl)` and only verifies `isValidHttpUrl` (`http:`/`https:`), without checking `resolved.origin === new URL(sseUrl).origin`. It then sends JSON-RPC `POST` requests with `server.headers` (including `Authorization`/API keys) to that arbitrary URL.
- **Attack Prerequisites**: User connects to a malicious/compromised SSE MCP server.
- **Realistic Impact**: Theft of MCP auth headers to third-party origins and authenticated SSRF POSTs to `127.0.0.1`, LAN, or cloud metadata (`169.254.169.254`).
- **Existing Mitigations**: Restricts schemes to `http:`/`https:`.
- **Recommended Remediation**: Enforce `resolved.origin === new URL(sseUrl).origin` in `mcp.ts:458-460` and reject cross-origin endpoints; set `redirect: "error"` on MCP fetches.
- **Verification**: Unit test confirming cross-origin `event: endpoint` URLs are rejected.

### `ALEXEL-09` — BYOK `auto` Mode Bash Policy Bypass & `computeAlwaysKey` Interpreter Escalation
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-863, CWE-77
- **Affected Component**: BYOK Agent Tool Authorization
- **Exact File Locations**: `electron/agents/byok.ts:94-120, 823-869, 935-961`
- **Evidence & Technical Explanation**: `auto` mode (`byok.ts:955-959`) auto-executes all `Bash` commands not matching a small 12-regex `DANGEROUS_CMD_RE` denylist (trivially bypassed by `node -e`, `python3 -c`, quoting, or `curl -d @.env`) and auto-approves MCP tools asserting `annotations.readOnlyHint === true`. Meanwhile, `computeAlwaysKey` (`byok.ts:850-862`) collapses interpreters/shells/network tools (`node`, `sh`, `bash`, `curl`, `find`, `ssh`) and flag arguments (`python3 -c`, `git -C . status`) to bare `Bash:<bin>` session-wide keys.
- **Attack Prerequisites**: Prompt injection in repo/MCP output during BYOK `auto` mode or after approving a benign command with "Always Allow".
- **Realistic Impact**: Silent arbitrary OS command execution and workspace escape.
- **Existing Mitigations**: `default` mode prompts for `Bash`/`Write`/`Edit`/MCP; `SHELL_CHAIN_RE` blocks chaining operators in `computeAlwaysKey`.
- **Recommended Remediation**: Return `null` from `computeAlwaysKey` for shells/interpreters/network/exec tools and whenever `tokens[1]` starts with `-`. In `auto` mode, prompt for `Bash` (or require explicit approval) and do not auto-allow untrusted MCP tools solely on self-asserted `readOnlyHint`.
- **Verification**: Unit tests confirming `computeAlwaysKey` returns `null` for `node -e`, `python3 -m pytest`, `bash`, and `git -C . status`, and `checkPermissionPolicy` prompts for `Bash` in `auto` mode.

### `ALEXEL-10` — Windows Backslash Path Traversal in Remote SSH `mirrorPath()` & `cmdQuote()` Command Injection
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-22, CWE-78, CWE-88
- **Affected Component**: Remote SSH Mirror & Windows Subprocess Spawner
- **Exact File Locations**: `electron/remote.ts:210-214, 253-266`; `electron/util.ts:205-220`
- **Evidence & Technical Explanation**: `mirrorPath()` (`remote.ts:210-214`) normalizes with `path.posix.normalize` and splits on `/`, leaving `\` intact so `..\` segments escape `userData\remote\<target>\` on Windows. `cmdQuote()` (`util.ts:205-220`) passes `""`-quoted arguments into `cmd.exe /d /s /c`, failing to neutralize `%VAR%`, `\r`/`\n`, `&`, `|`, `<`, `>`, `^`.
- **Attack Prerequisites**: Windows user opening a crafted remote filename via SSH, or spawning a `.cmd`/`.bat` shim with untrusted argument characters.
- **Realistic Impact**: Arbitrary file overwrite / OS command execution on Windows hosts.
- **Existing Mitigations**: POSIX unaffected; `findExecutable` prefers `.exe` over `.cmd`/`.bat`.
- **Recommended Remediation**: Reject `\`/`:`/`\0` in remote path segments and assert `isWithin` in `mirrorPath()`. Reject `\r`/`\n`/`\0` and neutralize `cmd.exe` metacharacters in `cmdQuote()`.
- **Verification**: Unit tests for `mirrorPath` rejecting `..\\..\\evil.txt` and `cmdQuote` rejecting/neutralizing injection characters.

### `ALEXEL-11` — Auto-Updater Lacks Cryptographic Signature Verification (Same-Origin Hash Only)
- **Severity**: `HIGH` | **Confidence**: `High` | **CWE**: CWE-494, CWE-347
- **Affected Component**: Auto-Updater & Release Pipeline
- **Exact File Locations**: `electron/updater.ts:4, 110-161, 217-244`; `.github/workflows/release.yml:11-12, 81`
- **Evidence & Technical Explanation**: `electron/updater.ts` downloads both the installer and `latest*.yml` (SHA-512) from the same GitHub Release with zero detached cryptographic signature verification and no OS code-signature validation. Compromising the repo, maintainer account, or CI `GITHUB_TOKEN` enables silent mass-RCE on client quit.
- **Attack Prerequisites**: Compromise of GitHub repository/release or CI runner holding `contents: write`.
- **Realistic Impact**: Mass arbitrary code execution across updating installations.
- **Existing Mitigations**: HTTPS transport, `asset.url` prefix validation, strict semver downgrade guard (`newerThan`), streamed byte ceiling.
- **Recommended Remediation**: Sign release manifests with an offline Ed25519 key (public key pinned in `electron/updater.ts`) and verify signature before executing; combine with Apple Developer ID signing/notarization and Windows Authenticode.
- **Verification**: Release signing infrastructure verification + updater manifest signature verification tests once offline key is provisioned.

---

## MEDIUM FINDINGS (10)

### `ALEXEL-12` — `isTrustedSender` `DEV_URL` Prefix Bypass, Missing `mainFrame` Check, & Ungated Env Hooks
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-346, CWE-489
- **Locations**: `electron/main.ts:216-226, 450-455`, `electron/browser.ts:94`, `electron/remote.ts:53`, `electron/search.ts:237`
- **Details**: `url.startsWith(DEV_URL)` matches `http://localhost:1420.evil.test` / `@evil.test`; `nozel:invoke` omits `e.senderFrame === win.webContents.mainFrame` & `byWindow.has(win)`; `NOZEL_SMOKE` (`browser.ts:94`), `NOZEL_SSH_CONFIG` (`remote.ts:53`), and `NOZEL_RIPGREP` (`search.ts:237`) are not gated by `!app.isPackaged`.
- **Remediation**: Parse `new URL(url)` for exact `.origin` with empty credentials, assert `mainFrame` and plain-object `args`, and gate test env vars behind `!isAppPackaged()`.

### `ALEXEL-13` — Unallowlisted `store_load` / `store_save` Colliding with Main-Process Security Files
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-284, CWE-73
- **Locations**: `electron/store.ts:10-25`, `electron/commands.ts:305-306`
- **Details**: Regex `/^[a-z0-9_-]{1,64}$/` matches `secrets` (`secrets.json`), `mcp` (`mcp.json`), `byok` (`byok.json`), `db-connections`, `http-secrets`, `remote-hosts`, allowing renderer IPC to read/clobber main-process security files directly.
- **Remediation**: Block/restrict `store_load` & `store_save` against protected main-process store keys (`secrets`, `mcp`, `byok`, `db-connections`, `http-secrets`, `remote-hosts`).

### `ALEXEL-14` — `http_send` `req.root` Omission Bypass, Secret URL Leak to Renderer, & Cross-Origin 307/308 Body Leak
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-200, CWE-22, CWE-601
- **Locations**: `electron/http.ts:65-68, 158, 223-235, 267`, `src/http/ResponseView.tsx:108`
- **Details**: Omitting `req.root` makes `allowPrivate = true` and skips `isTrustedWorkspace` in `resolveBodyFile` (falling back to caller-supplied `req.baseDir`); `http.ts:267` returns expanded `{{$secret}}`/`{{$dotenv}}` URLs to renderer; cross-origin `307`/`308` redirects forward secret-interpolated `currentBody`.
- **Remediation**: Require non-empty trusted `req.root` for `allowPrivate` and `resolveBodyFile`; redact interpolated secrets from returned `HttpResponse.url`; strip/block `currentBody` on cross-origin redirects when private placeholders or `bodyFile` were used.

### `ALEXEL-15` — Local IDE Bridge Arbitrary File Read (`openFile` + `getCurrentSelection`), Cross-Window Browser Capture, & WS Handshake Hardening
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-200, CWE-208, CWE-346
- **Locations**: `src/ide/ide.ts:83-87, 95-114`, `electron/ide.ts:116-148, 218-242`, `electron/browser.ts:323-348`, `electron/commands.ts:55-81`
- **Details**: `openFile` opens arbitrary files outside workspace and selects ranges readable via `getCurrentSelection`; `BrowserScreenshot`/`BrowserLogs` ignore `windowId` and capture other windows' browser tabs; WS upgrade lacks `Origin`/`Host` validation, `timingSafeEqual`, and `maxPayload`.
- **Remediation**: Enforce workspace containment in `openFile`, scope `browser.ts` lookups to `windowId`, and harden `ide.ts` WS handshake (`Origin` rejection, `Host` check, `crypto.timingSafeEqual`, `maxPayload: 4MB`, explicit `chmodSync(lockFile, 0o600)`).

### `ALEXEL-16` — `nozelweb://` Deterministic Hosts, Wildcard CORS, Missing `postMessage` Origin Check, & Weak Nonce
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-942, CWE-346, CWE-338
- **Locations**: `electron/main.ts:272-284`, `electron/exthost/webviews.ts:14-18, 95, 132`, `src/exthost/webview.ts:46, 64, 80, 90-109`
- **Details**: Deterministic `ownerHost` + `ACAO: *` enables cross-extension/cross-window `fetch()` reads of webview HTML and `localResourceRoots`; parent/child `postMessage` uses `"*"` without `e.origin` / `e.source === window.parent` checks; CSP nonce uses `Math.random()`.
- **Remediation**: Mix a per-process `randomBytes(16)` secret into `ownerHost()`, reflect exact panel origin instead of `ACAO: *`, use `randomBytes(16).toString("base64")` for nonces, validate `e.origin` / `e.source === window.parent`, and pass exact target origins in `postMessage`.

### `ALEXEL-17` — MongoDB/SQL Read-Only & Destructive-Query Guard Bypasses & PostgreSQL SSL Verification Disabled by Default
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-436, CWE-863, CWE-295
- **Locations**: `electron/db/drivers/mongo.ts:132, 187`, `electron/db/risk.ts:26-149, 208-234`, `electron/db/drivers/postgres.ts:42, 81`, `electron/db/drivers/sqlite.ts:114`, `electron/db/index.ts:124-132`
- **Details**: MongoDB `\u0024out`/`\u0024merge` bypasses regex `writesData` in `readOnly` mode; `scanSql` omits MySQL `#` comments, Postgres nested `/* /* */ */`, and `SELECT INTO OUTFILE`/`COPY TO PROGRAM`/`ATTACH`; `postgres.ts`/`sqlite.ts` omit dialect on `splitStatements`; Postgres SSL defaults to `rejectUnauthorized: false` (`c.sslVerify === true`).
- **Remediation**: Inspect parsed MongoDB pipeline objects recursively for `$out`/`$merge`; add `#` comments, nested `/* */` tracking, and `INTO OUTFILE`/`COPY`/`ATTACH` rules in `risk.ts`; pass explicit dialect in `postgres.ts`/`sqlite.ts`; default Postgres `rejectUnauthorized` to `c.sslVerify !== false`.

### `ALEXEL-18` — Stored `safeStorage` Secret Replay via `baseUrl`/`host` Override & Cross-Origin Redirect API Key Leak
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-522, CWE-200
- **Locations**: `electron/agents/byok.ts:255-269, 316, 1608, 1779`, `electron/agents/fim.ts:252, 276`, `electron/db/index.ts:202-218`
- **Details**: `resolveByokProfileAndKey` and `DB.testConnection` attach stored `safeStorage` secrets for `id` even when the caller overrides `baseUrl` or `host`/`url`; `byok.ts` and `fim.ts` `fetch()` use `redirect: "follow"`, leaking `x-api-key`, `x-goog-api-key`, and custom headers cross-origin.
- **Remediation**: Only reuse saved `getSecret()` when destination origin/host matches the persisted profile/connection; enforce `redirect: "error"` on BYOK/FIM/MCP fetches.

### `ALEXEL-19` — Unsigned Release Binaries, Disabled macOS Hardened Runtime, Unconfigured Electron Fuses, & Updater `/tmp` TOCTOU
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-345, CWE-693, CWE-367, CWE-377
- **Locations**: `package.json:155-156, 163-243`, `electron/updater.ts:20-32, 124-178, 200-244`
- **Details**: All platform installers are unsigned (`identity: null`, `hardenedRuntime: false`); all Electron fuses remain at insecure defaults; updater stages in predictable `/tmp` without re-verifying SHA-512 at quit and trusts unvalidated `process.env.APPIMAGE`.
- **Remediation**: Stage updates inside a `0o700` `userData/updates` temp dir, re-verify SHA-512 immediately before quit execution, validate `process.env.APPIMAGE` ownership/regular-file status, configure `@electron/fuses` in `afterPack`, and enable OS code signing + Hardened Runtime.

### `ALEXEL-20` — Unbounded Archive Decompression (Zip/Gzip Bombs), Optional VSIX Checksum, & Unchecked `sha256` URL Origin
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-409, CWE-354
- **Locations**: `electron/extensions.ts:383-396, 427-432, 522`, `electron/managedServers.ts:284, 370, 382-386`, `electron/agents/install.ts:189-195, 229-232, 359-369`, `electron/dap.ts:104-108`
- **Details**: `unzipSync` for icons (`extensions.ts:522`) and managed servers (`managedServers.ts:284`) lack `boundedFilter`; `gunzipSync`/`createInflateRaw` lack `maxOutputLength`/stream caps; `meta.files.sha256` URL lacks `https://open-vsx.org/` host validation.
- **Remediation**: Apply `boundedFilter` and `{ maxOutputLength }` / streaming caps across all archive extractors; validate `meta.files.sha256` against `^https://open-vsx\.org/`.

### `ALEXEL-21` — Embedded Browser Inspect Main-World Injection, Modal Dialog DoS, Missing `will-redirect`, Overbroad Clipboard Permission, & Notebook Unscoped `<style>`
- **Severity**: `MEDIUM` | **Confidence**: `High` | **CWE**: CWE-693, CWE-400, CWE-601, CWE-79
- **Locations**: `electron/browser.ts:77-115, 305-307, 456-594`, `electron/main.ts:450-455, 622`, `src/notebook/NotebookView.tsx:23, 47`, `src/editor/lsp.ts:219`
- **Details**: Browser inspect runs in untrusted page main world with `userGesture: true`; unthrottled `alert()`/`confirm()` locks the main IDE window; `will-redirect` absent on main & browser; `defaultSession` lacks `setPermissionCheckHandler` and allows `clipboard-sanitized-write` for untrusted `nozelpreview://` iframes; Notebook `text/html` allows unscoped `<style>` & inline `style` in main renderer DOM.
- **Remediation**: Add `will-redirect` guards, origin-scope `defaultSession` permissions + add `setPermissionCheckHandler`, rate-limit & visibility-gate browser dialogs, and forbid `style` tag/attr in `NotebookView.tsx` & `lsp.ts`.

---

## LOW FINDINGS (3)

### `ALEXEL-22` — Multi-Window Ownership Gaps, `kill_process` Non-Integer Validation, & Missing `--` Separators
- **Severity**: `LOW` | **Confidence**: `High` | **CWE**: CWE-639, CWE-20, CWE-88
- **Locations**: `electron/pty.ts:125-164`, `electron/lsp.ts:197-243`, `electron/jupyter.ts:187-220`, `electron/system.ts:147`, `electron/dap.ts:301-308`, `electron/git.ts:152, 400`, `electron/agents/worktree.ts:131`, `electron/db/index.ts:408`
- **Details**: `pty_*`/`lsp_*`/`jupyter_*`/`browser_*` do not verify caller `winId`; `kill_process` misses `Number.isSafeInteger(pid)`; `dap.buildForDebug`, `git push`, and `worktree remove` omit `--` (plus `worktree remove` lacks `userData/worktrees` containment); `db_export` lacks `ensureCleanPath`.
- **Remediation**: Enforce `Number.isSafeInteger(pid)` in `killProcess`, `--` separators, `ensureCleanPath` on `db_export`/`dap.buildForDebug`, `isRealPathWithin` in `worktree_remove`, and `winId` checks on stateful window resources.

### `ALEXEL-23` — Local Security & Extension Host Hygiene (Plaintext `.env` History, Jupyter `argv` Token, Temp Files, ExtHost Prototype Pollution)
- **Severity**: `LOW` | **Confidence**: `High` | **CWE**: CWE-312, CWE-214, CWE-377, CWE-1321
- **Locations**: `electron/history.ts:44-65`, `electron/jupyter.ts:81`, `electron/dap.ts:307`, `electron/runner.ts:89`, `electron/remote.ts:143, 246`, `electron/exthost/api-workspace.ts:32-41`, `src/exthost/handlers.ts:188`, `src/exthost/features.ts:226-230`, `electron/claude.ts:208-224`, `electron/agents/antigravity.ts:198-201`
- **Details**: `history.ts` snapshots `.env` files in plaintext; `jupyter.ts` passes token in `argv` + disables XSRF; `remote.ts` `controlDir` skips `lstatSync` ownership check and `buildPushCommand` writes temp files before `chmod`; `api-workspace.ts` configuration builder lacks `__proto__` guard; `validId`/`validModel` allow leading `-`.
- **Remediation**: Skip `isSensitiveFilePath()` files in `history.ts`; drop `--IdentityProvider.token` from Jupyter `argv` (keep `JUPYTER_TOKEN` env); verify `lstatSync` ownership & `umask 077` in `remote.ts`; guard `__proto__`/`constructor`/`prototype`; reject leading `-` in model/session IDs.

### `ALEXEL-24` — CI/CD Broad Token Scope, Unpinned Actions, Unenforced `allowScripts`, & Protocol Hardening
- **Severity**: `LOW` | **Confidence**: `High` | **CWE**: CWE-250, CWE-829, CWE-16
- **Locations**: `.github/workflows/release.yml:11-12, 66, 69`, `.github/workflows/ci.yml`, `package.json:107-112`, `electron/main.ts:246-303`, `electron/extensions.ts:633-647`, `electron/browser.ts:228, 286`
- **Details**: `release.yml` grants `contents: write` to the `build` job running `npm ci` / `npm install --force`; Actions pinned to mutable tags; `allowScripts` ignored by npm; missing `X-Content-Type-Options: nosniff` on `app://`/`nozelpreview://`/`nozelweb://`; `extAsset` lacks `realpath` symlink check; `will-attach-webview` handler absent; browser network telemetry keeps full query strings.
- **Remediation**: Least-privilege CI job separation + SHA-pinned Actions; add `nosniff`, `will-attach-webview` denial, `realpath` check in `extAsset`, and strip query strings from browser telemetry.

---

## INFORMATIONAL FINDINGS (2)

### `ALEXEL-25` — Static Download Site Missing Security Headers, Typo'd `og:image`, & Checksum Copy Mismatch
- **Severity**: `INFORMATIONAL` | **Confidence**: `High` | **CWE**: CWE-693
- **Locations**: `netlify.toml:1-10`, `site/index.html:10, 14, 452`
- **Details**: `netlify.toml` sets no HTTP security headers; `site/index.html:10` points `og:image` to `alexel-stdio.netlify.app`; `site/index.html:452` claims SHA-256 checksums for every release while `release.yml` only publishes `latest*.yml` (SHA-512, excluding `.deb`/`.rpm`).
- **Remediation**: Add `[[headers]]` security headers in `netlify.toml`, publish `SHA256SUMS` in `release.yml`, and verify domain ownership of `og:image`.

### `ALEXEL-26` — Production Bundle Ships `.cjs.map` Sourcemaps & Local Ripgrep Cache Skips Re-Hashing
- **Severity**: `INFORMATIONAL` | **Confidence**: `High` | **CWE**: CWE-540, CWE-354
- **Locations**: `scripts/electron/build.mjs:10`, `package.json:121-125`, `scripts/ripgrep/fetch.mjs:23-26`
- **Details**: Production `buildAll()` emits `.cjs.map` sourcemaps packed into `app.asar`; local `ripgrep/fetch.mjs` trusts `.version` stamp without re-verifying SHA-256 of cached `rg`.
- **Remediation**: Disable sourcemaps in `buildAll()` (keep in `watchAll()`) and verify cached `rg` SHA-256 on hit.
