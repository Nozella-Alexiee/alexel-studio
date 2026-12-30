// Synchronizes open documents and active editor selections to the extension host.

import * as docs from "../editor/documents";
import { fileUri } from "../editor/lsp";
import { activeTab, getState, onProblemsFrom, useStore } from "../state/store";
import { hostNotify } from "./client";
import { vscodeLanguageId } from "./lang";

let off: (() => void)[] = [];
const versions = new Map<string, number>();
const bump = (path: string) => {
  const v = (versions.get(path) ?? 0) + 1;
  versions.set(path, v);
  return v;
};

function editorInfo(path: string, selections: docs.Selection0[]) {
  const s = getState().settings;
  return {
    uri: fileUri(path),
    selections,
    options: { tabSize: s.tabSize, insertSpaces: true },
  };
}

function open(doc: docs.Doc) {
  const text = docs.currentText(doc.path) ?? doc.saved.toString();
  hostNotify("doc/open", {
    uri: fileUri(doc.path),
    languageId: vscodeLanguageId(doc.path, doc.langId),
    version: bump(doc.path),
    text,
    eol: doc.eol === "crlf" ? 2 : 1,
  });
}

function activeEditor(attempt = 0) {
  const t = activeTab();
  if (!t || t.kind !== "text") return hostNotify("editor/active", null);
  const g = getState().focusedGroup;
  const v = docs.viewOf(g);
  if (v && docs.shownPath(g) === t.id) hostNotify("editor/active", editorInfo(t.id, docs.editorSelections(g)));
  else if (attempt < 8) setTimeout(() => activeEditor(attempt + 1), 80);
  else hostNotify("editor/active", null);
}

export function startSync() {
  stopSync();
  for (const d of docs.openDocs()) open(d);
  activeEditor();
  for (const [path, list] of Object.entries(getState().problems)) {
    hostNotify("diag/external", {
      source: "initial",
      uri: fileUri(path),
      items: list.map((p) => ({
        range: { s: { l: p.line - 1, c: p.col - 1 }, e: { l: p.line - 1, c: p.col } },
        message: p.message,
        severity: p.severity === "error" ? 0 : p.severity === "warning" ? 1 : 2,
        source: p.source,
      })),
    });
  }
  off.push(
    docs.onDocEvent((e) => {
      switch (e.type) {
        case "open":
          open(e.doc);
          break;
        case "change":
          hostNotify("doc/change", { uri: fileUri(e.path), version: bump(e.path), changes: e.changes });
          break;
        case "replace":
          hostNotify("doc/change", { uri: fileUri(e.path), version: bump(e.path), changes: [], text: e.text });
          break;
        case "selection":
          hostNotify("editor/selection", editorInfo(e.path, e.selections));
          break;
        case "save":
          hostNotify("doc/save", { uri: fileUri(e.path) });
          break;
        case "close":
          hostNotify("doc/close", { uri: fileUri(e.path) });
          versions.delete(e.path);
          break;
        case "rename": {
          hostNotify("doc/close", { uri: fileUri(e.from) });
          versions.delete(e.from);
          const d = docs.getDoc(e.to);
          if (d) open(d);
          break;
        }
      }
    })
  );
  off.push(
    onProblemsFrom((source, path, list) => {
      if (source.startsWith("host:")) return;
      hostNotify("diag/external", {
        source,
        uri: fileUri(path),
        items: list.map((p) => ({
          range: { s: { l: p.line - 1, c: p.col - 1 }, e: { l: p.line - 1, c: p.col } },
          message: p.message,
          severity: p.severity === "error" ? 0 : p.severity === "warning" ? 1 : 2,
          source: p.source,
        })),
      });
    })
  );
  let last = "";
  off.push(
    useStore.subscribe((s) => {
      const id = s.groups[s.focusedGroup]?.active ?? "";
      if (id === last) return;
      last = id;
      requestAnimationFrame(() => requestAnimationFrame(activeEditor));
    })
  );
}

export function stopSync() {
  off.forEach((f) => f());
  off = [];
}
