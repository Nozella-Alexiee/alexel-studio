import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import type { Ctx } from "./util";

const mocks = vi.hoisted(() => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  lsp: {
    serverStatus: vi.fn(),
    lspStart: vi.fn(),
    lspSend: vi.fn(),
    lspStop: vi.fn(),
    stopLspById: vi.fn(),
    stopLspByIdAndWait: vi.fn().mockResolvedValue(undefined),
    killAllLsp: vi.fn(),
  },
  managedRemove: vi.fn(),
  pty: { ptySpawn: vi.fn(), ptyWrite: vi.fn(), ptyResize: vi.fn(), ptyKill: vi.fn() },
  dap: {
    adapterStatus: vi.fn(),
    installJsDebug: vi.fn(),
    dapStart: vi.fn(),
    dapStartChild: vi.fn(),
    dapSend: vi.fn(),
    dapStop: vi.fn(),
    buildForDebug: vi.fn(),
  },
  preview: { setRoot: vi.fn(), setOverride: vi.fn() },
  watcher: { watchProject: vi.fn(), unwatch: vi.fn() },
  stopIde: vi.fn(),
  git: {
    gitStatus: vi.fn(),
    gitHasHead: vi.fn(),
    gitStage: vi.fn(),
    gitUnstage: vi.fn(),
    gitDiscard: vi.fn(),
    gitCommit: vi.fn(),
    gitPush: vi.fn(),
    gitPull: vi.fn(),
    gitPullSafe: vi.fn(),
    gitLog: vi.fn(),
    gitStashPush: vi.fn(),
    gitStashApply: vi.fn(),
    gitStashDrop: vi.fn(),
    gitFetch: vi.fn(),
    gitBranchDelete: vi.fn(),
    gitBranchRename: vi.fn(),
    gitTagCreate: vi.fn(),
    gitTagDelete: vi.fn(),
    gitMerge: vi.fn(),
    gitRebase: vi.fn(),
    gitCherryPick: vi.fn(),
    gitRevertCommit: vi.fn(),
    gitOpContinue: vi.fn(),
    gitOpAbort: vi.fn(),
    gitApplyPatch: vi.fn(),
    gitInteractiveRebase: vi.fn(),
    gitCheckout: vi.fn(),
    gitInit: vi.fn(),
    gitAutoCommitFile: vi.fn(),
    gitDiffFile: vi.fn(),
    gitBranches: vi.fn(),
  },
  github: {
    withGitAuthEnv: vi.fn((_ctx: unknown, fn: (env: NodeJS.ProcessEnv) => unknown) => fn({})),
    ghAuthStatus: vi.fn(),
    ghLoginWeb: vi.fn(),
    ghLoginToken: vi.fn(),
    ghLogout: vi.fn(),
    ghReposList: vi.fn(),
    ghCloneRepo: vi.fn(),
    ghPrList: vi.fn(),
    ghPrView: vi.fn(),
    ghPrDiff: vi.fn(),
    ghPrCreate: vi.fn(),
    ghPrComment: vi.fn(),
    ghIssueList: vi.fn(),
    ghIssueView: vi.fn(),
  },
  http: {
    sendHttp: vi.fn(),
    cancelHttp: vi.fn(),
    listHttpSecrets: vi.fn(),
    setHttpSecret: vi.fn(),
  },
  jupyter: {
    kernelSpecs: vi.fn(),
    startKernel: vi.fn(),
    execute: vi.fn(),
    interrupt: vi.fn(),
    restart: vi.fn(),
    shutdownKernel: vi.fn(),
  },
  agents: {
    agentStatus: vi.fn(),
    agentLogin: vi.fn(),
    agentInstall: vi.fn(),
    agentUninstall: vi.fn(),
    agentInstalled: vi.fn(),
    agentSend: vi.fn(),
    agentControl: vi.fn(),
    agentClose: vi.fn(),
    agentSessions: vi.fn(),
    agentOnce: vi.fn(),
    agentOnceCancel: vi.fn(),
    fimComplete: vi.fn(),
    fimCancel: vi.fn(),
    byokCompact: vi.fn(),
    setWorkspaceDiagnostics: vi.fn(),
    registerBrowserBridge: vi.fn(),
    agentWarm: vi.fn(),
    agentSessionLoad: vi.fn(),
    getByokPublicConfig: vi.fn(),
    saveByokConfig: vi.fn(),
    setByokKey: vi.fn(),
    listByokModels: vi.fn(),
    testByokConnection: vi.fn(),
    loadMcpServers: vi.fn(),
    saveGlobalMcpServers: vi.fn(),
    saveProjectMcpServers: vi.fn(),
    probeMcpServer: vi.fn(),
    listAllMcpTools: vi.fn(),
    callMcpTool: vi.fn(),
    listProjectRules: vi.fn(),
    saveProjectRule: vi.fn(),
    readProjectRulesContext: vi.fn(),
    createAgentWorktree: vi.fn(),
    listAgentWorktrees: vi.fn(),
    diffAgentWorktree: vi.fn(),
    mergeAgentWorktree: vi.fn(),
    removeAgentWorktree: vi.fn(),
    cleanupWorktreeOnTabClose: vi.fn(),
  },
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.1", getAppMetrics: () => [], quit: vi.fn() },
  BrowserWindow: class {},
  clipboard: { write: vi.fn() },
  ClipboardItem: class {},
  dialog: mocks.dialog,
  powerMonitor: { isOnBatteryPower: () => false },
  shell: { openExternal: vi.fn() },
}));
vi.mock("./lsp", () => mocks.lsp);
vi.mock("./managedServers", () => ({ managedInstall: vi.fn(), managedRemove: mocks.managedRemove }));
vi.mock("./pty", () => mocks.pty);
vi.mock("./dap", () => mocks.dap);
vi.mock("./preview", () => mocks.preview);
vi.mock("./watcher", () => mocks.watcher);
vi.mock("./ide", () => ({ ideServer: vi.fn(), stopIde: mocks.stopIde }));
vi.mock("./agents", () => mocks.agents);
vi.mock("./agents/mcp", () => mocks.agents);
vi.mock("./git", () => mocks.git);
vi.mock("./github", () => mocks.github);
vi.mock("./http", () => mocks.http);
vi.mock("./jupyter", () => mocks.jupyter);

