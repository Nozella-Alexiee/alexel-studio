// Hybrid embeddings provider client:
// - Local offline: Ollama (`nomic-embed-text`), Local ONNX (`@huggingface/transformers`)
// - Optional BYOK cloud: OpenAI, Voyage AI, Google Gemini
// Always falls back cleanly to SQLite FTS5 BM25 + AST if disabled, unreachable, or unconfigured.

export type EmbeddingProvider = "none" | "ollama" | "onnx" | "openai" | "voyage" | "gemini";

export interface EmbeddingConfig {
  provider: EmbeddingProvider;
  model: string;
  baseUrl: string;
  autoEmbed: boolean;
}

export interface EmbeddingRuntimeConfig extends EmbeddingConfig {
  apiKey?: string | null;
}

export interface EmbeddingTestResult {
  ok: boolean;
  provider: EmbeddingProvider;
  model: string;
  dims?: number;
  latencyMs: number;
  error?: string;
}

export const EMBEDDING_DEFAULTS: Record<EmbeddingProvider, { model: string; baseUrl: string; requiresKey: boolean }> = {
  none: { model: "", baseUrl: "", requiresKey: false },
  ollama: { model: "nomic-embed-text", baseUrl: "http://127.0.0.1:11434", requiresKey: false },
  onnx: { model: "Xenova/all-MiniLM-L6-v2", baseUrl: "", requiresKey: false },
  openai: { model: "text-embedding-3-small", baseUrl: "https://api.openai.com/v1", requiresKey: true },
  voyage: { model: "voyage-code-3", baseUrl: "https://api.voyageai.com/v1", requiresKey: true },
  gemini: { model: "text-embedding-004", baseUrl: "https://generativelanguage.googleapis.com/v1beta", requiresKey: true },
};

export const DEFAULT_EMBEDDING_CONFIG: EmbeddingConfig = {
  provider: "none",
  model: "",
  baseUrl: "",
  autoEmbed: false,
};

const VALID_PROVIDERS = new Set<EmbeddingProvider>(["none", "ollama", "onnx", "openai", "voyage", "gemini"]);

export function isValidEmbedUrl(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function sanitizeEmbeddingConfig(raw: Partial<EmbeddingConfig> | null | undefined): EmbeddingConfig {
  const provider: EmbeddingProvider =
    raw && typeof raw.provider === "string" && VALID_PROVIDERS.has(raw.provider as EmbeddingProvider)
      ? (raw.provider as EmbeddingProvider)
      : "none";
  const def = EMBEDDING_DEFAULTS[provider];
  const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim().slice(0, 160) : def.model;
  const rawUrl = typeof raw?.baseUrl === "string" ? raw.baseUrl.trim().replace(/\/+$/, "") : "";
  const baseUrl = provider === "none" || provider === "onnx" ? "" : isValidEmbedUrl(rawUrl) ? rawUrl : def.baseUrl;
  return {
    provider,
    model,
    baseUrl,
    autoEmbed: Boolean(raw?.autoEmbed),
  };
}

/** L2-normalize vector into Float32Array so cosine similarity reduces to a dot product. */
export function l2Normalize(vec: ArrayLike<number>): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 0) {
    for (let i = 0; i < out.length; i++) out[i] /= norm;
  }
  return out;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function vectorToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function bufferToVector(buf: Uint8Array): Float32Array {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

export interface OnnxPipelineLike {
  (texts: string[], opts?: Record<string, unknown>): Promise<{ data: Float32Array | number[]; dims?: number[] }>;
}

export type OnnxLoader = (model: string) => Promise<OnnxPipelineLike>;

export interface EmbedCallOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onnxLoader?: OnnxLoader;
}

const onnxCache = new Map<string, Promise<OnnxPipelineLike>>();

async function defaultOnnxLoader(model: string): Promise<OnnxPipelineLike> {
  type TransformersModule = { pipeline?: (task: string, model: string) => Promise<OnnxPipelineLike> };
  let cached = onnxCache.get(model);
  if (!cached) {
    cached = (async () => {
      let mod: TransformersModule | null;
      const dynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;
      try {
        mod = (await dynamicImport("@huggingface/transformers")) as TransformersModule;
      } catch {
        try {
          mod = (await dynamicImport("@xenova/transformers")) as TransformersModule;
        } catch {
          mod = null;
        }
      }
      if (!mod?.pipeline) {
        throw new Error("Local ONNX runtime (@huggingface/transformers) is not installed. Use Ollama or install @huggingface/transformers.");
      }
      return mod.pipeline("feature-extraction", model);
    })();
    onnxCache.set(model, cached);
    cached.catch(() => onnxCache.delete(model));
  }
  return cached;
}

