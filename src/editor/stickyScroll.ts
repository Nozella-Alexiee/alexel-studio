// Sticky scroll (AST/Lezer-aware with indentation fallback):
// opening lines of enclosing scopes stay pinned at the top while scrolling.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Text } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { indentColumns } from "./indentGuides";

const MAX = 4;

const SCOPE_NODES = new Set([
  "FunctionDeclaration",
  "MethodDeclaration",
  "ClassDeclaration",
  "InterfaceDeclaration",
  "TypeAliasDeclaration",
  "ArrowFunction",
  "FunctionExpression",
  "IfStatement",
  "ForStatement",
  "WhileStatement",
  "SwitchStatement",
  "TryStatement",
  "RuleSet",
  "Element",
  "JSXElement",
  "Section",
  "ATXHeading",
  "FunctionDefinition",
  "ClassDefinition",
  "StructItem",
  "ImplItem",
  "FnItem",
  "ModItem",
  "EnumDeclaration",
]);

/** Nomor baris (1-based) pembuka blok berbasis indentasi (fallback untuk bahasa tanpa AST). */
export function stickyLines(doc: Pick<Text, "line" | "lines">, top: number, tabSize: number, scanLimit = 2000): number[] {
  if (top < 1 || top > doc.lines) return [];
  let level = Infinity;
  for (let n = top; n <= Math.min(doc.lines, top + 50); n++) {
    const c = indentColumns(doc.line(n).text, tabSize);
    if (c !== null) {
      level = c;
      break;
    }
  }
  const out: number[] = [];
  for (let n = top - 1; n >= Math.max(1, top - scanLimit) && level > 0; n--) {
    const text = doc.line(n).text;
    const c = indentColumns(text, tabSize);
    if (c === null || c >= level) continue;
    if (/^\s*[)\]}]/.test(text)) continue;
    out.unshift(n);
    level = c;
  }
  return out.slice(-MAX);
}

/** AST/Lezer-aware enclosing scope lines above `topLine`, falling back to `stickyLines`. */
export function astStickyLines(state: EditorState, topLine: number): number[] {
  const doc = state.doc;
  if (topLine < 2 || topLine > doc.lines) return [];
  const tree = syntaxTree(state);
  if (tree.length > 0) {
    const lineStart = doc.line(topLine).from;
    const lines: number[] = [];
    const seen = new Set<number>();
    let node = tree.resolveInner(lineStart, 1).parent;
    while (node) {
      if (SCOPE_NODES.has(node.name)) {
        const startLine = doc.lineAt(node.from).number;
        const endLine = doc.lineAt(Math.min(node.to, doc.length)).number;
        if (startLine < topLine && endLine >= topLine && !seen.has(startLine)) {
          const text = doc.line(startLine).text;
          if (text.trim() && !/^\s*[)\]}]/.test(text)) {
            seen.add(startLine);
            lines.unshift(startLine);
          }
        }
      }
      node = node.parent;
    }
    if (lines.length) return lines.slice(-MAX);
  }
  return stickyLines(doc, topLine, state.tabSize).filter((n) => n < topLine);
}

const sticky = ViewPlugin.fromClass(
  class {
    dom: HTMLDivElement;
    key = "";
    constructor(readonly view: EditorView) {
      this.dom = document.createElement("div");
      this.dom.className = "cm-sticky";
      this.dom.setAttribute("aria-hidden", "true");
      view.dom.appendChild(this.dom);
      this.onScroll = this.onScroll.bind(this);
      view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
      this.dom.style.display = "none";
      this.schedule();
    }
    onScroll() {
      this.schedule();
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.geometryChanged || u.viewportChanged) this.schedule();
    }
    schedule() {
      this.view.requestMeasure({
        key: this,
        read: (v) => {
          const rect = v.scrollDOM.getBoundingClientRect();
          const block = v.lineBlockAtHeight(rect.top - v.documentTop + 1);
          const topLine = v.state.doc.lineAt(block.from).number;
          const lines = astStickyLines(v.state, topLine);
          const gutter = v.dom.querySelector<HTMLElement>(".cm-gutters");
          const mm = v.dom.querySelector<HTMLElement>(".cm-alexel-minimap");
          const right = mm && !v.dom.classList.contains("cm-alexel-minimap-hidden") ? mm.offsetWidth || 72 : 0;
          return { lines, left: gutter?.offsetWidth ?? 0, right };
        },
        write: (m) => this.render(m.lines, m.left, m.right),
      });
    }
    render(lines: number[], left: number, right: number) {
      const v = this.view;
      const doc = v.state.doc;
      const valid = lines.filter((n) => n >= 1 && n <= doc.lines);
      const texts = valid.map((n) => doc.line(n).text.replace(/\t/g, " ".repeat(v.state.tabSize)));
      // Include header line texts so edits to a sticky header update immediately.
      const key = `${valid.join(",")}@${left}:${right}:${texts.join("\n")}`;
      if (key === this.key) return;
      this.key = key;
      this.dom.replaceChildren();
      this.dom.style.display = valid.length ? "" : "none";
      this.dom.style.left = `${left}px`;
      this.dom.style.right = `${right}px`;
      valid.forEach((n, idx) => {
        const row = document.createElement("div");
        row.className = "cm-sticky-line";
        row.textContent = texts[idx];
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          const clamped = Math.min(v.state.doc.lines, Math.max(1, n));
          const pos = v.state.doc.line(clamped).from;
          v.dispatch({
            selection: { anchor: pos },
            effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: this.dom.offsetHeight || valid.length * 20 }),
          });
          v.focus();
        });
        this.dom.appendChild(row);
      });
    }
    destroy() {
      this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
      this.dom.remove();
    }
  }
);

export const stickyScroll: Extension = [
  sticky,
  EditorView.theme({
    ".cm-sticky": {
      position: "absolute",
      top: 0,
      right: 0,
      zIndex: 5,
      background: "var(--ed-bg, var(--surface-1))",
      borderBottom: "1px solid var(--border)",
      boxShadow: "0 2px 6px rgba(0,0,0,.18)",
      fontFamily: "var(--font-mono)",
      pointerEvents: "auto",
    },
    ".cm-sticky-line": { padding: "0 2px 0 6px", whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis", cursor: "pointer", lineHeight: "inherit", color: "var(--fg)" },
    ".cm-sticky-line:hover": { background: "var(--surface-hover)" },
  }),
];
