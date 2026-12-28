// Resolver konflik merge Git 3-arah inline untuk CodeMirror 6:
// mendeteksi marker `<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`, menyorot blok Current vs Incoming,
// dan menyediakan widget aksi (Accept Current | Accept Incoming | Accept Both | Resolve with AI).

import { ChangeSet, Facet, RangeSetBuilder, StateField, Text, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { tl } from "../i18n";
import { toast } from "../state/store";

export type MergeConflictChoice = "current" | "incoming" | "both";

export interface MergeConflictBlock {
  /** Indeks blok konflik (berbasis 0) di dokumen. */
  index: number;
  /** Rentang penuh blok konflik (dari awal baris `<<<<<<<` sampai akhir baris `>>>>>>>`). */
  from: number;
  to: number;
  /** Nomor baris berbasis 1 untuk setiap marker. */
  startLine: number;
  baseLine: number | null;
  sepLine: number;
  endLine: number;
  currentLabel: string;
  incomingLabel: string;
  /** Rentang isi Current (tanpa marker). */
  currentFrom: number;
  currentTo: number;
  currentText: string;
  /** Isi leluhur bersama bila Git memakai `merge.conflictstyle = diff3`. */
  baseText: string | null;
  /** Rentang isi Incoming (tanpa marker). */
  incomingFrom: number;
  incomingTo: number;
  incomingText: string;
}

export interface MergeConflictResolveContext {
  block: MergeConflictBlock;
  filePath?: string;
  documentText: string;
  view: EditorView;
}

export type MergeConflictAiResolver = (ctx: MergeConflictResolveContext) => Promise<string | null | undefined>;

export interface MergeConflictOptions {
  /** Callback resolver AI untuk tombol "Resolve with AI" (disambungkan pada tahap integrasi). */
  onResolveWithAi?: MergeConflictAiResolver;
  /** Path berkas (atau fungsi pengambil path) untuk diteruskan ke resolver AI. */
  filePath?: string | (() => string | undefined);
}

/** Facet konfigurasi resolver AI agar dapat disambungkan terpisah dari ekstensi utama. */
export const mergeConflictAiResolver = Facet.define<MergeConflictAiResolver | null, MergeConflictAiResolver | null>({
  combine: (values) => values.find((v) => typeof v === "function") ?? null,
});

const mergeConflictPath = Facet.define<string | (() => string | undefined) | undefined, (() => string | undefined) | undefined>({
  combine: (values) => {
    for (let i = values.length - 1; i >= 0; i--) {
      const v = values[i];
      if (v !== undefined) return typeof v === "function" ? v : () => v;
    }
    return undefined;
  },
});

const START_RE = /^<{7}(?:\s(.*))?$/;
const BASE_RE = /^\|{7}(?:\s(.*))?$/;
const SEP_RE = /^={7}\s*$/;
const END_RE = /^>{7}(?:\s(.*))?$/;

function toText(doc: Text | string): Text {
  return typeof doc === "string" ? Text.of(doc.replace(/\r\n/g, "\n").split("\n")) : doc;
}

/** Deteksi seluruh blok konflik merge Git (`<<<<<<<` .. `=======` .. `>>>>>>>`) di dokumen. */
export function findMergeConflicts(docOrText: Text | string): MergeConflictBlock[] {
  const doc = toText(docOrText);
  const blocks: MergeConflictBlock[] = [];
  let startLine = -1;
  let currentLabel = "";
  let baseLine: number | null = null;
  let sepLine = -1;

  for (let ln = 1; ln <= doc.lines; ln++) {
    const text = doc.line(ln).text;
    const sm = START_RE.exec(text);
    if (sm) {
      startLine = ln;
      currentLabel = (sm[1] ?? "").trim();
      baseLine = null;
      sepLine = -1;
      continue;
    }
    if (startLine < 0) continue;

    if (sepLine < 0) {
      if (baseLine === null && BASE_RE.test(text)) {
        baseLine = ln;
        continue;
      }
      if (SEP_RE.test(text)) {
        sepLine = ln;
      }
      continue;
    }

    const em = END_RE.exec(text);
    if (em) {
      const startObj = doc.line(startLine);
      const endObj = doc.line(ln);
      const sepObj = doc.line(sepLine);
      const curEndLine = (baseLine ?? sepLine) - 1;
      const currentFrom = startLine + 1 <= curEndLine ? doc.line(startLine + 1).from : startObj.to;
      const currentTo = startLine + 1 <= curEndLine ? doc.line(curEndLine).to : startObj.to;
      const currentText = startLine + 1 <= curEndLine ? doc.sliceString(currentFrom, currentTo) : "";

      let baseText: string | null = null;
      if (baseLine !== null) {
        const baseEnd = sepLine - 1;
        baseText = baseLine + 1 <= baseEnd ? doc.sliceString(doc.line(baseLine + 1).from, doc.line(baseEnd).to) : "";
      }

      const incStart = sepLine + 1;
      const incEnd = ln - 1;
      const incomingFrom = incStart <= incEnd ? doc.line(incStart).from : sepObj.to;
      const incomingTo = incStart <= incEnd ? doc.line(incEnd).to : sepObj.to;
      const incomingText = incStart <= incEnd ? doc.sliceString(incomingFrom, incomingTo) : "";

      blocks.push({
        index: blocks.length,
        from: startObj.from,
        to: endObj.to,
        startLine,
        baseLine,
        sepLine,
        endLine: ln,
        currentLabel,
        incomingLabel: (em[1] ?? "").trim(),
        currentFrom,
        currentTo,
        currentText,
        baseText,
        incomingFrom,
        incomingTo,
        incomingText,
      });
      startLine = -1;
      baseLine = null;
      sepLine = -1;
    }
  }
  return blocks;
}

export function hasMergeConflicts(docOrText: Text | string): boolean {
  return findMergeConflicts(docOrText).length > 0;
}

/** Hitung perubahan dokumen untuk menyelesaikan satu blok konflik. */
export function conflictReplacement(docOrText: Text | string, block: MergeConflictBlock, choice: MergeConflictChoice | { text: string }): { from: number; to: number; insert: string } {
  const doc = toText(docOrText);
  let insert: string;
  if (typeof choice === "object") {
    insert = choice.text.replace(/\r\n/g, "\n");
  } else if (choice === "current") {
    insert = block.currentText;
  } else if (choice === "incoming") {
    insert = block.incomingText;
  } else {
    insert = [block.currentText, block.incomingText].filter((s) => s.length > 0).join("\n");
  }

  if (insert === "") {
    if (block.to < doc.length) return { from: block.from, to: block.to + 1, insert: "" };
    if (block.from > 0) return { from: block.from - 1, to: block.to, insert: "" };
  }
  return { from: block.from, to: block.to, insert };
}

/** Cari blok konflik yang paling cocok saat dokumen mungkin sudah bergeser (mis. menunggu AI). */
function locateBlock(doc: Text, target: MergeConflictBlock): MergeConflictBlock | null {
  const all = findMergeConflicts(doc);
  const sameContent = (b: MergeConflictBlock) =>
    b.currentText === target.currentText &&
    b.incomingText === target.incomingText &&
    b.currentLabel === target.currentLabel &&
    b.incomingLabel === target.incomingLabel;
  const exact = all.find((b) => b.from === target.from && b.to === target.to && sameContent(b));
  if (exact) return exact;
  const matches = all.filter(sameContent);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    return matches.reduce((best, cur) => (Math.abs(cur.from - target.from) < Math.abs(best.from - target.from) ? cur : best));
  }
  const atIndex = all[target.index];
  if (atIndex && atIndex.currentText === target.currentText && atIndex.incomingText === target.incomingText) return atIndex;
  return null;
}

