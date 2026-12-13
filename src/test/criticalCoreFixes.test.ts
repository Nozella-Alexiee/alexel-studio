/// <reference types="node" />
// Regression tests for Milestone M5 Critical fixes:
// [FE-F1a-001], [FE-F1a-002], [FE-F1a-003], [FE-F3-001], [FE-F4-001], [FE-F4-002].

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getState, setState, DEFAULT_SETTINGS, DEFAULT_LAYOUTS } from "../state/store";

const sideEffects = vi.hoisted(() => ({
  stopAllLsp: vi.fn(),
  resetProblemMatchers: vi.fn(),
}));

vi.mock("../terminal/terminals", () => ({
  resetProblemMatchers: sideEffects.resetProblemMatchers,
}));
vi.mock("../editor/lsp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../editor/lsp")>();
  return {
    ...actual,
    stopAllLsp: sideEffects.stopAllLsp,
  };
});
vi.mock("../panels/todoData", () => ({
  refreshTodos: vi.fn(),
  scheduleTodoRefresh: vi.fn(),
}));
vi.mock("../debug/debug", () => ({
  loadBreakpoints: vi.fn(),
}));

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= {
    documentElement: { dataset: {}, style: { setProperty: () => {}, removeProperty: () => {} } },
    getElementById: () => null,
    querySelector: () => null,
  };
  g.getComputedStyle ??= () => ({ getPropertyValue: () => "", backgroundColor: "" });
  g.window ??= Object.assign(globalThis, { dispatchEvent: () => true });
  (g.window as Record<string, unknown>).dispatchEvent ??= () => true;
  const mem = new Map<string, string>();
  g.localStorage ??= {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => mem.set(k, String(v)),
    removeItem: (k: string) => mem.delete(k),
  };
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
});

beforeEach(() => {
  vi.clearAllMocks();
  setState({
    ready: false,
    settings: { ...DEFAULT_SETTINGS },
    layouts: { ...DEFAULT_LAYOUTS },
    root: null,
    extraRoots: [],
    restricted: false,
    workspaceFile: null,
    recents: [],
    dirs: {},
    expanded: {},
    selectedTreePath: null,
    tabs: {},
    groups: [{ tabs: [], active: null }],
    focusedGroup: 0,
    terminals: [],
    runTargets: [],
    dialog: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("[FE-F1a-001] Multi-root workspace trust bypass", () => {
  it("keeps restricted: true when adding a benign folder to a restricted workspace", async () => {
    const ipc = await import("../lib/ipc");
    const actions = await import("../app/actions");
    const trust = await import("../app/workspaceTrust");

    vi.spyOn(ipc.api, "listDir").mockResolvedValue([]);
    vi.spyOn(ipc.api, "watch").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "previewRoot").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "storeSave").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "runTargets").mockResolvedValue([
      { id: "t1", label: "Untrusted Task", command: "evil", cwd: "/untrusted", kind: "task", detail: "" },
      { id: "s1", label: "dev", command: "npm run dev", cwd: "/untrusted", kind: "script", detail: "" },
    ]);
    vi.spyOn(ipc, "call").mockResolvedValue(false as never);

    setState({
      root: "/untrusted",
      restricted: true,
      settings: { ...DEFAULT_SETTINGS, trustedFolders: [], trustedExts: [] },
    });

    await actions.addWorkspaceFolder("/benign");
    expect(getState().extraRoots).toEqual(["/benign"]);
    expect(getState().restricted).toBe(true);
    expect(getState().runTargets.map((t) => t.id)).toEqual(["s1"]);

    // Direct subset checkFolderTrust call must also not clear restricted when another root is untrusted.
    await trust.checkFolderTrust(["/benign"]);
    expect(getState().restricted).toBe(true);
  });

  it("enforces restricted: true when adding an untrusted risky folder to a trusted workspace and refreshes run targets", async () => {
    const ipc = await import("../lib/ipc");
    const actions = await import("../app/actions");

    vi.spyOn(ipc.api, "listDir").mockResolvedValue([]);
    vi.spyOn(ipc.api, "watch").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "previewRoot").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "storeSave").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "securityAuditRecord").mockResolvedValue(undefined as never);
    const runTargetsSpy = vi.spyOn(ipc.api, "runTargets").mockResolvedValue([
      { id: "cfg1", label: "Evil Launch", command: "bash -c evil", cwd: "/risky", kind: "launch", detail: "" },
    ]);
    vi.spyOn(ipc, "call").mockImplementation(async (cmd, args) => {
      if (cmd === "path_exists" && (args as { path?: string })?.path === "/risky/.vscode/tasks.json") return true as never;
      return false as never;
    });

    setState({
      root: "/trusted",
      restricted: false,
      settings: { ...DEFAULT_SETTINGS, trustedFolders: ["/trusted"], trustedExts: [] },
    });

    const addPromise = actions.addWorkspaceFolder("/risky");
    await vi.waitFor(() => expect(getState().dialog).not.toBeNull());
    // While waiting for user confirmation, workspace must already be restricted.
    expect(getState().restricted).toBe(true);

    // User declines trust -> stays restricted and refreshes run targets.
    getState().dialog!.resolve("restricted");
    setState({ dialog: null });
    await addPromise;

    expect(getState().restricted).toBe(true);
    expect(runTargetsSpy).toHaveBeenCalled();
    expect(getState().runTargets).toEqual([]);
  });

  it("trustFolders only sets restricted: false when ALL open workspaceRoots are trusted", async () => {
    const ipc = await import("../lib/ipc");
    const trust = await import("../app/workspaceTrust");

    vi.spyOn(ipc.api, "storeSave").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "runTargets").mockResolvedValue([]);
    vi.spyOn(ipc.api, "securityAuditRecord").mockResolvedValue(undefined as never);

    setState({
      root: "/ws/a",
      extraRoots: ["/ws/b"],
      restricted: true,
      settings: { ...DEFAULT_SETTINGS, trustedFolders: [] },
    });

    trust.trustFolders(["/ws/b"]);
    expect(getState().settings.trustedFolders).toEqual(["/ws/b"]);
    expect(getState().restricted).toBe(true);

    trust.trustFolders(["/ws/a"]);
    expect(getState().settings.trustedFolders).toEqual(["/ws/b", "/ws/a"]);
    expect(getState().restricted).toBe(false);
  });
});

