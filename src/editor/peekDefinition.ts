// Intip definisi (Peek Definition): tampilkan potongan kode definisi di panel bawah
// editor tanpa berpindah tab. Alt+F12 atau perintah "Intip definisi".

import { LSPPlugin } from "@codemirror/lsp-client";
import { Compartment, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, showPanel } from "@codemirror/view";
import { tl } from "../i18n";
import { toast } from "../state/store";
import { fileUriToPath } from "./codeActions";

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

/** Bangun DOM panel intip definisi (dipisah supaya mudah dites). */
export function buildPeekDom(data: PeekData, onOpen: () => void, onClose: () => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "cm-peek-panel";
  const head = document.createElement("div");
  head.className = "cm-peek-head";
  const title = document.createElement("span");
  title.className = "cm-peek-title";
  title.textContent = `${data.path}:${data.line}:${data.col}`;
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
  root.append(head, pre);
  return root;
}

const peekComp = new Compartment();

const peekTheme = EditorView.theme({
  ".cm-peek-panel": {
    backgroundColor: "var(--surface-2)",
    borderTop: "1px solid var(--border)",
    maxHeight: "240px",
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
  },
  ".cm-peek-title": { flex: "1", minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--fg-muted)" },
  ".cm-peek-code": { margin: "0", padding: "6px 0", fontFamily: "inherit" },
  ".cm-peek-line": { display: "flex", gap: "10px", padding: "0 10px", lineHeight: "1.55" },
  ".cm-peek-line.is-target": { backgroundColor: "var(--accent-soft)" },
  ".cm-peek-num": { minWidth: "34px", textAlign: "right", color: "var(--fg-subtle)", userSelect: "none" },
  ".cm-peek-text": { whiteSpace: "pre", color: "var(--fg)" },
});

/** Buka panel intip definisi untuk simbol di posisi kursor. */
export async function openPeekDefinition(view: EditorView): Promise<boolean> {
  const plugin = LSPPlugin.get(view);
  const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
  if (!plugin || (caps && !caps.definitionProvider)) {
    toast(tl("Intip definisi butuh server bahasa untuk berkas ini."));
    return false;
  }
  const doc = view.state.doc;
  const head = view.state.selection.main.head;
  try {
    plugin.client.sync();
    const res = await plugin.client.request<unknown, unknown>("textDocument/definition", {
      textDocument: { uri: plugin.uri },
      position: plugin.toPosition(head, doc),
    });
    if (view.state.doc !== doc) return false;
    const locs = normalizeDefinitionLocations(res);
    if (!locs.length) {
      toast(tl("Definisi tidak ditemukan."));
      return false;
    }
    const loc = locs[0];
    const path = fileUriToPath(loc.uri);
    const docs = await import("./documents");
    let text = docs.currentText(path);
    if (text == null) {
      const { api } = await import("../lib/ipc");
      const file = await api.readText(path);
      text = file.content;
    }
    const data: PeekData = { path, line: loc.line, col: loc.col, snippet: peekSnippet(text, loc.line) };
    const close = () => {
      view.dispatch({ effects: peekComp.reconfigure([]) });
      view.focus();
    };
    const open = () => {
      close();
      void import("../app/actions").then((A) => A.openFile(path, { line: loc.line, col: loc.col }));
    };
    view.dispatch({ effects: peekComp.reconfigure(showPanel.of(() => ({ dom: buildPeekDom(data, open, close), top: true }))) });
    return true;
  } catch (e) {
    toast(tl("Intip definisi gagal: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
    return false;
  }
}

/** Ekstensi intip definisi: panel + shortcut Alt+F12. */
export function peekDefinitionExtension(): Extension {
  return [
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
    peekTheme,
  ];
}
