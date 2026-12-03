import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveProblemPath, TerminalProblemMatcher } from "../terminal/problemMatcher";
import {
  clearAllProblems,
  clearProblemsByPrefix,
  clearProblemsFrom,
  getState,
  hasProblemsWithPrefix,
  setProblemsFrom,
  type Problem,
} from "../state/store";

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.document ??= { documentElement: { dataset: {} } };
  g.window ??= globalThis;
});

beforeEach(() => {
  clearAllProblems();
});

function createCollector(cwd = "/proj", root = "/proj") {
  const sinkMap = new Map<string, Problem[]>();
  let clears = 0;
  const matcher = new TerminalProblemMatcher(
    () => ({ cwd, root }),
    {
      onProblem(absPath, list) {
        sinkMap.set(absPath, list);
      },
      onClear() {
        sinkMap.clear();
        clears++;
      },
    }
  );
  return { matcher, sinkMap, clears: () => clears };
}

describe("resolveProblemPath", () => {
  it("resolves relative paths against cwd and strips ./ and quotes", () => {
    expect(resolveProblemPath("./src/index.ts", "/repo/pkg", "/repo")).toBe("/repo/pkg/src/index.ts");
    expect(resolveProblemPath("'src/util.ts'", "", "/repo")).toBe("/repo/src/util.ts");
  });

  it("handles file:// URIs and Windows drive letters", () => {
    expect(resolveProblemPath("file:///repo/src/a.ts", "/repo", "/repo")).toBe("/repo/src/a.ts");
    expect(resolveProblemPath("file:///C:/repo/src/a.ts", "C:/repo", "C:/repo")).toBe("C:/repo/src/a.ts");
    expect(resolveProblemPath("C:\\repo\\src\\a.ts", "", "")).toBe("C:/repo/src/a.ts");
  });
});

