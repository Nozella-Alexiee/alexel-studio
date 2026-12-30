// @vitest-environment happy-dom
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGitGutterDecorations,
  buildMergeConflictDecorations,
  buildMergeConflictLenses,
  buildTestGutterLines,
} from "../editor/monacoDecorations";
import { mountMonacoDiff } from "../editor/monacoDiff";
import { _createSessionWithTransport, type LspTransport } from "../editor/monacoLsp";
import { monaco } from "../editor/monacoSetup";
import { useStore } from "../state/store";

afterAll(async () => {
  await vi.dynamicImportSettled();
});

afterEach(() => vi.restoreAllMocks());

function createMockTransport(onRequest: (method: string, params: Record<string, unknown>, id: number) => unknown) {
  const handlers = new Set<(m: string) => void>();
  const sent: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown }[] = [];
  const transport: LspTransport = {
    send(raw) {
      const msg = JSON.parse(raw) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
      sent.push(msg);
      if (msg.id !== undefined && msg.method) {
        const result = onRequest(msg.method, msg.params ?? {}, msg.id);
        queueMicrotask(() => {
          const resp = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result });
          handlers.forEach((h) => h(resp));
        });
      }
    },
    onMessage(h) {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    stop() {},
  };
  return {
    transport,
    sent,
    emit(payload: unknown) {
      const raw = JSON.stringify(payload);
      handlers.forEach((h) => h(raw));
    },
  };
}

describe("Monaco JSON-RPC LSP bridge", () => {
  it("sends case-preserved rootUri on initialize, syncs didOpen/didChange/didClose, maps diagnostics, and clears markers", async () => {
    const mock = createMockTransport((method) => {
      if (method === "initialize") return { capabilities: { hoverProvider: true, completionProvider: {} } };
      return null;
    });
    const session = _createSessionWithTransport({
      serverId: "ts",
      root: "/Users/Dev/MyProject",
      transport: mock.transport,
      settings: { typescript: { inlayHints: { parameterNames: { enabled: "all" } } } },
    });
    await session.ready;

    const initMsg = mock.sent.find((m) => m.method === "initialize");
    expect(initMsg?.params?.rootUri).toBe("file:///Users/Dev/MyProject");
    expect(mock.sent.some((m) => m.method === "initialized")).toBe(true);
    expect(mock.sent.some((m) => m.method === "workspace/didChangeConfiguration")).toBe(true);

    const filePath = "/Users/Dev/MyProject/src/App.ts";
    const uri = monaco.Uri.file(filePath);
    const model = monaco.editor.createModel("const a = 1;\n", "typescript", uri);

    session.attachModel(filePath, model, "typescript");
    expect(mock.sent.some((m) => m.method === "textDocument/didOpen" && m.params?.textDocument && (m.params.textDocument as { uri: string }).uri === "file:///Users/Dev/MyProject/src/App.ts")).toBe(true);

    model.applyEdits([{ range: { startLineNumber: 1, startColumn: 11, endLineNumber: 1, endColumn: 12 }, text: "2" }]);
    expect(mock.sent.some((m) => m.method === "textDocument/didChange")).toBe(true);

    mock.emit({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri: "file:///Users/Dev/MyProject/src/App.ts",
        diagnostics: [{ range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } }, severity: 1, message: "Unused variable 'a'" }],
      },
    });

    expect(useStore.getState().problems[filePath]).toEqual([
      expect.objectContaining({ line: 1, col: 7, severity: "error", message: "Unused variable 'a'", source: "ts" }),
    ]);
    const markers = monaco.editor.getModelMarkers({ resource: uri });
    expect(markers).toHaveLength(1);
    expect(markers[0].message).toBe("Unused variable 'a'");

    session.detachModel(filePath);
    expect(monaco.editor.getModelMarkers({ resource: uri })).toHaveLength(0);
    expect(mock.sent.some((m) => m.method === "textDocument/didClose")).toBe(true);

    model.dispose();
    session.dispose();
  });

  it("answers workspace/configuration server requests through lspShim", async () => {
    const mock = createMockTransport((method) => {
      if (method === "initialize") return { capabilities: {} };
      return null;
    });
    const session = _createSessionWithTransport({
      serverId: "yaml",
      root: "/ws",
      transport: mock.transport,
      settings: { yaml: { validate: true } },
    });
    await session.ready;

    mock.emit({
      jsonrpc: "2.0",
      id: 99,
      method: "workspace/configuration",
      params: { items: [{ section: "yaml.validate" }] },
    });
    const reply = mock.sent.find((m) => m.id === 99 && m.result !== undefined);
    expect(reply?.result).toEqual([true]);

    session.dispose();
  });
});

