/// <reference types="node" />
// Regression tests for the 12 Frontend & Live App UI/UX Beta Audit fixes.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("dompurify", () => ({
  default: { addHook: () => {}, sanitize: (s: string) => s },
}));

import { computeFitLayout } from "../shells/common";
import { DEFAULT_LAYOUTS } from "../state/store";

const SRC = path.resolve(__dirname, "..");
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("Beta Audit Fixes: CSS diff colors, universal !important invariants, responsive shells & i18n", () => {
  it("paints side-by-side merge deletions (--danger) on .cm-editor.cm-merge-a and additions (--success) on .cm-editor.cm-merge-b", () => {
    const css = readSrc("styles/components/settings-overlays.css");
    expect(css).toContain(".cm-mergeView .cm-editor.cm-merge-a .cm-changedLine");
    expect(css).toContain(".cm-mergeView .cm-editor.cm-merge-b .cm-changedLine");
    expect(css).toContain(".cm-mergeView .cm-editor.cm-merge-a .cm-changedText");
    expect(css).toContain(".cm-mergeView .cm-editor.cm-merge-b .cm-changedText");
    expect(css).not.toContain(".cm-mergeView .cm-merge-a .cm-editor");
    expect(css).not.toContain(".cm-mergeView .cm-merge-b .cm-editor");
  });

  it("handles array and object shapes from Remote Server v4 fs.list RPC", () => {
    const tsx = readSrc("remote/RemotePanel.tsx");
    expect(tsx).toContain("Array.isArray(info) ? info.length : Array.isArray(info?.entries) ? info.entries.length : 0");
  });

  it("restores !important ONLY on universal/a11y invariants (hidden, reduced-motion, power saver, resize cursor, forced-colors)", () => {
    const base = readSrc("styles/base.css");
    const penguin = readSrc("styles/penguin.css");
    const tokens = readSrc("styles/tokens.css");
    const settingsOverlays = readSrc("styles/components/settings-overlays.css");
    const shells = readSrc("styles/shells.css");
    const components = readSrc("styles/components.css");

    expect(base).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
    expect(base).toMatch(/body\.resizing-x\s*\*\s*\{\s*cursor:\s*col-resize\s*!important;/);
    expect(base).toMatch(/body\.resizing-y\s*\*\s*\{\s*cursor:\s*row-resize\s*!important;/);
    expect(base).toMatch(/@media\s*\(forced-colors:\s*active\)[\s\S]*:focus-visible\s*\{\s*outline:\s*2px solid Highlight\s*!important;/);
    expect(penguin).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation:\s*none\s*!important;/);
    expect(tokens).toMatch(/\[data-power="saver"\][\s\S]*animation-duration:\s*0s\s*!important;/);
    expect(tokens).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation-duration:\s*0\.001ms\s*!important;/);

    // Component stylesheets remain !important-free.
    expect(settingsOverlays).not.toContain("!important");
    expect(shells).not.toContain("!important");
    expect(components).not.toContain("!important");
  });

  it("defers DEV debug imports until after ensureI18n() resolves and translates design/accent strings dynamically", () => {
    const main = readSrc("main.tsx");
    const ensureIdx = main.indexOf("ensureI18n()");
    const devIdx = main.indexOf("if (import.meta.env.DEV)");
    expect(ensureIdx).toBeGreaterThan(-1);
    expect(devIdx).toBeGreaterThan(ensureIdx);

    const designs = readSrc("design/designs.ts");
    expect(designs).toContain('tl("Studio Gelap")');
    expect(designs).toContain('tl("Studio Terang")');

    const settings = readSrc("panels/SettingsView.tsx");
    expect(settings).toContain('`${tl("Aksen")} ${c}`');

    const commands = readSrc("app/commands.ts");
    expect(commands).toContain('`${tl("Desain")}: ${d.name}`');
  });

  it("polls up to 2000ms for lazy-loaded ClaudePanel in openMcpManager and closes CommandPalette without focus-back-reopen on Enter", () => {
    const commands = readSrc("app/commands.ts");
    expect(commands).toContain("Date.now() + 2000");
    expect(commands).toContain("window.setTimeout(openInPanel, 50)");

    const palette = readSrc("panels/CommandPalette.tsx");
    expect(palette).toContain("restoreFocusRef.current = false;");
    expect(palette).toContain("e.stopPropagation();");
    expect(palette).toContain("useFocusTrap(boxRef, close, palette.open, () => restoreFocusRef.current)");
  });

  it("keeps Settings sticky header opaque/single-line, Zen AI toggle accessible, mobile drawers overlaid, and tabs truncating cleanly", () => {
    const settingsCss = readSrc("styles/components/settings-overlays.css");
    expect(settingsCss).toMatch(/\.settings-top\s*\{[^}]*background:\s*var\(--bg\);[^}]*flex-wrap:\s*nowrap;/s);

    const zen = readSrc("shells/ZenShell.tsx");
    expect(zen).toContain("aria-pressed={l.right}");
    expect(zen).toContain('className="tbtn-label"');

    const shellsCss = readSrc("styles/shells.css");
    expect(shellsCss).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(shellsCss).toContain(".shell-zen .tbtn .tbtn-label");
    expect(shellsCss).not.toContain(".shell-zen .tbtn span,");
    expect(shellsCss).toContain(".shell-body > .right-panel");
    expect(shellsCss).toContain(".shell-aurora .palette-pill");

    const componentsCss = readSrc("styles/components.css");
    expect(componentsCss).toContain("max-width: min(220px, 100%);");
    expect(componentsCss).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*\.cm-alexel-minimap\s*\{\s*display:\s*none;/);

    // Resizing from desktop (with right: false) down to 390px never unexpectedly opens the AI panel.
    const desktopLayout = { ...DEFAULT_LAYOUTS.zen, sidebar: true, right: false };
    const afterResize = computeFitLayout(desktopLayout, 390, 0, null);
    expect(afterResize.right).toBe(false);
    expect(afterResize.sidebar).toBe(false);
  });
});
