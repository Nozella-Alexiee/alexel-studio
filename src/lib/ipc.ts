// Satu-satunya pintu ke backend (main process Electron, lewat preload `window.alexel`).
// Saat `npm run dev` dibuka di browser biasa, memakai backend tiruan (mock.ts)
// supaya UI tetap bisa dicoba. Mode tiruan TIDAK pernah aktif di build produksi.

import type { DbConnection, DbSchema, QueryResult } from "../../electron/db/types";
import type { HttpRequest, HttpResponse } from "../../electron/httpTypes";
import type {
  FoundProject,
  Branches,
  ClaudeInfo,
  ClaudeContent,
  AgentStatus,
  ClaudeSessionInfo,
  Commit,
  BlameInfo,
  GitOp,
  GitOpResult,
  StashEntry,
  TagEntry,
  FileEntry,
  Footprint,
  GitStatus,
  ImageFileData,
  ListeningPort,
  PowerStatus,
  ProjectOverview,
  RunTarget,
  SearchResult,
  Snapshot,
  TextFile,
  TodoItem,
} from "./types";

interface AlexelBridge {
  platform: string;
  windowId?: number;
  noRestore?: boolean;
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  on: (event: string, cb: (payload: unknown) => void) => () => void;
  pathForFile: (file: File) => string;
}

export const bridge: AlexelBridge | null = typeof window !== "undefined" ? ((window as unknown as { alexel?: AlexelBridge }).alexel ?? null) : null;
/** Berjalan di aplikasi desktop (Electron). */
export const isNative = !!bridge;
/** Nama lama, dipertahankan untuk kode yang sudah ada. */
export const isTauri = isNative;
export const isDemo = !isNative && import.meta.env.DEV;
/** OS tempat app berjalan ("darwin" | "win32" | "linux"); di browser ditebak dari userAgent. */
/** Mode dev saja: localStorage "alexel.fakePlatform" meniru OS lain untuk menguji tampilan Windows/Linux. */
const fakePlatform = (() => {
  if (!import.meta.env.DEV) return null;
  try {
    const v = localStorage.getItem("alexel.fakePlatform") ?? localStorage.getItem("nozel.fakePlatform");
    return v === "win32" || v === "linux" || v === "darwin" ? v : null;
  } catch {
    return null;
  }
})();
export const platform: string =
  fakePlatform ?? bridge?.platform ?? (typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "darwin" : typeof navigator !== "undefined" && /Win/i.test(navigator.platform) ? "win32" : "linux");
export const isMac = platform === "darwin";
export const isWindows = platform === "win32";

type Handler = (args: Record<string, unknown>) => unknown | Promise<unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tiap event punya bentuk payload sendiri; pemanggil yang menetapkan tipenya
type Listener = (payload: any) => void;

let mockHandlers: Record<string, Handler> | null = null;
const mockListeners = new Map<string, Set<Listener>>();

export function mockEmit(event: string, payload: unknown) {
  mockListeners.get(event)?.forEach((l) => l(payload));
}

async function loadMock() {
  if (!mockHandlers) {
    const m = await import("./mock");
    mockHandlers = m.createMockBackend(mockEmit);
  }
  return mockHandlers;
}

export async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (bridge) return (await bridge.invoke(cmd, args)) as T;
  if (!isDemo) throw new Error("Backend Alexel Studio tidak tersedia.");
  const handlers = await loadMock();
  const h = handlers[cmd];
  if (!h) throw new Error(`Belum didukung di mode pratinjau browser: ${cmd}`);
  return (await h(args)) as T;
}

export async function on<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
  if (bridge) return bridge.on(event, (p) => cb(p as T));
  let set = mockListeners.get(event);
  if (!set) mockListeners.set(event, (set = new Set()));
  set.add(cb);
  return () => set!.delete(cb);
}

export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface SecurityAuditEntry {
  id: string;
  ts: number;
  category: "trust" | "extension" | "mcp" | "agent" | "updater" | "secret";
  action: string;
  target: string;
  decision: "allowed" | "denied" | "revoked" | "info";
  detail?: string;
}

export interface SecurityStatus {
  trustedFolders: string[];
  trustedExts: string[];
  currentRoot: string | null;
  currentRootTrusted: boolean;
  installedCodeExts: {
    id: string;
    name: string;
    version: string;
    publisher: string;
    trusted: boolean;
    capabilities?: ("filesystem" | "network" | "terminal" | "env")[];
  }[];
  mcp: {
    global: Record<string, unknown>[];
    project: Record<string, unknown>[];
    projectTrusted: boolean;
    projectHasFile: boolean;
  };
  updater: {
    sha512: boolean;
    ed25519Configured: boolean;
    pubKeyFingerprint: string | null;
  };
  keychain: {
    persistent: boolean;
    count: number;
  };
  auditLog: SecurityAuditEntry[];
}

