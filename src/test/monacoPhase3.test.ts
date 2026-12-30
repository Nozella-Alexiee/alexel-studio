// @vitest-environment happy-dom
import { afterAll, describe, expect, it, vi } from "vitest";
import { applyChangesToContent } from "../collab/liveShareClient";
import { clearSqlSchema, queryMonacoLanguage, setSqlSchema, sqlSchemaSuggestions } from "../db/sqlText";
import * as docs from "../editor/documents";
import { emmetKindForPath, expandEmmetAt, registerMonacoEmmet } from "../editor/monacoEmmet";
import { jsonSyntaxError } from "../editor/monacoJsonLint";
import { monaco } from "../editor/monacoSetup";
import { DEFAULT_SETTINGS } from "../state/store";
import { registerMonacoSnippets, snippetsFor, userSnippetsFor } from "../editor/snippets";
import { BUILTIN_GRAMMAR_SCOPES, builtinTextmateFor, loadBuiltinGrammar } from "../editor/builtinGrammars";
import { monacoTokenFor, toMonacoLanguageConfiguration } from "../extensions/textmate";
import { registerExtHostExtrasProviders } from "../exthost/editorExtras";
import {
  applyHostDecorations,
  buildHostMonacoDecorations,
  clearHostDecorations,
  defineDecorationType,
  refreshHostDiagnostics,
  registerExtHostMonacoProviders,
  sanitizeCssValue,
} from "../exthost/features";
import { hostDiagRaw } from "../exthost/handlers";
import { buildHttpCodeLenses, requestAt } from "../http/lens";
import { api } from "../lib/ipc";

afterAll(async () => {
  clearHostDecorations();
  hostDiagRaw.clear();
  await vi.dynamicImportSettled();
});

describe("Phase 3: Extension Host Monaco parity", () => {
  it("registers extHost providers and extras idempotently", () => {
    expect(() => registerExtHostMonacoProviders(monaco)).not.toThrow();
    expect(() => registerExtHostExtrasProviders(monaco)).not.toThrow();
  });

  it("pushes host diagnostics as Monaco model markers", async () => {
    docs.registerMonaco(monaco);
    registerExtHostMonacoProviders(monaco);
    vi.spyOn(api, "readText").mockResolvedValue({ content: "const x = 1;\n", mtime_ms: 1, eol: "lf" });
    const doc = await docs.openDocument("/ws/exthost-diag.ts");
    hostDiagRaw.set("ext|/ws/exthost-diag.ts", [
      { range: { s: { l: 0, c: 6 }, e: { l: 0, c: 7 } }, severity: 0, message: "bad var", source: "demo-ext" },
    ]);
    refreshHostDiagnostics("/ws/exthost-diag.ts");
    const markers = monaco.editor.getModelMarkers({ resource: doc.model!.uri });
    expect(markers.some((m) => m.owner === "exthost" && m.message === "bad var")).toBe(true);
    docs.closeDocument("/ws/exthost-diag.ts");
    hostDiagRaw.delete("ext|/ws/exthost-diag.ts");
  });

  it("sanitizes CSS values and builds/clears Monaco host decorations", () => {
    expect(sanitizeCssValue("#ff8800")).toBe("#ff8800");
    expect(sanitizeCssValue("red; } body { display: none")).toBe("");
    expect(sanitizeCssValue("url(https://evil.example/x)")).toBe("");

    defineDecorationType(42, { backgroundColor: "#112233", isWholeLine: true });
    applyHostDecorations("/ws/dec.ts", 42, [
      { range: { s: { l: 1, c: 0 }, e: { l: 1, c: 5 } }, hover: "note", render: { after: { contentText: " ok" } } },
    ]);
    const built = buildHostMonacoDecorations("/ws/dec.ts", 5);
    expect(built).toHaveLength(1);
    expect(built[0].options.className).toBe("alexel-exthost-dec-42");
    expect(built[0].options.hoverMessage).toEqual({ value: "note", isTrusted: false });
    expect(built[0].options.after).toEqual({ content: " ok" });
    clearHostDecorations();
    expect(buildHostMonacoDecorations("/ws/dec.ts", 5)).toEqual([]);
  });
});

