// Sorotan kemunculan simbol (document highlight).
// Langsung menyorot kemunculan kata yang sama secara lokal, lalu bila ada server bahasa
// meminta `textDocument/documentHighlight` untuk hasil yang lebih akurat (read/write).

import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField, type EditorState, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

export interface WordOccurrence {
  from: number;
  to: number;
}

export interface HighlightRange {
  from: number;
  to: number;
  /** 1 = text, 2 = read, 3 = write (LSP DocumentHighlightKind). */
  kind?: number;
}

const WORD = /[\p{L}\p{N}_$]/u;

/** Rentang kata di sekitar kursor (di dalam kata atau tepat di ujungnya). */
export function wordRangeAt(text: string, pos: number): (WordOccurrence & { word: string }) | null {
  const p = Math.max(0, Math.min(pos, text.length));
  const isWord = (i: number) => i >= 0 && i < text.length && WORD.test(text[i]);
  if (!isWord(p) && !isWord(p - 1)) return null;
  let from = p;
  let to = p;
  while (isWord(from - 1)) from--;
  while (isWord(to)) to++;
  if (to <= from) return null;
  return { from, to, word: text.slice(from, to) };
}

/** Semua kemunculan kata yang sama sebagai kata utuh. Hasil dibatasi `limit`. */
export function findWordOccurrences(text: string, pos: number, limit = 500): WordOccurrence[] {
  const cur = wordRangeAt(text, pos);
  if (!cur || limit <= 0) return [];
  const out: WordOccurrence[] = [];
  const isWord = (i: number) => i >= 0 && i < text.length && WORD.test(text[i]);
  let idx = text.indexOf(cur.word);
  while (idx >= 0 && out.length < limit) {
    const end = idx + cur.word.length;
    if (!isWord(idx - 1) && !isWord(end)) out.push({ from: idx, to: end });
    idx = text.indexOf(cur.word, idx + 1);
  }
  return out;
}

/** Posisi LSP 0-based → offset dokumen (dijepit ke batas). */
export function lspPositionToOffset(doc: Text, pos: { line: number; character: number }): number {
  const n = Math.min(Math.max(Math.trunc(pos.line), 0), doc.lines - 1);
  const line = doc.line(n + 1);
  return Math.min(line.from + Math.max(Math.trunc(pos.character), 0), line.to);
}

/** Normalisasi hasil `textDocument/documentHighlight` menjadi rentang offset. */
export function lspHighlightRanges(result: unknown, doc: Text): HighlightRange[] {
  if (!Array.isArray(result)) return [];
  const out: HighlightRange[] = [];
  for (const raw of result) {
    if (!raw || typeof raw !== "object") continue;
    const h = raw as { range?: unknown; kind?: unknown };
    if (!h.range || typeof h.range !== "object") continue;
    const r = h.range as { start?: { line?: unknown; character?: unknown }; end?: { line?: unknown; character?: unknown } };
    const sl = r.start?.line;
    const sc = r.start?.character;
    const el = r.end?.line;
    const ec = r.end?.character;
    if (typeof sl !== "number" || typeof sc !== "number" || typeof el !== "number" || typeof ec !== "number") continue;
    const from = lspPositionToOffset(doc, { line: sl, character: sc });
    const to = lspPositionToOffset(doc, { line: el, character: ec });
    if (to <= from) continue;
    out.push({ from, to, kind: typeof h.kind === "number" ? h.kind : 1 });
  }
  return out;
}

const setLspRanges = StateEffect.define<HighlightRange[] | null>();
const setLocalRanges = StateEffect.define<{ head: number; ranges: HighlightRange[] }>();
const occMark = Decoration.mark({ class: "cm-occurrence" });
const occCurrent = Decoration.mark({ class: "cm-occurrence cm-occurrence-current" });
const occWrite = Decoration.mark({ class: "cm-occurrence cm-occurrence-write" });

const SYNC_OCC_MAX_DOC = 80_000;
const OCC_VIEW_PAD = 4000;