export const api = {
  // Berkas
  listDir: (dirPath: string) => call<FileEntry[]>("list_dir", { dirPath }),
  readText: (path: string) => call<TextFile>("read_file_text", { path }),
  readImage: (path: string) => call<ImageFileData>("read_file_image", { path }),
  readHead: (path: string, max?: number) => call<{ data: string; size: number }>("read_file_head", { path, max }),
  writeText: (path: string, content: string) => call<number>("write_file_text", { path, content }),
  writeBase64: (path: string, data: string) => call<void>("write_file_base64", { path, data }),
  mtime: (path: string) => call<number>("file_mtime", { path }),
  createFile: (path: string) => call<void>("create_file", { path }),
  createDir: (path: string) => call<void>("create_dir", { path }),
  trash: (path: string) => call<string | null>("delete_entry", { path }),
  restoreDeleted: (token: string, path: string) => call<void>("restore_deleted", { token, path }),
  rename: (oldPath: string, newPath: string) => call<void>("rename_entry", { oldPath, newPath }),
  duplicate: (path: string) => call<string>("duplicate_entry", { path }),
  reveal: (path: string) => call<void>("reveal_in_finder", { path }),

  // Time-travel
  historyList: (path: string) => call<Snapshot[]>("history_list", { path }),
  historyRead: (path: string, id: string) => call<string>("history_read", { path, id }),

  // Pencarian
  listFiles: (root: string) => call<string[]>("list_project_files", { root }),
  search: (root: string, query: string, o: { isRegex: boolean; caseSensitive: boolean; wholeWord: boolean; include?: string }) =>
    call<SearchResult>("search_project", { root, query, ...o, include: o.include || null }),
  replace: (paths: string[], query: string, replacement: string, o: { isRegex: boolean; caseSensitive: boolean; wholeWord: boolean }) =>
    call<number>("replace_in_files", { paths, query, replacement, ...o }),
  todos: (root: string) => call<TodoItem[]>("scan_todos", { root }),
  overview: (root: string) => call<ProjectOverview>("project_overview", { root }),
  codebaseSearch: (root: string, query: string, opts?: { limit?: number; maxSnippetChars?: number }) =>
    call<
      {
        rel: string;
        path: string;
        score: number;
        symbols: { name: string; kind: string; line: number; signature: string }[];
        snippet: string;
        mode?: "hybrid" | "bm25";
      }[]
    >("codebase_search", { root, query, opts: opts ?? null }),
  codebaseIndexStats: (root: string) => call<CodebaseIndexStats>("codebase_index_stats", { root }),
  codebaseReindex: (root: string) => call<{ files: number; symbols: number; calls: number; updatedAt: number }>("codebase_reindex", { root }),
  codebaseSymbols: (root: string, query: string, limit = 120) => call<WorkspaceSymbolHit[]>("codebase_symbols", { root, query, limit }),
  codebaseCallHierarchy: (root: string, symbol: string, filePath?: string | null, maxDepth = 1) =>
    call<CallHierarchyResult>("codebase_call_hierarchy", { root, symbol, filePath: filePath ?? null, maxDepth }),
  codebaseEmbedConfigGet: () => call<EmbeddingConfigView>("codebase_embed_config_get"),
  codebaseEmbedConfigSave: (config: { provider: EmbeddingProvider; model?: string; baseUrl?: string; autoEmbed?: boolean; apiKey?: string | null }) =>
    call<EmbeddingConfigView>("codebase_embed_config_save", { config }),
  codebaseEmbedTest: (config?: { provider: EmbeddingProvider; model?: string; baseUrl?: string; apiKey?: string | null }) =>
    call<{ ok: boolean; provider: EmbeddingProvider; model: string; dims?: number; latencyMs: number; error?: string }>("codebase_embed_test", {
      config: config ?? null,
    }),
  codebaseEmbedSync: (root: string, opts?: { maxFiles?: number }) =>
    call<{ embedded: number; skipped: number; total: number; provider: EmbeddingProvider; model: string; error?: string }>("codebase_embed_sync", {
      root,
      opts: opts ?? null,
    }),

  // Git
  gitStatus: (projectDir: string) => call<GitStatus>("git_status", { projectDir }),
  gitStage: (projectDir: string, paths: string[]) => call<void>("git_stage", { projectDir, paths }),
  gitUnstage: (projectDir: string, paths: string[]) => call<void>("git_unstage", { projectDir, paths }),
  gitDiscard: (projectDir: string, paths: string[], untracked: string[]) => call<void>("git_discard", { projectDir, paths, untracked }),
  gitCommit: (projectDir: string, message: string, amend = false) => call<string>("git_commit", { projectDir, message, amend }),
  gitPush: (projectDir: string) => call<string>("git_push", { projectDir }),
  gitPull: (projectDir: string) => call<string>("git_pull", { projectDir }),
  gitLog: (projectDir: string, limit = 50, all = false) => call<Commit[]>("git_log", { projectDir, limit, all }),
  gitStashList: (projectDir: string) => call<StashEntry[]>("git_stash_list", { projectDir }),
  gitStashPush: (projectDir: string, message: string, untracked: boolean) => call<void>("git_stash_push", { projectDir, message, untracked }),
  gitStashApply: (projectDir: string, ref: string, pop: boolean) => call<GitOpResult>("git_stash_apply", { projectDir, ref, pop }),
  gitStashDrop: (projectDir: string, ref: string) => call<void>("git_stash_drop", { projectDir, ref }),
  gitFetch: (projectDir: string) => call<string>("git_fetch", { projectDir }),
  gitBranchDelete: (projectDir: string, name: string, force: boolean) => call<void>("git_branch_delete", { projectDir, name, force }),
  gitBranchRename: (projectDir: string, from: string, to: string) => call<void>("git_branch_rename", { projectDir, from, to }),
  gitRemoteBranches: (projectDir: string) => call<string[]>("git_remote_branches", { projectDir }),
  gitTags: (projectDir: string) => call<TagEntry[]>("git_tags", { projectDir }),
  gitTagCreate: (projectDir: string, name: string, target: string | null, message: string) => call<void>("git_tag_create", { projectDir, name, target, message }),
  gitTagDelete: (projectDir: string, name: string) => call<void>("git_tag_delete", { projectDir, name }),
  gitOpState: (projectDir: string) => call<{ op: GitOp | null; conflicts: number }>("git_op_state", { projectDir }),
  gitMerge: (projectDir: string, branch: string) => call<GitOpResult>("git_merge", { projectDir, branch }),
  gitRebase: (projectDir: string, onto: string) => call<GitOpResult>("git_rebase", { projectDir, onto }),
  gitCherryPick: (projectDir: string, sha: string) => call<GitOpResult>("git_cherry_pick", { projectDir, sha }),
  gitRevertCommit: (projectDir: string, sha: string) => call<GitOpResult>("git_revert_commit", { projectDir, sha }),
  gitOpContinue: (projectDir: string) => call<GitOpResult>("git_op_continue", { projectDir }),
  gitOpAbort: (projectDir: string) => call<void>("git_op_abort", { projectDir }),
  gitApplyPatch: (projectDir: string, patch: string, cached: boolean, reverse = false) => call<void>("git_apply_patch", { projectDir, patch, cached, reverse }),
  gitBlame: (path: string) => call<BlameInfo | null>("git_blame", { path }),
  gitShowCommit: (projectDir: string, sha: string) => call<{ text: string; truncated: boolean }>("git_show_commit", { projectDir, sha }),
  gitDiffBranch: (projectDir: string, baseRef: string, headRef = "HEAD") =>
    call<{ baseRef: string; headRef: string; files: { path: string; additions: number; deletions: number; patch: string }[] }>("git_diff_branch", { projectDir, baseRef, headRef }),
  gitLogFiltered: (projectDir: string, opts: { limit?: number; all?: boolean; author?: string; branch?: string; filePath?: string; query?: string }) =>
    call<Commit[]>("git_log_filtered", { projectDir, opts }),
  gitRebasePlan: (projectDir: string, onto: string) =>
    call<{ sha: string; short: string; subject: string; author: string }[]>("git_rebase_plan", { projectDir, onto }),
  gitInteractiveRebase: (projectDir: string, onto: string, entries: { action: "pick" | "reword" | "edit" | "squash" | "fixup" | "drop"; sha: string; subject?: string; message?: string }[]) =>
    call<GitOpResult>("git_interactive_rebase", { projectDir, onto, entries }),
  gitBranches: (projectDir: string) => call<Branches>("git_branches", { projectDir }),
  gitCheckout: (projectDir: string, branch: string, create = false, start: string | null = null) => call<void>("git_checkout", { projectDir, branch, create, start }),
  gitInit: (projectDir: string) => call<void>("git_init", { projectDir }),
  gitHead: (projectDir: string, path: string) => call<string | null>("git_head_content", { projectDir, path }),
  gitShowIndex: (projectDir: string, path: string) => call<string | null>("git_show_index", { projectDir, path }),
  gitDiff: (projectDir: string, path: string, staged: boolean) => call<string>("git_diff_file", { projectDir, path, staged }),
  gitAutoCommit: (projectDir: string, path: string, push: boolean) => call<string>("git_auto_commit_file", { projectDir, path, push }),

  // Terminal
  ptySpawn: (
    cwd: string,
    cols: number,
    rows: number,
    command?: string,
    env?: Record<string, string>,
    target?: { kind: "wsl"; distro?: string } | { kind: "devcontainer"; containerId: string; workdir?: string }
  ) => call<number>("pty_spawn", target ? { cwd, cols, rows, command: command ?? null, env: env ?? null, target } : { cwd, cols, rows, command: command ?? null, env: env ?? null }),
  ptyWrite: (id: number, data: string) => call<void>("pty_write", { id, data }),
  ptyResize: (id: number, cols: number, rows: number) => call<void>("pty_resize", { id, cols, rows }),
  ptyKill: (id: number) => call<void>("pty_kill", { id }),

  // Run
  commandForFile: (filePath: string, projectDir?: string | null) => call<RunTarget>("command_for_file", { filePath, projectDir: projectDir ?? null }),
  runTargets: (projectDir: string) => call<RunTarget[]>("detect_run_targets", { projectDir }),
  testDetect: (root: string) => call<{ framework: "vitest" | "jest" | "pytest" | "go" | "cargo"; label: string; configPath?: string }[]>("test_detect", { root }),
  testRun: (root: string, opts?: { framework?: string; filePath?: string; testName?: string }) =>
    call<{
      framework: string;
      passed: number;
      failed: number;
      skipped: number;
      durationMs: number;
      cases: { name: string; file?: string; line?: number; status: "passed" | "failed" | "skipped"; durationMs?: number; error?: string; stack?: string }[];
      rawOutput: string;
      cancelled?: boolean;
    }>("test_run", { root, opts: opts ?? null }),
  testCancel: (root: string) => call<boolean>("test_cancel", { root }),
  testLastFailures: (root: string) =>
    call<{ framework: string; updatedAt: number; cases: { name: string; file?: string; line?: number; status: string; error?: string; stack?: string }[] } | null>("test_last_failures", { root }),
  ghStatus: (dir?: string | null) =>
    call<{
      authenticated: boolean;
      method: "gh" | "token" | null;
      ghInstalled: boolean;
      user: { login: string; name: string | null; avatarUrl: string | null; htmlUrl: string } | null;
      repo: { nameWithOwner: string; url: string; defaultBranch: string } | null;
    }>("gh_status", { dir: dir ?? null }),
  ghLoginWeb: (clientId?: string) => call<{ authenticated: boolean; method: "gh" | "token" | null; ghInstalled: boolean; user: { login: string; name: string | null; avatarUrl: string | null; htmlUrl: string } | null; repo: null }>("gh_login_web", { clientId: clientId ?? null }),
  ghLoginCancel: () => call<boolean>("gh_login_cancel"),
  ghLoginToken: (token: string) => call<{ authenticated: boolean; method: "gh" | "token" | null; ghInstalled: boolean; user: { login: string; name: string | null; avatarUrl: string | null; htmlUrl: string } | null; repo: null }>("gh_login_token", { token }),
  ghLogout: () => call<{ authenticated: boolean; method: null; ghInstalled: boolean; user: null; repo: null }>("gh_logout"),
  ghReposList: (query?: string) =>
    call<{ nameWithOwner: string; description: string | null; isPrivate: boolean; url: string; cloneUrl: string; defaultBranch: string; updatedAt: string }[]>("gh_repos_list", { query: query ?? null }),
  ghCloneRepo: (repoOrUrl: string, parentDir: string) => call<{ path: string }>("gh_clone_repo", { repoOrUrl, parentDir }),
  ghPrList: (dir: string, state?: string) =>
    call<{ number: number; title: string; state: string; author: string; headRefName: string; baseRefName: string; url: string; isDraft?: boolean; updatedAt: string; body?: string }[]>("gh_pr_list", { dir, state: state ?? "open" }),
  ghPrView: (dir: string, num: number | string) =>
    call<{ number: number; title: string; state: string; author: string; headRefName: string; baseRefName: string; url: string; isDraft?: boolean; updatedAt: string; body?: string }>("gh_pr_view", { dir, num }),
  ghPrDiff: (dir: string, num: number | string) => call<string>("gh_pr_diff", { dir, num }),
  ghPrCreate: (dir: string, input: { title: string; body?: string; base?: string; head?: string; draft?: boolean }) =>
    call<{ url: string; number?: number }>("gh_pr_create", { dir, input }),
  ghPrComment: (dir: string, num: number | string, body: string) =>
    call<{ ok: boolean; url?: string }>("gh_pr_comment", { dir, num, body }),
  ghIssueList: (dir: string, state?: string) =>
    call<{ number: number; title: string; state: string; author: string; url: string; labels: string[]; updatedAt: string; body?: string }[]>("gh_issue_list", { dir, state: state ?? "open" }),
  ghIssueView: (dir: string, num: number | string) =>
    call<{ number: number; title: string; state: string; author: string; url: string; labels: string[]; updatedAt: string; body?: string }>("gh_issue_view", { dir, num }),
  syncExport: (passphrase?: string) => call<string>("sync_export", { passphrase: passphrase ?? null }),
  syncImport: (payloadText: string, passphrase?: string) =>
    call<{ settingsApplied: boolean; skillsRestored: number; commandsRestored: number }>("sync_import", { payloadText, passphrase: passphrase ?? null }),
  syncPushGist: (gistId?: string, passphrase?: string) => call<{ gistId: string; url: string }>("sync_push_gist", { gistId: gistId ?? null, passphrase: passphrase ?? null }),
  syncPullGist: (gistId: string, passphrase?: string) =>
    call<{ settingsApplied: boolean; skillsRestored: number; commandsRestored: number }>("sync_pull_gist", { gistId, passphrase: passphrase ?? null }),
  syncPushGit: (repoUrl: string, passphrase?: string) => call<{ ok: boolean }>("sync_push_git", { repoUrl, passphrase: passphrase ?? null }),
  syncPullGit: (repoUrl: string, passphrase?: string) =>
    call<{ settingsApplied: boolean; skillsRestored: number; commandsRestored: number }>("sync_pull_git", { repoUrl, passphrase: passphrase ?? null }),
  wslListDistros: () => call<string[]>("wsl_list_distros"),
  devcontainerDetect: (root: string) =>
    call<{ found: boolean; configPath: string | null; config: Record<string, unknown> | null; runningContainerId: string | null }>("devcontainer_detect", { root }),
  devcontainerStart: (root: string) =>
    call<{ containerId: string; name: string; workspaceFolder: string }>("devcontainer_start", { root }),
  devcontainerStop: (containerId: string) => call<boolean>("devcontainer_stop", { containerId }),

  settingsPath: () => call<string>("settings_path"),
  pathKinds: (paths: string[]) => call<("file" | "dir" | null)[]>("path_kinds", { paths }),
  updateCheck: () => call<{ version: string | null; kind: "nsis" | "mac-zip" | "appimage" | null; manualReason: string | null; url: string | null }>("update_check"),
  updatePrepare: () => call<{ version: string; kind: string }>("update_prepare"),
  updateApply: () => call<void>("update_apply"),
  checkUpdate: () => call<{ repo: string | null; current: string; latest: string | null; url: string | null; newer: boolean }>("app_check_update"),
  appRepo: () => call<string | null>("app_repo"),
  gitClone: (url: string, parent: string) => call<string>("git_clone", { url, parent }),
  appInfo: () => call<{ version: string; electron: string; chrome?: string; node?: string; platform: string; arch?: string; osBuild?: string; home?: string }>("app_info"),
  windowNew: (path?: string | null) => call<void>("window_new", { path: path ?? null }),
  windowAction: (action: "fullscreen" | "minimize" | "maximize" | "close" | "devtools" | "zoomIn" | "zoomOut" | "zoomReset" | "quit") => call<void>("window_action", { action }),

  // Debug (DAP)
  dapStatus: (kind: string) => call<{ kind: string; available: boolean; installable?: boolean; install?: string | null; detail?: string | null }>("dap_status", { kind }),
  dapInstallJsDebug: () => call<string>("dap_install_jsdebug"),
  dapStart: (id: string, kind: string, cwd: string) => call<{ id: string }>("dap_start", { id, kind, cwd }),
  dapStartChild: (parent: string, id: string) => call<{ id: string }>("dap_start_child", { parent, id }),
  dapSend: (id: string, message: unknown) => call<void>("dap_send", { id, message }),
  dapStop: (id: string) => call<void>("dap_stop", { id }),
  dapBuild: (file: string) => call<string>("dap_build", { file }),

  // Claude
  claudeDetect: () => call<ClaudeInfo>("claude_detect"),
  claudeInline: (runId: string, projectDir: string, prompt: string, model: "fast" | "default" = "fast") => call<string>("claude_inline", { runId, projectDir, prompt, model }),
  agentStatus: (agent: string, cfg?: Record<string, unknown>) => call<AgentStatus>("agent_status", { agent, cfg: cfg ?? null }),
  agentLogin: (agent: string, cfg?: Record<string, unknown>) => call<string>("agent_login", { agent, cfg: cfg ?? null }),
  agentLogout: (agent: string, cfg?: Record<string, unknown>) => call<{ ok: boolean; message: string; fallbackTerminal?: string }>("agent_logout", { agent, cfg: cfg ?? null }),
  agentSkillsList: (root?: string | null) =>
    call<{ items: { id: string; name: string; kind: "skill" | "command"; scope: "global" | "project"; description: string; argumentHint?: string; body: string; filePath: string; trusted: boolean }[]; projectTrusted: boolean }>("agent_skills_list", { root: root ?? null }),
  agentSkillSave: (root: string | null | undefined, input: { id?: string; name: string; kind: "skill" | "command"; scope: "global" | "project"; description?: string; argumentHint?: string; body: string }) =>
    call<{ id: string; name: string; kind: "skill" | "command"; scope: "global" | "project"; description: string; argumentHint?: string; body: string; filePath: string; trusted: boolean }>("agent_skill_save", { root: root ?? null, input }),
  agentSkillDelete: (root: string | null | undefined, id: string) => call<boolean>("agent_skill_delete", { root: root ?? null, id }),
  agentMemoryList: (root?: string | null) =>
    call<{ entries: { id: string; category: "architecture" | "convention" | "preference" | "decision"; title: string; content: string; enabled: boolean; updatedAt: number }[]; trusted: boolean }>("agent_memory_list", { root: root ?? null }),
  agentMemorySave: (root: string, input: { id?: string; category: "architecture" | "convention" | "preference" | "decision"; title: string; content: string; enabled?: boolean }) =>
    call<{ id: string; category: "architecture" | "convention" | "preference" | "decision"; title: string; content: string; enabled: boolean; updatedAt: number }>("agent_memory_save", { root, input }),
  agentMemoryDelete: (root: string, id: string) => call<boolean>("agent_memory_delete", { root, id }),
  agentMemoryContext: (root?: string | null, opts?: { maxChars?: number }) => call<string>("agent_memory_context", { root: root ?? null, opts: opts ?? null }),
  arenaStart: (opts: { repoDir: string; prompt: string; agents: string[]; mode?: string; modelOverrides?: Record<string, string> }) =>
    call<{ runId: string; contenders: { agent: string; branch: string; worktreePath: string }[] }>("arena_start", opts),
  arenaCancel: (runId: string) => call<boolean>("arena_cancel", { runId }),
  arenaDiff: (runId: string, agent: string) =>
    call<{ agent: string; branch: string; dirty: string[]; committed: string[]; stat: string; patch: string; hasChanges: boolean }>("arena_diff", { runId, agent }),
  arenaPickWinner: (runId: string, winnerAgentId: string) =>
    call<{ ok: boolean; conflicts: boolean; output: string; cleanedLosers: string[] }>("arena_pick_winner", { runId, winnerAgentId }),
  arenaCleanup: (runId: string) => call<boolean>("arena_cleanup", { runId }),
  arenaList: () => call<{ id: string; repoDir: string; prompt: string; createdAt: number; winner: string | null; contenders: { agent: string; status: string; output: string; error?: string; branch: string; worktreePath: string }[] }[]>("arena_list"),
  arenaTestGate: (runId: string, agent: string, framework?: string) =>
    call<TestGateReport>("arena_test_gate", { runId, agent, ...(framework ? { framework } : {}) }),
  orchestratorStart: (opts: { repoDir: string; prompt: string; agent: string; label?: string; mode?: string; model?: string; requireTestGate?: boolean; testFramework?: string }) =>
    call<OrchestratorRunView>("orchestrator_start", opts),
  orchestratorList: () => call<OrchestratorRunView[]>("orchestrator_list"),
  orchestratorDiff: (runId: string) =>
    call<{ branch: string; dirty: string[]; committed: string[]; stat: string; patch: string; hasChanges: boolean }>("orchestrator_diff", { runId }),
  orchestratorRetest: (runId: string, framework?: string) =>
    call<OrchestratorRunView>("orchestrator_retest", { runId, ...(framework ? { framework } : {}) }),
  orchestratorMerge: (runId: string, forceBypassTestGate = false) =>
    call<{ ok: boolean; conflicts: boolean; output: string }>("orchestrator_merge", { runId, forceBypassTestGate }),
  orchestratorCancel: (runId: string) => call<boolean>("orchestrator_cancel", { runId }),
  orchestratorCleanup: (runId: string) => call<boolean>("orchestrator_cleanup", { runId }),
  agentQueueList: (workspace: string) =>
    call<{ paused: boolean; tasks: { id: string; workspace: string; tabKey: string; agent: string; prompt: string; includeFile?: boolean; includeSelection?: boolean; status: string; createdAt: number }[] }>("agent_queue_list", { workspace }),
  agentQueueEnqueue: (item: { id?: string; workspace: string; tabKey: string; agent: string; prompt: string; includeFile?: boolean; includeSelection?: boolean }) =>
    call<{ id: string }>("agent_queue_enqueue", { item }),
  agentQueueUpdate: (workspace: string, id: string, patch: Record<string, unknown>) =>
    call<unknown>("agent_queue_update", { workspace, id, patch }),
  agentQueueRemove: (workspace: string, id: string) => call<boolean>("agent_queue_remove", { workspace, id }),
  agentQueuePause: (workspace: string, paused: boolean) => call<{ paused: boolean }>("agent_queue_pause", { workspace, paused }),
  agentQueueClear: (workspace: string, opts?: { includeActive?: boolean; tabKey?: string }) =>
    call<unknown>("agent_queue_clear", { workspace, ...(opts ?? {}) }),
  agentQueueNotify: (title: string, body: string) => call<boolean>("agent_queue_notify", { title, body }),
  skillPackPreview: (source: string) =>
    call<{ source: string; files: { rel: string; sha256: string; bytes: number }[]; warnings: string[] }>("skill_pack_preview", { source }),
  skillPackInstall: (source: string, opts: { scope: "global" | "project"; root?: string | null; packName?: string }) =>
    call<{ installed: number; targetDir: string; files: { rel: string; sha256: string; bytes: number }[] }>("skill_pack_install", { source, opts }),
  mcpGalleryInstall: (root: string | null | undefined, opts: { id: string; name: string; transport: "stdio" | "http"; scope: "global" | "project"; command?: string; args?: string[]; url?: string; env?: Record<string, string>; secretEnv?: Record<string, string> }) =>
    call<unknown[]>("mcp_gallery_install", { root: root ?? null, opts }),
  agentInstall: (agent: string) => call<{ version: string; target: string; binary: string }>("agent_install", { agent }),
  agentUninstall: (agent: string) => call<void>("agent_uninstall", { agent }),
  agentInstalled: (agent: string) => call<{ version: string; target: string } | null>("agent_installed", { agent }),
  agentSend: (agent: string, key: string, cfg: Record<string, unknown>, content: ClaudeContent[]) => call<void>("agent_send", { agent, key, cfg, content }),
  agentControl: (agent: string, key: string, msg: unknown) => call<boolean>("agent_control", { agent, key, msg }),
  agentClose: (agent: string, key: string) => call<void>("agent_close", { agent, key }),
  agentSessions: (agent: string, cwd: string) => call<ClaudeSessionInfo[]>("agent_sessions", { agent, cwd }),
  agentSessionLoad: (agent: string, cwd: string, id: string) => call<string[]>("agent_session_load", { agent, cwd, id }),
  agentOnce: (agent: string, runId: string, cwd: string, prompt: string, cfg?: Record<string, unknown>) =>
    call<string>("agent_once", { agent, runId, cwd, prompt, cfg: cfg ?? null }),
  agentOnceCancel: (runId: string) => call<void>("agent_once_cancel", { runId }),
  agentComplete: (req: { requestId?: string; prefix: string; suffix: string; filePath?: string; language?: string; diagnostics?: string[]; profileId?: string; model?: string; maxTokens?: number; timeoutMs?: number }) =>
    call<{ text?: string; completion?: string; provider?: string; model?: string; latencyMs?: number; cancelled?: boolean }>("agent_complete", req),
  agentCompleteCancel: (requestId?: string) => call<boolean>("agent_complete_cancel", { requestId }),
  setWorkspaceDiagnostics: (root: string, items: { file: string; line: number; col?: number; severity: "error" | "warning" | "info" | "hint"; message: string; source?: string }[]) =>
    call<void>("set_workspace_diagnostics", { root, items }),
  // BYOK / Local LLM
  byokConfig: () =>
    call<{ activeProfileId: string; persistentSecrets: boolean; profiles: { id: string; name: string; provider: "openai" | "anthropic" | "gemini"; baseUrl: string; model: string; models?: string[]; headers?: Record<string, string>; requiresKey?: boolean; temperature?: number; maxTokens?: number; hasKey: boolean }[] }>("byok_config"),
  byokSave: (config: Record<string, unknown>) => call<Record<string, unknown>>("byok_save", { config }),
  byokSetKey: (profileId: string, apiKey: string | null) => call<void>("byok_set_key", { profileId, apiKey }),
  byokModels: (cfg?: Record<string, unknown>) => call<{ value: string; displayName: string; description?: string }[]>("byok_models", { cfg: cfg ?? null }),
  byokTest: (cfg?: Record<string, unknown>) => call<{ ok: boolean; latencyMs: number; model: string; error?: string }>("byok_test", { cfg: cfg ?? null }),
  byokCompact: (opts: { key: string; cwd?: string; profileId?: string; model?: string }) =>
    call<{ ok: boolean; beforeCount?: number; afterCount?: number; summary?: string; error?: string }>("byok_compact", opts),
  // MCP & Project Rules
  mcpList: (root?: string | null) => call<unknown[]>("mcp_list", { root: root ?? null }),
  mcpSaveGlobal: (servers: unknown[]) => call<unknown[]>("mcp_save_global", { servers }),
  mcpSaveProject: (root: string, servers: unknown[]) => call<unknown[]>("mcp_save_project", { root, servers }),
  mcpProbe: (server: Record<string, unknown>, cwd?: string | null) => call<{ ok: boolean; tools: { name: string; description?: string; inputSchema?: Record<string, unknown> }[]; error?: string }>("mcp_probe", { server, cwd: cwd ?? null }),
  mcpTools: (cwd?: string | null) => call<{ tools: { serverId: string; serverName: string; tool: { name: string; description?: string; inputSchema?: Record<string, unknown> } }[]; errors: { serverId: string; error: string }[] }>("mcp_tools", { cwd: cwd ?? null }),
  mcpCallTool: (serverId: string, toolName: string, args: Record<string, unknown>, cwd?: string | null) =>
    call<{ content: { type: string; text?: string }[]; isError?: boolean }>("mcp_call_tool", { serverId, toolName, args, cwd: cwd ?? null }),
  mcpResources: (cwd?: string | null) =>
    call<{ resources: { serverId: string; serverName: string; resource: { uri: string; name: string; description?: string; mimeType?: string } }[]; errors: { serverId: string; error: string }[] }>("mcp_resources", { cwd: cwd ?? null }),
  mcpReadResource: (serverId: string, uri: string, cwd?: string | null) =>
    call<{ uri: string; mimeType?: string; text?: string; blob?: string }[]>("mcp_read_resource", { serverId, uri, cwd: cwd ?? null }),
  mcpPrompts: (cwd?: string | null) =>
    call<{ prompts: { serverId: string; serverName: string; prompt: { name: string; description?: string; arguments?: { name: string; description?: string; required?: boolean }[] } }[]; errors: { serverId: string; error: string }[] }>("mcp_prompts", { cwd: cwd ?? null }),
  mcpGetPrompt: (serverId: string, name: string, args?: Record<string, string>, cwd?: string | null) =>
    call<{ description?: string; messages: { role: "user" | "assistant"; content: { type: string; text?: string } }[] }>("mcp_get_prompt", {
      serverId,
      name,
      args: args ?? null,
      cwd: cwd ?? null,
    }),
  mcpBuiltinStatus: () => call<{ running: boolean; url: string | null; tools: number; resources: number; prompts: number }>("mcp_builtin_status"),
  rulesList: (root?: string | null) => call<{ id: string; rel: string; path: string; exists: boolean; content: string }[]>("rules_list", { root: root ?? null }),
  rulesSave: (root: string, relPath: string, content: string) => call<{ id: string; rel: string; path: string; exists: boolean; content: string }>("rules_save", { root, relPath, content }),
  rulesContext: (root?: string | null) => call<string>("rules_context", { root: root ?? null }),
  // Git Worktree
  worktreeCreate: (repoDir: string, label?: string) => call<{ path: string; branch: string; baseBranch: string; repoRoot: string }>("worktree_create", { repoDir, label }),
  worktreeList: (repoDir: string) => call<{ path: string; head: string; branch: string | null; isMain: boolean }[]>("worktree_list", { repoDir }),
  worktreeDiff: (worktreePath: string, baseBranch?: string) => call<{ dirty: string[]; committed: string[]; stat: string; hasChanges: boolean }>("worktree_diff", { worktreePath, baseBranch }),
  worktreeMerge: (repoDir: string, worktreePath: string, branch: string, baseBranch?: string) =>
    call<{ ok: boolean; conflicts: boolean; output: string }>("worktree_merge", { repoDir, worktreePath, branch, ...(baseBranch ? { baseBranch } : {}) }),
  worktreeRemove: (repoDir: string, worktreePath: string, branch?: string, force = false) => call<void>("worktree_remove", { repoDir, worktreePath, branch, force }),
  worktreeCleanupTab: (repoDir: string, worktreePath: string, branch?: string, opts?: { force?: boolean; baseBranch?: string }) =>
    call<{ removed: boolean; hadChanges: boolean; reason?: string }>("worktree_cleanup_tab", { repoDir, worktreePath, branch, ...opts }),
  // Remote SSH
  remoteHosts: () => call<{ target: string; hostname?: string; user?: string; port?: number; source: "config" | "saved" }[]>("remote_hosts"),
  remoteSaveHost: (target: string, remove = false) => call<void>("remote_save_host", { target, remove }),
  remoteConnect: (target: string) => call<{ home: string; system: string }>("remote_connect", { target }),
  remoteList: (target: string, dir: string) => call<{ name: string; dir: boolean }[]>("remote_list", { target, dir }),
  remoteOpen: (target: string, path: string) => call<string>("remote_open", { target, path }),
  remotePush: (local: string, force = false) => call<{ target: string; remote: string; mtime?: number } | null>("remote_push", { local, force }),
  remoteFromMirror: (local: string) => call<{ target: string; remote: string } | null>("remote_from_mirror", { local }),
  remoteOp: (target: string, op: "mkdir" | "touch" | "rm" | "mv", a: string, b?: string) => call<void>("remote_op", { target, op, a, b }),
  remoteTerminalCmd: (target: string, dir?: string) => call<string>("remote_terminal_cmd", { target, dir }),
  remoteDisconnect: (target: string) => call<void>("remote_disconnect", { target }),
  remoteForwardList: (hostId?: string) =>
    call<{ id: string; hostId: string; localPort: number; remoteHost: string; remotePort: number; status: "active" | "error"; error?: string }[]>("remote_forward_list", hostId ? { hostId } : {}),
  remoteForwardAdd: (opts: { hostId: string; localPort: number; remoteHost?: string; remotePort: number }) =>
    call<{ id: string; hostId: string; localPort: number; remoteHost: string; remotePort: number; status: "active" | "error"; error?: string }>("remote_forward_add", opts),
  remoteForwardRemove: (id: string) => call<{ ok: boolean; removed: boolean }>("remote_forward_remove", { id }),
  remoteSearch: (target: string, remoteRoot: string, query: string, opts?: { caseSensitive?: boolean; regex?: boolean; maxResults?: number }) =>
    call<SearchResult>("remote_search", { target, remoteRoot, query, opts: opts ?? null }),
  remoteGitStatus: (target: string, remoteRoot: string) => call<GitStatus>("remote_git_status", { target, remoteRoot }),
  remoteGitDiff: (target: string, remoteRoot: string, relPath?: string, staged = false) =>
    call<string>("remote_git_diff", { target, remoteRoot, relPath: relPath ?? null, staged }),
  remoteGitBranches: (target: string, remoteRoot: string) => call<Branches>("remote_git_branches", { target, remoteRoot }),
  // Remote Server v4 (multiplexed daemon over SSH / WSL / Devcontainer)
  remoteServerConnect: (target: { kind: "ssh"; target: string } | { kind: "wsl"; distro: string } | { kind: "docker"; containerId: string }) =>
    call<{ sessionId: string; info: { version: string; pid: number; platform: string; arch: string; nodeVersion: string; hostname: string; capabilities: string[] } }>("remote_server_connect", { target }),
  remoteServerList: () =>
    call<{ sessionId: string; target: Record<string, unknown>; info: { version: string; pid: number; platform: string; arch: string; hostname: string; capabilities: string[] }; connectedAt: number }[]>("remote_server_list"),
  remoteServerDisconnect: (sessionId: string) => call<boolean>("remote_server_disconnect", { sessionId }),
  remoteServerRpc: <T = unknown>(sessionId: string, method: string, params?: Record<string, unknown>) =>
    call<T>("remote_server_rpc", { sessionId, method, params: params ?? null }),
  remoteServerSpawn: (sessionId: string, opts: { kind: "lsp" | "dap" | "exthost" | "agent"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }) =>
    call<{ channelId: string; kind: string; pid: number | null }>("remote_server_spawn", { sessionId, opts }),
  remoteServerWrite: (sessionId: string, channelId: string, data: string) => call<{ ok: boolean }>("remote_server_write", { sessionId, channelId, data }),
  remoteServerKill: (sessionId: string, channelId: string) => call<{ ok: boolean }>("remote_server_kill", { sessionId, channelId }),
  remoteServerWatch: (sessionId: string, dir: string) => call<{ watchId: string; root: string; backend: string }>("remote_server_watch", { sessionId, dir }),
  remoteServerUnwatch: (sessionId: string, watchId: string) => call<{ ok: boolean }>("remote_server_unwatch", { sessionId, watchId }),
  // Real-Time Multiplayer Collaboration (CRDT Live Share)
  liveShareHostStart: (opts?: { host?: string; port?: number; iceServers?: { urls: string | string[]; username?: string; credential?: string }[] }) =>
    call<{ roomId: string; token: string; relayUrl: string; port: number; joinUrl: string; iceServers: { urls: string | string[]; username?: string; credential?: string }[]; peers: unknown[] }>("liveshare_host_start", { opts: opts ?? null }),
  liveShareHostStatus: () =>
    call<{ roomId: string; token: string; relayUrl: string; port: number; joinUrl: string; iceServers: { urls: string | string[]; username?: string; credential?: string }[]; peers: unknown[] } | null>("liveshare_host_status"),
  liveShareHostStop: () => call<boolean>("liveshare_host_stop"),
  // Notebook (Jupyter)
  jupyterSpecs: (root: string, jupyter?: string | null) => call<{ default: string; specs: { name: string; display: string; language: string }[] }>("jupyter_specs", { root, jupyter }),
  jupyterStart: (root: string, name: string | null, jupyter?: string | null) => call<{ id: string; name: string }>("jupyter_start", { root, name, jupyter }),
  jupyterExecute: (id: string, cell: string, code: string) => call<void>("jupyter_execute", { id, cell, code }),
  jupyterInterrupt: (id: string) => call<void>("jupyter_interrupt", { id }),
  jupyterRestart: (id: string) => call<void>("jupyter_restart", { id }),
  jupyterShutdown: (id: string) => call<void>("jupyter_shutdown", { id }),
  // Tab browser
  browserCreate: (url: string, tag: string) => call<number>("browser_create", { url, tag }),
  browserBounds: (id: number, b: { x: number; y: number; width: number; height: number; visible: boolean }) => call<void>("browser_bounds", { id, ...b }),
  browserNavigate: (id: number, url: string) => call<string>("browser_navigate", { id, url }),
  browserControl: (id: number, action: "back" | "forward" | "reload" | "hardReload" | "stop" | "devtools" | "zoomIn" | "zoomOut" | "zoomReset") => call<void>("browser_control", { id, action }),
  browserEmulate: (id: number, device: { width: number; height: number; mobile: boolean; scale?: number } | null) => call<void>("browser_emulate", { id, device }),
  browserScreenshot: (id: number) => call<string>("browser_screenshot", { id }),
  browserDestroy: (id: number) => call<void>("browser_destroy", { id }),
  browserClearData: () => call<void>("browser_clear_data"),
  browserTelemetry: (id: string | number) => call<unknown>("browser_telemetry", { id }),
  browserCapture: (id: string | number) => call<{ dataUrl: string; width: number; height: number } | null>("browser_capture", { id }),
  browserInspectMode: (id: string | number, enabled: boolean) => call<{ ok: boolean }>("browser_inspect_mode", { id, enabled }),
  browserClearTelemetry: (id: string | number) => call<void>("browser_clear_telemetry", { id }),
  // Docker (CLI) & .env
  dockerInfo: () => call<{ installed: boolean; running: boolean; version: string | null }>("docker_info"),
  dockerContainers: () => call<DockerContainer[]>("docker_containers"),
  dockerImages: () => call<DockerImage[]>("docker_images"),
  dockerStats: () => call<Record<string, { cpu: string; mem: string }>>("docker_stats"),
  dockerAction: (id: string, action: "start" | "stop" | "restart" | "remove" | "pause" | "unpause") => call<void>("docker_action", { id, action }),
  dockerRmi: (id: string) => call<void>("docker_rmi", { id }),
  dockerDbConnect: (id: string) => call<DbConnection>("docker_db_connect", { id }),
  envGitIgnored: (root: string, file: string) => call<boolean | null>("env_git_ignored", { root, file }),
  // HTTP client (lihat electron/http.ts)
  httpSend: (id: string, req: HttpRequest) => call<HttpResponse>("http_send", { id, req }),
  httpCancel: (id: string) => call<void>("http_cancel", { id }),
  httpSecrets: () => call<string[]>("http_secrets"),
  httpSecretSet: (name: string, value: string | null) => call<void>("http_secret_set", { name, value }),
  // Database (lihat electron/db): password tidak pernah dikirim balik ke renderer.
  dbList: () => call<(DbConnection & { connected: boolean })[]>("db_list"),
  dbSave: (conn: Partial<DbConnection> & { password?: string }) => call<DbConnection>("db_save", { conn }),
  dbRemove: (id: string) => call<void>("db_remove", { id }),
  dbTest: (conn: Partial<DbConnection> & { password?: string }) => call<string>("db_test", { conn }),
  dbDisconnect: (id: string) => call<void>("db_disconnect", { id }),
  dbSchema: (id: string) => call<DbSchema[]>("db_schema", { id }),
  dbSchemaText: (id: string, max?: number) => call<string>("db_schema_text", { id, max }),
  dbQuery: (id: string, text: string, o: { limit?: number; timeoutMs?: number; confirmed?: boolean } = {}) => call<QueryResult>("db_query", { id, text, ...o }),
  dbCancel: (id: string) => call<void>("db_cancel", { id }),
  dbBrowse: (id: string, o: DbBrowseOptions) => call<QueryResult & { total: number | null }>("db_browse", { id, o }),
  dbEdit: (id: string, edit: DbRowEdit) => call<{ affected: number }>("db_edit", { id, edit }),
  dbExport: (id: string, text: string, format: "csv" | "json", target: string) => call<{ rows: number }>("db_export", { id, text, format, target }),
  dbHistory: (id: string) => call<{ text: string; at: number; ms: number; rows?: number; ok: boolean; error?: string }[]>("db_history", { id }),
  dbDetect: (root: string) => call<DbDetected[]>("db_detect", { root }),
  dbAddDetected: (root: string, key: string) => call<DbConnection>("db_add_detected", { root, key }),
  gitCommitContext: (dir: string) => call<{ staged: boolean; files: string[]; diff: string; truncated: boolean; recent: string[] }>("git_commit_context", { dir }),
  agentWarm: (agent: string, key: string, cfg: Record<string, unknown>) => call<void>("agent_warm", { agent, key, cfg }),
  checkpointList: (root: string, chatKey: string) => call<{ turnId: string; time: number; files: { path: string; created: boolean }[] }[]>("checkpoint_list", { root, chatKey }),
  checkpointPre: (root: string, chatKey: string, path: string) => call<{ content: string | null; turnId: string } | null>("checkpoint_pre", { root, chatKey, path }),
  checkpointRestore: (root: string, chatKey: string, turnId: string, paths?: string[]) =>
    call<{ restored: string[]; removed: string[]; failed: string[] }>("checkpoint_restore", { root, chatKey, turnId, paths }),
  claudeCancel: (runId: string) => call<void>("claude_cancel", { runId }),

  // Sistem
  footprint: () => call<Footprint>("system_footprint"),
  discoverProjects: (parents: string[]) => call<FoundProject[]>("discover_projects", { parents }),
  power: () => call<PowerStatus>("power_status"),
  ports: () => call<ListeningPort[]>("list_ports"),
  kill: (pid: number, force = false) => call<void>("kill_process", { pid, force }),
  // Security & Trust Center
  securityStatus: (root?: string | null) => call<SecurityStatus>("security_status", { root: root ?? null }),
  securityAuditRecord: (entry: { category: SecurityAuditEntry["category"]; action: string; target: string; decision: SecurityAuditEntry["decision"]; detail?: string }) =>
    call<SecurityAuditEntry>("security_audit_record", entry),
  securityAuditClear: () => call<void>("security_audit_clear"),
  exthostUpdateCapabilities: (extId: string, capabilities: Record<string, string[]>, cap: string, granted: boolean) =>
    call<{ ok: boolean }>("exthost_update_capabilities", { extId, capabilities, cap, granted }),

  // Penyimpanan
  storeLoad: (key: string) => call<string | null>("store_load", { key }),
  storeSave: (key: string, json: string) => call<void>("store_save", { key, json }),

  // Watcher & pratinjau
  watch: (root: string, debounceMs: number, extra: string[] = []) => call<void>("watch_project", { root, debounceMs, extra }),
  unwatch: () => call<void>("unwatch_project"),
  previewRoot: (root: string | null, extraRoots: string[] = []) => call<void>("preview_set_root", { root, extraRoots }),
  previewOverride: (path: string, content: string | null) => call<void>("preview_set_override", { path, content }),
};

