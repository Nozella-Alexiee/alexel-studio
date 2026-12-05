# 03 — Attack Surface Map

## 1. Entry Points

| Entry Point | Location | Exposure / Reachability |
|---|---|---|
| IPC Gateway `nozel:invoke` | `electron/main.ts:220-231`, `electron/commands.ts` | 184 production commands (+ 2 dev-only smoke commands) reachable from trusted renderer (`window.nozel.invoke`) |
| Browser Tab IPC (`alexel-browser:dialog`, `alexel-browser:inspected`) | `electron/browser.ts:164-165`, `electron/browserPreload.ts` | Reachable from untrusted webpages loaded in embedded browser tabs |
| Custom Protocol `app://` | `electron/main.ts:234-249` | Serves renderer bundle (`dist/`) with CSP |
| Custom Protocol `nozelpreview://` | `electron/main.ts:285-305`, `electron/preview.ts` | Serves workspace files to HTML Preview & PDF Viewer iframes |
| Custom Protocol `nozelweb://` | `electron/main.ts:272-284`, `electron/exthost/webviews.ts` | Serves extension webview HTML and `localResourceRoots` |
| Custom Protocol `nozelext://` | `electron/main.ts:251-270`, `electron/extensions.ts:633` | Serves extension icon assets (`.svg`, `.png`) |
| Local IDE WebSocket Bridge | `electron/ide.ts:116-141` | `127.0.0.1:<ephemeral>`, authenticated via `x-claude-code-ide-authorization` token in `~/.claude/ide/<port>.lock` |
| Local Jupyter Server | `electron/jupyter.ts:81-144` | `127.0.0.1:<ephemeral>`, HTTP + WS token auth |
| Local DAP TCP Adapters | `electron/dap.ts:228-236` | `127.0.0.1:<ephemeral>` (`js-debug`, `dlv dap`), unauthenticated |
| OS File / CLI Open Handlers | `electron/main.ts:534-566, 625` | `open-file`, `second-instance`, CLI `argv` |
| Environment Variables | `electron/main.ts:32,53-55`, `browser.ts:94`, `claude.ts:41`, `remote.ts:53`, `search.ts:237` | `VITE_DEV_SERVER_URL`, `NOZEL_SMOKE`, `NOZEL_USER_DATA`, `NOZEL_SSH_CONFIG`, `NOZEL_RIPGREP`, `APPIMAGE` |
| Untrusted Workspace Files | `.alexel/mcp.json`, `.alexel/rules/*`, `CLAUDE.md`, `AGENTS.md`, `.venv/*`, `node_modules/typescript`, `.git/config`, `.ipynb`, `.pdf`, `.html`, `.http` | Parsed or executed upon opening a folder/file or starting chat/notebook/LSP |

## 2. Privileged Main-Process API Inventory (`electron/commands.ts`)

- **OS Execution**: `pty_spawn`, `command_for_file`, `detect_run_targets`, `dap_start`/`dap_build`, `lsp_start`, `jupyter_start`/`jupyter_execute`, `exthost_start`, `mcp_probe`/`mcp_tools`/`mcp_call_tool`, `agent_send`/`agent_once`/`agent_install`, `docker_action`/`docker_rmi`, `remote_connect`/`remote_op`/`remote_terminal_cmd`, `kill_process`, `update_apply`.
- **Filesystem & State**: 16 `fsOps` commands, `replace_in_files`, `store_load`/`store_save`, `checkpoint_restore`, `db_export`, `remote_open`/`remote_push`, `ext_install`.
- **Network & Credentials**: `http_send`, `http_secret_set`, `byok_save`/`byok_set_key`/`byok_test`/`byok_models`, `db_save`/`db_test`/`db_query`, `ext_search`/`ext_details`, `update_check`/`update_prepare`, `browser_navigate`/`browser_capture`/`browser_telemetry`.

## 3. Sensitive Data Flows

1. **Secrets (`safeStorage` → `userData/secrets.json`)**:
   - BYOK keys (`byok:<id>`), DB passwords (`db:<id>`), HTTP secrets (`http:<name>`), Extension secrets (`ext:<sha256>`).
   - **Risky leaks identified**: `byok_test`/`db_test` host override replay (`ALEXEL-18`), cross-origin redirect `x-api-key`/`x-goog-api-key` (`ALEXEL-18`), `http_send` returning expanded `currentUrl` & forwarding secret body on 307/308 (`ALEXEL-14`), `store_load("secrets")` collision (`ALEXEL-13`).
2. **Workspace Source & `.env` Files → External AI APIs**:
   - Flows via BYOK chat (`@file`, `@git-diff`, `@db`, `@browser`, `CLAUDE.md`/`.alexel/rules`), FIM Ghost-Text autocomplete (automatic on keystroke, **no `.env`/key denylist** — `ALEXEL-07`), and `gitCommitContext` (follows untracked symlinks — `ALEXEL-06`).
3. **Untrusted External HTML/Markdown → Renderer DOM**:
   - Open VSX README/changelog (`renderRemoteMarkdown` post-DOMPurify regex bypass — `ALEXEL-03`), Jupyter `text/html` outputs (allows `<style>` — `ALEXEL-21`), `PdfViewer` unsandboxed iframe (`ALEXEL-04`), Extension Webviews (`postMessage("*")` — `ALEXEL-16`).
4. **External Downloaders & Auto-Updater → Executable Disk**:
   - GitHub Releases (`updater.ts` — unsigned same-origin SHA-512 — `ALEXEL-11`), Open VSX (`extensions.ts`, `agents/install.ts`, `managedServers.ts` — optional checksum & unbounded decompression — `ALEXEL-20`), npm (`gemini-cli`, tool LSPs).