/** Terapkan penyelesaian pada satu blok konflik di `EditorView` (mendukung Undo). */
export function applyMergeConflictResolution(view: EditorView, block: MergeConflictBlock, choice: MergeConflictChoice | { text: string }): boolean {
  const fresh = locateBlock(view.state.doc, block);
  if (!fresh) return false;
  const change = conflictReplacement(view.state.doc, fresh, choice);
  view.dispatch({ changes: change, userEvent: "mergeConflict.resolve" });
  return true;
}

/** Selesaikan semua blok konflik di dokumen sekaligus dalam satu transaksi Undo. */
export function resolveAllConflicts(view: EditorView, choice: MergeConflictChoice): number {
  const initial = findMergeConflicts(view.state.doc);
  if (!initial.length) return 0;
  let doc = view.state.doc;
  let composed = ChangeSet.empty(doc.length);
  // Proses dari belakang ke depan agar offset blok sebelumnya tidak bergeser dan hapus-baris kosong aman.
  for (let i = initial.length - 1; i >= 0; i--) {
    const blocks = findMergeConflicts(doc);
    const b = blocks[i];
    if (!b) continue;
    const spec = conflictReplacement(doc, b, choice);
    const step = ChangeSet.of(spec, doc.length);
    composed = composed.compose(step);
    doc = step.apply(doc);
  }
  view.dispatch({
    changes: composed,
    userEvent: "mergeConflict.resolveAll",
  });
  return initial.length;
}

