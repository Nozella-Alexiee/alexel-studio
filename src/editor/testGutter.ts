// Pure test file and declaration detection helpers for Monaco's test runner glyph margin.

const TEST_FILE_RE = /(\.(test|spec)\.[cm]?[jt]sx?$|^test_.*\.py$|_test\.(py|go|rs)$)/i;
const TEST_DECL_RE =
  /^\s*(?:(?:it|test|describe)(?:\.only|\.skip)?\(\s*["'`]([^"'`]+)["'`]|(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(|func\s+(Test[A-Za-z0-9_]+)\s*\(|#\[test\]\s*$)/;

export function isTestFilePath(filePath: string): boolean {
  const base = filePath.split(/[\\/]/).pop() ?? "";
  return TEST_FILE_RE.test(base);
}

/** Detect test name declared on 1-based `lineNumber` (including Rust `#[test]` followed by `fn ...` on next line). */
export function detectTestAtLine(doc: { lines: number; line: (n: number) => { text: string } }, lineNumber: number): string {
  const m = TEST_DECL_RE.exec(doc.line(lineNumber).text);
  if (!m) return "";
  let name = m[1] || m[2] || m[3] || "";
  if (!name && lineNumber < doc.lines) {
    const next = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)/.exec(doc.line(lineNumber + 1).text);
    if (next) name = next[1];
  }
  return name;
}