describe("TerminalProblemMatcher", () => {
  it("parses chunked ANSI streams and carriage-return overwrites across tsc formats", () => {
    const { matcher, sinkMap } = createCollector("/ws", "/ws");
    matcher.feed("⠋ Compiling...\r\x1b[31msrc/app");
    matcher.feed(".ts(12,5): error TS2345: Argument of type 'number'\x1b[0m\n");
    matcher.feed("src/App.tsx:4:7 - warning TS6133: 'unused' is declared.\n");

    expect(sinkMap.get("/ws/src/app.ts")).toEqual([
      {
        line: 12,
        col: 5,
        severity: "error",
        message: "TS2345: Argument of type 'number'",
        source: "tsc",
      },
    ]);
    expect(sinkMap.get("/ws/src/App.tsx")).toEqual([
      {
        line: 4,
        col: 7,
        severity: "warning",
        message: "TS6133: 'unused' is declared.",
        source: "tsc",
      },
    ]);
  });

  it("parses cargo/rustc multi-line diagnostics and ignores summary lines", () => {
    const { matcher, sinkMap } = createCollector("/rust", "/rust");
    matcher.feed(
      [
        "error[E0308]: mismatched types",
        "  --> src/main.rs:15:9",
        "warning: unused variable: `x`",
        "  --> src/lib.rs:22:5",
        "error: could not compile `app` (lib) due to 1 previous error",
        "",
      ].join("\n")
    );

    expect(sinkMap.get("/rust/src/main.rs")).toEqual([
      { line: 15, col: 9, severity: "error", message: "[E0308] mismatched types", source: "cargo" },
    ]);
    expect(sinkMap.get("/rust/src/lib.rs")).toEqual([
      { line: 22, col: 5, severity: "warning", message: "unused variable: `x`", source: "cargo" },
    ]);
    expect(sinkMap.size).toBe(2);
  });

  it("parses vite, esbuild, and rollup errors", () => {
    const { matcher, sinkMap } = createCollector("/web", "/web");
    matcher.feed(
      [
        '✘ [ERROR] No matching export in "src/a.ts" for import "Foo"',
        "    src/b.ts:14:2:",
        "RollupError: Could not resolve \"./missing\"",
        "    file: /web/src/entry.ts:8:1",
        "[vite] src/App.tsx (22:10): Unexpected token",
        "",
      ].join("\n")
    );

    expect(sinkMap.get("/web/src/b.ts")?.[0]).toMatchObject({
      line: 14,
      col: 2,
      severity: "error",
      source: "vite",
    });
    expect(sinkMap.get("/web/src/entry.ts")?.[0]).toMatchObject({
      line: 8,
      col: 1,
      severity: "error",
      source: "vite",
    });
    expect(sinkMap.get("/web/src/App.tsx")?.[0]).toMatchObject({
      line: 22,
      col: 10,
      severity: "error",
      message: "Unexpected token",
      source: "vite",
    });
  });

  it("parses eslint stylish, compact, and unix formats", () => {
    const { matcher, sinkMap } = createCollector("/app", "/app");
    matcher.feed(
      [
        "/app/src/index.ts",
        "  12:5  error    Unexpected any   @typescript-eslint/no-explicit-any",
        "  15:1  warning  Unused var       no-unused-vars",
        "",
        "src/compact.ts: line 9, col 2, Error - Missing semicolon",
        "src/unix.ts:20:4: Unexpected console [Warning/no-console]",
        "",
      ].join("\n")
    );

    expect(sinkMap.get("/app/src/index.ts")).toEqual([
      { line: 12, col: 5, severity: "error", message: "Unexpected any (@typescript-eslint/no-explicit-any)", source: "eslint" },
      { line: 15, col: 1, severity: "warning", message: "Unused var (no-unused-vars)", source: "eslint" },
    ]);
    expect(sinkMap.get("/app/src/compact.ts")?.[0]).toMatchObject({ line: 9, col: 2, severity: "error", source: "eslint" });
    expect(sinkMap.get("/app/src/unix.ts")?.[0]).toMatchObject({
      line: 20,
      col: 4,
      severity: "warning",
      message: "Unexpected console (no-console)",
      source: "eslint",
    });
  });

  it("parses vitest errors and ignores node_modules stack frames", () => {
    const { matcher, sinkMap } = createCollector("/ws", "/ws");
    matcher.feed(
      [
        "FAIL  src/math.test.ts > adds numbers",
        "AssertionError: expected 1 to be 2",
        "  ❯ src/math.test.ts:15:20",
        "TypeError: Cannot read properties of undefined",
        "    at run (node_modules/vitest/dist/chunk.js:10:4)",
        "    at helper (src/helper.ts:7:11)",
        "",
      ].join("\n")
    );

    expect(sinkMap.get("/ws/src/math.test.ts")?.[0]).toMatchObject({
      line: 15,
      col: 20,
      severity: "error",
      message: "expected 1 to be 2",
      source: "vitest",
    });
    expect(sinkMap.get("/ws/src/helper.ts")?.[0]).toMatchObject({
      line: 7,
      col: 11,
      severity: "error",
      message: "Cannot read properties of undefined",
      source: "vitest",
    });
    expect(sinkMap.has("/ws/node_modules/vitest/dist/chunk.js")).toBe(false);
  });

  it("parses python (pytest, traceback, ruff, mypy), go, php, and gcc/clang outputs", () => {
    const { matcher, sinkMap } = createCollector("/poly", "/poly");
    matcher.feed(
      [
        "tests/test_api.py:18: in test_login",
        "E   AssertionError: assert 401 == 200",
        '  File "app/server.py", line 42, in handle',
        "ValueError: invalid port",
        "app/lint.py:10:5: F401 [*] `os` imported but unused",
        "app/types.py:21: error: Incompatible return value type",
        "pkg/handler.go:33:12: undefined: Foo",
        "PHP Fatal error: Uncaught Error in /poly/index.php on line 9",
        "native/calc.c:45:12: error: expected ';' before '}' token",
        "",
      ].join("\n")
    );

    expect(sinkMap.get("/poly/tests/test_api.py")?.[0]).toMatchObject({ line: 18, source: "pytest", severity: "error" });
    expect(sinkMap.get("/poly/app/server.py")?.[0]).toMatchObject({ line: 42, source: "python", message: "ValueError: invalid port" });
    expect(sinkMap.get("/poly/app/lint.py")?.[0]).toMatchObject({ line: 10, col: 5, source: "ruff", severity: "error" });
    expect(sinkMap.get("/poly/app/types.py")?.[0]).toMatchObject({ line: 21, source: "python", severity: "error" });
    expect(sinkMap.get("/poly/pkg/handler.go")?.[0]).toMatchObject({ line: 33, col: 12, source: "go", severity: "error" });
    expect(sinkMap.get("/poly/index.php")?.[0]).toMatchObject({ line: 9, source: "php", severity: "error" });
    expect(sinkMap.get("/poly/native/calc.c")?.[0]).toMatchObject({ line: 45, col: 12, source: "clang/gcc", severity: "error" });
  });

  it("rejects URLs, shell prompts, and version strings; dedupes and handles flush + watch reset + clear screen", () => {
    const { matcher, sinkMap, clears } = createCollector("/ws", "/ws");
    matcher.feed(
      [
        "https://localhost:5173/api: error: not a file",
        "1.2.3:4: error: semver not a file",
        "$ npm run build:1: error: prompt",
        "src/a.ts(2,1): error TS1005: ';' expected.",
        "src/a.ts(2,1): error TS1005: ';' expected.",
        "",
      ].join("\n")
    );
    expect(sinkMap.size).toBe(1);
    expect(sinkMap.get("/ws/src/a.ts")).toHaveLength(1);

    // Watch reset clears previous problems and begins a fresh batch
    matcher.feed("File change detected. Starting incremental compilation...\n");
    expect(clears()).toBe(1);
    expect(matcher.snapshot()).toEqual({});

    // Unterminated last line processed on flush()
    matcher.feed("src/b.ts(3,2): error TS1005: ')' expected.");
    expect(sinkMap.size).toBe(0);
    matcher.flush();
    expect(sinkMap.get("/ws/src/b.ts")).toHaveLength(1);

    // Clear-screen ANSI sequence clears old problems and keeps trailing diagnostics
    matcher.feed("\x1b[2Jsrc/c.ts(1,1): error TS2304: Cannot find name 'X'.\n");
    expect(clears()).toBe(2);
    expect(sinkMap.has("/ws/src/b.ts")).toBe(false);
    expect(sinkMap.get("/ws/src/c.ts")).toHaveLength(1);
  });
});

