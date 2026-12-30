// Offline strict-JSON syntax validation for Monaco (since built-in json.worker is disabled).
// Only validates `langId === "json"`; never flags comments or trailing commas in `jsonc`.

import type * as Monaco from "monaco-editor";
import { setProblemsFrom } from "../state/store";
import * as docs from "./documents";

const OWNER = "json-local";

/** Parse JSON and return a clamped 1-based error location, or null if valid / empty. */
export function jsonSyntaxError(text: string): { line: number; col: number; message: string } | null {
  if (!text.trim()) return null;
  try {
    JSON.parse(text);
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    let line = 1;
    let col = 1;

    const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
    if (lineColMatch) {
      line = Number(lineColMatch[1]) || 1;
      col = Number(lineColMatch[2]) || 1;
    } else {
      const posMatch = /position\s+(\d+)/i.exec(message);
      if (posMatch) {
        const pos = Math.max(0, Math.min(Number(posMatch[1]) || 0, text.length));
        const before = text.slice(0, pos).replace(/\r\n/g, "\n");
        const parts = before.split("\n");
        line = parts.length;
        col = parts[parts.length - 1].length + 1;
      }
    }

    line = Math.max(1, Math.min(line, lines.length));
    col = Math.max(1, Math.min(col, (lines[line - 1]?.length ?? 0) + 1));
    return { line, col, message };
  }
}

/** Attach debounced strict-JSON validation onto Monaco models and the Problems panel (idempotent). */
export function attachMonacoJsonLint(monacoApi: typeof Monaco): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelMonacoJsonLint) return;
  g.__alexelMonacoJsonLint = true;

  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const clearPath = (path: string) => {
    const t = timers.get(path);
    if (t !== undefined) {
      clearTimeout(t);
      timers.delete(path);
    }
    setProblemsFrom(OWNER, path, []);
    const model = docs.getDoc(path)?.model ?? monacoApi.editor?.getModel?.(monacoApi.Uri.file(path));
    if (model && !model.isDisposed()) {
      monacoApi.editor.setModelMarkers(model, OWNER, []);
    }
  };

  const validatePath = (path: string) => {
    const doc = docs.getDoc(path);
    if (!doc || doc.langId !== "json" || !doc.model || doc.model.isDisposed()) {
      clearPath(path);
      return;
    }
    const err = jsonSyntaxError(doc.model.getValue());
    if (!err) {
      monacoApi.editor.setModelMarkers(doc.model, OWNER, []);
      setProblemsFrom(OWNER, path, []);
      return;
    }
    const maxCol = doc.model.getLineMaxColumn(err.line);
    const startCol = Math.min(err.col, maxCol);
    const endCol = Math.min(startCol + 1, maxCol);
    monacoApi.editor.setModelMarkers(doc.model, OWNER, [
      {
        startLineNumber: err.line,
        startColumn: startCol,
        endLineNumber: err.line,
        endColumn: endCol,
        severity: monacoApi.MarkerSeverity.Error,
        message: err.message,
        source: "JSON",
      },
    ]);
    setProblemsFrom(OWNER, path, [
      { line: err.line, col: startCol, message: err.message, severity: "error", source: "JSON" },
    ]);
  };

  const schedule = (path: string) => {
    const prev = timers.get(path);
    if (prev !== undefined) clearTimeout(prev);
    timers.set(
      path,
      setTimeout(() => {
        timers.delete(path);
        validatePath(path);
      }, 250)
    );
  };

  docs.onDocEvent((ev) => {
    if (ev.type === "open") schedule(ev.doc.path);
    else if (ev.type === "change" || ev.type === "replace") schedule(ev.path);
    else if (ev.type === "close") clearPath(ev.path);
    else if (ev.type === "rename") {
      clearPath(ev.from);
      schedule(ev.to);
    }
  });
}
