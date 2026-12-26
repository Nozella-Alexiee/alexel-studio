// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUTS, DEFAULT_SETTINGS, setState } from "../state/store";

const mocks = vi.hoisted(() => ({
  stopHost: vi.fn(async () => {}),
  startHost: vi.fn(async () => {}),
  refreshGit: vi.fn(async () => {}),
  refreshRunTargets: vi.fn(async () => {}),
  updateSettings: vi.fn(),
  whenSettingsSynced: vi.fn(async () => {}),
  openFile: vi.fn(async () => {}),
  showTab: vi.fn(),
  registerTabSaver: vi.fn(() => () => {}),
  ensureView: vi.fn(async () => {}),
}));

vi.mock("../exthost/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../exthost/client")>();
  return {
    ...actual,
    stopHost: mocks.stopHost,
    startHost: mocks.startHost,
  };
});

vi.mock("../app/actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/actions")>();
  return {
    ...actual,
    openFile: mocks.openFile,
    showTab: mocks.showTab,
    registerTabSaver: mocks.registerTabSaver,
    refreshGit: mocks.refreshGit,
    refreshRunTargets: mocks.refreshRunTargets,
    updateSettings: mocks.updateSettings,
    whenSettingsSynced: mocks.whenSettingsSynced,
  };
});

vi.mock("../browser/state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../browser/state")>();
  return {
    ...actual,
    ensureView: mocks.ensureView,
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  setState({
    ready: true,
    root: "/ws/app",
    extraRoots: [],
    restricted: false,
    settings: { ...DEFAULT_SETTINGS, trustedFolders: ["/ws/app"], trustedExts: ["acme.ext"] },
    layouts: { ...DEFAULT_LAYOUTS },
    tabs: {},
    groups: [{ tabs: [], active: null }],
    focusedGroup: 0,
    dialog: null,
    toasts: [],
    securityCenterOpen: false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("V4-FE-001: EnvTab multiline secret masking", () => {
  it("masks multiline PRIVATE_KEY by default and reveals textarea only when toggled", async () => {
    const { api } = await import("../lib/ipc");
    const { default: EnvTab, ENV_PREFIX, discardEnvDraft } = await import("../env/EnvTab");
    const envPath = "/ws/app/.env";
    const tabId = ENV_PREFIX + envPath;
    discardEnvDraft(tabId);

    const secretBody = 'PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\nSUPER_SECRET_KEY_LINE\\n-----END PRIVATE KEY-----"\nPUBLIC_NAME=hello\n';
    vi.spyOn(api, "readText").mockImplementation(async (p) => {
      if (p === envPath) return { content: secretBody, mtime_ms: 1, eol: "lf" };
      throw new Error("not found");
    });
    vi.spyOn(api, "envGitIgnored").mockResolvedValue(true);

    const { container } = render(<EnvTab tabId={tabId} />);

    // Wait for env pairs to load
    await waitFor(() => expect(screen.getByText("PRIVATE_KEY")).toBeTruthy());

    // Plaintext secret must NOT be rendered in DOM and no textarea should exist while masked
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.innerHTML).not.toContain("SUPER_SECRET_KEY_LINE");

    // Click Eye toggle to reveal multiline secret
    const toggleBtn = screen.getByRole("button", { name: /Tampilkan nilai|Show value/i });
    fireEvent.click(toggleBtn);

    const textarea = container.querySelector("textarea") as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    expect(textarea!.value).toContain("SUPER_SECRET_KEY_LINE");

    // Click EyeOff toggle to mask again
    const hideBtn = screen.getByRole("button", { name: /Sembunyikan nilai|Hide value/i });
    fireEvent.click(hideBtn);
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.innerHTML).not.toContain("SUPER_SECRET_KEY_LINE");
  });
});

describe("V4-FE-002: BrowserTab overlay detection & split-pane ownership", () => {
  it("hides native browser view when .toasts (non-empty) or .ch-suggest is present", async () => {
    const { api } = await import("../lib/ipc");
    const { useBrowser } = await import("../browser/state");
    const { default: BrowserTab } = await import("../browser/BrowserTab");

    const boundsSpy = vi.spyOn(api, "browserBounds").mockResolvedValue(undefined as never);
    // Provide non-zero geometry & offsetParent in happy-dom
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("br-area")) {
        return { x: 10, y: 40, width: 800, height: 600, top: 40, left: 10, right: 810, bottom: 640, toJSON: () => ({}) } as DOMRect;
      }
      return origRect.call(this);
    });
    const origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get() {
        return document.body;
      },
    });

    try {
      const tabId = "alexel:browser:1";
      useBrowser.setState({
        tabs: {
          [tabId]: {
            view: 42,
            url: "http://localhost:5173",
            title: "Preview",
            favicon: "",
            loading: false,
            canGoBack: false,
            canGoForward: false,
            device: "responsive",
            error: "",
          },
        },
      });

      // Empty .toasts container (as always mounted by Overlays.tsx) must NOT block view
      const toastsHost = document.createElement("div");
      toastsHost.className = "toasts";
      document.body.appendChild(toastsHost);

      render(<BrowserTab tabId={tabId} group={0} />);

      await waitFor(() =>
        expect(boundsSpy).toHaveBeenCalledWith(42, expect.objectContaining({ visible: true, width: 800, height: 600 }))
      );

      // Showing a toast inside .toasts must hide native browser view
      boundsSpy.mockClear();
      const toastEl = document.createElement("div");
      toastEl.className = "toast";
      toastEl.textContent = "Saved";
      toastsHost.appendChild(toastEl);

      await waitFor(() => expect(boundsSpy).toHaveBeenCalledWith(42, expect.objectContaining({ visible: false })));

      // Clearing toast restores visibility
      boundsSpy.mockClear();
      toastsHost.removeChild(toastEl);
      await waitFor(() => expect(boundsSpy).toHaveBeenCalledWith(42, expect.objectContaining({ visible: true })));

      // Showing .ch-suggest popup hides native browser view
      boundsSpy.mockClear();
      const suggestEl = document.createElement("div");
      suggestEl.className = "ch-suggest";
      document.body.appendChild(suggestEl);

      await waitFor(() => expect(boundsSpy).toHaveBeenCalledWith(42, expect.objectContaining({ visible: false })));
      suggestEl.remove();
    } finally {
      if (origOffsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", origOffsetParent);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetParent;
    }
  });
});

