// Semantic highlighting dari server bahasa (`textDocument/semanticTokens/full`).
// Warna mengikuti token semantik (fungsi, parameter, properti, tipe) dan memakai
// variabel warna tema yang sama dengan syntax highlight Lezer.

import { LSPPlugin } from "@codemirror/lsp-client";
import { StateEffect, StateField, type Extension, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getState } from "../state/store";

export interface SemanticToken {
  from: number;
  to: number;
  type: string;
  modifiers: string[];
}

/** Jenis token semantik yang punya warna khusus di tema. */
export const SEMANTIC_TOKEN_TYPES = [
  "namespace",
  "type",
  "class",
  "enum",
  "interface",
  "struct",
  "typeParameter",
  "parameter",
  "variable",
  "property",
  "member",
  "enumMember",
  "event",
  "function",
  "method",
  "macro",
  "keyword",
  "modifier",
  "string",
  "regexp",
  "number",
  "comment",
  "operator",
  "decorator",
] as const;

const KNOWN = new Set<string>(SEMANTIC_TOKEN_TYPES);

/** Dekode data semantic tokens LSP (5 angka per token, posisi relatif). */
export function decodeSemanticTokens(data: unknown, tokenTypes: string[], tokenModifiers: string[], doc: Text): SemanticToken[] {
  if (!Array.isArray(data) || data.length % 5 !== 0) return [];
  const out: SemanticToken[] = [];
  let line = 0;
  let char = 0;
  for (let i = 0; i < data.length; i += 5) {
    const dLine = data[i];
    const dStart = data[i + 1];
    const len = data[i + 2];
    const typeIdx = data[i + 3];
    const modMask = data[i + 4];
    if (![dLine, dStart, len, typeIdx, modMask].every((n) => typeof n === "number" && Number.isFinite(n))) continue;
    line += dLine;
    char = dLine === 0 ? char + dStart : dStart;
    if (line < 0 || line >= doc.lines || len <= 0) continue;
    const lineObj = doc.line(line + 1);
    const from = Math.min(lineObj.from + Math.max(char, 0), lineObj.to);
    const to = Math.min(from + len, lineObj.to);
    if (to <= from) continue;
    const type = tokenTypes[typeIdx] ?? "unknown";
    const modifiers: string[] = [];
    for (let bit = 0; bit < tokenModifiers.length; bit++) {
      if (modMask & (1 << bit)) modifiers.push(tokenModifiers[bit]);
    }
    out.push({ from, to, type, modifiers });
    if (out.length >= 20000) break;
  }
  return out;
}

const setTokens = StateEffect.define<SemanticToken[]>();
/** Effect to clear cached semantic tokens (used when toggling semantic highlighting off globally). */
export const clearSemanticTokensEffect = () => setTokens.of([]);

const tokensField = StateField.define<SemanticToken[]>({
  create: () => [],
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setTokens)) return e.value;
    if (tr.docChanged && v.length) {
      const maxLen = tr.state.doc.length;
      const mapped: SemanticToken[] = [];
      for (const t of v) {
        const from = Math.min(Math.max(0, tr.changes.mapPos(t.from, 1)), maxLen);
        const to = Math.min(Math.max(0, tr.changes.mapPos(t.to, -1)), maxLen);
        if (to > from) mapped.push(from === t.from && to === t.to ? t : { ...t, from, to });
      }
      return mapped;
    }
    return v;
  },
});

const tokenMarks = new Map<string, Decoration>();

function markFor(type: string, modifiers: string[]): Decoration {
  const cls = ["cm-semantic-token", KNOWN.has(type) ? `cm-sem-${type}` : "", modifiers.includes("deprecated") ? "cm-sem-deprecated" : ""]
    .filter(Boolean)
    .join(" ");
  let mark = tokenMarks.get(cls);
  if (!mark) {
    mark = Decoration.mark({ class: cls });
    tokenMarks.set(cls, mark);
  }
  return mark;
}

const tokensDeco = EditorView.decorations.from(tokensField, (tokens): DecorationSet => {
  if (!tokens.length) return Decoration.none;
  const ranges: Range<Decoration>[] = [];
  for (const t of tokens) {
    if (t.to <= t.from) continue;
    ranges.push(markFor(t.type, t.modifiers).range(t.from, t.to));
  }
  return Decoration.set(ranges, true);
});

