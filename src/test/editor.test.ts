import { describe, expect, it } from "vitest";
import { monacoLanguageFor } from "../editor/monacoLanguages";
import { snippetsFor } from "../editor/snippets";
import { extractSymbols } from "../editor/symbols";

describe("monacoLanguageFor", () => {
  it("recognizes common languages and maps Monaco IDs", () => {
    expect(monacoLanguageFor("a.ts")).toMatchObject({ name: "TypeScript", id: "ts", monacoId: "typescript" });
    expect(monacoLanguageFor("A.tsx")).toMatchObject({ name: "TypeScript (TSX)", id: "ts", monacoId: "typescriptreact" });
    expect(monacoLanguageFor("A.jsx")).toMatchObject({ name: "JavaScript (JSX)", id: "js", monacoId: "javascriptreact" });
    expect(monacoLanguageFor("x.php")).toMatchObject({ id: "php", monacoId: "php" });
    expect(monacoLanguageFor("Dockerfile")).toMatchObject({ name: "Dockerfile", monacoId: "dockerfile" });
    expect(monacoLanguageFor("tsconfig.json")).toMatchObject({ id: "jsonc", monacoId: "json" });
    expect(monacoLanguageFor("package.json")).toMatchObject({ id: "json", monacoId: "json" });
    expect(monacoLanguageFor("main.rs")).toMatchObject({ name: "Rust", monacoId: "rust" });
  });
});

describe("symbols & snippets", () => {
  it("extracts functions, classes, and headings", () => {
    const ts = extractSymbols("ts", "export function a() {}\nclass B {\n  run() {\n  }\n}\nexport const c = async (x) => x;\ninterface D {}\n");
    expect(ts.map((s) => s.name)).toEqual(["a", "B", "run", "c", "D"]);
    const md = extractSymbols("md", "# Judul\n```\n# bukan judul\n```\n## Sub\n");
    expect(md.map((s) => [s.name, s.depth])).toEqual([["Judul", 0], ["Sub", 1]]);
    const rs = extractSymbols("rs", "pub struct A;\nimpl A {\n    pub fn new() -> Self { A }\n}\n");
    expect(rs.map((s) => s.name)).toEqual(["A", "A", "new"]);
  });
  it("provides per-language SnippetEntry lists without overriding native completions", () => {
    expect(snippetsFor("ts").length).toBeGreaterThan(3);
    expect(snippetsFor("go")).toEqual([]);
  });
});
