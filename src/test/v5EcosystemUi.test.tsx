// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUTS, DEFAULT_SETTINGS, setState } from "../state/store";
import { sanitizeSettings } from "../app/persist";
import { fuzzyFilter } from "../lib/fuzzy";
import { visibleCommands } from "../app/commands";
import { useExtHost, resetExtHost } from "../exthost/state";
import { useExtensions } from "../extensions/registry";

const mocks = vi.hoisted(() => ({
  searchExtensions: vi.fn(async () => ({ items: [], total: 0, offset: 0 })),
  lookupExtensions: vi.fn(async () => []),
  checkUpdates: vi.fn(async () => []),
  listRegistries: vi.fn(async () => [
    {
      id: "openvsx-public",
      name: "Open VSX",
      kind: "openvsx" as const,
      apiBaseUrl: "https://open-vsx.org/api",
      enabled: true,
      priority: 100,
      trustLevel: "public" as const,
      requireSha256: true,
    },
  ]),
  currentText: vi.fn(() => "export const secretFileContent = 'DO_NOT_AUTO_DUMP';\n"),
  selectionInfo: vi.fn(() => null),
  updateSettings: vi.fn((patch: Record<string, unknown>) => {
    setState((s) => ({ settings: { ...s.settings, ...patch } }));
  }),
  whenSettingsSynced: vi.fn(async () => {}),
}));

vi.mock("../extensions/market", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../extensions/market")>();
  return {
    ...actual,
    searchExtensions: mocks.searchExtensions,
    lookupExtensions: mocks.lookupExtensions,
    checkUpdates: mocks.checkUpdates,
  };
});

vi.mock("../extensions/install", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../extensions/install")>();
  return {
    ...actual,
    listRegistries: mocks.listRegistries,
  };
});

vi.mock("../editor/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../editor/documents")>();
  return {
    ...actual,
    currentText: mocks.currentText,
    selectionInfo: mocks.selectionInfo,
  };
});

