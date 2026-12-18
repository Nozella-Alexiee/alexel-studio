// Logmoth agent-trace helper (main process only).
// Opt-in via LOGMOTH_INSTANCE_URL and LOGMOTH_INGEST_KEY read at runtime.
// Missing settings mean no work: no timers, no queue, no network calls.
// Trace content is excluded by default; callers must opt in with sanitized content.

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export const LOGMOTH_TRACE_NAMESPACE = "agent_traces";
const BATCH_PATH = `/v1/ns/${LOGMOTH_TRACE_NAMESPACE}/events:batch`;
const QUERY_PATH = `/v1/ns/${LOGMOTH_TRACE_NAMESPACE}/query`;
const INSTANCE_ORIGIN_RE = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.logmoth\.sh\/?$/i;
const INSTANCE_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.logmoth\.sh$/;
const UTF8 = new TextEncoder();
const MAX_ATTR_BYTES = 256;
const MAX_SUMMARY_BYTES = 200;
const MAX_STEPS = 32;
const MAX_CONTENT_CHARS = 16_000;

export type LogmothFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface LogmothTraceStep {
  step: string;
  status: string;
  tool?: string;
  duration_ms?: number;
  summary?: string;
}

export interface LogmothTraceContent {
  prompt: string;
  response: string;
}

export interface LogmothTraceInput {
  requestId?: string;
  operation: string;
  model?: string;
  status: string;
  durationMs: number;
  steps: LogmothTraceStep[];
  captureContent?: boolean;
  content?: LogmothTraceContent;
  ts?: string;
}

export interface LogmothWriterConfig {
  origin: string;
  ingestKey: string;
}

export interface LogmothDroppedCounts {
  unconfigured: number;
  queue_full: number;
  rejected: number;
  retry_exhausted: number;
  rate_limited: number;
  invalid_receipt: number;
  network_error: number;
}

export interface LogmothTraceStats {
  queued: number;
  queuedBytes: number;
  delivered: number;
  dropped: LogmothDroppedCounts;
  lastAcceptedEventIds: string[];
}

export interface LogmothTraceClient {
  readonly configured: boolean;
  record(input: LogmothTraceInput): boolean;
  flush(): Promise<void>;
  close(timeoutMs?: number): Promise<void>;
  getStats(): LogmothTraceStats;
}

