// Open document manager backed by Monaco ITextModel (shared natively across split editor groups).
// Each group keeps its own ICodeEditorViewState (cursor, selection, folds, scroll) while edits
// propagate immediately through the single underlying model. Falls back to an in-memory buffer in
// headless Node test environments without a DOM.

import type * as Monaco from "monaco-editor";
import * as A from "../app/actions";
import {
  getLiveShareDoc,
  hasLiveShareDoc,
  isLiveShareConnected,
  onLiveShareDocEvent,
  sendDocSnapshot,
  sendDocUpdate,
  sendPresence,
  useCollabStore,
} from "../collab/liveShareClient";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { basename, isInside, join, normalizePath, relative } from "../lib/paths";
import { detectIndent, minimalChange } from "../lib/text";
import { clearProblemsOf, getState, isSaver, setState, toast, useStore, type Problem, type Settings } from "../state/store";
import { setCursor } from "./cursorStore";
import { builtinTextmateFor } from "./builtinGrammars";
import { monacoLanguageFor, type MonacoLangInfo } from "./monacoLanguages";
import { pushNav } from "../app/navHistory";

export type EditorInstance = Monaco.editor.IStandaloneCodeEditor;

export interface Pos0 {
  l: number;
  c: number;
}

export interface Selection0 {
  anchor: Pos0;
  active: Pos0;
}

export interface FlatChange {
  start: number;
  end: number;
  text: string;
}

/** Document events consumed by the extension host sync bridge (src/exthost/sync.ts) and UI bars. */
export type DocEvent =
  | { type: "open"; doc: Doc }
  | { type: "change"; path: string; changes: FlatChange[] }
  | { type: "replace"; path: string; text: string }
  | { type: "selection"; path: string; selections: Selection0[] }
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

export interface SavedTextLike {
  toString(): string;
  readonly length: number;
}

function makeSaved(text: string): SavedTextLike {
  const norm = text.replace(/\r\n/g, "\n");
  return {
    toString: () => norm,
    get length() {
      return norm.length;
    },
  };
}

interface HeadlessBuffer {
  value: string;
}

export interface Doc {
  path: string;
  saved: SavedTextLike;
  savedEol: "lf" | "crlf";
  mtime: number;
  eol: "lf" | "crlf";
  /** Manual language override sample filename (e.g. "berkas.py"); null = auto from path. */
  langFile?: string | null;
  langId: string;
  langName: string;
  monacoLangId: string;
  model: Monaco.editor.ITextModel | null;
  viewStates: (Monaco.editor.ICodeEditorViewState | null)[];
  scroll: number[];
  head: string | null | undefined;
  /** Active Monaco LSP session handle. */
  lsp: unknown | null;
  lspGroup: number;
  lspName?: string;
  /** Detected or manually configured indentation unit ("\t" or spaces); null = Settings default. */
  indent: string | null;
  tabSize?: number;
  indentManual?: boolean;
}

const hasDom = () => typeof document !== "undefined" && typeof document.createElement === "function";

let monacoApi: typeof Monaco | null = null;
let syncThemeFn: (() => void) | null = null;
let monacoLoading: Promise<typeof Monaco | null> | null = null;

/** Register the Monaco singleton + theme syncer directly (used by CodeEditor or tests). */
export function registerMonaco(apiRef: typeof Monaco, syncTheme?: () => void) {
  monacoApi = apiRef;
  if (syncTheme) syncThemeFn = syncTheme;
}

/** Lazily load Monaco only in DOM environments so headless Node unit tests never fail importing workers. */
export async function ensureMonaco(): Promise<typeof Monaco | null> {
  if (!hasDom()) return null;
  if (monacoApi) return monacoApi;
  if (!monacoLoading) {
    monacoLoading = Promise.all([import("./monacoSetup"), import("./monacoTheme")])
      .then(([setup, theme]) => {
        monacoApi = setup.monaco;
        syncThemeFn = theme.syncMonacoTheme;
        return monacoApi;
      })
      .catch((err) => {
        monacoLoading = null;
        console.warn("Failed to load Monaco Editor", err);
        return null;
      });
  }
  return monacoLoading;
}

const docs = new Map<string, Doc>();
const buffers = new WeakMap<Doc, HeadlessBuffer>();
const modelDisposables = new WeakMap<Doc, Monaco.IDisposable>();
const views: (EditorInstance | null)[] = [null, null];
/** Currently mounted document path per editor group. */
const shown: (string | null)[] = [null, null];
/** Deduplicates concurrent openDocument() calls for the same path. */
const opening = new Map<string, Promise<Doc>>();
/** Monotonic open/close counter so close during async read never leaks a Doc or model. */
const openGen = new Map<string, number>();

let suppressRemoteEcho = false;
let suppressDocChange = false;

let docMetaVersion = 0;
const docMetaListeners = new Set<() => void>();
function bumpDocMeta() {
  docMetaVersion++;
  docMetaListeners.forEach((l) => l());
}
export const getDocMetaVersion = () => docMetaVersion;
export function subscribeDocMeta(cb: () => void) {
  docMetaListeners.add(cb);
  return () => {
    docMetaListeners.delete(cb);
  };
}