/** Nomor baris (1-based) konflik berikutnya setelah `currentLine` (wrap ke awal bila perlu). */
export function nextConflictLine(docOrText: Text | string, currentLine: number): number | null {
  const blocks = findMergeConflicts(docOrText);
  if (!blocks.length) return null;
  const next = blocks.find((b) => b.startLine > currentLine);
  return (next ?? blocks[0]).startLine;
}

/** Nomor baris (1-based) konflik sebelumnya sebelum `currentLine` (wrap ke akhir bila perlu). */
export function prevConflictLine(docOrText: Text | string, currentLine: number): number | null {
  const blocks = findMergeConflicts(docOrText);
  if (!blocks.length) return null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].startLine < currentLine) return blocks[i].startLine;
  }
  return blocks[blocks.length - 1].startLine;
}

/** Selesaikan semua blok konflik di view memakai resolver AI yang terpasang. */
export async function resolveAllConflictsWithAi(view: EditorView): Promise<number> {
  const resolver = view.state.facet(mergeConflictAiResolver);
  if (!resolver) {
    toast(tl("Resolver AI untuk konflik belum terhubung."), "info");
    return 0;
  }
  const getPath = view.state.facet(mergeConflictPath);
  const initialPath = getPath?.();
  const initial = findMergeConflicts(view.state.doc);
  if (!initial.length) return 0;
  let resolved = 0;
  // Proses dari belakang ke depan agar blok berikutnya tidak bergeser secara tak terduga.
  for (let i = initial.length - 1; i >= 0; i--) {
    if (!view.dom.isConnected) break;
    if (initialPath !== undefined && view.state.facet(mergeConflictPath)?.() !== initialPath) break;
    const currentBlocks = findMergeConflicts(view.state.doc);
    const block = currentBlocks[i] ?? currentBlocks[currentBlocks.length - 1];
    if (!block) break;
    const result = await resolver({
      block,
      filePath: initialPath,
      documentText: view.state.doc.toString(),
      view,
    });
    if (result == null) break;
    if (!view.dom.isConnected) break;
    if (initialPath !== undefined && view.state.facet(mergeConflictPath)?.() !== initialPath) break;
    if (typeof result === "string") {
      if (applyMergeConflictResolution(view, block, { text: result })) resolved++;
    }
  }
  return resolved;
}

const decos = {
  startMarker: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-marker cm-mc-current-marker" } }),
  current: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-current" } }),
  baseMarker: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-marker cm-mc-base-marker" } }),
  base: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-base" } }),
  sepMarker: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-marker cm-mc-sep-marker" } }),
  incoming: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-incoming" } }),
  endMarker: Decoration.line({ attributes: { class: "cm-mc-line cm-mc-marker cm-mc-incoming-marker" } }),
};

class ConflictActionWidget extends WidgetType {
  constructor(readonly block: MergeConflictBlock) {
    super();
  }

  eq(other: ConflictActionWidget) {
    return (
      other.block.index === this.block.index &&
      other.block.from === this.block.from &&
      other.block.to === this.block.to &&
      other.block.baseLine === this.block.baseLine &&
      other.block.currentLabel === this.block.currentLabel &&
      other.block.incomingLabel === this.block.incomingLabel &&
      other.block.currentText === this.block.currentText &&
      other.block.baseText === this.block.baseText &&
      other.block.incomingText === this.block.incomingText
    );
  }

