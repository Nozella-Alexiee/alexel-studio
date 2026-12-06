// Manajemen dokumen terbuka. Tiap berkas punya satu "Doc" dengan EditorState per
// grup editor (kiri/kanan). Pindah tab = view.setState(), jadi undo, kursor, fold,
// dan scroll tetap utuh. Edit di satu grup disinkronkan ke grup lain.

import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import { forceLinting, lintGutter, lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState, Prec, Text, type Extension, type StateEffect, Transaction } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type ViewUpdate,
} from "@codemirror/view";
import * as A from "../app/actions";
import { agentOnceCall } from "../claude/agentIpc";
import { activeSessionTab, agentNow, effectiveCwd, ensureConsent, useAgentSessions } from "../claude/claude";
import { afterFirstPaint, isFirstPaintDone } from "../lib/idle";
import { api, errMsg } from "../lib/ipc";
import { basename, isInside } from "../lib/paths";
import { clearProblemsOf, getState, isSaver, setProblemsFrom, setState, toast, useStore, type Problem, type Settings } from "../state/store";
import { ghostCompleteExtension } from "./ghostComplete";
import { blameExtension, refreshBlame } from "./blame";
import { bracketColors } from "./bracketColors";
import { colorSwatches } from "./colorPicker";
import { emmetExtension } from "./emmet";
import { indentGuides } from "./indentGuides";
import { stickyScroll } from "./stickyScroll";
import { hunkMenu } from "./gitHunks";
import { gitGutter, refreshGitGutter } from "./gitGutter";
import { testGutter } from "./testGutter";
import { languageFor } from "./languages";
import { closeLspDocument, lspFor, setDocOpenChecker } from "./lsp";
import { inlineClaude } from "./inlineClaude";
import { mergeConflictExtension } from "./mergeConflict";
import { detectIndent, minimalChange, stripFences } from "../lib/text";
import { nozelLinter } from "./lint";
import { hostFeatures } from "../exthost/features";
import { minimap } from "./minimap";
import { snippetExtension } from "./snippets";
import { nozelEditorTheme } from "./theme";
import { debugExtension } from "../debug/editor";
import { dbg, setDbg } from "../debug/state";
import { tl } from "../i18n";
import { fixAction } from "./fixWithAi";

const syncAnno = Annotation.define<boolean>();

/** Peristiwa dokumen untuk jembatan extension host (src/exthost/sync.ts). */
export type DocEvent =
  | { type: "open"; doc: Doc }
  | { type: "change"; path: string; update: ViewUpdate }
  | { type: "replace"; path: string; text: string }
  | { type: "selection"; path: string; state: EditorState }
  | { type: "save"; path: string }
  | { type: "close"; path: string }
  | { type: "rename"; from: string; to: string };
const docListeners = new Set<(e: DocEvent) => void>();
export function onDocEvent(cb: (e: DocEvent) => void) {
  docListeners.add(cb);
  return () => docListeners.delete(cb);
}
const emitDoc = (e: DocEvent) => {
  for (const l of docListeners) {
    try {
      l(e);
    } catch (err) {
      console.warn("doc listener", err);
    }
  }
};

export interface Doc {
  path: string;
  saved: Text;
  mtime: number;
  eol: "lf" | "crlf";
  /** Nama berkas contoh untuk bahasa yang dipilih manual (mis. "x.py"); null = dari nama berkas. */
  langFile?: string | null;
  langId: string;
  langName: string;
  language: Extension | null;
  states: (EditorState | null)[];
  scroll: number[];
  head: string | null | undefined;
  /** Ekstensi language server (kalau ada server untuk bahasa ini). */
  lsp: Extension | null;
  /** Grup editor yang memegang koneksi LSP (satu view per berkas). */
  lspGroup: number;
  lspName?: string;
  /** Indentasi yang terdeteksi dari isi berkas ("\t" atau sejumlah spasi); null = ikut Pengaturan. */
  indent: string | null;
}

const docs = new Map<string, Doc>();
const views: (EditorView | null)[] = [null, null];
/** Path yang sedang ditampilkan tiap view. */
const shown: (string | null)[] = [null, null];
const langComp = new Compartment();
const settingsComp = new Compartment();
const lintComp = new Compartment();
const lspComp = new Compartment();
/** Tinjauan perubahan agen (diff per bagian) per berkas; diisi src/editor/agentReview.ts. */
const reviewComp = new Compartment();
const reviewExts = new Map<string, Extension>();
/** Ekstensi tambahan per berkas (mis. autocomplete skema database untuk .sql). */
const auxComp = new Compartment();
const auxExts = new Map<string, Extension>();
/**
 * Ekstensi yang menangkap path (atau bahasa) berkas saat dibuat. Dibungkus compartment supaya
 * bisa dibangun ulang saat berkas di-rename/dipindah tanpa kehilangan isi, seleksi, dan undo.
 */
const debugComp = new Compartment();
const editAidComp = new Compartment();
const hostComp = new Compartment();
const blameComp = new Compartment();
/** Pemanggilan openDocument yang masih berjalan per path (supaya tidak terbentuk dua Doc). */
const opening = new Map<string, Promise<Doc>>();

export const getDoc = (path: string) => docs.get(path);
export const openDocs = () => [...docs.values()];
export const viewOf = (group: number) => views[group];