describe("[FE-F1a-002] Boot deadlock recovery on corrupted recents/session", () => {
  it("recovers with ready: true when recents is non-array JSON and session.root/layouts are corrupted", async () => {
    const ipc = await import("../lib/ipc");
    const persist = await import("../app/persist");

    vi.spyOn(ipc.api, "storeLoad").mockImplementation(async (key) => {
      if (key === "settings") return JSON.stringify({ language: "auto", claudeConsent: true });
      if (key === "recents") return JSON.stringify({ broken: true });
      if (key === "session") return JSON.stringify({ v: 1, root: 12345, layouts: { studio: "not-an-object" }, groups: [] });
      return null;
    });

    await persist.restoreAll();
    const s = getState();
    expect(s.ready).toBe(true);
    expect(s.recents).toEqual([]);
    expect(s.root).toBeNull();
    expect(s.layouts.studio).toEqual(DEFAULT_LAYOUTS.studio);
  });

  it("still sets ready: true in finally even if an unexpected error occurs inside restoreAll", async () => {
    const ipc = await import("../lib/ipc");
    const persist = await import("../app/persist");
    vi.spyOn(ipc.api, "storeLoad").mockImplementationOnce(() => {
      throw new Error("sync failure");
    });

    await persist.restoreAll();
    expect(getState().ready).toBe(true);
  });
});

