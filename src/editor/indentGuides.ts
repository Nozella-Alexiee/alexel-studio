// Garis bantu indentasi dengan sorotan scope aktif (seperti VS Code + Beyond):
// garis level scope tempat kursor berada disorot dengan warna aksen tipis.

import { RangeSetBuilder, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getIndentUnit } from "@codemirror/language";

/** Lebar indent (kolom) sebuah baris; null untuk baris kosong/spasi saja. Tab dihitung `tabSize`. */
export function indentColumns(line: string, tabSize: number): number | null {
  let col = 0;
  for (const ch of line) {
    if (ch === " ") col++;
    else if (ch === "\t") col += tabSize - (col % tabSize);
    else return col;
  }
  return null;
}

/** Level garis per baris [from..to] (1-based), memakai baris berisi terdekat untuk baris kosong. */
export function guideLevels(doc: Pick<Text, "lines" | "line">, from: number, to: number, unit: number, tabSize: number, scan = 200): number[] {
  const cols = (n: number) => indentColumns(doc.line(n).text, tabSize);
  const out: number[] = [];
  for (let n = from; n <= to; n++) {
    let c = cols(n);
    if (c === null) {
      let up: number | null = null;
      let down: number | null = null;
      for (let i = n - 1; i >= Math.max(1, n - scan) && up === null; i--) up = cols(i);
      for (let i = n + 1; i <= Math.min(doc.lines, n + scan) && down === null; i++) down = cols(i);
      c = Math.min(up ?? 0, down ?? 0);
    }
    out.push(Math.floor(c / Math.max(1, unit)));
  }
  return out;
}

/** Compute the active enclosing indent scope `[start, end]` and column level at `cursorLine`. */
export function activeIndentScope(
  doc: Pick<Text, "lines" | "line">,
  cursorLine: number,
  unit: number,
  tabSize: number,
  scan = 400
): { start: number; end: number; level: number } | null {
  const safeUnit = Math.max(1, unit);
  let baseCol = indentColumns(doc.line(Math.min(Math.max(1, cursorLine), doc.lines)).text, tabSize);
  if (baseCol === null) {
    for (let i = cursorLine - 1; i >= Math.max(1, cursorLine - 50) && baseCol === null; i--) baseCol = indentColumns(doc.line(i).text, tabSize);
  }
  const curLevel = Math.floor((baseCol ?? 0) / safeUnit);
  // If cursor is on a block opener line, check if next non-empty line is indented deeper.
  let level = curLevel;
  for (let i = cursorLine + 1; i <= Math.min(doc.lines, cursorLine + 3); i++) {
    const nc = indentColumns(doc.line(i).text, tabSize);
    if (nc !== null) {
      const nl = Math.floor(nc / safeUnit);
      if (nl > curLevel) level = nl;
      break;
    }
  }
  if (level <= 0) return null;
  let start = cursorLine;
  let end = cursorLine;
  for (let i = cursorLine - 1; i >= Math.max(1, cursorLine - scan); i--) {
    const c = indentColumns(doc.line(i).text, tabSize);
    if (c === null) {
      start = i;
      continue;
    }
    if (Math.floor(c / safeUnit) < level) break;
    start = i;
  }
  for (let i = cursorLine + 1; i <= Math.min(doc.lines, cursorLine + scan); i++) {
    const c = indentColumns(doc.line(i).text, tabSize);
    if (c === null) {
      end = i;
      continue;
    }
    if (Math.floor(c / safeUnit) < level) break;
    end = i;
  }
  return { start, end, level };
}

const cache = new Map<string, Decoration>();
function lineDeco(levels: number, unit: number, activeCol: number): Decoration {
  const key = `${levels}:${unit}:${activeCol}`;
  let d = cache.get(key);
  if (!d) {
    const imgs: string[] = [];
    const pos: string[] = [];
    for (let k = 0; k < levels; k++) {
      const color = k === activeCol ? "var(--indent-guide-active)" : "var(--indent-guide)";
      imgs.push(`linear-gradient(${color}, ${color})`);
      pos.push(`calc(6px + ${k * unit}ch) 0`);
    }
    d = Decoration.line({
      attributes: {
        style: `background-image:${imgs.join(",")};background-position:${pos.join(",")};background-size:1px 100%;background-repeat:no-repeat`,
      },
    });
    if (cache.size > 512) cache.clear();
    cache.set(key, d);
  }
  return d;
}

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const { state } = view;
  const tabSize = state.tabSize;
  const unitStr = getIndentUnit(state);
  const unit = typeof unitStr === "number" ? unitStr : tabSize;
  const cursorLine = state.doc.lineAt(state.selection.main.head).number;
  const scope = activeIndentScope(state.doc, cursorLine, unit, tabSize);
  for (const { from, to } of view.visibleRanges) {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    const levels = guideLevels(state.doc, first, last, unit, tabSize);
    for (let n = first; n <= last; n++) {
      const lv = Math.min(levels[n - first], 24);
      if (lv <= 0) continue;
      const activeCol = scope && n >= scope.start && n <= scope.end ? scope.level - 1 : -1;
      b.add(state.doc.line(n).from, state.doc.line(n).from, lineDeco(lv, unit, activeCol));
    }
  }
  return b.finish();
}

export const indentGuides: Extension = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet) this.decorations = build(u.view);
      }
    },
    { decorations: (p) => p.decorations }
  ),
  EditorView.theme({
    "&": {
      "--indent-guide": "color-mix(in srgb, var(--fg-subtle) 24%, transparent)",
      "--indent-guide-active": "color-mix(in srgb, var(--accent) 60%, var(--fg-subtle))",
    },
  }),
];