const normDocPath = (p: string): string => {
  if (!p) return p;
  const slash = p.replace(/\\/g, "/").replace(/^([a-z]):\//, (_m, d: string) => `${d.toUpperCase()}:/`);
  return normalizePath(slash);
};

export const getDoc = (path: string) => docs.get(normDocPath(path));
export const openDocs = () => [...docs.values()];
export const viewOf = (group: number) => views[group];
export const viewsShowing = (path: string) => views.filter((v, g): v is EditorInstance => !!v && shown[g] === path);
export const shownPath = (group: number) => shown[group];

function indentOptionsFor(doc: Doc): { tabSize: number; insertSpaces: boolean } {
  const defaultTab = getState().settings.tabSize || 2;
  const tabSize = doc.tabSize ?? (doc.indent && doc.indent !== "\t" ? doc.indent.length : defaultTab);
  const insertSpaces = doc.indent !== "\t";
  return { tabSize, insertSpaces };
}

export function editorOptionsFromSettings(s: Settings = getState().settings, saver = isSaver()): Monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    fontSize: s.fontSize,
    tabSize: s.tabSize,
    wordWrap: s.wordWrap ? "on" : "off",
    minimap: { enabled: Boolean(s.minimap && !saver), maxColumn: 80, renderCharacters: true, showSlider: "mouseover" },
    guides: { indentation: Boolean(s.indentGuides), bracketPairs: Boolean(s.bracketColors) },
    bracketPairColorization: { enabled: Boolean(s.bracketColors) },
    colorDecorators: Boolean(s.colorSwatches),
    defaultColorDecorators: (s.colorSwatches ? "always" : "never") as "always" | "never",
    stickyScroll: { enabled: Boolean(s.stickyScroll) },
    renderWhitespace: s.showWhitespace ? "all" : "none",
    occurrencesHighlight: s.occurrencesHighlight === false ? "off" : "singleFile",
    rulers: s.rulers?.length ? [...s.rulers] : [],
    lightbulb: { enabled: (s.quickFixLightbulb === false ? "off" : "on") as Monaco.editor.ShowLightbulbIconMode },
    accessibilitySupport: s.screenReaderMode ? "on" : "auto",
    linkedEditing: Boolean(s.linkedEditing),
    multiCursorModifier: s.multiCursorModifier === "ctrlCmd" ? "ctrlCmd" : "alt",
    "semanticHighlighting.enabled": s.semanticHighlighting !== false,
    lineHeight: Math.round(s.fontSize * 1.55),
    inlayHints: { enabled: s.inlayHints === false ? "off" : "on", fontSize: Math.max(10, s.fontSize - 2), padding: true },
    codeLens: s.codeLens !== false,
    fontFamily: "var(--font-mono)",
    automaticLayout: true,
    scrollBeyondLastLine: false,
    smoothScrolling: !saver,
    glyphMargin: true,
    contextmenu: false,
    fixedOverflowWidgets: true,
    padding: { top: 8, bottom: 8 },
  };
}

function attachModelListeners(doc: Doc, model: Monaco.editor.ITextModel) {
  modelDisposables.get(doc)?.dispose();
  const disp = model.onDidChangeContent((ev) => {
    if (suppressDocChange) return;
    const text = model.getValue();
    const isRemoteCollab = suppressRemoteEcho;
    const flatChanges: FlatChange[] = ev.changes.map((c) => ({
      start: c.rangeOffset,
      end: c.rangeOffset + c.rangeLength,
      text: c.text,
    }));
    emitDoc({ type: "change", path: doc.path, changes: flatChanges });
    if (!isRemoteCollab && isLiveShareConnected()) {
      const collabPath = toCollabPath(doc.path);
      if (!hasLiveShareDoc(collabPath)) {
        // Reconstruct pre-edit snapshot best-effort when host starts editing before snapshot.
        sendDocSnapshot(collabPath, doc.saved.toString());
      }
      const ops = flatChanges.map((c) => ({ from: c.start, to: c.end, insert: c.text }));
      sendDocUpdate(collabPath, ops, text);
    }
    markDirty(doc, text);
    schedulePreview(doc.path);
    scheduleAutoSave(doc.path);
    if (!isRemoteCollab && !ev.isFlush && ev.changes.some((c) => c.text.length > 0 && c.text.length <= 2)) {
      trackTyping();
    }
  });
  modelDisposables.set(doc, disp);
}

function hasMonacoLang(id: string): boolean {
  return !!monacoApi?.languages?.getLanguages?.().some((l) => l.id === id);
}

function syncFallbackMonacoLang(monacoId: string): string {
  if (hasMonacoLang(monacoId)) return monacoId;
  if (monacoId === "javascriptreact" && hasMonacoLang("javascript")) return "javascript";
  if (monacoId === "typescriptreact" && hasMonacoLang("typescript")) return "typescript";
  return "plaintext";
}

function ensureTextmateLanguage(doc: Doc, info: MonacoLangInfo): void {
  if (!monacoApi || !hasDom()) return;
  const builtin = info.extScope ? null : builtinTextmateFor(info.monacoId);
  const scopeName = info.extScope ?? builtin?.scopeName;
  if (!scopeName) return;
  const apiRef = monacoApi;
  const targetLang = info.monacoId;
  const extConfig = info.extConfig;
  void Promise.all([import("../extensions/textmate"), import("../extensions/registry")])
    .then(async ([tm, reg]) => {
      const cfg = extConfig ? await reg.languageConfig(extConfig) : builtin?.config ?? null;
      const ok = await tm.registerTextmateLanguage(apiRef, targetLang, scopeName, cfg);
      if (ok && doc.model && !doc.model.isDisposed() && doc.monacoLangId === targetLang) {
        if (doc.model.getLanguageId() !== targetLang) {
          apiRef.editor.setModelLanguage(doc.model, targetLang);
        }
      }
    })
    .catch(() => {});
}

function createDocModel(doc: Doc, content: string, langInfo?: MonacoLangInfo): Monaco.editor.ITextModel | null {
  if (!monacoApi) return null;
  const uri = monacoApi.Uri.file(doc.path);
  // Dispose any stale model occupying this URI so Monaco never throws "model already exists".
  const existing = monacoApi.editor.getModel(uri);
  if (existing && !existing.isDisposed()) {
    existing.dispose();
  }
  const normalized = content.replace(/\r\n/g, "\n");
  const initialLang = syncFallbackMonacoLang(doc.monacoLangId);
  const model = monacoApi.editor.createModel(normalized, initialLang, uri);
  // Enforce LF internally so offsets match WireEdit, LiveShare, and exthost expectations.
  model.setEOL(monacoApi.editor.EndOfLineSequence.LF);
  const { tabSize, insertSpaces } = indentOptionsFor(doc);
  model.updateOptions({ tabSize, insertSpaces });
  attachModelListeners(doc, model);
  if (langInfo && (langInfo.extScope || builtinTextmateFor(langInfo.monacoId))) {
    ensureTextmateLanguage(doc, langInfo);
  }
  return model;
}

function disposeDocModel(doc: Doc) {
  modelDisposables.get(doc)?.dispose();
  modelDisposables.delete(doc);
  const model = doc.model;
  doc.model = null;
  if (!model || model.isDisposed()) return;
  for (let g = 0; g < views.length; g++) {
    const v = views[g];
    if (v && v.getModel() === model) {
      v.setModel(null);
    }
  }
  model.dispose();
}

function getDocText(doc: Doc): string {
  if (doc.model && !doc.model.isDisposed()) return doc.model.getValue();
  return buffers.get(doc)?.value ?? doc.saved.toString();
}