function decoFromRanges(ranges: HighlightRange[], current: WordOccurrence | null): DecorationSet {
  if (!ranges.length) return Decoration.none;
  const out: Range<Decoration>[] = [];
  for (const r of ranges) {
    if (r.to <= r.from) continue;
    const isCur = current && r.from === current.from && r.to === current.to;
    const mark = r.kind === 3 ? occWrite : isCur ? occCurrent : occMark;
    out.push(mark.range(r.from, r.to));
  }
  return Decoration.set(out, true);
}

/** Baca kata di sekitar kursor hanya dari baris aktif (tanpa doc.toString()). */
function wordAtHeadLine(doc: Text, head: number): (WordOccurrence & { word: string }) | null {
  const line = doc.lineAt(Math.max(0, Math.min(head, doc.length)));
  const rel = wordRangeAt(line.text, head - line.from);
  if (!rel) return null;
  return { from: line.from + rel.from, to: line.from + rel.to, word: rel.word };
}

function scanLocalOccurrences(state: EditorState, ranges: readonly { from: number; to: number }[]): { head: number; ranges: HighlightRange[] } {
  const sel = state.selection.main;
  if (!sel.empty) return { head: sel.head, ranges: [] };
  const cur = wordAtHeadLine(state.doc, sel.head);
  if (!cur) return { head: sel.head, ranges: [] };
  const doc = state.doc;
  if (doc.length <= SYNC_OCC_MAX_DOC) {
    const text = doc.toString();
    const hits = findWordOccurrences(text, sel.head);
    return { head: sel.head, ranges: hits.map((h) => ({ from: h.from, to: h.to, kind: 1 })) };
  }
  const out: HighlightRange[] = [];
  const seen = new Set<number>();
  const isWord = (s: string, i: number) => i >= 0 && i < s.length && WORD.test(s[i]);
  for (const vr of ranges) {
    const from = Math.max(0, vr.from - OCC_VIEW_PAD);
    const to = Math.min(doc.length, vr.to + OCC_VIEW_PAD);
    const slice = doc.sliceString(from, to);
    let idx = slice.indexOf(cur.word);
    while (idx >= 0 && out.length < 500) {
      const end = idx + cur.word.length;
      const abs = from + idx;
      if (!seen.has(abs) && !isWord(slice, idx - 1) && !isWord(slice, end)) {
        seen.add(abs);
        out.push({ from: abs, to: abs + cur.word.length, kind: 1 });
      }
      idx = slice.indexOf(cur.word, idx + 1);
    }
  }
  return { head: sel.head, ranges: out };
}

interface OccState {
  lsp: HighlightRange[] | null;
  deco: DecorationSet;
}

