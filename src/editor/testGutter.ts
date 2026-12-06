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
    btn.style.cssText = "background:none;border:none;color:var(--ok,#22c55e);cursor:pointer;font-size:10px;padding:0 2px;";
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
      for (let i = 1; i <= doc.lines; i++) {
        const line = doc.line(i);
        const m = TEST_DECL_RE.exec(line.text);
        if (!m) continue;
        let name = m[1] || m[2] || m[3] || "";
        if (!name && i < doc.lines) {
          const next = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)/.exec(doc.line(i + 1).text);
          if (next) name = next[1];
        }
        if (name) builder.add(line.from, line.from, new TestPlayMarker(name));
      }
      return builder.finish();
    },
    domEventHandlers: {
      click(view, line) {
        const p = getPath();
        if (!isTestFilePath(p)) return false;
        const text = view.state.doc.lineAt(line.from).text;
        const m = TEST_DECL_RE.exec(text);
        if (!m) return false;
        const name = m[1] || m[2] || m[3] || "";
        if (!name) return false;
        onRunTest(p, name);
        return true;
      },
    },
  });
}
