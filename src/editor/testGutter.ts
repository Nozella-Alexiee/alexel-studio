// Gutter CodeMirror 6 untuk menjalankan satu test atau suite langsung dari editor.

import { RangeSetBuilder } from "@codemirror/state";
import { GutterMarker, gutter } from "@codemirror/view";
import { tl } from "../i18n";

class TestPlayMarker extends GutterMarker {
  readonly testName: string;
  constructor(testName: string) {
    super();
    this.testName = testName;
  }
  toDOM() {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cm-test-play";
    btn.textContent = "▶";
    btn.title = tl("Jalankan test: {name}", { name: this.testName });
    btn.setAttribute("aria-label", tl("Jalankan test: {name}", { name: this.testName }));
    btn.style.cssText = "background:none;border:none;color:var(--success);cursor:pointer;font-size:10px;padding:0 2px;";
    return btn;
  }
}

const TEST_FILE_RE = /(\.(test|spec)\.[cm]?[jt]sx?$|^test_.*\.py$|_test\.(py|go|rs)$)/i;
const TEST_DECL_RE =
  /^\s*(?:(?:it|test|describe)(?:\.only|\.skip)?\(\s*["'`]([^"'`]+)["'`]|(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(|func\s+(Test[A-Za-z0-9_]+)\s*\(|#\[test\]\s*$)/;

export function isTestFilePath(filePath: string): boolean {
  const base = filePath.split(/[\\/]/).pop() ?? "";
  return TEST_FILE_RE.test(base);
}

/** Detect test name declared on `lineNumber` (including Rust `#[test]` followed by `fn ...` on next line). */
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

export function testGutter(
  getPath: () => string,
  onRunTest: (filePath: string, testName: string) => void
) {
  return gutter({
    class: "cm-test-gutter",
    markers(view) {
      const builder = new RangeSetBuilder<GutterMarker>();
      const p = getPath();
      if (!isTestFilePath(p)) return builder.finish();
      const doc = view.state.doc;
      let lastLine = 0;
      for (const { from, to } of view.visibleRanges) {
        const start = Math.max(lastLine + 1, doc.lineAt(from).number);
        const end = doc.lineAt(to).number;
        for (let i = start; i <= end; i++) {
          const line = doc.line(i);
          const name = detectTestAtLine(doc, i);
          if (name) builder.add(line.from, line.from, new TestPlayMarker(name));
        }
        lastLine = Math.max(lastLine, end);
      }
      return builder.finish();
    },
    domEventHandlers: {
      click(view, line) {
        const p = getPath();
        if (!isTestFilePath(p)) return false;
        const lineNum = view.state.doc.lineAt(line.from).number;
        const name = detectTestAtLine(view.state.doc, lineNum);
        if (!name) return false;
        onRunTest(p, name);
        return true;
      },
    },
  });
}