// ---------- Dialog, browser, jendela ----------

export async function pickFolder(): Promise<string | null> {
  if (bridge) return call<string | null>("dialog_open_folder");
  return isDemo ? "/Users/demo/alexel-project" : null;
}

export async function pickFile(filters?: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (bridge) return call<string | null>("dialog_open_file", { filters: filters ?? [] });
  return null;
}

export async function pickSavePath(defaultPath: string, filters?: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (bridge) return call<string | null>("dialog_save", { defaultPath, filters: filters ?? [] });
  return isDemo ? defaultPath : null;
}

export async function openExternal(url: string): Promise<void> {
  if (!/^(https?:|mailto:)/i.test(url)) return;
  if (bridge) await call("open_external", { url });
  else window.open(url, "_blank", "noopener");
}

/** URL pratinjau untuk berkas lokal (dilayani protokol alexelpreview://). */
export function previewUrl(path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const host = bridge?.windowId && bridge.windowId > 0 ? `w${bridge.windowId}` : "localhost";
  return `alexelpreview://${host}${encoded.startsWith("/") ? encoded : "/" + encoded}`;
}

export const setWindowTitle = (title: string) => (bridge ? call("window_set_title", { title }).catch(() => {}) : Promise.resolve());
export const setTrafficLights = (y: number) => (bridge ? call("window_set_traffic_lights", { y }).catch(() => {}) : Promise.resolve());
export const setTitlebarOverlay = (o: { height: number; color: string; symbolColor: string }) => (bridge ? call("window_set_titlebar_overlay", o).catch(() => {}) : Promise.resolve());
export const confirmWindowClose = () => (bridge ? call("window_close_confirmed") : Promise.resolve());
export const cancelWindowClose = () => (bridge ? call("window_close_cancelled").catch(() => {}) : Promise.resolve());
export const newWindow = (path?: string | null) => (bridge ? call<void>("window_new", { path: path ?? null }) : Promise.resolve());
export const pathForFile = (f: File): string | null => (bridge ? bridge.pathForFile(f) : null);

