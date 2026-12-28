// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { applyDesign } from "./design/designs";
import { normalizeCodeActions } from "./editor/codeActions";
import { evalWhen } from "./exthost/commands";

describe("v5.6.2 deep audit frontend regressions", () => {
  it("clears inline --accent-fg/--accent-text when no custom accent is set", () => {
    applyDesign("zen", "#ffcc00");
    expect(document.documentElement.style.getPropertyValue("--accent-text")).not.toBe("");
    applyDesign("zen", null);
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--accent-fg")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--accent-text")).toBe("");
  });

  it("keeps lazy LSP code actions that carry data for codeAction/resolve", () => {
    const actions = normalizeCodeActions([
      { title: "Add missing import", kind: "quickfix", data: { fixId: 42 } },
      { title: "Invalid no-op", kind: "quickfix" },
    ]);
    expect(actions).toHaveLength(1);
    expect(actions[0].title).toBe("Add missing import");
    expect(actions[0].raw?.data).toEqual({ fixId: 42 });
  });

  it("evaluates boolean literals, not in, and config.* keys in when-clauses", () => {
    expect(evalWhen("true", {})).toBe(true);
    expect(evalWhen("false", {})).toBe(false);
    expect(evalWhen("'x' not in arr", { arr: ["a", "b"] })).toBe(true);
    expect(evalWhen("'a' not in arr", { arr: ["a", "b"] })).toBe(false);
    expect(evalWhen("config.editor.wordWrap", { "config.editor.wordWrap": true })).toBe(true);
  });
});
