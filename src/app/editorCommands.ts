// Editor actions for menus, keyboard shortcuts, and command palette targeting the focused Monaco editor.

import * as A from "./actions";
import * as docs from "../editor/documents";
import { uriToPath } from "../editor/lsp";
import { prettierParser, formatWithPrettier, projectPrettierOptions } from "../editor/prettierFormat";
import * as hostFeatures from "../exthost/features";
import { tl } from "../i18n";
import { call } from "../lib/ipc";
import { activeTab, getState, promptDialog, setState, toast } from "../state/store";

const view = (): docs.EditorInstance | null => docs.viewOf(getState().focusedGroup) ?? null;

function runMonacoAction(actionId: string): () => void {
  return () => {
    const v = view();
    if (!v) return;
    v.focus();
    const action = v.getAction(actionId);
    if (action) void action.run();
    else v.trigger("alexel", actionId, {});
  };
}

/**
 * Cut/copy/paste/undo/redo/selectAll: dispatches directly on Monaco when focused,
 * or delegates to Chromium native edit actions for inputs/textareas/text selections.
 */
export function editAction(action: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll") {
  const v = view();
  const active = document.activeElement as HTMLElement | null;
  const sel = window.getSelection();
  const selOutsideEditor =
    !!sel &&
    !sel.isCollapsed &&
    !!sel.anchorNode &&
    !sel.anchorNode.parentElement?.closest(".monaco-editor, .cm-editor") &&
    !sel.anchorNode.parentElement?.closest("input, textarea");
  if (action === "copy" && selOutsideEditor) return void call("edit_action", { action });
  const selectable = active?.closest?.<HTMLElement>(".selectable");
  if (action === "selectAll" && selectable) {
    const r = document.createRange();
    r.selectNodeContents(selectable);
    sel?.removeAllRanges();
    sel?.addRange(r);
    return;
  }
  const inEditor =
    !!v &&
    (v.hasTextFocus() ||
      (!active?.closest?.(".monaco-editor") &&
        !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active?.isContentEditable)));
  if (inEditor && v && (action === "undo" || action === "redo" || action === "selectAll")) {
    v.focus();
    if (action === "undo") v.trigger("alexel", "undo", {});
    else if (action === "redo") v.trigger("alexel", "redo", {});
    else v.trigger("alexel", "editor.action.selectAll", {});
    return;
  }
  if (inEditor && v) v.focus();
  void call("edit_action", { action });
}

export const find = runMonacoAction("actions.find");
export const replace = runMonacoAction("editor.action.startFindReplaceAction");
export const foldAllCode = runMonacoAction("editor.foldAll");
export const unfoldAllCode = runMonacoAction("editor.unfoldAll");
export const signatureHelp = runMonacoAction("editor.action.triggerParameterHints");
export const quickFix = runMonacoAction("editor.action.quickFix");
export const peekDefinition = runMonacoAction("editor.action.peekDefinition");
export const organizeImports = runMonacoAction("editor.action.organizeImports");
export const comment = runMonacoAction("editor.action.commentLine");
export const lineDown = runMonacoAction("editor.action.copyLinesDownAction");
export const lineUp = runMonacoAction("editor.action.copyLinesUpAction");
export const moveDown = runMonacoAction("editor.action.moveLinesDownAction");
export const moveUp = runMonacoAction("editor.action.moveLinesUpAction");
export const cursorAbove = runMonacoAction("editor.action.insertCursorAbove");
export const cursorBelow = runMonacoAction("editor.action.insertCursorBelow");
export const nextOccurrence = runMonacoAction("editor.action.addSelectionToNextFindMatch");
export const allOccurrences = runMonacoAction("editor.action.selectHighlights");
export const expandSelection = runMonacoAction("editor.action.smartSelect.expand");
export const shrinkSelection = runMonacoAction("editor.action.smartSelect.shrink");

export function selectCurrentLine() {
  const v = view();
  const model = v?.getModel();
  const pos = v?.getPosition();
  if (!v || !model || !pos) return;
  const ln = pos.lineNumber;
  v.setSelection({
    startLineNumber: ln,
    startColumn: 1,
    endLineNumber: ln,
    endColumn: model.getLineMaxColumn(ln),
  });
  v.focus();
}

/** Format active document: extension formatter first, then Prettier, then Monaco LSP formatter. */
export function format() {
  const v = view();
  const tab = activeTab();
  if (v && tab?.kind === "text") {
    const path = tab.id;
    void (async () => {
      if (hostFeatures.hostProviders("formatting", path).length && (await hostFeatures.hostFormat(path, v, getState().settings.tabSize).catch(() => false))) return;
      formatBuiltin();
    })();
    return;
  }
  formatBuiltin();
}