  toDOM(view: EditorView) {
    const bar = document.createElement("div");
    bar.className = "cm-mc-bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", tl("Selesaikan konflik merge"));

    const mkBtn = (label: string, cls: string, action: string, onClick: (btn: HTMLButtonElement) => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `cm-mc-btn ${cls}`;
      b.dataset.action = action;
      b.textContent = label;
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick(b);
      });
      return b;
    };

    const curLabel = this.block.currentLabel ? ` (${this.block.currentLabel})` : "";
    const incLabel = this.block.incomingLabel ? ` (${this.block.incomingLabel})` : "";

    const btnCurrent = mkBtn(`${tl("Pakai Current")}${curLabel}`, "is-current", "current", () => {
      applyMergeConflictResolution(view, this.block, "current");
    });
    const btnIncoming = mkBtn(`${tl("Pakai Incoming")}${incLabel}`, "is-incoming", "incoming", () => {
      applyMergeConflictResolution(view, this.block, "incoming");
    });
    const btnBoth = mkBtn(tl("Pakai Keduanya"), "is-both", "both", () => {
      applyMergeConflictResolution(view, this.block, "both");
    });

    let resolving = false;
    const btnAi = mkBtn(`✨ ${tl("Selesaikan dengan AI")}`, "is-ai", "ai", (btn) => {
      if (resolving) return;
      const resolver = view.state.facet(mergeConflictAiResolver);
      if (!resolver) {
        toast(tl("Resolver AI untuk konflik belum terhubung."), "info");
        return;
      }
      resolving = true;
      btn.disabled = true;
      btn.textContent = tl("Menyelesaikan…");
      const getPath = view.state.facet(mergeConflictPath);
      const initialPath = getPath?.();
      void resolver({
        block: this.block,
        filePath: initialPath,
        documentText: view.state.doc.toString(),
        view,
      })
        .then((result) => {
          if (
            typeof result === "string" &&
            view.dom.isConnected &&
            (initialPath === undefined || view.state.facet(mergeConflictPath)?.() === initialPath)
          ) {
            applyMergeConflictResolution(view, this.block, { text: result });
          }
        })
        .catch((err) => {
          toast(err instanceof Error ? err.message : String(err), "error");
        })
        .finally(() => {
          resolving = false;
          if (btn.isConnected) {
            btn.disabled = false;
            btn.textContent = `✨ ${tl("Selesaikan dengan AI")}`;
          }
        });
    });

    const sep1 = document.createElement("span");
    sep1.className = "cm-mc-sep";
    sep1.textContent = "|";
    const sep2 = sep1.cloneNode(true);
    const hasAi = Boolean(view.state.facet(mergeConflictAiResolver));
    if (hasAi) {
      const sep3 = sep1.cloneNode(true);
      bar.append(btnCurrent, sep1, btnIncoming, sep2, btnBoth, sep3, btnAi);
    } else {
      bar.append(btnCurrent, sep1, btnIncoming, sep2, btnBoth);
    }
    return bar;
  }

  ignoreEvent() {
    return true;
  }
}

function buildDecorations(doc: Text, blocks: MergeConflictBlock[]): DecorationSet {
  if (!blocks.length) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  for (const b of blocks) {
    const startObj = doc.line(b.startLine);
    builder.add(startObj.from, startObj.from, Decoration.widget({ widget: new ConflictActionWidget(b), block: true, side: -1 }));
    builder.add(startObj.from, startObj.from, decos.startMarker);

    const curEnd = (b.baseLine ?? b.sepLine) - 1;
    for (let ln = b.startLine + 1; ln <= curEnd; ln++) {
      const from = doc.line(ln).from;
      builder.add(from, from, decos.current);
    }

    if (b.baseLine !== null) {
      const baseFrom = doc.line(b.baseLine).from;
      builder.add(baseFrom, baseFrom, decos.baseMarker);
      for (let ln = b.baseLine + 1; ln <= b.sepLine - 1; ln++) {
        const from = doc.line(ln).from;
        builder.add(from, from, decos.base);
      }
    }

    const sepFrom = doc.line(b.sepLine).from;
    builder.add(sepFrom, sepFrom, decos.sepMarker);

    for (let ln = b.sepLine + 1; ln <= b.endLine - 1; ln++) {
      const from = doc.line(ln).from;
      builder.add(from, from, decos.incoming);
    }

    const endFrom = doc.line(b.endLine).from;
    builder.add(endFrom, endFrom, decos.endMarker);
  }
  return builder.finish();
}