describe("mountMonacoDiff ephemeral models", () => {
  it("creates non-file:// models, toggles side-by-side, and disposes both models cleanly", () => {
    let attached: { original: unknown; modified: unknown } | null = null;
    const updateOptions = vi.fn();
    const dispose = vi.fn();
    const diffSpy = vi.spyOn(monaco.editor, "createDiffEditor").mockReturnValue({
      setModel(m: { original: unknown; modified: unknown } | null) {
        attached = m;
      },
      getModel: () => attached,
      updateOptions,
      dispose,
    } as unknown as import("monaco-editor").editor.IStandaloneDiffEditor);

    const container = document.createElement("div");
    const handle = mountMonacoDiff(container, {
      original: "const a = 1;\n",
      modified: "const a = 2;\n",
      filePath: "sample.ts",
      sideBySide: true,
    });
    expect(diffSpy).toHaveBeenCalledWith(container, expect.objectContaining({ readOnly: true, renderSideBySide: true }));
    const orig = (attached as unknown as { original: import("monaco-editor").editor.ITextModel }).original;
    const mod = (attached as unknown as { modified: import("monaco-editor").editor.ITextModel }).modified;
    expect(orig.uri.scheme).not.toBe("file");
    expect(mod.uri.scheme).not.toBe("file");

    handle.setSideBySide(false);
    expect(updateOptions).toHaveBeenCalledWith({ renderSideBySide: false });

    handle.dispose();
    expect(attached).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(orig.isDisposed()).toBe(true);
    expect(mod.isDisposed()).toBe(true);
  });
});

describe("Monaco Phase 2 decorations & Merge Conflict CodeLens helpers", () => {
  it("builds git gutter decorations for add/mod/del changes", () => {
    const decos = buildGitGutterDecorations("line1\nline2\nline3", "line1\nline2-mod\nline3\nline4", 4);
    const classes = decos.map((d) => d.options.linesDecorationsClassName);
    expect(classes).toContain("monaco-git-mod");
    expect(classes).toContain("monaco-git-add");

    const delDecos = buildGitGutterDecorations("a\nb\nc", "a\nc", 2);
    expect(delDecos.some((d) => d.options.linesDecorationsClassName === "monaco-git-del")).toBe(true);
  });

  it("detects test declarations across JS/TS, Python, and Rust", () => {
    expect(buildTestGutterLines("/ws/app.test.ts", 'it("works", () => {});\n')).toEqual([{ line: 1, name: "works" }]);
    expect(buildTestGutterLines("/ws/test_app.py", "def test_math():\n    pass\n")).toEqual([{ line: 1, name: "test_math" }]);
    expect(buildTestGutterLines("/ws/lib_test.rs", "#[test]\nfn adds_two() {}\n")).toEqual([{ line: 1, name: "adds_two" }]);
    expect(buildTestGutterLines("/ws/app.ts", 'it("ignored", () => {});\n')).toEqual([]);
  });

  it("builds merge conflict decorations and 3 CodeLens commands", () => {
    const text = "top\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> main\nbottom";
    const decos = buildMergeConflictDecorations(text);
    const classes = decos.map((d) => d.options.className);
    expect(classes).toContain("monaco-mc-current-marker");
    expect(classes).toContain("monaco-mc-current");
    expect(classes).toContain("monaco-mc-sep-marker");
    expect(classes).toContain("monaco-mc-incoming");
    expect(classes).toContain("monaco-mc-incoming-marker");

    const lenses = buildMergeConflictLenses("file:///ws/a.ts", text);
    expect(lenses.map((l) => l.command?.id)).toEqual(["alexel.mc.current", "alexel.mc.incoming", "alexel.mc.both"]);
  });
});
