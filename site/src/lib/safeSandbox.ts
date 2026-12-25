/**
 * Strict-CSP zero-eval deterministic evaluator for the Live Workbench code buffer.
 * Parses user edits to TAX_RATE, items (name/price/qty), member flag, and discount threshold
 * without ever calling eval() or new Function() — 100% compliant with `script-src 'self'`.
 */

export interface SandboxItem {
  name: string;
  price: number;
  qty: number;
}

export interface SandboxSuccess {
  ok: true;
  durationMs: number;
  sub: number;
  discount: number;
  tax: number;
  total: number;
  taxRate: number;
  member: boolean;
  itemsCount: number;
  diagnostics: string[];
}

export interface SandboxError {
  ok: false;
  line: number;
  message: string;
}

export type SandboxResult = SandboxSuccess | SandboxError;

export const INITIAL_WORKBENCH_CODE = `// Edit price, qty, or TAX_RATE & Run (⌘↵)
const TAX_RATE = 0.11;
const items = [
  { name: "V60 Origin", price: 38000, qty: 2 },
  { name: "Matcha Oat", price: 42000, qty: 1 },
];

function calculateTotal(list, member = true) {
  const sub = list.reduce(
    (s, i) => s + i.price * i.qty, 0
  );
  const discount = member && sub > 100000
    ? Math.round(sub * 0.1) : 0;
  const tax = Math.round(
    (sub - discount) * TAX_RATE
  );
  const total = sub - discount + tax;
  return { sub, discount, tax, total };
}

console.log(calculateTotal(items));`;

export const QUICK_FIX_CODE = `// Edit price, qty, or TAX_RATE & Run (⌘↵)
const TAX_RATE: number = 0.11;
const items: Array<{
  name: string; price: number; qty: number;
}> = [
  { name: "V60 Origin", price: 38000, qty: 2 },
  { name: "Matcha Oat", price: 42000, qty: 1 },
];

function calculateTotal(
  list: typeof items,
  member = true
) {
  const sub = list.reduce(
    (s, i) => s + i.price * i.qty, 0
  );
  const discount = member && sub > 100000
    ? Math.round(sub * 0.1) : 0;
  const tax = Math.round(
    (sub - discount) * TAX_RATE
  );
  const total = sub - discount + tax;
  return { sub, discount, tax, total };
}

console.log(calculateTotal(items));`;

function checkBalancedDelimiters(code: string): { ok: true } | { ok: false; line: number; message: string } {
  const stack: Array<{ ch: string; line: number }> = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  let line = 1;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "\n") {
      line++;
      inSingle = false;
      inDouble = false;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/" && !inSingle && !inDouble) {
      while (i < code.length && code[i] !== "\n") i++;
      line++;
      continue;
    }
    if (ch === "'" && !inDouble && code[i - 1] !== "\\") {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && code[i - 1] !== "\\") {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push({ ch, line });
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const top = stack.pop();
      if (!top || top.ch !== pairs[ch]) {
        return { ok: false, line, message: `SyntaxError: Unexpected token '${ch}' on line ${line}` };
      }
    }
  }
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return {
      ok: false,
      line: unclosed.line,
      message: `SyntaxError: Unclosed '${unclosed.ch}' opened on line ${unclosed.line}`,
    };
  }
  return { ok: true };
}

