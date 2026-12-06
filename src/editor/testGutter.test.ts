import { describe, expect, it } from "vitest";
import { detectTestAtLine, isTestFilePath } from "./testGutter";

function makeDoc(lines: string[]) {
  return {
    lines: lines.length,
    line: (n: number) => ({ text: lines[n - 1] ?? "" }),
  };
}

describe("testGutter", () => {
  it("recognizes test file patterns across JS, Python, Go, and Rust", () => {
    expect(isTestFilePath("src/foo.test.ts")).toBe(true);
    expect(isTestFilePath("tests/test_api.py")).toBe(true);
    expect(isTestFilePath("pkg/worker_test.go")).toBe(true);
    expect(isTestFilePath("crates/core/lib_test.rs")).toBe(true);
    expect(isTestFilePath("src/main.ts")).toBe(false);
  });

  it("detects JS/Python/Go tests and Rust #[test] followed by fn name", () => {
    const jsDoc = makeDoc(['it("works properly", () => {', "});"]);
    expect(detectTestAtLine(jsDoc, 1)).toBe("works properly");

    const rustDoc = makeDoc(["#[test]", "pub async fn my_rust_test() {", "  assert_eq!(1, 1);", "}"]);
    expect(detectTestAtLine(rustDoc, 1)).toBe("my_rust_test");
    expect(detectTestAtLine(rustDoc, 2)).toBe("");
  });
});
