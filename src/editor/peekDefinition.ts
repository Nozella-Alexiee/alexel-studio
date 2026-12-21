// Intip definisi (Peek Definition): tampilkan potongan kode definisi di panel editor
// tanpa berpindah tab. Alt+F12, Escape untuk menutup, dukungan multi-lokasi, dan fallback lokal.

import { completionStatus } from "@codemirror/autocomplete";
import { LSPPlugin } from "@codemirror/lsp-client";
import { Compartment, Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, keymap, showPanel } from "@codemirror/view";
import { tl } from "../i18n";
import { basename } from "../lib/paths";
import { toast } from "../state/store";
import { fileUriToPath } from "./codeActions";
import { findLocalDefinitions } from "./localSymbols";

export interface PeekLocation {
  uri: string;
  /** Baris 1-based. */
  line: number;
  /** Kolom 1-based. */
  col: number;
}

export interface PeekSnippet {
  startLine: number;
  lines: { n: number; text: string }[];
}

export interface PeekData {
  path: string;
  line: number;
  col: number;
  snippet: PeekSnippet;
}

export interface PeekMultiOptions {
  locations: { path: string; line: number; col: number }[];
  activeIndex: number;
  onSelect: (index: number) => void;
}

/** Normalisasi hasil `textDocument/definition` (Location, Location[], LocationLink[]). */
export function normalizeDefinitionLocations(result: unknown): PeekLocation[] {
  const list = Array.isArray(result) ? result : result ? [result] : [];
  const out: PeekLocation[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const startOf = (v: unknown): { line: number; character: number } | null => {
      if (!v || typeof v !== "object") return null;
      const s = (v as { start?: unknown }).start;
      if (!s || typeof s !== "object") return null;
      const p = s as { line?: unknown; character?: unknown };
      if (typeof p.line !== "number" || typeof p.character !== "number") return null;
      return { line: Math.max(0, Math.trunc(p.line)), character: Math.max(0, Math.trunc(p.character)) };
    };
    let uri: string | null = null;
    let start: { line: number; character: number } | null = null;
    if (typeof r.uri === "string") {
      uri = r.uri;
      start = startOf(r.range);
    } else if (typeof r.targetUri === "string") {
      uri = r.targetUri;
      start = startOf(r.targetSelectionRange) ?? startOf(r.targetRange);
    }
    if (!uri || !start) continue;
    out.push({ uri, line: start.line + 1, col: start.character + 1 });
    if (out.length >= 20) break;
  }
  return out;
}

/** Potongan baris di sekitar baris target (1-based), maksimal `radius` baris ke tiap arah. */
export function peekSnippet(text: string, line1: number, radius = 4): PeekSnippet {
  const lines = text.split(/\r?\n/);
  if (!lines.length) return { startLine: 1, lines: [] };
  const target = Math.min(Math.max(Math.trunc(line1), 1), lines.length);
  const start = Math.max(1, target - radius);
  const end = Math.min(lines.length, target + radius);
  const out: { n: number; text: string }[] = [];
  for (let n = start; n <= end; n++) out.push({ n, text: lines[n - 1] ?? "" });
  return { startLine: start, lines: out };
}

