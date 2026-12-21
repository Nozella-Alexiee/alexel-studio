import { EditorState, StateField } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { LSPClient } from "@codemirror/lsp-client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setState } from "../state/store";

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= { documentElement: { dataset: {}, style: {} } };
  g.window ??= globalThis;
  g.requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const file = (content: string) => ({ content, mtime_ms: 1, eol: "lf" as const });

function fakeView(text: string): EditorView {
  const view = {
    state: EditorState.create({ doc: text }),
    plugin: () => null,
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      view.state = view.state.update(spec).state;
    },
    setState(st: EditorState) {
      view.state = st;
    },
    scrollDOM: { scrollTop: 0 },
  };
  return view as unknown as EditorView;
}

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

describe("AlexelWorkspace split editor lifecycle", () => {
  it("prevents premature didClose when file remains open, syncs doc drift on reattach, and supports forceCloseUri", async () => {
    const { AlexelWorkspace, fileUri } = await import("../editor/lsp");
    const sent: string[] = [];
    let isOpen = true;
    let workspace!: InstanceType<typeof AlexelWorkspace>;

    const client = new LSPClient({
      rootUri: "file:///ws",
      workspace: (c) => {
        workspace = new AlexelWorkspace(c, () => isOpen);
        return workspace;
      },
    });
    const listeners = new Set<(m: string) => void>();
    client.connect({
      send(msg) {
        sent.push(msg);
        const parsed = JSON.parse(msg) as { id?: number; method?: string };
        if (parsed.method === "initialize" && parsed.id != null) {
          queueMicrotask(() => {
            const resp = JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { capabilities: {} } });
            for (const h of listeners) h(resp);
          });
        }
      },
      subscribe(h) {
        listeners.add(h);
      },
      unsubscribe(h) {
        listeners.delete(h);
      },
    });
    await client.initializing;

    const uri = fileUri("/ws/src/index.ts");
    const v1 = fakeView("const x = 1;");
    workspace.openFile(uri, "typescript", v1);
    await vi.waitFor(() => expect(sent.filter((m) => m.includes('"textDocument/didOpen"'))).toHaveLength(1));

    // Closing view while tab stays open in another group only detaches view (no didClose)
    workspace.closeFile(uri, v1);
    await Promise.resolve();
    expect(sent.filter((m) => m.includes('"textDocument/didClose"'))).toHaveLength(0);
    expect(workspace.files[0]?.view).toBeNull();

    // Switching to another view with modified content syncs via didChange without duplicate didOpen
    const v2 = fakeView("const x = 2;");
    workspace.openFile(uri, "typescript", v2);
    await vi.waitFor(() => expect(sent.filter((m) => m.includes('"textDocument/didChange"'))).toHaveLength(1));
    expect(sent.filter((m) => m.includes('"textDocument/didOpen"'))).toHaveLength(1);

    // Calling closeFile from non-owning view is ignored
    workspace.closeFile(uri, v1);
    expect(workspace.files[0]?.view).toBe(v2);

    // forceCloseUri sends didClose even if isOpen callback is true
    workspace.forceCloseUri(uri);
    await vi.waitFor(() => expect(sent.filter((m) => m.includes('"textDocument/didClose"'))).toHaveLength(1));
    expect(workspace.files).toHaveLength(0);

    // When document is closed everywhere, closeFile sends didClose normally
    workspace.openFile(uri, "typescript", v1);
    isOpen = false;
    workspace.closeFile(uri, v1);
    await vi.waitFor(() => expect(sent.filter((m) => m.includes('"textDocument/didClose"'))).toHaveLength(2));
    expect(workspace.files).toHaveLength(0);
  });
});

describe("documents split group lspGroup migration", () => {
  it("migrates lspGroup on forgetGroupState and moveGroupState, and notifies LSP on closeDocument", async () => {
    const { api } = await import("../lib/ipc");
    const docs = await import("../editor/documents");
    const lsp = await import("../editor/lsp");

    vi.spyOn(api, "readText").mockResolvedValue(file("hello\n"));
    const doc = await docs.openDocument("/ws/split.ts");
    const fakeLsp = StateField.define({ create: () => "lsp-active", update: (v) => v });
    doc.lsp = fakeLsp;
    doc.lspGroup = 0;

    setState({
      groups: [
        { tabs: ["/ws/split.ts"], active: "/ws/split.ts" },
        { tabs: ["/ws/split.ts"], active: "/ws/split.ts" },
      ],
    });

    const st0 = docs.stateFor(doc, 0);
    const st1 = docs.stateFor(doc, 1);
    expect(st0.field(fakeLsp, false)).toBe("lsp-active");
    expect(st1.field(fakeLsp, false)).toBeUndefined();

    // Closing tab in group 0 while group 1 still holds it must migrate LSP attachment to group 1
    docs.forgetGroupState(0, "/ws/split.ts");
    expect(doc.lspGroup).toBe(1);
    expect(doc.states[0]).toBeNull();
    expect(doc.states[1]?.field(fakeLsp, false)).toBe("lsp-active");

    // Switching active tab in group 0 via detachFromView while group 1 shows the same path migrates lspGroup to group 1
    setState({
      groups: [
        { tabs: ["/ws/split.ts"], active: "/ws/split.ts" },
        { tabs: ["/ws/split.ts"], active: "/ws/split.ts" },
      ],
    });
    const v0 = fakeView("hello\n");
    const v1 = fakeView("hello\n");
    docs.attachView(0, v0);
    docs.attachView(1, v1);
    docs.showInView(0, "/ws/split.ts");
    docs.showInView(1, "/ws/split.ts");
    expect(doc.lspGroup).toBe(0);
    docs.detachFromView(0, "/ws/split.ts");
    expect(doc.lspGroup).toBe(1);

    // Collapsing group 1 into group 0 moves lspGroup and state cleanly
    setState({ groups: [{ tabs: ["/ws/split.ts"], active: "/ws/split.ts" }] });
    docs.moveGroupState("/ws/split.ts", 1, 0);
    expect(doc.lspGroup).toBe(0);
    expect(doc.states[1]).toBeNull();
    expect(doc.states[0]?.field(fakeLsp, false)).toBe("lsp-active");

    docs.attachView(0, null);
    docs.attachView(1, null);
    const closeSpy = vi.spyOn(lsp, "closeLspDocument").mockResolvedValue();
    docs.closeDocument("/ws/split.ts");
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledWith("/ws/split.ts"));
  });
});