function truncateText(text: string, maxChars = 6000): string {
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/** Redact query strings, API keys, and bearer tokens from embedding provider error messages. */
export function sanitizeEmbeddingError(raw: string, apiKey?: string | null): string {
  let msg = raw;
  const key = apiKey?.trim();
  if (key) {
    msg = msg.split(key).join("[REDACTED]");
    const encoded = encodeURIComponent(key);
    if (encoded !== key) msg = msg.split(encoded).join("[REDACTED]");
  }
  // Redact any query-string credentials (e.g. ?key=..., &api_key=..., ?token=...)
  msg = msg.replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s'"#)]+/gi, "$1[REDACTED]");
  // Redact Bearer tokens
  msg = msg.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]");
  return msg;
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  apiKey?: string | null
): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    // Intentionally omit raw cause to avoid retaining unsanitized API keys/URLs in error.cause.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(sanitizeEmbeddingError(rawMsg, apiKey));
  }
  if (res.status >= 300 && res.status < 400) {
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    throw new Error(`HTTP redirect (${res.status}) is not permitted for embedding endpoints.`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(sanitizeEmbeddingError(`HTTP ${res.status}: ${body.slice(0, 200) || res.statusText}`, apiKey));
  }
  return (await res.json()) as Record<string, unknown>;
}

async function embedOllama(
  texts: string[],
  cfg: EmbeddingRuntimeConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<Float32Array[]> {
  const base = cfg.baseUrl || EMBEDDING_DEFAULTS.ollama.baseUrl;
  const model = cfg.model || EMBEDDING_DEFAULTS.ollama.model;
  const headers = { "Content-Type": "application/json" };
  try {
    const data = await fetchJson(
      fetchImpl,
      `${base}/api/embed`,
      { method: "POST", headers, body: JSON.stringify({ model, input: texts }) },
      timeoutMs
    );
    const list = data.embeddings;
    if (Array.isArray(list) && list.length === texts.length && Array.isArray(list[0])) {
      return list.map((v) => l2Normalize(v as number[]));
    }
  } catch (err) {
    // Older Ollama servers expose `/api/embeddings` (single prompt per request).
    if (!(err instanceof Error) || !err.message.includes("HTTP 404")) {
      throw err;
    }
  }
  const out: Float32Array[] = [];
  for (const prompt of texts) {
    const data = await fetchJson(
      fetchImpl,
      `${base}/api/embeddings`,
      { method: "POST", headers, body: JSON.stringify({ model, prompt }) },
      timeoutMs
    );
    const vec = data.embedding;
    if (!Array.isArray(vec) || !vec.length) throw new Error("Ollama returned an empty embedding vector.");
    out.push(l2Normalize(vec as number[]));
  }
  return out;
}

async function embedOpenAiCompatible(
  texts: string[],
  cfg: EmbeddingRuntimeConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<Float32Array[]> {
  const def = EMBEDDING_DEFAULTS[cfg.provider];
  const base = cfg.baseUrl || def.baseUrl;
  const model = cfg.model || def.model;
  const apiKey = cfg.apiKey?.trim();
  if (!apiKey) throw new Error(`Missing API key for ${cfg.provider} embeddings.`);
  const data = await fetchJson(
    fetchImpl,
    `${base}/embeddings`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: texts }),
    },
    timeoutMs,
    apiKey
  );
  const items = Array.isArray(data.data) ? (data.data as { index?: number; embedding?: number[] }[]) : [];
  if (items.length !== texts.length) throw new Error(`Unexpected embedding response count (${items.length} != ${texts.length}).`);
  const sorted = [...items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return sorted.map((it) => {
    if (!Array.isArray(it.embedding) || !it.embedding.length) throw new Error("Provider returned an empty embedding vector.");
    return l2Normalize(it.embedding);
  });
}