/** Bangun DOM panel intip definisi (optional multi-location picker). */
export function buildPeekDom(
  data: PeekData,
  onOpen: () => void,
  onClose: () => void,
  multi?: PeekMultiOptions
): HTMLElement {
  const root = document.createElement("div");
  root.className = "cm-peek-panel";
  const head = document.createElement("div");
  head.className = "cm-peek-head";
  const title = document.createElement("span");
  title.className = "cm-peek-title";
  title.textContent = `${data.path || tl("Berkas aktif")}:${data.line}:${data.col}`;
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn btn-xs cm-peek-open";
  openBtn.textContent = tl("Buka di tab");
  openBtn.onclick = onOpen;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "btn btn-xs cm-peek-close";
  closeBtn.textContent = tl("Tutup");
  closeBtn.setAttribute("aria-label", tl("Tutup intip definisi"));
  closeBtn.onclick = onClose;
  head.append(title, openBtn, closeBtn);
  root.append(head);

  if (multi && multi.locations.length > 1) {
    const picker = document.createElement("div");
    picker.className = "cm-peek-picker";
    picker.setAttribute("role", "tablist");
    multi.locations.forEach((loc, idx) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.role = "tab";
      tab.className = "cm-peek-loc" + (idx === multi.activeIndex ? " is-active" : "");
      tab.setAttribute("aria-selected", String(idx === multi.activeIndex));
      tab.textContent = `${loc.path ? basename(loc.path) : tl("Berkas aktif")}:${loc.line}`;
      tab.onclick = () => multi.onSelect(idx);
      picker.append(tab);
    });
    root.append(picker);
  }

  const pre = document.createElement("pre");
  pre.className = "cm-peek-code";
  for (const l of data.snippet.lines) {
    const row = document.createElement("div");
    row.className = "cm-peek-line" + (l.n === data.line ? " is-target" : "");
    const num = document.createElement("span");
    num.className = "cm-peek-num";
    num.textContent = String(l.n);
    const code = document.createElement("span");
    code.className = "cm-peek-text";
    code.textContent = l.text;
    row.append(num, code);
    pre.append(row);
  }
  root.append(pre);
  return root;
}

const peekComp = new Compartment();
const setPeekOpen = StateEffect.define<boolean>();
const peekOpenField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setPeekOpen)) return e.value;
    return v;
  },
});