function applyFullText(doc: Doc, nextText: string, opts?: { addToUndo?: boolean; remote?: boolean; preserveUnmounted?: boolean }): boolean {
  const normalized = nextText.replace(/\r\n/g, "\n");
  const cur = getDocText(doc);
  if (normalized === cur) return false;
  const prevRemote = suppressRemoteEcho;
  if (opts?.remote) suppressRemoteEcho = true;
  try {
    if (doc.model && !doc.model.isDisposed()) {
      const model = doc.model;
      const diff = minimalChange(cur, normalized);
      if (!diff) return false;
      const start = model.getPositionAt(diff.from);
      const end = model.getPositionAt(diff.to);
      const range = {
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      };
      if (opts?.addToUndo === false) {
        model.applyEdits([{ range, text: diff.insert }]);
      } else {
        model.pushEditOperations([], [{ range, text: diff.insert }], () => null);
      }
      return true;
    }
    const buf = buffers.get(doc);
    if (buf) {
      buf.value = normalized;
      markDirty(doc, normalized);
      schedulePreview(doc.path);
      scheduleAutoSave(doc.path);
      return true;
    }
    if (!opts?.preserveUnmounted) {
      buffers.set(doc, { value: normalized });
      markDirty(doc, normalized);
      return true;
    }
    return false;
  } finally {
    suppressRemoteEcho = prevRemote;
  }
}

export function currentText(path: string): string | null {
  const d = docs.get(path);
  return d ? getDocText(d) : null;
}

// ---------- Live cursor & selection helpers ----------

export function editorSelections(group: number): Selection0[] {
  const v = views[group];
  if (!v) return [];
  const sels = v.getSelections();
  if (!sels?.length) return [];
  return sels.map((s) => ({
    anchor: { l: s.selectionStartLineNumber - 1, c: s.selectionStartColumn - 1 },
    active: { l: s.positionLineNumber - 1, c: s.positionColumn - 1 },
  }));
}

export function cursorPosition(group: number): { line: number; col: number } {
  const v = views[group];
  const p = v?.getPosition();
  return p ? { line: p.lineNumber, col: p.column } : { line: 1, col: 1 };
}

export function cursorOffset(group: number): number {
  const v = views[group];
  const model = v?.getModel();
  const pos = v?.getPosition();
  if (!model || !pos) return 0;
  return model.getOffsetAt(pos);
}

export function symbolAtCursor(group: number): string {
  const v = views[group];
  const model = v?.getModel();
  if (!v || !model) return "";
  const sel = v.getSelection();
  if (sel && !sel.isEmpty()) {
    const picked = model.getValueInRange(sel).trim();
    if (picked.length <= 100 && /^[A-Za-z_]\w*$/.test(picked)) return picked;
  }
  const pos = v.getPosition();
  if (!pos) return "";
  const word = model.getWordAtPosition(pos)?.word ?? "";
  return /^[A-Za-z_]\w*$/.test(word) ? word : "";
}

export function hasEditorFocus(group: number): boolean {
  return views[group]?.hasTextFocus() ?? false;
}

function stripSnippetPlaceholders(body: string): string {
  return body
    .replace(/\$\{\d+:([^}]*)\}/g, "$1")
    .replace(/\$\{\d+\|([^}|]+)[^}]*\}/g, "$1")
    .replace(/\$\d+/g, "");
}

export function insertSnippetIn(path: string, snippetBody: string, range?: { s: Pos0; e: Pos0 }): boolean {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  const model = v?.getModel();
  if (!v || !model) return false;
  if (range) {
    const target = {
      startLineNumber: Math.max(1, Math.min(range.s.l + 1, model.getLineCount())),
      startColumn: Math.max(1, range.s.c + 1),
      endLineNumber: Math.max(1, Math.min(range.e.l + 1, model.getLineCount())),
      endColumn: Math.max(1, range.e.c + 1),
    };
    v.setSelection(target);
  }
  const contrib = v.getContribution("snippetController2") as { insert?: (template: string) => void } | null;
  if (contrib && typeof contrib.insert === "function") {
    contrib.insert(snippetBody);
    return true;
  }
  const sel = v.getSelection();
  if (!sel) return false;
  const text = stripSnippetPlaceholders(snippetBody);
  v.executeEdits("exthost.snippet", [{ range: sel, text, forceMoveMarkers: true }]);
  return true;
}

export function handleViewSelectionChange(group: number) {
  const path = shown[group];
  const v = views[group];
  if (!path || !v) return;
  const doc = docs.get(path);
  if (!doc || getState().focusedGroup !== group) return;
  const model = v.getModel();
  const sel = v.getSelection();
  const pos = v.getPosition();
  if (!model || !pos) return;
  const selLen = sel && !sel.isEmpty() ? Math.abs(model.getValueInRange(sel).length) : 0;
  setCursor({ line: pos.lineNumber, col: pos.column, sel: selLen });
  if (isLiveShareConnected()) {
    sendPresence(toCollabPath(doc.path), pos.lineNumber, pos.column);
  }
  emitDoc({ type: "selection", path: doc.path, selections: editorSelections(group) });
}

// Fast typing cheers the mascot (at most once per minute).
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

function markDirty(doc: Doc, text: string) {
  const savedStr = doc.saved.toString();
  const dirty = doc.eol !== doc.savedEol || text.length !== savedStr.length || text !== savedStr;
  const tab = getState().tabs[doc.path];
  if (tab && tab.dirty !== dirty) {
    setState((s) => (s.tabs[doc.path] ? { tabs: { ...s.tabs, [doc.path]: { ...s.tabs[doc.path], dirty } } } : {}));
  }
}

// ---------- Preview & autosave ----------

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

// ---------- Languages, indent, EOL, HEAD ----------

export function setDocLanguage(path: string, ext: string | null) {
  const doc = docs.get(path);
  if (!doc) return;
  doc.langFile = ext ? `berkas.${ext}` : null;
  const info = monacoLanguageFor(doc.langFile ?? basename(doc.path));
  doc.langId = info.id;
  doc.langName = info.name;
  doc.monacoLangId = info.monacoId;
  doc.lsp = null;
  doc.lspName = undefined;
  if (monacoApi && doc.model && !doc.model.isDisposed()) {
    monacoApi.editor.setModelLanguage(doc.model, syncFallbackMonacoLang(info.monacoId));
    if (info.extScope || builtinTextmateFor(info.monacoId)) {
      ensureTextmateLanguage(doc, info);
    }
    void import("./monacoLsp")
      .then((m) => {
        m.detachLspForPath(path);
        return m.attachLspForDoc(doc);
      })
      .catch(() => {});
  }
  bumpDocMeta();
  const tab = getState().tabs[path];
  if (tab) setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], lang: info.name } } } : {}));
}

