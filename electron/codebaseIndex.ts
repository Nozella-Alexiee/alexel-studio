// Indeks konteks `@codebase` lokal (100% offline, tanpa cloud vector DB):
// - Memakai `walkFiles` (patuh `.gitignore` & `HEAVY_DIRS`)
// - Mengecualikan berkas sensitif (`isSensitiveFilePath`) dan symlink keluar workspace (`isRealPathWithin`)
// - Ekstraksi simbol ringan (fungsi, kelas, tipe, ekspor, heading) + peringkat BM25

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { walkFiles } from "./search";
import { isRealPathWithin, isSensitiveFilePath } from "./util";

export interface CodeSymbol {
  name: string;
  kind: "function" | "class" | "interface" | "type" | "const" | "heading";
  line: number;
  signature: string;
}

export interface CodebaseSearchHit {
  rel: string;
  path: string;
  score: number;
  symbols: CodeSymbol[];
  snippet: string;
}

interface IndexedDoc {
  abs: string;
  rel: string;
  mtimeMs: number;
  symbols: CodeSymbol[];
  tokens: Map<string, number>;
  length: number;
  lines: string[];
}

interface WorkspaceIndex {
  root: string;
  docs: Map<string, IndexedDoc>;
  df: Map<string, number>;
  avgDocLen: number;
  updatedAt: number;
}

const MAX_FILE_BYTES = 256 * 1024;
const MAX_INDEX_FILES = 8000;
const BM25_K1 = 1.5;
const BM25_B = 0.75;

const indexes = new Map<string, WorkspaceIndex>();

/** Tokenisasi identifier: pecah camelCase & snake_case menjadi token huruf kecil. */
export function tokenizeCode(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_./\\:-]+/g, " ");
  const raw = expanded.toLowerCase().match(/[a-z0-9]{2,}/g);
  return raw ?? [];
}

/** Ekstrak simbol utama (TS/JS, Python, Go, Rust, PHP, Java/C++, Markdown headings). */
export function extractSymbols(text: string, ext: string): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  const lines = text.split("\n");
  const isMd = ext === ".md" || ext === ".mdx";
  for (let i = 0; i < lines.length && symbols.length < 80; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (isMd) {
      const hm = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hm) {
        symbols.push({ name: hm[2].trim(), kind: "heading", line: i + 1, signature: trimmed.slice(0, 120) });
      }
      continue;
    }
    const fnMatch =
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_]\w*)/.exec(trimmed) ||
      /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/.exec(trimmed) ||
      /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)/.exec(trimmed) ||
      /^(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (fnMatch) {
      symbols.push({ name: fnMatch[1], kind: "function", line: i + 1, signature: trimmed.slice(0, 120) });
      continue;
    }
    const clsMatch = /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_]\w*)/.exec(trimmed) || /^(?:pub\s+)?struct\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (clsMatch) {
      symbols.push({ name: clsMatch[1], kind: "class", line: i + 1, signature: trimmed.slice(0, 120) });
      continue;
    }
    const ifaceMatch = /^(?:export\s+)?interface\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (ifaceMatch) {
      symbols.push({ name: ifaceMatch[1], kind: "interface", line: i + 1, signature: trimmed.slice(0, 120) });
      continue;
    }
    const typeMatch = /^(?:export\s+)?type\s+([A-Za-z_]\w*)\s*=/.exec(trimmed);
    if (typeMatch) {
      symbols.push({ name: typeMatch[1], kind: "type", line: i + 1, signature: trimmed.slice(0, 120) });
      continue;
    }
    const constFnMatch = /^(?:export\s+)?const\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/.exec(trimmed);
    if (constFnMatch) {
      symbols.push({ name: constFnMatch[1], kind: "const", line: i + 1, signature: trimmed.slice(0, 120) });
    }
  }
  return symbols;
}

function buildDocStats(abs: string, rel: string, mtimeMs: number, content: string): IndexedDoc {
  const ext = path.extname(rel).toLowerCase();
  const symbols = extractSymbols(content, ext);
  const symbolText = symbols.map((s) => `${s.name} ${s.name} ${s.signature}`).join(" ");
  // Beri bobot lebih pada path & nama simbol dengan mengulang tokennya.
  const combined = `${rel} ${rel} ${symbolText} ${content}`;
  const allTokens = tokenizeCode(combined);
  const tokens = new Map<string, number>();
  for (const t of allTokens) tokens.set(t, (tokens.get(t) ?? 0) + 1);
  return {
    abs,
    rel,
    mtimeMs,
    symbols,
    tokens,
    length: allTokens.length || 1,
    lines: content.split("\n"),
  };
}