const peekTheme = EditorView.theme({
  ".cm-peek-panel": {
    backgroundColor: "var(--surface-2)",
    borderTop: "1px solid var(--border)",
    maxHeight: "260px",
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    fontSize: "0.92em",
  },
  ".cm-peek-head": {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "5px 10px",
    borderBottom: "1px solid var(--border)",
    fontFamily: "var(--font-ui)",
    fontSize: "12px",
    position: "sticky",
    top: "0",
    backgroundColor: "var(--surface-2)",
    zIndex: "2",
  },
  ".cm-peek-picker": {
    display: "flex",
    gap: "4px",
    padding: "4px 10px",
    borderBottom: "1px solid var(--border)",
    overflowX: "auto",
    backgroundColor: "var(--surface-1)",
    fontFamily: "var(--font-ui)",
  },
  ".cm-peek-loc": {
    padding: "2px 8px",
    borderRadius: "4px",
    fontSize: "11px",
    border: "1px solid var(--border)",
    background: "transparent",
    color: "var(--fg-muted)",
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  ".cm-peek-loc.is-active, .cm-peek-loc:hover": {
    color: "var(--fg-strong)",
    background: "var(--accent-soft)",
    borderColor: "var(--accent)",
  },
  ".cm-peek-title": { flex: "1", minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--fg-muted)" },
  ".cm-peek-code": { margin: "0", padding: "6px 0", fontFamily: "inherit" },
  ".cm-peek-line": { display: "flex", gap: "10px", padding: "0 10px", lineHeight: "1.55" },
  ".cm-peek-line.is-target": { backgroundColor: "var(--accent-soft)" },
  ".cm-peek-num": { minWidth: "34px", textAlign: "right", color: "var(--fg-subtle)", userSelect: "none" },
  ".cm-peek-text": { whiteSpace: "pre", color: "var(--fg)" },
});

/** Close an active peek panel on `view`. */
export function closePeekDefinition(view: EditorView): boolean {
  if (!view.state.field(peekOpenField, false)) return false;
  view.dispatch({ effects: [peekComp.reconfigure([]), setPeekOpen.of(false)] });
  view.focus();
  return true;
}

async function readTextForPeek(path: string, fallbackText?: string): Promise<string> {
  if (!path && fallbackText !== undefined) return fallbackText;
  const docs = await import("./documents");
  const cur = docs.currentText(path);
  if (cur != null) return cur;
  const { api } = await import("../lib/ipc");
  const file = await api.readText(path);
  return file.content;
}

/** Buka panel intip definisi untuk simbol di posisi kursor (LSP + fallback lokal). */
export async function openPeekDefinition(view: EditorView): Promise<boolean> {
  const plugin = LSPPlugin.get(view);
  const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
  const doc = view.state.doc;
  const head = view.state.selection.main.head;

  let resolved: { path: string; line: number; col: number }[] = [];
  let fallbackText: string | undefined;

  if (plugin && (!caps || caps.definitionProvider)) {
    try {
      plugin.client.sync();
      const res = await plugin.client.request<unknown, unknown>("textDocument/definition", {
        textDocument: { uri: plugin.uri },
        position: plugin.toPosition(head, doc),
      });
      if (!view.dom.isConnected || view.state.doc !== doc) return false;
      resolved = normalizeDefinitionLocations(res).map((l) => ({
        path: fileUriToPath(l.uri),
        line: l.line,
        col: l.col,
      }));
    } catch (e) {
      toast(tl("Intip definisi gagal: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
      return false;
    }
  } else {
    // Local fallback when LSP is unavailable (browser preview / offline files).
    const localDefs = findLocalDefinitions(doc, head);
    if (!localDefs.length) {
      toast(tl("Intip definisi butuh server bahasa untuk berkas ini."));
      return false;
    }
    fallbackText = doc.toString();
    resolved = localDefs.map((d) => ({ path: "", line: d.line, col: d.col }));
  }

  if (!resolved.length) {
    toast(tl("Definisi tidak ditemukan."));
    return false;
  }

  const renderIndex = async (idx: number) => {
    const loc = resolved[idx] ?? resolved[0];
    let text: string;
    try {
      text = await readTextForPeek(loc.path, fallbackText);
    } catch (e) {
      toast(tl("Intip definisi gagal: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
      return false;
    }
    // Re-check connectedness and document identity AFTER awaiting disk I/O.
    if (!view.dom.isConnected || view.state.doc !== doc) return false;
    const data: PeekData = { path: loc.path, line: loc.line, col: loc.col, snippet: peekSnippet(text, loc.line) };
    const close = () => {
      closePeekDefinition(view);
    };
    const open = () => {
      close();
      if (loc.path) {
        void import("../app/actions").then((A) => A.openFile(loc.path, { line: loc.line, col: loc.col }));
      } else {
        const clamped = Math.min(view.state.doc.lines, Math.max(1, loc.line));
        const pos = view.state.doc.line(clamped).from + Math.max(0, loc.col - 1);
        view.dispatch({
          selection: { anchor: Math.min(pos, view.state.doc.length) },
          effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: "center" }),
        });
      }
    };
    view.dispatch({
      effects: [
        setPeekOpen.of(true),
        peekComp.reconfigure(
          showPanel.of(() => ({
            dom: buildPeekDom(
              data,
              open,
              close,
              resolved.length > 1
                ? {
                    locations: resolved,
                    activeIndex: idx,
                    onSelect: (nextIdx) => void renderIndex(nextIdx),
                  }
                : undefined
            ),
            top: true,
          }))
        ),
      ],
    });
    return true;
  };

  return await renderIndex(0);
}

/** Ekstensi intip definisi: panel + shortcut Alt+F12 + Escape untuk menutup (per EditorState). */
export function peekDefinitionExtension(): Extension {
  return [
    peekOpenField,
    peekComp.of([]),
    Prec.high(
      keymap.of([
        {
          key: "Alt-F12",
          preventDefault: true,
          run: (view) => {
            void openPeekDefinition(view);
            return true;
          },
        },
      ])
    ),
    keymap.of([
      {
        key: "Escape",
        run: (view) => (completionStatus(view.state) === "active" ? false : closePeekDefinition(view)),
      },
    ]),
    peekTheme,
  ];
}
