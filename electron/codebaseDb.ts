// Persistent SQLite FTS5 + AST symbol/call-graph + hybrid vector store.
// Powered by Node's built-in `node:sqlite` (DatabaseSync) — zero native addon compilation.

import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expandForFts, parseFileAst, tokenizeCode, type CodeSymbol, type CodeSymbolKind } from "./codebaseAst";
import {
  bufferToVector,
  cosineSimilarity,
  embedTexts,
  sanitizeEmbeddingError,
  vectorToBuffer,
  type EmbedCallOptions,
  type EmbeddingProvider,
  type EmbeddingRuntimeConfig,
} from "./codebaseEmbeddings";
import { walkFiles } from "./search";
import { isRealPathWithin, isSensitiveFilePath } from "./util";

export interface CodebaseSearchHit {
  rel: string;
  path: string;
  score: number;
  symbols: CodeSymbol[];
  snippet: string;
  mode?: "hybrid" | "bm25";
}

export interface WorkspaceSymbolHit {
  name: string;
  kind: CodeSymbolKind;
  rel: string;
  path: string;
  line: number;
  endLine: number;
  col: number;
  signature: string;
  container?: string;
  exported?: boolean;
}

export interface CallHierarchyItem {
  name: string;
  kind: CodeSymbolKind | "unknown";
  rel: string;
  path: string;
  line: number;
  callSiteLine: number;
  signature: string;
  container?: string;
  children?: CallHierarchyItem[];
}

export interface CallHierarchyResult {
  symbol: string;
  definitions: WorkspaceSymbolHit[];
  incoming: CallHierarchyItem[];
  outgoing: CallHierarchyItem[];
}

export interface CodebaseIndexStats {
  indexed: boolean;
  files: number;
  symbols: number;
  calls: number;
  embeddings: number;
  provider: EmbeddingProvider;
  model: string;
  updatedAt: number | null;
  backend: "sqlite-fts5";
  workerIsolated?: boolean;
  workerPid?: number;
}

export interface EmbedWorkspaceResult {
  embedded: number;
  skipped: number;
  total: number;
  provider: EmbeddingProvider;
  model: string;
  error?: string;
}

const SCHEMA_VERSION = "2";
const MAX_FILE_BYTES = 256 * 1024;
const MAX_INDEX_FILES = 8000;
const INDEX_BATCH_SIZE = 100;
const MAX_FTS_TERMS = 32;
const EMBED_BATCH_SIZE = 16;

function defaultCacheDir(): string {
  const uid =
    typeof process.getuid === "function"
      ? String(process.getuid())
      : (process.env.USERNAME || process.env.USER || "user").replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(os.tmpdir(), `alexel-codebase-index-${uid}`);
}

function dbFilePath(root: string, cacheDir: string): string {
  const hash = createHash("sha1").update(root).digest("hex").slice(0, 16);
  return path.join(cacheDir, `${hash}.sqlite`);
}

function isSqliteCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { errcode?: unknown; errstr?: unknown; message?: unknown };
  const msg = `${typeof rec.errstr === "string" ? rec.errstr : ""} ${typeof rec.message === "string" ? rec.message : ""}`;
  const errcode = typeof rec.errcode === "number" ? rec.errcode : null;
  const baseCode = errcode !== null ? errcode & 0xff : null;

  // Never unlink a live database on transient lock/busy/I/O errors.
  // SQLITE_BUSY = 5, SQLITE_LOCKED = 6
  if (baseCode === 5 || baseCode === 6 || /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(msg)) {
    return false;
  }

  // SQLITE_CORRUPT = 11, SQLITE_NOTADB = 26
  if (baseCode === 11 || baseCode === 26) return true;
  return /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|not a database|malformed database schema/i.test(
    msg
  );
}

function openDatabase(filePath: string): DatabaseSync {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink()) {
    throw new Error("Codebase index cache directory must not be a symbolic link.");
  }
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* ignore chmod failures on non-POSIX filesystems */
  }
  const init = () => {
    const db = new DatabaseSync(filePath);
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA synchronous = NORMAL;");
      db.exec("PRAGMA temp_store = MEMORY;");
      ensureSchema(db);
      return db;
    } catch (err) {
      try {
        db.close();
      } catch {
        /* ignore close errors */
      }
      throw err;
    }
  };
  try {
    return init();
  } catch (err) {
    if (!isSqliteCorruptionError(err)) {
      throw err;
    }
    // Recreate cleanly only if the SQLite file itself is malformed/corrupted.
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        fs.rmSync(`${filePath}${suffix}`, { force: true });
      } catch {
        /* ignore cleanup errors */
      }
    }
    return init();
  }
}

function ensureSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  const verRow = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value?: string } | undefined;
  if (verRow?.value !== SCHEMA_VERSION) {
    db.exec(`
      DROP TABLE IF EXISTS docs_fts;
      DROP TABLE IF EXISTS files;
      DROP TABLE IF EXISTS symbols;
      DROP TABLE IF EXISTS calls;
      DROP TABLE IF EXISTS embeddings;
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      rel TEXT PRIMARY KEY,
      abs TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      size INTEGER NOT NULL,
      content TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
      rel,
      symbols_text,
      content,
      tokenize='unicode61'
    );
    CREATE TABLE IF NOT EXISTS symbols (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel TEXT NOT NULL,
      abs TEXT NOT NULL,
      name TEXT NOT NULL,
      name_lower TEXT NOT NULL,
      kind TEXT NOT NULL,
      line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      col INTEGER NOT NULL,
      signature TEXT NOT NULL,
      container TEXT,
      exported INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_symbols_rel ON symbols(rel);
    CREATE INDEX IF NOT EXISTS idx_symbols_name_lower ON symbols(name_lower);
    CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);

    CREATE TABLE IF NOT EXISTS calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rel TEXT NOT NULL,
      abs TEXT NOT NULL,
      caller_name TEXT NOT NULL,
      caller_line INTEGER NOT NULL,
      callee_name TEXT NOT NULL,
      callee_line INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_calls_rel ON calls(rel);
    CREATE INDEX IF NOT EXISTS idx_calls_caller ON calls(caller_name);
    CREATE INDEX IF NOT EXISTS idx_calls_callee ON calls(callee_name);

    CREATE TABLE IF NOT EXISTS embeddings (
      rel TEXT PRIMARY KEY,
      mtime_ms REAL NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      dims INTEGER NOT NULL,
      vector BLOB NOT NULL
    );
  `);

  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
}

function buildSnippet(content: string, queryTerms: string[], maxChars: number): string {
  const lines = content.split("\n");
  if (!lines.length) return "";
  let bestLine = 0;
  let bestHits = -1;
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i].toLowerCase();
    let hits = 0;
    for (const q of queryTerms) if (lower.includes(q)) hits++;
    if (hits > bestHits) {
      bestHits = hits;
      bestLine = i;
    }
  }
  const start = Math.max(0, bestLine - 3);
  const end = Math.min(lines.length, bestLine + 12);
  let out = lines
    .slice(start, end)
    .map((l, idx) => `${start + idx + 1}: ${l}`)
    .join("\n");
  if (out.length > maxChars) out = out.slice(0, maxChars) + "\n…";
  return out;
}

function makeEmbeddingText(rel: string, symbols: CodeSymbol[], content: string): string {
  const symHeader = symbols
    .slice(0, 40)
    .map((s) => `${s.kind} ${s.name}: ${s.signature}`)
    .join("\n");
  return `File: ${rel}\n${symHeader ? `Symbols:\n${symHeader}\n` : ""}\n${content.slice(0, 4500)}`;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("CodebaseStore aborted."));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new Error("CodebaseStore aborted."));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        cleanup();
        resolve(v);
      },
      (e) => {
        cleanup();
        reject(e);
      }
    );
  });
}

export class CodebaseStore {
  readonly root: string;
  readonly dbPath: string;
  private db: DatabaseSync;
  private closed = false;
  private inTx = false;
  private opChain: Promise<void> = Promise.resolve();
  private embedChain: Promise<void> = Promise.resolve();
  private embedAbort: AbortController | null = null;

  constructor(root: string, cacheDir = defaultCacheDir()) {
    this.root = path.resolve(root);
    this.dbPath = dbFilePath(this.root, cacheDir);
    this.db = openDatabase(this.dbPath);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("CodebaseStore is closed.");
  }

  private enqueueOp<T>(fn: () => Promise<T> | T): Promise<T> {
    const p = this.opChain.then(fn, fn);
    this.opChain = p.then(
      () => undefined,
      () => undefined
    );
    return p;
  }

