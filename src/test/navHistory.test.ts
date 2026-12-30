// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { pushNav, resetNavHistory, stepNavHistory, useNavHistory } from "../app/navHistory";
import { openEditorParentDir } from "../panels/Explorer";

beforeEach(() => resetNavHistory());

describe("editor navigation history (Back / Forward)", () => {
  it("deduplicates consecutive entries, traverses back/forward, and truncates forward stack on new push", () => {
    pushNav("/p/a.ts", 0);
    pushNav("/p/a.ts", 0);
    pushNav("/p/b.ts", 0, 12);
    pushNav("/p/c.ts", 1);
    expect(useNavHistory.getState().stack).toHaveLength(3);
    expect(useNavHistory.getState().index).toBe(2);

    const seen: string[] = [];
    stepNavHistory(-1, (e) => {
      pushNav("/ignored/during/nav", 0);
      seen.push(`${e.tabId}:${e.line ?? ""}`);
    });
    expect(seen).toEqual(["/p/b.ts:12"]);
    expect(useNavHistory.getState().index).toBe(1);
    expect(useNavHistory.getState().stack).toHaveLength(3);

    stepNavHistory(1, (e) => seen.push(e.tabId));
    expect(seen[1]).toBe("/p/c.ts");

    stepNavHistory(-1, () => {});
    pushNav("/p/d.ts", 0);
    expect(useNavHistory.getState().stack.map((e) => e.tabId)).toEqual(["/p/a.ts", "/p/b.ts", "/p/d.ts"]);
    expect(stepNavHistory(1, () => {})).toBeNull();
  });

  it("caps history length at 60 entries", () => {
    for (let i = 0; i < 80; i++) pushNav(`/p/file-${i}.ts`, 0);
    expect(useNavHistory.getState().stack).toHaveLength(60);
    expect(useNavHistory.getState().stack[0].tabId).toBe("/p/file-20.ts");
  });
});

describe("openEditorParentDir", () => {
  it("returns empty string for root-level files instead of '/' and parent folder for nested files", () => {
    expect(openEditorParentDir("/proj", { kind: "text", id: "/proj/package.json" })).toBe("");
    expect(openEditorParentDir("/proj", { kind: "text", id: "/proj/src/index.tsx" })).toBe("src");
    expect(openEditorParentDir("/proj", { kind: "text", id: "/proj/src/hooks/useDebounce.ts" })).toBe("src/hooks");
    expect(openEditorParentDir("/proj", { kind: "settings", id: "alexel:settings" })).toBe("");
  });
});
