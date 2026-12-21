// Aksi editor untuk menu & palette (seperti menu Edit/Seleksi/Pergi di VS Code).
// Semua bekerja pada editor grup yang sedang fokus.

import { addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, moveLineDown, moveLineUp, redo, selectAll, selectLine, selectParentSyntax, toggleComment, undo } from "@codemirror/commands";
import { foldAll, unfoldAll } from "@codemirror/language";
import { findReferences, formatDocument, jumpToDefinition, LSPPlugin, showSignatureHelp } from "@codemirror/lsp-client";
import { openSearchPanel, selectNextOccurrence } from "@codemirror/search";
import { EditorView, type Command } from "@codemirror/view";
import * as A from "./actions";
import * as docs from "../editor/documents";
import { uriToPath } from "../editor/lsp";
import * as hostFeatures from "../exthost/features";
import { call } from "../lib/ipc";
import { prettierParser, formatWithPrettier, projectPrettierOptions } from "../editor/prettierFormat";
import { openCodeActions, organizeImports as runOrganizeImports, workspaceEditToEdits } from "../editor/codeActions";
import { renamePreviewItems, renamePreviewTitle } from "../editor/renamePreview";
import { selectAllOccurrences } from "../editor/multiCursor";
import { openPeekDefinition } from "../editor/peekDefinition";
import { activeTab, getState, promptDialog, setState, toast } from "../state/store";
import { tl } from "../i18n";

const view = (): EditorView | null => docs.viewOf(getState().focusedGroup) ?? null;

/** Jalankan perintah CodeMirror di editor aktif. */
export function onEditor(cmd: Command): () => void {
  return () => {
    const v = view();
    if (!v) return;
    v.focus();
    cmd(v);
  };
}

const needLsp = (fn: (v: EditorView) => boolean | void, what: string) => () => {
  const v = view();
  if (!v) return;
  if (!LSPPlugin.get(v)) return toast(tl("{what} butuh server bahasa untuk berkas ini. Lihat Pengaturan → Server bahasa.", { what: tl(what) }));
  v.focus();
  fn(v);
};

/**
 * Potong/salin/tempel/urungkan: di editor memakai perintah CodeMirror, di kolom teks lain
 * memakai aksi bawaan Chromium (lewat main process).
 */
export function editAction(action: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll") {
  const v = view();
  // Seleksi/fokus di tampilan teks non-editor (Debug Console, Output, chat…): jangan pindah fokus ke editor.
  const active = document.activeElement as HTMLElement | null;
  const sel = window.getSelection();
  const selOutsideEditor = !!sel && !sel.isCollapsed && !!sel.anchorNode && !sel.anchorNode.parentElement?.closest(".cm-editor") && !sel.anchorNode.parentElement?.closest("input, textarea");
  if (action === "copy" && selOutsideEditor) return void call("edit_action", { action });
  const selectable = active?.closest?.<HTMLElement>(".selectable");
  if (action === "selectAll" && selectable) {
    const r = document.createRange();
    r.selectNodeContents(selectable);
    sel?.removeAllRanges();
    sel?.addRange(r);
    return;
  }
  const inEditor = !!v && (v.hasFocus || !(document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement));
  if (inEditor && v && (action === "undo" || action === "redo" || action === "selectAll")) {
    v.focus();
    (action === "undo" ? undo : action === "redo" ? redo : selectAll)(v);
    return;
  }
  if (inEditor && v) v.focus();
  void call("edit_action", { action });
}

export const find = onEditor(openSearchPanel);
export const foldAllCode = onEditor(foldAll);
export const unfoldAllCode = onEditor(unfoldAll);
export const signatureHelp = needLsp((v) => showSignatureHelp(v), "Tampilkan bantuan parameter");

/** Aksi cepat (quick fix / code action) di posisi kursor. */
export function quickFix() {
  const v = view();
  if (!v) return;
  v.focus();
  void openCodeActions(v);
}

/** Intip definisi simbol di panel bawah editor. */
export function peekDefinition() {
  const v = view();
  if (!v) return;
  v.focus();
  void openPeekDefinition(v);
}

/** Rapikan urutan impor lewat server bahasa. */
export function organizeImports() {
  const v = view();
  if (!v) return;
  v.focus();
  void runOrganizeImports(v);
}
export function replace() {
  const v = view();
  if (!v) return;
  openSearchPanel(v);
  requestAnimationFrame(() => (v.dom.querySelector(".cm-search input[name=replace]") as HTMLInputElement | null)?.focus());
}
export const comment = onEditor(toggleComment);
const lspFormat = needLsp((v) => formatDocument(v), "Rapikan dokumen");

