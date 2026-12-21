// Daftar command yang boleh dipanggil renderer. Nama & bentuk data sama dengan versi Tauri
// (lihat src/lib/ipc.ts), jadi frontend tidak perlu berubah.

import { ideServer, stopIde } from "./ide";
import { hostManager, readExtNetworkAllowlist, stopAllExtHostsAndWait } from "./exthost/manager";
import { managedInstall as installManaged, managedRemove } from "./managedServers";
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, powerMonitor, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as agents from "./agents";
import * as CP from "./checkpoints";
import * as CT from "./containers";
import * as HTTP from "./http";
import * as DK from "./docker";
import * as BR from "./browser";
import * as JP from "./jupyter";
import * as RM from "./remote";
import * as dap from "./dap";
import { checkUpdate, repoSlug } from "./update";
import { updateApply, updateCheck, updatePrepare } from "./updater";
import * as CI from "./codebaseIndex";
import * as claude from "./claude";
import * as X from "./extensions";
import { listExtRegistries, saveExtRegistries } from "./extRegistry";
import * as F from "./fsOps";
import * as G from "./git";
import * as GH from "./github";
import * as H from "./history";
import * as lsp from "./lsp";
import * as preview from "./preview";
import * as pty from "./pty";
import * as runner from "./runner";
import * as S from "./search";
import { clearSecurityAudit, getSecurityStatus, recordSecurityAudit, type SecurityAuditInput } from "./security";
import * as SYNC from "./sync";
import * as store from "./store";
import { discoverProjects } from "./projects";
import * as sys from "./system";
import { getExtCapabilities, gitEnv, isTrustedWorkspace, runCapture, type Ctx } from "./util";
import * as TR from "./testRunner";
import * as watcher from "./watcher";

type A = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Handler = (args: A, win: BrowserWindow | null) => unknown;

// Cold-boot lazy loaders for heavy optional subsystems (DB drivers, MCP, Live Share, Remote Server v4).
let dbMod: Promise<typeof import("./db/index")> | null = null;
let dbDetectMod: Promise<typeof import("./db/detect")> | null = null;
let mcpMod: Promise<typeof import("./agents/mcp")> | null = null;
let mcpRegistryMod: Promise<typeof import("./agents/mcpRegistry")> | null = null;
let mcpOAuthMod: Promise<typeof import("./agents/mcpOAuth")> | null = null;
let liveShareMod: Promise<typeof import("./liveShare")> | null = null;
let remoteServerMod: Promise<typeof import("./remoteServer")> | null = null;

const getDb = () => (dbMod ??= import("./db/index"));
const getDbDetect = () => (dbDetectMod ??= import("./db/detect"));
const getMcp = () => (mcpMod ??= import("./agents/mcp"));
const getMcpRegistry = () => (mcpRegistryMod ??= import("./agents/mcpRegistry"));
const getMcpOAuth = () => (mcpOAuthMod ??= import("./agents/mcpOAuth"));
const getLiveShare = () => (liveShareMod ??= import("./liveShare"));
const getRemoteServer = () => (remoteServerMod ??= import("./remoteServer"));

async function saveMcpRegistries(ctx: Ctx, rawList: unknown[]) {
  const [mcp, regMod] = await Promise.all([getMcp(), getMcpRegistry()]);
  const clean: import("./agents/mcpRegistry").McpRegistryConfig[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const parsed = regMod.sanitizeMcpRegistryConfig(item);
    if (!parsed) throw new Error("Konfigurasi MCP Registry tidak valid.");
    await mcp.assertSafeRemoteMcpUrl(parsed.baseUrl, false, { requireHttpsExceptLoopback: true });
    if (seen.has(parsed.id)) throw new Error(`ID MCP Registry duplikat: "${parsed.id}".`);
    seen.add(parsed.id);
    clean.push(parsed);
  }
  const final = clean.length ? clean : [regMod.defaultMcpRegistry()];
  const settingsFile = path.join(ctx.userData, "settings.json");
  let existing: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    if (raw && typeof raw === "object" && !Array.isArray(raw)) existing = raw as Record<string, unknown>;
  } catch {
    /* fresh settings */
  }
  await F.writeAtomic(settingsFile, JSON.stringify({ ...existing, mcpRegistries: final }, null, 2) + "\n");
  return final;
}

/** Stop per-window resources for lazy-loaded modules only if they were actually initialized. */
export function stopWindowLazySubsystems(winId: number): void {
  if (remoteServerMod) void remoteServerMod.then((m) => m.stopWindowRemoteServers(winId)).catch(() => {});
  if (mcpMod) void mcpMod.then((m) => m.closeWindowMcp(winId)).catch(() => {});
}

/** Stop global resources for lazy-loaded modules only if they were actually initialized. */
export function stopAllLazySubsystems(): void {
  if (remoteServerMod) void remoteServerMod.then((m) => m.stopAllRemoteServers()).catch(() => {});
  if (liveShareMod) void liveShareMod.then((m) => m.stopLiveShareHost()).catch(() => {});
  if (dbMod) void dbMod.then((m) => m.closeAll()).catch(() => {});
  if (mcpMod) void mcpMod.then((m) => m.killAllMcp()).catch(() => {});
}

export interface CommandHooks {
  confirmClose: (win: BrowserWindow) => void;
  cancelClose?: (win: BrowserWindow) => void;
  setMenu: (spec: unknown, win: BrowserWindow | null) => void;
  newWindow?: (initialPath?: string) => void;
  ctxFor?: (win: BrowserWindow | null) => Ctx;
  trackAgent?: (win: BrowserWindow | null, agent: unknown, key: string, active: boolean) => void;
}