describe("store problem source isolation", () => {
  it("clears terminal problems by source/prefix without removing LSP diagnostics", () => {
    const onChange = vi.fn();
    setProblemsFrom("lsp", "/ws/a.ts", [{ line: 1, col: 1, severity: "warning", message: "lsp warn", source: "ts" }]);
    setProblemsFrom("terminal:t1", "/ws/a.ts", [{ line: 5, col: 2, severity: "error", message: "build err", source: "tsc" }]);
    setProblemsFrom("terminal:t2", "/ws/b.ts", [{ line: 2, col: 1, severity: "error", message: "test err", source: "vitest" }]);

    expect(getState().problems["/ws/a.ts"]).toHaveLength(2);
    expect(hasProblemsWithPrefix("terminal:")).toBe(true);

    clearProblemsFrom("terminal:t1");
    expect(getState().problems["/ws/a.ts"]).toEqual([
      { line: 1, col: 1, severity: "warning", message: "lsp warn", source: "ts" },
    ]);
    expect(getState().problems["/ws/b.ts"]).toHaveLength(1);

    clearProblemsByPrefix("terminal:");
    expect(hasProblemsWithPrefix("terminal:")).toBe(false);
    expect(getState().problems["/ws/a.ts"]).toHaveLength(1);
    expect(getState().problems["/ws/b.ts"]).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
  });
});
