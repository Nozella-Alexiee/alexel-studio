// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { COMMANDS, keysOf } from "../app/commands";
import {
  dedupeActions,
  fileUriToPath,
  normalizeCodeActions,
  workspaceEditToEdits,
  type CodeActionItem,
} from "../editor/codeActions";
import { countRenameEdits, renamePreviewItems, renamePreviewTitle, renameWorkspaceEdit } from "../editor/renamePreview";
import { decodeSemanticTokens } from "../editor/semanticTokens";
import { DEFAULT_SETTINGS } from "../state/store";

describe("code actions", () => {
  it("normalizes LSP CodeAction and Command payloads", () => {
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

  it("converts WorkspaceEdit (changes + documentChanges) to per-file edits", () => {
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

  it("converts file URIs to local paths", () => {
    expect(fileUriToPath("file:///Users/a/b%20c.ts")).toBe("/Users/a/b c.ts");
    expect(fileUriToPath("file:///c%3A/Users/x.ts")).toBe("C:/Users/x.ts");
  });

  it("prioritizes preferred actions and removes duplicates", () => {
    const items: CodeActionItem[] = [
      { title: "A", kind: "quickfix" },
      { title: "B", kind: "quickfix", preferred: true },
      { title: "A", kind: "quickfix" },
    ];
    expect(dedupeActions(items).map((i) => i.title)).toEqual(["B", "A"]);
  });
});

describe("rename preview", () => {
  it("builds preview items sorted by file and line", () => {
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

  it("caps preview items and appends overflow indicator", () => {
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
  it("decodes relative positions, types, and modifiers from plain text", () => {
    const tokens = decodeSemanticTokens(
      [0, 0, 5, 0, 0, 0, 6, 3, 1, 0, 1, 0, 3, 2, 1],
      ["keyword", "variable", "function"],
      ["declaration"],
      "const foo = 1;\nfoo();"
    );
    expect(tokens).toEqual([
      { from: 0, to: 5, type: "keyword", modifiers: [] },
      { from: 6, to: 9, type: "variable", modifiers: [] },
      { from: 15, to: 18, type: "function", modifiers: ["declaration"] },
    ]);
  });

  it("rejects malformed token payloads", () => {
    expect(decodeSemanticTokens([1, 2, 3], ["keyword"], [], "abc")).toEqual([]);
    expect(decodeSemanticTokens(null, [], [], "abc")).toEqual([]);
  });
});

describe("editor settings and commands", () => {
  it("keeps safe defaults", () => {
    expect(DEFAULT_SETTINGS.inlayHints).toBe(false);
    expect(DEFAULT_SETTINGS.occurrencesHighlight).toBe(true);
    expect(DEFAULT_SETTINGS.showWhitespace).toBe(false);
    expect(DEFAULT_SETTINGS.semanticHighlighting).toBe(true);
    expect(DEFAULT_SETTINGS.codeLens).toBe(false);
  });

  it("registers core editor commands with expected shortcuts", () => {
    const byId = (id: string) => COMMANDS.find((c) => c.id === id);
    expect(byId("quickFix")).toBeTruthy();
    expect(keysOf(byId("quickFix")!)).toBe("Mod+.");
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