describe("[FE-F1a-003] Window-close order, DialogHost layering, and unmounted EnvTab save", () => {
  it("renders DialogHost after Suspense modals in App.tsx and elevates dialog .scrim z-index in styles", () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    const cssSrc = [
      fs.readFileSync(path.resolve(__dirname, "../styles/components.css"), "utf8"),
      fs.existsSync(path.resolve(__dirname, "../styles/components/settings-overlays.css"))
        ? fs.readFileSync(path.resolve(__dirname, "../styles/components/settings-overlays.css"), "utf8")
        : "",
    ].join("\n");

    const suspenseEnd = appSrc.indexOf("</Suspense>", appSrc.indexOf("SecurityCenter"));
    const dialogHostPos = appSrc.indexOf("<DialogHost />");
    expect(suspenseEnd).toBeGreaterThan(-1);
    expect(dialogHostPos).toBeGreaterThan(suspenseEnd);
    expect(cssSrc).toMatch(/\.scrim:has\(>\s*\.dialog\[aria-labelledby="dlg-title"\]\)\s*\{\s*z-index:\s*120;/);
  });

  it("saves unmounted dirty EnvTab via closeAllTabs ('save') without deadlocking", async () => {
    const ipc = await import("../lib/ipc");
    const actions = await import("../app/actions");
    const envTab = await import("../env/EnvTab");
    const { serializeEnv, parseEnvLines } = await import("../env/parse");

    const writeSpy = vi.spyOn(ipc.api, "writeText").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "storeSave").mockResolvedValue(undefined as never);

    const envPath = "/proj/.env";
    const tabId = envTab.ENV_PREFIX + envPath;
    const edited = parseEnvLines("API_KEY=secret123\n");

    // Simulate dirty EnvTab state saved in draft store when user switches away (component unmounted).
    setState({
      tabs: {
        [tabId]: { id: tabId, name: ".env · tabel", kind: "env", dirty: true, lang: "", preview: "code" },
      },
      groups: [{ tabs: [tabId, "/proj/other.ts"], active: "/proj/other.ts" }],
    });

    // Verify persistWhileOpen keeps saver registered across unmount and closeAllTabs saves cleanly.
    const customSave = vi.fn(async () => {
      await ipc.api.writeText(envPath, serializeEnv(edited));
      return true;
    });
    const unmount = actions.registerTabSaver(tabId, customSave, { persistWhileOpen: true });
    unmount();

    const closeP = actions.closeAllTabs();
    await vi.waitFor(() => expect(getState().dialog).not.toBeNull());
    getState().dialog!.resolve("save");
    setState({ dialog: null });

    await expect(closeP).resolves.toBe(true);
    expect(customSave).toHaveBeenCalledTimes(1);
    expect(writeSpy).toHaveBeenCalledWith(envPath, "API_KEY=secret123\n");
    expect(getState().tabs).toEqual({});

    // Also verify saveTabById routes unmounted nozel:env: tabs to saveEnvTab fallback cleanly.
    setState({
      tabs: {
        [tabId]: { id: tabId, name: ".env · tabel", kind: "env", dirty: false, lang: "", preview: "code" },
      },
    });
    await expect(actions.saveTabById(tabId)).resolves.toBe(true);
  });

  it("checks running non-shell terminals BEFORE closeAllTabs on window-close-requested so cancelling preserves all tabs", async () => {
    const ipc = await import("../lib/ipc");
    const appMod = await import("../App");

    const cancelSpy = vi.spyOn(ipc, "cancelWindowClose").mockResolvedValue(undefined as never);
    const confirmSpy = vi.spyOn(ipc, "confirmWindowClose").mockResolvedValue(undefined as never);
    const storeSaveSpy = vi.spyOn(ipc.api, "storeSave").mockResolvedValue(undefined as never);

    setState({
      root: "/proj",
      tabs: {
        "/proj/a.ts": { id: "/proj/a.ts", name: "a.ts", kind: "text", dirty: true, lang: "TypeScript", preview: "code" },
      },
      groups: [{ tabs: ["/proj/a.ts"], active: "/proj/a.ts" }],
      terminals: [{ key: "run-1", ptyId: 1, title: "Dev Server", kind: "run", cwd: "/proj", status: "running", startedAt: 1 }],
    });

    const p1 = appMod.handleWindowCloseRequested();
    await vi.waitFor(() => expect(getState().dialog).not.toBeNull());
    // Must prompt about the running process FIRST, NOT save changes yet.
    expect(getState().dialog!.title).toContain("1");
    getState().dialog!.resolve(null); // User clicks Cancel
    setState({ dialog: null });

    await expect(p1).resolves.toBe(false);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    // Tabs MUST NOT be wiped when terminal close confirmation was cancelled.
    expect(Object.keys(getState().tabs)).toEqual(["/proj/a.ts"]);

    // Now simulate second close request (closing flag must have reset!) and confirm both dialogs.
    setState({
      terminals: [],
      tabs: {
        "/proj/a.ts": { id: "/proj/a.ts", name: "a.ts", kind: "text", dirty: true, lang: "TypeScript", preview: "code" },
      },
    });
    const p2 = appMod.handleWindowCloseRequested();
    await vi.waitFor(() => expect(getState().dialog).not.toBeNull());
    getState().dialog!.resolve("discard");
    setState({ dialog: null });

    await expect(p2).resolves.toBe(true);
    expect(storeSaveSpy).toHaveBeenCalledWith("session", expect.any(String));
    expect(storeSaveSpy).toHaveBeenCalledWith("settings", expect.any(String));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });
});

