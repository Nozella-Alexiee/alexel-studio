// Main-process facade for Worker-Isolated AST + SQLite FTS5 + Hybrid Codebase Intelligence.
// Delegates heavy indexing, live incremental watcher updates, FTS5/hybrid search, workspace symbols,
// and AST call-hierarchy queries to `codebaseWorker.cjs` via Electron.utilityProcess.fork().
// Falls back cleanly to an in-process CodebaseStore when the bundled worker is absent (e.g. direct unit tests).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractSymbols, parseFileAst, tokenizeCode, type CodeCallEdge, type CodeSymbol, type CodeSymbolKind, type ParsedFileAst } from "./codebaseAst";
import {
  CodebaseStore,
  type CallHierarchyItem,
  type CallHierarchyResult,
  type CodebaseIndexStats,
  type CodebaseSearchHit,
  type EmbedWorkspaceResult,
  type WorkspaceSymbolHit,
} from "./codebaseDb";
import {
  DEFAULT_EMBEDDING_CONFIG,
  EMBEDDING_DEFAULTS,
  sanitizeEmbeddingConfig,
  testEmbeddingConfig,
  type EmbeddingConfig,
  type EmbeddingProvider,
  type EmbeddingRuntimeConfig,
  type EmbeddingTestResult,
} from "./codebaseEmbeddings";
import { writeAtomic } from "./fsOps";
import { getSecret, hasSecret, secretsPersistent, setSecret } from "./secrets";
import type { Ctx } from "./util";
import { forkIpcWorker, type IpcWorkerHandle } from "./worker";

export {
  extractSymbols,
  parseFileAst,
  tokenizeCode,
  DEFAULT_EMBEDDING_CONFIG,
  EMBEDDING_DEFAULTS,
  sanitizeEmbeddingConfig,
  type CodeCallEdge,
  type CodeSymbol,
  type CodeSymbolKind,
  type ParsedFileAst,
  type CallHierarchyItem,
  type CallHierarchyResult,
  type CodebaseIndexStats,
  type CodebaseSearchHit,
  type EmbedWorkspaceResult,
  type WorkspaceSymbolHit,
  type EmbeddingConfig,
  type EmbeddingProvider,
  type EmbeddingRuntimeConfig,
  type EmbeddingTestResult,
};

export interface EmbeddingConfigView extends EmbeddingConfig {
  hasKey: boolean;
  hasKeyByProvider: Record<EmbeddingProvider, boolean>;
  persistentSecrets: boolean;
}

const EMBED_CONFIG_FILE = "codebase-embeddings.json";
const embedSecretKey = (provider: EmbeddingProvider) => `codebase:embed:${provider}`;

const MAX_OPEN_STORES = 8;
let customUserDataDir: string | null = null;
let customWorkerScript: string | null = null;
let worker: IpcWorkerHandle | null = null;
let workerSeq = 0;
let activeEmbedConfig: EmbeddingRuntimeConfig = { ...DEFAULT_EMBEDDING_CONFIG };
let workerEmbedSynced = false;
let embedSyncInflight: Promise<void> | null = null;

const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
const localStores = new Map<string, CodebaseStore>();
const cachedStats = new Map<string, CodebaseIndexStats>();
const stoppingExits = new Set<Promise<void>>();

/** Resolve compiled worker script path (outside app.asar in packaged builds). */
export function codebaseWorkerScriptPath(dir = __dirname): string {
  if (customWorkerScript) return customWorkerScript;
  return path.join(dir, "codebaseWorker.cjs").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** Override worker script path (used by tests to verify real IPC worker execution). */
export function setCodebaseWorkerScript(scriptPath: string | null): void {
  stopCodebaseWorker();
  customWorkerScript = scriptPath;
}

/** Configure persistent cache directory for SQLite FTS5 indexes (default: userData/codebase-index). */
export function setCodebaseUserData(userDataDir: string | null): void {
  customUserDataDir = userDataDir;
}

function cacheDir(): string {
  if (customUserDataDir) return path.join(customUserDataDir, "codebase-index");
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "u";
  const base = path.join(os.tmpdir(), `alexel-tmp-${uid}`);
  const dir = path.join(base, "codebase-index");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(base, 0o700);
      fs.chmodSync(dir, 0o700);
    } catch {
      /* abaikan bila bukan pemilik */
    }
  }
  return dir;
}

function shouldUseWorker(): boolean {
  const script = codebaseWorkerScriptPath();
  return fs.existsSync(script);
}

