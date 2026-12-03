import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getState, setState } from "../state/store";

const sideEffects = vi.hoisted(() => ({
  stopAllLsp: vi.fn(),
  resetProblemMatchers: vi.fn(),
}));

vi.mock("../terminal/terminals", () => ({
  resetProblemMatchers: sideEffects.resetProblemMatchers,
}));
vi.mock("../editor/lsp", () => ({
  stopAllLsp: sideEffects.stopAllLsp,
}));
vi.mock("../panels/todoData", () => ({
  refreshTodos: vi.fn(),
}));
vi.mock("../debug/debug", () => ({
  loadBreakpoints: vi.fn(),
}));
vi.mock("../app/workspaceTrust", () => ({
  isFolderTrusted: () => true,
  checkFolderTrust: vi.fn().mockResolvedValue(true),
}));

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= { documentElement: { dataset: {}, style: {} } };
  g.window ??= globalThis;
  const mem = new Map<string, string>();
  g.localStorage ??= {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, String(v)),
    removeItem: (k: string) => mem.delete(k),
  };
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
  setState({
    root: null,
    extraRoots: [],
    workspaceFile: null,
    dirs: {},
    expanded: {},
    tabs: {},
    groups: [{ tabs: [], active: null }],
    focusedGroup: 0,
    git: null,
    gitMarks: {},
    gitDirs: {},
    problems: {},
    chat: [],
    chatSession: null,
    chatRunning: null,
    chatUsage: null,
    chatHistoryOpen: false,
  });
});

describe("refreshGitOnce", () => {
  it("strips trailing slashes on untracked folder paths so gitMarks matches Explorer entries", async () => {
    const { api } = await import("../lib/ipc");
    const actions = await import("../app/actions");
    setState({ root: "/repo" });

    vi.spyOn(api, "gitStatus").mockResolvedValue({
      is_repo: true,
      root: "/repo",
      branch: "main",
      ahead: 0,
      behind: 0,
      files: [
        { path: "newdir/", xy: "??", staged: false, unstaged: true, untracked: true, conflicted: false },
        { path: "src/app.ts\\", xy: " M", staged: false, unstaged: true, untracked: false, conflicted: false },
      ],
    });

    await actions.refreshGit();
    const s = getState();
    expect(s.gitMarks["/repo/newdir"]).toBe("U");
    expect(s.gitMarks["/repo/newdir/"]).toBeUndefined();
    expect(s.gitMarks["/repo/src/app.ts"]).toBe("M");
    expect(s.gitDirs["/repo"]).toBe(true);
    expect(s.gitDirs["/repo/src"]).toBe(true);
  });
});

describe("enqueueGitAutoCommit serialization", () => {
  it("runs concurrent Git Bot auto-commits strictly sequentially and survives errors without stalling", async () => {
    const { api } = await import("../lib/ipc");
    const actions = await import("../app/actions");

    setState({
      root: "/repo",
      git: { is_repo: true, root: "/repo", branch: "main", ahead: 0, behind: 0, files: [] },
    });

    let active = 0;
    let maxActive = 0;
    const order: string[] = [];

    vi.spyOn(api, "gitStatus").mockResolvedValue({ is_repo: true, root: "/repo", branch: "main", ahead: 0, behind: 0, files: [] });
    vi.spyOn(api, "gitAutoCommit").mockImplementation(async (_root, filePath) => {
      active++;
      maxActive = Math.max(maxActive, active);
      order.push(`start:${filePath}`);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      if (filePath.endsWith("b.ts")) throw new Error("Simulated lock check");
      order.push(`end:${filePath}`);
      return `committed ${filePath}`;
    });

    await Promise.all([
      actions.enqueueGitAutoCommit("/repo", "/repo/a.ts", false, "/repo"),
      actions.enqueueGitAutoCommit("/repo", "/repo/b.ts", false, "/repo"),
      actions.enqueueGitAutoCommit("/repo", "/repo/c.ts", false, "/repo"),
    ]);

    expect(maxActive).toBe(1);
    expect(order).toEqual([
      "start:/repo/a.ts",
      "end:/repo/a.ts",
      "start:/repo/b.ts",
      "start:/repo/c.ts",
      "end:/repo/c.ts",
    ]);
  });

  it("afterSave serializes Git Bot commits during Save All", async () => {
    const { api } = await import("../lib/ipc");
    const actions = await import("../app/actions");
    let inFlight = 0;
    let peak = 0;
    const files: string[] = [];

    vi.spyOn(api, "gitStatus").mockResolvedValue({ is_repo: true, root: "/repo", branch: "main", ahead: 0, behind: 0, files: [] });
    vi.spyOn(api, "gitAutoCommit").mockImplementation(async (_r, p) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 8));
      inFlight--;
      files.push(p);
      return "ok";
    });

    setState((s) => ({
      root: "/repo",
      git: { is_repo: true, root: "/repo", branch: "main", ahead: 0, behind: 0, files: [] },
      settings: { ...s.settings, gitBot: "commit" },
    }));

    actions.afterSave("/repo/one.ts", true);
    actions.afterSave("/repo/two.ts", true);
    await vi.waitFor(() => expect(files).toEqual(["/repo/one.ts", "/repo/two.ts"]));
    expect(peak).toBe(1);
  });
});

