// AST-powered symbol & call-graph extractor for TypeScript/JavaScript (via bundled TypeScript
// compiler API) with structural fallback for Python, Go, Rust, PHP, Java/C++, and Markdown.

import type * as TS from "typescript";

export type CodeSymbolKind = "function" | "class" | "method" | "interface" | "type" | "const" | "enum" | "heading";

export interface CodeSymbol {
  name: string;
  kind: CodeSymbolKind;
  line: number;
  endLine?: number;
  col?: number;
  signature: string;
  container?: string;
  exported?: boolean;
}

export interface CodeCallEdge {
  callerName: string;
  callerLine: number;
  calleeName: string;
  calleeLine: number;
}

export interface ParsedFileAst {
  symbols: CodeSymbol[];
  calls: CodeCallEdge[];
  imports: Record<string, string>;
}

const TS_JS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const MAX_SYMBOLS_PER_FILE = 250;
const MAX_CALLS_PER_FILE = 600;

const CALL_IGNORED_NAMES = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "typeof",
  "sizeof",
  "match",
  "super",
  "require",
  "import",
  "print",
  "println",
  "len",
  "range",
  "str",
  "int",
  "float",
  "bool",
  "list",
  "dict",
  "set",
  "tuple",
  "log",
  "warn",
  "error",
  "info",
  "debug",
  "push",
  "pop",
  "map",
  "filter",
  "reduce",
  "forEach",
  "slice",
  "splice",
  "join",
  "split",
  "trim",
  "replace",
  "includes",
  "indexOf",
  "startsWith",
  "endsWith",
  "toLowerCase",
  "toUpperCase",
  "toString",
  "valueOf",
  "has",
  "get",
  "delete",
  "add",
  "clear",
  "keys",
  "values",
  "entries",
  "then",
  "finally",
  "resolve",
  "reject",
  "stringify",
  "parse",
  "assign",
  "freeze",
  "from",
  "isArray",
  "now",
  "floor",
  "ceil",
  "round",
  "min",
  "max",
  "abs",
]);

let cachedTs: typeof TS | null | undefined;

function loadTypeScript(): typeof TS | null {
  if (cachedTs !== undefined) return cachedTs;
  const candidates = [
    process.env.ALEXEL_BUNDLED_TS_PATH,
    "bundled-typescript",
  ].filter((x): x is string => Boolean(x));
  for (const modId of candidates) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cachedTs = require(modId) as typeof TS;
      return cachedTs;
    } catch {
      /* try next candidate */
    }
  }
  cachedTs = null;
  return null;
}

/** Tokenize identifiers by splitting camelCase and snake_case into lowercase terms. */
export function tokenizeCode(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_./\\:-]+/g, " ");
  const raw = expanded.toLowerCase().match(/[a-z0-9]{2,}/g);
  return raw ?? [];
}

/** Expand camelCase/snake_case tokens alongside original identifiers for FTS5 indexing. */
export function expandForFts(text: string): string {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_./\\:-]+/g, " ");
  return `${text}\n${expanded}`;
}