export function setDocIndent(path: string, tabSize: number, useSpaces: boolean, convert = false) {
  const doc = docs.get(path);
  if (!doc) return;
  const safeSize = [2, 4, 8].includes(tabSize) ? tabSize : 2;
  const unit = useSpaces ? " ".repeat(safeSize) : "\t";
  doc.indent = unit;
  doc.tabSize = safeSize;
  doc.indentManual = true;
  if (doc.model && !doc.model.isDisposed()) {
    doc.model.updateOptions({ tabSize: safeSize, insertSpaces: useSpaces });
  }
  if (convert) {
    const before = getDocText(doc);
    const lines = before.split("\n");
    let changed = false;
    const nextLines = lines.map((line) => {
      const m = /^[ \t]+/.exec(line);
      if (!m) return line;
      const lead = m[0];
      const nextLead = useSpaces
        ? lead.replace(/\t/g, " ".repeat(safeSize))
        : (() => {
            const spaces = lead.replace(/\t/g, " ".repeat(safeSize));
            return "\t".repeat(Math.floor(spaces.length / safeSize)) + " ".repeat(spaces.length % safeSize);
          })();
      if (nextLead !== lead) {
        changed = true;
        return nextLead + line.slice(lead.length);
      }
      return line;
    });
    if (changed) {
      applyFullText(doc, nextLines.join("\n"), { addToUndo: true, remote: false });
      markDirty(doc, getDocText(doc));
    }
  }
  bumpDocMeta();
}

export function setDocEol(path: string, eol: "lf" | "crlf") {
  const doc = docs.get(path);
  if (!doc || doc.eol === eol) return;
  doc.eol = eol;
  markDirty(doc, getDocText(doc));
  bumpDocMeta();
}

export function reattachLsp() {
  if (hasDom()) {
    void import("./monacoLsp").then((m) => m.reattachAllLsp()).catch(() => {});
  }
  bumpDocMeta();
}

export function redetectLanguages() {
  let changed = false;
  for (const doc of docs.values()) {
    if (doc.langFile) continue;
    const info = monacoLanguageFor(basename(doc.path));
    if (info.id === doc.langId && info.name === doc.langName && info.monacoId === doc.monacoLangId) continue;
    changed = true;
    doc.langId = info.id;
    doc.langName = info.name;
    doc.monacoLangId = info.monacoId;
    if (monacoApi && doc.model && !doc.model.isDisposed()) {
      monacoApi.editor.setModelLanguage(doc.model, syncFallbackMonacoLang(info.monacoId));
      if (info.extScope || builtinTextmateFor(info.monacoId)) {
        ensureTextmateLanguage(doc, info);
      }
    }
    const tab = getState().tabs[doc.path];
    if (tab) setState((s) => (s.tabs[doc.path] ? { tabs: { ...s.tabs, [doc.path]: { ...s.tabs[doc.path], lang: info.name } } } : {}));
  }
  if (changed) bumpDocMeta();
}

async function loadHead(doc: Doc) {
  const root = getState().root;
  if (!root || !getState().git?.is_repo || !isInside(root, doc.path)) {
    doc.head = null;
  } else {
    try {
      doc.head = await api.gitHead(root, doc.path);
    } catch {
      doc.head = null;
    }
  }
  if (hasDom()) {
    void import("./monacoDecorations").then((m) => m.refreshMonacoDecorations(doc.path)).catch(() => {});
  }
}

export function refreshHeads() {
  for (const d of docs.values()) void loadHead(d);
}

// ---------- Open / view attach / settings ----------

export function openDocument(rawPath: string): Promise<Doc> {
  const path = normDocPath(rawPath);
  const existing = docs.get(path);
  if (existing) return Promise.resolve(existing);
  let p = opening.get(path);
  if (!p) {
    const gen = (openGen.get(path) ?? 0) + 1;
    openGen.set(path, gen);
    const req = loadDocument(path, gen).finally(() => {
      if (opening.get(path) === req) opening.delete(path);
    });
    p = req;
    opening.set(path, req);
  }
  return p;
}

async function loadDocument(path: string, gen: number): Promise<Doc> {
  const collabPath = toCollabPath(path);
  let file: { content: string; mtime_ms: number; eol: "lf" | "crlf" } | null = null;
  try {
    file = await api.readText(path);
  } catch (err) {
    const fallback = useCollabStore.getState().connected ? getLiveShareDoc(collabPath) : undefined;
    if (!fallback) throw err;
  }
  const again = docs.get(path);
  if (again) return again;
  if (hasDom() && !monacoApi) await ensureMonaco();
  const againAfterMonaco = docs.get(path);
  if (againAfterMonaco) return againAfterMonaco;

  const collab = useCollabStore.getState();
  const collabDoc = collab.connected ? getLiveShareDoc(collabPath) : undefined;
  const useCollab = !!collabDoc && (collab.role === "guest" || collabDoc.version > 0 || !file);
  const content = (useCollab ? collabDoc.content : file!.content).replace(/\r\n/g, "\n");
  const info = monacoLanguageFor(basename(path));
  const eol = file?.eol ?? "lf";
  const doc: Doc = {
    path,
    saved: makeSaved(content),
    savedEol: eol,
    mtime: file?.mtime_ms ?? 0,
    eol,
    langId: info.id,
    langName: info.name,
    monacoLangId: info.monacoId,
    model: null,
    viewStates: [null, null],
    scroll: [0, 0],
    head: undefined,
    lsp: null,
    lspGroup: 0,
    indent: detectIndent(content, basename(path)),
  };
  if (openGen.get(path) !== gen) return doc;
  buffers.set(doc, { value: content });
  if (monacoApi) {
    doc.model = createDocModel(doc, content, info);
  }
  docs.set(path, doc);
  void loadHead(doc);
  if (hasDom() && monacoApi && doc.model) {
    void import("./monacoLsp").then((m) => m.attachLspForDoc(doc)).catch(() => {});
  }
  emitDoc({ type: "open", doc });
  bumpDocMeta();
  return doc;
}

export function attachView(group: number, view: EditorInstance | null) {
  views[group] = view;
  if (!view) shown[group] = null;
}