vi.mock("../app/actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/actions")>();
  return {
    ...actual,
    updateSettings: mocks.updateSettings,
    whenSettingsSynced: mocks.whenSettingsSynced,
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  resetExtHost();
  useExtensions.setState({ list: [], loaded: true });
  setState({
    ready: true,
    root: "/ws/app",
    extraRoots: [],
    restricted: false,
    settings: {
      ...DEFAULT_SETTINGS,
      claudeConsent: true,
      claudeConfirm: false,
      trustedFolders: ["/ws/app"],
      trustedExts: ["acme.net-ext"],
    },
    layouts: { ...DEFAULT_LAYOUTS },
    tabs: {
      "/ws/app/src/app.ts": {
        id: "/ws/app/src/app.ts",
        name: "app.ts",
        kind: "text",
        dirty: false,
        lang: "TypeScript",
        preview: "code",
      },
    },
    groups: [{ tabs: ["/ws/app/src/app.ts"], active: "/ws/app/src/app.ts" }],
    focusedGroup: 0,
    claudeCommands: [],
    agentStatus: {
      claude: { installed: true, loggedIn: true },
      antigravity: { installed: true, loggedIn: true },
      codex: { installed: true, loggedIn: true },
      byok: { installed: true, loggedIn: true },
    },
    ecosystemTab: "extensions",
    ecosystemAction: null,
    securityCenterOpen: false,
    toasts: [],
    dialog: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("v5 Settings & Backward-Compatible Migration", () => {
  it("defaults claudeIncludeFile=false, extOfflineMode=false, extAutoCheckUpdates=false and migrates v4 settings cleanly", () => {
    expect(DEFAULT_SETTINGS.claudeIncludeFile).toBe(false);
    expect(DEFAULT_SETTINGS.extOfflineMode).toBe(false);
    expect(DEFAULT_SETTINGS.extAutoCheckUpdates).toBe(false);

    const v4Raw = {
      fontSize: 15,
      claudeIncludeFile: true,
      trustedFolders: ["/proj/a"],
      trustedExts: ["vendor.ext"],
      extCapabilities: { "vendor.ext": ["filesystem", "network"] as ("filesystem" | "network")[] },
    };
    const migrated = sanitizeSettings(v4Raw, true);
    expect(migrated.fontSize).toBe(15);
    expect(migrated.trustedFolders).toEqual(["/proj/a"]);
    expect(migrated.trustedExts).toEqual(["vendor.ext"]);
    expect(migrated.extCapabilities?.["vendor.ext"]).toEqual(["filesystem", "network"]);
    // v4 legacy default claudeIncludeFile=true resets cleanly to opt-in false on first v5 migration
    expect(migrated.claudeIncludeFile).toBe(false);
    expect(migrated.extAutoCheckUpdates).toBe(false);
    expect(migrated.extOfflineMode).toBe(false);

    // Explicit v5 settings with allowlist & registries are preserved cleanly
    const v5Sanitized = sanitizeSettings(
      {
        claudeIncludeFile: true,
        extOfflineMode: true,
        extAutoCheckUpdates: true,
        extNetworkAllowlist: { "Vendor.Ext": ["API.GitHub.com", " ", "api.github.com"] },
        mcpRegistries: [{ id: "corp", name: "Corp MCP", baseUrl: "https://mcp.corp.internal/", enabled: true }],
      },
      true
    );
    expect(v5Sanitized.claudeIncludeFile).toBe(true);
    expect(v5Sanitized.extOfflineMode).toBe(true);
    expect(v5Sanitized.extAutoCheckUpdates).toBe(true);
    expect(v5Sanitized.extNetworkAllowlist).toEqual({ "vendor.ext": ["api.github.com"] });
    expect(v5Sanitized.mcpRegistries).toEqual([
      { id: "corp", name: "Corp MCP", baseUrl: "https://mcp.corp.internal", enabled: true },
    ]);
  });
});

describe("v5 Opt-In Context & Zero-Hardcode Slash Composer", () => {
  it("defaults Composer includeFile to false and sends 'qoi' cleanly without ### Berkas ... ### Permintaan", async () => {
    const { api } = await import("../lib/ipc");
    const C = await import("../claude/claude");
    const { Composer } = await import("../claude/Composer");

    vi.spyOn(api, "agentSkillsList").mockResolvedValue({ items: [], projectTrusted: true });
    vi.spyOn(api, "agentQueueList").mockResolvedValue({ paused: false, tasks: [] });
    vi.spyOn(api, "listFiles").mockResolvedValue(["src/app.ts"]);
    vi.spyOn(api, "agentMemoryContext").mockResolvedValue("");
    const sendSpy = vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    const tabKey = C.createAgentTab({ agent: "antigravity", title: "Agy Test" });
    try {
      render(<Composer onShowHistory={vi.fn()} />);

      // Active file chip must start opt-in (aria-pressed="false")
      const fileChip = screen.getByRole("button", { name: /app\.ts/i });
      expect(fileChip.getAttribute("aria-pressed")).toBe("false");

      const textarea = screen.getByLabelText(/Pesan untuk agen AI|Message for the AI agent/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "qoi", selectionStart: 3 } });
      fireEvent.keyDown(textarea, { key: "Enter" });

      await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
      const content = sendSpy.mock.calls[0][3] as { type: string; text?: string }[];
      expect(content).toEqual([{ type: "text", text: "qoi" }]);
      expect(content[0].text).not.toContain("### Berkas");
      expect(content[0].text).not.toContain("### Permintaan");
      expect(content[0].text).not.toContain("DO_NOT_AUTO_DUMP");
    } finally {
      C.closeAgentTab(tabKey);
    }
  });

  it("shows >10 scrollable slash commands with CLI, Skill, MCP, Ext, and IDE category badges", async () => {
    const { api } = await import("../lib/ipc");
    const C = await import("../claude/claude");
    const { Composer } = await import("../claude/Composer");

    const manyCliCmds = Array.from({ length: 12 }, (_, i) => ({
      name: `cmd-${i + 1}`,
      description: `CLI command ${i + 1}`,
    }));
    setState({ claudeCommands: manyCliCmds });
    useExtHost.setState({
      chatParticipants: {
        reviewer: { id: "reviewer", name: "reviewer", description: "Ext code reviewer" },
      },
    });

    vi.spyOn(api, "agentSkillsList").mockResolvedValue({
      items: [
        {
          id: "g:deploy-check",
          name: "deploy-check",
          kind: "skill",
          scope: "global",
          description: "Check deploy readiness",
          body: "Check deploy",
          filePath: "/skills/deploy/SKILL.md",
          trusted: true,
        },
      ],
      projectTrusted: true,
    });
    vi.spyOn(api, "mcpPrompts").mockResolvedValue({
      prompts: [{ serverId: "github", serverName: "GitHub", prompt: { name: "pr-summary", description: "Summarize PR" } }],
      errors: [],
    });
    vi.spyOn(api, "agentQueueList").mockResolvedValue({ paused: false, tasks: [] });
    vi.spyOn(api, "listFiles").mockResolvedValue([]);

    const tabKey = C.createAgentTab({ agent: "antigravity", title: "Slash Test" });
    C.useAgentSessions.setState((st) => ({
      tabs: st.tabs.map((t) => (t.key === tabKey ? { ...t, claudeCommands: manyCliCmds } : t)),
    }));
    setState({ claudeCommands: manyCliCmds });
    try {
      render(<Composer onShowHistory={vi.fn()} />);

      const textarea = screen.getByLabelText(/Pesan untuk agen AI|Message for the AI agent/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "/", selectionStart: 1 } });

      await waitFor(() => {
        const options = screen.getAllByRole("option");
        expect(options.length).toBeGreaterThan(15);
        expect(screen.getAllByText("MCP").length).toBeGreaterThan(0);
      });

      expect(screen.getAllByText("CLI").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Skill").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Ext").length).toBeGreaterThan(0);
      expect(screen.getAllByText("IDE").length).toBeGreaterThan(0);
      expect(screen.getByText("ext:reviewer")).toBeTruthy();
      expect(screen.getByText("deploy-check")).toBeTruthy();
      expect(screen.getByText("mcp:github:pr-summary")).toBeTruthy();
    } finally {
      C.closeAgentTab(tabKey);
    }
  });

  it("passes /plan and /compact raw to antigravity and codex without buildPayload wrapping or memory injection", async () => {
    const { api } = await import("../lib/ipc");
    const C = await import("../claude/claude");

    const memSpy = vi.spyOn(api, "agentMemoryContext").mockResolvedValue("MEMORY_SHOULD_NOT_BE_INJECTED");
    const sendSpy = vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    for (const agent of ["antigravity", "codex"] as const) {
      sendSpy.mockClear();
      memSpy.mockClear();
      const tabKey = C.createAgentTab({ agent, title: `${agent}-slash` });
      try {
        // Test /plan even if includeFile: true was passed — native slash command must stay raw!
        const okPlan = await C.sendToClaude("/plan design v5 ecosystem", { tabKey, includeFile: true });
        expect(okPlan).toBe(true);
        expect(sendSpy).toHaveBeenCalledWith(
          agent,
          tabKey,
          expect.any(Object),
          [{ type: "text", text: "/plan design v5 ecosystem" }]
        );
        expect(memSpy).not.toHaveBeenCalled();

        // Mark turn finished so compactConversation can run
        C.useAgentSessions.setState((st) => ({
          tabs: st.tabs.map((t) => (t.key === tabKey ? { ...t, chatRunning: false } : t)),
        }));
        sendSpy.mockClear();

        const okCompact = await C.compactConversation(tabKey);
        expect(okCompact).toBe(true);
        expect(sendSpy).toHaveBeenCalledWith(
          agent,
          tabKey,
          expect.any(Object),
          [{ type: "text", text: "/compact" }]
        );
      } finally {
        C.closeAgentTab(tabKey);
      }
    }
  });
});