const { buildCommands } = await import("./commands");

const tempDirs: string[] = [];
const makeCtx = (windowId: number, trustedFolders: string[] = []): Ctx => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), `alexel-cmd-u${windowId}-`));
  tempDirs.push(userData);
  if (trustedFolders.length) {
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders }));
  }
  return {
    userData,
    windowId,
    emit: vi.fn(),
    trash: async () => {},
    reveal: vi.fn(),
  };
};

afterAll(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildCommands multi-window routing and Wave 2 IPC", () => {
  const win1 = { id: 1 } as unknown as BrowserWindow;
  const win2 = { id: 2 } as unknown as BrowserWindow;
  const ctx0 = makeCtx(0);
  const ctx1 = makeCtx(1, ["/ws"]);
  const ctx2 = makeCtx(2);
  const hooks = {
    confirmClose: vi.fn(),
    cancelClose: vi.fn(),
    setMenu: vi.fn(),
    newWindow: vi.fn(),
    ctxFor: (w: BrowserWindow | null) => (w === win1 ? ctx1 : w === win2 ? ctx2 : ctx0),
    trackAgent: vi.fn(),
  };

  it("routes per-window Ctx and winId across pty, watcher, preview, dap, ide, menu, and trackAgent", () => {
    const cmds = buildCommands(ctx0, hooks);

    cmds.pty_spawn({ cwd: "/p1", cols: 80, rows: 24 }, win1);
    cmds.pty_spawn({ cwd: "/p2", cols: 100, rows: 30 }, win2);
    expect(mocks.pty.ptySpawn).toHaveBeenNthCalledWith(1, ctx1, "/p1", 80, 24, undefined, undefined);
    expect(mocks.pty.ptySpawn).toHaveBeenNthCalledWith(2, ctx2, "/p2", 100, 30, undefined, undefined);

    cmds.watch_project({ root: "/p1", extra: ["/e1"] }, win1);
    cmds.unwatch_project({}, win2);
    expect(mocks.watcher.watchProject).toHaveBeenCalledWith(ctx1, "/p1", 300, ["/e1"]);
    expect(mocks.watcher.unwatch).toHaveBeenCalledWith(ctx2);

    cmds.preview_set_root({ root: "/p2" }, win2);
    cmds.preview_set_override({ path: "/p2/a.html", content: "hi" }, win2);
    expect(mocks.preview.setRoot).toHaveBeenCalledWith("/p2", 2, []);
    expect(mocks.preview.setOverride).toHaveBeenCalledWith("/p2/a.html", "hi", 2);

    cmds.dap_send({ id: "dbg", message: { seq: 1 } }, win1);
    cmds.dap_stop({ id: "dbg" }, win2);
    expect(mocks.dap.dapSend).toHaveBeenCalledWith("dbg", { seq: 1 }, 1);
    expect(mocks.dap.dapStop).toHaveBeenCalledWith("dbg", 2);

    cmds.ide_stop({}, win1);
    expect(mocks.stopIde).toHaveBeenCalledWith(1);

    cmds.menu_set({ spec: [{ label: "File" }] }, win2);
    expect(hooks.setMenu).toHaveBeenCalledWith([{ label: "File" }], win2);

    cmds.agent_send({ agent: "byok", key: "k1", cfg: { model: "m" }, content: "hi" }, win1);
    cmds.agent_close({ agent: "byok", key: "k1" }, win1);
    expect(hooks.trackAgent).toHaveBeenNthCalledWith(1, win1, "byok", "k1", true);
    expect(hooks.trackAgent).toHaveBeenNthCalledWith(2, win1, "byok", "k1", false);
  });

  it("lsp_remove stops only the target server id instead of killAllLsp", async () => {
    const cmds = buildCommands(ctx0, hooks);
    await cmds.lsp_remove({ id: "typescript-language-server" }, win1);
    expect(mocks.lsp.stopLspByIdAndWait).toHaveBeenCalledWith("typescript-language-server");
    expect(mocks.managedRemove).toHaveBeenCalledWith(ctx1, "typescript-language-server");
    expect(mocks.lsp.killAllLsp).not.toHaveBeenCalled();
  });

  it("exposes window commands, agent_once cfg, byok, mcp, rules, and worktree handlers", async () => {
    const cmds = buildCommands(ctx0, hooks);

    cmds.window_new({ path: "/ws/a" }, win1);
    expect(hooks.newWindow).toHaveBeenCalledWith("/ws/a");

    mocks.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ["/ws/picked"] });
    const picked = await cmds.window_open_folder_new({}, win1);
    expect(picked).toBe("/ws/picked");
    expect(hooks.newWindow).toHaveBeenCalledWith("/ws/picked");

    cmds.window_close_cancelled({}, win2);
    expect(hooks.cancelClose).toHaveBeenCalledWith(win2);

    cmds.agent_once({ agent: "byok", runId: "r1", cwd: "/ws", prompt: "hi", cfg: { byokProfileId: "p1" } }, win1);
    expect(mocks.agents.agentOnce).toHaveBeenCalledWith(ctx1, "byok", "r1", "/ws", "hi", { byokProfileId: "p1" });

    cmds.byok_config({}, win1);
    cmds.byok_save({ config: { activeId: "p1" } }, win1);
    cmds.byok_set_key({ profileId: "p1", apiKey: "sk-test" }, win1);
    cmds.byok_models({ cfg: { byokProfileId: "p1" } }, win1);
    cmds.byok_test({ cfg: { byokProfileId: "p1" } }, win1);
    expect(mocks.agents.getByokPublicConfig).toHaveBeenCalledWith(ctx1);
    expect(mocks.agents.saveByokConfig).toHaveBeenCalledWith(ctx1, { activeId: "p1" });
    expect(mocks.agents.setByokKey).toHaveBeenCalledWith(ctx1, "p1", "sk-test");
    expect(mocks.agents.listByokModels).toHaveBeenCalledWith(ctx1, { byokProfileId: "p1" });
    expect(mocks.agents.testByokConnection).toHaveBeenCalledWith(ctx1, { byokProfileId: "p1" });

    await cmds.mcp_list({ root: "/ws" }, win2);
    await cmds.mcp_save_global({ servers: [{ id: "s1" }] }, win2);
    await cmds.mcp_save_project({ root: "/ws", servers: [{ id: "s2" }] }, win2);
    await cmds.mcp_probe({ server: { id: "s1" }, cwd: "/ws" }, win2);
    await cmds.mcp_tools({ cwd: "/ws" }, win2);
    await cmds.mcp_call_tool({ serverId: "s1", toolName: "ping", args: { a: 1 }, cwd: "/ws" }, win2);
    expect(mocks.agents.loadMcpServers).toHaveBeenCalledWith(ctx2, "/ws");
    expect(mocks.agents.saveGlobalMcpServers).toHaveBeenCalledWith(ctx2, [{ id: "s1" }]);
    expect(mocks.agents.saveProjectMcpServers).toHaveBeenCalledWith("/ws", [{ id: "s2" }], ctx2);
    expect(mocks.agents.probeMcpServer).toHaveBeenCalledWith({ id: "s1" }, "/ws", ctx2);
    expect(mocks.agents.listAllMcpTools).toHaveBeenCalledWith(ctx2, "/ws");
    expect(mocks.agents.callMcpTool).toHaveBeenCalledWith(ctx2, "s1", "ping", { a: 1 }, "/ws");

    cmds.rules_list({ root: "/ws" }, win1);
    cmds.rules_save({ root: "/ws", relPath: "CLAUDE.md", content: "hi" }, win1);
    cmds.rules_context({ root: "/ws" }, win1);
    expect(mocks.agents.listProjectRules).toHaveBeenCalledWith("/ws");
    expect(mocks.agents.saveProjectRule).toHaveBeenCalledWith("/ws", "CLAUDE.md", "hi", expect.objectContaining({ windowId: 1 }));
    expect(mocks.agents.readProjectRulesContext).toHaveBeenCalledWith("/ws", ctx1);

    cmds.worktree_create({ root: "/ws", label: "feat" }, win1);
    cmds.worktree_list({ root: "/ws" }, win1);
    cmds.worktree_diff({ worktreePath: "/wt", baseBranch: "main" }, win1);
    cmds.worktree_merge({ root: "/ws", worktreePath: "/wt", branch: "feat" }, win1);
    cmds.worktree_remove({ root: "/ws", worktreePath: "/wt", branch: "feat", force: true }, win1);
    cmds.worktree_cleanup_tab({ root: "/ws", worktreePath: "/wt", branch: "feat" }, win1);
    cmds.agent_complete({ prefix: "const x = ", suffix: ";", language: "ts" }, win1);
    cmds.agent_complete_cancel({ requestId: "r1" }, win1);
    cmds.byok_compact({ key: "k1", cwd: "/ws" }, win1);
    cmds.set_workspace_diagnostics({ root: "/ws", items: [] }, win1);
    expect(mocks.agents.createAgentWorktree).toHaveBeenCalledWith(ctx1, "/ws", "feat");
    expect(mocks.agents.listAgentWorktrees).toHaveBeenCalledWith("/ws");
    expect(mocks.agents.diffAgentWorktree).toHaveBeenCalledWith("/wt", "main");
    expect(mocks.agents.mergeAgentWorktree).toHaveBeenCalledWith("/ws", "/wt", "feat", undefined, ctx1);
    expect(mocks.agents.removeAgentWorktree).toHaveBeenCalledWith("/ws", "/wt", "feat", true, ctx1);
    expect(mocks.agents.cleanupWorktreeOnTabClose).toHaveBeenCalledWith("/ws", "/wt", "feat", { force: false, baseBranch: undefined, ctx: ctx1 });
    expect(mocks.agents.fimComplete).toHaveBeenCalledWith(ctx1, expect.objectContaining({ prefix: "const x = ", suffix: ";", language: "ts", windowId: 1 }));
    expect(mocks.agents.fimCancel).toHaveBeenCalledWith("r1");
    expect(mocks.agents.byokCompact).toHaveBeenCalledWith(ctx1, expect.objectContaining({ key: "k1", cwd: "/ws" }));
    expect(mocks.agents.setWorkspaceDiagnostics).toHaveBeenCalledWith("/ws", []);
    expect(mocks.agents.registerBrowserBridge).toHaveBeenCalledTimes(1);
  });

  it("[BE-B3-003][BE-B2b-001][BE-B4-001][BE-B4-003] enforces Workspace Trust and ctx forwarding on Git, Worktree, HTTP, and Jupyter IPC commands", () => {
    const cmds = buildCommands(ctx0, hooks);
    const untrusted = "/untrusted-ws";

    // Read-only git commands remain usable in untrusted workspaces (with hardened git())
    cmds.git_status({ projectDir: untrusted }, win1);
    cmds.git_log({ projectDir: untrusted, limit: 10 }, win1);
    cmds.git_diff_file({ projectDir: untrusted, path: "a.ts", staged: false }, win1);
    cmds.git_branches({ projectDir: untrusted }, win1);
    expect(mocks.git.gitStatus).toHaveBeenCalledWith(untrusted);

    // Mutating / remote git commands reject untrusted workspaces
    const mutatingGitCalls: [string, Record<string, unknown>][] = [
      ["git_stage", { projectDir: untrusted, paths: ["a.ts"] }],
      ["git_unstage", { projectDir: untrusted, paths: ["a.ts"] }],
      ["git_discard", { projectDir: untrusted, paths: ["a.ts"], untracked: [] }],
      ["git_commit", { projectDir: untrusted, message: "msg", amend: false }],
      ["git_push", { projectDir: untrusted }],
      ["git_pull", { projectDir: untrusted }],
      ["git_pull_safe", { projectDir: untrusted }],
      ["git_fetch", { projectDir: untrusted }],
      ["git_checkout", { projectDir: untrusted, branch: "main", create: false }],
      ["git_merge", { projectDir: untrusted, branch: "feat" }],
      ["git_rebase", { projectDir: untrusted, onto: "main" }],
      ["git_cherry_pick", { projectDir: untrusted, sha: "abc1234" }],
      ["git_revert_commit", { projectDir: untrusted, sha: "abc1234" }],
      ["git_op_continue", { projectDir: untrusted }],
      ["git_op_abort", { projectDir: untrusted }],
      ["git_apply_patch", { projectDir: untrusted, patch: "diff --git a b" }],
      ["git_stash_push", { projectDir: untrusted, message: "s", untracked: false }],
      ["git_stash_apply", { projectDir: untrusted, ref: "stash@{0}", pop: true }],
      ["git_stash_drop", { projectDir: untrusted, ref: "stash@{0}" }],
      ["git_tag_create", { projectDir: untrusted, name: "v1" }],
      ["git_interactive_rebase", { projectDir: untrusted, onto: "main", entries: [] }],
      ["git_auto_commit_file", { projectDir: untrusted, path: "a.ts", push: true }],
    ];
    for (const [cmd, arg] of mutatingGitCalls) {
      expect(() => cmds[cmd](arg, win1)).toThrow(/dipercaya/);
    }
    expect(mocks.git.gitPush).not.toHaveBeenCalled();
    expect(mocks.git.gitMerge).not.toHaveBeenCalled();

    // Trusted workspace allows mutating git commands
    cmds.git_stage({ projectDir: "/ws", paths: ["a.ts"] }, win1);
    expect(mocks.git.gitStage).toHaveBeenCalledWith("/ws", ["a.ts"]);

    // Worktree mutating commands reject untrusted workspaces
    expect(() => cmds.worktree_create({ root: untrusted }, win1)).toThrow(/dipercaya/);
    expect(() => cmds.worktree_merge({ root: untrusted, worktreePath: "/wt", branch: "b" }, win1)).toThrow(/dipercaya/);
    expect(() => cmds.worktree_remove({ root: untrusted, worktreePath: "/wt", branch: "b", force: true }, win1)).toThrow(/dipercaya/);
    expect(() => cmds.worktree_cleanup_tab({ root: untrusted, worktreePath: "/wt", branch: "b" }, win1)).toThrow(/dipercaya/);

    // HTTP strips spoofed client `trusted: true` and passes authoritative `trusted`
    cmds.http_send({ id: "r1", req: { method: "GET", url: "https://example.com", headers: [], root: null, trusted: true } }, win1);
    expect(mocks.http.sendHttp).toHaveBeenLastCalledWith(ctx1, "r1", expect.objectContaining({ root: null, trusted: false }));
    cmds.http_send({ id: "r2", req: { method: "GET", url: "https://example.com", headers: [], root: untrusted, trusted: true } }, win1);
    expect(mocks.http.sendHttp).toHaveBeenLastCalledWith(ctx1, "r2", expect.objectContaining({ root: untrusted, trusted: false }));
    cmds.http_send({ id: "r3", req: { method: "GET", url: "https://example.com", headers: [], root: "/ws" } }, win1);
    expect(mocks.http.sendHttp).toHaveBeenLastCalledWith(ctx1, "r3", expect.objectContaining({ root: "/ws", trusted: true }));

    // Jupyter forwards ctxOf(w) to all 6 handlers
    cmds.jupyter_specs({ root: "/ws", jupyter: null }, win1);
    cmds.jupyter_start({ root: "/ws", name: "python3", jupyter: null }, win1);
    cmds.jupyter_execute({ id: "k1", cell: "c1", code: "1+1" }, win1);
    cmds.jupyter_interrupt({ id: "k1" }, win1);
    cmds.jupyter_restart({ id: "k1" }, win1);
    cmds.jupyter_shutdown({ id: "k1" }, win1);
    expect(mocks.jupyter.kernelSpecs).toHaveBeenCalledWith("/ws", null, ctx1);
    expect(mocks.jupyter.startKernel).toHaveBeenCalledWith(ctx1, "/ws", "python3", null);
    expect(mocks.jupyter.execute).toHaveBeenCalledWith("k1", "c1", "1+1", ctx1);
    expect(mocks.jupyter.interrupt).toHaveBeenCalledWith("k1", ctx1);
    expect(mocks.jupyter.restart).toHaveBeenCalledWith("k1", ctx1);
    expect(mocks.jupyter.shutdownKernel).toHaveBeenCalledWith("k1", ctx1);
  });
});
