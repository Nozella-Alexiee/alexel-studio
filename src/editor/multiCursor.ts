// Full VS Code-style multi-cursor parity: configurable click modifier (Alt vs Ctrl/Cmd),
// Mod+D (next occurrence), Mod+Shift+L (all occurrences), Mod+Alt+Up/Down (cursor above/below),
// and Escape to collapse extra cursors back to the primary selection.

import { selectNextOccurrence } from "@codemirror/search";
import { EditorSelection, EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { getState } from "../state/store";
import { findWordOccurrences, wordRangeAt } from "./occurrences";

/** Select all occurrences of the active selection (or word under cursor). */
export function selectAllOccurrences(view: EditorView): boolean {
  const { state } = view;
  const doc = state.doc;
  const text = doc.toString();
  const main = state.selection.main;
  const ranges: ReturnType<typeof EditorSelection.range>[] = [];
  if (!main.empty) {
    const needle = doc.sliceString(main.from, main.to);
    if (!needle) return false;
    let idx = text.indexOf(needle);
    while (idx >= 0 && ranges.length < 500) {
      ranges.push(EditorSelection.range(idx, idx + needle.length));
      idx = text.indexOf(needle, idx + Math.max(1, needle.length));
    }
  } else {
    const cur = wordRangeAt(text, main.head);
    if (!cur) return false;
    for (const h of findWordOccurrences(text, main.head, 500)) {
      ranges.push(EditorSelection.range(h.from, h.to));
    }
  }
  if (!ranges.length) return false;
  let mainIdx = ranges.findIndex((r) => main.head >= r.from && main.head <= r.to);
  if (mainIdx < 0) mainIdx = 0;
  view.dispatch({
    selection: EditorSelection.create(ranges, mainIdx),
    scrollIntoView: true,
  });
  return true;
}

/** Add a cursor directly above or below every active selection cursor. */
export function addCursorVertical(view: EditorView, dir: -1 | 1): boolean {
  const { state } = view;
  const doc = state.doc;
  const nextRanges = [...state.selection.ranges];
  let added = false;
  for (const r of state.selection.ranges) {
    const line = doc.lineAt(r.head);
    const targetLineNum = line.number + dir;
    if (targetLineNum < 1 || targetLineNum > doc.lines) continue;
    const col = r.head - line.from;
    const targetLine = doc.line(targetLineNum);
    const pos = targetLine.from + Math.min(col, targetLine.length);
    if (!nextRanges.some((x) => x.from === pos && x.to === pos)) {
      nextRanges.push(EditorSelection.cursor(pos));
      added = true;
    }
  }
  if (!added) return false;
  view.dispatch({
    selection: EditorSelection.create(nextRanges, nextRanges.length - 1),
    scrollIntoView: true,
  });
  return true;
}

/** Collapse multiple cursors back to the primary selection. */
export function collapseMultiCursor(view: EditorView): boolean {
  if (view.state.selection.ranges.length <= 1) return false;
  view.dispatch({ selection: EditorSelection.single(view.state.selection.main.anchor, view.state.selection.main.head) });
  return true;
}

export function isMultiCursorClick(e: MouseEvent, modifier: "alt" | "ctrlCmd" = getState().settings.multiCursorModifier ?? "alt"): boolean {
  if (e.button !== 0) return false;
  return modifier === "ctrlCmd" ? (e.metaKey || e.ctrlKey) && !e.altKey : e.altKey && !(e.metaKey || e.ctrlKey);
}

export function multiCursorExtension(): Extension {
  return [
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((e) => isMultiCursorClick(e)),
    Prec.high(
      keymap.of([
        { key: "Mod-d", preventDefault: true, run: selectNextOccurrence },
        { key: "Mod-Shift-l", preventDefault: true, run: selectAllOccurrences },
        { key: "Mod-Alt-ArrowUp", preventDefault: true, run: (v) => addCursorVertical(v, -1) },
        { key: "Mod-Alt-ArrowDown", preventDefault: true, run: (v) => addCursorVertical(v, 1) },
      ])
    ),
    Prec.low(keymap.of([{ key: "Escape", run: collapseMultiCursor }])),
  ];
}