export function detachFromView(group: number, path: string | null) {
  const v = views[group];
  if (!v || !path) return;
  const d = docs.get(path);
  if (!d) return;
  if (shown[group] === path) {
    const other = group === 0 ? 1 : 0;
    if (d.lsp && d.lspGroup === group && views[other] && shown[other] === path) {
      d.lspGroup = other;
    }
    d.viewStates[group] = v.saveViewState();
    d.scroll[group] = v.getScrollTop();
  }
  shown[group] = null;
}

export function showInView(group: number, path: string) {
  const v = views[group];
  const d = docs.get(path);
  if (!v || !d) return;
  const already = shown[group] === path;
  if (d.lsp && d.lspGroup !== group && shown[d.lspGroup] !== path) {
    d.lspGroup = group;
  }
  if (monacoApi && (!d.model || d.model.isDisposed())) {
    d.model = createDocModel(d, getDocText(d), monacoLanguageFor(d.langFile ?? basename(d.path)));
  }
  if (!already && d.model && v.getModel() !== d.model) {
    v.setModel(d.model);
  }
  shown[group] = path;
  v.updateOptions(editorOptionsFromSettings());
  if (d.model) {
    const { tabSize, insertSpaces } = indentOptionsFor(d);
    d.model.updateOptions({ tabSize, insertSpaces });
  }
  if (!already) {
    const vs = d.viewStates[group];
    if (vs) v.restoreViewState(vs);
    else if (d.scroll[group] > 0) v.setScrollTop(d.scroll[group]);
  }
  if (getState().focusedGroup === group && isLiveShareConnected()) {
    const pos = v.getPosition();
    if (pos) sendPresence(toCollabPath(path), pos.lineNumber, pos.column);
  }
  void import("../debug/debug").then((m) => m.onEditorShown(group, path)).catch(() => {});
  if (hasDom()) {
    void import("./monacoDecorations").then((m) => m.refreshMonacoDecorations(path)).catch(() => {});
  }
}

export function applyEditorSettings() {
  syncThemeFn?.();
  const opts = editorOptionsFromSettings();
  for (const v of views) {
    v?.updateOptions(opts);
  }
  if (hasDom()) {
    void import("./monacoDecorations").then((m) => m.refreshMonacoDecorations()).catch(() => {});
  }
  bumpDocMeta();
}

// ---------- Save / external reload / replace / close ----------

function withEol(doc: Doc, text: string) {
  return doc.eol === "crlf" ? text.replace(/\n/g, "\r\n") : text;
}

const saveQueues = new WeakMap<Doc, Promise<boolean>>();
const activeConflictDocs = new WeakSet<Doc>();

async function formatBeforeSave(doc: Doc) {
  try {
    const before = getDocText(doc);
    const { prettierParser, formatWithPrettier, projectPrettierOptions } = await import("./prettierFormat");
    if (docs.get(doc.path) !== doc) return;
    const targetPath = doc.path;
    if (!prettierParser(targetPath)) return;
    const s = getState();
    const out = await formatWithPrettier(before, targetPath, { tabWidth: s.settings.tabSize, useTabs: false }, await projectPrettierOptions(s.root));
    if (docs.get(doc.path) !== doc || out == null || out === before) return;
    if (getDocText(doc) !== before) return;
    const savedViews = viewsShowing(doc.path).map((v) => ({ v, pos: v.getPosition(), sels: v.getSelections(), scrollTop: v.getScrollTop() }));
    applyFullText(doc, out, { addToUndo: true, remote: false });
    for (const sv of savedViews) {
      const model = sv.v.getModel();
      if (!model || model.isDisposed()) continue;
      if (sv.sels?.length) {
        const clamped = sv.sels.map((sel) => {
          const sl = Math.min(Math.max(1, sel.selectionStartLineNumber), model.getLineCount());
          const el = Math.min(Math.max(1, sel.positionLineNumber), model.getLineCount());
          return {
            selectionStartLineNumber: sl,
            selectionStartColumn: Math.min(Math.max(1, sel.selectionStartColumn), model.getLineMaxColumn(sl)),
            positionLineNumber: el,
            positionColumn: Math.min(Math.max(1, sel.positionColumn), model.getLineMaxColumn(el)),
          };
        });
        sv.v.setSelections(clamped);
      } else if (sv.pos) {
        const ln = Math.min(Math.max(1, sv.pos.lineNumber), model.getLineCount());
        sv.v.setPosition({ lineNumber: ln, column: Math.min(Math.max(1, sv.pos.column), model.getLineMaxColumn(ln)) });
      }
      sv.v.setScrollTop(sv.scrollTop);
    }
  } catch {
    /* syntax error: save raw content */
  }
}

async function runSaveDocument(doc: Doc, opts: { quiet?: boolean; force?: boolean } = {}): Promise<boolean> {
  if (docs.get(doc.path) !== doc) return false;
  if (getState().settings.formatOnSave && !opts.quiet) {
    await formatBeforeSave(doc);
    if (docs.get(doc.path) !== doc) return false;
  }
  const text = getDocText(doc);
  const tab = getState().tabs[doc.path];
  if (tab?.conflict && !opts.force) {
    if (opts.quiet) return false;
    const { resolveConflict } = await import("../app/conflicts");
    activeConflictDocs.add(doc);
    try {
      return await resolveConflict(doc.path);
    } finally {
      activeConflictDocs.delete(doc);
    }
  }
  try {
    if (!opts.force) {
      let checkedPath = doc.path;
      let disk = await api.mtime(checkedPath).catch(() => 0);
      if (docs.get(doc.path) !== doc) return false;
      if (doc.path !== checkedPath) {
        checkedPath = doc.path;
        disk = await api.mtime(checkedPath).catch(() => 0);
        if (docs.get(doc.path) !== doc) return false;
      }
      if (disk && doc.mtime && disk > doc.mtime + 1) {
        const curPath = doc.path;
        setState((s) => (s.tabs[curPath] ? { tabs: { ...s.tabs, [curPath]: { ...s.tabs[curPath], conflict: true } } } : {}));
        if (opts.quiet) return false;
        const { resolveConflict } = await import("../app/conflicts");
        activeConflictDocs.add(doc);
        try {
          return await resolveConflict(curPath);
        } finally {
          activeConflictDocs.delete(doc);
        }
      }
    }
    let writePath = doc.path;
    let mtime = await api.writeText(writePath, withEol(doc, text));
    if (docs.get(doc.path) !== doc) return false;
    if (doc.path !== writePath) {
      writePath = doc.path;
      mtime = await api.writeText(writePath, withEol(doc, text));
      if (docs.get(doc.path) !== doc) return false;
    }
    doc.saved = makeSaved(text);
    doc.savedEol = doc.eol;
    doc.mtime = mtime;
    markDirty(doc, getDocText(doc));
    setState((s) => (s.tabs[writePath] ? { tabs: { ...s.tabs, [writePath]: { ...s.tabs[writePath], conflict: false, missing: false } } } : {}));
    emitDoc({ type: "save", path: writePath });
    if (hasDom()) {
      void import("./monacoLsp").then((m) => m.notifyLspSave(writePath)).catch(() => {});
      void import("./monacoDecorations").then((m) => m.refreshMonacoDecorations(writePath, { reloadBlame: true })).catch(() => {});
    }
    A.afterSave(writePath, opts.quiet);
    if (!opts.quiet) void import("../components/PenguinMascot").then((m) => m.flashPenguin("jempol", 2500));
    return true;
  } catch (e) {
    toast(tl("Gagal menyimpan {name}: {error}", { name: basename(doc.path), error: errMsg(e) }), "error");
    return false;
  }
}

