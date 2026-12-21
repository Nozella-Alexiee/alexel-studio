// CodeLens dari server bahasa (`textDocument/codeLens`): tautan aksi kecil di atas
// simbol (mis. "3 referensi", "Jalankan tes"). Klik menjalankan `workspace/executeCommand`.

import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getState, setState } from "../state/store";
import { tl } from "../i18n";
import { lspPositionToOffset } from "./occurrences";
import { fileUriToPath } from "./codeActions";

export interface CodeLensItem {
  pos: number;
  title: string;
  command?: { command: string; arguments?: unknown[] };
}

/** Normalisasi hasil `textDocument/codeLens` menjadi item siap render. */
export function normalizeCodeLenses(result: unknown, doc: Text): CodeLensItem[] {
  if (!Array.isArray(result)) return [];
  const out: CodeLensItem[] = [];
  const seen = new Set<string>();
  for (const raw of result) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as { range?: unknown; command?: unknown };
    const range = r.range as { start?: { line?: unknown; character?: unknown } } | undefined;
    const start = range?.start;
    if (!start || typeof start.line !== "number" || typeof start.character !== "number") continue;
    const cmdRaw = r.command as { title?: unknown; command?: unknown; arguments?: unknown } | undefined;
    if (!cmdRaw || typeof cmdRaw.title !== "string" || typeof cmdRaw.command !== "string") continue;
    const title = cmdRaw.title.replace(/\$\([\w-]+\)\s*/g, "").trim();
    if (!title) continue;
    const offset = lspPositionToOffset(doc, { line: start.line, character: start.character });
    const pos = doc.lineAt(offset).from;
    const key = `${pos}|${title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      pos,
      title,
      command: { command: cmdRaw.command, arguments: Array.isArray(cmdRaw.arguments) ? cmdRaw.arguments : undefined },
    });
    if (out.length >= 300) break;
  }
  return out.sort((a, b) => a.pos - b.pos);
}

class LensWidget extends WidgetType {
  constructor(readonly lenses: CodeLensItem[], readonly indices: number[], readonly indent: string) {
    super();
  }
  eq(o: LensWidget) {
    return (
      o.indent === this.indent &&
      o.indices.join(",") === this.indices.join(",") &&
      o.lenses.map((l) => l.title).join("|") === this.lenses.map((l) => l.title).join("|")
    );
  }
  toDOM() {
    const d = document.createElement("div");
    d.className = "cm-lsp-codelens";
    d.style.paddingLeft = `calc(6px + ${this.indent.length}ch)`;
    this.lenses.forEach((l, i) => {
      if (i) d.append(document.createTextNode(" | "));
      const a = document.createElement("span");
      a.className = "cm-lsp-codelens-item";
      a.textContent = l.title;
      a.setAttribute("data-lens", String(this.indices[i]));
      a.setAttribute("role", "button");
      d.append(a);
    });
    return d;
  }
  ignoreEvent(e: Event) {
    // Biarkan klik lens diteruskan ke domEventHandlers; event lain tetap diabaikan editor.
    return e.type !== "mousedown" && e.type !== "click";
  }
}

const setLenses = StateEffect.define<CodeLensItem[]>();
/** Effect to clear cached CodeLens items (used when toggling CodeLens off globally). */
export const clearCodeLensEffect = () => setLenses.of([]);

const lensesField = StateField.define<CodeLensItem[]>({
  create: () => [],
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setLenses)) return e.value;
    if (tr.docChanged && v.length) {
      const maxLen = tr.state.doc.length;
      const seen = new Set<string>();
      const mapped: CodeLensItem[] = [];
      for (const l of v) {
        const rawPos = Math.min(Math.max(0, tr.changes.mapPos(l.pos, 1)), maxLen);
        // Snap block CodeLens widget to line start so edits never split a code line mid-statement.
        const pos = tr.state.doc.lineAt(rawPos).from;
        const key = `${pos}|${l.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        mapped.push(pos === l.pos ? l : { ...l, pos });
      }
      return mapped;
    }
    return v;
  },
});

const lensesDeco = EditorView.decorations.from(lensesField, (lenses): DecorationSet => {
  if (!lenses.length) return Decoration.none;
  const byLine = new Map<number, { lens: CodeLensItem; index: number }[]>();
  lenses.forEach((lens, index) => {
    const line = Math.min(Math.max(lens.pos, 0), Number.MAX_SAFE_INTEGER);
    const arr = byLine.get(line) ?? [];
    arr.push({ lens, index });
    byLine.set(line, arr);
  });
  const ranges: Range<Decoration>[] = [];
  for (const [pos, list] of byLine) {
    ranges.push(
      Decoration.widget({
        widget: new LensWidget(
          list.map((x) => x.lens),
          list.map((x) => x.index),
          ""
        ),
        block: true,
        side: -1,
      }).range(pos)
    );
  }
  return Decoration.set(ranges, true);
});

interface ReferenceLocation {
  uri?: string;
  range?: { start?: { line?: number; character?: number } };
}