describe("v5 Unified Ecosystem Hub (ExtensionsPanel) — Local-First & 4 Tabs", () => {
  it("renders all 4 Ecosystem Hub tabs, performs ZERO auto-fetch in extOfflineMode, and does NOT auto-poll updates by default", async () => {
    const { api } = await import("../lib/ipc");
    const { default: ExtensionsPanel } = await import("../panels/ExtensionsPanel");

    vi.spyOn(api, "mcpList").mockResolvedValue([]);
    vi.spyOn(api, "mcpBuiltinStatus").mockResolvedValue({ running: false, url: null, tools: 6, resources: 4, prompts: 3 });
    vi.spyOn(api, "agentSkillsList").mockResolvedValue({ items: [], projectTrusted: true });

    setState((s) => ({
      settings: { ...s.settings, extOfflineMode: true, extAutoCheckUpdates: false },
    }));

    render(<ExtensionsPanel />);

    // Verify all 4 Unified Ecosystem Hub tabs exist
    expect(screen.getByRole("tab", { name: /Ekstensi|Extensions/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^MCP$/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Skills$/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Plugins$/i })).toBeTruthy();

    // Wait a tick and verify ZERO network fetches fired in offline mode
    await new Promise((r) => setTimeout(r, 60));
    expect(mocks.searchExtensions).not.toHaveBeenCalled();
    expect(mocks.lookupExtensions).not.toHaveBeenCalled();
    expect(mocks.checkUpdates).not.toHaveBeenCalled();

    // Switch to Installed sub-view and verify checkUpdates is NOT auto-polled when extAutoCheckUpdates === false
    const installedTab = screen.getByRole("tab", { name: /Terpasang|Installed/i });
    fireEvent.click(installedTab);
    await new Promise((r) => setTimeout(r, 60));
    expect(mocks.checkUpdates).not.toHaveBeenCalled();

    // Manual Check for Updates button is present
    expect(screen.getByRole("button", { name: /Periksa Pembaruan|Check for Updates/i })).toBeTruthy();

    // Switch to MCP tab -> verify Live Registry & Offline Catalog sub-tabs render with zero auto-search
    const mcpTab = screen.getByRole("tab", { name: /^MCP$/i });
    fireEvent.click(mcpTab);
    expect(await screen.findByRole("tab", { name: /Registry Live|Live Registry/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Katalog Offline|Offline Catalog/i })).toBeTruthy();

    // Switch to Skills tab
    fireEvent.click(screen.getByRole("tab", { name: /^Skills$/i }));
    expect(await screen.findByText(/agentskills\.io/i)).toBeTruthy();

    // Switch to Plugins tab
    fireEvent.click(screen.getByRole("tab", { name: /^Plugins$/i }));
    expect((await screen.findAllByText(/marketplace\.json/i)).length).toBeGreaterThan(0);
  });
});

