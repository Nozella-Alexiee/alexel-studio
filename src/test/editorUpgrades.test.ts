// @vitest-environment happy-dom
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { undo, history } from "@codemirror/commands";
import { EditorSelection, EditorState, Text, Transaction, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { computeMinimapMetrics } from "../editor/minimap";
import { astStickyLines } from "../editor/stickyScroll";
import { linkedEditingExtension, findMatchingTagPartner } from "../editor/linkedEditing";
import { activeIndentScope } from "../editor/indentGuides";
import { nextExpandedRange, expandSelection, shrinkSelection, smartSelectionExtension } from "../editor/smartSelection";
import { selectAllOccurrences, addCursorVertical, collapseMultiCursor, isMultiCursorClick, multiCursorExtension } from "../editor/multiCursor";
import { buildPeekDom, peekSnippet } from "../editor/peekDefinition";
import { userSnippetsFor } from "../editor/snippets";
import { rulersExtension } from "../editor/rulers";
import { scanLocalSymbols, findLocalDefinitions } from "../editor/localSymbols";
import { scanLocalTypeEdges } from "../editor/typeHierarchy";
import { clearCodeLensEffect } from "../editor/codeLens";
import { clearInlayHintsEffect } from "../editor/inlayHints";
import { clearSemanticTokensEffect } from "../editor/semanticTokens";
import { screenReaderExtension } from "../editor/screenReader";
import { occurrencesHighlight } from "../editor/occurrences";
import { closePeekDefinition, peekDefinitionExtension } from "../editor/peekDefinition";

function makeView(doc: string, extensions: Extension[] = [javascript()]) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions }),
    parent,
  });
  return {
    view,
    cleanup: () => {
      view.destroy();
      parent.remove();
    },
  };
}

