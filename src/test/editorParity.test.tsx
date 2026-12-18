// @vitest-environment happy-dom

import { javascript } from "@codemirror/lang-javascript";
import { foldAll, foldedRanges, forceParsing, unfoldAll } from "@codemirror/language";
import { setDiagnostics } from "@codemirror/lint";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMANDS, keysOf } from "../app/commands";
import {
  dedupeActions,
  fileUriToPath,
  normalizeCodeActions,
  openCodeActions,
  organizeImports,
  workspaceEditToEdits,
  type CodeActionItem,
} from "../editor/codeActions";
import { lspInlayHints, normalizeInlayHints } from "../editor/inlayHints";
import { findWordOccurrences, lspHighlightRanges, occurrencesHighlight, wordRangeAt } from "../editor/occurrences";
import { countRenameEdits, renamePreviewItems, renamePreviewTitle, renameWorkspaceEdit } from "../editor/renamePreview";
import { decodeSemanticTokens, semanticTokensExtension } from "../editor/semanticTokens";
import { lspCodeLens, normalizeCodeLenses } from "../editor/codeLens";
import { buildPeekDom, normalizeDefinitionLocations, openPeekDefinition, peekDefinitionExtension, peekSnippet } from "../editor/peekDefinition";
import { DEFAULT_SETTINGS, getState, setState } from "../state/store";

const views: EditorView[] = [];
function makeView(doc: string, extensions: unknown[] = [], selection?: number) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: extensions as never[],
      selection: selection != null ? { anchor: selection } : undefined,
    }),
    parent,
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  document.body.innerHTML = "";
});

describe("occurrences highlight", () => {
  it("menemukan rentang kata di dalam dan di ujung kata", () => {
    const text = "const foo = foo + 1";
    expect(wordRangeAt(text, 7)).toEqual({ from: 6, to: 9, word: "foo" });
    expect(wordRangeAt(text, 9)).toEqual({ from: 6, to: 9, word: "foo" });
    expect(wordRangeAt("a  b", 2)).toBe(null);
    expect(wordRangeAt(text, 0)).toEqual({ from: 0, to: 5, word: "const" });
  });

  it("hanya menyorot kata utuh yang sama", () => {
    const text = "foo foobar foo_1 foo";
    const occ = findWordOccurrences(text, 0);
    expect(occ).toEqual([
      { from: 0, to: 3 },
      { from: 17, to: 20 },
    ]);
    expect(findWordOccurrences("", 0)).toEqual([]);
  });

  it("menormalkan documentHighlight LSP ke offset dokumen", () => {
    const doc = Text.of(["const foo = 1;", "foo();"]);
    const ranges = lspHighlightRanges(
      [
        { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } }, kind: 3 },
        { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } }, kind: 2 },
        { range: { start: { line: 99, character: 99 }, end: { line: 99, character: 99 } } },
        null,
      ],
      doc
    );
    expect(ranges).toEqual([
      { from: 6, to: 9, kind: 3 },
      { from: 15, to: 18, kind: 2 },
    ]);
  });

  it("menyorot kemunculan di editor dan menghapusnya saat ada seleksi", () => {
    const view = makeView("const foo = foo;", [occurrencesHighlight()], 7);
    expect(view.dom.querySelectorAll(".cm-occurrence").length).toBe(2);
    expect(view.dom.querySelectorAll(".cm-occurrence-current").length).toBe(1);
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(view.dom.querySelectorAll(".cm-occurrence").length).toBe(0);
  });
});

describe("inlay hints", () => {
  it("menormalkan label string/array, menjepit posisi, dan membuang duplikat", () => {
    const doc = Text.of(["const x = foo(1);", "bar();"]);
    const hints = normalizeInlayHints(
      [
        { position: { line: 0, character: 9 }, label: [{ value: ": " }, { value: "number" }], paddingLeft: true },
        { position: { line: 1, character: 3 }, label: "x:", paddingRight: true },
        { position: { line: 99, character: 99 }, label: "end" },
        { position: { line: 0, character: 0 }, label: "   " },
        null,
        { position: { line: 0, character: 1 }, label: "dup" },
        { position: { line: 0, character: 1 }, label: "dup" },
      ],
      doc
    );
    expect(hints.map((h) => h.label)).toEqual(["dup", ": number", "x:", "end"]);
    expect(hints[1]).toMatchObject({ pos: 9, left: true, right: false });
    expect(hints[2]).toMatchObject({ pos: doc.length - 3, right: true });
    expect(hints[3].pos).toBe(doc.length);
  });

  it("ekstensi inlay hints bisa dipasang tanpa server bahasa", () => {
    const state = EditorState.create({ doc: "const x = 1;", extensions: [lspInlayHints()] });
    expect(state.doc.toString()).toBe("const x = 1;");
  });
});

