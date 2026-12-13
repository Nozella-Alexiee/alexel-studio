// Dedicated utilityProcess / IPC worker for AST + SQLite FTS5 + Hybrid Embedding indexing.
// Runs completely off the Electron main process so large repos never block UI or IPC.

import path from "node:path";
import { CodebaseStore } from "./codebaseDb";
import { DEFAULT_EMBEDDING_CONFIG, type EmbeddingRuntimeConfig } from "./codebaseEmbeddings";

interface WorkerRequest {
  id: number;
  op:
    | "index"
    | "updateFiles"
    | "removeFile"
    | "search"
    | "symbols"
    | "callHierarchy"
    | "stats"
    | "setEmbedConfig"
    | "embedWorkspace"
    | "close";
  payload?: Record<string, unknown>;
}

interface WorkerResponse {
  id: number;
  ok?: unknown;
  error?: string;
}

const MAX_OPEN_STORES = 8;
const stores = new Map<string, CodebaseStore>();
let embedConfig: EmbeddingRuntimeConfig = { ...DEFAULT_EMBEDDING_CONFIG };
let embedQueue: Promise<void> = Promise.resolve();
let closing = false;

function getStore(root: string, cacheDir?: string): CodebaseStore {
  const norm = path.resolve(root);
  const key = `${norm}\0${cacheDir ?? ""}`;
  let store = stores.get(key);
  if (store) {
    stores.delete(key);
    stores.set(key, store);
    return store;
  }
  while (stores.size >= MAX_OPEN_STORES) {
    const oldestKey = stores.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = stores.get(oldestKey);
    stores.delete(oldestKey);
    oldest?.close();
  }
  store = new CodebaseStore(norm, cacheDir || undefined);
  stores.set(key, store);
  return store;
}

function scheduleBackgroundEmbed(store: CodebaseStore, cfg: EmbeddingRuntimeConfig): void {
  embedQueue = embedQueue.then(async () => {
    if (closing) return;
    await store.embedWorkspace(cfg).catch(() => {});
  });
}

function closeAllStores(): void {
  closing = true;
  for (const s of stores.values()) s.close();
  stores.clear();
}

async function closeAllStoresAsync(): Promise<void> {
  closing = true;
  const list = [...stores.values()];
  stores.clear();
  await Promise.allSettled(list.map((s) => s.closeAsync()));
  await embedQueue.catch(() => {});
}

async function handleRequest(req: WorkerRequest): Promise<unknown> {
  const p = req.payload ?? {};
  const root = typeof p.root === "string" ? p.root : "";
  const cacheDir = typeof p.cacheDir === "string" && p.cacheDir ? p.cacheDir : undefined;

  switch (req.op) {
    case "setEmbedConfig": {
      const cfg = p.config as EmbeddingRuntimeConfig | undefined;
      embedConfig = cfg ? { ...cfg } : { ...DEFAULT_EMBEDDING_CONFIG };
      return { ok: true };
    }
    case "index": {
      if (!root) return { files: 0, symbols: 0, calls: 0, updatedAt: Date.now() };
      const store = getStore(root, cacheDir);
      const res = await store.indexWorkspace({ force: Boolean(p.force) });
      if (p.autoEmbed && embedConfig.provider !== "none" && !closing) {
        scheduleBackgroundEmbed(store, { ...embedConfig });
      }
      return res;
    }
    case "updateFiles": {
      if (!root) return { updated: 0, removed: 0 };
      const store = getStore(root, cacheDir);
      const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === "string") : [];
      return store.updateFiles(paths);
    }
    case "removeFile": {
      if (!root || typeof p.filePath !== "string") return false;
      const store = getStore(root, cacheDir);
      return store.removeFile(p.filePath);
    }
    case "search": {
      if (!root) return [];
      const store = getStore(root, cacheDir);
      if (!store.getStats(embedConfig).indexed) {
        await store.indexWorkspace();
      }
      const query = typeof p.query === "string" ? p.query : "";
      const limit = typeof p.limit === "number" ? p.limit : undefined;
      const maxSnippetChars = typeof p.maxSnippetChars === "number" ? p.maxSnippetChars : undefined;
      return store.search(query, { limit, maxSnippetChars, embedConfig });
    }
    case "symbols": {
      if (!root) return [];
      const store = getStore(root, cacheDir);
      if (!store.getStats(embedConfig).indexed) {
        await store.indexWorkspace();
      }
      const query = typeof p.query === "string" ? p.query : "";
      const limit = typeof p.limit === "number" ? p.limit : 120;
      return store.searchWorkspaceSymbols(query, limit);
    }
    case "callHierarchy": {
      if (!root) return { symbol: "", definitions: [], incoming: [], outgoing: [] };
      const store = getStore(root, cacheDir);
      if (!store.getStats(embedConfig).indexed) {
        await store.indexWorkspace();
      }
      const symbol = typeof p.symbol === "string" ? p.symbol : "";
      const filePath = typeof p.filePath === "string" ? p.filePath : null;
      const maxDepth = typeof p.maxDepth === "number" ? p.maxDepth : 1;
      return store.getCallHierarchy(symbol, filePath, maxDepth);
    }
    case "stats": {
      if (!root) {
        return {
          indexed: false,
          files: 0,
          symbols: 0,
          calls: 0,
          embeddings: 0,
          provider: embedConfig.provider,
          model: embedConfig.model,
          updatedAt: null,
          backend: "sqlite-fts5",
          workerIsolated: true,
          workerPid: process.pid,
        };
      }
      const store = getStore(root, cacheDir);
      return {
        ...store.getStats(embedConfig),
        workerIsolated: true,
        workerPid: process.pid,
      };
    }
    case "embedWorkspace": {
      if (!root) return { embedded: 0, skipped: 0, total: 0, provider: embedConfig.provider, model: embedConfig.model };
      const store = getStore(root, cacheDir);
      if (!store.getStats(embedConfig).indexed) {
        await store.indexWorkspace();
      }
      const maxFiles = typeof p.maxFiles === "number" ? p.maxFiles : undefined;
      return store.embedWorkspace(embedConfig, { maxFiles });
    }
    case "close": {
      await closeAllStoresAsync();
      return { ok: true };
    }
    default:
      throw new Error(`Unknown codebaseWorker op: ${String(req.op)}`);
  }
}

type ParentPortLike = {
  postMessage: (msg: unknown) => void;
  on: (event: string, cb: (ev: { data?: unknown }) => void) => void;
};

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort;

function reply(msg: WorkerResponse): void {
  if (parentPort) parentPort.postMessage(msg);
  else if (process.send) process.send(msg);
}

// Serialize requests in a lightweight promise queue to keep SQLite transactions ordered cleanly.
let chain: Promise<void> = Promise.resolve();

function onIncoming(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const req = raw as WorkerRequest;
  if (typeof req.id !== "number" || typeof req.op !== "string") return;
  if (req.op === "close") closing = true;
  chain = chain.then(async () => {
    try {
      const ok = await handleRequest(req);
      reply({ id: req.id, ok });
      if (req.op === "close") {
        setTimeout(() => process.exit(0), 5);
      }
    } catch (e) {
      reply({ id: req.id, error: e instanceof Error ? e.message : String(e) });
    }
  });
}

if (parentPort) {
  parentPort.on("message", (ev) => onIncoming(ev?.data !== undefined ? ev.data : ev));
} else {
  process.on("message", onIncoming);
}

process.on("SIGTERM", () => {
  closeAllStores();
  process.exit(0);
});
process.on("SIGINT", () => {
  closeAllStores();
  process.exit(0);
});