/** Rapikan dokumen: Prettier untuk JS/TS/JSON/CSS/HTML/Markdown/YAML, selain itu lewat server bahasa. */
export function format() {
  const v = view();
  const tab = activeTab();
  if (v && tab?.kind === "text") {
    const path = tab.id;
    void (async () => {
      // Formatter yang didaftarkan ekstensi dipakai lebih dulu (pemakai memasangnya dengan sengaja).
      // Formatter ekstensi gagal/macet → tetap rapikan dengan bawaan.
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
  if (!v || !tab || tab.kind !== "text" || !prettierParser(tab.id)) return lspFormat();
  v.focus();
  void formatWithPrettierInView(v, tab.id);
}

async function formatWithPrettierInView(v: EditorView, path: string) {
  const s = getState();
  try {
    const before = v.state.doc.toString();
    const out = await formatWithPrettier(before, path, { tabWidth: s.settings.tabSize, useTabs: false }, await projectPrettierOptions(s.root));
    if (out == null || out === before) return;
    // Dokumen berubah selama Prettier bekerja: jangan menimpa ketikan baru.
    if (v.state.doc.toString() !== before) return toast(tl("Dokumen berubah saat dirapikan; coba lagi."));
    const head = Math.min(v.state.selection.main.head, out.length);
    v.dispatch({ changes: { from: 0, to: before.length, insert: out }, selection: { anchor: head }, userEvent: "format" });
  } catch (e) {
    toast(tl("Prettier: {error}", { error: (e instanceof Error ? e.message : String(e)).split("\n")[0] }), "error");
  }
}
/** Server bahasa dulu; bila tidak ada, provider dari ekstensi (extension host). */
const lspOrHost = (what: string, lsp: (v: EditorView) => boolean | void, host: (path: string, v: EditorView) => Promise<boolean>) => () => {
  const v = view();
  const tab = activeTab();
  if (!v) return;
  if (LSPPlugin.get(v)) {
    v.focus();
    lsp(v);
    return;
  }
  if (tab?.kind === "text") {
    v.focus();
    void host(tab.id, v)
      .catch(() => false)
      .then((done) => !done && toast(tl("{what} butuh server bahasa untuk berkas ini. Lihat Pengaturan → Server bahasa.", { what: tl(what) })));
    return;
  }
  toast(tl("{what} butuh server bahasa untuk berkas ini. Lihat Pengaturan → Server bahasa.", { what: tl(what) }));
};

export const definition = () => {
  const v = view();
  const tab = activeTab();
  if (!v) return;
  if (LSPPlugin.get(v)) {
    v.focus();
    jumpToDefinition(v);
    return;
  }
  const jumpLocal = () => {
    void import("../editor/localSymbols").then(({ findLocalDefinitions }) => {
      const defs = findLocalDefinitions(v.state.doc, v.state.selection.main.head);
      if (defs.length) {
        const d = defs[0];
        const clamped = Math.min(v.state.doc.lines, Math.max(1, d.line));
        const pos = v.state.doc.line(clamped).from + Math.max(0, d.col - 1);
        v.dispatch({
          selection: { anchor: Math.min(pos, v.state.doc.length) },
          effects: EditorView.scrollIntoView(Math.min(pos, v.state.doc.length), { y: "center" }),
        });
        v.focus();
      } else {
        toast(tl("{what} butuh server bahasa untuk berkas ini. Lihat Pengaturan → Server bahasa.", { what: tl("Ke definisi") }));
      }
    });
  };
  if (tab?.kind === "text") {
    v.focus();
    void hostFeatures
      .hostDefinition(tab.id, v)
      .catch(() => false)
      .then((done) => !done && jumpLocal());
    return;
  }
  jumpLocal();
};
export const references = lspOrHost("Cari referensi", (v) => findReferences(v), async (path, v) => {
  const list = await hostFeatures.hostReferences(path, v);
  if (list === null) return false;
  if (!list.length) return toast(tl("Tidak ada referensi."), "info"), true;
  const root = getState().root ?? "";
  const picked = await new Promise<number[] | null>((resolve) =>
    setState({ quickPick: { items: list.map((l) => ({ label: `${uriToPath(l.uri).replace(root + "/", "")}:${l.range.s.l + 1}`, description: "" })), canPickMany: false, placeHolder: tl("{n} referensi", { n: list.length }), resolve } })
  );
  if (picked?.length) await A.openFile(uriToPath(list[picked[0]].uri), { line: list[picked[0]].range.s.l + 1, col: list[picked[0]].range.s.c + 1 });
  return true;
});
/** Ganti nama simbol lewat LSP dengan pratinjau semua berkas sebelum diterapkan. */
async function lspRenameWithPreview(v: EditorView) {
  const plugin = LSPPlugin.get(v);
  if (!plugin) return;
  const word = v.state.wordAt(v.state.selection.main.head);
  if (!word) {
    toast(tl("Letakkan kursor di atas simbol untuk mengganti nama."));
    return;
  }
  const oldName = v.state.sliceDoc(word.from, word.to);
  const newName = await promptDialog(tl("Ganti nama simbol"), { defaultValue: oldName, okLabel: tl("Ganti nama") });
  if (!newName || newName === oldName) return;
  const doc = v.state.doc;
  try {
    plugin.client.sync();
    const res = await plugin.client.request<unknown, unknown>("textDocument/rename", {
      textDocument: { uri: plugin.uri },
      position: plugin.toPosition(word.from, doc),
      newName,
    });
    if (v.state.doc !== doc) {
      toast(tl("Dokumen berubah saat mengganti nama; coba lagi."));
      return;
    }
    if (!res) {
      toast(tl("Server bahasa tidak mengembalikan perubahan."));
      return;
    }
    const files = workspaceEditToEdits(res);
    if (!files.length) {
      toast(tl("Tidak ada perubahan untuk ganti nama."));
      return;
    }
    const { count, files: fileCount } = renamePreviewTitle(files);
    const items = renamePreviewItems(files, uriToPath);
    const picked = await new Promise<number[] | null>((resolve) =>
      setState({
        quickPick: {
          items,
          canPickMany: false,
          title: tl("Pratinjau ganti nama: {n} perubahan di {f} berkas", { n: count, f: fileCount }),
          placeHolder: tl("Pilih untuk menerapkan semua perubahan"),
          resolve,
        },
      })
    );
    if (!picked?.length) return;
    let ok = 0;
    let fail = 0;
    for (const f of files) {
      if (await docs.applyTextEdits(uriToPath(f.uri), f.edits)) ok++;
      else fail++;
    }
    if (fail) toast(tl("Ganti nama gagal di {n} berkas.", { n: fail }), "error");
    else toast(tl("Ganti nama diterapkan di {n} berkas.", { n: ok }), "success");
  } catch (e) {
    toast(tl("Ganti nama gagal: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
  }
}

const lspRename = (v: EditorView) => {
  const plugin = LSPPlugin.get(v);
  if (!plugin) return false;
  const caps = plugin.client.serverCapabilities as Record<string, unknown> | null;
  if (caps && !caps.renameProvider) {
    toast(tl("Server bahasa tidak mendukung ganti nama simbol."));
    return true;
  }
  if (!v.state.wordAt(v.state.selection.main.head)) {
    toast(tl("Letakkan kursor di atas simbol untuk mengganti nama."));
    return true;
  }
  void lspRenameWithPreview(v);
  return true;
};

export const rename = lspOrHost("Ganti nama simbol", lspRename, async (path, v) => {
  if (!hostFeatures.hostProviders("rename", path).length) return false;
  const word = v.state.wordAt(v.state.selection.main.head);
  const name = await promptDialog(tl("Ganti nama simbol"), { defaultValue: word ? v.state.sliceDoc(word.from, word.to) : "", okLabel: tl("Ganti nama") });
  if (!name) return true;
  const r = await hostFeatures.hostRename(path, v, name);
  if (r?.error) toast(r.error, "error");
  for (const f of r?.files ?? []) await docs.applyTextEdits(uriToPath(f.uri), f.edits);
  return true;
});

/** Titik masuk F2: pratinjau LSP bila ada server bahasa, kalau tidak alur biasa. */
export function startRename(v?: EditorView | null) {
  const target = v ?? view();
  if (!target) return;
  if (LSPPlugin.get(target)) {
    target.focus();
    lspRename(target);
    return;
  }
  rename();
}
export const lineDown = onEditor(copyLineDown);
export const lineUp = onEditor(copyLineUp);
export const moveDown = onEditor(moveLineDown);
export const moveUp = onEditor(moveLineUp);
export const cursorAbove = onEditor(addCursorAbove);
export const cursorBelow = onEditor(addCursorBelow);
export const nextOccurrence = onEditor(selectNextOccurrence);
export const allOccurrences = onEditor(selectAllOccurrences);
export const expandSelection = onEditor(selectParentSyntax);
export const selectCurrentLine = onEditor(selectLine);