describe("code actions", () => {
  it("menormalkan CodeAction dan Command LSP", () => {
    const items = normalizeCodeActions([
      { title: "Add import", kind: "quickfix", isPreferred: true, edit: { changes: {} } },
      { title: "Run", command: "my.cmd", arguments: [1] },
      { title: "Disabled", disabled: true, command: "x" },
      { title: "Noop" },
      { title: "Add import", kind: "quickfix", edit: {} },
      null,
    ]);
    expect(items.map((i) => i.title)).toEqual(["Add import", "Run"]);
    expect(items[0].preferred).toBe(true);
    expect(items[1].command).toEqual({ command: "my.cmd", arguments: [1] });
  });

  it("mengubah WorkspaceEdit (changes + documentChanges) ke edit per berkas", () => {
    const files = workspaceEditToEdits({
      changes: {
        "file:///a.ts": [
          { range: { start: { line: 0, character: 2 }, end: { line: 0, character: 5 } }, newText: "bar" },
          { range: "rusak", newText: "x" },
        ],
      },
      documentChanges: [
        {
          textDocument: { uri: "file:///b.ts", version: 1 },
          edits: [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } }, newText: "z" }],
        },
        { kind: "rename", oldUri: "file:///x", newUri: "file:///y" },
      ],
    });
    expect(files).toEqual([
      { uri: "file:///a.ts", edits: [{ range: { s: { l: 0, c: 2 }, e: { l: 0, c: 5 } }, newText: "bar" }] },
      { uri: "file:///b.ts", edits: [{ range: { s: { l: 1, c: 0 }, e: { l: 1, c: 1 } }, newText: "z" }] },
    ]);
  });

  it("mengubah URI file menjadi path lokal", () => {
    expect(fileUriToPath("file:///Users/a/b%20c.ts")).toBe("/Users/a/b c.ts");
    expect(fileUriToPath("file:///c%3A/Users/x.ts")).toBe("C:/Users/x.ts");
  });

  it("mengutamakan aksi preferred dan membuang duplikat", () => {
    const items: CodeActionItem[] = [
      { title: "A", kind: "quickfix" },
      { title: "B", kind: "quickfix", preferred: true },
      { title: "A", kind: "quickfix" },
    ];
    expect(dedupeActions(items).map((i) => i.title)).toEqual(["B", "A"]);
  });

  it("menjalankan aksi lokal dari diagnostik di baris kursor", async () => {
    const view = makeView("const x = 1;", [], 1);
    view.dispatch(
      setDiagnostics(view.state, [
        {
          from: 0,
          to: 5,
          severity: "error",
          message: "pakai let",
          actions: [{ name: "Ganti ke let", apply: (v, from, to) => v.dispatch({ changes: { from, to, insert: "let" } }) }],
        },
      ])
    );
    setState({ toasts: [] });
    const result = await openCodeActions(view);
    expect(result).toBe("applied");
    expect(view.state.doc.toString()).toBe("let x = 1;");
  });

  it("memberi tahu bila tidak ada aksi cepat", async () => {
    const view = makeView("abc", [], 1);
    setState({ toasts: [] });
    const result = await openCodeActions(view);
    expect(result).toBe("none");
    expect(getState().toasts.some((t) => /aksi cepat|quick fixes/i.test(t.text))).toBe(true);
  });

  it("rapikan impor memberi tahu bila tidak ada server bahasa", async () => {
    const view = makeView("import a from 'a';", [], 0);
    setState({ toasts: [] });
    expect(await organizeImports(view)).toBe(false);
    expect(getState().toasts.some((t) => /rapikan impor|organize imports/i.test(t.text))).toBe(true);
  });
});