describe("openProject and closeProject agent lifecycle", () => {
  it("closes previous agent session, resets chat state, and rotates chatKey", async () => {
    const { api } = await import("../lib/ipc");
    const actions = await import("../app/actions");

    const closeSpy = vi.spyOn(api, "agentClose").mockResolvedValue(null as never);
    vi.spyOn(api, "storeSave").mockResolvedValue(null as never);
    vi.spyOn(api, "listDir").mockResolvedValue([]);
    vi.spyOn(api, "previewRoot").mockResolvedValue(null as never);
    vi.spyOn(api, "watch").mockResolvedValue(null as never);
    vi.spyOn(api, "unwatch").mockResolvedValue(null as never);
    vi.spyOn(api, "gitStatus").mockResolvedValue({ is_repo: false, root: "", branch: "", ahead: 0, behind: 0, files: [] });
    vi.spyOn(api, "runTargets").mockResolvedValue([]);
    vi.spyOn(api, "readText").mockRejectedValue(new Error("ENOENT"));

    setState((s) => ({
      root: "/p1",
      chatKey: "old-chat-key",
      chatRunning: "run-123",
      chatUsage: { input: 10, output: 20, cost: 0.01, context: 30, window: 200000 },
      chatHistoryOpen: true,
      settings: { ...s.settings, agent: "codex" },
    }));

    await actions.openProject("/p2");

    expect(closeSpy).toHaveBeenCalledWith("codex", "old-chat-key");
    await vi.waitFor(() => {
      expect(sideEffects.stopAllLsp).toHaveBeenCalledTimes(1);
      expect(sideEffects.resetProblemMatchers).toHaveBeenCalledTimes(1);
    });
    const afterOpen = getState();
    expect(afterOpen.root).toBe("/p2");
    expect(afterOpen.chatRunning).toBeNull();
    expect(afterOpen.chatUsage).toBeNull();
    expect(afterOpen.chatHistoryOpen).toBe(false);
    expect(afterOpen.chatKey).not.toBe("old-chat-key");

    const keyDuringP2 = afterOpen.chatKey;
    setState({ chatRunning: "run-456" });
    await actions.closeProject();

    expect(closeSpy).toHaveBeenCalledWith("codex", keyDuringP2);
    await vi.waitFor(() => {
      expect(sideEffects.stopAllLsp).toHaveBeenCalledTimes(2);
      expect(sideEffects.resetProblemMatchers).toHaveBeenCalledTimes(2);
    });
    const afterClose = getState();
    expect(afterClose.root).toBeNull();
    expect(afterClose.chatRunning).toBeNull();
    expect(afterClose.chatKey).not.toBe(keyDuringP2);
  });
});
