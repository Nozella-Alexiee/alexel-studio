// Lightweight local symbol intelligence fallback (hover signature + JSDoc, go-to-definition,
// peek locations, and type-hierarchy edges) used when no LSP server is attached.

import { LSPPlugin } from "@codemirror/lsp-client";
import { type Extension, type Text } from "@codemirror/state";
import { hoverTooltip, type Tooltip } from "@codemirror/view";
import { wordRangeAt } from "./occurrences";

export interface LocalSymbolDef {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "const" | "enum" | "method";
  /** 1-based line number. */
  line: number;
  /** 1-based column number. */
  col: number;
  signature: string;
  doc?: string;
}

const DECL_PATTERNS: { kind: LocalSymbolDef["kind"]; re: RegExp }[] = [
  { kind: "function", re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)(?:\s*:\s*[^{;]+)?/ },
  { kind: "class", re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(?:\s+(?:extends|implements)\s+[^{]+)?/ },
  { kind: "interface", re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+[^{]+)?/ },
  { kind: "type", re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)(?:\s*<[^>]*>)?\s*=\s*[^;]+/ },
  { kind: "enum", re: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
  { kind: "const", re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?\s*=/ },
  { kind: "function", re: /^\s*def\s+([A-Za-z_]\w*)\s*\([^)]*\)(?:\s*->\s*[^:]+)?/ },
  { kind: "class", re: /^\s*class\s+([A-Za-z_]\w*)(?:\([^)]*\))?\s*:/ },
  { kind: "function", re: /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/ },
  { kind: "function", re: /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)/ },
];

function extractJsDoc(doc: Text, line1: number): string | undefined {
  let n = line1 - 1;
  if (n < 1) return undefined;
  const endText = doc.line(n).text.trim();
  if (!endText) return undefined;
  if (endText.startsWith("//")) {
    const out: string[] = [];
    while (n >= 1 && doc.line(n).text.trim().startsWith("//")) {
      out.unshift(doc.line(n).text.trim().replace(/^\/\/\s?/, ""));
      n--;
      if (out.length >= 6) break;
    }
    return out.join("\n").trim() || undefined;
  }
  if (!endText.endsWith("*/")) return undefined;
  const lines: string[] = [];
  while (n >= 1 && lines.length < 12) {
    const t = doc.line(n).text.trim();
    lines.unshift(t);
    if (t.startsWith("/**") || t.startsWith("/*")) break;
    n--;
  }
  const cleaned = lines
    .map((l) => l.replace(/^\/\*\*?/, "").replace(/\*\/$/, "").replace(/^\*\s?/, "").trim())
    .filter(Boolean)
    .join("\n");
  return cleaned || undefined;
}

/** Collect declarations matching `name` (or all declarations when `name` is omitted). */
export function scanLocalSymbols(doc: Text, name?: string, maxResults = 200): LocalSymbolDef[] {
  const out: LocalSymbolDef[] = [];
  const limit = Math.min(doc.lines, 5000);
  for (let n = 1; n <= limit && out.length < maxResults; n++) {
    const text = doc.line(n).text;
    if (name && !text.includes(name)) continue;
    for (const p of DECL_PATTERNS) {
      const m = p.re.exec(text);
      if (!m) continue;
      const sym = m[1];
      if (name && sym !== name) continue;
      const col = Math.max(1, text.indexOf(sym) + 1);
      const signature = text.trim().replace(/\s*\{\s*$/, "").slice(0, 180);
      out.push({ name: sym, kind: p.kind, line: n, col, signature, doc: extractJsDoc(doc, n) });
      break;
    }
  }
  return out;
}

/** Find local definitions for symbol under `pos`. */
export function findLocalDefinitions(doc: Text, pos: number): LocalSymbolDef[] {
  const line = doc.lineAt(Math.max(0, Math.min(pos, doc.length)));
  const rel = wordRangeAt(line.text, pos - line.from);
  if (!rel || rel.word.length < 2) return [];
  return scanLocalSymbols(doc, rel.word, 20);
}

/** Hover tooltip showing declaration signature + leading comment/JSDoc when LSP is absent. */
export const localHoverExtension: Extension = hoverTooltip(
  (view, pos): Tooltip | null => {
    // Yield to real LSP hover when attached.
    if (LSPPlugin.get(view)) return null;
    const line = view.state.doc.lineAt(pos);
    const rel = wordRangeAt(line.text, pos - line.from);
    if (!rel || rel.word.length < 2) return null;
    const defs = scanLocalSymbols(view.state.doc, rel.word, 1);
    if (!defs.length) return null;
    const def = defs[0];
    return {
      pos: line.from + rel.from,
      end: line.from + rel.to,
      above: true,
      create() {
        const dom = document.createElement("div");
        dom.className = "cm-local-hover";
        const sig = document.createElement("div");
        sig.className = "cm-local-hover-sig";
        const badge = document.createElement("span");
        badge.className = "cm-local-hover-kind";
        badge.textContent = def.kind;
        const code = document.createElement("code");
        code.textContent = def.signature;
        sig.append(badge, code);
        dom.appendChild(sig);
        if (def.doc) {
          const docEl = document.createElement("div");
          docEl.className = "cm-local-hover-doc";
          docEl.textContent = def.doc;
          dom.appendChild(docEl);
        }
        const loc = document.createElement("div");
        loc.className = "cm-local-hover-loc";
        loc.textContent = `Line ${def.line}`;
        dom.appendChild(loc);
        return { dom };
      },
    };
  },
  { hoverTime: 350 }
);