describe("V4-FE-004: SecurityCenter single host restart via updateSettings", () => {
  it("revokes folder & extension trust through updateSettings once without direct stopHost/startHost calls", async () => {
    const { api } = await import("../lib/ipc");
    const { SecurityCenter } = await import("../panels/SecurityCenter");

    vi.spyOn(api, "storeSave").mockResolvedValue(undefined as never);
    vi.spyOn(api, "securityAuditRecord").mockResolvedValue(undefined as never);
    vi.spyOn(api, "securityStatus").mockResolvedValue({
      trustedFolders: ["/ws/app"],
      trustedExts: ["acme.ext"],
      installedCodeExts: [{ id: "acme.ext", name: "Acme", version: "1.0.0", capabilities: ["filesystem"] }],
      mcp: { global: [], project: [], projectHasFile: false, projectTrusted: true },
      updater: { ed25519Configured: false },
      keychain: { persistent: true, count: 0 },
      auditLog: [],
    } as never);

    setState({ securityCenterOpen: true });
    render(<SecurityCenter />);

    // Wait for status load and click revoke on workspace folder
    const revokeFolderBtn = await screen.findByRole("button", { name: /^Cabut$|^Revoke$/i });
    fireEvent.click(revokeFolderBtn);

    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledWith({ trustedFolders: [] }));
    expect(mocks.stopHost).not.toHaveBeenCalled();
    expect(mocks.startHost).not.toHaveBeenCalled();
    expect(mocks.refreshRunTargets).not.toHaveBeenCalled();

    // Switch to Extensions tab and revoke extension trust
    mocks.updateSettings.mockClear();
    const extTab = screen.getByRole("tab", { name: /Ekstensi|Extensions/i });
    fireEvent.click(extTab);

    const revokeExtBtn = await screen.findByRole("button", { name: /Cabut kepercayaan|Revoke trust/i });
    fireEvent.click(revokeExtBtn);

    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledWith({ trustedExts: [] }));
    expect(mocks.stopHost).not.toHaveBeenCalled();
    expect(mocks.startHost).not.toHaveBeenCalled();
    expect(mocks.refreshRunTargets).not.toHaveBeenCalled();
  });
});
