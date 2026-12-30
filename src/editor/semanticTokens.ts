// Pure LSP semantic token constants and relative-position decoder.

export interface SemanticToken {
  from: number;
  to: number;
  type: string;
  modifiers: string[];
}

/** Standard semantic token types advertised in LSP client capabilities. */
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

/** Decode LSP relative semantic token triples (`data`: 5 ints per token) against plain text. */
export function decodeSemanticTokens(
  data: unknown,
  tokenTypes: string[],
  tokenModifiers: string[],
  text: string
): SemanticToken[] {
  if (!Array.isArray(data) || data.length % 5 !== 0) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const starts: number[] = [];
  let off = 0;
  for (const ln of lines) {
    starts.push(off);
    off += ln.length + 1;
  }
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
    if (line < 0 || line >= lines.length || len <= 0) continue;
    const lineFrom = starts[line];
    const lineTo = lineFrom + lines[line].length;
    const from = Math.min(lineFrom + Math.max(char, 0), lineTo);
    const to = Math.min(from + len, lineTo);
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
