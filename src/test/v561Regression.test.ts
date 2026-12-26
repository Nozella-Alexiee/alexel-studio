import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../app/commands";
import { MENUS } from "../app/menus";
import { evalWhen } from "../exthost/commands";

describe("v5.6.1 frontend regressions", () => {
  it("evaluates nested when-clauses with parentheses, regex, comparisons, and in-operator", () => {
    const ctx = {
      editorTextFocus: true,
      resourceExtname: ".ts",
      activeCount: 3,
      lang: "typescript",
      tags: ["code", "ts"],
      mode: "edit",
    };
    expect(evalWhen("(editorTextFocus && (lang == 'python' || lang == 'typescript'))", ctx)).toBe(true);
    expect(evalWhen("!(lang == 'python') && resourceExtname =~ /\\.ts$/", ctx)).toBe(true);
    expect(evalWhen("activeCount >= 3 && activeCount < 5", ctx)).toBe(true);
    expect(evalWhen("activeCount > 3", ctx)).toBe(false);
    expect(evalWhen("mode != 'view' && 'ts' in tags", ctx)).toBe(true);
    expect(evalWhen("lang in tags || activeCount <= 2", ctx)).toBe(false);
  });

  it("ensures every menu item command exists in COMMANDS", () => {
    const ids = new Set(COMMANDS.map((c) => c.id));
    const missing: string[] = [];
    const check = (label: string, nodes: ReturnType<(typeof MENUS)[number]["items"]>) => {
      for (const item of nodes) {
        if (item === "-") continue;
        if ("sub" in item) {
          check(`${label} > ${item.label}`, item.sub());
        } else if (item.cmd && item.cmd !== "noop" && !ids.has(item.cmd)) {
          missing.push(`${label}:${item.cmd}`);
        }
      }
    };
    for (const menu of MENUS) check(menu.label, menu.items());
    expect(missing).toEqual([]);
  });

  it("styles .overflow-tabs-pop with an opaque popover surface", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/styles/components.css"), "utf8");
    const block = css.match(/\.overflow-tabs-pop\s*\{[^}]*\}/)?.[0] ?? "";
    expect(block).toContain("var(--surface-popover)");
  });
});