function formatBuiltin() {
  const v = view();
  const tab = activeTab();
  if (!v || !tab || tab.kind !== "text") return;
  if (!prettierParser(tab.id)) {
    runMonacoAction("editor.action.formatDocument")();
    return;
  }
  v.focus();
  void formatWithPrettierInView(v, tab.id);
}

async function formatWithPrettierInView(v: docs.EditorInstance, path: string) {
  const model = v.getModel();
  if (!model) return;
  const s = getState();
  try {
    const before = model.getValue();
    const out = await formatWithPrettier(before, path, { tabWidth: s.settings.tabSize, useTabs: false }, await projectPrettierOptions(s.root));
    if (out == null || out === before || model.isDisposed()) return;
    if (model.getValue() !== before) {
      toast(tl("Dokumen berubah saat dirapikan; coba lagi."));
      return;
    }
    const pos = v.getPosition();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: out }], () => null);
    if (pos) {
      const ln = Math.min(pos.lineNumber, model.getLineCount());
      v.setPosition({ lineNumber: ln, column: Math.min(pos.column, model.getLineMaxColumn(ln)) });
    }
  } catch (e) {
    toast(tl("Prettier: {error}", { error: (e instanceof Error ? e.message : String(e)).split("\n")[0] }), "error");
  }
}

export const definition = () => {
  const v = view();
  const tab = activeTab();
  if (!v) return;
  const group = getState().focusedGroup;
  const jumpLocal = () => {
    const model = v.getModel();
    if (!model) return;
    const text = model.getValue();
    const offset = docs.cursorOffset(group);
    void import("../editor/localSymbols").then(({ findLocalDefinitions }) => {
      const defs = findLocalDefinitions(text, offset);
      if (defs.length) {
        const d = defs[0];
        docs.revealPosition(group, d.line, d.col);
      } else {
        toast(tl("{what} butuh server bahasa untuk berkas ini. Lihat Pengaturan → Server bahasa.", { what: tl("Ke definisi") }));
      }
    });
  };
  if (tab?.kind === "text" && hostFeatures.hostProviders("definition", tab.id).length) {
    v.focus();
    void hostFeatures
      .hostDefinition(tab.id, v)
      .catch(() => false)
      .then((done) => !done && jumpLocal());
    return;
  }
  if (tab?.kind === "text" && docs.getDoc(tab.id)?.lsp) {
    v.focus();
    const act = v.getAction("editor.action.revealDefinition");
    if (act) {
      void act.run();
      return;
    }
  }
  jumpLocal();
};

export const references = () => {
  const v = view();
  const tab = activeTab();
  if (!v) return;
  if (tab?.kind === "text" && hostFeatures.hostProviders("references", tab.id).length) {
    v.focus();
    void hostFeatures
      .hostReferences(tab.id, v)
      .catch(() => null)
      .then(async (list) => {
        if (!list) return;
        if (!list.length) return toast(tl("Tidak ada referensi."), "info");
        const root = getState().root ?? "";
        const picked = await new Promise<number[] | null>((resolve) =>
          setState({
            quickPick: {
              items: list.map((l) => ({ label: `${uriToPath(l.uri).replace(root + "/", "")}:${l.range.s.l + 1}`, description: "" })),
              canPickMany: false,
              placeHolder: tl("{n} referensi", { n: list.length }),
              resolve,
            },
          })
        );
        if (picked?.length) await A.openFile(uriToPath(list[picked[0]].uri), { line: list[picked[0]].range.s.l + 1, col: list[picked[0]].range.s.c + 1 });
      });
    return;
  }
  runMonacoAction("editor.action.goToReferences")();
};

export const rename = () => {
  const v = view();
  const tab = activeTab();
  if (!v) return;
  if (tab?.kind === "text" && hostFeatures.hostProviders("rename", tab.id).length) {
    const word = docs.symbolAtCursor(getState().focusedGroup);
    void promptDialog(tl("Ganti nama simbol"), { defaultValue: word, okLabel: tl("Ganti nama") }).then(async (name) => {
      if (!name) return;
      const r = await hostFeatures.hostRename(tab.id, v, name);
      if (r?.error) toast(r.error, "error");
      for (const f of r?.files ?? []) await docs.applyTextEdits(uriToPath(f.uri), f.edits);
    });
    return;
  }
  runMonacoAction("editor.action.rename")();
};

export function startRename(v?: docs.EditorInstance | null) {
  const target = v ?? view();
  if (!target) return;
  target.focus();
  rename();
}