export function saveDocument(path: string, opts: { quiet?: boolean; force?: boolean } = {}): Promise<boolean> {
  const doc = docs.get(path);
  if (!doc) return Promise.resolve(false);
  if (opts.force && activeConflictDocs.has(doc)) {
    return runSaveDocument(doc, opts);
  }
  const prev = saveQueues.get(doc) ?? Promise.resolve(true);
  const next = prev.then(
    () => runSaveDocument(doc, opts),
    () => runSaveDocument(doc, opts)
  );
  saveQueues.set(doc, next);
  return next;
}

export async function externalChange(path: string): Promise<"reloaded" | "conflict" | "same" | "missing"> {
  const doc = docs.get(path);
  if (!doc) return "same";
  let file;
  try {
    file = await api.readText(path);
  } catch {
    if (docs.get(path) !== doc) return "same";
    setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], missing: true } } } : {}));
    return "missing";
  }
  if (docs.get(path) !== doc) return "same";
  const incoming = file.content.replace(/\r\n/g, "\n");
  if (incoming === doc.saved.toString()) {
    doc.mtime = file.mtime_ms;
    return "same";
  }
  const tab = getState().tabs[path];
  if (!tab) return "same";
  if (tab.dirty) {
    setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: true } } } : {}));
    return "conflict";
  }
  replaceAll(doc, incoming, { preserveUnmounted: true });
  doc.saved = makeSaved(incoming);
  doc.mtime = file.mtime_ms;
  doc.eol = file.eol;
  doc.savedEol = file.eol;
  markDirty(doc, incoming);
  bumpDocMeta();
  return "reloaded";
}

export function replaceAll(doc: Doc, text: string, opts?: { preserveUnmounted?: boolean }) {
  const normalized = text.replace(/\r\n/g, "\n");
  applyFullText(doc, normalized, { addToUndo: true, remote: false, preserveUnmounted: opts?.preserveUnmounted });
  const cur = getDocText(doc);
  markDirty(doc, cur);
  emitDoc({ type: "replace", path: doc.path, text: normalized });
}

export function editDocumentText(path: string, text: string) {
  const d = docs.get(path);
  if (!d) return;
  replaceAll(d, text);
}

export function setDocumentText(path: string, text: string) {
  const d = docs.get(path);
  if (d) replaceAll(d, text);
}

export function discardChanges(path: string) {
  const d = docs.get(path);
  if (!d) return;
  d.eol = d.savedEol;
  replaceAll(d, d.saved.toString());
  bumpDocMeta();
}

export async function reloadFromDisk(path: string) {
  const d = docs.get(path);
  if (!d) return;
  const file = await api.readText(path);
  if (docs.get(path) !== d) return;
  const text = file.content.replace(/\r\n/g, "\n");
  replaceAll(d, text, { preserveUnmounted: true });
  d.saved = makeSaved(text);
  d.mtime = file.mtime_ms;
  d.eol = file.eol;
  d.savedEol = file.eol;
  markDirty(d, text);
  bumpDocMeta();
  setState((s) => (s.tabs[path] ? { tabs: { ...s.tabs, [path]: { ...s.tabs[path], conflict: false, missing: false } } } : {}));
}

export function closeDocument(rawPath: string) {
  const path = normDocPath(rawPath);
  openGen.set(path, (openGen.get(path) ?? 0) + 1);
  opening.delete(path);
  const d = docs.get(path);
  docs.delete(path);
  for (let g = 0; g < shown.length; g++) {
    if (shown[g] === path) shown[g] = null;
  }
  if (d) {
    if (hasDom()) {
      void import("./monacoLsp").then((m) => m.detachLspForPath(path)).catch(() => {});
    }
    disposeDocModel(d);
    buffers.delete(d);
  }
  emitDoc({ type: "close", path });
  clearTimeout(previewTimers.get(path));
  previewTimers.delete(path);
  clearTimeout(autoSaveTimers.get(path));
  autoSaveTimers.delete(path);
  clearProblemsOf(path);
}

export function moveGroupState(path: string, from: number, to: number) {
  const d = docs.get(path);
  if (!d || from === to) return;
  const v = views[from];
  const wasShown = !!(v && shown[from] === path);
  if (wasShown && !d.viewStates[to]) {
    d.viewStates[to] = v!.saveViewState();
    d.scroll[to] = v!.getScrollTop();
  } else if (d.viewStates[from] && !d.viewStates[to]) {
    d.viewStates[to] = d.viewStates[from];
    d.scroll[to] = d.scroll[from];
  }
  if (wasShown) shown[from] = null;
  d.viewStates[from] = null;
  if (d.lspGroup === from) d.lspGroup = to;
}

export function forgetGroupState(group: number, path: string) {
  const d = docs.get(path);
  if (!d) return;
  const other = group === 0 ? 1 : 0;
  if (d.lspGroup === group && (d.viewStates[other] || shown[other] === path || getState().groups[other]?.tabs.includes(path))) {
    d.lspGroup = other;
  }
  d.viewStates[group] = null;
}

