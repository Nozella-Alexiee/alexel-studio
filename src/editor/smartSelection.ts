// AST Smart Expand / Shrink Selection (Shift+Alt+ArrowRight / Shift+Alt+ArrowLeft)
// walking up/down the Lezer syntax tree with an undoable selection history stack.

import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { wordRangeAt } from "./occurrences";

const smartSelAnno = Annotation.define<boolean>();
const pushStack = StateEffect.define<{ from: number; to: number }[]>();

const stackField = StateField.define<{ from: number; to: number }[]>({
  create: () => [],
  update(stack, tr) {
    for (const e of tr.effects) if (e.is(pushStack)) return e.value;
    if (tr.docChanged || (tr.selection && !tr.annotation(smartSelAnno))) return [];
    return stack;
  },
});

/** Compute the next larger AST/word/line/document selection range strictly enclosing [from, to]. */
export function nextExpandedRange(state: EditorState, from: number, to: number): { from: number; to: number } | null {
  const doc = state.doc;
  if (from === 0 && to === doc.length) return null;

  // 1. Word under cursor if selection is collapsed.
  if (from === to) {
    const line = doc.lineAt(from);
    const word = wordRangeAt(line.text, from - line.from);
    if (word && (line.from + word.from < from || line.from + word.to > to)) {
      return { from: line.from + word.from, to: line.from + word.to };
    }
  }

  // 2. Walk up Lezer syntax tree ancestors.
  const tree = syntaxTree(state);
  if (tree.length > 0) {
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(from, 1);
    while (node) {
      if (node.from <= from && node.to >= to && (node.from < from || node.to > to)) {
        return { from: node.from, to: node.to };
      }
      node = node.parent;
    }
  }

  // 3. Fallback: line -> whole document.
  const lStart = doc.lineAt(from).from;
  const lEnd = doc.lineAt(to).to;
  if (lStart < from || lEnd > to) return { from: lStart, to: lEnd };
  return { from: 0, to: doc.length };
}

export function expandSelection(view: EditorView): boolean {
  const main = view.state.selection.main;
  const next = nextExpandedRange(view.state, main.from, main.to);
  if (!next) return false;
  const prevStack = view.state.field(stackField, false) ?? [];
  view.dispatch({
    selection: EditorSelection.range(next.from, next.to),
    effects: pushStack.of([...prevStack, { from: main.from, to: main.to }]),
    annotations: smartSelAnno.of(true),
    scrollIntoView: true,
  });
  return true;
}

export function shrinkSelection(view: EditorView): boolean {
  const stack = view.state.field(stackField, false) ?? [];
  if (!stack.length) return false;
  const prev = stack[stack.length - 1];
  view.dispatch({
    selection: EditorSelection.range(prev.from, prev.to),
    effects: pushStack.of(stack.slice(0, -1)),
    annotations: smartSelAnno.of(true),
    scrollIntoView: true,
  });
  return true;
}

export const smartSelectionExtension: Extension = [
  stackField,
  Prec.high(
    keymap.of([
      { key: "Shift-Alt-ArrowRight", preventDefault: true, run: expandSelection },
      { key: "Shift-Alt-ArrowLeft", preventDefault: true, run: shrinkSelection },
    ])
  ),
];