function rebuildDf(docs: Map<string, IndexedDoc>): { df: Map<string, number>; avgDocLen: number } {
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const doc of docs.values()) {
    totalLen += doc.length;
    for (const term of doc.tokens.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  return { df, avgDocLen: docs.size ? totalLen / docs.size : 1 };
}

export async function indexWorkspace(root: string, opts?: { force?: boolean }): Promise<{ files: number; symbols: number; updatedAt: number }> {
  if (!root || !fs.existsSync(root)) return { files: 0, symbols: 0, updatedAt: Date.now() };
  const normRoot = path.resolve(root);
  const existing = !opts?.force ? indexes.get(normRoot) : undefined;
  const prevDocs = existing?.docs ?? new Map<string, IndexedDoc>();
  const nextDocs = new Map<string, IndexedDoc>();

  const files = (await walkFiles(normRoot)).slice(0, MAX_INDEX_FILES);
  for (const abs of files) {
    const rel = path.relative(normRoot, abs).replace(/\\/g, "/");
    if (!rel || isSensitiveFilePath(rel) || isSensitiveFilePath(abs)) continue;
    if (!isRealPathWithin(normRoot, abs)) continue;
    let st: fs.Stats;
    try {
      st = await fsp.lstat(abs);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) continue;
    } catch {
      continue;
    }
    const prev = prevDocs.get(abs);
    if (prev && prev.mtimeMs === st.mtimeMs) {
      nextDocs.set(abs, prev);
      continue;
    }
    try {
      const buf = await fsp.readFile(abs);
      if (buf.subarray(0, 4096).includes(0)) continue;
      const content = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      nextDocs.set(abs, buildDocStats(abs, rel, st.mtimeMs, content));
    } catch {
      /* abaikan berkas non-UTF8 / gagal baca */
    }
  }

  const { df, avgDocLen } = rebuildDf(nextDocs);
  const updatedAt = Date.now();
  indexes.set(normRoot, { root: normRoot, docs: nextDocs, df, avgDocLen, updatedAt });
  let symbolCount = 0;
  for (const d of nextDocs.values()) symbolCount += d.symbols.length;
  return { files: nextDocs.size, symbols: symbolCount, updatedAt };
}

export function invalidateCodebaseFile(root: string, filePath: string): void {
  const idx = indexes.get(path.resolve(root));
  if (!idx) return;
  const abs = path.resolve(filePath);
  if (idx.docs.delete(abs)) {
    const { df, avgDocLen } = rebuildDf(idx.docs);
    idx.df = df;
    idx.avgDocLen = avgDocLen;
  }
}

export function getCodebaseIndexStats(root: string): { indexed: boolean; files: number; symbols: number; updatedAt: number | null } {
  const idx = indexes.get(path.resolve(root));
  if (!idx) return { indexed: false, files: 0, symbols: 0, updatedAt: null };
  let symbols = 0;
  for (const d of idx.docs.values()) symbols += d.symbols.length;
  return { indexed: true, files: idx.docs.size, symbols, updatedAt: idx.updatedAt };
}

function buildSnippet(doc: IndexedDoc, queryTerms: string[], maxChars: number): string {
  if (!doc.lines.length) return "";
  let bestLine = 0;
  let bestHits = -1;
  for (let i = 0; i < doc.lines.length; i++) {
    const lower = doc.lines[i].toLowerCase();
    let hits = 0;
    for (const q of queryTerms) if (lower.includes(q)) hits++;
    if (hits > bestHits) {
      bestHits = hits;
      bestLine = i;
    }
  }
  const start = Math.max(0, bestLine - 3);
  const end = Math.min(doc.lines.length, bestLine + 12);
  let out = doc.lines
    .slice(start, end)
    .map((l, idx) => `${start + idx + 1}: ${l}`)
    .join("\n");
  if (out.length > maxChars) out = out.slice(0, maxChars) + "\n…";
  return out;
}

export async function searchCodebase(
  root: string,
  query: string,
  opts?: { limit?: number; maxSnippetChars?: number }
): Promise<CodebaseSearchHit[]> {
  if (!root || !fs.existsSync(root)) return [];
  const normRoot = path.resolve(root);
  if (!indexes.has(normRoot)) {
    await indexWorkspace(normRoot);
  }
  const idx = indexes.get(normRoot);
  if (!idx || !idx.docs.size) return [];

  const qTerms = [...new Set(tokenizeCode(query))];
  const limit = Math.max(1, Math.min(20, opts?.limit ?? 8));
  const maxSnippetChars = opts?.maxSnippetChars ?? 1400;

  if (!qTerms.length) {
    return [...idx.docs.values()].slice(0, limit).map((d) => ({
      rel: d.rel,
      path: d.abs,
      score: 1,
      symbols: d.symbols.slice(0, 12),
      snippet: buildSnippet(d, [], maxSnippetChars),
    }));
  }

  const N = idx.docs.size;
  const scored: { doc: IndexedDoc; score: number }[] = [];
  for (const doc of idx.docs.values()) {
    let score = 0;
    for (const term of qTerms) {
      const tf = doc.tokens.get(term) ?? 0;
      if (!tf) continue;
      const df = idx.df.get(term) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const num = tf * (BM25_K1 + 1);
      const den = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.length / idx.avgDocLen));
      score += idf * (num / den);
    }
    if (score > 0) scored.push({ doc, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ doc, score }) => ({
    rel: doc.rel,
    path: doc.abs,
    score: Number(score.toFixed(3)),
    symbols: doc.symbols.slice(0, 12),
    snippet: buildSnippet(doc, qTerms, maxSnippetChars),
  }));
}