export function renameDocument(rawOldPath: string, rawNewPath: string) {
  const oldPath = normDocPath(rawOldPath);
  const newPath = normDocPath(rawNewPath);
  if (oldPath === newPath) return;
  const d = docs.get(oldPath);
  if (!d) return;
  const curText = getDocText(d);
  const mountedGroups: { group: number; viewState: Monaco.editor.ICodeEditorViewState | null }[] = [];
  for (let g = 0; g < shown.length; g++) {
    if (shown[g] === oldPath) {
      mountedGroups.push({ group: g, viewState: views[g]?.saveViewState() ?? null });
    }
  }
  docs.delete(oldPath);
  d.path = newPath;
  docs.set(newPath, d);
  for (let g = 0; g < shown.length; g++) if (shown[g] === oldPath) shown[g] = newPath;
  for (const timers of [previewTimers, autoSaveTimers]) {
    const t = timers.get(oldPath);
    if (t === undefined) continue;
    clearTimeout(t);
    timers.delete(oldPath);
    if (timers === autoSaveTimers) scheduleAutoSave(newPath);
  }
  clearProblemsOf(oldPath);
  const renameLangInfo = d.langFile ? monacoLanguageFor(d.langFile) : monacoLanguageFor(basename(newPath));
  if (!d.langFile) {
    d.langId = renameLangInfo.id;
    d.langName = renameLangInfo.name;
    d.monacoLangId = renameLangInfo.monacoId;
  }
  // Recreate Monaco model at the new URI (URI is immutable on ITextModel).
  if (monacoApi) {
    disposeDocModel(d);
    buffers.set(d, { value: curText });
    d.model = createDocModel(d, curText, renameLangInfo);
    for (const m of mountedGroups) {
      const v = views[m.group];
      if (v && d.model) {
        v.setModel(d.model);
        if (m.viewState) v.restoreViewState(m.viewState);
      }
    }
    void import("./monacoLsp")
      .then((m) => {
        m.detachLspForPath(oldPath);
        return m.attachLspForDoc(d);
      })
      .catch(() => {});
  } else {
    buffers.set(d, { value: curText });
  }
  // Migrate debugger breakpoints cleanly to the new path.
  void import("../debug/state").then(({ dbg, setDbg }) => {
    const bps = dbg().breakpoints[oldPath];
    if (!bps) return;
    setDbg((s) => {
      const breakpoints = { ...s.breakpoints, [newPath]: bps };
      delete breakpoints[oldPath];
      return { breakpoints };
    });
    if (bps.length) {
      void import("../debug/debug").then((m) => {
        m.setBreakpoints(oldPath, []);
        setDbg((s) => {
          const breakpoints = { ...s.breakpoints };
          delete breakpoints[oldPath];
          return { breakpoints };
        });
        m.setBreakpoints(newPath, [...(dbg().breakpoints[newPath] ?? bps)]);
      });
    }
  });
  d.lsp = null;
  d.lspName = undefined;
  bumpDocMeta();
  void loadHead(d);
  emitDoc({ type: "rename", from: oldPath, to: newPath });
}

export function selectionText(group: number): string {
  const v = views[group];
  const model = v?.getModel();
  if (!v || !model) return "";
  const sels = v.getSelections();
  if (!sels?.length) return "";
  return sels.map((r) => model.getValueInRange(r)).join("\n");
}

export function selectionInfo(group: number): { text: string; from: number; to: number } | null {
  const v = views[group];
  const model = v?.getModel();
  const sel = v?.getSelection();
  if (!v || !model || !sel || sel.isEmpty()) return null;
  return {
    text: model.getValueInRange(sel),
    from: sel.startLineNumber,
    to: sel.endLineNumber,
  };
}

export function revealPosition(group: number, line: number, col = 1, len = 0) {
  const v = views[group];
  const model = v?.getModel();
  if (!v || !model) return;
  const ln = Math.min(Math.max(1, line), model.getLineCount());
  const maxCol = model.getLineMaxColumn(ln);
  const startCol = Math.min(Math.max(1, col), maxCol);
  const endCol = Math.min(startCol + Math.max(0, len), maxCol);
  v.setSelection({ startLineNumber: ln, startColumn: startCol, endLineNumber: ln, endColumn: endCol });
  v.revealLineInCenter(ln);
  v.focus();
  if (shown[group]) pushNav(shown[group]!, group, ln);
}

export function insertAtCursor(group: number, text: string) {
  const v = views[group];
  const sel = v?.getSelection();
  if (!v || !sel) return false;
  v.executeEdits("insert", [{ range: sel, text, forceMoveMarkers: true }]);
  v.focus();
  return true;
}

export function focusEditor(group: number) {
  views[group]?.focus();
}

export function docsUnder(dir: string): string[] {
  return [...docs.keys()].filter((p) => p === dir || p.startsWith(dir + "/"));
}

// ---------- External text edits (extension host) ----------

export interface WireEdit {
  range: { s: Pos0; e: Pos0 };
  newText: string;
}

function offsetIn(text: string, lineStarts: number[], p: Pos0): number {
  const line = Math.min(Math.max(p.l, 0), lineStarts.length - 1);
  const start = lineStarts[line];
  const end = line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
  return Math.min(start + Math.max(p.c, 0), end);
}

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

