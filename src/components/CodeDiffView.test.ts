// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { parseUnifiedDiff, reconstructBeforeAfter } from "./CodeDiffView";

describe("reconstructBeforeAfter & parseUnifiedDiff", () => {
  it("parses multi-file unified diffs with accurate addition/deletion counts", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,3 @@",
      " const a = 1;",
      "+const b = 2;",
      "-const old = 0;",
      "diff --git a/src/b.ts b/src/b.ts",
      "--- /dev/null",
      "+++ b/src/b.ts",
      "@@ -0,0 +1,2 @@",
      "+export const ok = true;",
      "+export const v = 3;",
    ].join("\n");
    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: "src/a.ts", additions: 1, deletions: 1 });
    expect(files[1]).toMatchObject({ path: "src/b.ts", additions: 2, deletions: 0 });
  });
  it("reconstructs original and modified text across multi-hunk unified diffs", () => {
    const patch = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 111..222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 20;",
      " export { a, b };",
      "@@ -10,2 +10,3 @@",
      " function sum(x: number) {",
      "+  if (x < 0) return 0;",
      "   return x + 1;",
      " }",
    ].join("\n");

    const res = reconstructBeforeAfter(patch);
    expect(res.isBinary).toBe(false);
    expect(res.original).toContain("const b = 2;");
    expect(res.original).not.toContain("const b = 20;");
    expect(res.modified).toContain("const b = 20;");
    expect(res.modified).toContain("if (x < 0) return 0;");
  });

  it("marks binary patches as binary", () => {
    const res = reconstructBeforeAfter("Binary files a/logo.png and b/logo.png differ");
    expect(res.isBinary).toBe(true);
  });
});