function settingsExt(s: Settings, saver: boolean): Extension {
  const ext: Extension[] = [
    EditorState.tabSize.of(s.tabSize),
    indentUnit.of(" ".repeat(s.tabSize)),
    EditorView.theme({ "&": { fontSize: `${s.fontSize}px` } }),
    EditorView.darkTheme.of(document.documentElement.dataset.scheme !== "light"),
  ];
  if (s.wordWrap) ext.push(EditorView.lineWrapping);
  if (s.minimap && !saver) ext.push(minimap);
  if (s.indentGuides) ext.push(indentGuides);
  if (s.bracketColors) ext.push(bracketColors);
  if (s.colorSwatches) ext.push(colorSwatches);
  if (s.stickyScroll) ext.push(stickyScroll);
  return ext;
}

function currentSettingsExt() {
  const st = getState();
  return settingsExt(st.settings, isSaver(st));
}

function setProblems(path: string, list: Problem[]) {
  setProblemsFrom("lint", path, list);
}

function baseExtensions(doc: Doc, group: number): Extension {
  const saver = isSaver();
  return [
    inlineClaude(),
    ghostCompleteExtension({
      isEnabled: () => getState().settings.ghostComplete !== false && !isSaver(),
      getContext: () => {
        const probs = getState().problems[doc.path] ?? [];
        return {
          filePath: doc.path,
          language: doc.langId,
          diagnostics: probs.slice(0, 6).map((p) => `L${p.line}: [${p.severity}] ${p.message}`),
        };
      },
      requestCompletion: async (req) => {
        try {
          const r = await api.agentComplete(req);
          if (!r || r.cancelled) return null;
          return r.text ?? r.completion ?? null;
        } catch {
          return null;
        }
      },
      cancelCompletion: (requestId) => {
        void api.agentCompleteCancel(requestId).catch(() => {});
      },
    }),
    mergeConflictExtension({
      filePath: () => doc.path,
      onResolveWithAi: async ({ block, filePath, documentText }) => {
        if (!(await ensureConsent())) return null;
        const activeAgent = agentNow();
        const s = getState();
        const cwd = effectiveCwd() || s.root || "";
        const byokId = activeSessionTab()?.byokProfileId ?? useAgentSessions.getState().byokProfileId;
        const cfg =
          activeAgent === "claude"
            ? { model: s.settings.claudeInlineModel }
            : activeAgent === "acp"
              ? { command: s.settings.acpCommand }
              : activeAgent === "byok" && byokId
                ? { profileId: byokId }
                : undefined;
        const snippet = documentText.slice(Math.max(0, block.from - 1200), Math.min(documentText.length, block.to + 1200));
        const prompt = [
          `Resolve the Git merge conflict in ${filePath || "(untitled)"}.`,
          "Return ONLY the final resolved code to replace the conflict block — no explanation, no ``` fences, and no conflict markers (<<<<<<<, =======, >>>>>>>).",
          `### Current (${block.currentLabel || "HEAD"})\n${block.currentText}`,
          ...(block.baseText !== null ? [`### Base\n${block.baseText}`] : []),
          `### Incoming (${block.incomingLabel || "incoming"})\n${block.incomingText}`,
          `### Surrounding Context\n${snippet}`,
        ].join("\n\n");
        const runId = `conflict-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const raw = await agentOnceCall(activeAgent, runId, cwd, prompt, cfg);
        return stripFences(raw);
      },
    }),
    debugComp.of(debugExtension(doc.path)),
    ...(doc.indent ? [Prec.highest(indentUnit.of(doc.indent))] : []),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter({ openText: "▾", closedText: "▸" }),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ maxRenderedOptions: 40, icons: true }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    nozelEditorTheme,
    editAidComp.of(editAidExtensions(doc)),
    lintGutter(),
    hostComp.of(hostFeatures(doc)),
    lintComp.of(doc.lsp ? [] : lezerLinter(doc, saver)),
    lspComp.of(doc.lsp && group === doc.lspGroup ? doc.lsp : []),
    gitGutter(() => doc.head, (view, line, ev) => (typeof doc.head === "string" ? hunkMenu(view, doc.path, doc.head, line, ev) : false)),
    testGutter(() => doc.path, (filePath, testName) => {
      const root = getState().root;
      if (!root) return;
      void import("../lib/ipc").then(({ api, errMsg }) =>
        api.testRun(root, { filePath, testName }).then((res) => {
          toast(`${testName}: ${res.passed} lulus, ${res.failed} gagal`, res.failed ? "error" : "success");
        }).catch((e) => toast(errMsg(e), "error"))
      );
    }),
    blameComp.of(blameExtension(doc.path)),
    langComp.of(doc.language ?? []),
    reviewComp.of(reviewExts.get(doc.path) ?? []),
    auxComp.of(auxExts.get(doc.path) ?? []),
    settingsComp.of(currentSettingsExt()),
    EditorView.updateListener.of((u) => onUpdate(doc, group, u)),
  ];
}

function editAidExtensions(doc: Doc): Extension {
  return [emmetExtension(doc.path), snippetExtension(doc.langId)];
}

/**
 * Efek untuk menyambungkan ulang ekstensi berpath ke path dokumen saat ini (setelah rename).
 * Koneksi LSP dilepas (plugin lama dihancurkan → didClose URI lama); attachLsp memasangnya lagi
 * dengan URI baru (didOpen). Selama itu linter bawaan dipakai.
 */
function pathEffects(doc: Doc): StateEffect<unknown>[] {
  return [
    debugComp.reconfigure(debugExtension(doc.path)),
    editAidComp.reconfigure(editAidExtensions(doc)),
    hostComp.reconfigure(hostFeatures(doc)),
    blameComp.reconfigure(blameExtension(doc.path)),
    lintComp.reconfigure(doc.lsp ? [] : lezerLinter(doc, isSaver())),
    lspComp.reconfigure([]),
  ];
}

function lezerLinter(doc: Doc, saver: boolean): Extension {
  return nozelLinter(doc.langId, saver ? 1200 : 450, (d, state) => {
    setProblems(
      doc.path,
      d.map((x) => {
        const line = state.doc.lineAt(Math.min(x.from, state.doc.length));
        return { line: line.number, col: x.from - line.from + 1, message: x.message, severity: x.severity as Problem["severity"], source: x.source };
      })
    );
  }, () => [fixAction(doc.path)]);
}

/** Sambungkan dokumen ke language server bila tersedia (async, tidak menahan pembukaan berkas). */
async function attachLsp(doc: Doc) {
  if (!isFirstPaintDone()) {
    await new Promise<void>((resolve) => afterFirstPaint(resolve, 800));
  }
  // Path ditangkap di awal: kalau berkas di-rename selama menunggu, hasil untuk path lama dibuang.
  const path = doc.path;
  try {
    setDocOpenChecker((p) => docs.has(p));
    const r = await lspFor(path, doc.langId);
    if (!r || doc.path !== path || docs.get(path) !== doc) return;
    doc.lsp = r.extension;
    doc.lspName = r.server.name;
    const shownIn = shown.findIndex((p) => p === doc.path);
    const tabGroup = getState().groups.findIndex((grp) => grp.tabs.includes(doc.path));
    doc.lspGroup = shownIn >= 0 ? shownIn : doc.states.findIndex(Boolean) >= 0 ? doc.states.findIndex(Boolean) : tabGroup >= 0 ? tabGroup : 0;
    for (let g = 0; g < doc.states.length; g++) {
      const effects = [lintComp.reconfigure([]), lspComp.reconfigure(g === doc.lspGroup ? r.extension : [])];
      const v = views[g];
      if (v && shown[g] === doc.path) v.dispatch({ effects });
      else if (doc.states[g]) doc.states[g] = doc.states[g]!.update({ effects }).state;
    }
  } catch (e) {
    console.warn("LSP", doc.path, e);
  }
}

function createState(doc: Doc, group: number, text: Text | string): EditorState {
  return EditorState.create({ doc: text, extensions: baseExtensions(doc, group) });
}

/** State terbaru dokumen: yang sedang tampil di view didahulukan (state tersimpan bisa basi). */
function anyState(doc: Doc): EditorState | null {
  for (let g = 0; g < views.length; g++) {
    if (views[g] && shown[g] === doc.path) return views[g]!.state;
  }
  return doc.states.find(Boolean) ?? null;
}

/** Pasang/lepas ekstensi tinjauan agen di semua grup yang membuka berkas ini. */
export function setReviewExtension(path: string, ext: Extension | null) {
  if (ext) reviewExts.set(path, ext);
  else reviewExts.delete(path);
  const doc = docs.get(path);
  if (!doc) return;
  for (let g = 0; g < doc.states.length; g++) {
    const effects = reviewComp.reconfigure(ext ?? []);
    const v = views[g];
    if (v && shown[g] === path) v.dispatch({ effects });
    else if (doc.states[g]) doc.states[g] = doc.states[g]!.update({ effects }).state;
  }
}

/** Pasang/lepas ekstensi tambahan berkas (satu slot per berkas). */
export function setAuxExtension(path: string, ext: Extension | null) {
  if (ext) auxExts.set(path, ext);
  else auxExts.delete(path);
  const doc = docs.get(path);
  if (!doc) return;
  for (let g = 0; g < doc.states.length; g++) {
    const effects = auxComp.reconfigure(ext ?? []);
    const v = views[g];
    if (v && shown[g] === path) v.dispatch({ effects });
    else if (doc.states[g]) doc.states[g] = doc.states[g]!.update({ effects }).state;
  }
}

/** View yang sedang menampilkan berkas ini. */
export const viewsShowing = (path: string) => views.filter((v, g): v is EditorView => !!v && shown[g] === path);

export function currentText(path: string): string | null {
  const d = docs.get(path);
  if (!d) return null;
  const v = views.findIndex((v, i) => v && shown[i] === path);
  const st = v >= 0 ? views[v]!.state : anyState(d);
  return st ? st.doc.toString() : d.saved.toString();
}

function liveState(doc: Doc, group: number): EditorState | null {
  const v = views[group];
  if (v && shown[group] === doc.path) return v.state;
  return doc.states[group];
}

function onUpdate(doc: Doc, group: number, u: ViewUpdate) {
  if (u.selectionSet && !u.docChanged && getState().focusedGroup === group) emitDoc({ type: "selection", path: doc.path, state: u.state });
  if (u.selectionSet || u.docChanged) {
    if (getState().focusedGroup === group) {
      const head = u.state.selection.main;
      const line = u.state.doc.lineAt(head.head);
      setState({ cursor: { line: line.number, col: head.head - line.from + 1, sel: Math.abs(head.to - head.from) } });
    }
  }
  if (!u.docChanged) return;
  const isSync = u.transactions.some((t: Transaction) => t.annotation(syncAnno));
  if (!isSync) emitDoc({ type: "change", path: doc.path, update: u });
  if (!isSync) {
    // Sinkronkan ke grup lain yang membuka berkas yang sama.
    for (let g = 0; g < doc.states.length; g++) {
      if (g === group) continue;
      const other = liveState(doc, g);
      if (!other) continue;
      const v = views[g];
      // addToHistory=false: undo di grup ini tidak ikut membatalkan ketikan dari grup lain.
      const spec = { changes: u.changes, annotations: [syncAnno.of(true), Transaction.addToHistory.of(false)] };
      if (v && shown[g] === doc.path) v.dispatch(spec);
      else doc.states[g] = other.update(spec).state;
    }
  }
  markDirty(doc, u.state.doc);
  schedulePreview(doc.path);
  scheduleAutoSave(doc.path);
  if (u.transactions.some((t) => t.isUserEvent("input.type"))) trackTyping();
}

// Ngetik cepat beberapa detik → maskot ikut "semangat" (paling sering sekali per menit).
const typing: number[] = [];
let lastCheer = 0;
function trackTyping() {
  const now = Date.now();
  typing.push(now);
  while (typing.length && now - typing[0] > 4000) typing.shift();
  if (typing.length >= 28 && now - lastCheer > 60_000) {
    lastCheer = now;
    void import("../components/PenguinMascot").then((m) => m.flashPenguin("semangat", 2600));
  }
}

function markDirty(doc: Doc, text: Text) {
  const dirty = text.length !== doc.saved.length || !text.eq(doc.saved);
  const tab = getState().tabs[doc.path];
  if (tab && tab.dirty !== dirty) setState((s) => ({ tabs: { ...s.tabs, [doc.path]: { ...s.tabs[doc.path], dirty } } }));
}

// ---------- Pratinjau & autosave ----------

const previewTimers = new Map<string, number>();
const previewListeners = new Set<(path: string) => void>();
export function onDocTextChange(cb: (path: string) => void) {
  previewListeners.add(cb);
  return () => previewListeners.delete(cb);
}
function schedulePreview(path: string) {
  if (!previewListeners.size) return;
  clearTimeout(previewTimers.get(path));
  previewTimers.set(
    path,
    window.setTimeout(() => previewListeners.forEach((l) => l(path)), isSaver() ? 900 : 300)
  );
}

const autoSaveTimers = new Map<string, number>();
function scheduleAutoSave(path: string) {
  if (getState().settings.autoSave !== "delay") return;
  clearTimeout(autoSaveTimers.get(path));
  autoSaveTimers.set(path, window.setTimeout(() => void saveDocument(path, { quiet: true }), 1200));
}

// ---------- Bahasa ----------

async function loadLanguage(doc: Doc) {
  try {
    const ext = await languageFor(doc.langFile ?? doc.path).load();
    if (docs.get(doc.path) !== doc) return; // dokumen sudah ditutup
    doc.language = ext;
    for (let g = 0; g < doc.states.length; g++) {
      const v = views[g];
      const effects = langComp.reconfigure(ext);
      if (v && shown[g] === doc.path) {
        v.dispatch({ effects });
        forceLinting(v);
      } else if (doc.states[g]) doc.states[g] = doc.states[g]!.update({ effects }).state;
    }
  } catch (e) {
    console.warn("Gagal memuat bahasa", doc.path, e);
  }
}

/**
 * Deteksi ulang bahasa semua dokumen terbuka (mis. setelah ekstensi grammar dimuat atau dipasang,
 * karena tab yang dipulihkan saat start dibuka sebelum daftar ekstensi siap).
 */
/** Pilih bahasa secara manual dari status bar (ext contoh, mis. "py"); null = kembali otomatis. */
export function setDocLanguage(path: string, ext: string | null) {
  const doc = docs.get(path);
  if (!doc) return;
  doc.langFile = ext ? `berkas.${ext}` : null;
  const info = languageFor(doc.langFile ?? basename(doc.path));
  doc.langId = info.id;
  doc.langName = info.name;
  doc.lsp = null;
  doc.lspName = undefined;
  const tab = getState().tabs[path];
  if (tab) setState((s) => ({ tabs: { ...s.tabs, [path]: { ...tab, lang: info.name } } }));
  const saver = isSaver();
  for (let g = 0; g < doc.states.length; g++) {
    const effects = [
      editAidComp.reconfigure(editAidExtensions(doc)),
      lintComp.reconfigure(lezerLinter(doc, saver)),
      lspComp.reconfigure([]),
    ];
    const v = views[g];
    if (v && shown[g] === doc.path) v.dispatch({ effects });
    else if (doc.states[g]) doc.states[g] = doc.states[g]!.update({ effects }).state;
  }
  void loadLanguage(doc);
  void attachLsp(doc);
}

/** Ganti akhir baris (LF/CRLF); berlaku saat berkas disimpan. */
export function setDocEol(path: string, eol: "lf" | "crlf") {
  const doc = docs.get(path);
  if (!doc || doc.eol === eol) return;
  doc.eol = eol;
  const tab = getState().tabs[path];
  if (tab) setState((s) => ({ tabs: { ...s.tabs, [path]: { ...tab, dirty: true } } }));
}

/** Setelah server bahasa baru dipasang: dokumen yang terbuka ikut dihubungkan tanpa dibuka ulang. */
export function reattachLsp() {
  for (const doc of docs.values()) if (!doc.lsp) void attachLsp(doc);
}

export function redetectLanguages() {
  for (const doc of docs.values()) {
    if (doc.langFile) continue;
    const info = languageFor(basename(doc.path));
    if (info.id === doc.langId && info.name === doc.langName) continue;
    doc.langId = info.id;
    doc.langName = info.name;
    const tab = getState().tabs[doc.path];
    if (tab) setState((s) => ({ tabs: { ...s.tabs, [doc.path]: { ...tab, lang: info.name } } }));
    void loadLanguage(doc);
  }
}

async function loadHead(doc: Doc) {
  const root = getState().root;
  if (!root || !getState().git?.is_repo || !isInside(root, doc.path)) {
    doc.head = null;
    return;
  }
  try {
    doc.head = await api.gitHead(root, doc.path);
  } catch {
    doc.head = null;
  }
  views.forEach((v, g) => {
    if (v && shown[g] === doc.path) {
      refreshGitGutter(v);
      refreshBlame(v);
    }
  });
}

/** Muat ulang isi HEAD untuk semua dokumen (setelah commit/checkout). */
export function refreshHeads() {
  for (const d of docs.values()) void loadHead(d);
}

// ---------- Buka / simpan / tutup ----------

export function openDocument(path: string): Promise<Doc> {
  const existing = docs.get(path);
  if (existing) return Promise.resolve(existing);
  // Pemanggilan bersamaan untuk path yang sama berbagi satu pembacaan (satu objek Doc).
  let p = opening.get(path);
  if (!p) {
    p = loadDocument(path).finally(() => opening.delete(path));
    opening.set(path, p);
  }
  return p;
}

async function loadDocument(path: string): Promise<Doc> {
  const file = await api.readText(path);
  const again = docs.get(path);
  if (again) return again;
  const info = languageFor(basename(path));
  const doc: Doc = {
    path,
    saved: Text.of(file.content.split(/\r?\n/)),
    mtime: file.mtime_ms,
    eol: file.eol,
    langId: info.id,
    langName: info.name,
    language: null,
    states: [null, null],
    scroll: [0, 0],
    head: undefined,
    lsp: null,
    lspGroup: 0,
    indent: detectIndent(file.content, basename(path)),
  };
  docs.set(path, doc);
  void loadLanguage(doc);
  void loadHead(doc);
  void attachLsp(doc);
  emitDoc({ type: "open", doc });
  return doc;
}

export function stateFor(doc: Doc, group: number): EditorState {
  let st = doc.states[group];
  if (!st) {
    const other = anyState(doc);
    st = createState(doc, group, other ? other.doc : doc.saved);
    doc.states[group] = st;
  }
  return st;
}

export function attachView(group: number, view: EditorView | null) {
  views[group] = view;
  if (!view) shown[group] = null;
}

export const shownPath = (group: number) => shown[group];

function migrateLspGroup(d: Doc, target: number) {
  const prev = d.lspGroup;
  if (prev === target) return;
  d.lspGroup = target;
  if (!d.lsp) return;
  const prevView = views[prev];
  const prevEffects = lspComp.reconfigure([]);
  if (prevView && shown[prev] === d.path) prevView.dispatch({ effects: prevEffects });
  else if (d.states[prev]) d.states[prev] = d.states[prev]!.update({ effects: prevEffects }).state;

  const targetView = views[target];
  const nextEffects = lspComp.reconfigure(d.lsp);
  if (targetView && shown[target] === d.path) targetView.dispatch({ effects: nextEffects });
  else if (d.states[target]) d.states[target] = d.states[target]!.update({ effects: nextEffects }).state;
}

/** Simpan state view yang sedang tampil sebelum pindah tab. */
export function detachFromView(group: number, path: string | null) {
  const v = views[group];
  if (!v || !path) return;
  const d = docs.get(path);
  if (!d) return;
  if (shown[group] === path) {
    const other = group === 0 ? 1 : 0;
    if (d.lsp && d.lspGroup === group && views[other] && shown[other] === path) {
      migrateLspGroup(d, other);
    }
    d.states[group] = v.state;
    d.scroll[group] = v.scrollDOM.scrollTop;
  }
  shown[group] = null;
}

export function showInView(group: number, path: string) {
  const v = views[group];
  const d = docs.get(path);
  if (!v || !d) return;
  // Sudah tampil (berkas baru saja di-rename): view dibiarkan, state hidupnya yang benar.
  const already = shown[group] === path;
  if (d.lsp && d.lspGroup !== group && shown[d.lspGroup] !== path) {
    migrateLspGroup(d, group);
  }
  if (!already) v.setState(stateFor(d, group));
  shown[group] = path;
  v.dispatch({ effects: settingsComp.reconfigure(currentSettingsExt()) });
  void import("../debug/debug").then((m) => m.onEditorShown(group, path));
  if (already) return;
  const top = d.scroll[group];
  requestAnimationFrame(() => {
    if (views[group] === v) v.scrollDOM.scrollTop = top;
  });
}

/** Terapkan pengaturan editor baru ke semua view dan state tersimpan. */
export function applyEditorSettings() {
  const ext = currentSettingsExt();
  views.forEach((v) => {
    if (!v) return;
    v.dispatch({ effects: settingsComp.reconfigure(ext) });
    refreshBlame(v);
  });
  for (const d of docs.values()) {
    d.states = d.states.map((st, g) => {
      const v = views[g];
      if (!st || (v && v.state === st)) return st;
      return st.update({ effects: settingsComp.reconfigure(ext) }).state;
    });
  }
}

function withEol(doc: Doc, text: string) {
  return doc.eol === "crlf" ? text.replace(/\n/g, "\r\n") : text;
}

/** Simpan ke disk. Mengembalikan true kalau berhasil. */
/** Format-saat-simpan (Prettier) pada editor yang menampilkan berkas ini; galat sintaks tidak menghalangi simpan. */
async function formatBeforeSave(path: string) {
  const i = views.findIndex((v, k) => v && shown[k] === path);
  const v = i >= 0 ? views[i] : null;
  if (!v) return;
  try {
    const { prettierParser, formatWithPrettier, projectPrettierOptions } = await import("./prettierFormat");
    if (!prettierParser(path)) return;
    const s = getState();
    const before = v.state.doc.toString();
    const out = await formatWithPrettier(before, path, { tabWidth: s.settings.tabSize, useTabs: false }, await projectPrettierOptions(s.root));
    if (out == null || out === before || v.state.doc.toString() !== before) return;
    v.dispatch({ changes: { from: 0, to: before.length, insert: out }, selection: { anchor: Math.min(v.state.selection.main.head, out.length) }, userEvent: "format" });
  } catch {
    /* sintaks salah: simpan apa adanya */
  }
}

export async function saveDocument(path: string, opts: { quiet?: boolean; force?: boolean } = {}): Promise<boolean> {
  const doc = docs.get(path);
  if (!doc) return false;
  if (getState().settings.formatOnSave && !opts.quiet) await formatBeforeSave(path);
  const st = liveState(doc, 0) ?? liveState(doc, 1) ?? anyState(doc);
  if (!st) return true;
  const text = st.doc;
  const tab = getState().tabs[path];
  if (tab?.conflict && !opts.force) {
    // Simpan otomatis tidak membuka dialog konflik berulang (ketukan berikutnya akan memicunya lagi); tab sudah ditandai.
    if (opts.quiet) return false;
    const { resolveConflict } = await import("../app/conflicts");
    return resolveConflict(path);
  }
  try {
    // Deteksi berkas diubah di luar sejak terakhir dibaca.
    if (!opts.force) {
      const disk = await api.mtime(path).catch(() => 0);
      if (disk && doc.mtime && disk > doc.mtime + 1) {
        setState((s) => ({ tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: true } } }));
        if (opts.quiet) return false;
        const { resolveConflict } = await import("../app/conflicts");
        return resolveConflict(path);
      }
    }
    const mtime = await api.writeText(path, withEol(doc, text.toString()));
    doc.saved = text;
    doc.mtime = mtime;
    // Edit selama proses simpan tetap dianggap belum tersimpan.
    const now = liveState(doc, 0) ?? liveState(doc, 1) ?? st;
    markDirty(doc, now.doc);
    setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: false, missing: false } } } : {}));
    emitDoc({ type: "save", path });
    for (const v of viewsShowing(path)) refreshBlame(v);
    A.afterSave(path, opts.quiet);
    if (!opts.quiet) void import("../components/PenguinMascot").then((m) => m.flashPenguin("jempol", 2500));
    return true;
  } catch (e) {
    toast(tl("Gagal menyimpan {name}: {error}", { name: basename(path), error: errMsg(e) }), "error");
    return false;
  }
}

/** Isi berkas berubah di disk. Kalau tidak ada editan lokal, muat ulang (tetap bisa di-undo). */
export async function externalChange(path: string): Promise<"reloaded" | "conflict" | "same" | "missing"> {
  const doc = docs.get(path);
  if (!doc) return "same";
  let file;
  try {
    file = await api.readText(path);
  } catch {
    setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], missing: true } } } : {}));
    return "missing";
  }
  const incoming = file.content.replace(/\r\n/g, "\n");
  if (incoming === doc.saved.toString()) {
    doc.mtime = file.mtime_ms;
    return "same";
  }
  const tab = getState().tabs[path];
  if (tab?.dirty) {
    setState((s) => ({ tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: true } } }));
    return "conflict";
  }
  replaceAll(doc, incoming);
  doc.saved = Text.of(incoming.split("\n"));
  doc.mtime = file.mtime_ms;
  doc.eol = file.eol;
  markDirty(doc, doc.saved);
  return "reloaded";
}

/** Ganti seluruh isi dokumen (sebagai transaksi, jadi bisa di-undo). */
export function replaceAll(doc: Doc, text: string) {
  for (let g = 0; g < doc.states.length; g++) {
    const st = liveState(doc, g);
    if (!st) continue;
    const change = minimalChange(st.doc.toString(), text);
    if (!change) continue;
    const spec = { changes: change, annotations: [syncAnno.of(true)] };
    const v = views[g];
    if (v && shown[g] === doc.path) v.dispatch(spec);
    else doc.states[g] = st.update(spec).state;
  }
  if (!anyState(doc)) doc.saved = Text.of(text.split("\n"));
  emitDoc({ type: "replace", path: doc.path, text });
}

/**
 * Ganti isi dokumen dari tampilan non-teks (mis. notebook): seperti mengetik, dokumen jadi "belum
 * disimpan" dan disimpan lewat Mod+S. Dokumen yang belum pernah tampil di editor diberi state dulu
 * supaya perubahan tidak dianggap sudah tersimpan.
 */
export function editDocumentText(path: string, text: string) {
  const d = docs.get(path);
  if (!d) return;
  if (!anyState(d)) stateFor(d, 0);
  replaceAll(d, text);
  markDirty(d, Text.of(text.split("\n")));
}

export function setDocumentText(path: string, text: string) {
  const d = docs.get(path);
  if (d) replaceAll(d, text);
}

export function discardChanges(path: string) {
  const d = docs.get(path);
  if (!d) return;
  replaceAll(d, d.saved.toString());
}

/** Paksa muat ulang dari disk, membuang editan lokal. */
export async function reloadFromDisk(path: string) {
  const d = docs.get(path);
  if (!d) return;
  const file = await api.readText(path);
  const text = file.content.replace(/\r\n/g, "\n");
  replaceAll(d, text);
  d.saved = Text.of(text.split("\n"));
  d.mtime = file.mtime_ms;
  d.eol = file.eol;
  markDirty(d, d.saved);
  setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: false, missing: false } } } : {}));
}

export function closeDocument(path: string) {
  docs.delete(path);
  // Tinjauan agen yang belum selesai tidak boleh muncul lagi (basi) saat berkas dibuka ulang.
  reviewExts.delete(path);
  // Penanda view dilepas: kalau dibuka lagi, showInView wajib memasang state baru (bukan "sudah tampil").
  for (let g = 0; g < shown.length; g++) if (shown[g] === path) shown[g] = null;
  emitDoc({ type: "close", path });
  clearTimeout(previewTimers.get(path));
  clearTimeout(autoSaveTimers.get(path));
  clearProblemsOf(path);
  closeLspDocument(path);
}

/**
 * Pindahkan state editor (undo, kursor, fold, koneksi LSP) dari satu grup ke grup lain —
 * dipakai saat grup kiri kosong atau split digabung, supaya berkas tidak dibuka ulang dari nol.
 */
export function moveGroupState(path: string, from: number, to: number) {
  const d = docs.get(path);
  if (!d || from === to) return;
  const v = views[from];
  const st = v && shown[from] === path ? v.state : d.states[from];
  let moved = false;
  if (st && !d.states[to]) {
    d.states[to] = st;
    d.scroll[to] = d.scroll[from];
    moved = true;
  }
  d.states[from] = null;
  const prevLspGroup = d.lspGroup;
  if (d.lspGroup === from) d.lspGroup = to;
  if (d.lsp && d.lspGroup === to && ((moved && prevLspGroup !== from) || (!moved && prevLspGroup === from))) {
    const eff = lspComp.reconfigure(d.lsp);
    const tv = views[to];
    if (tv && shown[to] === path) tv.dispatch({ effects: eff });
    else if (d.states[to]) d.states[to] = d.states[to]!.update({ effects: eff }).state;
  }
}

export function forgetGroupState(group: number, path: string) {
  const d = docs.get(path);
  if (!d) return;
  const other = group === 0 ? 1 : 0;
  if (d.lspGroup === group && (d.states[other] || shown[other] === path || getState().groups[other]?.tabs.includes(path))) {
    migrateLspGroup(d, other);
  }
  d.states[group] = null;
}

/** Pindahkan dokumen ke path baru (setelah rename/move). */
export function renameDocument(oldPath: string, newPath: string) {
  const d = docs.get(oldPath);
  if (!d) return;
  docs.delete(oldPath);
  d.path = newPath;
  docs.set(newPath, d);
  // View yang sedang menampilkan berkas ini tetap memakai state hidupnya (editan belum disimpan, undo):
  // tandai path baru. Tanpa ini CodeEditor memuat state lama saat tab berganti id → editan hilang.
  for (let g = 0; g < shown.length; g++) if (shown[g] === oldPath) shown[g] = newPath;
  for (const timers of [previewTimers, autoSaveTimers]) {
    const t = timers.get(oldPath);
    if (t === undefined) continue;
    clearTimeout(t);
    timers.delete(oldPath);
    if (timers === autoSaveTimers) scheduleAutoSave(newPath);
  }
  clearProblemsOf(oldPath);
  // Tinjauan agen terikat ke path lama (checkpoint): akhiri saja.
  if (reviewExts.delete(oldPath)) setReviewExtension(newPath, null);
  if (!d.langFile) {
    const info = languageFor(basename(newPath));
    if (info.id !== d.langId) {
      d.langId = info.id;
      d.langName = info.name;
      void loadLanguage(d);
    }
  }
  // Breakpoint ikut pindah (gutter debug dibangun ulang dari store dengan path baru).
  const bps = dbg().breakpoints[oldPath];
  if (bps) {
    setDbg((s) => {
      const breakpoints = { ...s.breakpoints, [newPath]: bps };
      delete breakpoints[oldPath];
      return { breakpoints };
    });
    if (bps.length)
      void import("../debug/debug").then((m) => {
        m.setBreakpoints(oldPath, []);
        m.setBreakpoints(newPath, [...(dbg().breakpoints[newPath] ?? bps)]);
      });
  }
  // Ekstensi yang menangkap path lama (debug, emmet, snippet, ekstensi host, blame, LSP) disambung ulang.
  d.lsp = null;
  d.lspName = undefined;
  for (let g = 0; g < d.states.length; g++) {
    const v = views[g];
    if (v && shown[g] === newPath) v.dispatch({ effects: pathEffects(d) });
    else if (d.states[g]) d.states[g] = d.states[g]!.update({ effects: pathEffects(d) }).state;
  }
  void loadHead(d);
  void attachLsp(d);
  emitDoc({ type: "rename", from: oldPath, to: newPath });
}

export function selectionText(group: number): string {
  const v = views[group];
  if (!v) return "";
  return v.state.selection.ranges.map((r) => v.state.sliceDoc(r.from, r.to)).join("\n");
}

/** Seleksi utama di editor grup: teks dan rentang baris (1-based). null bila kosong. */
export function selectionInfo(group: number): { text: string; from: number; to: number } | null {
  const v = views[group];
  if (!v) return null;
  const r = v.state.selection.main;
  if (r.empty) return null;
  const from = v.state.doc.lineAt(r.from).number;
  const to = v.state.doc.lineAt(r.to).number;
  return { text: v.state.sliceDoc(r.from, r.to), from, to };
}

export function revealPosition(group: number, line: number, col = 1, len = 0) {
  const v = views[group];
  if (!v) return;
  const doc = v.state.doc;
  const l = doc.line(Math.min(Math.max(1, line), doc.lines));
  const from = Math.min(l.from + Math.max(0, col - 1), l.to);
  const to = Math.min(from + len, l.to);
  v.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
  v.focus();
}

export function insertAtCursor(group: number, text: string) {
  const v = views[group];
  if (!v) return false;
  v.dispatch(v.state.replaceSelection(text));
  v.focus();
  return true;
}

export function focusEditor(group: number) {
  views[group]?.focus();
}

/** Kunci dokumen terbuka yang ada di dalam folder `dir` (untuk hapus/rename folder). */
export function docsUnder(dir: string): string[] {
  return [...docs.keys()].filter((p) => p === dir || p.startsWith(dir + "/"));
}

// ---------- Edit dari luar editor (extension host) ----------

export interface WireEdit {
  range: { s: { l: number; c: number }; e: { l: number; c: number } };
  newText: string;
}

/** Offset dalam teks dari posisi baris/kolom 0-based (dijepit ke batas teks). */
function offsetIn(text: string, lineStarts: number[], p: { l: number; c: number }): number {
  const line = Math.min(Math.max(p.l, 0), lineStarts.length - 1);
  const start = lineStarts[line];
  const end = line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
  return Math.min(start + Math.max(p.c, 0), end);
}

/** Terapkan daftar TextEdit ke teks, mengembalikan teks baru. Rentang tumpang-tindih dilewati. */
export function applyEditsToText(text: string, edits: WireEdit[]): string {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  const list = edits
    .map((e) => ({ from: offsetIn(text, starts, e.range.s), to: offsetIn(text, starts, e.range.e), text: e.newText }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  let out = "";
  let pos = 0;
  for (const e of list) {
    if (e.from < pos) continue;
    out += text.slice(pos, e.from) + e.text;
    pos = e.to;
  }
  return out + text.slice(pos);
}

/** Terapkan edit ke berkas: lewat editor bila terbuka, kalau tidak langsung ke disk. */
export async function applyTextEdits(path: string, edits: WireEdit[]): Promise<boolean> {
  const d = docs.get(path);
  if (d) {
    const cur = currentText(path);
    if (cur == null) return false;
    const next = applyEditsToText(cur.replace(/\r\n/g, "\n"), edits);
    if (next !== cur) replaceAll(d, next);
    return true;
  }
  try {
    const file = await api.readText(path);
    const next = applyEditsToText(file.content.replace(/\r\n/g, "\n"), edits);
    await api.writeText(path, file.eol === "crlf" ? next.replace(/\n/g, "\r\n") : next);
    return true;
  } catch {
    return false;
  }
}

export function setSelectionsAt(path: string, sels: { anchor: { l: number; c: number }; active: { l: number; c: number } }[]) {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  if (!v || !sels.length) return;
  const at = (p: { l: number; c: number }) => {
    const line = v.state.doc.line(Math.min(Math.max(p.l + 1, 1), v.state.doc.lines));
    return Math.min(line.from + p.c, line.to);
  };
  v.dispatch({ selection: EditorSelection.create(sels.map((s) => EditorSelection.range(at(s.anchor), at(s.active)))) });
}

/** Pilih rentang [from, to] (offset) di editor yang menampilkan berkas ini dan gulir ke sana. */
export function selectRangeIn(path: string, from: number, to: number): boolean {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  if (!v) return false;
  const len = v.state.doc.length;
  v.dispatch({ selection: { anchor: Math.min(from, len), head: Math.min(to, len) }, effects: EditorView.scrollIntoView(Math.min(from, len), { y: "center" }) });
  return true;
}

/** Seleksi utama (dan posisinya) di editor yang menampilkan berkas ini. */
export function selectionOf(path: string): { text: string; start: { line: number; character: number }; end: { line: number; character: number }; isEmpty: boolean } | null {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  if (!v) return null;
  const r = v.state.selection.main;
  const pos = (o: number) => {
    const l = v.state.doc.lineAt(o);
    return { line: l.number - 1, character: o - l.from };
  };
  return { text: v.state.sliceDoc(r.from, r.to), start: pos(r.from), end: pos(r.to), isEmpty: r.empty };
}

// Sinkronkan diagnostik workspace (LSP/Lezer/ExtHost) ke backend agar tool BYOK GetDiagnostics selalu mutakhir.
let diagSyncTimer: number | null = null;
let lastProblemsRef: Record<string, Problem[]> | null = null;
if (typeof window !== "undefined") {
  useStore.subscribe((st) => {
    if (st.problems === lastProblemsRef) return;
    lastProblemsRef = st.problems;
    if (!st.root) return;
    if (diagSyncTimer !== null) window.clearTimeout(diagSyncTimer);
    diagSyncTimer = window.setTimeout(() => {
      diagSyncTimer = null;
      const cur = getState();
      if (!cur.root) return;
      const items: { file: string; line: number; col?: number; severity: "error" | "warning" | "info" | "hint"; message: string; source?: string }[] = [];
      for (const [file, list] of Object.entries(cur.problems)) {
        for (const p of list) {
          items.push({ file, line: p.line, col: p.col, severity: p.severity === "error" || p.severity === "warning" || p.severity === "info" ? p.severity : "hint", message: p.message, source: p.source });
          if (items.length >= 200) break;
        }
        if (items.length >= 200) break;
      }
      void api.setWorkspaceDiagnostics(cur.root, items).catch(() => {});
    }, 450);
  });
}