describe("Phase 3: TextMate & snippets on Monaco", () => {
  it("maps TextMate scopes to rich Dark Modern Monaco tokens and language configuration", () => {
    expect(monacoTokenFor(["source.ts", "comment.line.double-slash.ts"])).toBe("comment");
    expect(monacoTokenFor(["source.ts", "string.quoted.double.ts"])).toBe("string");
    expect(monacoTokenFor(["source.ts", "constant.character.escape.ts"])).toBe("string.escape");
    expect(monacoTokenFor(["source.ts", "string.regexp.ts"])).toBe("regexp");
    expect(monacoTokenFor(["source.ts", "keyword.control.ts"])).toBe("keyword.control");
    expect(monacoTokenFor(["source.ts", "storage.type.ts"])).toBe("storage");
    expect(monacoTokenFor(["source.ts", "constant.language.boolean.ts"])).toBe("constant.language");
    expect(monacoTokenFor(["source.ts", "variable.other.constant.ts"])).toBe("constant");
    expect(monacoTokenFor(["source.ts", "variable.parameter.ts"])).toBe("variable.parameter");
    expect(monacoTokenFor(["source.ts", "variable.language.this.ts"])).toBe("variable.language");
    expect(monacoTokenFor(["source.ts", "entity.name.type.ts"])).toBe("type");
    expect(monacoTokenFor(["source.tsx", "support.class.component.tsx"])).toBe("type");
    expect(monacoTokenFor(["source.ts", "entity.name.function.ts"])).toBe("function");
    expect(monacoTokenFor(["text.html", "entity.name.tag.html"])).toBe("tag");
    expect(monacoTokenFor(["text.html", "punctuation.definition.tag.begin.html"])).toBe("delimiter.tag");
    expect(monacoTokenFor(["text.html", "entity.other.attribute-name.html"])).toBe("attribute.name");
    expect(monacoTokenFor(["source.ts", "invalid.illegal.ts"])).toBe("invalid");
    const cfg = toMonacoLanguageConfiguration({
      comments: { lineComment: "//", blockComment: ["/*", "*/"] },
      brackets: [["{", "}"]],
      autoClosingPairs: [{ open: "(", close: ")" }],
    });
    expect(cfg.comments).toEqual({ lineComment: "//", blockComment: ["/*", "*/"] });
    expect(cfg.brackets).toEqual([["{", "}"]]);
    expect(cfg.autoClosingPairs).toEqual([{ open: "(", close: ")" }]);
  });

  it("resolves and parses all 7 bundled MIT TextMate grammars lazily", async () => {
    expect(BUILTIN_GRAMMAR_SCOPES).toEqual([
      "source.js",
      "source.js.jsx",
      "source.ts",
      "source.tsx",
      "source.python",
      "text.html.basic",
      "source.css",
    ]);
    for (const scope of BUILTIN_GRAMMAR_SCOPES) {
      const hit = await loadBuiltinGrammar(scope);
      expect(hit, scope).not.toBeNull();
      const parsed = JSON.parse(hit!.content) as { scopeName?: string; patterns?: unknown[] };
      expect(parsed.scopeName).toBeTruthy();
      expect(Array.isArray(parsed.patterns)).toBe(true);
    }
    expect(builtinTextmateFor("javascriptreact")?.config?.comments?.lineComment).toBe("//");
    expect(builtinTextmateFor("typescriptreact")?.config?.comments?.lineComment).toBe("//");
    expect(builtinTextmateFor("javascript")?.config).toBeUndefined();
    expect(builtinTextmateFor("python")?.config).toBeUndefined();
  });

  it("registers Monaco snippets provider and returns SnippetEntry lists", () => {
    expect(() => registerMonacoSnippets(monaco)).not.toThrow();
    expect(snippetsFor("ts").every((s) => typeof s.body === "string")).toBe(true);
    expect(userSnippetsFor("py", [{ id: "u1", lang: "py", prefix: "pr", body: "print(${1})" }])[0]?.body).toBe("print(${1})");
  });

  it("ignores empty renameDocument self-rename safely without disposing the model", async () => {
    docs.registerMonaco(monaco);
    vi.spyOn(api, "readText").mockResolvedValue({ content: "export const ok = true;\n", mtime_ms: 1, eol: "lf" });
    const doc = await docs.openDocument("/ws/self-rename.ts");
    const origModel = doc.model;
    docs.renameDocument("/ws/self-rename.ts", "/ws/self-rename.ts");
    expect(doc.model).toBe(origModel);
    expect(doc.model?.isDisposed()).toBe(false);
    docs.closeDocument("/ws/self-rename.ts");
  });
});

