// Zero-DOM vertical column rulers (e.g. 80, 120) drawn with CSS linear-gradient on .cm-content
// so they scroll horizontally in lockstep with code.

import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export function rulersExtension(columns: number[]): Extension {
  const cols = [...new Set(columns.map((n) => Math.round(n)).filter((n) => Number.isFinite(n) && n >= 20 && n <= 240))].sort((a, b) => a - b).slice(0, 8);
  if (!cols.length) return [];
  const imgs = cols.map(() => "linear-gradient(var(--ruler-color, color-mix(in srgb, var(--border-strong, var(--border)) 65%, transparent)), var(--ruler-color, color-mix(in srgb, var(--border-strong, var(--border)) 65%, transparent)))").join(",");
  const pos = cols.map((c) => `calc(6px + ${c}ch) 0`).join(",");
  return EditorView.theme({
    ".cm-content": {
      backgroundImage: imgs,
      backgroundPosition: pos,
      backgroundSize: "1px 100%",
      backgroundRepeat: "no-repeat",
    },
  });
}
