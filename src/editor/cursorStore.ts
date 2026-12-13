// High-frequency editor cursor/selection micro-store.
// Kept outside Zustand `useStore` so typing and cursor moves never wake global store subscribers
// or trigger unrelated React component re-renders.

import { useSyncExternalStore } from "react";

export interface CursorState {
  line: number;
  col: number;
  sel: number;
}

let current: CursorState = { line: 1, col: 1, sel: 0 };
const listeners = new Set<() => void>();

export function getCursor(): CursorState {
  return current;
}

export function setCursor(next: CursorState): void {
  if (current.line === next.line && current.col === next.col && current.sel === next.sel) return;
  current = next;
  listeners.forEach((fn) => fn());
}

export function subscribeCursor(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useCursor(): CursorState {
  return useSyncExternalStore(subscribeCursor, getCursor, getCursor);
}

/** Subscribe to a derived primitive value from cursor state (e.g. line or selection flag). */
export function useCursorSelector<T>(select: (c: CursorState) => T): T {
  return useSyncExternalStore(subscribeCursor, () => select(current), () => select(current));
}