export interface LogmothTraceClientOptions {
  origin?: string;
  ingestKey?: string;
  env?: Record<string, string | undefined>;
  fetch?: LogmothFetch;
  maxEvents?: number;
  maxBytes?: number;
  batchEvents?: number;
  batchBytes?: number;
  flushIntervalMs?: number;
  requestTimeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface LogmothQueryEvent {
  event_id: string;
  ts?: string;
  attrs?: Record<string, unknown>;
  payloads?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface LogmothQueryResult {
  ok: boolean;
  status: number;
  events: LogmothQueryEvent[];
  error?: string;
}

export interface LogmothQueryOptions {
  origin: string;
  readKey: string;
  requestId: string;
  fetch?: LogmothFetch;
  requestTimeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface LogmothTraceExpectation {
  eventId: string;
  requestId: string;
  trace: unknown;
}

/** Accept only a Logmoth dashboard instance origin: HTTPS, one label under logmoth.sh, no port/path/query. */
export function validateLogmothOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!INSTANCE_ORIGIN_RE.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (url.username || url.password || url.port) return null;
    if (url.pathname !== "/" || url.search || url.hash) return null;
    if (!INSTANCE_HOST_RE.test(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function shortText(value: unknown, maxBytes: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const bytes = UTF8.encode(text);
  if (bytes.length <= maxBytes) return text;
  return new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/\uFFFD+$/, "").trim() || undefined;
}

function shortContent(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.length <= MAX_CONTENT_CHARS ? value : value.slice(0, MAX_CONTENT_CHARS);
}

export function readLogmothWriterConfig(env: Record<string, string | undefined> = process.env): LogmothWriterConfig | null {
  if (!env || typeof env !== "object") return null;
  const origin = validateLogmothOrigin(env.LOGMOTH_INSTANCE_URL);
  const ingestKey = shortText(env.LOGMOTH_INGEST_KEY, MAX_ATTR_BYTES);
  if (!origin || !ingestKey) return null;
  return { origin, ingestKey };
}

/** Build the safe trace payload. Raw content is included only when captureContent === true and content is supplied. */
export function buildLogmothTracePayload(input: LogmothTraceInput): Record<string, unknown> {
  const steps: Record<string, string | number>[] = [];
  const rawSteps = Array.isArray(input.steps) ? input.steps.slice(0, MAX_STEPS) : [];
  for (const raw of rawSteps) {
    if (!raw || typeof raw !== "object") continue;
    const entry: Record<string, string | number> = {
      step: shortText(raw.step, 64) ?? "step",
      status: shortText(raw.status, 32) ?? "unknown",
    };
    const tool = shortText(raw.tool, 64);
    if (tool) entry.tool = tool;
    const summary = shortText(raw.summary, MAX_SUMMARY_BYTES);
    if (summary) entry.summary = summary;
    if (typeof raw.duration_ms === "number" && Number.isFinite(raw.duration_ms) && raw.duration_ms >= 0) {
      entry.duration_ms = Math.round(raw.duration_ms);
    }
    steps.push(entry);
  }
  const trace: Record<string, unknown> = { steps };
  if (
    input.captureContent === true &&
    input.content &&
    typeof input.content === "object" &&
    typeof input.content.prompt === "string" &&
    typeof input.content.response === "string"
  ) {
    trace.content = {
      prompt: shortContent(input.content.prompt),
      response: shortContent(input.content.response),
    };
  }
  return trace;
}

function buildEventRecord(input: LogmothTraceInput): { line: string; bytes: number; requestId: string } {
  const requestId = shortText(input.requestId, 128) ?? randomUUID();
  const operation = shortText(input.operation, 128) ?? "unknown";
  const status = shortText(input.status, 64) ?? "unknown";
  const model = shortText(input.model, 128);
  const durationMs =
    typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.round(input.durationMs)
      : 0;
  const attrs: Record<string, string | number> = {
    service: "alexel-studio",
    request_id: requestId,
    operation,
    status,
    duration_ms: durationMs,
  };
  if (model) attrs.model = model;
  const parsedTs = typeof input.ts === "string" ? Date.parse(input.ts) : Number.NaN;
  const ts = Number.isFinite(parsedTs) ? new Date(parsedTs).toISOString() : new Date().toISOString();
  const event = {
    ts,
    idempotency_key: randomUUID(),
    attrs,
    payloads: { trace: buildLogmothTracePayload(input) },
  };
  const line = `${JSON.stringify(event)}\n`;
  return { line, bytes: UTF8.encode(line).length, requestId };
}

interface PendingEvent {
  line: string;
  bytes: number;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function parseRetryAfterMs(raw: string | null, fallbackMs: number, maxMs: number): number {
  if (typeof raw === "string" && raw.trim()) {
    const text = raw.trim();
    if (/^\d+(?:\.\d+)?$/.test(text)) {
      const seconds = Number(text);
      if (Number.isFinite(seconds) && seconds >= 0) return Math.min(maxMs, Math.round(seconds * 1000));
    }
    const when = Date.parse(text);
    if (Number.isFinite(when)) return Math.min(maxMs, Math.max(0, when - Date.now()));
  }
  return Math.min(maxMs, fallbackMs);
}

function receiptFromResponse(res: Response): Promise<{ accepted: number; events: { event_id?: unknown }[] } | null> {
  return res
    .json()
    .then((data: unknown) => {
      if (!data || typeof data !== "object") return null;
      const record = data as { accepted?: unknown; events?: unknown };
      if (typeof record.accepted !== "number" || !Array.isArray(record.events)) return null;
      return { accepted: record.accepted, events: record.events as { event_id?: unknown }[] };
    })
    .catch(() => null);
}

export function createLogmothTraceClient(options: LogmothTraceClientOptions = {}): LogmothTraceClient {
  const fetchImpl: LogmothFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleepImpl = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let config: LogmothWriterConfig | null;
  if (options.origin !== undefined || options.ingestKey !== undefined) {
    const origin = validateLogmothOrigin(options.origin);
    const ingestKey = shortText(options.ingestKey, MAX_ATTR_BYTES);
    config = origin && ingestKey ? { origin, ingestKey } : null;
  } else {
    config = readLogmothWriterConfig(options.env ?? process.env);
  }

  const maxEvents = options.maxEvents ?? 10_000;
  const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
  const batchEvents = options.batchEvents ?? 200;
  const batchBytes = options.batchBytes ?? 1024 * 1024;
  const flushIntervalMs = options.flushIntervalMs ?? 250;
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  const maxRetries = options.maxRetries ?? 3;
  const retryBaseMs = options.retryBaseMs ?? 500;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 30_000;

  const pending: PendingEvent[] = [];
  let pendingBytes = 0;
  let inFlightEvents = 0;
  let inFlightBytes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeFlush: Promise<void> | null = null;
  let delivered = 0;
  let lastAcceptedEventIds: string[] = [];
  const dropped: LogmothDroppedCounts = {
    unconfigured: 0,
    queue_full: 0,
    rejected: 0,
    retry_exhausted: 0,
    rate_limited: 0,
    invalid_receipt: 0,
    network_error: 0,
  };

  const armTimer = () => {
    if (timer || !pending.length || !config) return;
    timer = setTimeout(() => {
      timer = null;
      void flush().catch(() => {});
    }, flushIntervalMs);
    if (typeof timer.unref === "function") timer.unref();
  };

  const takeBatch = (): PendingEvent[] => {
    const batch: PendingEvent[] = [];
    let bytes = 0;
    while (pending.length && batch.length < batchEvents) {
      const next = pending[0];
      if (batch.length > 0 && bytes + next.bytes > batchBytes) break;
      pending.shift();
      pendingBytes -= next.bytes;
      bytes += next.bytes;
      batch.push(next);
    }
    return batch;
  };

  const deliverBatch = async (batch: PendingEvent[]): Promise<void> => {
    if (!config) return;
    const url = `${config.origin}${BATCH_PATH}`;
    const body = batch.map((item) => item.line).join("");
    const headers = {
      Authorization: `Bearer ${config.ingestKey}`,
      "Content-Type": "application/x-ndjson",
    };
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      } catch {
        if (attempt < maxRetries) {
          await sleepImpl(Math.min(maxRetryAfterMs, retryBaseMs * 2 ** attempt));
          continue;
        }
        dropped.network_error += batch.length;
        return;
      }
      if (response.status === 200) {
        const receipt = await receiptFromResponse(response);
        const valid =
          receipt !== null &&
          receipt.accepted === batch.length &&
          receipt.events.length === batch.length &&
          receipt.events.every((item) => item && typeof item.event_id === "string" && item.event_id.length > 0);
        if (valid && receipt) {
          delivered += batch.length;
          lastAcceptedEventIds = receipt.events.map((item) => String(item.event_id));
          return;
        }
        if (attempt < maxRetries) {
          await sleepImpl(Math.min(maxRetryAfterMs, retryBaseMs * 2 ** attempt));
          continue;
        }
        dropped.invalid_receipt += batch.length;
        return;
      }
      if (response.status === 429) {
        if (attempt >= maxRetries) {
          dropped.rate_limited += batch.length;
          return;
        }
        const fallback = retryBaseMs * 2 ** attempt;
        await sleepImpl(parseRetryAfterMs(response.headers.get("retry-after"), fallback, maxRetryAfterMs));
        continue;
      }
      if (isRetryableStatus(response.status)) {
        if (attempt >= maxRetries) {
          dropped.retry_exhausted += batch.length;
          return;
        }
        await sleepImpl(Math.min(maxRetryAfterMs, retryBaseMs * 2 ** attempt));
        continue;
      }
      dropped.rejected += batch.length;
      return;
    }
  };

  const drain = async (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    while (pending.length) {
      const batch = takeBatch();
      const bytes = batch.reduce((sum, item) => sum + item.bytes, 0);
      inFlightEvents += batch.length;
      inFlightBytes += bytes;
      try {
        await deliverBatch(batch);
      } catch {
        dropped.network_error += batch.length;
      } finally {
        inFlightEvents -= batch.length;
        inFlightBytes -= bytes;
      }
    }
  };

  const flush = (): Promise<void> => {
    if (activeFlush) return activeFlush;
    activeFlush = drain().finally(() => {
      activeFlush = null;
      if (pending.length) armTimer();
    });
    return activeFlush;
  };

  return {
    get configured() {
      return config !== null;
    },
    record(input: LogmothTraceInput): boolean {
      if (!config) {
        dropped.unconfigured += 1;
        return false;
      }
      try {
        const built = buildEventRecord(input);
        if (pending.length + inFlightEvents + 1 > maxEvents || pendingBytes + inFlightBytes + built.bytes > maxBytes) {
          dropped.queue_full += 1;
          return false;
        }
        pending.push({ line: built.line, bytes: built.bytes });
        pendingBytes += built.bytes;
        if (pending.length >= batchEvents || pendingBytes >= batchBytes) {
          void flush().catch(() => {});
        } else {
          armTimer();
        }
        return true;
      } catch {
        dropped.queue_full += 1;
        return false;
      }
    },
    flush,
    async close(timeoutMs = 2000): Promise<void> {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!config) return;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, Math.max(0, timeoutMs));
        if (timeout && typeof timeout.unref === "function") timeout.unref();
      });
      await Promise.race([flush().catch(() => {}), timeoutPromise]);
      if (timeout) clearTimeout(timeout);
    },
    getStats(): LogmothTraceStats {
      return {
        queued: pending.length,
        queuedBytes: pendingBytes,
        delivered,
        dropped: { ...dropped },
        lastAcceptedEventIds: lastAcceptedEventIds.slice(),
      };
    },
  };
}