export function evaluateCartBuffer(code: string): SandboxResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;

  if (!code.trim()) {
    return { ok: false, line: 1, message: "ReferenceError: Buffer is empty — add items to evaluate." };
  }

  const balance = checkBalancedDelimiters(code);
  if (!balance.ok) return balance;

  // Extract TAX_RATE
  const taxMatch = code.match(/TAX_RATE(?:\s*:\s*number)?\s*=\s*([0-9]*\.?[0-9]+)/);
  if (!taxMatch) {
    return { ok: false, line: 2, message: "ReferenceError: TAX_RATE must be assigned a valid number." };
  }
  const taxRate = Number(taxMatch[1]);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) {
    return { ok: false, line: 2, message: `RangeError: TAX_RATE (${taxRate}) should be between 0 and 1.` };
  }

  // Extract items objects: { name: "...", price: 38000, qty: 2 }
  const items: SandboxItem[] = [];
  const itemRegex = /\{\s*name\s*:\s*["']([^"']+)["']\s*,\s*price\s*:\s*([0-9_]+)\s*,\s*qty\s*:\s*([0-9_]+)\s*\}/g;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(code)) !== null) {
    const price = Number(match[2].replace(/_/g, ""));
    const qty = Number(match[3].replace(/_/g, ""));
    if (!Number.isFinite(price) || !Number.isFinite(qty) || price < 0 || qty < 0) {
      return { ok: false, line: 4, message: `RangeError: Invalid price or qty in item "${match[1]}".` };
    }
    items.push({ name: match[1], price, qty });
  }

  if (items.length === 0) {
    return {
      ok: false,
      line: 3,
      message: 'TypeError: No valid cart items found (expected `{ name: "...", price: 38000, qty: 2 }`).',
    };
  }

  // Extract member default / call override
  const callMemberMatch = code.match(/calculateTotal\s*\(\s*items\s*,\s*(true|false)\s*\)/);
  const defMemberMatch = code.match(/member\s*=\s*(true|false)/);
  const member = callMemberMatch
    ? callMemberMatch[1] === "true"
    : defMemberMatch
      ? defMemberMatch[1] === "true"
      : true;

  // Extract discount threshold & rate
  const thresholdMatch = code.match(/sub\s*>\s*([0-9_]+)/);
  const threshold = thresholdMatch ? Number(thresholdMatch[1].replace(/_/g, "")) : 100_000;

  const discRateMatch = code.match(/sub\s*\*\s*([0-9]*\.?[0-9]+)/);
  const discRate = discRateMatch ? Number(discRateMatch[1]) : 0.1;

  const sub = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  const discount = member && sub > threshold ? Math.round(sub * discRate) : 0;
  const tax = Math.round((sub - discount) * taxRate);
  const total = sub - discount + tax;

  const diagnostics: string[] = [];
  if (!/:\s*number|typeof items/.test(code)) {
    diagnostics.push("hint(ts7006): Parameter 'list' implicitly has an 'any' type — Quick Fix available");
  }

  const durationMs = Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : 1) - t0));

  return {
    ok: true,
    durationMs,
    sub,
    discount,
    tax,
    total,
    taxRate,
    member,
    itemsCount: items.reduce((acc, i) => acc + i.qty, 0),
    diagnostics,
  };
}

export type SyntaxTokenKind = "comment" | "kw" | "type" | "str" | "num" | "fn" | "plain";

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const TS_KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "typeof",
  "true",
  "false",
  "if",
  "else",
  "new",
]);

const TS_TYPES = new Set(["number", "string", "boolean", "Array", "Math", "console"]);

const TOKEN_RE =
  /(\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[0-9][0-9_]*(?:\.[0-9_]+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/;

/**
 * Pure zero-eval line-by-line TypeScript tokenizer preserving exact source text
 * so a transparent <textarea> overlays cleanly on top of highlighted <pre> tokens.
 */
export function tokenizeTs(code: string): SyntaxToken[][] {
  return code.split("\n").map((line) => {
    if (!line) return [];
    const tokens: SyntaxToken[] = [];
    let rest = line;

    while (rest.length > 0) {
      const m = TOKEN_RE.exec(rest);
      if (!m || m.index === undefined) {
        tokens.push({ kind: "plain", text: rest });
        break;
      }
      if (m.index > 0) {
        tokens.push({ kind: "plain", text: rest.slice(0, m.index) });
      }
      const text = m[0];
      const after = rest.slice(m.index + text.length);
      let kind: SyntaxTokenKind = "plain";

      if (text.startsWith("//")) {
        kind = "comment";
      } else if (text.startsWith('"') || text.startsWith("'")) {
        kind = "str";
      } else if (/^[0-9]/.test(text)) {
        kind = "num";
      } else if (TS_KEYWORDS.has(text)) {
        kind = "kw";
      } else if (TS_TYPES.has(text)) {
        kind = "type";
      } else if (/^\s*\(/.test(after)) {
        kind = "fn";
      }

      tokens.push({ kind, text });
      rest = after;
    }

    return tokens;
  });
}