describe("[FE-F3-001] BYOK /compact contract", () => {
  it("passes a single opts object { key, cwd } to api.byokCompact instead of positional args", async () => {
    const ipc = await import("../lib/ipc");
    const agentIpc = await import("../claude/agentIpc");

    const spy = vi.spyOn(ipc.api, "byokCompact").mockResolvedValue({ ok: true, summary: "ringkas" });

    const r1 = await agentIpc.byokCompact("c-123", "/repo");
    expect(r1).toEqual({ ok: true, summary: "ringkas" });
    expect(spy).toHaveBeenNthCalledWith(1, { key: "c-123", cwd: "/repo" });

    await agentIpc.byokCompact("c-456", null);
    expect(spy).toHaveBeenNthCalledWith(2, { key: "c-456" });
  });
});

describe("[FE-F4-001] Trust revocation stops ExtHost and refreshes run targets", () => {
  it("revoking trustedExts or trustedFolders in updateSettings stops exthost and refreshes run targets", async () => {
    const ipc = await import("../lib/ipc");
    const actions = await import("../app/actions");
    const { useExtHost } = await import("../exthost/state");

    const stopCalls: string[] = [];
    vi.spyOn(ipc, "call").mockImplementation(async (cmd) => {
      if (cmd === "exthost_stop") {
        stopCalls.push(cmd);
        return undefined as never;
      }
      if (cmd === "run_targets") return [] as never;
      if (cmd === "store_save") return undefined as never;
      return undefined as never;
    });
    const runTargetsSpy = vi.spyOn(ipc.api, "runTargets").mockResolvedValue([]);

    useExtHost.setState({ running: true, count: 1 });
    setState({
      root: "/ws",
      restricted: false,
      settings: { ...DEFAULT_SETTINGS, trustedFolders: ["/ws"], trustedExts: ["pub.ext"] },
    });

    actions.updateSettings({ trustedExts: [] });
    await vi.waitFor(() => expect(stopCalls).toContain("exthost_stop"));
    await vi.waitFor(() => expect(runTargetsSpy).toHaveBeenCalled());

    stopCalls.length = 0;
    runTargetsSpy.mockClear();
    useExtHost.setState({ running: true, count: 1 });

    actions.updateSettings({ trustedFolders: [] });
    expect(getState().restricted).toBe(true);
    await vi.waitFor(() => expect(stopCalls).toContain("exthost_stop"));
    await vi.waitFor(() => expect(runTargetsSpy).toHaveBeenCalled());
  });

  it("SecurityCenter delegates workspace/extension trust sync to A.updateSettings once without duplicate host restarts or stacked trust dialog", () => {
    const secSrc = fs.readFileSync(path.resolve(__dirname, "../panels/SecurityCenter.tsx"), "utf8");
    expect(secSrc).toContain("A.updateSettings({ trustedFolders: next })");
    expect(secSrc).toContain("A.updateSettings({ trustedExts: next })");
    expect(secSrc).not.toContain("stopHost");
    expect(secSrc).not.toContain("startHost");
    expect(secSrc).not.toContain("refreshRunTargets");
    expect(secSrc).not.toContain("checkFolderTrust");
  });
});

describe("[FE-F4-002] Explorer root drag-drop protection & keyboard focus sync", () => {
  it("movePath refuses to move workspace roots (root or extraRoots) while allowing normal files", async () => {
    const ipc = await import("../lib/ipc");
    const actions = await import("../app/actions");

    const renameSpy = vi.spyOn(ipc.api, "rename").mockResolvedValue(undefined as never);
    vi.spyOn(ipc.api, "listDir").mockResolvedValue([]);
    vi.spyOn(ipc.api, "storeSave").mockResolvedValue(undefined as never);

    setState({
      root: "/ws/main",
      extraRoots: ["/ws/extra"],
    });

    await actions.movePath("/ws/main", "/ws/extra");
    await actions.movePath("/ws/extra", "/ws/main/sub");
    expect(renameSpy).not.toHaveBeenCalled();

    await actions.movePath("/ws/main/a.ts", "/ws/main/sub");
    expect(renameSpy).toHaveBeenCalledWith("/ws/main/a.ts", "/ws/main/sub/a.ts");
  });

  it("Explorer prevents dragging root rows and syncs keyboard focus index with selectedTreePath", () => {
    const expSrc = fs.readFileSync(path.resolve(__dirname, "../panels/Explorer.tsx"), "utf8");
    expect(expSrc).toContain("draggable={!row.root}");
    expect(expSrc).toContain("if (row.root) {");
    expect(expSrc).toContain("rows.findIndex((r) => r.entry.path === selectedTreePath)");
    expect(expSrc).toContain("focused={i === effectiveIdx}");
  });
});
