// @vitest-environment happy-dom
import type * as Monaco from "monaco-editor";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { _createSessionWithTransport, type LspTransport } from "../editor/monacoLsp";
import { monaco } from "../editor/monacoSetup";
import { setState } from "../state/store";

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= { documentElement: { dataset: {}, style: {} } };
  g.window ??= globalThis;
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
});

afterAll(async () => {
  await vi.dynamicImportSettled();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const file = (content: string) => ({ content, mtime_ms: 1, eol: "lf" as const });

describe("multi-root rootForPath", () => {
  it("matches primary and extraRoots, preferring the most specific nested root", async () => {
    const { rootForPath } = await import("../editor/lsp");
    expect(rootForPath("/ws/a.ts", "/ws", [])).toBe("/ws");
    expect(rootForPath("/other/b.ts", "/ws", ["/other"])).toBe("/other");
    expect(rootForPath("/ws/packages/web/src/App.tsx", "/ws", ["/ws/packages/web"])).toBe("/ws/packages/web");
    expect(rootForPath("/outside/c.ts", "/ws", ["/other"])).toBeNull();
    expect(rootForPath("/ws", "/ws", [])).toBeNull();
  });
});

describe("monacoLsp split-model lifecycle", () => {
  it("sends single didOpen, syncs didChange, and sends didClose on detachModel", async () => {
    const handlers = new Set<(m: string) => void>();
    const sent: { id?: number; method?: string; params?: Record<string, unknown> }[] = [];
    const transport: LspTransport = {
      send(raw) {
        const msg = JSON.parse(raw) as { id?: number; method?: string; params?: Record<string, unknown> };
        sent.push(msg);
        if (msg.method === "initialize" && msg.id != null) {
          queueMicrotask(() => {
            const resp = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } });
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
    const session = _createSessionWithTransport({ serverId: "ts", root: "/ws", transport });
    await session.ready;

    const path = "/ws/src/index.ts";
    const model = monaco.editor.createModel("const x = 1;\n", "typescript", monaco.Uri.file(path));
    session.attachModel(path, model, "typescript");
    session.attachModel(path, model, "typescript");
    expect(sent.filter((m) => m.method === "textDocument/didOpen")).toHaveLength(1);

    model.applyEdits([{ range: { startLineNumber: 1, startColumn: 11, endLineNumber: 1, endColumn: 12 }, text: "2" }]);
    expect(sent.filter((m) => m.method === "textDocument/didChange")).toHaveLength(1);

    session.detachModel(path);
    expect(sent.filter((m) => m.method === "textDocument/didClose")).toHaveLength(1);

    model.dispose();
    session.dispose();
  });
});

describe("documents split group lspGroup migration", () => {
  it("migrates lspGroup on forgetGroupState, detachFromView, and moveGroupState, and disposes model on closeDocument", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    await docs.ensureMonaco();

    const makeMockEditor = () => {
      let model: Monaco.editor.ITextModel | null = null;
      return {
        getModel: () => model,
        setModel: (m: Monaco.editor.ITextModel | null) => {
          model = m;
        },
        updateOptions: () => {},
        saveViewState: () => ({ cursorState: [], viewState: { scrollLeft: 0, scrollTop: 0, firstPosition: { lineNumber: 1, column: 1 }, firstPositionDeltaTop: 0 }, contributionsState: {} }),
        restoreViewState: () => {},
        getScrollTop: () => 0,
        setScrollTop: () => {},
        getPosition: () => ({ lineNumber: 1, column: 1 }),
      } as unknown as Monaco.editor.IStandaloneCodeEditor;
    };

    vi.spyOn(api, "readText").mockResolvedValue(file("hello\n"));
    const doc = await docs.openDocument("/ws/split.ts");
    doc.lsp = { fake: true };
    doc.lspGroup = 0;

    setState({
      groups: [
        { tabs: ["/ws/split.ts"], active: "/ws/split.ts" },
        { tabs: ["/ws/split.ts"], active: "/ws/split.ts" },
      ],
    });

    docs.forgetGroupState(0, "/ws/split.ts");
    expect(doc.lspGroup).toBe(1);
    expect(doc.viewStates[0]).toBeNull();

    doc.lspGroup = 0;
    const v0 = makeMockEditor();
    const v1 = makeMockEditor();
    docs.attachView(0, v0);
    docs.attachView(1, v1);
    docs.showInView(0, "/ws/split.ts");
    docs.showInView(1, "/ws/split.ts");
    expect(v0.getModel()).toBe(doc.model);
    expect(v1.getModel()).toBe(doc.model);
    expect(doc.lspGroup).toBe(0);

    docs.detachFromView(0, "/ws/split.ts");
    expect(doc.lspGroup).toBe(1);

    setState({ groups: [{ tabs: ["/ws/split.ts"], active: "/ws/split.ts" }] });
    docs.moveGroupState("/ws/split.ts", 1, 0);
    expect(doc.lspGroup).toBe(0);
    expect(doc.viewStates[1]).toBeNull();

    const modelRef = doc.model;
    docs.closeDocument("/ws/split.ts");
    expect(modelRef?.isDisposed()).toBe(true);
    docs.attachView(0, null);
    docs.attachView(1, null);
  });
});
