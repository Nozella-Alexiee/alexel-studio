// Screen reader / accessibility mode: attaches a visually-hidden aria-live="polite" region
// that announces cursor line, diagnostics on the active line, selection length, and fold state.

import { forEachDiagnostic } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { getState } from "../state/store";

export const screenReaderExtension: Extension = ViewPlugin.fromClass(
  class {
    region: HTMLDivElement;
    lastMsg = "";
    lastLine = -1;
    lastSelLen = -1;
    timer = 0;

    constructor(readonly view: EditorView) {
      this.region = document.createElement("div");
      this.region.className = "sr-only";
      this.region.setAttribute("role", "status");
      this.region.setAttribute("aria-live", "polite");
      this.region.setAttribute("aria-atomic", "true");
      view.dom.appendChild(this.region);
    }

    update(u: ViewUpdate) {
      if (!getState().settings.screenReaderMode) {
        if (this.region.textContent) {
          this.region.textContent = "";
          this.lastMsg = "";
          this.lastLine = -1;
          this.lastSelLen = -1;
        }
        return;
      }
      if (!u.selectionSet && !u.docChanged) return;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.announce(), 160);
    }

    announce() {
      if (!getState().settings.screenReaderMode) return;
      const { state } = this.view;
      const main = state.selection.main;
      const line = state.doc.lineAt(main.head);
      const selLen = Math.abs(main.to - main.from);
      if (line.number === this.lastLine && selLen === this.lastSelLen) return;
      this.lastLine = line.number;
      this.lastSelLen = selLen;
      const diags: string[] = [];
      forEachDiagnostic(state, (d, from, to) => {
        const df = state.doc.lineAt(Math.min(from, state.doc.length)).number;
        const dt = state.doc.lineAt(Math.min(Math.max(from, to), state.doc.length)).number;
        if (line.number >= df && line.number <= dt) diags.push(`${d.severity}: ${d.message}`);
      });
      const parts = [`Line ${line.number}, column ${main.head - line.from + 1}`];
      if (selLen > 0) parts.push(`${selLen} selected`);
      if (diags.length) parts.push(diags.slice(0, 2).join("; "));
      const msg = parts.join(". ");
      if (msg !== this.lastMsg) {
        this.lastMsg = msg;
        this.region.textContent = msg;
      }
    }

    destroy() {
      clearTimeout(this.timer);
      this.region.remove();
    }
  }
);
