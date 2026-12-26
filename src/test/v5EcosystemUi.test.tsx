// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUTS, DEFAULT_SETTINGS, setState } from "../state/store";
import { sanitizeSettings } from "../app/persist";
import { fuzzyFilter } from "../lib/fuzzy";
import { visibleCommands } from "../app/commands";
import { resetExtHost } from "../exthost/state";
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

describe("v5.6.0 Settings & Default Layouts", () => {
  it("defaults extOfflineMode=false, extAutoCheckUpdates=false, and collapses right sidebar to extviews across all shells", () => {
    expect(DEFAULT_SETTINGS.extOfflineMode).toBe(false);
    expect(DEFAULT_SETTINGS.extAutoCheckUpdates).toBe(false);

    for (const lay of Object.values(DEFAULT_LAYOUTS)) {
      expect(lay.right).toBe(false);
      expect(lay.rightView).toBe("extviews");
    }

    const sanitized = sanitizeSettings(
      {
        fontSize: 15,
        extOfflineMode: true,
        extAutoCheckUpdates: true,
        trustedFolders: ["/proj/a"],
        trustedExts: ["vendor.ext"],
        extCapabilities: { "vendor.ext": ["filesystem", "network"] },
      },
      true
    );
    expect(sanitized.fontSize).toBe(15);
    expect(sanitized.extOfflineMode).toBe(true);
    expect(sanitized.extAutoCheckUpdates).toBe(true);
    expect(sanitized.trustedFolders).toEqual(["/proj/a"]);
    expect(sanitized.trustedExts).toEqual(["vendor.ext"]);
    expect(sanitized.extCapabilities?.["vendor.ext"]).toEqual(["filesystem", "network"]);
  });
});

describe("v5.6.0 Unified Ecosystem Hub (ExtensionsPanel) — Local-First & 2 Tabs", () => {
  it("renders Extensions and MCP tabs only, performs ZERO auto-fetch in extOfflineMode, and does NOT auto-poll updates by default", async () => {
    const { api } = await import("../lib/ipc");
    const { default: ExtensionsPanel } = await import("../panels/ExtensionsPanel");

    vi.spyOn(api, "mcpList").mockResolvedValue([]);
    vi.spyOn(api, "mcpBuiltinStatus").mockResolvedValue({ running: false, url: null, tools: 6, resources: 4, prompts: 3 });

    setState((s) => ({
      settings: { ...s.settings, extOfflineMode: true, extAutoCheckUpdates: false },
    }));

    render(<ExtensionsPanel />);

    // Verify Extensions and MCP tabs exist, and custom Skills/Plugins tabs are gone
    expect(screen.getByRole("tab", { name: /Ekstensi|Extensions/i })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^MCP$/i })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /^Skills$/i })).toBeNull();
    expect(screen.queryByRole("tab", { name: /^Plugins$/i })).toBeNull();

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
  });
});

describe("v5.6.0 SecurityCenter Network Allowlist & MCP OAuth Revocation", () => {
  it("adds/removes per-extension extNetworkAllowlist domains and revokes active MCP OAuth tokens", async () => {
    const { api } = await import("../lib/ipc");
    const mcpIpc = await import("../lib/mcpIpc");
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
    vi.spyOn(mcpIpc, "mcpOAuthStatus").mockResolvedValue({
      connected: true,
      expired: false,
      hasRefreshToken: true,
      resourceMatches: true,
      authorizationServer: "https://auth.github.com",
      scope: "mcp:tools",
    });
    const disconnectSpy = vi.spyOn(mcpIpc, "mcpOAuthDisconnect").mockResolvedValue({ ok: true });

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

describe("v5.6.0 CommandPalette MCP Ranking & Ecosystem Commands", () => {
  it("keeps 'MCP Servers' ranked #1 when searching 'MCP' and includes Ecosystem commands", () => {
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
