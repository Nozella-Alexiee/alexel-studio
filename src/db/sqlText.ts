// Query text helpers: statement at cursor (SQL separated by `;`; Mongo/Redis separated by blank lines),
// Monaco language mapping, and schema-aware SQL completion registry.

import type * as Monaco from "monaco-editor";
import type { DbKind, DbSchema } from "../../electron/db/types";
import { uriToPath } from "../editor/lsp";
import { completionSchema } from "./state";

/** SQL statement ranges (semicolons outside strings/comments). */
export function sqlRanges(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let start = 0;
  let q: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (!q && c === "-" && n === "-") {
      const e = text.indexOf("\n", i);
      i = e < 0 ? text.length : e;
      continue;
    }
    if (!q && c === "/" && n === "*") {
      const e = text.indexOf("*/", i + 2);
      i = e < 0 ? text.length : e + 1;
      continue;
    }
    if (q) {
      if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") q = c;
    else if (c === ";") {
      out.push({ from: start, to: i + 1 });
      start = i + 1;
    }
  }
  out.push({ from: start, to: text.length });
  return out.filter((r) => text.slice(r.from, r.to).replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "").replace(/;/g, "").trim());
}

/** Blank-line-delimited blocks (Mongo/Redis). */
function blockRanges(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const re = /\n\s*\n/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ from: start, to: m.index });
    start = m.index + m[0].length;
  }
  out.push({ from: start, to: text.length });
  return out.filter((r) => text.slice(r.from, r.to).trim());
}

/** Text executed by "Run": statement/block at cursor. */
export function statementAt(text: string, pos: number, kind: DbKind): string {
  const ranges = kind === "mongodb" || kind === "redis" ? blockRanges(text) : sqlRanges(text);
  const hit = ranges.find((r) => pos >= r.from && pos <= r.to) ?? ranges.filter((r) => r.to <= pos).pop() ?? ranges[0];
  return hit ? text.slice(hit.from, hit.to).trim().replace(/;\s*$/, "") : "";
}

/** Monaco language ID for each database kind. */
export function queryMonacoLanguage(kind: DbKind): string {
  if (kind === "mongodb") return "javascript";
  if (kind === "redis") return "plaintext";
  return "sql";
}

// ---- SQL schema completion registry ------------------------------------------------------

const schemaRegistry = new Map<string, Record<string, string[]>>();

function normalizeSchemaKey(key: string): string {
  return key.startsWith("file://") ? uriToPath(key) : key;
}

export function setSqlSchema(key: string, kind: DbKind, schemas?: DbSchema[]): void {
  const norm = normalizeSchemaKey(key);
  if (!schemas?.length || kind === "mongodb" || kind === "redis") {
    schemaRegistry.delete(norm);
    return;
  }
  schemaRegistry.set(norm, completionSchema(schemas, kind));
}

export function clearSqlSchema(key: string): void {
  schemaRegistry.delete(normalizeSchemaKey(key));
}

export interface SqlSuggestion {
  label: string;
  kind: "table" | "column";
  detail?: string;
}

/** Return table or `table.column` suggestions for the registered schema key. */
export function sqlSchemaSuggestions(key: string, linePrefix: string): SqlSuggestion[] {
  const map = schemaRegistry.get(normalizeSchemaKey(key));
  if (!map) return [];
  const qual = /([A-Za-z_][\w.]*)\.\w*$/.exec(linePrefix);
  if (qual) {
    const tbl = qual[1];
    const cols = map[tbl] ?? map[tbl.toLowerCase()];
    if (!cols) return [];
    return cols.map((c) => ({ label: c, kind: "column", detail: tbl }));
  }
  const out: SqlSuggestion[] = [];
  const seenCols = new Set<string>();
  for (const [table, cols] of Object.entries(map)) {
    out.push({ label: table, kind: "table", detail: "table" });
    for (const col of cols) {
      if (seenCols.has(col)) continue;
      seenCols.add(col);
      out.push({ label: col, kind: "column", detail: table });
    }
  }
  return out;
}

/** Register one global Monaco SQL schema CompletionItemProvider (idempotent). */
export function ensureSqlCompletionProvider(monacoApi: typeof Monaco): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__alexelSqlCompletionProvider || typeof monacoApi.languages?.registerCompletionItemProvider !== "function") return;
  g.__alexelSqlCompletionProvider = true;
  const langs = monacoApi.languages;
  langs.registerCompletionItemProvider("sql", {
    triggerCharacters: ["."],
    provideCompletionItems(model, position) {
      const uriStr = model.uri.toString();
      const key = model.uri.scheme === "file" ? uriToPath(uriStr) : uriStr;
      const linePrefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const items = sqlSchemaSuggestions(key, linePrefix);
      if (!items.length) return { suggestions: [] };
      const word = model.getWordUntilPosition(position);
      const range: Monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      return {
        suggestions: items.map((it) => ({
          label: it.label,
          kind: it.kind === "table" ? langs.CompletionItemKind.Struct : langs.CompletionItemKind.Field,
          detail: it.detail,
          insertText: it.label,
          range,
        })),
      };
    },
  });
}

/** Files treated as database query buffers. */
export const isQueryFile = (path: string) => /\.(sql|psql|pgsql|mysql|sqlite|mongodb|mongo|redis)$/i.test(path);
export const kindHint = (path: string): DbKind | null => (/\.(mongodb|mongo)$/i.test(path) ? "mongodb" : /\.redis$/i.test(path) ? "redis" : null);
