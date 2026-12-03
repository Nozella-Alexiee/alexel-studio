import { describe, expect, it } from "vitest";
import { applyUnifiedDiff } from "../panels/GitPanel";
import { matchSearchGlob, parseSearchGlobs, searchOpenEditorTexts, splitGlobPatterns } from "../panels/SearchPanel";

describe("SearchPanel glob & open editors", () => {
  it("memecah dan mencocokkan glob include/exclude standar serta shorthand", () => {
    expect(splitGlobPatterns("src/**/*.{ts,tsx}, !dist/**, .css")).toEqual([
      "src/**/*.{ts,tsx}",
      "!dist/**",
      ".css",
    ]);
    const g = parseSearchGlobs("*.tsx, !dist/**, !*.test.tsx");
    expect(matchSearchGlob("src/App.tsx", g)).toBe(true);
    expect(matchSearchGlob("dist/App.tsx", g)).toBe(false);
    expect(matchSearchGlob("src/App.test.tsx", g)).toBe(false);
    expect(matchSearchGlob("src/App.ts", g)).toBe(false);

    const legacy = parseSearchGlobs(".ts, src/");
    expect(matchSearchGlob("lib/util.ts", legacy)).toBe(true);
    expect(matchSearchGlob("src/main.js", legacy)).toBe(true);
    expect(matchSearchGlob("docs/readme.md", legacy)).toBe(false);
  });

  it("searchOpenEditorTexts mendukung regex ^/$, CRLF, wholeWord, dan filter glob", () => {
    const items = [
      { path: "/repo/src/a.tsx", rel: "src/a.tsx", text: "foo one\r\n\r\nfoo_two\r\nend" },
      { path: "/repo/dist/b.tsx", rel: "dist/b.tsx", text: "foo ignored\n" },
    ];
    const r1 = searchOpenEditorTexts(items, "^foo", { isRegex: true, caseSensitive: true, wholeWord: false, include: "*.tsx, !dist/**" });
    expect(r1.files_searched).toBe(1);
    expect(r1.matches.map((m) => [m.rel, m.line, m.col, m.len])).toEqual([
      ["src/a.tsx", 1, 1, 3],
      ["src/a.tsx", 3, 1, 3],
    ]);

    const r2 = searchOpenEditorTexts(items, "foo", { isRegex: false, caseSensitive: true, wholeWord: true, include: "*.tsx, !dist/**" });
    expect(r2.matches.map((m) => m.line)).toEqual([1]);

    const r3 = searchOpenEditorTexts(items, "^$", { isRegex: true, caseSensitive: false, wholeWord: false, include: "*.tsx, !dist/**" });
    expect(r3.matches.map((m) => [m.line, m.col, m.len])).toEqual([[2, 1, 0]]);

    const sym = searchOpenEditorTexts(
      [{ path: "/repo/a.ts", rel: "a.ts", text: "$foo x$foo $foobar" }],
      "$foo",
      { isRegex: false, caseSensitive: true, wholeWord: true }
    );
    expect(sym.matches.map((m) => [m.line, m.col, m.len])).toEqual([[1, 1, 4]]);
  });
});

describe("GitPanel applyUnifiedDiff fallback", () => {
  it("merekonstruksi isi index dari HEAD + diff staged sambil mempertahankan trailing newline", () => {
    const head = "line1\nline2\nline3\nline4\n";
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "index 111..222 100644",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -2,2 +2,2 @@",
      "-line2",
      "+LINE2",
      " line3",
    ].join("\n");
    expect(applyUnifiedDiff(head, diff)).toBe("line1\nLINE2\nline3\nline4\n");

    const addedDiff = [
      "diff --git a/new.ts b/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.ts",
      "@@ -0,0 +1,2 @@",
      "+a",
      "+b",
    ].join("\n");
    expect(applyUnifiedDiff("", addedDiff)).toBe("a\nb\n");
    // Staged rename saat git diff --cached -- new.ts menghasilkan `new file mode` dengan base dari orig_path
    expect(applyUnifiedDiff("old1\nold2\n", addedDiff)).toBe("a\nb\n");

    const noEolDiff = [
      "diff --git a/noeol.ts b/noeol.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/noeol.ts",
      "@@ -0,0 +1,1 @@",
      "+only",
      "\\ No newline at end of file",
    ].join("\n");
    expect(applyUnifiedDiff("", noEolDiff)).toBe("only");

    expect(applyUnifiedDiff("old", "deleted file mode 100644\n--- a/x\n+++ /dev/null")).toBe("");
    expect(applyUnifiedDiff("old", "Binary files a/x and b/x differ")).toBeNull();
  });
});