describe("CodeMirror 6 ALL-IN upgrades (Tier 1 + 2 + 3)", () => {
  it("computes virtual-scroll minimap metrics for huge files without truncation", () => {
    const m = computeMinimapMetrics(600, 10000, 5000, 5040);
    expect(m.lineH).toBeGreaterThanOrEqual(1.25);
    expect(m.startLine).toBeGreaterThan(1000);
    expect(m.startLine).toBeLessThan(10000);
    expect(m.sliderH).toBeGreaterThanOrEqual(18);
    expect(m.sliderY).toBeGreaterThanOrEqual(0);
    expect(m.sliderY).toBeLessThanOrEqual(600);
  });

  it("extracts AST-aware sticky scroll headers for nested JS functions", () => {
    const code = [
      "class Service {",
      "  run() {",
      "    const a = 1;",
      "    const b = 2;",
      "    const c = 3;",
      "  }",
      "}",
    ].join("\n");
    const st = EditorState.create({ doc: code, extensions: [javascript()] });
    const lines = astStickyLines(st, 5);
    expect(lines).toContain(1);
    expect(lines).toContain(2);
  });

  it("mirrors edits to paired HTML/JSX tags atomically with single-step undo", () => {
    const { view, cleanup } = makeView("<div><span>hi</span></div>", [html(), history(), linkedEditingExtension("html")]);
    try {
      // Edit opening <div> -> <section> (pos 1..4) as user input so linked editing activates.
      view.dispatch({ changes: { from: 1, to: 4, insert: "section" }, annotations: Transaction.userEvent.of("input.type") });
      expect(view.state.doc.toString()).toBe("<section><span>hi</span></section>");
      undo(view);
      expect(view.state.doc.toString()).toBe("<div><span>hi</span></div>");
    } finally {
      cleanup();
    }
  });

  it("ignores self-closing / void HTML tags for linked editing", () => {
    const doc = Text.of(['<img src="a.png" /><p>ok</p>']);
    expect(findMatchingTagPartner(doc, 2)).toBeNull();
  });

  it("expands and shrinks selection along AST / word / line / doc stack", () => {
    const code = "function add(a, b) {\n  return a + b;\n}";
    const { view, cleanup } = makeView(code, [javascript(), smartSelectionExtension]);
    try {
      const idx = code.indexOf("return") + 2;
      view.dispatch({ selection: EditorSelection.cursor(idx) });
      expect(expandSelection(view)).toBe(true);
      expect(view.state.doc.sliceString(view.state.selection.main.from, view.state.selection.main.to)).toBe("return");
      const firstFrom = view.state.selection.main.from;
      const firstTo = view.state.selection.main.to;
      expect(expandSelection(view)).toBe(true);
      expect(view.state.selection.main.to - view.state.selection.main.from).toBeGreaterThan(firstTo - firstFrom);
      expect(shrinkSelection(view)).toBe(true);
      expect(view.state.selection.main.from).toBe(firstFrom);
      expect(view.state.selection.main.to).toBe(firstTo);
      expect(nextExpandedRange(view.state, 0, code.length)).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("computes active enclosing indent scope around cursor", () => {
    const doc = Text.of([
      "function outer() {",
      "  if (ok) {",
      "    run();",
      "    done();",
      "  }",
      "}",
    ]);
    const s = activeIndentScope(doc, 3, 2, 2);
    expect(s).not.toBeNull();
    expect(s!.level).toBe(2);
    expect(s!.start).toBe(3);
    expect(s!.end).toBe(4);
  });

  it("supports multi-cursor selectAllOccurrences, addCursorVertical, collapse, and modifier toggle", () => {
    const { view, cleanup } = makeView("const foo = 1;\nconst bar = foo;\nreturn foo;", [multiCursorExtension()]);
    try {
      view.dispatch({ selection: EditorSelection.cursor(7) }); // inside "foo"
      expect(selectAllOccurrences(view)).toBe(true);
      expect(view.state.selection.ranges.length).toBe(3);
      expect(collapseMultiCursor(view)).toBe(true);
      expect(view.state.selection.ranges.length).toBe(1);
      expect(addCursorVertical(view, 1)).toBe(true);
      expect(view.state.selection.ranges.length).toBe(2);

      expect(isMultiCursorClick({ button: 0, altKey: true, metaKey: false, ctrlKey: false } as MouseEvent, "alt")).toBe(true);
      expect(isMultiCursorClick({ button: 0, altKey: false, metaKey: true, ctrlKey: false } as MouseEvent, "alt")).toBe(false);
      expect(isMultiCursorClick({ button: 0, altKey: false, metaKey: true, ctrlKey: false } as MouseEvent, "ctrlCmd")).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("renders multi-location peek definition picker and switches selection", () => {
    let selected = -1;
    const dom = buildPeekDom(
      { path: "/a.ts", line: 3, col: 1, snippet: peekSnippet("1\n2\n3\n4", 3) },
      () => {},
      () => {},
      {
        locations: [
          { path: "/a.ts", line: 3, col: 1 },
          { path: "/b.ts", line: 9, col: 2 },
        ],
        activeIndex: 0,
        onSelect: (idx) => (selected = idx),
      }
    );
    const tabs = dom.querySelectorAll(".cm-peek-loc");
    expect(tabs.length).toBe(2);
    (tabs[1] as HTMLButtonElement).click();
    expect(selected).toBe(1);
  });

  it("merges user snippets matching language and wildcard", () => {
    const comps = userSnippetsFor("tsx", [
      { id: "1", lang: "ts", prefix: "logx", body: "console.log(${1})", description: "Log" },
      { id: "2", lang: "*", prefix: "todo", body: "// TODO: ${1}" },
      { id: "3", lang: "py", prefix: "defx", body: "def ${1}(): pass" },
    ]);
    expect(comps.map((c) => c.label)).toEqual(["logx", "todo"]);
    const tsxComps = userSnippetsFor("ts", [{ id: "4", lang: "tsx", prefix: "rfx", body: "<div />" }], "/app/App.tsx");
    expect(tsxComps.map((c) => c.label)).toEqual(["rfx"]);
  });

  it("handles >80KB documents in occurrencesHighlight without CM6 re-entrancy crash", () => {
    const big = "const alpha = 1;\n".repeat(6000); // > 100 KB
    expect(big.length).toBeGreaterThan(80_000);
    const { view, cleanup } = makeView(big, [occurrencesHighlight()]);
    try {
      expect(view.state.doc.length).toBe(big.length);
    } finally {
      cleanup();
    }
  });

  it("does not fire linked editing on undo or TS strings/generics", () => {
    const src = 'const s = "<div>hi</div>";\nconst fn = <T>(x: T) => x;';
    const { view, cleanup } = makeView(src, [javascript({ typescript: true }), history(), linkedEditingExtension("ts")]);
    try {
      const idx = src.indexOf("div") + 1;
      view.dispatch({ changes: { from: idx, to: idx + 1, insert: "a" }, annotations: Transaction.userEvent.of("input.type") });
      expect(view.state.doc.toString()).toBe(src.replace("<div>", "<dav>"));
      undo(view);
      expect(view.state.doc.toString()).toBe(src);
    } finally {
      cleanup();
    }
  });

  it("keeps peekDefinition open state per EditorState and registers all custom Electron protocols", () => {
    const { view, cleanup } = makeView("const a = 1;", [peekDefinitionExtension()]);
    try {
      expect(closePeekDefinition(view)).toBe(false);
    } finally {
      cleanup();
    }
    const mainSrc = readFileSync(resolve(process.cwd(), "electron/main.ts"), "utf8");
    const privBlock = /protocol\.registerSchemesAsPrivileged\(\[([\s\S]*?)\]\);/.exec(mainSrc)?.[1] ?? "";
    for (const scheme of ["app", "alexelpreview", "alexelext", "alexelweb"]) {
      expect(privBlock).toContain(`scheme: "${scheme}"`);
    }
    expect(privBlock).not.toContain("nozelpreview");
    expect(privBlock).not.toContain("nozelext");
  });

  it("scans local symbols with JSDoc and local Type Hierarchy edges", () => {
    const src = [
      "/** Adds two numbers. */",
      "export function add(a: number, b: number): number { return a + b; }",
      "class Base {}",
      "interface Runnable {}",
      "export class Worker extends Base implements Runnable {}",
      "add(1, 2);",
    ].join("\n");
    const doc = Text.of(src.split("\n"));
    const syms = scanLocalSymbols(doc, "add");
    expect(syms.length).toBe(1);
    expect(syms[0].doc).toContain("Adds two numbers.");
    expect(findLocalDefinitions(doc, src.lastIndexOf("add") + 1)[0]?.line).toBe(2);

    const edges = scanLocalTypeEdges(src, "/demo.ts");
    expect(edges.parents.get("Worker")).toEqual(["Base", "Runnable"]);
    expect(edges.children.get("Base")).toEqual(["Worker"]);
  });

  it("creates rulers extension, screen reader region, and clear effects cleanly", () => {
    const { view, cleanup } = makeView("hello", [rulersExtension([80, 120]), screenReaderExtension]);
    try {
      expect(view.dom.querySelector(".sr-only[aria-live='polite']")).not.toBeNull();
      expect(clearCodeLensEffect()).toBeTruthy();
      expect(clearInlayHintsEffect()).toBeTruthy();
      expect(clearSemanticTokensEffect()).toBeTruthy();
    } finally {
      cleanup();
    }
  });
});