  private runTxSync<T>(fn: () => T): T {
    this.assertOpen();
    if (this.inTx) throw new Error("Nested SQLite transaction prevented.");
    this.inTx = true;
    this.db.exec("BEGIN");
    try {
      const res = fn();
      this.db.exec("COMMIT");
      return res;
    } catch (e) {
      if (!this.closed) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          /* ignore rollback failure */
        }
      }
      throw e;
    } finally {
      this.inTx = false;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.embedAbort?.abort();
    try {
      this.db.close();
    } catch {
      /* ignore close errors */
    }
  }

  async closeAsync(): Promise<void> {
    if (this.closed) {
      await Promise.allSettled([this.opChain, this.embedChain]);
      return;
    }
    this.closed = true;
    this.embedAbort?.abort();
    await Promise.allSettled([this.opChain, this.embedChain]);
    try {
      this.db.close();
    } catch {
      /* ignore close errors */
    }
  }

  private getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  }

  private upsertFileTx(rel: string, abs: string, mtimeMs: number, size: number, content: string, now: number): number {
    const ext = path.extname(rel).toLowerCase();
    const ast = parseFileAst(content, ext);
    const symbolText = ast.symbols.map((s) => `${s.name} ${s.signature}`).join(" ");

    this.db.prepare("DELETE FROM docs_fts WHERE rel = ?").run(rel);
    this.db.prepare("DELETE FROM symbols WHERE rel = ?").run(rel);
    this.db.prepare("DELETE FROM calls WHERE rel = ?").run(rel);

    this.db
      .prepare("INSERT OR REPLACE INTO files (rel, abs, mtime_ms, size, content, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(rel, abs, mtimeMs, size, content, now);

    this.db
      .prepare("INSERT INTO docs_fts (rel, symbols_text, content) VALUES (?, ?, ?)")
      .run(rel, expandForFts(`${rel} ${symbolText}`), expandForFts(content));

    const insSym = this.db.prepare(
      "INSERT INTO symbols (rel, abs, name, name_lower, kind, line, end_line, col, signature, container, exported) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const s of ast.symbols) {
      insSym.run(
        rel,
        abs,
        s.name,
        s.name.toLowerCase(),
        s.kind,
        s.line,
        s.endLine ?? s.line,
        s.col ?? 1,
        s.signature,
        s.container ?? null,
        s.exported ? 1 : 0
      );
    }

    const insCall = this.db.prepare(
      "INSERT INTO calls (rel, abs, caller_name, caller_line, callee_name, callee_line) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const c of ast.calls) {
      insCall.run(rel, abs, c.callerName, c.callerLine, c.calleeName, c.calleeLine);
    }

    // Invalidate stale embedding vector if mtime changed.
    this.db.prepare("DELETE FROM embeddings WHERE rel = ? AND mtime_ms != ?").run(rel, mtimeMs);
    return ast.symbols.length;
  }

  private deleteRel(rel: string): boolean {
    const r = this.db.prepare("DELETE FROM files WHERE rel = ?").run(rel);
    this.db.prepare("DELETE FROM docs_fts WHERE rel = ?").run(rel);
    this.db.prepare("DELETE FROM symbols WHERE rel = ?").run(rel);
    this.db.prepare("DELETE FROM calls WHERE rel = ?").run(rel);
    this.db.prepare("DELETE FROM embeddings WHERE rel = ?").run(rel);
    return Number(r.changes) > 0;
  }

  private async readEligibleFile(abs: string): Promise<{ rel: string; abs: string; mtimeMs: number; size: number; content: string } | null> {
    const normAbs = path.resolve(abs);
    const rel = path.relative(this.root, normAbs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    if (isSensitiveFilePath(rel) || isSensitiveFilePath(normAbs)) return null;
    if (!isRealPathWithin(this.root, normAbs)) return null;
    let st: fs.Stats;
    try {
      st = await fsp.lstat(normAbs);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;
    } catch {
      return null;
    }
    try {
      const buf = await fsp.readFile(normAbs);
      if (buf.subarray(0, 4096).includes(0)) return null;
      const content = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      return { rel, abs: normAbs, mtimeMs: st.mtimeMs, size: st.size, content };
    } catch {
      return null;
    }
  }

  async indexWorkspace(opts?: { force?: boolean }): Promise<{ files: number; symbols: number; calls: number; updatedAt: number }> {
    return this.enqueueOp(async () => {
      if (this.closed || !fs.existsSync(this.root)) return { files: 0, symbols: 0, calls: 0, updatedAt: Date.now() };
      const existingRows = this.db.prepare("SELECT rel, mtime_ms FROM files").all() as { rel: string; mtime_ms: number }[];
      const existingMtime = new Map<string, number>();
      for (const r of existingRows) existingMtime.set(r.rel, r.mtime_ms);

      const walked = (await walkFiles(this.root)).slice(0, MAX_INDEX_FILES);
      if (this.closed) return { files: 0, symbols: 0, calls: 0, updatedAt: Date.now() };
      const seenRels = new Set<string>();
      const batch: { rel: string; abs: string; mtimeMs: number; size: number; content: string }[] = [];
      const now = Date.now();

      const flushBatch = () => {
        if (!batch.length || this.closed) {
          batch.length = 0;
          return;
        }
        this.runTxSync(() => {
          for (const f of batch) {
            this.upsertFileTx(f.rel, f.abs, f.mtimeMs, f.size, f.content, now);
          }
        });
        batch.length = 0;
      };

      for (const abs of walked) {
        if (this.closed) return { files: 0, symbols: 0, calls: 0, updatedAt: Date.now() };
        const normAbs = path.resolve(abs);
        const rel = path.relative(this.root, normAbs).replace(/\\/g, "/");
        if (!rel || isSensitiveFilePath(rel) || isSensitiveFilePath(normAbs)) continue;
        if (!isRealPathWithin(this.root, normAbs)) continue;
        let st: fs.Stats;
        try {
          st = await fsp.lstat(normAbs);
          if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) continue;
        } catch {
          continue;
        }
        seenRels.add(rel);
        if (!opts?.force && existingMtime.get(rel) === st.mtimeMs) continue;
        try {
          const buf = await fsp.readFile(normAbs);
          if (buf.subarray(0, 4096).includes(0)) continue;
          const content = new TextDecoder("utf-8", { fatal: true }).decode(buf);
          batch.push({ rel, abs: normAbs, mtimeMs: st.mtimeMs, size: st.size, content });
          if (batch.length >= INDEX_BATCH_SIZE) flushBatch();
        } catch {
          seenRels.delete(rel);
        }
      }

      if (this.closed) return { files: 0, symbols: 0, calls: 0, updatedAt: Date.now() };
      const toDelete: string[] = [];
      for (const rel of existingMtime.keys()) {
        if (!seenRels.has(rel)) toDelete.push(rel);
      }

      this.runTxSync(() => {
        for (const rel of toDelete) this.deleteRel(rel);
        for (const f of batch) {
          this.upsertFileTx(f.rel, f.abs, f.mtimeMs, f.size, f.content, now);
        }
        this.setMeta("updated_at", String(now));
        this.setMeta("indexed", "1");
      });
      batch.length = 0;

      const stats = this.getStats();
      return { files: stats.files, symbols: stats.symbols, calls: stats.calls, updatedAt: now };
    });
  }

  /** Live incremental update for file watcher events (re-parses changed files, deletes removed ones). */
  async updateFiles(filePaths: string[]): Promise<{ updated: number; removed: number }> {
    return this.enqueueOp(async () => {
      if (this.closed) return { updated: 0, removed: 0 };
      let updated = 0;
      let removed = 0;
      const now = Date.now();
      const prepared: { rel: string; data: { rel: string; abs: string; mtimeMs: number; size: number; content: string } | null }[] = [];

      for (const p of filePaths) {
        const normAbs = path.resolve(p);
        const rel = path.relative(this.root, normAbs).replace(/\\/g, "/");
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
        const data = await this.readEligibleFile(normAbs);
        prepared.push({ rel, data });
      }

      if (this.closed || !prepared.length) return { updated: 0, removed: 0 };

      this.runTxSync(() => {
        for (const item of prepared) {
          if (item.data) {
            this.upsertFileTx(item.data.rel, item.data.abs, item.data.mtimeMs, item.data.size, item.data.content, now);
            updated++;
          } else if (this.deleteRel(item.rel)) {
            removed++;
          }
        }
        this.setMeta("updated_at", String(now));
      });

      return { updated, removed };
    });
  }

  /** Remove a single file from the index (used by invalidateCodebaseFile). */
  removeFile(filePath: string): boolean {
    if (this.closed) return false;
    const normAbs = path.resolve(filePath);
    const rel = path.relative(this.root, normAbs).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..")) return false;
    return this.runTxSync(() => {
      const removed = this.deleteRel(rel);
      if (removed) this.setMeta("updated_at", String(Date.now()));
      return removed;
    });
  }

  getSymbolsForRel(rel: string, limit = 16): CodeSymbol[] {
    const rows = this.db
      .prepare("SELECT name, kind, line, end_line, col, signature, container, exported FROM symbols WHERE rel = ? ORDER BY line ASC LIMIT ?")
      .all(rel, limit) as {
      name: string;
      kind: CodeSymbolKind;
      line: number;
      end_line: number;
      col: number;
      signature: string;
      container: string | null;
      exported: number;
    }[];
    return rows.map((r) => ({
      name: r.name,
      kind: r.kind,
      line: r.line,
      endLine: r.end_line,
      col: r.col,
      signature: r.signature,
      ...(r.container ? { container: r.container } : {}),
      ...(r.exported ? { exported: true } : {}),
    }));
  }

  getStats(embedCfg?: { provider: EmbeddingProvider; model: string }): CodebaseIndexStats {
    const indexed = this.getMeta("indexed") === "1";
    const updatedRaw = this.getMeta("updated_at");
    const files = Number((this.db.prepare("SELECT COUNT(*) AS c FROM files").get() as { c?: number })?.c ?? 0);
    const symbols = Number((this.db.prepare("SELECT COUNT(*) AS c FROM symbols").get() as { c?: number })?.c ?? 0);
    const calls = Number((this.db.prepare("SELECT COUNT(*) AS c FROM calls").get() as { c?: number })?.c ?? 0);
    const provider = embedCfg?.provider ?? "none";
    const model = embedCfg?.model ?? "";
    const embeddings =
      provider !== "none" && model
        ? Number(
            (this.db.prepare("SELECT COUNT(*) AS c FROM embeddings WHERE provider = ? AND model = ?").get(provider, model) as { c?: number })?.c ?? 0
          )
        : Number((this.db.prepare("SELECT COUNT(*) AS c FROM embeddings").get() as { c?: number })?.c ?? 0);
    return {
      indexed,
      files,
      symbols,
      calls,
      embeddings,
      provider,
      model,
      updatedAt: updatedRaw ? Number(updatedRaw) : null,
      backend: "sqlite-fts5",
    };
  }

  /** Build/refresh semantic embeddings for indexed files using the configured local/BYOK provider. */
  async embedWorkspace(
    embedCfg: EmbeddingRuntimeConfig,
    opts?: EmbedCallOptions & { maxFiles?: number }
  ): Promise<EmbedWorkspaceResult> {
    if (embedCfg.provider === "none" || this.closed) {
      return { embedded: 0, skipped: 0, total: 0, provider: embedCfg.provider, model: embedCfg.model };
    }
    const run = this.embedChain.then(async (): Promise<EmbedWorkspaceResult> => {
      if (this.closed) {
        return { embedded: 0, skipped: 0, total: 0, provider: embedCfg.provider, model: embedCfg.model };
      }
      const ac = new AbortController();
      this.embedAbort = ac;

      const maxFiles = opts?.maxFiles ?? 400;
      let allFiles: { rel: string; mtime_ms: number; content: string }[] = [];
      let pending: { rel: string; mtime_ms: number; content: string }[] = [];
      let skipped = 0;
      let embedded = 0;

      try {
        await this.enqueueOp(() => {
          if (this.closed) return;
          allFiles = this.db
            .prepare("SELECT rel, mtime_ms, content FROM files ORDER BY updated_at DESC LIMIT ?")
            .all(maxFiles) as { rel: string; mtime_ms: number; content: string }[];

          const existing = new Map<string, number>();
          const embRows = this.db
            .prepare("SELECT rel, mtime_ms FROM embeddings WHERE provider = ? AND model = ?")
            .all(embedCfg.provider, embedCfg.model) as { rel: string; mtime_ms: number }[];
          for (const r of embRows) existing.set(r.rel, r.mtime_ms);

          pending = allFiles.filter((f) => existing.get(f.rel) !== f.mtime_ms);
          skipped = allFiles.length - pending.length;
        });

        for (let i = 0; i < pending.length; i += EMBED_BATCH_SIZE) {
          if (this.closed || ac.signal.aborted) break;
          const batch = pending.slice(i, i + EMBED_BATCH_SIZE);
          const texts = await this.enqueueOp(() => {
            if (this.closed) return [] as string[];
            return batch.map((f) => makeEmbeddingText(f.rel, this.getSymbolsForRel(f.rel, 40), f.content));
          });
          if (!texts.length || this.closed || ac.signal.aborted) break;

          const vectors = await raceWithAbort(embedTexts(texts, embedCfg, opts), ac.signal);
          if (this.closed || ac.signal.aborted) break;

          await this.enqueueOp(() => {
            if (this.closed || ac.signal.aborted) return;
            this.runTxSync(() => {
              const checkFile = this.db.prepare("SELECT mtime_ms FROM files WHERE rel = ?");
              const ins = this.db.prepare(
                "INSERT OR REPLACE INTO embeddings (rel, mtime_ms, provider, model, dims, vector) VALUES (?, ?, ?, ?, ?, ?)"
              );
              for (let j = 0; j < batch.length; j++) {
                const vec = vectors[j];
                if (!vec?.length) continue;
                const current = checkFile.get(batch[j].rel) as { mtime_ms: number } | undefined;
                if (!current || current.mtime_ms !== batch[j].mtime_ms) continue;
                ins.run(batch[j].rel, batch[j].mtime_ms, embedCfg.provider, embedCfg.model, vec.length, vectorToBuffer(vec));
                embedded++;
              }
            });
          });
        }
        return { embedded, skipped, total: allFiles.length, provider: embedCfg.provider, model: embedCfg.model };
      } catch (e) {
        if (this.closed || ac.signal.aborted) {
          return { embedded, skipped, total: allFiles.length, provider: embedCfg.provider, model: embedCfg.model };
        }
        return {
          embedded,
          skipped,
          total: allFiles.length,
          provider: embedCfg.provider,
          model: embedCfg.model,
          error: sanitizeEmbeddingError(e instanceof Error ? e.message : String(e), embedCfg.apiKey),
        };
      } finally {
        if (this.embedAbort === ac) this.embedAbort = null;
      }
    });
    this.embedChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /** Hybrid retrieval: SQLite FTS5 BM25 + AST symbol boost + optional local/BYOK semantic cosine reranking. */
  async search(
    query: string,
    opts?: { limit?: number; maxSnippetChars?: number; embedConfig?: EmbeddingRuntimeConfig | null; embedOpts?: EmbedCallOptions }
  ): Promise<CodebaseSearchHit[]> {
    if (this.closed) return [];
    const limit = Math.max(1, Math.min(20, opts?.limit ?? 8));
    const maxSnippetChars = opts?.maxSnippetChars ?? 1400;
    const qTerms = [...new Set(tokenizeCode(query))].slice(0, MAX_FTS_TERMS);

    if (!qTerms.length) {
      const rows = this.db.prepare("SELECT rel, abs, content FROM files ORDER BY rel ASC LIMIT ?").all(limit) as {
        rel: string;
        abs: string;
        content: string;
      }[];
      return rows.map((r) => ({
        rel: r.rel,
        path: r.abs,
        score: 1,
        symbols: this.getSymbolsForRel(r.rel, 12),
        snippet: buildSnippet(r.content, [], maxSnippetChars),
        mode: "bm25",
      }));
    }

    // 1. SQLite FTS5 BM25 retrieval (weights: rel=4.0, symbols=3.0, content=1.0).
    const matchExpr = qTerms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(" OR ");
    const ftsRows = this.db
      .prepare(
        `SELECT docs_fts.rel AS rel, files.abs AS abs, files.content AS content,
                bm25(docs_fts, 4.0, 3.0, 1.0) AS rank
         FROM docs_fts
         JOIN files ON files.rel = docs_fts.rel
         WHERE docs_fts MATCH ?
         ORDER BY rank ASC
         LIMIT ?`
      )
      .all(matchExpr, Math.max(limit * 4, 32)) as { rel: string; abs: string; content: string; rank: number }[];

    const bm25Scores = new Map<string, { abs: string; content: string; raw: number }>();
    let maxBm25 = 0;
    for (const r of ftsRows) {
      const raw = Math.max(0.001, -Number(r.rank));
      if (raw > maxBm25) maxBm25 = raw;
      bm25Scores.set(r.rel, { abs: r.abs, content: r.content, raw });
    }

    // 2. AST symbol boost for exact/substring symbol matches.
    const symBoost = new Map<string, number>();
    const rawLower = query.trim().toLowerCase();
    if (rawLower.length > 0 && rawLower.length <= 200) {
      const escaped = rawLower.replace(/[%_\\]/g, "\\$&");
      const symRows = this.db
        .prepare("SELECT rel, name_lower FROM symbols WHERE name_lower LIKE ? ESCAPE '\\' LIMIT 80")
        .all(`%${escaped}%`) as { rel: string; name_lower: string }[];
      for (const s of symRows) {
        const boost = s.name_lower === rawLower ? 0.5 : 0.2;
        symBoost.set(s.rel, Math.max(symBoost.get(s.rel) ?? 0, boost));
      }
    }

    // 3. Optional hybrid semantic retrieval via stored vectors.
    const semanticScores = new Map<string, number>();
    let usedHybrid = false;
    const embedCfg = opts?.embedConfig;
    if (embedCfg && embedCfg.provider !== "none" && embedCfg.model) {
      const vecRows = this.db
        .prepare("SELECT rel, vector FROM embeddings WHERE provider = ? AND model = ?")
        .all(embedCfg.provider, embedCfg.model) as { rel: string; vector: Uint8Array }[];

      if (vecRows.length > 0) {
        try {
          const [qVec] = await embedTexts([query], embedCfg, { ...opts?.embedOpts, timeoutMs: opts?.embedOpts?.timeoutMs ?? 4500 });
          if (qVec?.length) {
            usedHybrid = true;
            for (const row of vecRows) {
              const docVec = bufferToVector(row.vector);
              if (docVec.length !== qVec.length) continue;
              const cos = cosineSimilarity(qVec, docVec);
              if (cos > 0.15) semanticScores.set(row.rel, cos);
            }
          }
        } catch {
          // Graceful fallback to pure FTS5 BM25 + AST when provider is offline/unavailable.
          usedHybrid = false;
        }
      }
    }

    // 4. Combine candidates.
    const candidateRels = new Set<string>([...bm25Scores.keys()]);
    if (usedHybrid) {
      const topSemantic = [...semanticScores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, Math.max(limit * 3, 24));
      for (const [rel] of topSemantic) candidateRels.add(rel);
    }

    if (this.closed) return [];
    const results: CodebaseSearchHit[] = [];
    const fileLookup = this.db.prepare("SELECT abs, content FROM files WHERE rel = ?");

    for (const rel of candidateRels) {
      const bm = bm25Scores.get(rel);
      let abs = bm?.abs;
      let content = bm?.content;
      if (!abs || content === undefined) {
        const f = fileLookup.get(rel) as { abs: string; content: string } | undefined;
        if (!f) continue;
        abs = f.abs;
        content = f.content;
      }

      const bm25Norm = bm && maxBm25 > 0 ? bm.raw / maxBm25 : 0;
      const ast = symBoost.get(rel) ?? 0;
      const sem = usedHybrid ? Math.max(0, semanticScores.get(rel) ?? 0) : 0;
      const score = usedHybrid ? bm25Norm * 0.55 + sem * 0.45 + ast : (bm?.raw ?? 0) + ast * 2;
      if (score <= 0) continue;

      results.push({
        rel,
        path: abs,
        score: Number(score.toFixed(3)),
        symbols: this.getSymbolsForRel(rel, 12),
        snippet: buildSnippet(content, qTerms, maxSnippetChars),
        mode: usedHybrid ? "hybrid" : "bm25",
      });
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, limit);
  }

  /** Fast workspace-wide symbol lookup for Cmd+T. */
  searchWorkspaceSymbols(query: string, limit = 120): WorkspaceSymbolHit[] {
    const cap = Math.max(1, Math.min(300, limit));
    const trimmed = query.trim().toLowerCase();

    type SymRow = {
      name: string;
      kind: CodeSymbolKind;
      rel: string;
      abs: string;
      line: number;
      end_line: number;
      col: number;
      signature: string;
      container: string | null;
      exported: number;
    };

    let rows: SymRow[];
    if (!trimmed) {
      rows = this.db
        .prepare(
          `SELECT name, kind, rel, abs, line, end_line, col, signature, container, exported
           FROM symbols
           ORDER BY exported DESC, CASE kind WHEN 'class' THEN 1 WHEN 'function' THEN 2 WHEN 'interface' THEN 3 ELSE 4 END, name ASC
           LIMIT ?`
        )
        .all(cap) as SymRow[];
    } else {
      const escaped = trimmed.replace(/[%_\\]/g, "\\$&");
      rows = this.db
        .prepare(
          `SELECT name, kind, rel, abs, line, end_line, col, signature, container, exported
           FROM symbols
           WHERE name_lower LIKE ? ESCAPE '\\' OR lower(rel) LIKE ? ESCAPE '\\'
           ORDER BY
             CASE
               WHEN name_lower = ? THEN 0
               WHEN name_lower LIKE ? ESCAPE '\\' THEN 1
               WHEN name_lower LIKE ? ESCAPE '\\' THEN 2
               ELSE 3
             END,
             exported DESC,
             length(name) ASC,
             name ASC
           LIMIT ?`
        )
        .all(`%${escaped}%`, `%${escaped}%`, trimmed, `${escaped}%`, `%${escaped}%`, cap) as SymRow[];
    }

    return rows.map((r) => ({
      name: r.name,
      kind: r.kind,
      rel: r.rel,
      path: r.abs,
      line: r.line,
      endLine: r.end_line,
      col: r.col,
      signature: r.signature,
      ...(r.container ? { container: r.container } : {}),
      ...(r.exported ? { exported: true } : {}),
    }));
  }

  /** AST call-graph hierarchy: incoming callers & outgoing callees with optional recursive depth. */
  getCallHierarchy(symbolName: string, filePath?: string | null, maxDepth = 1): CallHierarchyResult {
    const cleanName = symbolName.trim();
    if (!cleanName) return { symbol: "", definitions: [], incoming: [], outgoing: [] };
    const depthCap = Math.max(1, Math.min(3, maxDepth));

    const defRows = this.db
      .prepare(
        "SELECT name, kind, rel, abs, line, end_line, col, signature, container, exported FROM symbols WHERE name = ? ORDER BY exported DESC, rel ASC, line ASC LIMIT 20"
      )
      .all(cleanName) as {
      name: string;
      kind: CodeSymbolKind;
      rel: string;
      abs: string;
      line: number;
      end_line: number;
      col: number;
      signature: string;
      container: string | null;
      exported: number;
    }[];

    const normTargetAbs = filePath ? path.resolve(filePath) : null;
    defRows.sort((a, b) => {
      if (normTargetAbs) {
        const aMatch = a.abs === normTargetAbs ? 0 : 1;
        const bMatch = b.abs === normTargetAbs ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
      }
      return 0;
    });

    const definitions: WorkspaceSymbolHit[] = defRows.map((r) => ({
      name: r.name,
      kind: r.kind,
      rel: r.rel,
      path: r.abs,
      line: r.line,
      endLine: r.end_line,
      col: r.col,
      signature: r.signature,
      ...(r.container ? { container: r.container } : {}),
      ...(r.exported ? { exported: true } : {}),
    }));

    const symByNameFile = this.db.prepare(
      "SELECT kind, line, signature, container FROM symbols WHERE name = ? AND rel = ? ORDER BY abs(line - ?) ASC LIMIT 1"
    );
    const symByNameAny = this.db.prepare(
      "SELECT rel, abs, kind, line, signature, container FROM symbols WHERE name = ? ORDER BY exported DESC, rel ASC LIMIT 1"
    );

    const buildIncoming = (target: string, depth: number, visited: Set<string>): CallHierarchyItem[] => {
      const rows = this.db
        .prepare(
          "SELECT rel, abs, caller_name, caller_line, callee_line FROM calls WHERE callee_name = ? ORDER BY rel ASC, callee_line ASC LIMIT 60"
        )
        .all(target) as { rel: string; abs: string; caller_name: string; caller_line: number; callee_line: number }[];

      const items: CallHierarchyItem[] = [];
      const dedup = new Set<string>();
      for (const r of rows) {
        const key = `${r.rel}:${r.caller_name}:${r.callee_line}`;
        if (dedup.has(key)) continue;
        dedup.add(key);

        const def = symByNameFile.get(r.caller_name, r.rel, r.caller_line) as
          | { kind: CodeSymbolKind; line: number; signature: string; container: string | null }
          | undefined;

        const nextVisited = new Set(visited);
        let children: CallHierarchyItem[] | undefined;
        if (depth < depthCap && !nextVisited.has(r.caller_name)) {
          nextVisited.add(r.caller_name);
          children = buildIncoming(r.caller_name, depth + 1, nextVisited);
        }

        items.push({
          name: r.caller_name,
          kind: def?.kind ?? "function",
          rel: r.rel,
          path: r.abs,
          line: def?.line ?? r.caller_line,
          callSiteLine: r.callee_line,
          signature: def?.signature ?? `${r.caller_name}()`,
          ...(def?.container ? { container: def.container } : {}),
          ...(children?.length ? { children } : {}),
        });
      }
      return items;
    };

    const buildOutgoing = (caller: string, preferredAbs: string | null, depth: number, visited: Set<string>): CallHierarchyItem[] => {
      const rows = (
        preferredAbs
          ? this.db
              .prepare(
                "SELECT rel, abs, callee_name, callee_line FROM calls WHERE caller_name = ? AND abs = ? ORDER BY callee_line ASC LIMIT 60"
              )
              .all(caller, preferredAbs)
          : this.db
              .prepare("SELECT rel, abs, callee_name, callee_line FROM calls WHERE caller_name = ? ORDER BY rel ASC, callee_line ASC LIMIT 60")
              .all(caller)
      ) as { rel: string; abs: string; callee_name: string; callee_line: number }[];

      const items: CallHierarchyItem[] = [];
      const dedup = new Set<string>();
      for (const r of rows) {
        const key = `${r.callee_name}:${r.callee_line}`;
        if (dedup.has(key)) continue;
        dedup.add(key);

        const resolved = symByNameAny.get(r.callee_name) as
          | { rel: string; abs: string; kind: CodeSymbolKind; line: number; signature: string; container: string | null }
          | undefined;

        const nextVisited = new Set(visited);
        let children: CallHierarchyItem[] | undefined;
        if (depth < depthCap && resolved && !nextVisited.has(r.callee_name)) {
          nextVisited.add(r.callee_name);
          children = buildOutgoing(r.callee_name, resolved.abs, depth + 1, nextVisited);
        }

        items.push({
          name: r.callee_name,
          kind: resolved?.kind ?? "unknown",
          rel: resolved?.rel ?? r.rel,
          path: resolved?.abs ?? r.abs,
          line: resolved?.line ?? r.callee_line,
          callSiteLine: r.callee_line,
          signature: resolved?.signature ?? `${r.callee_name}()`,
          ...(resolved?.container ? { container: resolved.container } : {}),
          ...(children?.length ? { children } : {}),
        });
      }
      return items;
    };

    const preferredAbs = normTargetAbs ?? definitions[0]?.path ?? null;
    const incoming = buildIncoming(cleanName, 1, new Set([cleanName]));
    const outgoing = buildOutgoing(cleanName, preferredAbs, 1, new Set([cleanName]));
    return { symbol: cleanName, definitions, incoming, outgoing };
  }
}
