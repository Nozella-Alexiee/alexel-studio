// Inlay hints dari server bahasa (`textDocument/inlayHint`): tipe variabel dan nama parameter
// yang tampil samar di dalam teks. Bisa dimatikan lewat Pengaturan → Editor → Inlay hints.

import { LSPPlugin } from "@codemirror/lsp-client";
import { MapMode, StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getState } from "../state/store";
import { lspPositionToOffset } from "./occurrences";

export interface InlayHintItem {
  pos: number;
  label: string;
  left: boolean;
  right: boolean;
  kind?: number;
}

/** Normalisasi hasil `textDocument/inlayHint` menjadi item siap render, urut posisi. */
export function normalizeInlayHints(result: unknown, doc: Text): InlayHintItem[] {
  if (!Array.isArray(result)) return [];
  const out: InlayHintItem[] = [];
  const seen = new Set<string>();
  for (const raw of result) {
    if (!raw || typeof raw !== "object") continue;
    const h = raw as Record<string, unknown>;
    const posRaw = h.position as { line?: unknown; character?: unknown } | undefined;
    if (!posRaw || typeof posRaw.line !== "number" || typeof posRaw.character !== "number") continue;
    let label = "";
    if (typeof h.label === "string") label = h.label;
    else if (Array.isArray(h.label)) {
      label = h.label
        .map((p) => (p && typeof p === "object" && typeof (p as { value?: unknown }).value === "string" ? ((p as { value: string }).value) : ""))
        .join("");
    }
    if (!label.trim()) continue;
    const pos = lspPositionToOffset(doc, { line: posRaw.line, character: posRaw.character });
    const key = `${pos}|${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      pos,
      label,
      left: h.paddingLeft === true,
      right: h.paddingRight === true,
      kind: typeof h.kind === "number" ? h.kind : undefined,
    });
    if (out.length >= 2000) break;
  }
  return out.sort((a, b) => a.pos - b.pos);
}

class HintWidget extends WidgetType {
  constructor(readonly h: InlayHintItem) {
    super();
  }
  eq(o: HintWidget) {
    return o.h.label === this.h.label && o.h.pos === this.h.pos && o.h.left === this.h.left && o.h.right === this.h.right;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lsp-inlay-hint";
    s.textContent = `${this.h.left ? " " : ""}${this.h.label}${this.h.right ? " " : ""}`;
    return s;
  }
}

const setHints = StateEffect.define<InlayHintItem[]>();
/** Effect to clear cached inlay hints (used when toggling inlay hints off globally). */
export const clearInlayHintsEffect = () => setHints.of([]);

const hintsField = StateField.define<InlayHintItem[]>({
  create: () => [],
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setHints)) return e.value;
    if (tr.docChanged && v.length) {
      const maxLen = tr.state.doc.length;
      const seen = new Set<string>();
      const mapped: InlayHintItem[] = [];
      for (const h of v) {
        const nextPos = tr.changes.mapPos(h.pos, 1, MapMode.TrackDel);
        if (nextPos === null) continue;
        const pos = Math.min(Math.max(0, nextPos), maxLen);
        const key = `${pos}|${h.label}`;
        if (seen.has(key)) continue;
        seen.add(key);
        mapped.push(pos === h.pos ? h : { ...h, pos });
      }
      return mapped;
    }
    return v;
  },
});

const hintsDeco = EditorView.decorations.from(hintsField, (hints): DecorationSet => {
  if (!hints.length) return Decoration.none;
  return Decoration.set(
    hints.map((h) => Decoration.widget({ widget: new HintWidget(h), side: 1 }).range(h.pos)),
    true
  );
});

const inlayHintsPlugin = ViewPlugin.fromClass(
  class {
    timer = 0;
    seq = 0;
    destroyed = false;
    wasEnabled = getState().settings.inlayHints !== false;
    hadLsp = false;
    fetchedRange: { fromLine: number; toLine: number } | null = null;
    constructor(readonly view: EditorView) {
      this.hadLsp = !!LSPPlugin.get(view);
      if (this.wasEnabled) this.schedule(220);
    }
    update(u: ViewUpdate) {
      const enabled = getState().settings.inlayHints !== false;
      if (!enabled) {
        this.seq++;
        this.fetchedRange = null;
        clearTimeout(this.timer);
        if (this.wasEnabled) {
          this.wasEnabled = false;
          window.setTimeout(() => {
            if (this.destroyed || getState().settings.inlayHints !== false) return;
            if (this.view.state.field(hintsField, false)?.length) this.view.dispatch({ effects: setHints.of([]) });
          }, 0);
        }
        return;
      }
      if (!this.wasEnabled) {
        this.wasEnabled = true;
        this.fetchedRange = null;
        this.schedule(100);
        return;
      }
      const hasLsp = !!LSPPlugin.get(u.view);
      if (!this.hadLsp && hasLsp) {
        this.hadLsp = true;
        this.fetchedRange = null;
        this.schedule(80);
        return;
      }
      if (u.docChanged) {
        this.fetchedRange = null;
        this.schedule(500);
      } else if (u.viewportChanged) {
        const vp = u.view.viewport;
        const fromLine = u.view.state.doc.lineAt(vp.from).number;
        const toLine = u.view.state.doc.lineAt(vp.to).number;
        if (!this.fetchedRange || fromLine < this.fetchedRange.fromLine || toLine > this.fetchedRange.toLine) {
          this.schedule(200);
        }
      }
    }
    schedule(ms: number) {
      clearTimeout(this.timer);
      if (this.destroyed) return;
      this.timer = window.setTimeout(() => void this.fetch(), ms);
    }
    async fetch() {
      if (this.destroyed || getState().settings.inlayHints === false) return;
      const view = this.view;
      const plugin = LSPPlugin.get(view);
      const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
      if (!plugin || (caps && !caps.inlayHintProvider)) {
        if (view.state.field(hintsField, false)?.length) view.dispatch({ effects: setHints.of([]) });
        return;
      }
      const doc = view.state.doc;
      const vp = view.viewport;
      const vpStart = doc.lineAt(Math.max(0, vp.from)).number;
      const vpEnd = doc.lineAt(Math.min(doc.length, vp.to)).number;
      const fromLine = Math.max(1, vpStart - 50);
      const toLine = Math.min(doc.lines, vpEnd + 50);
      const rangeFrom = doc.line(fromLine).from;
      const rangeTo = doc.line(toLine).to;
      const mySeq = ++this.seq;
      try {
        plugin.client.sync();
        const res = await plugin.client.request<unknown, unknown>("textDocument/inlayHint", {
          textDocument: { uri: plugin.uri },
          range: { start: plugin.toPosition(rangeFrom, doc), end: plugin.toPosition(rangeTo, doc) },
        });
        if (this.destroyed || mySeq !== this.seq || view.state.doc !== doc || getState().settings.inlayHints === false) return;
        this.fetchedRange = { fromLine, toLine };
        view.dispatch({ effects: setHints.of(normalizeInlayHints(res, doc)) });
      } catch {
        /* server tidak mendukung inlay hints */
      }
    }
    destroy() {
      this.destroyed = true;
      this.seq++;
      clearTimeout(this.timer);
    }
  }
);

const inlayHintsTheme = EditorView.theme({
  ".cm-lsp-inlay-hint": {
    fontSize: "0.86em",
    color: "var(--fg-subtle)",
    background: "color-mix(in srgb, var(--fg-subtle) 12%, transparent)",
    borderRadius: "3px",
    padding: "0 3px",
    margin: "0 1px",
    whiteSpace: "pre",
    userSelect: "none",
  },
});

/** Ekstensi inlay hints LSP untuk satu dokumen. */
export function lspInlayHints(): Extension {
  return [hintsField, hintsDeco, inlayHintsPlugin, inlayHintsTheme];
}
