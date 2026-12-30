// Lightweight local symbol intelligence fallback (go-to-definition, peek, hover docs)
// used when no LSP server is attached. Pure string-based with zero editor-framework imports.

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

const WORD_CHAR = /[A-Za-z0-9_$]/;

function wordRangeAt(lineText: string, col: number): { from: number; to: number; word: string } | null {
  if (!lineText) return null;
  let pos = Math.max(0, Math.min(col, lineText.length));
  if (!WORD_CHAR.test(lineText[pos] ?? "") && pos > 0 && WORD_CHAR.test(lineText[pos - 1])) pos--;
  if (!WORD_CHAR.test(lineText[pos] ?? "")) return null;
  let from = pos;
  while (from > 0 && WORD_CHAR.test(lineText[from - 1])) from--;
  let to = pos + 1;
  while (to < lineText.length && WORD_CHAR.test(lineText[to])) to++;
  return { from, to, word: lineText.slice(from, to) };
}

function extractJsDoc(lines: string[], line1: number): string | undefined {
  let idx = line1 - 2;
  if (idx < 0) return undefined;
  const endText = lines[idx].trim();
  if (!endText) return undefined;
  if (endText.startsWith("//")) {
    const out: string[] = [];
    while (idx >= 0 && lines[idx].trim().startsWith("//")) {
      out.unshift(lines[idx].trim().replace(/^\/\/\s?/, ""));
      idx--;
      if (out.length >= 6) break;
    }
    return out.join("\n").trim() || undefined;
  }
  if (!endText.endsWith("*/")) return undefined;
  const block: string[] = [];
  while (idx >= 0 && block.length < 12) {
    const t = lines[idx].trim();
    block.unshift(t);
    if (t.startsWith("/**") || t.startsWith("/*")) break;
    idx--;
  }
  const cleaned = block
    .map((l) => l.replace(/^\/\*\*?/, "").replace(/\*\/$/, "").replace(/^\*\s?/, "").trim())
    .filter(Boolean)
    .join("\n");
  return cleaned || undefined;
}

/** Collect declarations matching `name` (or all declarations when `name` is omitted). */
export function scanLocalSymbols(text: string, name?: string, maxResults = 200): LocalSymbolDef[] {
  const lines = text.split(/\r?\n/);
  const out: LocalSymbolDef[] = [];
  const limit = Math.min(lines.length, 5000);
  for (let i = 0; i < limit && out.length < maxResults; i++) {
    const lineText = lines[i];
    if (name && !lineText.includes(name)) continue;
    for (const p of DECL_PATTERNS) {
      const m = p.re.exec(lineText);
      if (!m) continue;
      const sym = m[1];
      if (name && sym !== name) continue;
      const col = Math.max(1, lineText.indexOf(sym) + 1);
      const signature = lineText.trim().replace(/\s*\{\s*$/, "").slice(0, 180);
      out.push({ name: sym, kind: p.kind, line: i + 1, col, signature, doc: extractJsDoc(lines, i + 1) });
      break;
    }
  }
  return out;
}

/** Find local definitions for symbol under character `offset` in `text`. */
export function findLocalDefinitions(text: string, offset: number): LocalSymbolDef[] {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const lineStart = text.lastIndexOf("\n", Math.max(0, clamped - 1)) + 1;
  const nl = text.indexOf("\n", clamped);
  const lineEnd = nl < 0 ? text.length : nl;
  const lineText = text.slice(lineStart, lineEnd);
  const rel = wordRangeAt(lineText, clamped - lineStart);
  if (!rel || rel.word.length < 2) return [];
  return scanLocalSymbols(text, rel.word, 20);
}