export async function applyTextEdits(rawPath: string, edits: WireEdit[]): Promise<boolean> {
  const path = normDocPath(rawPath);
  const d = docs.get(path);
  if (d) {
    if (d.model && !d.model.isDisposed()) {
      const model = d.model;
      const lineCount = model.getLineCount();
      const ops: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
      const sorted = [...edits].sort((a, b) => a.range.s.l - b.range.s.l || a.range.s.c - b.range.s.c || a.range.e.l - b.range.e.l || a.range.e.c - b.range.e.c);
      let prevEndOff = -1;
      for (const e of sorted) {
        const sl = Math.min(Math.max(1, e.range.s.l + 1), lineCount);
        const el = Math.min(Math.max(sl, e.range.e.l + 1), lineCount);
        const sc = Math.min(Math.max(1, e.range.s.c + 1), model.getLineMaxColumn(sl));
        const ec = Math.min(Math.max(el === sl ? sc : 1, e.range.e.c + 1), model.getLineMaxColumn(el));
        const startOff = model.getOffsetAt({ lineNumber: sl, column: sc });
        const endOff = model.getOffsetAt({ lineNumber: el, column: ec });
        if (startOff < prevEndOff) continue;
        prevEndOff = endOff;
        ops.push({
          range: { startLineNumber: sl, startColumn: sc, endLineNumber: el, endColumn: ec },
          text: e.newText.replace(/\r\n/g, "\n"),
          forceMoveMarkers: true,
        });
      }
      if (ops.length) {
        const activeView = viewsShowing(path)[0];
        const beforeSels = activeView?.getSelections() ?? [];
        model.pushEditOperations(beforeSels, ops, () => null);
        emitDoc({ type: "replace", path: d.path, text: model.getValue() });
      }
      return true;
    }
    const cur = getDocText(d);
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

export function setSelectionsAt(path: string, sels: Selection0[]) {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  const model = v?.getModel();
  if (!v || !model || !sels.length) return;
  const clamp = (p: Pos0) => {
    const ln = Math.min(Math.max(p.l + 1, 1), model.getLineCount());
    const col = Math.min(Math.max(p.c + 1, 1), model.getLineMaxColumn(ln));
    return { ln, col };
  };
  v.setSelections(
    sels.map((s) => {
      const a = clamp(s.anchor);
      const b = clamp(s.active);
      return {
        selectionStartLineNumber: a.ln,
        selectionStartColumn: a.col,
        positionLineNumber: b.ln,
        positionColumn: b.col,
      };
    })
  );
}

export function selectRangeIn(path: string, from: number, to: number): boolean {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  const model = v?.getModel();
  if (!v || !model) return false;
  const len = model.getValueLength();
  const a = model.getPositionAt(Math.max(0, Math.min(from, len)));
  const b = model.getPositionAt(Math.max(0, Math.min(to, len)));
  v.setSelection({
    startLineNumber: a.lineNumber,
    startColumn: a.column,
    endLineNumber: b.lineNumber,
    endColumn: b.column,
  });
  v.revealLineInCenter(a.lineNumber);
  return true;
}

export function selectionOf(path: string): { text: string; start: { line: number; character: number }; end: { line: number; character: number }; isEmpty: boolean } | null {
  const g = shown.findIndex((p) => p === path);
  const v = g >= 0 ? views[g] : null;
  const model = v?.getModel();
  const sel = v?.getSelection();
  if (!v || !model || !sel) return null;
  return {
    text: model.getValueInRange(sel),
    start: { line: sel.startLineNumber - 1, character: sel.startColumn - 1 },
    end: { line: sel.endLineNumber - 1, character: sel.endColumn - 1 },
    isEmpty: sel.isEmpty(),
  };
}

// Sync workspace diagnostics to backend so MCP/IDE diagnostic queries stay fresh.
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
          items.push({
            file,
            line: p.line,
            col: p.col,
            severity: p.severity === "error" || p.severity === "warning" || p.severity === "info" ? p.severity : "hint",
            message: p.message,
            source: p.source,
          });
          if (items.length >= 200) break;
        }
        if (items.length >= 200) break;
      }
      void api.setWorkspaceDiagnostics(cur.root, items).catch(() => {});
    }, 450);
  });
}

// ---------- Live Share sync ----------

function toCollabPath(path: string): string {
  const root = getState().root;
  return root && isInside(root, path) ? relative(root, path) : path;
}

function resolveCollabDoc(docPath: string): Doc | undefined {
  const direct = docs.get(docPath);
  if (direct) return direct;
  const root = getState().root;
  if (root && !/^([A-Za-z]:\/|\/)/.test(docPath)) {
    const abs = normalizePath(join(root, docPath));
    const byAbs = docs.get(abs);
    if (byAbs) return byAbs;
  }
  for (const d of docs.values()) {
    if (toCollabPath(d.path) === docPath) return d;
  }
  return undefined;
}

function applyRemoteDocText(doc: Doc, text: string) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (applyFullText(doc, normalized, { addToUndo: false, remote: true })) {
    markDirty(doc, getDocText(doc));
    emitDoc({ type: "replace", path: doc.path, text: normalized });
  }
}

function applyChangeSetJson(base: string, json: unknown): string | null {
  if (!Array.isArray(json)) return null;
  let pos = 0;
  let out = "";
  for (const part of json) {
    if (typeof part === "number") {
      if (part < 0 || pos + part > base.length) return null;
      out += base.slice(pos, pos + part);
      pos += part;
    } else if (Array.isArray(part) && typeof part[0] === "number") {
      const delLen = part[0];
      if (delLen < 0 || pos + delLen > base.length) return null;
      pos += delLen;
      if (part.length > 1) {
        out += part.slice(1).map(String).join("\n");
      }
    } else {
      return null;
    }
  }
  return pos === base.length ? out : null;
}

function applyRemoteDocChanges(doc: Doc, changes: unknown, fallbackContent?: string) {
  const cur = getDocText(doc);
  if (Array.isArray(changes) && changes.length > 0 && typeof changes[0] === "object" && changes[0] !== null && !Array.isArray(changes[0]) && "from" in changes[0]) {
    const ops = (changes as { from: number; to?: number; insert?: string }[])
      .map((op) => ({ from: op.from, to: op.to ?? op.from, insert: op.insert ?? "" }))
      .filter((op) => op.from >= 0 && op.to >= op.from && op.to <= cur.length)
      .sort((a, b) => b.from - a.from);
    if (ops.length > 0) {
      let next = cur;
      for (const op of ops) next = next.slice(0, op.from) + op.insert + next.slice(op.to);
      applyRemoteDocText(doc, next);
      return;
    }
  }
  const fromCs = applyChangeSetJson(cur, changes);
  if (fromCs !== null) {
    applyRemoteDocText(doc, fromCs);
    return;
  }
  if (typeof fallbackContent === "string") {
    applyRemoteDocText(doc, fallbackContent);
  }
}

onLiveShareDocEvent((ev) => {
  const doc = resolveCollabDoc(ev.docPath);
  if (!doc) return;
  if (ev.type === "snapshot" || ev.type === "conflict") {
    applyRemoteDocText(doc, ev.content);
  } else if (ev.type === "update") {
    applyRemoteDocChanges(doc, ev.changes, ev.content);
  }
});

let prevCollabConnected = false;
useCollabStore.subscribe((st) => {
  if (st.connected && !prevCollabConnected && st.role === "host") {
    for (const d of docs.values()) {
      const cp = toCollabPath(d.path);
      if (!hasLiveShareDoc(cp)) {
        sendDocSnapshot(cp, getDocText(d));
      }
    }
  }
  prevCollabConnected = st.connected;
});

/** Test-only helper to inspect or reset internal state cleanly. */
export const _internal = {
  createDocModel,
  disposeDocModel,
  setSuppressDocChange(v: boolean) {
    suppressDocChange = v;
  },
};