export const mergeConflictField = StateField.define<{ blocks: MergeConflictBlock[]; decorations: DecorationSet }>({
  create(state) {
    const blocks = findMergeConflicts(state.doc);
    return { blocks, decorations: buildDecorations(state.doc, blocks) };
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.reconfigured) return value;
    const blocks = findMergeConflicts(tr.state.doc);
    return { blocks, decorations: buildDecorations(tr.state.doc, blocks) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
});

const mergeConflictTheme = EditorView.baseTheme({
  ".cm-mc-bar": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "4px",
    padding: "3px 8px",
    fontFamily: "var(--font-ui, system-ui, sans-serif)",
    fontSize: "11.5px",
    background: "var(--surface-2, rgba(30, 34, 46, 0.9))",
    borderTop: "1px solid var(--border, rgba(255, 255, 255, 0.1))",
    borderBottom: "1px solid var(--border, rgba(255, 255, 255, 0.08))",
  },
  ".cm-mc-btn": {
    border: "none",
    background: "transparent",
    color: "var(--fg-muted, #9aa4b8)",
    cursor: "pointer",
    padding: "1px 5px",
    borderRadius: "4px",
    fontSize: "11.5px",
    fontWeight: "600",
    lineHeight: "1.4",
  },
  ".cm-mc-btn:hover:not(:disabled)": {
    background: "var(--surface-hover, rgba(255, 255, 255, 0.08))",
    color: "var(--fg-strong, #ffffff)",
  },
  ".cm-mc-btn:disabled": {
    opacity: "0.55",
    cursor: "default",
  },
  ".cm-mc-btn.is-current": {
    color: "var(--git-add, #3fb950)",
  },
  ".cm-mc-btn.is-incoming": {
    color: "var(--accent, #58a6ff)",
  },
  ".cm-mc-btn.is-ai": {
    color: "var(--claude, #d2a8ff)",
  },
  ".cm-mc-sep": {
    color: "var(--fg-subtle, #6e7681)",
    userSelect: "none",
  },
  ".cm-mc-line.cm-mc-current": {
    backgroundColor: "color-mix(in srgb, var(--git-add, #2ea043) 14%, transparent)",
  },
  ".cm-mc-line.cm-mc-current-marker": {
    backgroundColor: "color-mix(in srgb, var(--git-add, #2ea043) 26%, transparent)",
    color: "var(--fg-muted, inherit)",
    fontWeight: "600",
  },
  ".cm-mc-line.cm-mc-base": {
    backgroundColor: "color-mix(in srgb, var(--warning, #d29922) 10%, transparent)",
  },
  ".cm-mc-line.cm-mc-base-marker, .cm-mc-line.cm-mc-sep-marker": {
    backgroundColor: "color-mix(in srgb, var(--fg-subtle, #8b949e) 16%, transparent)",
    color: "var(--fg-muted, inherit)",
  },
  ".cm-mc-line.cm-mc-incoming": {
    backgroundColor: "color-mix(in srgb, var(--accent, #388bfd) 14%, transparent)",
  },
  ".cm-mc-line.cm-mc-incoming-marker": {
    backgroundColor: "color-mix(in srgb, var(--accent, #388bfd) 26%, transparent)",
    color: "var(--fg-muted, inherit)",
    fontWeight: "600",
  },
});

/** Ekstensi CodeMirror untuk deteksi, highlight, dan widget resolusi konflik merge Git 3-arah. */
export function mergeConflictExtension(options: MergeConflictOptions = {}): Extension {
  const exts: Extension[] = [mergeConflictField, mergeConflictTheme];
  if (options.onResolveWithAi) exts.push(mergeConflictAiResolver.of(options.onResolveWithAi));
  if (options.filePath !== undefined) exts.push(mergeConflictPath.of(options.filePath));
  return exts;
}