describe("lipat semua / buka semua", () => {
  it("melipat semua blok yang bisa dilipat lalu membukanya lagi", () => {
    const view = makeView("function a() {\n  return 1;\n}\n", [javascript()], 0);
    forceParsing(view, view.state.doc.length, 500);
    foldAll(view);
    expect(foldedRanges(view.state).size).toBeGreaterThan(0);
    unfoldAll(view);
    expect(foldedRanges(view.state).size).toBe(0);
  });
});

describe("rename preview", () => {
  it("membuat daftar pratinjau terurut per berkas dan baris", () => {
    const files = renameWorkspaceEdit({
      changes: {
        "file:///p/b.ts": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: "bar" }],
        "file:///p/a.ts": [
          { range: { start: { line: 3, character: 2 }, end: { line: 3, character: 5 } }, newText: "bar" },
          { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } }, newText: "bar" },
        ],
      },
    });
    expect(countRenameEdits(files)).toBe(3);
    expect(renamePreviewTitle(files)).toEqual({ count: 3, files: 2 });
    const items = renamePreviewItems(files, fileUriToPath);
    expect(items.map((i) => i.label)).toEqual(["/p/a.ts:2:1", "/p/a.ts:4:3", "/p/b.ts:1:1"]);
    expect(items[0].description).toBe("→ bar");
  });

  it("membatasi jumlah item pratinjau dan menandai sisanya", () => {
    const many = renamePreviewItems(
      [
        {
          uri: "file:///p/a.ts",
          edits: Array.from({ length: 5 }, (_, i) => ({
            range: { s: { l: i, c: 0 }, e: { l: i, c: 1 } },
            newText: "x",
          })),
        },
      ],
      fileUriToPath,
      3
    );
    expect(many.length).toBe(4);
    expect(many[3].label).toBe("… +2");
  });
});

describe("semantic tokens", () => {
  it("mendekode posisi relatif, tipe, dan modifier token", () => {
    const doc = Text.of(["const foo = 1;", "foo();"]);
    const tokens = decodeSemanticTokens(
      [0, 0, 5, 0, 0, 0, 6, 3, 1, 0, 1, 0, 3, 2, 1],
      ["keyword", "variable", "function"],
      ["declaration"],
      doc
    );
    expect(tokens).toEqual([
      { from: 0, to: 5, type: "keyword", modifiers: [] },
      { from: 6, to: 9, type: "variable", modifiers: [] },
      { from: 15, to: 18, type: "function", modifiers: ["declaration"] },
    ]);
  });

  it("menolak data rusak dan bisa dipasang sebagai ekstensi", () => {
    const doc = Text.of(["abc"]);
    expect(decodeSemanticTokens([1, 2, 3], ["keyword"], [], doc)).toEqual([]);
    expect(decodeSemanticTokens(null, [], [], doc)).toEqual([]);
    const state = EditorState.create({ doc: "abc", extensions: [semanticTokensExtension()] });
    expect(state.doc.toString()).toBe("abc");
  });
});

describe("code lens", () => {
  it("menormalkan lens, membuang ikon codicon, dan menaruhnya di awal baris", () => {
    const doc = Text.of(["function foo() {", "  return 1;", "}", "foo();"]);
    const lenses = normalizeCodeLenses(
      [
        { range: { start: { line: 0, character: 0 } }, command: { title: "$(references) 2 references", command: "refs", arguments: [1] } },
        { range: { start: { line: 1, character: 2 } }, command: { title: "Run", command: "run" } },
        { range: { start: { line: 0, character: 9 } }, command: { title: "2 references", command: "refs2" } },
        { range: { start: { line: 0, character: 0 } }, command: { title: "   ", command: "empty" } },
        { range: { start: { line: 0, character: 0 } } },
        null,
      ],
      doc
    );
    expect(lenses).toEqual([
      { pos: 0, title: "2 references", command: { command: "refs", arguments: [1] } },
      { pos: 17, title: "Run", command: { command: "run", arguments: undefined } },
    ]);
  });

  it("ekstensi code lens bisa dipasang tanpa server bahasa", () => {
    const state = EditorState.create({ doc: "abc", extensions: [lspCodeLens()] });
    expect(state.doc.toString()).toBe("abc");
  });
});