function rejectAllPending(err: Error): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  pending.clear();
}

function resolveBundledTsPath(): string | undefined {
  try {
    return require.resolve("bundled-typescript").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  } catch {
    return undefined;
  }
}

function ensureWorker(): IpcWorkerHandle {
  if (worker && !worker.killed && worker.exitCode === null) return worker;
  const script = codebaseWorkerScriptPath();
  const tsPath = resolveBundledTsPath();
  const handle = forkIpcWorker(script, [], {
    serviceName: "Alexel Codebase Indexer",
    ...(tsPath ? { env: { ALEXEL_BUNDLED_TS_PATH: tsPath } } : {}),
  });
  worker = handle;
  workerEmbedSynced = false;
  embedSyncInflight = null;

  handle.onMessage((raw) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as { id?: number; ok?: unknown; error?: string };
    if (typeof msg.id !== "number") return;
    const req = pending.get(msg.id);
    if (!req) return;
    pending.delete(msg.id);
    clearTimeout(req.timer);
    if (msg.error) req.reject(new Error(msg.error));
    else req.resolve(msg.ok);
  });

  handle.onError((err) => {
    if (worker === handle) worker = null;
    rejectAllPending(err);
  });

  handle.onExit(() => {
    if (worker === handle) worker = null;
    rejectAllPending(new Error("Codebase indexer worker exited."));
  });

  return handle;
}