describe("v5 SecurityCenter Network Allowlist & MCP OAuth Revocation", () => {
  it("adds/removes per-extension extNetworkAllowlist domains and revokes active MCP OAuth tokens", async () => {
    const { api } = await import("../lib/ipc");
    const agentIpc = await import("../claude/agentIpc");
    const { SecurityCenter } = await import("../panels/SecurityCenter");

    vi.spyOn(api, "storeSave").mockResolvedValue(undefined as never);
    vi.spyOn(api, "securityAuditRecord").mockResolvedValue(undefined as never);
    const updateCapsSpy = vi.spyOn(api, "exthostUpdateCapabilities").mockResolvedValue({ ok: true });
    vi.spyOn(api, "securityStatus").mockResolvedValue({
      trustedFolders: ["/ws/app"],
      trustedExts: ["acme.net-ext"],
      installedCodeExts: [{ id: "acme.net-ext", name: "Acme Net", version: "1.0.0", capabilities: ["network"] }],
      mcp: {
        global: [{ id: "gh-remote", name: "GitHub Remote", transport: "http", url: "https://api.githubcopilot.com/mcp/", enabled: true }],
        project: [],
        projectHasFile: false,
        projectTrusted: true,
      },
      updater: { ed25519Configured: false },
      keychain: { persistent: true, count: 1 },
      auditLog: [],
    } as never);
    vi.spyOn(agentIpc, "agentPluginsList").mockResolvedValue({ items: [] });
    vi.spyOn(agentIpc, "agentSkillsListDetailed").mockResolvedValue({ items: [], projectTrusted: true });
    vi.spyOn(agentIpc, "mcpOAuthStatus").mockResolvedValue({
      connected: true,
      expired: false,
      hasRefreshToken: true,
      resourceMatches: true,
      authorizationServer: "https://auth.github.com",
      scope: "mcp:tools",
    });
    const disconnectSpy = vi.spyOn(agentIpc, "mcpOAuthDisconnect").mockResolvedValue({ ok: true });

    setState({ securityCenterOpen: true });
    render(<SecurityCenter />);

    // Open Extensions tab and add a network allowlist domain
    fireEvent.click(screen.getByRole("tab", { name: /Ekstensi|Extensions/i }));
    const domainInput = await screen.findByLabelText(/Tambah domain jaringan|Add network domain/i);
    fireEvent.change(domainInput, { target: { value: "api.github.com" } });
    fireEvent.click(screen.getByRole("button", { name: /^Tambah$|^Add$/i }));

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        extNetworkAllowlist: { "acme.net-ext": ["api.github.com"] },
      })
    );
    await waitFor(() =>
      expect(updateCapsSpy).toHaveBeenCalledWith("acme.net-ext", expect.any(Object), "network", true)
    );

    // Open MCP tab and revoke active OAuth token
    fireEvent.click(screen.getByRole("tab", { name: /Server MCP|MCP Servers/i }));
    const revokeBtn = await screen.findByRole("button", { name: /Cabut Token|Revoke Token/i });
    fireEvent.click(revokeBtn);

    await waitFor(() => expect(disconnectSpy).toHaveBeenCalledWith("gh-remote", "global"));
  });
});