/** Tampilkan daftar referensi untuk perintah klien `editor.action.showReferences` (dipakai TS server). */
function showReferences(args: unknown[] | undefined) {
  const raw = Array.isArray(args?.[2]) ? (args[2] as ReferenceLocation[]) : [];
  const items = raw
    .map((loc) => {
      const path = typeof loc.uri === "string" ? fileUriToPath(loc.uri) : "";
      const line = (loc.range?.start?.line ?? 0) + 1;
      const col = (loc.range?.start?.character ?? 0) + 1;
      return { label: `${path}:${line}:${col}`, description: "", path, line, col };
    })
    .filter((it) => it.path);
  if (!items.length) return;
  setState({
    quickPick: {
      items,
      canPickMany: false,
      title: tl("{n} referensi", { n: items.length }),
      placeHolder: tl("Pilih untuk membuka"),
      resolve: (picked) => {
        const it = picked?.[0] != null ? items[picked[0]] : null;
        if (it) void import("../app/actions").then((m) => m.openFile(it.path, { line: it.line, col: it.col }));
      },
    },
  });
}

const lensClick = EditorView.domEventHandlers({
  mousedown(e, view) {
    const target = e.target as HTMLElement | null;
    const el = target?.closest?.(".cm-lsp-codelens-item") as HTMLElement | null;
    if (!el) return false;
    const idx = Number(el.getAttribute("data-lens"));
    const lens = view.state.field(lensesField, false)?.[idx];
    const plugin = LSPPlugin.get(view);
    if (!lens?.command || !plugin) return false;
    e.preventDefault();
    if (!lens.command.command) return true;
    if (lens.command.command === "editor.action.showReferences") {
      showReferences(lens.command.arguments);
      return true;
    }
    plugin.client.sync();
    void plugin.client
      .request<unknown, unknown>("workspace/executeCommand", {
        command: lens.command.command,
        arguments: lens.command.arguments ?? [],
      })
      .catch(() => {});
    return true;
  },
});

const codeLensPlugin = ViewPlugin.fromClass(
  class {
    timer = 0;
    seq = 0;
    destroyed = false;
    wasEnabled = getState().settings.codeLens !== false;
    hadLsp = false;
    constructor(readonly view: EditorView) {
      this.hadLsp = !!LSPPlugin.get(view);
      if (this.wasEnabled) this.schedule(320);
    }
    update(u: ViewUpdate) {
      const enabled = getState().settings.codeLens !== false;
      if (!enabled) {
        this.seq++;
        clearTimeout(this.timer);
        if (this.wasEnabled) {
          this.wasEnabled = false;
          window.setTimeout(() => {
            if (this.destroyed || getState().settings.codeLens !== false) return;
            if (this.view.state.field(lensesField, false)?.length) this.view.dispatch({ effects: setLenses.of([]) });
          }, 0);
        }
        return;
      }
      if (!this.wasEnabled) {
        this.wasEnabled = true;
        this.schedule(120);
        return;
      }
      const hasLsp = !!LSPPlugin.get(u.view);
      if (!this.hadLsp && hasLsp) {
        this.hadLsp = true;
        this.schedule(80);
        return;
      }
      if (u.docChanged) this.schedule(500);
    }
    schedule(ms: number) {
      clearTimeout(this.timer);
      if (this.destroyed) return;
      this.timer = window.setTimeout(() => void this.fetch(), ms);
    }
    async fetch() {
      if (this.destroyed || getState().settings.codeLens === false) return;
      const view = this.view;
      const plugin = LSPPlugin.get(view);
      const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
      if (!plugin || (caps && !caps.codeLensProvider)) {
        if (view.state.field(lensesField, false)?.length) view.dispatch({ effects: setLenses.of([]) });
        return;
      }
      const doc = view.state.doc;
      const mySeq = ++this.seq;
      try {
        plugin.client.sync();
        const res = await plugin.client.request<unknown, unknown>("textDocument/codeLens", {
          textDocument: { uri: plugin.uri },
        });
        if (this.destroyed || mySeq !== this.seq || view.state.doc !== doc || getState().settings.codeLens === false) return;
        let list: unknown[] = Array.isArray(res) ? res : [];
        // Lens tanpa command perlu di-resolve dulu (dibatasi supaya tidak membanjiri server).
        const needResolve = list.slice(0, 40).filter((l) => l && typeof l === "object" && !(l as { command?: unknown }).command);
        if (needResolve.length) {
          const resolved = await Promise.all(
            needResolve.map((l) => plugin.client.request<unknown, unknown>("codeLens/resolve", l).catch(() => l))
          );
          let ri = 0;
          list = list.map((l, i) => (i < 40 && needResolve.includes(l) ? resolved[ri++] ?? l : l));
          if (this.destroyed || mySeq !== this.seq || view.state.doc !== doc || getState().settings.codeLens === false) return;
        }
        view.dispatch({ effects: setLenses.of(normalizeCodeLenses(list, doc)) });
      } catch {
        /* server tidak mendukung code lens */
      }
    }
    destroy() {
      this.destroyed = true;
      this.seq++;
      clearTimeout(this.timer);
    }
  }
);

const codeLensTheme = EditorView.theme({
  ".cm-lsp-codelens": { fontSize: "0.85em", color: "var(--fg-subtle)", lineHeight: "1.5", userSelect: "none" },
  ".cm-lsp-codelens-item": { cursor: "pointer" },
  ".cm-lsp-codelens-item:hover": { color: "var(--accent)", textDecoration: "underline" },
});

/** Ekstensi CodeLens LSP. */
export function lspCodeLens(): Extension {
  return [lensesField, lensesDeco, lensClick, codeLensPlugin, codeLensTheme];
}