export interface DbBrowseOptions {
  schema: string | null;
  table: string;
  offset?: number;
  limit?: number;
  orderBy?: string | null;
  desc?: boolean;
  filters?: Record<string, string>;
}
export interface DbRowEdit {
  schema: string | null;
  table: string;
  key: Record<string, unknown>;
  values?: Record<string, unknown>;
  op: "update" | "insert" | "delete";
}
export interface DbDetected {
  key: string;
  name: string;
  kind: DbConnection["kind"];
  url?: string;
  file?: string;
  source: string;
  hasPassword: boolean;
}

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  published: { host: number; container: number }[];
  project: string | null;
  service: string | null;
  created: string;
  db: DbConnection["kind"] | null;
}
export interface DockerImage {
  id: string;
  repo: string;
  tag: string;
  size: string;
  created: string;
}

export type EmbeddingProvider = "none" | "ollama" | "onnx" | "openai" | "voyage" | "gemini";

export interface EmbeddingConfigView {
  provider: EmbeddingProvider;
  model: string;
  baseUrl: string;
  autoEmbed: boolean;
  hasKey: boolean;
  hasKeyByProvider: Record<EmbeddingProvider, boolean>;
  persistentSecrets: boolean;
}

export interface CodebaseIndexStats {
  indexed: boolean;
  files: number;
  symbols: number;
  calls: number;
  embeddings: number;
  provider: EmbeddingProvider;
  model: string;
  updatedAt: number | null;
  backend: "sqlite-fts5";
  workerIsolated?: boolean;
  workerPid?: number;
}

