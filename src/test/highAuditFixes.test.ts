// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

vi.mock("dompurify", () => ({
  default: { addHook: () => {}, sanitize: (s: string) => s },
}));

import { computeFitLayout } from "../shells/common";
import { DEFAULT_LAYOUTS } from "../state/store";
import { handleEvent } from "../exthost/handlers";
import { resetExtHost, useExtHost } from "../exthost/state";
import { createMockBackend } from "../lib/mock";

describe("High audit fixes: UX-001 responsive layout, Phase 5 ExtHost parity, and mock parity", () => {
  it("computeFitLayout preserves persisted desktop state across narrow/mobile resize and allows mobile AI panel", () => {
    const base = { ...DEFAULT_LAYOUTS.studio, sidebar: true, right: true, sidebarW: 260, rightW: 368 };
    const snap = { ...base };

    // Desktop 1440px: both panels open
    const desk = computeFitLayout(base, 1440, 48, null);
    expect(desk.sidebar).toBe(true);
    expect(desk.right).toBe(true);

    // Mobile 390px default: auto-collapses both without mutating input layout
    const mob = computeFitLayout(base, 390, 48, null);
    expect(mob.sidebar).toBe(false);
    expect(mob.right).toBe(false);
    expect(base).toEqual(snap);

    // Mobile 390px with explicit right panel open (UX-001): AI panel opens within viewport budget
    const mobRight = computeFitLayout(base, 390, 48, "right");
    expect(mobRight.right).toBe(true);
    expect(mobRight.sidebar).toBe(false);
    expect(mobRight.rightW).toBeLessThanOrEqual(390 - 48 - 1);

    // Compact 860px with explicit left panel (Call Hierarchy / Sidebar): sidebar stays open
    const compactSide = computeFitLayout(base, 860, 48, "side");
    expect(compactSide.sidebar).toBe(true);
    expect(compactSide.right).toBe(false);

    // Ultra-narrow 200px: never overflows rail + sidebarW > viewport width
    const tiny = computeFitLayout(base, 200, 48, "side");
    expect(tiny.sidebarW + 48).toBeLessThanOrEqual(200);

    // Widening back to 1440px restores both panels intact
    const widened = computeFitLayout(base, 1440, 48, "none");
    expect(widened.sidebar).toBe(true);
    expect(widened.right).toBe(true);
  });

  it("handles Phase 5 ExtHost parity events (scm, comments, debugProviders, envCollections)", () => {
    resetExtHost();

    handleEvent("ui/scmUpdated", { id: "git-ext", label: "Git Ext", owner: "acme.ext", count: 3, groups: [] });
    expect(useExtHost.getState().scmControllers["git-ext"]?.count).toBe(3);
    handleEvent("ui/scmUpdated", { id: "git-ext", removed: true });
    expect(useExtHost.getState().scmControllers["git-ext"]).toBeUndefined();

    handleEvent("ui/commentThreadUpdated", { id: "th-1", uri: "file:///a.ts", label: "Review", canReply: true, comments: [{ body: "LGTM" }] });
    expect(useExtHost.getState().commentThreads["th-1"]?.label).toBe("Review");
    handleEvent("ui/commentThreadUpdated", { id: "th-1", removed: true });
    expect(useExtHost.getState().commentThreads["th-1"]).toBeUndefined();

    handleEvent("ui/debugProviderRegistered", { id: 7, kind: "config", debugType: "node", owner: "acme.ext" });
    expect(useExtHost.getState().debugProviders[7]?.debugType).toBe("node");
    handleEvent("ui/debugProviderRegistered", { id: 7, removed: true });
    expect(useExtHost.getState().debugProviders[7]).toBeUndefined();

    handleEvent("ui/envCollectionChanged", {
      extId: "acme.ext",
      persistent: true,
      entries: [{ variable: "FOO", type: 1, value: "bar" }],
    });
    expect(useExtHost.getState().envCollections["acme.ext"]?.entries).toHaveLength(1);
    handleEvent("ui/envCollectionChanged", { extId: "acme.ext", persistent: true, entries: [] });
    expect(useExtHost.getState().envCollections["acme.ext"]).toBeUndefined();
  });

  it("provides valid mock shapes for ext_search and v3.0.0 IPC commands in browser preview", async () => {
    const mock = createMockBackend(() => {});
    const page = (await mock.ext_search({ query: "theme" })) as { items: unknown[]; total: number; offset: number };
    expect(Array.isArray(page.items)).toBe(true);
    expect(page.total).toBe(page.items.length);
    expect(page.total).toBeGreaterThan(0);
    expect(page.offset).toBe(0);

    expect(await mock.pty_pid({ id: 1 })).toBeNull();
    expect(await mock.remote_server_list({})).toEqual([]);
    expect(await mock.mcp_resources({})).toEqual({ resources: [], errors: [] });
    expect(await mock.mcp_prompts({})).toEqual({ prompts: [], errors: [] });
    expect(await mock.mcp_builtin_status({})).toMatchObject({ running: false, tools: 6 });
    expect(() => mock.liveshare_host_start({})).toThrow(/desktop/i);
  });
});
