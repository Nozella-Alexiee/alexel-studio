import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findLocalDefinitions, scanLocalSymbols } from "../editor/localSymbols";
import { userSnippetsFor } from "../editor/snippets";
import { scanLocalTypeEdges } from "../editor/typeHierarchy";

describe("Alexel Studio Pro pure editor intelligence", () => {
  it("merges user snippets matching language, extension, and wildcard", () => {
    const entries = userSnippetsFor("tsx", [
      { id: "1", lang: "ts", prefix: "logx", body: "console.log(${1})", description: "Log" },
      { id: "2", lang: "*", prefix: "todo", body: "// TODO: ${1}" },
      { id: "3", lang: "py", prefix: "defx", body: "def ${1}(): pass" },
    ]);
    expect(entries.map((c) => c.label)).toEqual(["logx", "todo"]);
    const tsxEntries = userSnippetsFor("ts", [{ id: "4", lang: "tsx", prefix: "rfx", body: "<div />" }], "/app/App.tsx");
    expect(tsxEntries.map((c) => c.label)).toEqual(["rfx"]);
  });

  it("registers all custom Electron privileged protocols", () => {
    const mainSrc = readFileSync(resolve(process.cwd(), "electron/main.ts"), "utf8");
    const privBlock = /protocol\.registerSchemesAsPrivileged\(\[([\s\S]*?)\]\);/.exec(mainSrc)?.[1] ?? "";
    for (const scheme of ["app", "alexelpreview", "alexelext", "alexelweb"]) {
      expect(privBlock).toContain(`scheme: "${scheme}"`);
    }
    expect(privBlock).not.toContain("nozelpreview");
    expect(privBlock).not.toContain("nozelext");
  });

  it("scans local symbols with JSDoc and local Type Hierarchy edges from plain text", () => {
    const src = [
      "/** Adds two numbers. */",
      "export function add(a: number, b: number): number { return a + b; }",
      "class Base {}",
      "interface Runnable {}",
      "export class Worker extends Base implements Runnable {}",
      "add(1, 2);",
    ].join("\n");
    const syms = scanLocalSymbols(src, "add");
    expect(syms.length).toBe(1);
    expect(syms[0].doc).toContain("Adds two numbers.");
    expect(findLocalDefinitions(src, src.lastIndexOf("add") + 1)[0]?.line).toBe(2);

    const edges = scanLocalTypeEdges(src, "/demo.ts");
    expect(edges.parents.get("Worker")).toEqual(["Base", "Runnable"]);
    expect(edges.children.get("Base")).toEqual(["Worker"]);
  });
});