export interface WorkspaceSymbolHit {
  name: string;
  kind: string;
  rel: string;
  path: string;
  line: number;
  endLine: number;
  col: number;
  signature: string;
  container?: string;
  exported?: boolean;
}

export interface CallHierarchyItem {
  name: string;
  kind: string;
  rel: string;
  path: string;
  line: number;
  callSiteLine: number;
  signature: string;
  container?: string;
  children?: CallHierarchyItem[];
}

export interface CallHierarchyResult {
  symbol: string;
  definitions: WorkspaceSymbolHit[];
  incoming: CallHierarchyItem[];
  outgoing: CallHierarchyItem[];
}

export interface TestGateReport {
  status: "passed" | "failed" | "skipped";
  framework: string | null;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  summary: string;
  failedCases: { name: string; file?: string; line?: number; status: string; error?: string; stack?: string }[];
  ranAt: number;
}

export interface OrchestratorRunView {
  id: string;
  repoDir: string;
  prompt: string;
  agent: string;
  sessionKey: string;
  branch: string;
  baseBranch: string;
  worktreePath: string;
  status: "queued" | "running" | "testing" | "ready_to_merge" | "test_failed" | "merged" | "error" | "cancelled";
  output: string;
  error?: string;
  requireTestGate: boolean;
  testFramework?: string;
  testGate: TestGateReport | null;
  createdAt: number;
  finishedAt?: number;
}