const semanticTokensPlugin = ViewPlugin.fromClass(
  class {
    timer = 0;
    seq = 0;
    destroyed = false;
    wasEnabled = getState().settings.semanticHighlighting !== false;
    hadLsp = false;
    constructor(readonly view: EditorView) {
      this.hadLsp = !!LSPPlugin.get(view);
      if (this.wasEnabled) this.schedule(300);
    }
    update(u: ViewUpdate) {
      const enabled = getState().settings.semanticHighlighting !== false;
      if (!enabled) {
        this.seq++;
        clearTimeout(this.timer);
        if (this.wasEnabled) {
          this.wasEnabled = false;
          window.setTimeout(() => {
            if (this.destroyed || getState().settings.semanticHighlighting !== false) return;
            if (this.view.state.field(tokensField, false)?.length) this.view.dispatch({ effects: setTokens.of([]) });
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
      if (u.docChanged) this.schedule(450);
    }
    schedule(ms: number) {
      clearTimeout(this.timer);
      if (this.destroyed) return;
      this.timer = window.setTimeout(() => void this.fetch(), ms);
    }
    async fetch() {
      if (this.destroyed || getState().settings.semanticHighlighting === false) return;
      const view = this.view;
      const plugin = LSPPlugin.get(view);
      const caps = plugin?.client.serverCapabilities as Record<string, unknown> | null | undefined;
      const provider = caps?.semanticTokensProvider as { legend?: { tokenTypes?: unknown; tokenModifiers?: unknown } } | undefined;
      if (!plugin || !provider?.legend || !Array.isArray(provider.legend.tokenTypes)) {
        if (view.state.field(tokensField, false)?.length) view.dispatch({ effects: setTokens.of([]) });
        return;
      }
      const tokenTypes = provider.legend.tokenTypes.filter((x): x is string => typeof x === "string");
      const tokenModifiers = Array.isArray(provider.legend.tokenModifiers)
        ? provider.legend.tokenModifiers.filter((x): x is string => typeof x === "string")
        : [];
      const doc = view.state.doc;
      const mySeq = ++this.seq;
      try {
        plugin.client.sync();
        const res = await plugin.client.request<unknown, { data?: unknown } | null>("textDocument/semanticTokens/full", {
          textDocument: { uri: plugin.uri },
        });
        if (this.destroyed || mySeq !== this.seq || view.state.doc !== doc || getState().settings.semanticHighlighting === false) return;
        const tokens = decodeSemanticTokens(res?.data, tokenTypes, tokenModifiers, doc);
        view.dispatch({ effects: setTokens.of(tokens) });
      } catch {
        /* server tidak mendukung semantic tokens */
      }
    }
    destroy() {
      this.destroyed = true;
      this.seq++;
      clearTimeout(this.timer);
    }
  }
);

const semanticTheme = EditorView.theme({
  ".cm-sem-namespace": { color: "var(--syn-namespace)" },
  ".cm-sem-type, .cm-sem-class, .cm-sem-enum, .cm-sem-interface, .cm-sem-struct, .cm-sem-typeParameter": { color: "var(--syn-type)" },
  ".cm-sem-parameter": { color: "var(--syn-variable)", fontStyle: "italic" },
  ".cm-sem-variable": { color: "var(--syn-variable)" },
  ".cm-sem-property, .cm-sem-member, .cm-sem-enumMember, .cm-sem-event": { color: "var(--syn-property)" },
  ".cm-sem-function, .cm-sem-method, .cm-sem-macro": { color: "var(--syn-function)" },
  ".cm-sem-keyword, .cm-sem-modifier": { color: "var(--syn-keyword)" },
  ".cm-sem-string": { color: "var(--syn-string)" },
  ".cm-sem-regexp": { color: "var(--syn-regexp)" },
  ".cm-sem-number": { color: "var(--syn-number)" },
  ".cm-sem-comment": { color: "var(--syn-comment)", fontStyle: "italic" },
  ".cm-sem-operator": { color: "var(--syn-operator)" },
  ".cm-sem-decorator": { color: "var(--syn-attr)" },
  ".cm-sem-deprecated": { textDecoration: "line-through" },
});

/** Ekstensi semantic highlighting LSP. */
export function semanticTokensExtension(): Extension {
  return [tokensField, tokensDeco, semanticTokensPlugin, semanticTheme];
}