export function buildCommands(defaultCtx: Ctx, hooks: CommandHooks): Record<string, Handler> {
  const ctxOf = (win: BrowserWindow | null): Ctx => hooks.ctxFor?.(win) ?? defaultCtx;
  const winIdOf = (win: BrowserWindow | null): number => ctxOf(win).windowId ?? 0;
  const requireTrusted = (win: BrowserWindow | null, dir: unknown, action: string): string => {
    if (typeof dir !== "string" || !dir.trim() || !isTrustedWorkspace(ctxOf(win), dir)) {
      throw new Error(`Workspace belum dipercaya: ${action} diblokir di mode terbatas.`);
    }
    return dir;
  };

  agents.registerBrowserBridge({
    capture: async (opts) => {
      const cap = opts?.tabId ? await BR.browserCapture(opts.tabId) : await BR.captureActiveBrowser();
      if (!cap) return { error: "No active browser tab available." };
      const b64 = cap.dataUrl.replace(/^data:image\/\w+;base64,/, "");
      return {
        url: "url" in cap && typeof cap.url === "string" ? cap.url : undefined,
        title: "title" in cap && typeof cap.title === "string" ? cap.title : undefined,
        dataUrl: cap.dataUrl,
        base64: b64,
        mediaType: "image/png",
        width: cap.width,
        height: cap.height,
      };
    },
    telemetry: async (opts) => {
      const t = opts?.tabId ? BR.browserTelemetry(opts.tabId) : BR.getActiveBrowserTelemetry();
      if (!t) return { url: "", console: [], network: [], inspected: null };
      const limit = opts?.limit && opts.limit > 0 ? opts.limit : 50;
      return {
        url: t.url,
        console: t.console.slice(-limit).map((c) => ({ level: c.level, message: c.message, source: c.sourceId, line: c.line, time: c.ts })),
        network: t.network.slice(-limit).map((n) => ({ url: n.url, method: n.method, status: n.status, error: n.error, time: n.ts })),
        inspected: t.inspected ? { ...t.inspected } : null,
      };
    },
  });

  return {
    // Berkas
    list_dir: (a) => F.listDir(a.dirPath),
    read_file_text: (a) => F.readText(a.path),
    read_file_image: (a) => F.readImage(a.path),
    read_file_head: (a) => F.readHead(String(a.path ?? ""), Number(a.max) || undefined),
    write_file_text: (a, w) => F.writeText(ctxOf(w), a.path, a.content),
    write_file_base64: (a) => F.writeAtomic(a.path, Buffer.from(a.data, "base64")),
    file_mtime: (a) => F.mtimeMs(a.path),
    create_file: (a) => F.createFile(a.path),
    create_dir: (a) => F.createDir(a.path),
    delete_entry: (a, w) => F.deleteEntry(ctxOf(w), a.path),
    restore_deleted: (a, w) => F.restoreDeleted(ctxOf(w), String(a.token), String(a.path)),
    rename_entry: (a) => F.renameEntry(a.oldPath, a.newPath),
    duplicate_entry: (a) => F.duplicateEntry(a.path),
    reveal_in_finder: (a, w) => ctxOf(w).reveal(a.path),

    // Time-travel
    history_list: (a, w) => H.historyList(ctxOf(w), a.path),
    history_read: (a, w) => H.historyRead(ctxOf(w), a.path, a.id),

    // Pencarian
    list_project_files: (a) => S.listProjectFiles(a.root),
    search_project: (a) => S.searchProject(a.root, a.query, a as never),
    replace_in_files: (a, w) => S.replaceInFiles(ctxOf(w), a.paths, a.query, a.replacement, a as never),
    scan_todos: (a) => S.scanTodos(a.root),
    project_overview: (a) => S.projectOverview(a.root),
    codebase_search: (a) => CI.searchCodebase(String(a.root ?? ""), String(a.query ?? ""), a.opts ?? undefined),
    codebase_index_stats: (a) => CI.getCodebaseIndexStatsAsync(String(a.root ?? "")),
    codebase_reindex: (a) => CI.indexWorkspace(String(a.root ?? ""), { force: true }),
    codebase_symbols: (a) => CI.searchWorkspaceSymbols(String(a.root ?? ""), String(a.query ?? ""), Number(a.limit) || 120),
    codebase_call_hierarchy: (a) =>
      CI.getCallHierarchy(
        String(a.root ?? ""),
        String(a.symbol ?? ""),
        typeof a.filePath === "string" ? a.filePath : null,
        Number(a.maxDepth) || 1
      ),
    codebase_embed_config_get: (_a, w) => CI.getEmbeddingConfigView(ctxOf(w)),
    codebase_embed_config_save: (a, w) => CI.saveEmbeddingConfig(ctxOf(w), (a.config ?? {}) as Record<string, unknown>),
    codebase_embed_test: (a, w) => CI.testEmbeddingConnection(ctxOf(w), a.config ? (a.config as Record<string, unknown>) : undefined),
    codebase_embed_sync: (a, w) => CI.embedCodebaseWorkspace(ctxOf(w), String(a.root ?? ""), a.opts ?? undefined),

    // Git
    git_status: (a) => G.gitStatus(a.projectDir),
    git_has_head: (a) => G.gitHasHead(a.projectDir),
    git_clone: (a) => G.gitClone(String(a.url ?? ""), String(a.parent ?? "")),
    git_stage: (a, w) => G.gitStage(requireTrusted(w, a.projectDir, "git stage"), a.paths),
    git_unstage: (a, w) => G.gitUnstage(requireTrusted(w, a.projectDir, "git unstage"), a.paths),
    git_discard: (a, w) => G.gitDiscard(ctxOf(w), requireTrusted(w, a.projectDir, "git discard"), a.paths, a.untracked),
    git_commit: (a, w) => G.gitCommit(requireTrusted(w, a.projectDir, "git commit"), a.message, !!a.amend),
    git_push: (a, w) => {
      const dir = requireTrusted(w, a.projectDir, "git push");
      return GH.withGitAuthEnv(ctxOf(w), (env) => G.gitPush(dir, env));
    },
    git_pull: (a, w) => {
      const dir = requireTrusted(w, a.projectDir, "git pull");
      return GH.withGitAuthEnv(ctxOf(w), (env) => G.gitPull(dir, typeof a.strategy === "string" ? (a.strategy as G.PullStrategy) : undefined, env));
    },
    git_pull_safe: (a, w) => G.gitPullSafe(requireTrusted(w, a.projectDir, "git pull"), typeof a.strategy === "string" ? (a.strategy as G.PullStrategy) : undefined),
    git_log: (a) => G.gitLog(a.projectDir, a.limit ?? 50, !!a.all),
    git_stash_list: (a) => G.gitStashList(a.projectDir),
    git_stash_push: (a, w) => G.gitStashPush(requireTrusted(w, a.projectDir, "git stash"), String(a.message ?? ""), !!a.untracked),
    git_stash_apply: (a, w) => G.gitStashApply(requireTrusted(w, a.projectDir, "git stash apply/pop"), String(a.ref ?? ""), !!a.pop),
    git_stash_drop: (a, w) => G.gitStashDrop(requireTrusted(w, a.projectDir, "git stash drop"), String(a.ref ?? "")),
    git_fetch: (a, w) => G.gitFetch(requireTrusted(w, a.projectDir, "git fetch")),
    git_branch_delete: (a, w) => G.gitBranchDelete(requireTrusted(w, a.projectDir, "hapus branch"), String(a.name ?? ""), !!a.force),
    git_branch_rename: (a, w) => G.gitBranchRename(requireTrusted(w, a.projectDir, "ubah nama branch"), String(a.from ?? ""), String(a.to ?? "")),
    git_remote_branches: (a) => G.gitRemoteBranches(a.projectDir),
    git_tags: (a) => G.gitTags(a.projectDir),
    git_tag_create: (a, w) => G.gitTagCreate(requireTrusted(w, a.projectDir, "buat tag"), String(a.name ?? ""), a.target ? String(a.target) : null, String(a.message ?? "")),
    git_tag_delete: (a, w) => G.gitTagDelete(requireTrusted(w, a.projectDir, "hapus tag"), String(a.name ?? "")),
    git_op_state: (a) => G.gitOpState(a.projectDir),
    git_merge: (a, w) => G.gitMerge(requireTrusted(w, a.projectDir, "git merge"), String(a.branch ?? "")),
    git_rebase: (a, w) => G.gitRebase(requireTrusted(w, a.projectDir, "git rebase"), String(a.onto ?? "")),
    git_cherry_pick: (a, w) => G.gitCherryPick(requireTrusted(w, a.projectDir, "git cherry-pick"), String(a.sha ?? "")),
    git_revert_commit: (a, w) => G.gitRevertCommit(requireTrusted(w, a.projectDir, "git revert"), String(a.sha ?? "")),
    git_op_continue: (a, w) => G.gitOpContinue(requireTrusted(w, a.projectDir, "lanjutkan operasi git")),
    git_op_abort: (a, w) => G.gitOpAbort(requireTrusted(w, a.projectDir, "batalkan operasi git")),
    git_apply_patch: (a, w) => G.gitApplyPatch(requireTrusted(w, a.projectDir, "terapkan patch"), String(a.patch ?? ""), !!a.cached, !!a.reverse),
    git_blame: (a) => G.gitBlame(String(a.path ?? "")),
    git_show_commit: (a) => G.gitShowCommit(a.projectDir, String(a.sha ?? "")),
    git_diff_branch: (a) => G.gitDiffBranch(String(a.projectDir ?? ""), String(a.baseRef ?? "main"), typeof a.headRef === "string" ? a.headRef : "HEAD"),
    git_log_filtered: (a) => G.gitLogFiltered(String(a.projectDir ?? ""), a.opts ?? {}),
    git_rebase_plan: (a) => G.gitRebasePlan(String(a.projectDir ?? ""), String(a.onto ?? "HEAD~5")),
    git_interactive_rebase: (a, w) => G.gitInteractiveRebase(requireTrusted(w, a.projectDir, "interactive rebase"), String(a.onto ?? "HEAD~5"), a.entries ?? []),
    git_branches: (a) => G.gitBranches(a.projectDir),
    git_checkout: (a, w) => G.gitCheckout(requireTrusted(w, a.projectDir, "git checkout"), a.branch, !!a.create, a.start ? String(a.start) : null),
    git_init: (a, w) => G.gitInit(requireTrusted(w, a.projectDir, "git init")),
    git_head_content: (a) => G.gitHeadContent(a.path, typeof a.projectDir === "string" ? a.projectDir : undefined),
    git_show_index: (a) => G.gitShowIndex(String(a.projectDir ?? ""), String(a.path ?? "")),
    git_diff_file: (a) => G.gitDiffFile(a.projectDir, a.path, !!a.staged),
    git_auto_commit_file: (a, w) => G.gitAutoCommitFile(requireTrusted(w, a.projectDir, "auto-commit git"), a.path, !!a.push),

    // Terminal & run
    pty_spawn: (a, w) =>
      a.target
        ? pty.ptySpawn(ctxOf(w), a.cwd, a.cols, a.rows, a.command, a.env, a.target)
        : pty.ptySpawn(ctxOf(w), a.cwd, a.cols, a.rows, a.command, a.env),
    pty_write: (a, w) => pty.ptyWrite(a.id, a.data, winIdOf(w)),
    pty_resize: (a, w) => pty.ptyResize(a.id, a.cols, a.rows, winIdOf(w)),
    pty_kill: (a, w) => pty.ptyKill(a.id, winIdOf(w)),
    command_for_file: (a) => runner.commandForFile(a.filePath, a.projectDir),
    detect_run_targets: (a, w) => runner.detectTargets(a.projectDir, process.platform, ctxOf(w)),
    test_detect: (a) => TR.detectTestFrameworks(String(a.root ?? "")),
    test_run: (a, w) => TR.runBuiltInTests(ctxOf(w), String(a.root ?? ""), a.opts ?? undefined),
    test_cancel: (a) => TR.cancelBuiltInTests(String(a.root ?? "")),
    test_last_failures: (a) => TR.getLastTestFailures(String(a.root ?? "")),
    gh_status: (a, w) => GH.ghAuthStatus(ctxOf(w), typeof a.dir === "string" ? a.dir : null),
    gh_login_web: (a, w) => GH.ghLoginWeb(ctxOf(w), typeof a.clientId === "string" ? a.clientId : undefined),
    gh_login_cancel: () => GH.ghCancelWebLogin(),
    gh_login_token: (a, w) => GH.ghLoginToken(ctxOf(w), String(a.token ?? "")),
    gh_logout: (_a, w) => GH.ghLogout(ctxOf(w)),
    gh_repos_list: (a, w) => GH.ghReposList(ctxOf(w), typeof a.query === "string" ? a.query : undefined),
    gh_clone_repo: (a, w) => GH.ghCloneRepo(ctxOf(w), String(a.repoOrUrl ?? ""), String(a.parentDir ?? "")),
    gh_pr_list: (a, w) => GH.ghPrList(ctxOf(w), String(a.dir ?? ""), typeof a.state === "string" ? a.state : undefined),
    gh_pr_view: (a, w) => GH.ghPrView(ctxOf(w), String(a.dir ?? ""), a.num),
    gh_pr_diff: (a, w) => GH.ghPrDiff(ctxOf(w), String(a.dir ?? ""), a.num),
    gh_pr_create: (a, w) => GH.ghPrCreate(ctxOf(w), String(a.dir ?? ""), a.input as never),
    gh_pr_comment: (a, w) => GH.ghPrComment(ctxOf(w), String(a.dir ?? ""), a.num as number | string, String(a.body ?? "")),
    gh_issue_list: (a, w) => GH.ghIssueList(ctxOf(w), String(a.dir ?? ""), typeof a.state === "string" ? a.state : undefined),
    gh_issue_view: (a, w) => GH.ghIssueView(ctxOf(w), String(a.dir ?? ""), a.num),
    sync_export: (a, w) => SYNC.syncExportBundle(ctxOf(w), typeof a.passphrase === "string" ? a.passphrase : undefined),
    sync_import: (a, w) => SYNC.syncImportBundle(ctxOf(w), String(a.payloadText ?? ""), typeof a.passphrase === "string" ? a.passphrase : undefined),
    sync_push_gist: (a, w) => SYNC.syncPushGist(ctxOf(w), { gistId: typeof a.gistId === "string" ? a.gistId : undefined, passphrase: typeof a.passphrase === "string" ? a.passphrase : undefined }),
    sync_pull_gist: (a, w) => SYNC.syncPullGist(ctxOf(w), String(a.gistId ?? ""), typeof a.passphrase === "string" ? a.passphrase : undefined),
    sync_push_git: (a, w) => SYNC.syncPushGit(ctxOf(w), String(a.repoUrl ?? ""), typeof a.passphrase === "string" ? a.passphrase : undefined),
    sync_pull_git: (a, w) => SYNC.syncPullGit(ctxOf(w), String(a.repoUrl ?? ""), typeof a.passphrase === "string" ? a.passphrase : undefined),
    wsl_list_distros: () => CT.detectWslDistros(),
    devcontainer_detect: (a) => CT.detectDevcontainer(String(a.root ?? "")),
    devcontainer_start: (a, w) => CT.startDevcontainer(ctxOf(w), String(a.root ?? "")),
    devcontainer_stop: (a) => CT.stopDevcontainer(String(a.containerId ?? "")),

    // Agen AI (Claude, Codex, Antigravity, ACP, BYOK)
    claude_detect: (_a, w) => claude.claudeDetect(ctxOf(w)),
    claude_inline: (a, w) => claude.claudeOnce(String(a.runId), String(a.projectDir ?? ""), String(a.prompt ?? ""), a.model === "default" ? "default" : "fast", ctxOf(w)),
    agent_status: (a, w) => agents.agentStatus(ctxOf(w), a.agent, a.cfg ?? undefined),
    agent_login: (a, w) => agents.agentLogin(ctxOf(w), a.agent, a.cfg ?? undefined),
    agent_logout: (a, w) => agents.agentLogout(ctxOf(w), a.agent, a.cfg ?? undefined),
    agent_skills_list: (a, w) => agents.listSkillsAndCommands(ctxOf(w), typeof a.root === "string" ? a.root : null),
    agent_skill_save: (a, w) => agents.saveCustomSkillOrCommand(ctxOf(w), typeof a.root === "string" ? a.root : null, a.input as agents.SaveCustomSkillInput),
    agent_skill_delete: (a, w) => agents.deleteCustomSkillOrCommand(ctxOf(w), typeof a.root === "string" ? a.root : null, String(a.id ?? "")),
    agent_skill_read: (a, w) =>
      agents.readSkillDocument(
        ctxOf(w),
        typeof a.root === "string" ? a.root : null,
        String(a.skillId ?? a.id ?? ""),
        typeof a.relPath === "string" ? a.relPath : typeof a.refPath === "string" ? a.refPath : undefined
      ),
    agent_plugin_preview: (a) =>
      agents.previewAgentPlugin(String(a.source ?? ""), {
        pluginId: typeof a.pluginId === "string" ? a.pluginId : undefined,
      }),
    agent_plugin_install: (a, w) =>
      agents.installAgentPlugin(
        ctxOf(w),
        String(a.source ?? ""),
        (a.opts && typeof a.opts === "object" ? a.opts : {}) as agents.InstallAgentPluginOpts
      ),
    agent_plugins_list: (a, w) => agents.listInstalledPlugins(ctxOf(w), typeof a.root === "string" ? a.root : null),
    agent_plugin_remove: (a, w) =>
      agents.removeInstalledPlugin(
        ctxOf(w),
        typeof a.root === "string" ? a.root : null,
        String(a.id ?? ""),
        a.scope === "project" ? "project" : a.scope === "global" ? "global" : undefined
      ),
    agent_memory_list: (a, w) => agents.listProjectMemory(ctxOf(w), typeof a.root === "string" ? a.root : null),
    agent_memory_save: (a, w) => agents.saveProjectMemory(ctxOf(w), String(a.root ?? ""), a.input as agents.SaveProjectMemoryInput),
    agent_memory_delete: (a, w) => agents.deleteProjectMemory(ctxOf(w), String(a.root ?? ""), String(a.id ?? "")),
    agent_memory_context: (a, w) => agents.readProjectMemoryContext(ctxOf(w), typeof a.root === "string" ? a.root : null, a.opts ?? undefined),
    arena_start: (a, w) => agents.startArenaRun(ctxOf(w), a as never),
    arena_cancel: (a) => agents.cancelArenaRun(String(a.runId ?? "")),
    arena_diff: (a) => agents.getArenaDiff(String(a.runId ?? ""), String(a.agent ?? "claude") as agents.AgentId),
    arena_pick_winner: (a, w) => agents.pickArenaWinner(ctxOf(w), String(a.runId ?? ""), String(a.winnerAgentId ?? "claude") as agents.AgentId),
    arena_cleanup: (a) => agents.cleanupArenaRun(String(a.runId ?? "")),
    arena_list: () => agents.listArenaRuns(),
    arena_test_gate: (a, w) =>
      agents.runArenaTestGate(
        ctxOf(w),
        String(a.runId ?? ""),
        String(a.agent ?? "claude") as agents.AgentId,
        typeof a.framework === "string" ? (a.framework as never) : undefined
      ),
    orchestrator_start: (a, w) => agents.startOrchestratorRun(ctxOf(w), a as never),
    orchestrator_list: () => agents.listOrchestratorRuns(),
    orchestrator_diff: (a) => agents.getOrchestratorDiff(String(a.runId ?? "")),
    orchestrator_retest: (a, w) =>
      agents.retestOrchestratorRun(ctxOf(w), String(a.runId ?? ""), {
        framework: typeof a.framework === "string" ? (a.framework as never) : undefined,
      }),
    orchestrator_merge: (a, w) =>
      agents.mergeOrchestratorRun(ctxOf(w), String(a.runId ?? ""), {
        forceBypassTestGate: !!a.forceBypassTestGate,
      }),
    orchestrator_cancel: (a) => agents.cancelOrchestratorRun(String(a.runId ?? "")),
    orchestrator_cleanup: (a) => agents.cleanupOrchestratorRun(String(a.runId ?? "")),
    agent_queue_list: (a, w) => agents.queueList(ctxOf(w), String(a.workspace ?? "")),
    agent_queue_enqueue: (a, w) => agents.queueEnqueue(ctxOf(w), a.item as never),
    agent_queue_update: (a, w) => agents.queueUpdate(ctxOf(w), String(a.workspace ?? ""), String(a.id ?? ""), a.patch as never),
    agent_queue_remove: (a, w) => agents.queueRemove(ctxOf(w), String(a.workspace ?? ""), String(a.id ?? "")),
    agent_queue_pause: (a, w) => agents.queueSetPaused(ctxOf(w), String(a.workspace ?? ""), !!a.paused),
    agent_queue_clear: (a, w) =>
      a.includeActive
        ? agents.queueClearAll(ctxOf(w), String(a.workspace ?? ""), typeof a.tabKey === "string" ? a.tabKey : undefined)
        : agents.queueClearCompleted(ctxOf(w), String(a.workspace ?? ""), {
            includeActive: !!a.includeActive,
            tabKey: typeof a.tabKey === "string" ? a.tabKey : undefined,
          }),
    agent_queue_notify: (a) => agents.queueNotify(String(a.title ?? ""), String(a.body ?? "")),
    skill_pack_preview: (a) => agents.previewSkillPack(String(a.source ?? "")),
    skill_pack_install: (a, w) => agents.installSkillPack(ctxOf(w), String(a.source ?? ""), a.opts as never),
    mcp_gallery_install: async (a, w) => (await getMcp()).installMcpFromGallery(ctxOf(w), typeof a.root === "string" ? a.root : null, a.opts as never),
    agent_install: (a, w) => agents.agentInstall(ctxOf(w), a.agent),
    agent_uninstall: (a, w) => agents.agentUninstall(ctxOf(w), a.agent),
    agent_installed: (a, w) => agents.agentInstalled(ctxOf(w), a.agent),
    agent_send: (a, w) => {
      const key = String(a.key ?? "");
      hooks.trackAgent?.(w, a.agent, key, true);
      return agents.agentSend(ctxOf(w), a.agent, key, a.cfg ?? {}, a.content);
    },
    agent_control: (a, w) => agents.agentControl(ctxOf(w), a.agent, String(a.key ?? ""), a.msg),
    agent_close: (a, w) => {
      const key = String(a.key ?? "");
      hooks.trackAgent?.(w, a.agent, key, false);
      return agents.agentClose(a.agent, key, winIdOf(w));
    },
    agent_sessions: (a, w) => agents.agentSessions(ctxOf(w), a.agent, String(a.cwd ?? "")),
    agent_once: (a, w) => agents.agentOnce(ctxOf(w), a.agent, String(a.runId ?? ""), String(a.cwd ?? ""), String(a.prompt ?? ""), a.cfg && typeof a.cfg === "object" ? a.cfg : undefined),
    agent_once_cancel: (a) => agents.agentOnceCancel(String(a.runId ?? "")),
    agent_complete: (a, w) =>
      agents.fimComplete(ctxOf(w), {
        requestId: typeof a.requestId === "string" ? a.requestId : undefined,
        prefix: String(a.prefix ?? ""),
        suffix: String(a.suffix ?? ""),
        filePath: typeof a.filePath === "string" ? a.filePath : typeof a.path === "string" ? a.path : undefined,
        language: typeof a.language === "string" ? a.language : undefined,
        diagnostics: Array.isArray(a.diagnostics) ? a.diagnostics.map(String) : undefined,
        profileId: typeof a.profileId === "string" ? a.profileId : undefined,
        model: typeof a.model === "string" ? a.model : undefined,
        maxTokens: typeof a.maxTokens === "number" ? a.maxTokens : undefined,
        timeoutMs: typeof a.timeoutMs === "number" ? a.timeoutMs : undefined,
        windowId: winIdOf(w),
      }),
    agent_complete_cancel: (a) => agents.fimCancel(typeof a.requestId === "string" ? a.requestId : undefined),
    set_workspace_diagnostics: (a) => {
      agents.setWorkspaceDiagnostics(String(a.root ?? ""), Array.isArray(a.items) ? a.items : []);
      return null;
    },
    git_commit_context: (a) => G.gitCommitContext(String(a.dir ?? "")),
    checkpoint_list: (a, w) => CP.checkpointList(ctxOf(w), String(a.root ?? ""), String(a.chatKey ?? "")),
    checkpoint_pre: (a, w) => CP.checkpointPre(ctxOf(w), String(a.root ?? ""), String(a.chatKey ?? ""), String(a.path ?? "")),
    checkpoint_restore: (a, w) => CP.checkpointRestore(ctxOf(w), String(a.root ?? ""), String(a.chatKey ?? ""), String(a.turnId ?? ""), Array.isArray(a.paths) ? a.paths.map(String) : null),
    agent_warm: (a, w) => {
      const key = String(a.key ?? "");
      hooks.trackAgent?.(w, a.agent, key, true);
      return agents.agentWarm(ctxOf(w), a.agent, key, a.cfg ?? {});
    },
    agent_session_load: (a, w) => agents.agentSessionLoad(ctxOf(w), a.agent, String(a.cwd ?? ""), String(a.id ?? "")),
    claude_cancel: (a) => claude.claudeCancel(a.runId),

    // BYOK / Local LLM
    byok_config: (_a, w) => agents.getByokPublicConfig(ctxOf(w)),
    byok_save: (a, w) => agents.saveByokConfig(ctxOf(w), a.config ?? a.cfg ?? {}),
    byok_set_key: (a, w) => {
      agents.setByokKey(ctxOf(w), String(a.profileId ?? ""), typeof a.apiKey === "string" ? a.apiKey : null);
      return null;
    },
    byok_models: (a, w) => agents.listByokModels(ctxOf(w), a.cfg ?? undefined),
    byok_test: (a, w) => agents.testByokConnection(ctxOf(w), a.cfg ?? undefined),
    byok_compact: (a, w) =>
      agents.byokCompact(ctxOf(w), {
        key: String(a.key ?? ""),
        cwd: typeof a.cwd === "string" ? a.cwd : undefined,
        profileId: typeof a.profileId === "string" ? a.profileId : undefined,
        model: typeof a.model === "string" ? a.model : undefined,
      }),

    // MCP Servers & Project Rules
    mcp_list: async (a, w) => (await getMcp()).loadMcpServers(ctxOf(w), typeof a.root === "string" ? a.root : null),
    mcp_save_global: async (a, w) => (await getMcp()).saveGlobalMcpServers(ctxOf(w), Array.isArray(a.servers) ? a.servers : []),
    mcp_save_project: async (a, w) => (await getMcp()).saveProjectMcpServers(String(a.root ?? ""), Array.isArray(a.servers) ? a.servers : [], ctxOf(w)),
    mcp_probe: async (a, w) => (await getMcp()).probeMcpServer(a.server ?? {}, typeof a.cwd === "string" ? a.cwd : null, ctxOf(w)),
    mcp_tools: async (a, w) => {
      const mcp = await getMcp();
      return a.includeBuiltin !== undefined
        ? mcp.listAllMcpTools(ctxOf(w), typeof a.cwd === "string" ? a.cwd : null, { includeBuiltin: !!a.includeBuiltin })
        : mcp.listAllMcpTools(ctxOf(w), typeof a.cwd === "string" ? a.cwd : null);
    },
    mcp_call_tool: async (a, w) => {
      const cwd = typeof a.cwd === "string" && a.cwd.trim() ? a.cwd : null;
      if (cwd) requireTrusted(w, cwd, "menjalankan alat MCP");
      const ctx = ctxOf(w);
      const serverId = String(a.serverId ?? "");
      const toolName = String(a.toolName ?? "");
      recordSecurityAudit(ctx, {
        category: "mcp",
        action: "mcp_call_tool",
        target: `${serverId}/${toolName}`,
        decision: "allowed",
        detail: cwd ?? "global",
      });
      return (await getMcp()).callMcpTool(
        ctx,
        serverId,
        toolName,
        (a.args && typeof a.args === "object" && !Array.isArray(a.args) ? a.args : {}) as Record<string, unknown>,
        cwd
      );
    },
    mcp_resources: async (a, w) => (await getMcp()).listAllMcpResources(ctxOf(w), typeof a.cwd === "string" ? a.cwd : null),
    mcp_read_resource: async (a, w) =>
      (await getMcp()).readMcpResource(ctxOf(w), String(a.serverId ?? ""), String(a.uri ?? ""), typeof a.cwd === "string" ? a.cwd : null),
    mcp_prompts: async (a, w) => (await getMcp()).listAllMcpPrompts(ctxOf(w), typeof a.cwd === "string" ? a.cwd : null),
    mcp_get_prompt: async (a, w) =>
      (await getMcp()).getMcpPrompt(
        ctxOf(w),
        String(a.serverId ?? ""),
        String(a.name ?? ""),
        (a.args && typeof a.args === "object" && !Array.isArray(a.args) ? a.args : undefined) as Record<string, string> | undefined,
        typeof a.cwd === "string" ? a.cwd : null
      ),
    mcp_builtin_status: () => agents.getBuiltinMcpStatus(),
    mcp_registry_list: async (_a, w) => (await getMcpRegistry()).getMcpRegistries(ctxOf(w)),
    mcp_registry_save: async (a, w) => saveMcpRegistries(ctxOf(w), Array.isArray(a.registries) ? a.registries : []),
    mcp_registry_search: async (a, w) =>
      (await getMcpRegistry()).searchMcpRegistry(ctxOf(w), {
        query: typeof a.query === "string" ? a.query : undefined,
        limit: typeof a.limit === "number" ? a.limit : undefined,
        cursor: typeof a.cursor === "string" ? a.cursor : undefined,
        registryId: typeof a.registryId === "string" ? a.registryId : undefined,
        updatedSince: typeof a.updatedSince === "string" ? a.updatedSince : undefined,
      }),
    mcp_registry_server: async (a, w) =>
      (await getMcpRegistry()).getMcpRegistryServer(
        ctxOf(w),
        String(a.serverName ?? ""),
        typeof a.version === "string" ? a.version : "latest",
        typeof a.registryId === "string" ? a.registryId : undefined
      ),
    mcp_oauth_connect: async (a, w) => {
      const ctx = ctxOf(w);
      const [mcp, oauthMod] = await Promise.all([getMcp(), getMcpOAuth()]);
      const rawSrv = (a.server && typeof a.server === "object" ? a.server : {}) as Record<string, unknown>;
      const defaultScope = rawSrv.scope === "project" ? "project" : "global";
      const root = typeof a.root === "string" && a.root.trim() ? a.root : null;
      if (defaultScope === "project") requireTrusted(w, root, "menghubungkan OAuth MCP proyek");
      const server = mcp.sanitizeMcpServer(rawSrv as never, defaultScope);
      if (!server) throw new Error("Konfigurasi server Remote MCP tidak valid.");
      const oauth = await oauthMod.startMcpOAuthFlow(ctx, server, {
        scopes: Array.isArray(a.scopes) ? a.scopes.map(String) : undefined,
        redirectMode: a.redirectMode === "uri" ? "uri" : a.redirectMode === "loopback" ? "loopback" : undefined,
      });
      if (defaultScope === "project" && root) {
        const existing = mcp.loadProjectMcpServers(root, ctx);
        if (existing.some((s) => s.id === server.id)) {
          await mcp.saveProjectMcpServers(
            root,
            existing.map((s) => (s.id === server.id ? { ...s, oauth } : s)),
            ctx
          );
        }
      } else {
        const existing = mcp.loadGlobalMcpServers(ctx);
        if (existing.some((s) => s.id === server.id)) {
          await mcp.saveGlobalMcpServers(
            ctx,
            existing.map((s) => (s.id === server.id ? { ...s, oauth } : s))
          );
        }
      }
      const status = oauthMod.getMcpOAuthStatus(ctx, { ...server, oauth });
      return { ok: true, oauth, status };
    },
    mcp_oauth_disconnect: async (a, w) => {
      const ctx = ctxOf(w);
      const scope = a.scope === "project" ? "project" : "global";
      const serverId = String(a.serverId ?? "");
      let root: string | null = null;
      if (scope === "project") {
        root = requireTrusted(w, String(a.root ?? ""), "Putuskan OAuth MCP project");
      }
      const [oauthMod, mcp] = await Promise.all([getMcpOAuth(), getMcp()]);
      await oauthMod.revokeMcpOAuthToken(ctx, serverId, scope);
      mcp.closeMcpServerClient(serverId, scope, root);
      if (scope === "project" && root) {
        const existing = mcp.loadProjectMcpServers(root, ctx);
        if (existing.some((s) => s.id === serverId)) {
          await mcp.saveProjectMcpServers(
            root,
            existing.map((s) => (s.id === serverId ? { ...s, oauth: s.oauth ? { ...s.oauth, enabled: false } : undefined } : s)),
            ctx
          );
        }
      } else {
        const existing = mcp.loadGlobalMcpServers(ctx);
        if (existing.some((s) => s.id === serverId)) {
          await mcp.saveGlobalMcpServers(
            ctx,
            existing.map((s) => (s.id === serverId ? { ...s, oauth: s.oauth ? { ...s.oauth, enabled: false } : undefined } : s))
          );
        }
      }
      return { ok: true };
    },
    mcp_oauth_status: async (a, w) =>
      (await getMcpOAuth()).getMcpOAuthStatus(ctxOf(w), (a.server && typeof a.server === "object" ? a.server : {}) as never),
    rules_list: (a) => agents.listProjectRules(typeof a.root === "string" ? a.root : null),
    rules_save: (a, w) => agents.saveProjectRule(String(a.root ?? ""), String(a.relPath ?? ""), String(a.content ?? ""), ctxOf(w)),
    rules_context: (a, w) => agents.readProjectRulesContext(typeof a.root === "string" ? a.root : null, ctxOf(w)),

    // Git Worktree untuk sesi agen paralel
    worktree_create: (a, w) => {
      const dir = requireTrusted(w, a.repoDir ?? a.root, "membuat worktree");
      return agents.createAgentWorktree(ctxOf(w), dir, typeof a.label === "string" ? a.label : undefined);
    },
    worktree_list: (a) => agents.listAgentWorktrees(String(a.repoDir ?? a.root ?? "")),
    worktree_diff: (a) => agents.diffAgentWorktree(String(a.worktreePath ?? ""), typeof a.baseBranch === "string" ? a.baseBranch : undefined),
    worktree_merge: (a, w) => {
      const dir = requireTrusted(w, a.repoDir ?? a.root, "merge worktree");
      return agents.mergeAgentWorktree(dir, String(a.worktreePath ?? ""), String(a.branch ?? ""), typeof a.baseBranch === "string" ? a.baseBranch : undefined, ctxOf(w));
    },
    worktree_remove: (a, w) => {
      const dir = requireTrusted(w, a.repoDir ?? a.root, "menghapus worktree");
      return agents.removeAgentWorktree(dir, String(a.worktreePath ?? ""), typeof a.branch === "string" ? a.branch : undefined, !!a.force, ctxOf(w));
    },
    worktree_cleanup_tab: (a, w) => {
      const dir = requireTrusted(w, a.repoDir ?? a.root, "membersihkan worktree");
      return agents.cleanupWorktreeOnTabClose(dir, String(a.worktreePath ?? ""), typeof a.branch === "string" ? a.branch : undefined, {
        force: !!a.force,
        baseBranch: typeof a.baseBranch === "string" ? a.baseBranch : undefined,
        ctx: ctxOf(w),
      });
    },

    // Debug (DAP)
    dap_status: (a, w) => dap.adapterStatus(ctxOf(w), a.kind),
    dap_install_jsdebug: (_a, w) => dap.installJsDebug(ctxOf(w)),
    dap_start: (a, w) => dap.dapStart(ctxOf(w), String(a.id ?? ""), a.kind, String(a.cwd ?? "")),
    dap_start_child: (a, w) => dap.dapStartChild(ctxOf(w), String(a.parent ?? ""), String(a.id ?? "")),
    dap_send: (a, w) => dap.dapSend(String(a.id ?? ""), a.message, winIdOf(w)),
    dap_stop: (a, w) => dap.dapStop(String(a.id ?? ""), winIdOf(w)),
    dap_build: (a, w) => dap.buildForDebug(String(a.file ?? ""), ctxOf(w)),

    // Ekstensi (Multi-Registry Open VSX + .vsix langsung + graf dependensi)
    ext_search: (a, w) =>
      X.extSearch(ctxOf(w), {
        query: String(a.query ?? ""),
        category: a.category ?? null,
        sortBy: a.sortBy,
        offset: Number(a.offset) || 0,
        size: Number(a.size) || undefined,
        registryId: typeof a.registryId === "string" ? a.registryId : null,
      }),
    ext_lookup: (a, w) =>
      X.extLookup(ctxOf(w), Array.isArray(a.ids) ? a.ids.map(String) : [], typeof a.registryId === "string" ? a.registryId : null),
    ext_inspect: (a, w) =>
      X.extInspect(
        String(a.namespace ?? ""),
        String(a.name ?? ""),
        String(a.manifestUrl ?? ""),
        ctxOf(w),
        typeof a.registryId === "string" ? a.registryId : null
      ),
    ext_details: (a, w) =>
      X.extDetails(ctxOf(w), String(a.namespace ?? ""), String(a.name ?? ""), typeof a.registryId === "string" ? a.registryId : null),
    ext_updates: (_a, w) => X.extUpdates(ctxOf(w)),
    ext_install: (a, w) =>
      X.extInstall(ctxOf(w), String(a.namespace ?? ""), String(a.name ?? ""), a.version ?? null, {
        registryId: typeof a.registryId === "string" ? a.registryId : null,
        installDependencies: !!a.installDependencies,
      }),
    ext_registries_list: (_a, w) => listExtRegistries(ctxOf(w)),
    ext_registries_save: (a, w) => saveExtRegistries(ctxOf(w), Array.isArray(a.registries) ? a.registries : []),
    ext_inspect_vsix: (a, w) => X.extInspectVsix(ctxOf(w), a.source as X.VsixSource),
    ext_install_vsix: (a, w) =>
      X.extInstallFromVsix(ctxOf(w), a.source as X.VsixSource, (a.opts && typeof a.opts === "object" ? a.opts : {}) as X.InstallVsixOpts),
    ext_resolve_graph: (a, w) =>
      X.resolveExtensionGraph(
        ctxOf(w),
        (a.pkg && typeof a.pkg === "object" ? a.pkg : {}) as never,
        typeof a.registryId === "string" ? a.registryId : null
      ),
    ext_list: (a, w) => X.extList(ctxOf(w), typeof a.lang === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(a.lang) ? a.lang : "en"),
    ext_remove: async (a, w) => {
      const ctx = ctxOf(w);
      const id = String(a.id ?? "");
      const meta = X.extList(ctx).find((e) => e.id.toLowerCase() === id.toLowerCase());
      const canonicalId = meta?.id ?? id;
      if (meta?.hasCode) {
        await stopAllExtHostsAndWait();
      }
      X.extRemove(ctx, canonicalId);
    },
    ext_read_file: (a, w) => X.extReadFile(ctxOf(w), a.id, a.path),

    // Language server
    lsp_status: (_a, w) => lsp.serverStatus(ctxOf(w)),
    lsp_install: (a, w) => installManaged(ctxOf(w), String(a.id)),
    lsp_remove: async (a, w) => {
      const id = String(a.id ?? "");
      await lsp.stopLspByIdAndWait(id);
      managedRemove(ctxOf(w), id);
      return null;
    },
    lsp_start: (a, w) => lsp.lspStart(ctxOf(w), a.serverId, a.root),
    lsp_send: (a, w) => lsp.lspSend(a.key, a.message, winIdOf(w)),
    lsp_stop: (a, w) => lsp.lspStop(a.key, winIdOf(w)),

    // Sistem
    discover_projects: (a) => discoverProjects(Array.isArray(a.parents) ? (a.parents as string[]) : []),
    system_footprint: () => {
      const m = app.getAppMetrics();
      const kb = m.reduce((s, p) => s + (p.memory?.workingSetSize ?? 0), 0);
      const cpu = m.reduce((s, p) => s + (p.cpu?.percentCPUUsage ?? 0), 0);
      return { core_mb: Math.round(kb / 102.4) / 10, cpu_percent: Math.round(cpu * 10) / 10, uptime_s: Math.round(process.uptime()), processes: m.length };
    },
    power_status: () => sys.powerStatus(powerMonitor.isOnBatteryPower()),
    list_ports: () => sys.listPorts(),
    kill_process: (a) => sys.killProcess(a.pid, !!a.force, app.getAppMetrics().map((m) => m.pid)),

    // Penyimpanan & watcher & pratinjau
    store_load: (a, w) => store.storeLoad(ctxOf(w), a.key),
    store_save: (a, w) => store.storeSave(ctxOf(w), a.key, a.json),
    settings_path: (_a, w) => path.join(ctxOf(w).userData, "settings.json"),
    watch_project: (a, w) => watcher.watchProject(ctxOf(w), a.root, a.debounceMs ?? 300, Array.isArray(a.extra) ? a.extra.filter((x: unknown): x is string => typeof x === "string") : []),
    unwatch_project: (_a, w) => watcher.unwatch(ctxOf(w)),
    preview_set_root: (a, w) => preview.setRoot(a.root ?? null, winIdOf(w), Array.isArray(a.extraRoots) ? a.extraRoots.filter((x: unknown): x is string => typeof x === "string") : []),
    preview_set_override: (a, w) => preview.setOverride(a.path, a.content ?? null, winIdOf(w)),

    // Database (lazy-loaded on first invocation)
    db_list: async (_a, w) => {
      const DB = await getDb();
      return DB.listConnections(ctxOf(w)).map((c) => ({ ...c, connected: DB.isConnected(c.id) }));
    },
    db_save: async (a, w) => (await getDb()).saveConnection(ctxOf(w), a.conn ?? {}),
    db_remove: async (a, w) => (await getDb()).removeConnection(ctxOf(w), String(a.id)),
    db_test: async (a, w) => (await getDb()).testConnection(ctxOf(w), a.conn ?? {}),
    db_disconnect: async (a) => (await getDb()).disconnect(String(a.id)),
    db_schema: async (a, w) => (await getDb()).schema(ctxOf(w), String(a.id)),
    db_schema_text: async (a, w) => {
      const DB = await getDb();
      const c = DB.listConnections(ctxOf(w)).find((x) => x.id === a.id);
      if (!c) throw new Error("Koneksi tidak ditemukan.");
      return DB.schemaText(c.kind, await DB.schema(ctxOf(w), c.id), Number(a.max) || undefined);
    },
    db_query: async (a, w) => (await getDb()).query(ctxOf(w), String(a.id), String(a.text ?? ""), { limit: a.limit, timeoutMs: a.timeoutMs, confirmed: !!a.confirmed }),
    db_cancel: async (a) => (await getDb()).cancel(String(a.id)),
    db_browse: async (a, w) => (await getDb()).browse(ctxOf(w), String(a.id), a.o),
    db_edit: async (a, w) => (await getDb()).editRow(ctxOf(w), String(a.id), a.edit),
    db_export: async (a, w) => (await getDb()).exportQuery(ctxOf(w), String(a.id), String(a.text ?? ""), a.format === "json" ? "json" : "csv", String(a.target)),
    db_history: async (a, w) => (await getDb()).history(ctxOf(w), String(a.id)),
    db_detect: async (a) => (await getDbDetect()).detect(String(a.root ?? "")),
    db_add_detected: async (a, w) => {
      const [DB, { detectFull }] = await Promise.all([getDb(), getDbDetect()]);
      const ctx = ctxOf(w);
      const d = detectFull(String(a.root ?? "")).find((x) => x.key === a.key);
      if (!d) throw new Error("Saran koneksi tidak ditemukan lagi.");
      const existing = DB.listConnections(ctx).find((c) => c.kind === d.kind && (c.url ?? c.file) === (d.url ?? d.file));
      if (existing) return existing;
      return DB.saveConnection(ctx, { kind: d.kind, name: d.name, url: d.url, file: d.file, password: d.password, env: "dev" });
    },

    // Remote SSH (OpenSSH sistem)
    remote_hosts: (_a, w) => RM.listHosts(ctxOf(w)),
    remote_save_host: (a, w) => RM.saveHost(ctxOf(w), String(a.target ?? ""), !!a.remove),
    remote_connect: (a) => RM.connect(String(a.target)),
    remote_list: (a) => RM.listDir(String(a.target), String(a.dir)),
    remote_open: (a, w) => RM.openRemote(ctxOf(w), String(a.target), String(a.path)),
    remote_push: (a, w) => RM.pushMirror(ctxOf(w), String(a.local), { force: !!a.force }),
    remote_from_mirror: (a, w) => RM.fromMirror(ctxOf(w), String(a.local)),
    remote_op: (a) => RM.remoteOp(String(a.target), a.op, String(a.a), a.b === undefined ? undefined : String(a.b)),
    remote_terminal_cmd: (a) => RM.terminalCommand(String(a.target), a.dir ? String(a.dir) : undefined),
    remote_disconnect: (a) => RM.closeMaster(String(a.target)),
    remote_forward_list: (a) => RM.remoteForwardList(typeof a.hostId === "string" ? a.hostId : undefined),
    remote_forward_add: (a) =>
      RM.remoteForwardAdd({
        hostId: String(a.hostId ?? a.target ?? ""),
        localPort: Number(a.localPort),
        remoteHost: typeof a.remoteHost === "string" ? a.remoteHost : undefined,
        remotePort: Number(a.remotePort),
      }),
    remote_forward_remove: async (a) => {
      const r = await RM.remoteForwardRemove({ id: String(a.id ?? "") });
      return { ok: r.removed, removed: r.removed };
    },
    remote_search: (a) => RM.remoteSearch(String(a.target ?? ""), String(a.remoteRoot ?? ""), String(a.query ?? ""), a.opts ?? undefined),
    remote_git_status: (a) => RM.remoteGitStatus(String(a.target ?? ""), String(a.remoteRoot ?? "")),
    remote_git_diff: (a) => RM.remoteGitDiff(String(a.target ?? ""), String(a.remoteRoot ?? ""), typeof a.relPath === "string" ? a.relPath : undefined, !!a.staged),
    remote_git_branches: (a) => RM.remoteGitBranches(String(a.target ?? ""), String(a.remoteRoot ?? "")),
    // True Remote Server Architecture v4 (multiplexed daemon over SSH / WSL / Docker — lazy-loaded & window-isolated)
    remote_server_connect: async (a, w) => {
      const target = (a.target && typeof a.target === "object" ? a.target : {}) as Record<string, unknown>;
      if (target.kind === "local") {
        requireTrusted(w, a.dir ?? target.cwd ?? a.root ?? target.root, "menghubungkan remote server");
      } else if (a.dir !== undefined) {
        requireTrusted(w, a.dir, "menghubungkan remote server");
      }
      const ctx = ctxOf(w);
      recordSecurityAudit(ctx, {
        category: "trust",
        action: "remote.server.connect",
        target: String(target.target ?? target.distro ?? target.containerId ?? target.cwd ?? target.kind ?? "unknown"),
        decision: "allowed",
        detail: `Remote Server v4 (${String(target.kind ?? "unknown")})`,
      });
      const RS = await getRemoteServer();
      return RS.connectRemoteServer(ctx, a.target as never, typeof a.root === "string" ? { root: a.root } : undefined);
    },
    remote_server_list: async (_a, w) => (await getRemoteServer()).listRemoteServers(winIdOf(w)),
    remote_server_disconnect: async (a, w) => (await getRemoteServer()).disconnectRemoteServer(String(a.sessionId ?? ""), winIdOf(w)),
    remote_server_rpc: async (a, w) => (await getRemoteServer()).remoteDaemonCall(String(a.sessionId ?? ""), String(a.method ?? ""), a.params ?? undefined, undefined, winIdOf(w)),
    remote_server_spawn: async (a, w) => (await getRemoteServer()).remoteSpawnChannel(String(a.sessionId ?? ""), a.opts as never, winIdOf(w)),
    remote_server_write: async (a, w) => (await getRemoteServer()).remoteChannelWrite(String(a.sessionId ?? ""), String(a.channelId ?? ""), String(a.data ?? ""), winIdOf(w)),
    remote_server_kill: async (a, w) => (await getRemoteServer()).remoteChannelKill(String(a.sessionId ?? ""), String(a.channelId ?? ""), winIdOf(w)),
    remote_server_watch: async (a, w) => (await getRemoteServer()).remoteWatchStart(String(a.sessionId ?? ""), String(a.dir ?? ""), winIdOf(w)),
    remote_server_unwatch: async (a, w) => (await getRemoteServer()).remoteWatchStop(String(a.sessionId ?? ""), String(a.watchId ?? ""), winIdOf(w)),
    // Real-Time Multiplayer Collaboration (CRDT Live Share — lazy-loaded)
    liveshare_host_start: async (a, w) => {
      if (a.dir !== undefined || a.root !== undefined) {
        requireTrusted(w, a.dir ?? a.root, "memulai host Live Share");
      }
      const rawOpts = a.opts && typeof a.opts === "object" ? (a.opts as Record<string, unknown>) : undefined;
      const safeOpts = rawOpts
        ? {
            ...(typeof rawOpts.host === "string" ? { host: rawOpts.host } : {}),
            ...(typeof rawOpts.port === "number" ? { port: rawOpts.port } : {}),
            ...(rawOpts.allowNonLoopback === true ? { allowNonLoopback: true } : {}),
            ...(Array.isArray(rawOpts.iceServers) ? { iceServers: rawOpts.iceServers as never } : {}),
          }
        : undefined;
      return (await getLiveShare()).startLiveShareHost(ctxOf(w), safeOpts);
    },
    liveshare_host_status: async () => (await getLiveShare()).getLiveShareHostStatus(),
    liveshare_host_stop: async () => (await getLiveShare()).stopLiveShareHost(),

    // Notebook (Jupyter Server lokal)
    jupyter_specs: (a, w) => JP.kernelSpecs(String(a.root ?? ""), a.jupyter ?? null, ctxOf(w)),
    jupyter_start: (a, w) => JP.startKernel(ctxOf(w), String(a.root ?? ""), a.name ?? null, a.jupyter ?? null),
    jupyter_execute: (a, w) => JP.execute(String(a.id), String(a.cell), String(a.code ?? ""), ctxOf(w)),
    jupyter_interrupt: (a, w) => JP.interrupt(String(a.id), ctxOf(w)),
    jupyter_restart: (a, w) => JP.restart(String(a.id), ctxOf(w)),
    jupyter_shutdown: (a, w) => JP.shutdownKernel(String(a.id), ctxOf(w)),

    // Tab browser (WebContentsView)
    browser_create: (a, win) => {
      if (!win) throw new Error("Jendela tidak ditemukan.");
      return BR.createBrowser(ctxOf(win), win, String(a.url ?? ""), String(a.tag ?? ""));
    },
    browser_bounds: (a, w) => BR.setBounds(Number(a.id), { x: Number(a.x) || 0, y: Number(a.y) || 0, width: Number(a.width) || 0, height: Number(a.height) || 0, visible: !!a.visible }, winIdOf(w)),
    browser_navigate: (a, w) => BR.navigate(Number(a.id), String(a.url ?? ""), winIdOf(w)),
    browser_control: (a, w) => BR.control(Number(a.id), a.action, winIdOf(w)),
    browser_emulate: (a, w) => BR.emulate(Number(a.id), a.device ?? null, winIdOf(w)),
    browser_screenshot: (a, w) => BR.screenshot(Number(a.id), winIdOf(w)),
    browser_destroy: (a, w) => BR.destroyBrowser(Number(a.id), winIdOf(w)),
    browser_clear_data: () => BR.clearBrowserData(),
    browser_telemetry: (a, w) => BR.browserTelemetry(a.id, winIdOf(w)),
    browser_capture: (a, w) => BR.browserCapture(a.id, winIdOf(w)),
    browser_inspect_mode: (a, w) => BR.browserInspectMode(a.id, !!a.enabled, winIdOf(w)),
    browser_clear_telemetry: (a, w) => {
      BR.browserClearTelemetry(a.id, winIdOf(w));
      return null;
    },

    // Docker & .env
    docker_info: () => DK.dockerInfo(),
    docker_containers: () => DK.listContainers(),
    docker_images: () => DK.listImages(),
    docker_stats: () => DK.containerStats(),
    docker_action: (a) => DK.containerAction(String(a.id), a.action),
    docker_rmi: (a) => DK.removeImage(String(a.id)),
    docker_db_connect: (a, w) => DK.connectContainerDb(ctxOf(w), String(a.id)),
    env_git_ignored: async (a) => {
      const r = await runCapture("git", ["check-ignore", "-q", "--", String(a.file)], { cwd: String(a.root), timeoutMs: 8000, env: gitEnv() }).catch(() => null);
      return r?.code === 0 ? true : r?.code === 1 ? false : null;
    },

    // HTTP / API client
    http_send: (a, w) => {
      const ctx = ctxOf(w);
      const req = (a.req && typeof a.req === "object" ? a.req : {}) as HTTP.HttpRequest;
      const root = typeof req.root === "string" && req.root.trim() ? req.root : null;
      return HTTP.sendHttp(ctx, String(a.id), {
        ...req,
        root,
        trusted: root ? isTrustedWorkspace(ctx, root) : false,
      });
    },
    http_cancel: (a) => HTTP.cancelHttp(String(a.id)),
    http_secrets: (_a, w) => HTTP.listHttpSecrets(ctxOf(w)),
    http_secret_set: (a, w) => HTTP.setHttpSecret(ctxOf(w), String(a.name ?? ""), typeof a.value === "string" ? a.value : null),

    // Khusus Electron: dialog, browser, jendela, clipboard
    dialog_open_folder: async (_a, win) => {
      const r = win ? await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"], title: "Pilih folder project" }) : await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    dialog_open_file: async (a, win) => {
      const opts = { properties: ["openFile" as const], filters: Array.isArray(a.filters) ? a.filters : [] };
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    dialog_save: async (a, win) => {
      const opts = { defaultPath: a.defaultPath, filters: a.filters };
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      return r.canceled ? null : r.filePath ?? null;
    },
    open_external: (a) => {
      if (typeof a.url === "string" && /^(https?:|mailto:)/i.test(a.url)) return shell.openExternal(a.url);
    },
    window_new: (a) => {
      hooks.newWindow?.(typeof a.path === "string" && a.path ? a.path : undefined);
      return null;
    },
    window_open_folder_new: async (_a, win) => {
      const opts = { properties: ["openDirectory" as const, "createDirectory" as const], title: "Pilih folder project" };
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      const p = r.canceled ? null : r.filePaths[0] ?? null;
      if (p) hooks.newWindow?.(p);
      return p;
    },
    window_set_title: (a, win) => win?.setTitle(String(a.title ?? "Alexel Studio")),
    window_set_traffic_lights: (a, win) => {
      if (process.platform === "darwin" && win && typeof a.y === "number") win.setWindowButtonPosition({ x: 16, y: Math.max(6, Math.round(a.y)) });
    },
    /** Windows/Linux: warna & tinggi tombol jendela OS di title bar, mengikuti desain aktif. */
    window_set_titlebar_overlay: (a, win) => {
      if (process.platform === "darwin" || !win) return null;
      const ok = (c: unknown) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
      try {
        win.setTitleBarOverlay({ ...(ok(a.color) ? { color: a.color as string } : {}), ...(ok(a.symbolColor) ? { symbolColor: a.symbolColor as string } : {}), ...(typeof a.height === "number" ? { height: Math.round(a.height) } : {}) });
      } catch {
        /* overlay tidak didukung (mis. beberapa window manager Linux) */
      }
      return null;
    },
    /** Potong/salin/tempel/pilih semua pada elemen yang sedang fokus (dipakai menu klik kanan editor). */
    edit_action: (a, win) => {
      const wc = win?.webContents;
      const act = String(a.action);
      if (!wc || !["cut", "copy", "paste", "selectAll", "undo", "redo"].includes(act)) return null;
      (wc as unknown as Record<string, () => void>)[act]();
      return null;
    },
    menu_set: (a, w) => hooks.setMenu(a.spec, w),
    app_check_update: () => checkUpdate(),
    ide_start: (a, w) => ideServer(ctxOf(w), app.getVersion()).start(a.root ?? null, Array.isArray(a.folders) ? a.folders.filter((x: unknown): x is string => typeof x === "string") : []),
    ide_stop: (_a, w) => {
      stopIde(winIdOf(w));
      return null;
    },
    ide_notify: (a, w) => {
      ideServer(ctxOf(w), app.getVersion()).notify(String(a.method), a.params);
      return null;
    },
    ide_reply: (a, w) => {
      ideServer(ctxOf(w), app.getVersion()).reply(Number(a.id), a.result, a.error === undefined ? undefined : String(a.error));
      return null;
    },
    ide_status: (_a, w) => {
      const s = ideServer(ctxOf(w), app.getVersion());
      return { running: s.running, port: s.port, clients: s.clientCount() };
    },
    exthost_start: (a, w) => hostManager(ctxOf(w)).start({ root: a.root ?? null, folders: Array.isArray(a.folders) ? a.folders.filter((x: unknown): x is string => typeof x === "string") : [], settings: a.settings ?? {}, core: a.core, trusted: a.trusted ?? [], disabled: a.disabled ?? [] }),
    exthost_stop: (_a, w) => hostManager(ctxOf(w)).stop(),
    exthost_call: (a, w) => hostManager(ctxOf(w)).call(String(a.m), a.p),
    exthost_notify: (a, w) => {
      hostManager(ctxOf(w)).notify(String(a.e), a.p);
      return null;
    },
    exthost_reply: (a, w) => {
      hostManager(ctxOf(w)).reply(Number(a.id), a.result, a.error === undefined ? undefined : String(a.error));
      return null;
    },
    exthost_lm_tools: (_a, w) => hostManager(ctxOf(w)).listExtLmTools(),
    exthost_mcp_defs: (a, w) =>
      a.refresh ? hostManager(ctxOf(w)).refreshExtMcpDefinitions() : hostManager(ctxOf(w)).getExtMcpDefinitions(),
    exthost_chat_invoke: (a, w) => {
      const id = String(a.id ?? a.participantId ?? "");
      return hostManager(ctxOf(w)).invokeChatParticipant(id, String(a.prompt ?? ""), {
        command: typeof a.command === "string" ? a.command : undefined,
        history: Array.isArray(a.history) ? a.history : undefined,
      });
    },
    exthost_update_capabilities: async (a, w) => {
      const ctx = ctxOf(w);
      const mgr = hostManager(ctx);
      if (mgr.running) {
        // Authoritative capability recomputation from disk settings (never trust renderer payload directly).
        const diskCaps: Record<string, string[]> = {};
        for (const ext of X.extList(ctx, "en")) {
          if (ext.hasCode) diskCaps[ext.id.toLowerCase()] = getExtCapabilities(ctx, ext.id);
        }
        await mgr.call("capabilities/update", { capabilities: diskCaps, networkAllowlist: readExtNetworkAllowlist(ctx) }).catch(() => {});
      }
      if (a.extId) {
        recordSecurityAudit(ctx, {
          category: "extension",
          action: "capability-update",
          target: String(a.extId),
          decision: a.granted ? "allowed" : "revoked",
          detail: typeof a.cap === "string" ? a.cap : undefined,
        });
      }
      return { ok: true };
    },
    update_check: () => updateCheck(),
    update_prepare: (_a, w) => updatePrepare(ctxOf(w)),
    update_apply: () => updateApply(),
    app_repo: () => repoSlug(),
    security_status: (a, w) => getSecurityStatus(ctxOf(w), typeof a.root === "string" ? a.root : null),
    security_audit_record: (a, w) =>
      recordSecurityAudit(ctxOf(w), {
        category: String(a.category ?? "trust") as SecurityAuditInput["category"],
        action: String(a.action ?? ""),
        target: String(a.target ?? ""),
        decision: String(a.decision ?? "info") as SecurityAuditInput["decision"],
        detail: typeof a.detail === "string" ? a.detail : undefined,
      }),
    security_audit_clear: (_a, w) => {
      clearSecurityAudit(ctxOf(w));
      return null;
    },
    app_info: () => ({ version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, platform: process.platform, arch: process.arch, osBuild: process.platform === "win32" ? os.release().split(".")[2] : undefined, home: os.homedir() }),
    /** Aksi jendela untuk menu bar di dalam jendela (Windows/Linux). */
    window_action: (a, win) => {
      if (!win) return null;
      const act = String(a.action);
      if (act === "fullscreen") win.setFullScreen(!win.isFullScreen());
      else if (act === "minimize") win.minimize();
      else if (act === "maximize") {
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
      }
      else if (act === "close") win.close();
      else if (act === "devtools") win.webContents.toggleDevTools();
      else if (act === "zoomIn") win.webContents.setZoomLevel(Math.min(5, win.webContents.getZoomLevel() + 0.5));
      else if (act === "zoomOut") win.webContents.setZoomLevel(Math.max(-3, win.webContents.getZoomLevel() - 0.5));
      else if (act === "zoomReset") win.webContents.setZoomLevel(0);
      else if (act === "quit") app.quit();
      return null;
    },
    window_close_confirmed: (_a, win) => {
      if (win) hooks.confirmClose(win);
    },
    window_close_cancelled: (_a, win) => {
      if (win) hooks.cancelClose?.(win);
    },
    clipboard_write_image: async (a) => {
      const m = /^data:image\/png;base64,(.+)$/.exec(String(a.dataUrl));
      if (!m) throw new Error("Gambar tidak valid.");
      const png = new Blob([Buffer.from(m[1], "base64")], { type: "image/png" });
      await clipboard.write([new ClipboardItem({ "image/png": png })]);
    },
    path_kinds: (a) =>
      (Array.isArray(a.paths) ? (a.paths as string[]).slice(0, 20) : []).map((p) => {
        try {
          const st = fs.statSync(p);
          return st.isDirectory() ? "dir" : st.isFile() ? "file" : null;
        } catch {
          return null;
        }
      }),
    path_exists: (a) => typeof a.path === "string" && fs.existsSync(a.path),
    path_is_dir: (a) => {
      try {
        return fs.statSync(a.path).isDirectory();
      } catch {
        return false;
      }
    },
  };
}