describe("Phase 3: HTTP CodeLens & SQL completions", () => {
  it("builds HTTP send and cURL CodeLenses and resolves request at cursor", () => {
    const httpText = "### Get Users\n# @name listUsers\nGET https://example.com/users\n";
    const lenses = buildHttpCodeLenses("file:///api.http", httpText);
    expect(lenses).toHaveLength(2);
    expect(lenses[0].command?.id).toBe("alexel.http.send");
    expect(lenses[0].command?.title).toContain("@listUsers");
    expect(lenses[1].command?.id).toBe("alexel.http.curl");
    expect(requestAt(httpText, httpText.indexOf("GET"))?.req.method).toBe("GET");
  });

  it("maps DB kinds to Monaco languages and provides schema + table.column suggestions", () => {
    expect(queryMonacoLanguage("postgres")).toBe("sql");
    expect(queryMonacoLanguage("mongodb")).toBe("javascript");
    expect(queryMonacoLanguage("redis")).toBe("plaintext");
    setSqlSchema("/ws/q.sql", "postgres", [
      { name: "public", tables: [{ name: "users", kind: "table", fks: [], columns: [{ name: "id", type: "int", pk: true, nullable: false }] }] },
    ]);
    expect(sqlSchemaSuggestions("/ws/q.sql", "SELECT ").map((s) => s.label)).toEqual(["users", "id"]);
    expect(sqlSchemaSuggestions("/ws/q.sql", "SELECT users.").map((s) => s.label)).toEqual(["id"]);
    clearSqlSchema("/ws/q.sql");
    expect(sqlSchemaSuggestions("/ws/q.sql", "SELECT ")).toEqual([]);
  });
});

describe("Phase 3: pure Live Share applyChangesToContent", () => {
  it("applies { from, to, insert } op arrays and ChangeSet JSON deltas", () => {
    expect(applyChangesToContent("hello world", [{ from: 6, to: 11, insert: "monaco" }])).toBe("hello monaco");
    expect(applyChangesToContent("abcdefg", [7, [0, " ok"]])).toBe("abcdefg ok");
    expect(applyChangesToContent("abc\ndef", [3, [1, " "], 3])).toBe("abc def");
  });

  it("rejects overlapping or out-of-bounds edits", () => {
    expect(applyChangesToContent("hello", [{ from: 0, to: 3, insert: "a" }, { from: 2, to: 4, insert: "b" }])).toBeNull();
    expect(applyChangesToContent("hello", [{ from: 0, to: 99, insert: "x" }])).toBeNull();
    expect(applyChangesToContent("hello", [99])).toBeNull();
  });
});

describe("Final polish: Emmet, JSON lint, and color decorators", () => {
  it("expands Emmet abbreviations for HTML, CSS, and strict JSX", () => {
    expect(emmetKindForPath("/a.html")?.syntax).toBe("html");
    expect(emmetKindForPath("/a.tsx")?.strict).toBe(true);
    expect(emmetKindForPath("/a.scss")?.type).toBe("stylesheet");
    expect(emmetKindForPath("/a.ts")).toBeNull();

    const htmlRes = expandEmmetAt("  ul>li*2", 9, emmetKindForPath("/x.html")!);
    expect(htmlRes?.start).toBe(2);
    expect(htmlRes?.template).toContain("<li>${1}</li>");
    expect(expandEmmetAt("m10", 3, emmetKindForPath("/x.css")!)?.template).toBe("margin: 10px;");
    expect(expandEmmetAt("return foo", 10, emmetKindForPath("/x.tsx")!)).toBeNull();
    expect(expandEmmetAt("div.box", 7, emmetKindForPath("/x.tsx")!)?.template).toContain('className="box"');
    expect(() => registerMonacoEmmet(monaco)).not.toThrow();
  });

  it("validates strict JSON syntax offline with clamped line/col coordinates", () => {
    expect(jsonSyntaxError("")).toBeNull();
    expect(jsonSyntaxError('{"a": 1, "b": [2, 3]}')).toBeNull();
    const err = jsonSyntaxError('{\n  "a": 1,\n}');
    expect(err).not.toBeNull();
    expect(err!.line).toBeGreaterThanOrEqual(1);
    expect(err!.col).toBeGreaterThanOrEqual(1);
    expect(err!.message.length).toBeGreaterThan(0);
  });

  it("maps settings.colorSwatches to Monaco defaultColorDecorators", () => {
    expect(docs.editorOptionsFromSettings({ ...DEFAULT_SETTINGS, colorSwatches: true }).defaultColorDecorators).toBe("always");
    expect(docs.editorOptionsFromSettings({ ...DEFAULT_SETTINGS, colorSwatches: false }).defaultColorDecorators).toBe("never");
  });
});
