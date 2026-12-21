// Fixed-width gutter Quick Fix lightbulb (zero horizontal text shift).
// Shown on the active cursor line when diagnostics exist on that line or LSP returns code actions.

import { forEachDiagnostic } from "@codemirror/lint";
import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, GutterMarker, ViewPlugin, gutter, type ViewUpdate } from "@codemirror/view";
import { tl } from "../i18n";
import { getState } from "../state/store";
import { lspDiagnosticsInRange, openCodeActions } from "./codeActions";

const setLspHasAction = StateEffect.define<{ line: number; has: boolean }>();

function lineHasDiag(state: EditorState, lineNum: number): boolean {
  const doc = state.doc;
  const line = doc.line(Math.min(Math.max(1, lineNum), doc.lines));
  let found = false;
  forEachDiagnostic(state, (_d, from, to) => {
    if (found) return;
    const df = doc.lineAt(Math.min(from, doc.length)).number;
    const dt = doc.lineAt(Math.min(Math.max(from, to), doc.length)).number;
    if (line.number >= df && line.number <= dt) found = true;
  });
  return found;
}

class LightbulbMarker extends GutterMarker {
  toDOM(view: EditorView) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cm-quickfix-lightbulb";
    btn.setAttribute("aria-label", tl("Aksi cepat"));
    btn.title = `${tl("Aksi cepat")} (Mod+.)`;
    btn.textContent = "💡";
    btn.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      void openCodeActions(view);
    };
    return btn;
  }
}

const bulbMarker = new LightbulbMarker();

interface BulbState {
  line: number;
  lspHas: boolean;
}

const bulbField = StateField.define<BulbState>({
  create: (state) => ({ line: state.doc.lineAt(state.selection.main.head).number, lspHas: false }),
  update(v, tr) {
    let line = v.line;
    let lspHas = v.lspHas;
    if (tr.selection || tr.docChanged) {
      const nextLine = tr.state.doc.lineAt(tr.state.selection.main.head).number;
      if (nextLine !== line || tr.docChanged) {
        line = nextLine;
        lspHas = false;
      }
    }
    for (const e of tr.effects) {
      if (e.is(setLspHasAction) && e.value.line === line) lspHas = e.value.has;
    }
    return line === v.line && lspHas === v.lspHas ? v : { line, lspHas };
  },
});

const bulbGutter = gutter({
  class: "cm-lightbulb-gutter",
  lineMarker(view, line) {
    if (getState().settings.quickFixLightbulb === false) return null;
    const b = view.state.field(bulbField, false);
    if (!b) return null;
    const lineNum = view.state.doc.lineAt(line.from).number;
    if (lineNum !== b.line) return null;
    if (b.lspHas || lineHasDiag(view.state, lineNum)) return bulbMarker;
    return null;
  },
  lineMarkerChange(update) {
    return (
      update.selectionSet ||
      update.docChanged ||
      update.transactions.some((t) => t.effects.length > 0)
    );
  },
});

const bulbPlugin = ViewPlugin.fromClass(
  class {
    timer = 0;
    seq = 0;
    destroyed = false;
    hadLsp = false;
    constructor(readonly view: EditorView) {
      this.hadLsp = !!LSPPlugin.get(view);
      this.scheduleCheck();
    }
    update(u: ViewUpdate) {
      const hasLsp = !!LSPPlugin.get(u.view);
      if (!this.hadLsp && hasLsp) {
        this.hadLsp = true;
        this.scheduleCheck();
        return;
      }
      if (u.selectionSet || u.docChanged) this.scheduleCheck();
    }
    scheduleCheck() {
      clearTimeout(this.timer);
      if (this.destroyed || getState().settings.quickFixLightbulb === false) return;
      this.timer = window.setTimeout(() => void this.checkLsp(), 250);
    }
    async checkLsp() {
      if (this.destroyed || getState().settings.quickFixLightbulb === false) return;
      const view = this.view;
      const plugin = LSPPlugin.get(view);
      const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
      if (!plugin || (caps && !caps.codeActionProvider)) return;
      const doc = view.state.doc;
      const head = view.state.selection.main.head;
      const line = doc.lineAt(head);
      const diagnostics = lspDiagnosticsInRange(view.state, line.from, line.to);
      const mySeq = ++this.seq;
      try {
        plugin.client.sync();
        const res = await plugin.client.request<unknown, unknown>("textDocument/codeAction", {
          textDocument: { uri: plugin.uri },
          range: { start: plugin.toPosition(line.from, doc), end: plugin.toPosition(line.to, doc) },
          context: { diagnostics, triggerKind: 2 },
        });
        if (this.destroyed || mySeq !== this.seq || view.state.doc !== doc) return;
        const has = Array.isArray(res) && res.length > 0;
        if (has) view.dispatch({ effects: setLspHasAction.of({ line: line.number, has: true }) });
      } catch {
        /* ignore */
      }
    }
    destroy() {
      this.destroyed = true;
      this.seq++;
      clearTimeout(this.timer);
    }
  }
);

const bulbTheme = EditorView.theme({
  ".cm-lightbulb-gutter": {
    width: "20px",
    textAlign: "center",
  },
  ".cm-quickfix-lightbulb": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "16px",
    height: "16px",
    padding: "0",
    fontSize: "11px",
    lineHeight: "1",
    borderRadius: "4px",
    border: "1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)",
    background: "color-mix(in srgb, var(--warning, #f59e0b) 16%, transparent)",
    cursor: "pointer",
    verticalAlign: "middle",
  },
  ".cm-quickfix-lightbulb:hover": {
    background: "color-mix(in srgb, var(--warning, #f59e0b) 30%, transparent)",
  },
});

export function quickFixLightbulbExtension(): Extension {
  return [bulbField, bulbGutter, bulbPlugin, bulbTheme];
}