function scriptKindFor(ts: typeof TS, ext: string): TS.ScriptKind {
  switch (ext) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

function lineSignature(lines: string[], line1: number): string {
  return (lines[line1 - 1] ?? "").trim().slice(0, 140);
}

function hasExportModifier(ts: typeof TS, node: TS.Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return !!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function extractCalleeName(ts: typeof TS, expr: TS.Expression): string | null {
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isElementAccessExpression(expr) && expr.argumentExpression && ts.isStringLiteral(expr.argumentExpression)) {
    return expr.argumentExpression.text;
  }
  return null;
}

function parseTypeScriptAst(text: string, ext: string, ts: typeof TS): ParsedFileAst {
  const sf = ts.createSourceFile(`file${ext}`, text, ts.ScriptTarget.Latest, true, scriptKindFor(ts, ext));
  const lines = text.split("\n");
  const symbols: CodeSymbol[] = [];
  const calls: CodeCallEdge[] = [];
  const imports: Record<string, string> = {};
  const seenEdges = new Set<string>();

  const posToLineCol = (pos: number): { line: number; col: number } => {
    const lc = sf.getLineAndCharacterOfPosition(pos);
    return { line: lc.line + 1, col: lc.character + 1 };
  };

  const pushSymbol = (
    name: string,
    kind: CodeSymbolKind,
    node: TS.Node,
    nameNode?: TS.Node,
    container?: string,
    exported?: boolean
  ) => {
    if (!name || symbols.length >= MAX_SYMBOLS_PER_FILE) return;
    const start = posToLineCol((nameNode ?? node).getStart(sf));
    const end = posToLineCol(node.getEnd());
    symbols.push({
      name,
      kind,
      line: start.line,
      endLine: Math.max(start.line, end.line),
      col: start.col,
      signature: lineSignature(lines, start.line),
      ...(container ? { container } : {}),
      ...(exported ? { exported: true } : {}),
    });
  };

  const pushCall = (callerName: string, callerLine: number, rawCallee: string, callNode: TS.Node) => {
    if (!callerName || !rawCallee || calls.length >= MAX_CALLS_PER_FILE) return;
    const calleeName = imports[rawCallee] ?? rawCallee;
    if (calleeName.length < 2 || CALL_IGNORED_NAMES.has(calleeName)) return;
    const { line: calleeLine } = posToLineCol(callNode.getStart(sf));
    const key = `${callerName}:${callerLine}->${calleeName}:${calleeLine}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    calls.push({ callerName, callerLine, calleeName, calleeLine });
  };

  // First pass: collect top-level named import aliases so calls map back to original names.
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause?.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
      for (const spec of stmt.importClause.namedBindings.elements) {
        if (spec.propertyName) {
          imports[spec.name.text] = spec.propertyName.text;
        }
      }
    }
  }

  interface Scope {
    name: string;
    line: number;
    container?: string;
  }

  const visit = (node: TS.Node, activeFn: Scope | null, activeClass: string | undefined) => {
    // Function declaration
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      const start = posToLineCol(node.name.getStart(sf));
      pushSymbol(name, "function", node, node.name, activeClass ?? activeFn?.name, hasExportModifier(ts, node));
      const nextFn: Scope = { name, line: start.line, container: activeClass };
      if (node.body) ts.forEachChild(node.body, (c) => visit(c, nextFn, activeClass));
      return;
    }

    // Class declaration
    if (ts.isClassDeclaration(node) && node.name) {
      const clsName = node.name.text;
      pushSymbol(clsName, "class", node, node.name, activeClass, hasExportModifier(ts, node));
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && member.name) {
          const mName = member.name.getText(sf).replace(/^['"]|['"]$/g, "");
          const start = posToLineCol(member.name.getStart(sf));
          pushSymbol(mName, "method", member, member.name, clsName, hasExportModifier(ts, node));
          const nextFn: Scope = { name: mName, line: start.line, container: clsName };
          if (member.body) ts.forEachChild(member.body, (c) => visit(c, nextFn, clsName));
        } else if (ts.isConstructorDeclaration(member)) {
          const start = posToLineCol(member.getStart(sf));
          const nextFn: Scope = { name: clsName, line: start.line, container: clsName };
          if (member.body) ts.forEachChild(member.body, (c) => visit(c, nextFn, clsName));
        } else if (
          ts.isPropertyDeclaration(member) &&
          member.name &&
          member.initializer &&
          (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer))
        ) {
          const mName = member.name.getText(sf).replace(/^['"]|['"]$/g, "");
          const start = posToLineCol(member.name.getStart(sf));
          pushSymbol(mName, "method", member, member.name, clsName, hasExportModifier(ts, node));
          const nextFn: Scope = { name: mName, line: start.line, container: clsName };
          ts.forEachChild(member.initializer.body, (c) => visit(c, nextFn, clsName));
        } else {
          visit(member, activeFn, clsName);
        }
      }
      return;
    }

    // Interface / Type / Enum
    if (ts.isInterfaceDeclaration(node)) {
      pushSymbol(node.name.text, "interface", node, node.name, activeClass, hasExportModifier(ts, node));
      return;
    }
    if (ts.isTypeAliasDeclaration(node)) {
      pushSymbol(node.name.text, "type", node, node.name, activeClass, hasExportModifier(ts, node));
      return;
    }
    if (ts.isEnumDeclaration(node)) {
      pushSymbol(node.name.text, "enum", node, node.name, activeClass, hasExportModifier(ts, node));
      return;
    }

    // Variable statement (arrow functions, function expressions, exported constants)
    if (ts.isVariableStatement(node)) {
      const exported = hasExportModifier(ts, node);
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) {
          ts.forEachChild(decl, (c) => visit(c, activeFn, activeClass));
          continue;
        }
        const varName = decl.name.text;
        const init = decl.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          const start = posToLineCol(decl.name.getStart(sf));
          pushSymbol(varName, "const", decl, decl.name, activeClass ?? activeFn?.name, exported);
          const nextFn: Scope = { name: varName, line: start.line, container: activeClass };
          ts.forEachChild(init.body, (c) => visit(c, nextFn, activeClass));
        } else {
          if (exported && !activeFn && !activeClass) {
            pushSymbol(varName, "const", decl, decl.name, undefined, true);
          }
          if (init) visit(init, activeFn, activeClass);
        }
      }
      return;
    }

    // Call / New expressions
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = extractCalleeName(ts, node.expression);
      if (callee && activeFn) {
        pushCall(activeFn.name, activeFn.line, callee, node.expression);
      }
      // Continue descending into arguments and chained expressions.
      ts.forEachChild(node, (c) => visit(c, activeFn, activeClass));
      return;
    }

    ts.forEachChild(node, (c) => visit(c, activeFn, activeClass));
  };

  ts.forEachChild(sf, (c) => visit(c, null, undefined));
  return { symbols, calls, imports };
}

function parseGenericStructural(text: string, ext: string): ParsedFileAst {
  const symbols: CodeSymbol[] = [];
  const calls: CodeCallEdge[] = [];
  const lines = text.split("\n");
  const isMd = ext === ".md" || ext === ".mdx";
  const isPy = ext === ".py";
  const seenEdges = new Set<string>();

  let currentFn: { name: string; line: number; indent: number } | null = null;
  let currentClass: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#!") || (isPy && trimmed.startsWith("#"))) continue;

    const lineNo = i + 1;
    const indent = line.length - line.trimStart().length;

    if (isMd) {
      const hm = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hm && symbols.length < MAX_SYMBOLS_PER_FILE) {
        symbols.push({ name: hm[2].trim(), kind: "heading", line: lineNo, endLine: lineNo, col: 1, signature: trimmed.slice(0, 140) });
      }
      continue;
    }

    if (isPy && currentFn && indent <= currentFn.indent && !trimmed.startsWith("@")) {
      currentFn = null;
    }
    if (isPy && currentClass && indent === 0 && !trimmed.startsWith("class ")) {
      currentClass = undefined;
    }

    let matchedDef = false;
    const fnMatch =
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_]\w*)/.exec(trimmed) ||
      /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/.exec(trimmed) ||
      /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)/.exec(trimmed) ||
      /^(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(trimmed) ||
      /^(?:public|private|protected|static|async|final|\s)+function\s+([A-Za-z_]\w*)/.exec(trimmed);

    if (fnMatch) {
      const name = fnMatch[1];
      if (symbols.length < MAX_SYMBOLS_PER_FILE) {
        symbols.push({
          name,
          kind: currentClass ? "method" : "function",
          line: lineNo,
          endLine: lineNo,
          col: indent + 1,
          signature: trimmed.slice(0, 140),
          ...(currentClass ? { container: currentClass } : {}),
        });
      }
      currentFn = { name, line: lineNo, indent };
      matchedDef = true;
    }

    if (!matchedDef) {
      const clsMatch =
        /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_]\w*)/.exec(trimmed) ||
        /^(?:pub(?:\([^)]+\))?\s+)?struct\s+([A-Za-z_]\w*)/.exec(trimmed) ||
        /^type\s+([A-Za-z_]\w*)\s+struct\b/.exec(trimmed);
      if (clsMatch) {
        const name = clsMatch[1];
        if (symbols.length < MAX_SYMBOLS_PER_FILE) {
          symbols.push({ name, kind: "class", line: lineNo, endLine: lineNo, col: indent + 1, signature: trimmed.slice(0, 140) });
        }
        currentClass = name;
        matchedDef = true;
      }
    }

    if (!matchedDef) {
      const ifaceMatch =
        /^(?:export\s+)?interface\s+([A-Za-z_]\w*)/.exec(trimmed) ||
        /^(?:pub(?:\([^)]+\))?\s+)?trait\s+([A-Za-z_]\w*)/.exec(trimmed) ||
        /^type\s+([A-Za-z_]\w*)\s+interface\b/.exec(trimmed);
      if (ifaceMatch) {
        if (symbols.length < MAX_SYMBOLS_PER_FILE) {
          symbols.push({ name: ifaceMatch[1], kind: "interface", line: lineNo, endLine: lineNo, col: indent + 1, signature: trimmed.slice(0, 140) });
        }
        matchedDef = true;
      }
    }

    if (!matchedDef) {
      const enumMatch = /^(?:export\s+|pub(?:\([^)]+\))?\s+)?enum\s+([A-Za-z_]\w*)/.exec(trimmed);
      if (enumMatch) {
        if (symbols.length < MAX_SYMBOLS_PER_FILE) {
          symbols.push({ name: enumMatch[1], kind: "enum", line: lineNo, endLine: lineNo, col: indent + 1, signature: trimmed.slice(0, 140) });
        }
        matchedDef = true;
      }
    }

    if (!matchedDef) {
      const typeMatch = /^(?:export\s+)?type\s+([A-Za-z_]\w*)\s*=/.exec(trimmed);
      if (typeMatch) {
        if (symbols.length < MAX_SYMBOLS_PER_FILE) {
          symbols.push({ name: typeMatch[1], kind: "type", line: lineNo, endLine: lineNo, col: indent + 1, signature: trimmed.slice(0, 140) });
        }
        matchedDef = true;
      }
    }

    if (!matchedDef) {
      const constFnMatch = /^(?:export\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/.exec(trimmed);
      if (constFnMatch) {
        const name = constFnMatch[1];
        if (symbols.length < MAX_SYMBOLS_PER_FILE) {
          symbols.push({ name, kind: "const", line: lineNo, endLine: lineNo, col: indent + 1, signature: trimmed.slice(0, 140) });
        }
        currentFn = { name, line: lineNo, indent };
        matchedDef = true;
      }
    }

    // Extract call sites inside active function scope (including single-line bodies after `{` or `=>`).
    if (currentFn && calls.length < MAX_CALLS_PER_FILE) {
      let bodySlice = trimmed;
      if (matchedDef) {
        const braceIdx = trimmed.indexOf("{");
        const arrowIdx = trimmed.indexOf("=>");
        const colonIdx = isPy ? trimmed.indexOf(":") : -1;
        const splitAt = braceIdx >= 0 ? braceIdx + 1 : arrowIdx >= 0 ? arrowIdx + 2 : colonIdx >= 0 ? colonIdx + 1 : -1;
        bodySlice = splitAt >= 0 ? trimmed.slice(splitAt) : "";
      }
      if (bodySlice) {
        for (const m of bodySlice.matchAll(/(?:\.|::|->)?([A-Za-z_]\w*)\s*\(/g)) {
          const callee = m[1];
          if (callee.length < 2 || CALL_IGNORED_NAMES.has(callee)) continue;
          const key = `${currentFn.name}:${currentFn.line}->${callee}:${lineNo}`;
          if (seenEdges.has(key)) continue;
          seenEdges.add(key);
          calls.push({ callerName: currentFn.name, callerLine: currentFn.line, calleeName: callee, calleeLine: lineNo });
        }
      }
    }
  }

  return { symbols, calls, imports: {} };
}

/** Parse source file into AST symbols and call-graph edges. */
export function parseFileAst(text: string, ext: string): ParsedFileAst {
  const normExt = ext.toLowerCase();
  if (TS_JS_EXTS.has(normExt)) {
    const ts = loadTypeScript();
    if (ts) {
      try {
        return parseTypeScriptAst(text, normExt, ts);
      } catch {
        /* fall back to structural extractor */
      }
    }
  }
  return parseGenericStructural(text, normExt);
}

/** Backward-compatible symbol extractor (used by tests and callers). */
export function extractSymbols(text: string, ext: string): CodeSymbol[] {
  return parseFileAst(text, ext).symbols;
}
