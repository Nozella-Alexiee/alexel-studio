import { beforeEach, describe, expect, it, vi } from "vitest";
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

const { buildCommands } = await import("./commands");

const makeCtx = (windowId: number): Ctx => ({
  userData: `/tmp/u${windowId}`,
  windowId,
  emit: vi.fn(),
  trash: async () => {},
  reveal: vi.fn(),
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildCommands multi-window routing and Wave 2 IPC", () => {
  const win1 = { id: 1 } as unknown as BrowserWindow;
  const win2 = { id: 2 } as unknown as BrowserWindow;
  const ctx0 = makeCtx(0);
  const ctx1 = makeCtx(1);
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

    cmds.mcp_list({ root: "/ws" }, win2);
    cmds.mcp_save_global({ servers: [{ id: "s1" }] }, win2);
    cmds.mcp_save_project({ root: "/ws", servers: [{ id: "s2" }] }, win2);
    cmds.mcp_probe({ server: { id: "s1" }, cwd: "/ws" }, win2);
    cmds.mcp_tools({ cwd: "/ws" }, win2);
    cmds.mcp_call_tool({ serverId: "s1", toolName: "ping", args: { a: 1 }, cwd: "/ws" }, win2);
    expect(mocks.agents.loadMcpServers).toHaveBeenCalledWith(ctx2, "/ws");
    expect(mocks.agents.saveGlobalMcpServers).toHaveBeenCalledWith(ctx2, [{ id: "s1" }]);
    expect(mocks.agents.saveProjectMcpServers).toHaveBeenCalledWith("/ws", [{ id: "s2" }], ctx2);
    expect(mocks.agents.probeMcpServer).toHaveBeenCalledWith({ id: "s1" }, "/ws");
    expect(mocks.agents.listAllMcpTools).toHaveBeenCalledWith(ctx2, "/ws");
    expect(mocks.agents.callMcpTool).toHaveBeenCalledWith(ctx2, "s1", "ping", { a: 1 }, "/ws");

    cmds.rules_list({ root: "/ws" }, win1);
    cmds.rules_save({ root: "/ws", relPath: "CLAUDE.md", content: "hi" }, win1);
    cmds.rules_context({ root: "/ws" }, win1);
    expect(mocks.agents.listProjectRules).toHaveBeenCalledWith("/ws");
    expect(mocks.agents.saveProjectRule).toHaveBeenCalledWith("/ws", "CLAUDE.md", "hi");
    expect(mocks.agents.readProjectRulesContext).toHaveBeenCalledWith("/ws");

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
    expect(mocks.agents.mergeAgentWorktree).toHaveBeenCalledWith("/ws", "/wt", "feat", undefined);
    expect(mocks.agents.removeAgentWorktree).toHaveBeenCalledWith("/ws", "/wt", "feat", true);
    expect(mocks.agents.cleanupWorktreeOnTabClose).toHaveBeenCalledWith("/ws", "/wt", "feat", { force: false, baseBranch: undefined });
    expect(mocks.agents.fimComplete).toHaveBeenCalledWith(ctx1, expect.objectContaining({ prefix: "const x = ", suffix: ";", language: "ts", windowId: 1 }));
    expect(mocks.agents.fimCancel).toHaveBeenCalledWith("r1");
    expect(mocks.agents.byokCompact).toHaveBeenCalledWith(ctx1, expect.objectContaining({ key: "k1", cwd: "/ws" }));
    expect(mocks.agents.setWorkspaceDiagnostics).toHaveBeenCalledWith("/ws", []);
    expect(mocks.agents.registerBrowserBridge).toHaveBeenCalledTimes(1);
  });
});