describe("intip definisi", () => {
  it("menormalkan Location, Location[], dan LocationLink", () => {
    expect(
      normalizeDefinitionLocations({ uri: "file:///a.ts", range: { start: { line: 2, character: 4 }, end: { line: 2, character: 8 } } })
    ).toEqual([{ uri: "file:///a.ts", line: 3, col: 5 }]);
    expect(
      normalizeDefinitionLocations([
        { targetUri: "file:///b.ts", targetSelectionRange: { start: { line: 0, character: 0 } }, targetRange: { start: { line: 9, character: 9 } } },
        { targetUri: "file:///c.ts", targetRange: { start: { line: 1, character: 2 } } },
        { uri: "file:///d.ts" },
        null,
      ])
    ).toEqual([
      { uri: "file:///b.ts", line: 1, col: 1 },
      { uri: "file:///c.ts", line: 2, col: 3 },
    ]);
    expect(normalizeDefinitionLocations(null)).toEqual([]);
  });

  it("memotong baris di sekitar target dan menjepit batas", () => {
    const text = "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9";
    const s = peekSnippet(text, 5, 2);
    expect(s.startLine).toBe(3);
    expect(s.lines.map((l) => l.n)).toEqual([3, 4, 5, 6, 7]);
    expect(peekSnippet(text, 99, 1).lines.map((l) => l.n)).toEqual([8, 9]);
    expect(peekSnippet(text, 0, 1).lines.map((l) => l.n)).toEqual([1, 2]);
  });

  it("membangun panel dengan baris target dan tombol buka/tutup", () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const dom = buildPeekDom(
      { path: "/p/a.ts", line: 2, col: 1, snippet: peekSnippet("const a = 1;\nconst b = 2;\nconst c = 3;", 2, 1) },
      onOpen,
      onClose
    );
    expect(dom.querySelector(".cm-peek-title")?.textContent).toBe("/p/a.ts:2:1");
    expect(dom.querySelectorAll(".cm-peek-line").length).toBe(3);
    expect(dom.querySelector(".cm-peek-line.is-target .cm-peek-text")?.textContent).toBe("const b = 2;");
    (dom.querySelector(".cm-peek-open") as HTMLButtonElement).click();
    (dom.querySelector(".cm-peek-close") as HTMLButtonElement).click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("memberi tahu bila tidak ada server bahasa dan ekstensi bisa dipasang", async () => {
    const view = makeView("const a = 1;", [peekDefinitionExtension()], 0);
    setState({ toasts: [] });
    await expect(openPeekDefinition(view)).resolves.toBe(false);
    expect(getState().toasts.some((t) => /intip definisi|peek definition/i.test(t.text))).toBe(true);
  });
});

describe("pengaturan dan perintah editor", () => {
  it("pengaturan baru punya nilai bawaan yang aman", () => {
    expect(DEFAULT_SETTINGS.inlayHints).toBe(true);
    expect(DEFAULT_SETTINGS.occurrencesHighlight).toBe(true);
    expect(DEFAULT_SETTINGS.showWhitespace).toBe(false);
    expect(DEFAULT_SETTINGS.semanticHighlighting).toBe(true);
    expect(DEFAULT_SETTINGS.codeLens).toBe(true);
  });

  it("perintah baru terdaftar dengan shortcut yang benar", () => {
    const byId = (id: string) => COMMANDS.find((c) => c.id === id);
    expect(byId("quickFix")).toBeTruthy();
    expect(keysOf(byId("quickFix")!)).toBe("Mod+.");
    expect(keysOf(byId("fixWithAi")!)).toBe("Mod+Alt+.");
    expect(COMMANDS.filter((c) => keysOf(c) === "Mod+.").map((c) => c.id)).toEqual(["quickFix"]);
    expect(byId("signatureHelp")).toBeTruthy();
    expect(keysOf(byId("signatureHelp")!)).toBe("Mod+Shift+Space");
    expect(byId("organizeImports")).toBeTruthy();
    expect(byId("peekDefinition")).toBeTruthy();
    expect(keysOf(byId("peekDefinition")!)).toBe("Alt+F12");
    for (const id of ["foldAll", "unfoldAll", "toggleOccurrences", "toggleInlayHints", "toggleWhitespace", "toggleSemanticHighlighting", "toggleCodeLens"]) {
      expect(byId(id), id).toBeTruthy();
    }
  });
});
