// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  conflictReplacement,
  findMergeConflicts,
  hasMergeConflicts,
  nextConflictLine,
  prevConflictLine,
  resolveAllConflictsText,
} from "../editor/mergeConflict";
import { buildMergeConflictDecorations, buildMergeConflictLenses } from "../editor/monacoDecorations";

function applySplice(text: string, spec: { from: number; to: number; insert: string }): string {
  return text.slice(0, spec.from) + spec.insert + text.slice(spec.to);
}

describe("mergeConflict resolver", () => {
  it("detects standard and diff3 (|||||||) conflict blocks", () => {
    const sample = [
      "const a = 1;",
      "<<<<<<< HEAD",
      "const x = 'ours';",
      "const y = 2;",
      "======= ",
      "const x = 'theirs';",
      ">>>>>>> feat/x",
      "const mid = true;",
      "<<<<<<< HEAD",
      "b1",
      "||||||| merged common ancestors",
      "base",
      "=======",
      "b2",
      ">>>>>>> other",
    ].join("\n");

    expect(hasMergeConflicts(sample)).toBe(true);
    const blocks = findMergeConflicts(sample);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      index: 0,
      startLine: 2,
      baseLine: null,
      sepLine: 5,
      endLine: 7,
      currentLabel: "HEAD",
      incomingLabel: "feat/x",
      currentText: "const x = 'ours';\nconst y = 2;",
      baseText: null,
      incomingText: "const x = 'theirs';",
    });
    expect(blocks[1]).toMatchObject({
      index: 1,
      startLine: 9,
      baseLine: 11,
      sepLine: 13,
      endLine: 15,
      currentText: "b1",
      baseText: "base",
      incomingText: "b2",
    });
  });

  it("ignores incomplete blocks and restarts detection on nested <<<<<<< before >>>>>>>", () => {
    const sample = [
      "<<<<<<< incomplete",
      "x",
      "<<<<<<< HEAD",
      "cur",
      "=======",
      "inc",
      ">>>>>>> feat",
      "<<<<<<< dangling",
      "only cur",
      "=======",
    ].join("\n");
    const blocks = findMergeConflicts(sample);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].currentText).toBe("cur");
    expect(blocks[0].incomingText).toBe("inc");
  });

  it("resolves Current, Incoming, Both, and empty sections without leftover blank lines", () => {
    const sample = ["before", "<<<<<<< HEAD", "curLine", "=======", "incLine", ">>>>>>> feat", "after"].join("\n");
    const b = findMergeConflicts(sample)[0];
    expect(applySplice(sample, conflictReplacement(sample, b, "current"))).toBe("before\ncurLine\nafter");
    expect(applySplice(sample, conflictReplacement(sample, b, "incoming"))).toBe("before\nincLine\nafter");
    expect(applySplice(sample, conflictReplacement(sample, b, "both"))).toBe("before\ncurLine\nincLine\nafter");

    const emptyCur = ["before", "<<<<<<< HEAD", "=======", "inc", ">>>>>>> feat", "after"].join("\n");
    const bEmpty = findMergeConflicts(emptyCur)[0];
    expect(conflictReplacement(emptyCur, bEmpty, "current")).toEqual({ from: bEmpty.from, to: bEmpty.to + 1, insert: "" });
    expect(applySplice(emptyCur, conflictReplacement(emptyCur, bEmpty, "current"))).toBe("before\nafter");

    const emptyEof = ["before", "<<<<<<< HEAD", "=======", "inc", ">>>>>>> feat"].join("\n");
    const bEof = findMergeConflicts(emptyEof)[0];
    expect(applySplice(emptyEof, conflictReplacement(emptyEof, bEof, "current"))).toBe("before");
  });

  it("resolveAllConflictsText handles sequential blocks including empty results", () => {
    const doc = [
      "<<<<<<< HEAD",
      "=======",
      "inc1",
      ">>>>>>> b",
      "<<<<<<< HEAD",
      "=======",
      "inc2",
      ">>>>>>> b",
    ].join("\n");
    const res = resolveAllConflictsText(doc, "current");
    expect(res.count).toBe(2);
    expect(res.text).toBe("");
    expect(hasMergeConflicts(res.text)).toBe(false);
  });

  it("navigates next/previous conflict lines with wrap-around", () => {
    const doc = [
      "line 1",
      "<<<<<<< HEAD",
      "a",
      "=======",
      "b",
      ">>>>>>> f",
      "line 7",
      "<<<<<<< HEAD",
      "c",
      "=======",
      "d",
      ">>>>>>> f",
    ].join("\n");
    expect(nextConflictLine(doc, 1)).toBe(2);
    expect(nextConflictLine(doc, 2)).toBe(8);
    expect(nextConflictLine(doc, 8)).toBe(2);
    expect(prevConflictLine(doc, 2)).toBe(8);
    expect(prevConflictLine(doc, 8)).toBe(2);
    expect(nextConflictLine("clean file", 1)).toBeNull();
  });

  it("builds Monaco decorations and Current/Incoming/Both CodeLenses", () => {
    const doc = ["<<<<<<< HEAD", "ours", "||||||| base", "orig", "=======", "theirs", ">>>>>>> feat"].join("\n");
    const decos = buildMergeConflictDecorations(doc);
    expect(decos.some((d) => d.options.className === "monaco-mc-current-marker")).toBe(true);
    expect(decos.some((d) => d.options.className === "monaco-mc-base")).toBe(true);
    expect(decos.some((d) => d.options.className === "monaco-mc-incoming")).toBe(true);
    const lenses = buildMergeConflictLenses("file:///demo.ts", doc);
    expect(lenses).toHaveLength(3);
    expect(lenses.map((l) => l.command?.id)).toEqual(["alexel.mc.current", "alexel.mc.incoming", "alexel.mc.both"]);
  });
});
