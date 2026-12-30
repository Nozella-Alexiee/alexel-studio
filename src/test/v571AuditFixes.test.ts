// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { answerServerRequest } from "../editor/lspShim";
import { monacoLanguageFor, registerBuiltinExtraLanguages } from "../editor/monacoLanguages";
import { mountMonacoDiff } from "../editor/monacoDiff";
import { translateSemanticTokensData } from "../editor/monacoLsp";
import { monaco } from "../editor/monacoSetup";
import * as docs from "../editor/documents";
import { whenContext } from "../exthost/commands";
import { createMockBackend } from "../lib/mock";
import { setState } from "../state/store";

const SRC = path.resolve(__dirname, "..");
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("v5.7.1 total audit regression fixes", () => {
  it("[L-01] scopes global .main and .right CSS rules away from Monaco suggest-widget rows", () => {
    const shellsCss = readSrc("styles/shells.css");
    const baseCss = readSrc("styles/base.css");
    const componentsCss = readSrc("styles/components.css");

    expect(shellsCss).toContain(".shell-body > .main {");
    expect(shellsCss).not.toMatch(/^\.main\s*\{/m);
    expect(shellsCss).toContain(".shell-aurora .shell-body > .main {");
    expect(shellsCss).toContain(".shell-zen .monaco-editor .margin {");
    expect(baseCss).toContain(".right:not(.monaco-editor .right)");
    expect(componentsCss).toContain(".monaco-editor .suggest-widget .monaco-list .monaco-list-row > .contents > .main");
    expect(componentsCss).toContain('font-family: "codicon"');
  });

  it("[L-02] keeps JSON synchronous tokenizer enabled and registers HTTP Monarch highlighter", () => {
    const setupSrc = readSrc("editor/monacoSetup.ts");
    expect(setupSrc).toContain('ns === "json" ? { ...DISABLED_MODE_CONFIG, tokens: true } : DISABLED_MODE_CONFIG');
    expect(setupSrc).toContain("registerBuiltinExtraLanguages(monaco)");

    registerBuiltinExtraLanguages(monaco);
    expect(monacoLanguageFor("api.http").monacoId).toBe("http");
    expect(monaco.languages.getLanguages().some((l) => l.id === "http")).toBe(true);
  });

  it("[F-05][F-07][F-11] enables fixedOverflowWidgets and removes stale .cm-* runtime selectors", () => {
    expect(docs.editorOptionsFromSettings().fixedOverflowWidgets).toBe(true);
    expect(readSrc("db/MiniEditor.tsx")).toContain("fixedOverflowWidgets: true");
    expect(readSrc("notebook/NotebookView.tsx")).not.toContain(".cm-content");
    expect(readSrc("notebook/NotebookView.tsx")).toContain("focusCell(");
    expect(readSrc("browser/BrowserTab.tsx")).not.toContain(".cm-tooltip");
    expect(readSrc("browser/BrowserTab.tsx")).toContain(".suggest-widget");
    expect(readSrc("panels/ReviewMode.tsx")).toContain(".monaco-editor, .xterm");
    expect(readSrc("components/Tour.tsx")).toContain(".monaco-editor");
    expect(readSrc("styles/components/database-client.css")).toContain(".db-mini-editor .monaco-editor");
  });

  it("[F-01] detects editorTextFocus from .monaco-editor and maps editorLangId via vscodeLanguageId", async () => {
    const host = document.createElement("div");
    host.className = "monaco-editor";
    const input = document.createElement("div");
    input.tabIndex = 0;
    host.appendChild(input);
    document.body.appendChild(host);
    input.focus();

    setState({
      tabs: {
        "/ws/app.tsx": { id: "/ws/app.tsx", name: "app.tsx", kind: "text", dirty: false, lang: "TypeScript (TSX)", preview: "code" },
      },
      groups: [{ tabs: ["/ws/app.tsx"], active: "/ws/app.tsx" }],
      focusedGroup: 0,
    });

    const ctx = whenContext();
    expect(ctx.editorTextFocus).toBe(true);
    expect(ctx.editorFocus).toBe(true);
    expect(ctx.editorLangId).toBe("typescriptreact");
    expect(ctx.resourceLangId).toBe("typescriptreact");
    host.remove();
  });

  it("[F-02] translates server semantic tokens legend indices accurately while preserving deltas across skipped tokens", () => {
    // Server puts "class" at 0, "unknownCustom" at 1, "function" at 2.
    const serverLegend = { tokenTypes: ["class", "unknownCustom", "function"], tokenModifiers: ["readonly"] };
    const raw = [
      0, 6, 3, 0, 1, // line 0, col 6, len 3, class (client idx 2), readonly (bit 2)
      0, 5, 4, 1, 0, // line 0, col 11, len 4, unknownCustom (skipped!)
      0, 6, 5, 2, 0, // line 0, col 17, len 5, function (client idx 13), delta from col 6 = 11!
      1, 2, 3, 2, 0, // line 1, col 2, len 3, function
    ];
    const translated = Array.from(translateSemanticTokensData(raw, serverLegend));
    expect(translated).toEqual([
      0, 6, 3, 2, 4,
      0, 11, 5, 13, 0,
      1, 2, 3, 13, 0,
    ]);
  });

  it("[F-12] answers lspShim requests even when params exceed 300 chars and invokes onRefresh callback", () => {
    const refreshed: string[] = [];
    const padding = "x".repeat(400);
    const msg = JSON.stringify({ jsonrpc: "2.0", params: { pad: padding }, id: 9, method: "workspace/inlayHint/refresh" });
    const reply = answerServerRequest(msg, {
      settings: null,
      rootUri: "file:///ws",
      rootName: "ws",
      onRefresh: (k) => refreshed.push(k),
    });
    expect(reply).toBe(JSON.stringify({ jsonrpc: "2.0", id: 9, result: null }));
    expect(refreshed).toEqual(["inlayHint"]);
  });

  it("[GH-1] keeps mock GitHub auth state consistent across login, status, repos, and logout", async () => {
    const handlers = createMockBackend(vi.fn());
    expect((await handlers.gh_status({}) as { authenticated: boolean }).authenticated).toBe(false);
    expect((await handlers.gh_repos_list({}) as unknown[]).length).toBe(0);

    await handlers.gh_login_web({});
    expect((await handlers.gh_status({}) as { authenticated: boolean; user: { login: string } }).authenticated).toBe(true);
    expect((await handlers.gh_status({}) as { user: { login: string } }).user.login).toBe("demo");
    expect((await handlers.gh_repos_list({}) as unknown[]).length).toBeGreaterThan(0);

    await handlers.gh_logout({});
    expect((await handlers.gh_status({}) as { authenticated: boolean }).authenticated).toBe(false);

    await handlers.gh_login_token({ token: "ghp_demo123456" });
    expect((await handlers.gh_status({}) as { authenticated: boolean; method: string }).method).toBe("token");
  });

  it("[L-03] owns IDiffEditorViewModel and disposes it before synchronously disposing diff models", () => {
    const order: string[] = [];
    let attached: unknown = null;
    const fakeVm = {
      model: null as unknown as import("monaco-editor").editor.IDiffEditorModel,
      waitForDiff: vi.fn(async () => {}),
      dispose: vi.fn(),
    };
    fakeVm.dispose.mockImplementation(() => {
      order.push("vm.dispose");
      expect(fakeVm.model.original.isDisposed()).toBe(false);
      expect(fakeVm.model.modified.isDisposed()).toBe(false);
    });
    const editorDispose = vi.fn(() => order.push("editor.dispose"));
    const setModel = vi.fn((m: unknown) => {
      order.push(m === null ? "setModel(null)" : "setModel(vm)");
      attached = m;
    });
    const spy = vi.spyOn(monaco.editor, "createDiffEditor").mockReturnValue({
      createViewModel(m: import("monaco-editor").editor.IDiffEditorModel) {
        fakeVm.model = m;
        return fakeVm;
      },
      setModel,
      getModel: () => (attached === fakeVm ? fakeVm.model : null),
      updateOptions: vi.fn(),
      dispose: editorDispose,
    } as unknown as import("monaco-editor").editor.IStandaloneDiffEditor);

    try {
      const handle = mountMonacoDiff(document.createElement("div"), {
        original: "a\n",
        modified: "b\n",
        filePath: "sample.ts",
        sideBySide: true,
      });
      expect(setModel).toHaveBeenCalledWith(fakeVm);
      handle.dispose();
      expect(order).toEqual(["setModel(vm)", "setModel(null)", "vm.dispose", "editor.dispose"]);
      expect(fakeVm.model.original.isDisposed()).toBe(true);
      expect(fakeVm.model.modified.isDisposed()).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