let defaultClient: LogmothTraceClient | null = null;

function getDefaultClient(): LogmothTraceClient | null {
  if (defaultClient) return defaultClient;
  const config = readLogmothWriterConfig(process.env);
  if (!config) return null;
  defaultClient = createLogmothTraceClient({ origin: config.origin, ingestKey: config.ingestKey });
  return defaultClient;
}

/** Enqueue one trace event for the process-wide Logmoth client. Never throws and never awaits network I/O. */
export function recordLogmothTrace(input: LogmothTraceInput): boolean {
  try {
    const client = getDefaultClient();
    if (!client) return false;
    return client.record(input);
  } catch {
    return false;
  }
}

function withTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, Math.max(0, timeoutMs));
    if (timeout && typeof timeout.unref === "function") timeout.unref();
  });
  return Promise.race([promise.catch(() => {}), timeoutPromise]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
}

export async function flushLogmothTraces(timeoutMs = 2000): Promise<void> {
  if (!defaultClient) return;
  await withTimeout(defaultClient.flush(), timeoutMs);
}

export async function closeLogmothTraces(timeoutMs = 2000): Promise<void> {
  const client = defaultClient;
  defaultClient = null;
  if (!client) return;
  await client.close(timeoutMs);
}

/** Query one trace by request_id with a Read key (never an ingest key). Returns safe error codes only. */
export async function queryLogmothTrace(options: LogmothQueryOptions): Promise<LogmothQueryResult> {
  const origin = validateLogmothOrigin(options.origin);
  const readKey = shortText(options.readKey, MAX_ATTR_BYTES);
  const requestId = shortText(options.requestId, 128);
  if (!origin || !readKey || !requestId) return { ok: false, status: 0, events: [], error: "invalid_config" };

  const fetchImpl: LogmothFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleepImpl = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  const maxRetries = options.maxRetries ?? 2;
  const retryBaseMs = options.retryBaseMs ?? 500;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 30_000;
  const url = `${origin}${QUERY_PATH}`;
  const body = JSON.stringify({
    where: [{ attr: "request_id", eq: requestId }],
    include: { attrs: "*", payloads: ["trace"] },
    page_size: 5,
  });
  const headers = {
    Authorization: `Bearer ${readKey}`,
    "Content-Type": "application/json",
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch {
      if (attempt < maxRetries) {
        await sleepImpl(Math.min(maxRetryAfterMs, retryBaseMs * 2 ** attempt));
        continue;
      }
      return { ok: false, status: 0, events: [], error: "network_error" };
    }
    if (response.status === 200) {
      try {
        const data = (await response.json()) as { events?: unknown };
        if (!data || typeof data !== "object" || !Array.isArray(data.events)) {
          return { ok: false, status: 200, events: [], error: "malformed_response" };
        }
        return { ok: true, status: 200, events: data.events as LogmothQueryEvent[] };
      } catch {
        return { ok: false, status: 200, events: [], error: "malformed_response" };
      }
    }
    if (response.status === 429) {
      if (attempt >= maxRetries) return { ok: false, status: 429, events: [], error: "rate_limited" };
      const fallback = retryBaseMs * 2 ** attempt;
      await sleepImpl(parseRetryAfterMs(response.headers.get("retry-after"), fallback, maxRetryAfterMs));
      continue;
    }
    if (isRetryableStatus(response.status)) {
      if (attempt >= maxRetries) return { ok: false, status: response.status, events: [], error: "retry_exhausted" };
      await sleepImpl(Math.min(maxRetryAfterMs, retryBaseMs * 2 ** attempt));
      continue;
    }
    return { ok: false, status: response.status, events: [], error: `http_${response.status}` };
  }
  return { ok: false, status: 0, events: [], error: "retry_exhausted" };
}

/** Verify one returned event: exact event_id, request_id attr, and trace payload equality. */
export function logmothTraceMatches(event: LogmothQueryEvent | null | undefined, expected: LogmothTraceExpectation): boolean {
  if (!event || typeof event !== "object") return false;
  if (typeof event.event_id !== "string" || event.event_id !== expected.eventId) return false;
  const attrs = event.attrs;
  if (!attrs || typeof attrs !== "object" || attrs.request_id !== expected.requestId) return false;
  const payloads = event.payloads;
  if (!payloads || typeof payloads !== "object") return false;
  const trace = payloads.trace;
  if (trace === undefined) return false;
  return isDeepStrictEqual(trace, expected.trace);
}