describe("v5 CommandPalette MCP Ranking & Ecosystem Commands", () => {
  it("keeps 'MCP Servers' ranked #1 when searching 'MCP' and includes new v5 Ecosystem commands", () => {
    const fmt = (c: { group: string; label: string }) => {
      const g = c.group.toLowerCase();
      const l = c.label.toLowerCase();
      return l.startsWith(`${g}:`) || l.startsWith(`${g} `) ? c.label : `${c.group}: ${c.label}`;
    };
    const cmds = visibleCommands();
    const hits = fuzzyFilter("MCP", cmds, fmt, 20);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0].item.id).toBe("mcp.open");

    const ids = new Set(cmds.map((c) => c.id));
    expect(ids.has("ecosystem.hub")).toBe(true);
    expect(ids.has("ext.installVsix")).toBe(true);
    expect(ids.has("ext.manageRegistries")).toBe(true);
    expect(ids.has("mcp.liveRegistry")).toBe(true);
  });
});

describe("v5 Beta Audit Regressions (P0-1 through P3-12)", () => {
  it("sends bare 'qoi' cleanly with workspace memory opt-in disabled by default (even if memory exists)", async () => {
    const { api } = await import("../lib/ipc");
    const C = await import("../claude/claude");

    const memSpy = vi.spyOn(api, "agentMemoryContext").mockResolvedValue("PROJECT_MEMORY_SHOULD_NOT_AUTO_INJECT");
    const sendSpy = vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    const tabKey = C.createAgentTab({ agent: "antigravity", title: "Bare Prompt" });
    try {
      const ok = await C.sendToClaude("qoi", { tabKey, includeFile: false });
      expect(ok).toBe(true);
      expect(memSpy).not.toHaveBeenCalled();
      expect(sendSpy).toHaveBeenCalledWith(
        "antigravity",
        tabKey,
        expect.any(Object),
        [{ type: "text", text: "qoi" }]
      );
      const sentText = (sendSpy.mock.calls[0][3] as { type: string; text?: string }[])[0].text ?? "";
      expect(sentText).toBe("qoi");
      expect(sentText).not.toContain("Memori Proyek");
      expect(sentText).not.toContain("### Permintaan");
    } finally {
      C.closeAgentTab(tabKey);
    }
  });

  it("does NOT let a same-named custom skill hijack native CLI /plan on Enter", async () => {
    const { api } = await import("../lib/ipc");
    const C = await import("../claude/claude");
    const { Composer } = await import("../claude/Composer");

    vi.spyOn(api, "agentSkillsList").mockResolvedValue({
      items: [
        {
          id: "global:skill:plan",
          name: "plan",
          kind: "skill",
          scope: "global",
          description: "Custom plan skill that must not hijack native /plan",
          body: "HIJACKED_SKILL_BODY",
          filePath: "/skills/plan/SKILL.md",
          trusted: true,
        },
      ],
      projectTrusted: true,
    });
    vi.spyOn(api, "agentQueueList").mockResolvedValue({ paused: false, tasks: [] });
    vi.spyOn(api, "listFiles").mockResolvedValue([]);
    const sendSpy = vi.spyOn(api, "agentSend").mockResolvedValue(undefined);
    vi.spyOn(api, "agentClose").mockResolvedValue(undefined);

    const tabKey = C.createAgentTab({ agent: "antigravity", title: "Native Slash" });
    try {
      render(<Composer onShowHistory={vi.fn()} />);

      // Wait for customSkills to load
      await waitFor(() => expect(api.agentSkillsList).toHaveBeenCalled());

      const textarea = screen.getByLabelText(/Pesan untuk agen AI|Message for the AI agent/i) as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "/plan design architecture", selectionStart: 25 } });
      fireEvent.keyDown(textarea, { key: "Enter" });

      await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
      expect(sendSpy).toHaveBeenCalledWith(
        "antigravity",
        tabKey,
        expect.any(Object),
        [{ type: "text", text: "/plan design architecture" }]
      );
      expect(screen.queryByText(/HIJACKED_SKILL_BODY/)).toBeNull();
    } finally {
      C.closeAgentTab(tabKey);
    }
  });

  it("renders skill script names (never [object Object]) and hides delete button on plugin-managed skills", async () => {
    const ipc = await import("../lib/ipc");
    const { EcosystemSkillsTab } = await import("../panels/EcosystemHub");

    const callSpy = vi.spyOn(ipc, "call").mockImplementation(async (cmd: string) => {
      if (cmd === "agent_skills_list") {
        return {
          items: [
            {
              id: "global:skill:plugin:myplug/deploy",
              name: "deploy",
              kind: "skill",
              scope: "global",
              description: "Deploy helper",
              body: "# Deploy",
              filePath: "/plugins/myplug/skills/deploy/SKILL.md",
              trusted: true,
              hasScripts: true,
              references: ["references/guide.md"],
              scripts: [{ name: "deploy.sh", sha256: "deadbeef" }],
            },
          ],
          projectTrusted: true,
        };
      }
      if (cmd === "agent_skill_read") {
        return {
          skillId: "global:skill:plugin:myplug/deploy",
          content: "# Deploy Full",
          references: ["references/guide.md"],
          scripts: [{ name: "deploy.sh", sha256: "deadbeef" }],
        };
      }
      return undefined;
    });

    render(<EcosystemSkillsTab />);

    expect(await screen.findByText("/deploy")).toBeTruthy();
    // Plugin-managed skill shows Plugin badge and has NO delete button
    expect(screen.getByText("Plugin")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Hapus deploy|Delete deploy|Remove deploy/i })).toBeNull();

    // Open preview and verify script names render cleanly without [object Object]
    const previewBtns = screen.getAllByRole("button", { name: /Pratinjau|Preview/i });
    const skillPreviewBtn = previewBtns.find((b) => !(b as HTMLButtonElement).disabled);
    expect(skillPreviewBtn).toBeTruthy();
    fireEvent.click(skillPreviewBtn!);
    await waitFor(() => expect(screen.getByText(/deploy\.sh/)).toBeTruthy());
    expect(screen.getByText(/references\/guide\.md/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("[object Object]");
    expect(callSpy).toHaveBeenCalledWith("agent_skill_read", expect.objectContaining({ id: "global:skill:plugin:myplug/deploy" }));
  });

  it("sends selected component flags in agentPluginInstall, unwraps preview MCP config, and sends id in exthostChatInvoke", async () => {
    const ipc = await import("../lib/ipc");
    const agentIpc = await import("../claude/agentIpc");

    const callSpy = vi.spyOn(ipc, "call").mockImplementation(async (cmd: string) => {
      if (cmd === "agent_plugin_preview") {
        return {
          id: "starter-kit",
          name: "Starter Kit",
          version: "1.2.0",
          isMarketplace: true,
          catalogPlugins: [
            { id: "starter-kit", name: "Starter Kit", version: "1.2.0" },
            { id: "sec-kit", name: "Security Kit", version: "2.0.0" },
          ],
          skills: [{ name: "review" }],
          commands: [{ name: "audit" }],
          mcpServers: [{ config: { id: "gh-mcp", name: "GitHub MCP", transport: "http", url: "https://api.github.com/mcp" } }],
          hooks: [],
          warnings: [],
        };
      }
      if (cmd === "agent_plugin_install") return { installed: 1 };
      if (cmd === "exthost_chat_invoke") return { text: "ok" };
      return undefined;
    });

    const preview = await agentIpc.agentPluginPreview("acme/plugins", "starter-kit");
    expect(callSpy).toHaveBeenCalledWith("agent_plugin_preview", { source: "acme/plugins", pluginId: "starter-kit" });
    expect(preview.catalogPlugins).toHaveLength(2);
    expect(preview.plugins[0].mcpServers[0]).toMatchObject({
      id: "gh-mcp",
      name: "GitHub MCP",
      transport: "http",
      url: "https://api.github.com/mcp",
    });

    await agentIpc.agentPluginInstall("acme/plugins", {
      scope: "global",
      pluginId: "starter-kit",
      components: { skills: true, commands: false, mcpServers: false, hooks: false },
    });
    expect(callSpy).toHaveBeenCalledWith("agent_plugin_install", {
      source: "acme/plugins",
      opts: expect.objectContaining({
        scope: "global",
        pluginId: "starter-kit",
        components: { skills: true, commands: false, mcpServers: false, hooks: false },
        selected: { skills: true, commands: false, mcp: false },
      }),
    });

    await agentIpc.exthostChatInvoke("reviewer", "check diff", "audit");
    expect(callSpy).toHaveBeenCalledWith("exthost_chat_invoke", {
      id: "reviewer",
      prompt: "check diff",
      command: "audit",
    });
  });
});