async function embedGemini(
  texts: string[],
  cfg: EmbeddingRuntimeConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<Float32Array[]> {
  const base = cfg.baseUrl || EMBEDDING_DEFAULTS.gemini.baseUrl;
  const model = (cfg.model || EMBEDDING_DEFAULTS.gemini.model).replace(/^models\//, "");
  const apiKey = cfg.apiKey?.trim();
  if (!apiKey) throw new Error("Missing API key for Gemini embeddings.");

  if (texts.length === 1) {
    const data = await fetchJson(
      fetchImpl,
      `${base}/models/${encodeURIComponent(model)}:embedContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({ content: { parts: [{ text: texts[0] }] } }),
      },
      timeoutMs,
      apiKey
    );
    const values = (data.embedding as { values?: number[] } | undefined)?.values;
    if (!Array.isArray(values) || !values.length) throw new Error("Gemini returned an empty embedding vector.");
    return [l2Normalize(values)];
  }

  const data = await fetchJson(
    fetchImpl,
    `${base}/models/${encodeURIComponent(model)}:batchEmbedContents`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        requests: texts.map((text) => ({
          model: `models/${model}`,
          content: { parts: [{ text }] },
        })),
      }),
    },
    timeoutMs,
    apiKey
  );
  const embeddings = Array.isArray(data.embeddings) ? (data.embeddings as { values?: number[] }[]) : [];
  if (embeddings.length !== texts.length) throw new Error(`Unexpected Gemini embedding count (${embeddings.length} != ${texts.length}).`);
  return embeddings.map((e) => {
    if (!Array.isArray(e.values) || !e.values.length) throw new Error("Gemini returned an empty embedding vector.");
    return l2Normalize(e.values);
  });
}

async function embedOnnx(
  texts: string[],
  cfg: EmbeddingRuntimeConfig,
  onnxLoader: OnnxLoader
): Promise<Float32Array[]> {
  const model = cfg.model || EMBEDDING_DEFAULTS.onnx.model;
  const pipe = await onnxLoader(model);
  const res = await pipe(texts, { pooling: "mean", normalize: true });
  const flat = res.data;
  if (!flat || !flat.length) throw new Error("ONNX runtime returned empty embeddings.");
  const dims = res.dims?.length === 2 ? res.dims[1] : Math.floor(flat.length / texts.length);
  if (!dims) throw new Error("Invalid ONNX embedding dimensions.");
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i++) {
    const slice = new Float32Array(dims);
    for (let j = 0; j < dims; j++) slice[j] = Number(flat[i * dims + j]) || 0;
    out.push(l2Normalize(slice));
  }
  return out;
}

/** Generate L2-normalized embeddings for a batch of texts using the configured provider. */
export async function embedTexts(
  texts: string[],
  cfg: EmbeddingRuntimeConfig,
  opts: EmbedCallOptions = {}
): Promise<Float32Array[]> {
  if (!texts.length || cfg.provider === "none") return [];
  const cleanTexts = texts.map((t) => truncateText(t));
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;

  switch (cfg.provider) {
    case "ollama":
      return embedOllama(cleanTexts, cfg, fetchImpl, timeoutMs);
    case "onnx":
      return embedOnnx(cleanTexts, cfg, opts.onnxLoader ?? defaultOnnxLoader);
    case "openai":
    case "voyage":
      return embedOpenAiCompatible(cleanTexts, cfg, fetchImpl, timeoutMs);
    case "gemini":
      return embedGemini(cleanTexts, cfg, fetchImpl, timeoutMs);
    default:
      return [];
  }
}

/** Verify connectivity and vector dimensionality for an embedding provider configuration. */
export async function testEmbeddingConfig(
  cfg: EmbeddingRuntimeConfig,
  opts: EmbedCallOptions = {}
): Promise<EmbeddingTestResult> {
  const t0 = Date.now();
  const norm = { ...sanitizeEmbeddingConfig(cfg), apiKey: cfg.apiKey };
  if (norm.provider === "none") {
    return {
      ok: true,
      provider: "none",
      model: "",
      latencyMs: Date.now() - t0,
    };
  }
  try {
    const [vec] = await embedTexts(["function verifyEmbeddingHealth() { return true; }"], norm, {
      ...opts,
      timeoutMs: opts.timeoutMs ?? 10_000,
    });
    return {
      ok: !!vec?.length,
      provider: norm.provider,
      model: norm.model,
      dims: vec?.length ?? 0,
      latencyMs: Date.now() - t0,
    };
  } catch (e) {
    return {
      ok: false,
      provider: norm.provider,
      model: norm.model,
      latencyMs: Date.now() - t0,
      error: sanitizeEmbeddingError(e instanceof Error ? e.message : String(e), norm.apiKey),
    };
  }
}