const occurrencesField = StateField.define<OccState>({
  create(state) {
    if (state.doc.length > SYNC_OCC_MAX_DOC || !state.selection.main.empty) return { lsp: null, deco: Decoration.none };
    const cur = wordAtHeadLine(state.doc, state.selection.main.head);
    if (!cur) return { lsp: null, deco: Decoration.none };
    const hits = findWordOccurrences(state.doc.toString(), state.selection.main.head);
    return { lsp: null, deco: decoFromRanges(hits, cur) };
  },
  update(v, tr) {
    let lsp = v.lsp;
    let deco = v.deco;
    if (tr.docChanged && deco !== Decoration.none) {
      deco = deco.map(tr.changes);
    }
    let nextLocal: HighlightRange[] | null = null;
    let setLsp = false;
    for (const e of tr.effects) {
      if (e.is(setLspRanges)) {
        lsp = e.value;
        setLsp = true;
      } else if (e.is(setLocalRanges) && e.value.head === tr.state.selection.main.head) {
        nextLocal = e.value.ranges;
      }
    }
    if (setLsp && lsp) {
      return { lsp, deco: decoFromRanges(lsp, null) };
    }
    if (tr.selection || tr.docChanged) {
      lsp = null;
      if (!tr.state.selection.main.empty) return { lsp: null, deco: Decoration.none };
      // Small docs stay instant; large docs wait for the debounced ViewPlugin scan (zero main-thread freeze).
      if (tr.state.doc.length <= SYNC_OCC_MAX_DOC && nextLocal === null) {
        const cur = wordAtHeadLine(tr.state.doc, tr.state.selection.main.head);
        if (!cur) return { lsp: null, deco: Decoration.none };
        const hits = findWordOccurrences(tr.state.doc.toString(), tr.state.selection.main.head);
        return { lsp: null, deco: decoFromRanges(hits, cur) };
      }
      if (tr.docChanged && !wordAtHeadLine(tr.state.doc, tr.state.selection.main.head)) {
        return { lsp: null, deco: Decoration.none };
      }
      if (tr.selection && !tr.docChanged && nextLocal === null) {
        return { lsp: null, deco: Decoration.none };
      }
    }
    if (nextLocal !== null) {
      const cur = wordAtHeadLine(tr.state.doc, tr.state.selection.main.head);
      return { lsp, deco: decoFromRanges(nextLocal, cur) };
    }
    return { lsp, deco };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

const lspOccurrences = ViewPlugin.fromClass(
  class {
    timer = 0;
    localTimer = 0;
    seq = 0;
    destroyed = false;
    constructor(readonly view: EditorView) {
      this.scheduleLocal(0);
      this.schedule();
    }
    update(u: ViewUpdate) {
      if (u.selectionSet || u.docChanged || u.viewportChanged) {
        this.scheduleLocal(u.view.state.doc.length > SYNC_OCC_MAX_DOC ? 50 : 0);
      }
      if (u.selectionSet || u.docChanged) this.schedule();
    }
    scheduleLocal(ms: number) {
      clearTimeout(this.localTimer);
      if (this.destroyed) return;
      // Always defer asynchronously: synchronous dispatch inside ViewPlugin constructor/update throws in CM6.
      this.localTimer = window.setTimeout(() => {
        if (this.destroyed) return;
        const { state } = this.view;
        if (state.doc.length <= SYNC_OCC_MAX_DOC) return;
        const payload = scanLocalOccurrences(state, this.view.visibleRanges);
        this.view.dispatch({ effects: setLocalRanges.of(payload) });
      }, Math.max(0, ms));
    }
    schedule() {
      clearTimeout(this.timer);
      if (this.destroyed) return;
      this.timer = window.setTimeout(() => void this.fetch(), 140);
    }
    async fetch() {
      if (this.destroyed) return;
      const view = this.view;
      const sel = view.state.selection.main;
      if (!sel.empty) return;
      const plugin = LSPPlugin.get(view);
      const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
      if (!plugin || (caps && !caps.documentHighlightProvider)) return;
      const doc = view.state.doc;
      const head = sel.head;
      const mySeq = ++this.seq;
      try {
        plugin.client.sync();
        const res = await plugin.client.request<unknown, unknown>("textDocument/documentHighlight", {
          textDocument: { uri: plugin.uri },
          position: plugin.toPosition(head, doc),
        });
        if (this.destroyed || mySeq !== this.seq || view.state.doc !== doc) return;
        const cur = view.state.selection.main;
        if (!cur.empty || cur.head !== head) return;
        const ranges = lspHighlightRanges(res, doc);
        if (ranges.length) view.dispatch({ effects: setLspRanges.of(ranges) });
      } catch {
        /* server tidak mendukung documentHighlight: sorotan lokal tetap dipakai */
      }
    }
    destroy() {
      this.destroyed = true;
      this.seq++;
      clearTimeout(this.timer);
      clearTimeout(this.localTimer);
    }
  }
);

const occurrenceTheme = EditorView.theme({
  ".cm-occurrence": { backgroundColor: "color-mix(in srgb, var(--accent) 16%, transparent)", borderRadius: "2px" },
  ".cm-occurrence-current": { backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)" },
  ".cm-occurrence-write": { backgroundColor: "color-mix(in srgb, var(--warning, #f59e0b) 24%, transparent)", borderRadius: "2px" },
});

/** Ekstensi sorotan kemunculan (lokal + LSP). */
export function occurrencesHighlight(): Extension {
  return [occurrencesField, lspOccurrences, occurrenceTheme];
}
