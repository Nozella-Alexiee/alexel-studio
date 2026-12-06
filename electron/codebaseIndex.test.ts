import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { parseFileAst } from "./codebaseAst";
import { CodebaseStore } from "./codebaseDb";
import { embedTexts, testEmbeddingConfig, type EmbeddingRuntimeConfig } from "./codebaseEmbeddings";
import {
  extractSymbols,
  getCallHierarchy,
  getCodebaseIndexStats,
  getCodebaseIndexStatsAsync,
  indexWorkspace,
  invalidateCodebaseFile,
  searchCodebase,
  searchWorkspaceSymbols,
  setCodebaseUserData,
  setCodebaseWorkerScript,
  stopCodebaseWorker,
  tokenizeCode,
  updateCodebaseFiles,
} from "./codebaseIndex";

const temps: string[] = [];

function makeTempDir(prefix = "alexel-cbidx-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  setCodebaseWorkerScript(null);
  setCodebaseUserData(null);
  stopCodebaseWorker();
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

afterAll(() => {
  setCodebaseWorkerScript(null);
  stopCodebaseWorker();
});

describe("codebaseIndex (Phase 2: Worker-Isolated AST + SQLite FTS5 + Hybrid Intelligence)", () => {
  it("tokenizes camelCase and snake_case identifiers", () => {
    expect(tokenizeCode("getUserAuthToken snake_case_fn")).toEqual(
      expect.arrayContaining(["get", "user", "auth", "token", "snake", "case", "fn"])
    );
  });

  it("extracts TypeScript and Markdown symbols", () => {
    const syms = extractSymbols(
      "export async function verifySession(id: string) {}\nexport class AuthGuard {}\nexport interface TokenPayload {}",
      ".ts"
    );
    expect(syms.map((s) => s.name)).toEqual(["verifySession", "AuthGuard", "TokenPayload"]);
    const mdSyms = extractSymbols("# Architecture\n## Auth Flow", ".md");
    expect(mdSyms.map((s) => s.name)).toEqual(["Architecture", "Auth Flow"]);
  });

  it("parses TypeScript AST methods, import aliases, and call-graph edges accurately", () => {
    const src = `
import { verifyJwt as checkToken } from "./jwt";

export class AuthService {
  async authenticate(raw: string) {
    const ok = checkToken(raw);
    return this.buildSession(ok);
  }
  buildSession(valid: boolean) {
    return valid ? createAuditEntry() : null;
  }
}

export function createAuditEntry() {
  return { ts: Date.now() };
}
`;
    const ast = parseFileAst(src, ".ts");
    expect(ast.symbols.map((s) => `${s.kind}:${s.name}`)).toEqual(
      expect.arrayContaining(["class:AuthService", "method:authenticate", "method:buildSession", "function:createAuditEntry"])
    );
    expect(ast.calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ callerName: "authenticate", calleeName: "verifyJwt" }),
        expect.objectContaining({ callerName: "authenticate", calleeName: "buildSession" }),
        expect.objectContaining({ callerName: "buildSession", calleeName: "createAuditEntry" }),
      ])
    );
  });

  it("excludes .env and sensitive files and ranks relevant code via SQLite FTS5 BM25", async () => {
    const ws = makeTempDir();
    const cache = makeTempDir("alexel-cbcache-");
    setCodebaseUserData(cache);

    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".env"), "OPENAI_API_KEY=sk-secret-value-never-index\n", "utf8");
    fs.writeFileSync(path.join(ws, "src/auth.ts"), "export function validateJwtToken(token: string) { return token.length > 10; }\n", "utf8");
    fs.writeFileSync(path.join(ws, "src/math.ts"), "export function addNumbers(a: number, b: number) { return a + b; }\n", "utf8");

    const stats = await indexWorkspace(ws, { force: true });
    expect(stats.files).toBe(2);
    expect(getCodebaseIndexStats(ws).indexed).toBe(true);

    const hits = await searchCodebase(ws, "validateJwtToken");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].rel).toBe("src/auth.ts");
    expect(hits.some((h) => h.rel === ".env")).toBe(false);

    const secretHits = await searchCodebase(ws, "OPENAI_API_KEY");
    expect(secretHits).toEqual([]);

    invalidateCodebaseFile(ws, path.join(ws, "src/math.ts"));
    expect(getCodebaseIndexStats(ws).files).toBe(1);
  });

  it("persists SQLite FTS5 index, supports live incremental updates, workspace symbols, and call hierarchy", async () => {
    const ws = makeTempDir();
    const cache = makeTempDir("alexel-cbcache-");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, "src/token.ts"),
      `export function verifyToken(t: string) { return decodeHeader(t); }\nexport function decodeHeader(t: string) { return t.slice(0, 8); }\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(ws, "src/login.ts"),
      `import { verifyToken } from "./token";\nexport function handleLogin(t: string) { return verifyToken(t); }\n`,
      "utf8"
    );

    const store1 = new CodebaseStore(ws, cache);
    const idx = await store1.indexWorkspace({ force: true });
    expect(idx.files).toBe(2);
    expect(idx.symbols).toBeGreaterThanOrEqual(3);
    expect(idx.calls).toBeGreaterThanOrEqual(2);
    store1.close();

    // Reopen persistent SQLite DB without reindexing.
    const store2 = new CodebaseStore(ws, cache);
    expect(store2.getStats().indexed).toBe(true);
    const syms = store2.searchWorkspaceSymbols("verify");
    expect(syms[0]?.name).toBe("verifyToken");

    const hierarchy = store2.getCallHierarchy("verifyToken", path.join(ws, "src/token.ts"), 2);
    expect(hierarchy.definitions[0]?.rel).toBe("src/token.ts");
    expect(hierarchy.incoming.map((x) => x.name)).toContain("handleLogin");
    expect(hierarchy.outgoing.map((x) => x.name)).toContain("decodeHeader");

    // Live incremental file update (edit + new file + delete).
    const newFile = path.join(ws, "src/session.ts");
    fs.writeFileSync(newFile, `import { handleLogin } from "./login";\nexport function bootSession() { return handleLogin("abc"); }\n`, "utf8");
    const upd = await store2.updateFiles([newFile]);
    expect(upd.updated).toBe(1);

    const h2 = store2.getCallHierarchy("verifyToken", path.join(ws, "src/token.ts"), 2);
    expect(h2.incoming[0]?.name).toBe("handleLogin");
    expect(h2.incoming[0]?.children?.map((c) => c.name)).toContain("bootSession");

    fs.rmSync(newFile);
    const del = await store2.updateFiles([newFile]);
    expect(del.removed).toBe(1);
    expect(store2.searchWorkspaceSymbols("bootSession")).toEqual([]);
    store2.close();
  });

  it("supports Hybrid Local (Ollama / ONNX) and BYOK (OpenAI / Voyage / Gemini) embeddings with automatic BM25 fallback", async () => {
    // 1. Ollama batch embed
    const ollamaFetch = (async () =>
      new Response(JSON.stringify({ embeddings: [[1, 0, 0], [0, 1, 0]] }), { status: 200 })) as unknown as typeof fetch;
    const ollamaVecs = await embedTexts(
      ["alpha", "beta"],
      { provider: "ollama", model: "nomic-embed-text", baseUrl: "http://127.0.0.1:11434", autoEmbed: false },
      { fetchImpl: ollamaFetch }
    );
    expect(ollamaVecs).toHaveLength(2);
    expect(ollamaVecs[0].length).toBe(3);

    // 2. Local ONNX runtime loader
    const onnxTest = await testEmbeddingConfig(
      { provider: "onnx", model: "Xenova/all-MiniLM-L6-v2", baseUrl: "", autoEmbed: false },
      {
        onnxLoader: async () => async () => ({
          data: new Float32Array([0.6, 0.8, 0, 0]),
          dims: [1, 4],
        }),
      }
    );
    expect(onnxTest.ok).toBe(true);
    expect(onnxTest.dims).toBe(4);

    // 3. BYOK OpenAI & Gemini
    const openaiFetch = (async () =>
      new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.2, 0.4, 0.8] }] }), { status: 200 })) as unknown as typeof fetch;
    const openaiVecs = await embedTexts(
      ["hello"],
      { provider: "openai", model: "text-embedding-3-small", baseUrl: "https://api.openai.com/v1", autoEmbed: false, apiKey: "sk-test" },
      { fetchImpl: openaiFetch }
    );
    expect(openaiVecs[0].length).toBe(3);

    const geminiFetch = (async () =>
      new Response(JSON.stringify({ embedding: { values: [0.5, 0.5, 0.5] } }), { status: 200 })) as unknown as typeof fetch;
    const geminiVecs = await embedTexts(
      ["hello"],
      { provider: "gemini", model: "text-embedding-004", baseUrl: "https://generativelanguage.googleapis.com/v1beta", autoEmbed: false, apiKey: "gm-test" },
      { fetchImpl: geminiFetch }
    );
    expect(geminiVecs[0].length).toBe(3);

    // 4. Hybrid semantic retrieval inside CodebaseStore + automatic BM25 fallback when offline
    const ws = makeTempDir();
    const cache = makeTempDir("alexel-cbcache-");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(path.join(ws, "src/billing.ts"), "export function chargeCard(cents: number) { return cents > 0; }\n", "utf8");
    fs.writeFileSync(path.join(ws, "src/weather.ts"), "export function forecastRain() { return 42; }\n", "utf8");

    const store = new CodebaseStore(ws, cache);
    await store.indexWorkspace({ force: true });

    const cfg: EmbeddingRuntimeConfig = {
      provider: "ollama",
      model: "nomic-embed-text",
      baseUrl: "http://127.0.0.1:11434",
      autoEmbed: false,
    };

    const semanticFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { input: string[] };
      const embeddings = body.input.map((txt) => {
        if (/billing|charge|payment|invoice/i.test(txt)) return [0.99, 0.05, 0.01];
        return [0.02, 0.98, 0.01];
      });
      return new Response(JSON.stringify({ embeddings }), { status: 200 });
    }) as unknown as typeof fetch;

    const embRes = await store.embedWorkspace(cfg, { fetchImpl: semanticFetch });
    expect(embRes.embedded).toBe(2);

    // Query with zero overlapping lexical terms ("invoice payment") -> semantic vector finds billing.ts!
    const hybridHits = await store.search("invoice payment", {
      embedConfig: cfg,
      embedOpts: { fetchImpl: semanticFetch },
    });
    expect(hybridHits[0]?.rel).toBe("src/billing.ts");
    expect(hybridHits[0]?.mode).toBe("hybrid");

    // When embedding server is offline, automatically falls back to BM25 without throwing.
    const offlineFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const fallbackHits = await store.search("chargeCard", {
      embedConfig: cfg,
      embedOpts: { fetchImpl: offlineFetch },
    });
    expect(fallbackHits[0]?.rel).toBe("src/billing.ts");
    expect(fallbackHits[0]?.mode).toBe("bm25");
    store.close();
  });

  it("runs indexing, incremental updates, symbols, and call hierarchy inside an isolated worker process", async () => {
    const tmp = makeTempDir("alexel-cbworker-");
    const workerOut = path.join(tmp, "codebaseWorker.cjs");
    await build({
      entryPoints: [path.resolve(__dirname, "codebaseWorker.ts")],
      outfile: workerOut,
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      external: ["bundled-typescript"],
      logLevel: "silent",
    });

    const ws = makeTempDir("alexel-cbws-");
    const cache = makeTempDir("alexel-cbcache-");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, "src/core.ts"),
      `export function computeDigest(v: string) { return v.trim(); }\nexport function signPayload(v: string) { return computeDigest(v); }\n`,
      "utf8"
    );

    setCodebaseUserData(cache);
    setCodebaseWorkerScript(workerOut);

    const indexed = await indexWorkspace(ws, { force: true });
    expect(indexed.files).toBe(1);
    expect(indexed.symbols).toBe(2);
    expect(indexed.calls).toBeGreaterThanOrEqual(1);

    const stats = await getCodebaseIndexStatsAsync(ws);
    expect(stats.workerIsolated).toBe(true);
    expect(stats.workerPid).toBeDefined();
    expect(stats.workerPid).not.toBe(process.pid);
    expect(stats.backend).toBe("sqlite-fts5");

    const syms = await searchWorkspaceSymbols(ws, "compute");
    expect(syms[0]?.name).toBe("computeDigest");

    const ch = await getCallHierarchy(ws, "computeDigest");
    expect(ch.incoming.map((c) => c.name)).toContain("signPayload");

    // Live incremental update through worker IPC
    const extra = path.join(ws, "src/api.ts");
    fs.writeFileSync(extra, `import { signPayload } from "./core";\nexport function publishEvent() { return signPayload("ok"); }\n`, "utf8");
    const upd = await updateCodebaseFiles(ws, [extra]);
    expect(upd.updated).toBe(1);

    const hits = await searchCodebase(ws, "publishEvent");
    expect(hits[0]?.rel).toBe("src/api.ts");
  }, 20_000);
});