function sendWorkerRaw<T>(op: string, payload?: Record<string, unknown>, timeoutMs = 120_000): Promise<T> {
  const handle = ensureWorker();
  return new Promise<T>((resolve, reject) => {
    const id = ++workerSeq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codebase worker timeout on '${op}'.`));
    }, timeoutMs);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    try {
      handle.send({ id, op, payload });
    } catch (e) {
      pending.delete(id);
      clearTimeout(timer);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

async function callWorker<T>(op: string, payload?: Record<string, unknown>, timeoutMs = 120_000): Promise<T> {
  if (stoppingExits.size > 0) {
    await Promise.all([...stoppingExits]);
  }
  if (!workerEmbedSynced && op !== "setEmbedConfig" && op !== "close") {
    if (!embedSyncInflight) {
      const cfgSnapshot = activeEmbedConfig;
      embedSyncInflight = sendWorkerRaw("setEmbedConfig", { config: cfgSnapshot }, 10_000)
        .then(() => {
          if (activeEmbedConfig === cfgSnapshot) workerEmbedSynced = true;
        })
        .catch(() => {
          workerEmbedSynced = false;
        })
        .finally(() => {
          embedSyncInflight = null;
        });
    }
    await embedSyncInflight;
  }
  return sendWorkerRaw<T>(op, payload, timeoutMs);
}

function getLocalStore(root: string): CodebaseStore {
  const norm = path.resolve(root);
  const key = `${norm}\0${cacheDir()}`;
  let store = localStores.get(key);
  if (store) {
    localStores.delete(key);
    localStores.set(key, store);
    return store;
  }
  while (localStores.size >= MAX_OPEN_STORES) {
    const oldestKey = localStores.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = localStores.get(oldestKey);
    localStores.delete(oldestKey);
    oldest?.close();
  }
  store = new CodebaseStore(norm, cacheDir());
  localStores.set(key, store);
  return store;
}

/** Stop the background codebase worker and close any local fallback stores. */
export function stopCodebaseWorker(forceImmediate = false): void {
  if (worker) {
    const h = worker;
    worker = null;
    workerEmbedSynced = false;
    embedSyncInflight = null;
    const exitDone = new Promise<void>((resolve) => {
      let settled = false;
      let killTimer: NodeJS.Timeout | undefined;
      let safetyTimer: NodeJS.Timeout | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (killTimer) clearTimeout(killTimer);
        if (safetyTimer) clearTimeout(safetyTimer);
        stoppingExits.delete(exitDone);
        resolve();
      };
      if (h.exitCode !== null) {
        finish();
        return;
      }
      h.onceExit(finish);
      const doKill = () => {
        try {
          h.kill();
        } catch {
          /* ignore */
        }
        safetyTimer = setTimeout(finish, 100);
        safetyTimer.unref?.();
      };
      if (forceImmediate) {
        doKill();
      } else {
        try {
          h.send({ id: ++workerSeq, op: "close" });
        } catch {
          /* ignore */
        }
        killTimer = setTimeout(doKill, 200);
        killTimer.unref?.();
      }
    });
    stoppingExits.add(exitDone);
    rejectAllPending(new Error("Codebase indexer stopped."));
  }
  for (const s of localStores.values()) s.close();
  localStores.clear();
  cachedStats.clear();
}

/** Stop the background codebase worker and await clean process exit. */
export async function stopCodebaseWorkerAsync(forceImmediate = false): Promise<void> {
  stopCodebaseWorker(forceImmediate);
  if (stoppingExits.size > 0) {
    await Promise.all([...stoppingExits]);
  }
}

// ---------------- Embedding Config & Keychain ----------------

function resolveApiKey(ctx: Ctx, provider: EmbeddingProvider): string | null {
  if (provider === "none" || provider === "ollama" || provider === "onnx") return null;
  const direct = getSecret(ctx, embedSecretKey(provider));
  if (direct) return direct;
  // Reuse existing BYOK API key for OpenAI or Gemini if user already stored it.
  if (provider === "openai") return getSecret(ctx, "byok:openai");
  if (provider === "gemini") return getSecret(ctx, "byok:gemini");
  return null;
}

export function loadEmbeddingConfig(ctx: Ctx): EmbeddingConfig {
  const p = path.join(ctx.userData, EMBED_CONFIG_FILE);
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<EmbeddingConfig>;
    return sanitizeEmbeddingConfig(raw);
  } catch {
    return { ...DEFAULT_EMBEDDING_CONFIG };
  }
}

export function getEmbeddingConfigView(ctx: Ctx): EmbeddingConfigView {
  const cfg = loadEmbeddingConfig(ctx);
  const hasKeyByProvider: Record<EmbeddingProvider, boolean> = {
    none: false,
    ollama: false,
    onnx: false,
    openai: hasSecret(ctx, embedSecretKey("openai")) || hasSecret(ctx, "byok:openai"),
    voyage: hasSecret(ctx, embedSecretKey("voyage")),
    gemini: hasSecret(ctx, embedSecretKey("gemini")) || hasSecret(ctx, "byok:gemini"),
  };
  return {
    ...cfg,
    hasKey: hasKeyByProvider[cfg.provider],
    hasKeyByProvider,
    persistentSecrets: secretsPersistent(),
  };
}

export async function syncEmbeddingConfigFromCtx(ctx: Ctx): Promise<EmbeddingRuntimeConfig> {
  const cfg = loadEmbeddingConfig(ctx);
  const apiKey = resolveApiKey(ctx, cfg.provider);
  activeEmbedConfig = { ...cfg, apiKey };
  workerEmbedSynced = false;
  embedSyncInflight = null;
  if (worker && !worker.killed && worker.exitCode === null) {
    await sendWorkerRaw("setEmbedConfig", { config: activeEmbedConfig }, 10_000)
      .then(() => {
        workerEmbedSynced = true;
      })
      .catch(() => {
        workerEmbedSynced = false;
      });
  }
  return activeEmbedConfig;
}

export async function saveEmbeddingConfig(
  ctx: Ctx,
  input: Partial<EmbeddingConfig> & { apiKey?: string | null }
): Promise<EmbeddingConfigView> {
  const clean = sanitizeEmbeddingConfig(input);
  await writeAtomic(path.join(ctx.userData, EMBED_CONFIG_FILE), JSON.stringify(clean, null, 2));
  if (input.apiKey !== undefined && clean.provider !== "none" && clean.provider !== "ollama" && clean.provider !== "onnx") {
    const trimmed = input.apiKey === null ? null : input.apiKey.trim();
    if (trimmed === null || trimmed === "") {
      setSecret(ctx, embedSecretKey(clean.provider), null);
    } else {
      setSecret(ctx, embedSecretKey(clean.provider), trimmed);
    }
  }
  await syncEmbeddingConfigFromCtx(ctx);
  return getEmbeddingConfigView(ctx);
}

export async function testEmbeddingConnection(
  ctx: Ctx,
  input?: Partial<EmbeddingConfig> & { apiKey?: string | null }
): Promise<EmbeddingTestResult> {
  const base = input ? sanitizeEmbeddingConfig(input) : loadEmbeddingConfig(ctx);
  const explicitKey = typeof input?.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : null;
  const apiKey = explicitKey ?? resolveApiKey(ctx, base.provider);
  return testEmbeddingConfig({ ...base, apiKey });
}

// ---------------- Core Indexing & Query Operations ----------------

export async function indexWorkspace(
  root: string,
  opts?: { force?: boolean; autoEmbed?: boolean }
): Promise<{ files: number; symbols: number; calls: number; updatedAt: number }> {
  if (!root || !fs.existsSync(root)) return { files: 0, symbols: 0, calls: 0, updatedAt: Date.now() };
  const normRoot = path.resolve(root);
  const autoEmbed = opts?.autoEmbed ?? activeEmbedConfig.autoEmbed;

  if (shouldUseWorker()) {
    const res = await callWorker<{ files: number; symbols: number; calls: number; updatedAt: number }>("index", {
      root: normRoot,
      cacheDir: cacheDir(),
      force: !!opts?.force,
      autoEmbed,
    });
    const prev = cachedStats.get(normRoot);
    cachedStats.set(normRoot, {
      indexed: true,
      files: res.files,
      symbols: res.symbols,
      calls: res.calls,
      embeddings: prev?.embeddings ?? 0,
      provider: activeEmbedConfig.provider,
      model: activeEmbedConfig.model,
      updatedAt: res.updatedAt,
      backend: "sqlite-fts5",
      workerIsolated: true,
      workerPid: worker?.pid,
    });
    return res;
  }

  const store = getLocalStore(normRoot);
  const res = await store.indexWorkspace({ force: opts?.force });
  if (autoEmbed && activeEmbedConfig.provider !== "none") {
    void store.embedWorkspace(activeEmbedConfig).catch(() => {});
  }
  cachedStats.set(normRoot, { ...store.getStats(activeEmbedConfig), workerIsolated: false });
  return res;
}

/** Live incremental update for file-watcher batches (re-indexes changed files, removes deleted ones). */
export async function updateCodebaseFiles(root: string, filePaths: string[]): Promise<{ updated: number; removed: number }> {
  if (!root || !filePaths.length) return { updated: 0, removed: 0 };
  const normRoot = path.resolve(root);

  if (shouldUseWorker()) {
    const res = await callWorker<{ updated: number; removed: number }>("updateFiles", {
      root: normRoot,
      cacheDir: cacheDir(),
      paths: filePaths,
    });
    // Refresh cached stats lazily in background.
    void getCodebaseIndexStatsAsync(normRoot).catch(() => {});
    return res;
  }

  const store = getLocalStore(normRoot);
  const res = await store.updateFiles(filePaths);
  cachedStats.set(normRoot, { ...store.getStats(activeEmbedConfig), workerIsolated: false });
  return res;
}

/** Remove a single file from the index (synchronous local removal + async worker dispatch). */
export function invalidateCodebaseFile(root: string, filePath: string): void {
  if (!root || !filePath) return;
  const normRoot = path.resolve(root);
  if (shouldUseWorker()) {
    void callWorker<boolean>("removeFile", { root: normRoot, cacheDir: cacheDir(), filePath })
      .then((removed) => {
        if (!removed) return;
        const prev = cachedStats.get(normRoot);
        if (prev && prev.files > 0) {
          cachedStats.set(normRoot, { ...prev, files: prev.files - 1 });
        }
      })
      .catch(() => {});
    return;
  }
  const store = getLocalStore(normRoot);
  if (store.removeFile(filePath)) {
    cachedStats.set(normRoot, { ...store.getStats(activeEmbedConfig), workerIsolated: false });
  }
}

/** Synchronous stats accessor (backward-compatible with existing tests). */
export function getCodebaseIndexStats(root: string): CodebaseIndexStats {
  if (!root) {
    return {
      indexed: false,
      files: 0,
      symbols: 0,
      calls: 0,
      embeddings: 0,
      provider: activeEmbedConfig.provider,
      model: activeEmbedConfig.model,
      updatedAt: null,
      backend: "sqlite-fts5",
      workerIsolated: shouldUseWorker(),
    };
  }
  const normRoot = path.resolve(root);
  if (!shouldUseWorker()) {
    const key = `${normRoot}\0${cacheDir()}`;
    const store = localStores.get(key);
    if (store) {
      const s = { ...store.getStats(activeEmbedConfig), workerIsolated: false };
      cachedStats.set(normRoot, s);
      return s;
    }
  }
  return (
    cachedStats.get(normRoot) ?? {
      indexed: false,
      files: 0,
      symbols: 0,
      calls: 0,
      embeddings: 0,
      provider: activeEmbedConfig.provider,
      model: activeEmbedConfig.model,
      updatedAt: null,
      backend: "sqlite-fts5",
      workerIsolated: shouldUseWorker(),
    }
  );
}

/** Authoritative async stats query (reads live SQLite counts from worker). */
export async function getCodebaseIndexStatsAsync(root: string): Promise<CodebaseIndexStats> {
  if (!root || !fs.existsSync(root)) return getCodebaseIndexStats("");
  const normRoot = path.resolve(root);
  if (shouldUseWorker()) {
    const stats = await callWorker<CodebaseIndexStats>("stats", { root: normRoot, cacheDir: cacheDir() });
    cachedStats.set(normRoot, stats);
    return stats;
  }
  const store = getLocalStore(normRoot);
  const stats = { ...store.getStats(activeEmbedConfig), workerIsolated: false };
  cachedStats.set(normRoot, stats);
  return stats;
}

export async function searchCodebase(
  root: string,
  query: string,
  opts?: { limit?: number; maxSnippetChars?: number }
): Promise<CodebaseSearchHit[]> {
  if (!root || !fs.existsSync(root)) return [];
  const normRoot = path.resolve(root);
  if (shouldUseWorker()) {
    return callWorker<CodebaseSearchHit[]>("search", {
      root: normRoot,
      cacheDir: cacheDir(),
      query,
      limit: opts?.limit,
      maxSnippetChars: opts?.maxSnippetChars,
    });
  }
  const store = getLocalStore(normRoot);
  if (!store.getStats(activeEmbedConfig).indexed) {
    await store.indexWorkspace();
  }
  return store.search(query, {
    limit: opts?.limit,
    maxSnippetChars: opts?.maxSnippetChars,
    embedConfig: activeEmbedConfig,
  });
}

export async function searchWorkspaceSymbols(root: string, query: string, limit = 120): Promise<WorkspaceSymbolHit[]> {
  if (!root || !fs.existsSync(root)) return [];
  const normRoot = path.resolve(root);
  if (shouldUseWorker()) {
    return callWorker<WorkspaceSymbolHit[]>("symbols", {
      root: normRoot,
      cacheDir: cacheDir(),
      query,
      limit,
    });
  }
  const store = getLocalStore(normRoot);
  if (!store.getStats(activeEmbedConfig).indexed) {
    await store.indexWorkspace();
  }
  return store.searchWorkspaceSymbols(query, limit);
}

export async function getCallHierarchy(
  root: string,
  symbol: string,
  filePath?: string | null,
  maxDepth = 1
): Promise<CallHierarchyResult> {
  if (!root || !fs.existsSync(root) || !symbol.trim()) {
    return { symbol: symbol.trim(), definitions: [], incoming: [], outgoing: [] };
  }
  const normRoot = path.resolve(root);
  if (shouldUseWorker()) {
    return callWorker<CallHierarchyResult>("callHierarchy", {
      root: normRoot,
      cacheDir: cacheDir(),
      symbol,
      filePath: filePath ?? null,
      maxDepth,
    });
  }
  const store = getLocalStore(normRoot);
  if (!store.getStats(activeEmbedConfig).indexed) {
    await store.indexWorkspace();
  }
  return store.getCallHierarchy(symbol, filePath, maxDepth);
}

export async function embedCodebaseWorkspace(
  ctx: Ctx,
  root: string,
  opts?: { maxFiles?: number }
): Promise<EmbedWorkspaceResult> {
  await syncEmbeddingConfigFromCtx(ctx);
  if (!root || !fs.existsSync(root)) {
    return { embedded: 0, skipped: 0, total: 0, provider: activeEmbedConfig.provider, model: activeEmbedConfig.model };
  }
  const normRoot = path.resolve(root);
  if (shouldUseWorker()) {
    const res = await callWorker<EmbedWorkspaceResult>(
      "embedWorkspace",
      { root: normRoot, cacheDir: cacheDir(), maxFiles: opts?.maxFiles },
      300_000
    );
    void getCodebaseIndexStatsAsync(normRoot).catch(() => {});
    return res;
  }
  const store = getLocalStore(normRoot);
  if (!store.getStats(activeEmbedConfig).indexed) {
    await store.indexWorkspace();
  }
  const res = await store.embedWorkspace(activeEmbedConfig, { maxFiles: opts?.maxFiles });
  cachedStats.set(normRoot, { ...store.getStats(activeEmbedConfig), workerIsolated: false });
  return res;
}
