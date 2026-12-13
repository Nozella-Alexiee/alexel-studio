// Klien HTTP/SSE provider BYOK (OpenAI-compatible / Ollama / LM Studio / OpenRouter,
// Anthropic Messages API, Google Gemini REST API) beserta penjaga keamanan SSRF `isSafeByokUrl`.

import { isValidHttpUrl } from "./mcpConfig";

export type ByokProvider = "openai" | "anthropic" | "gemini";

export interface ByokProfile {
  id: string;
  name: string;
  provider: ByokProvider;
  baseUrl: string;
  model: string;
  models?: string[];
  headers?: Record<string, string>;
  requiresKey?: boolean;
  temperature?: number;
  maxTokens?: number;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; media_type: string; data: string };

export interface ToolCallItem {
  id: string;
  name: string;
  input: Record<string, unknown>;
  thoughtSignature?: string;
}

export type CanonicalMsg =
  | { role: "user"; parts: ContentPart[] }
  | { role: "assistant"; text: string; thinking?: string; thoughtSignature?: string; toolCalls: ToolCallItem[] }
  | { role: "tool_result"; toolCallId: string; name: string; content: string; isError: boolean };

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelTurnOut {
  text: string;
  thinking?: string;
  thoughtSignature?: string;
  toolCalls: ToolCallItem[];
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface TurnCallbacks {
  onDelta: (t: string) => void;
  onThinkingDelta?: (t: string) => void;
  onActivity?: () => void;
}

export function isOpenAiReasoningModel(model: string): boolean {
  const m = model.trim().toLowerCase();
  const base = m.includes("/") ? m.slice(m.lastIndexOf("/") + 1) : m;
  return /^(?:o1|o3|o4)(?:$|-)|^gpt-5(?:$|-|\.)/.test(base);
}

function normalizeHost(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const h = normalizeHost(u.hostname);
    return (
      h === "localhost" ||
      h.endsWith(".localhost") ||
      /^127(?:\.\d{1,3}){3}$/.test(h) ||
      h === "::1" ||
      h === "0:0:0:0:0:0:0:1" ||
      /^::ffff:127(?:\.\d{1,3}){3}$/.test(h) ||
      /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(h)
    );
  } catch {
    return false;
  }
}

function isBlockedMetadataHost(host: string): boolean {
  const h = normalizeHost(host);
  if (
    h === "0.0.0.0" ||
    h === "::" ||
    h === "0:0:0:0:0:0:0:0" ||
    h === "100.100.100.200" ||
    h === "fd00:ec2::254" ||
    h === "metadata" ||
    h === "metadata.google.internal" ||
    h === "metadata.goog" ||
    h === "instance-data" ||
    h.endsWith(".metadata.google.internal")
  ) {
    return true;
  }
  // IPv4 link-local 169.254.0.0/16 (AWS/GCP/Azure/ECS metadata)
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  // IPv6 link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true;
  // IPv4-mapped IPv6 forms for 169.254.0.0/16, 0.0.0.0, 100.100.100.200
  if (
    /^::ffff:169\.254\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^::ffff:a9fe:[0-9a-f]{1,4}$/.test(h) ||
    h === "::ffff:0.0.0.0" ||
    h === "::ffff:0:0" ||
    h === "::ffff:100.100.100.200" ||
    h === "::ffff:6464:64c8"
  ) {
    return true;
  }
  return false;
}

/** Validate BYOK HTTP(S) URL against cloud-metadata SSRF and (optionally) loopback addresses. */
export function isSafeByokUrl(raw: string, opts?: { allowLoopback?: boolean }): boolean {
  if (!isValidHttpUrl(raw)) return false;
  try {
    const u = new URL(raw);
    if (isBlockedMetadataHost(u.hostname)) return false;
    if (opts?.allowLoopback === false && isLoopbackUrl(raw)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function byokFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!isSafeByokUrl(url, { allowLoopback: true })) {
    throw new Error("URL endpoint BYOK diblokir oleh kebijakan keamanan SSRF.");
  }
  const res = await fetch(url, { ...init, redirect: "error" });
  if (res.status >= 300 && res.status < 400) {
    try {
      await res.body?.cancel();
    } catch {
      /* ignore */
    }
    throw new Error(`Redirect HTTP (${res.status}) tidak diizinkan untuk permintaan BYOK.`);
  }
  return res;
}

function stripUnsupportedGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripUnsupportedGeminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === "$schema" || k === "additionalProperties" || k === "$id") continue;
    out[k] = stripUnsupportedGeminiSchema(v);
  }
  return out;
}

const PROVIDER_STALL_TIMEOUT_MS = 120_000;

async function* iterateSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        yield line;
      }
    }
    buf += dec.decode();
    if (buf.trim()) yield buf.replace(/\r$/, "");
  } finally {
    if (!finished) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
}

function safeParseJsonObj(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return { raw };
  }
}

async function callOpenAiTurn(
  profile: ByokProfile,
  apiKey: string | null,
  systemPrompt: string,
  messages: CanonicalMsg[],
  tools: ToolSchema[],
  signal: AbortSignal,
  cbs: TurnCallbacks,
  opts?: { maxTokens?: number }
): Promise<ModelTurnOut> {
  const apiMsgs: Record<string, unknown>[] = [];
  if (systemPrompt) apiMsgs.push({ role: "system", content: systemPrompt });
  for (const m of messages) {
    if (m.role === "user") {
      if (m.parts.every((p) => p.type === "text")) {
        apiMsgs.push({ role: "user", content: m.parts.map((p) => (p as { text: string }).text).join("\n") });
      } else {
        apiMsgs.push({
          role: "user",
          content: m.parts.map((p) =>
            p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:${p.media_type};base64,${p.data}` } }
          ),
        });
      }
    } else if (m.role === "assistant") {
      apiMsgs.push({
        role: "assistant",
        content: m.text || (m.toolCalls.length ? null : ""),
        ...(m.toolCalls.length
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: JSON.stringify(tc.input) },
              })),
            }
          : {}),
      });
    } else if (m.role === "tool_result") {
      apiMsgs.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
    }
  }

  const headers: Record<string, string> = { "Content-Type": "application/json", ...(profile.headers ?? {}) };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const reasoning = isOpenAiReasoningModel(profile.model);
  const tokenBudget = opts?.maxTokens ?? profile.maxTokens;
  const baseBody: Record<string, unknown> = {
    model: profile.model,
    messages: apiMsgs,
    stream: true,
    ...(!reasoning && profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
    ...(tokenBudget ? (reasoning ? { max_completion_tokens: tokenBudget } : { max_tokens: tokenBudget }) : {}),
    ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
  };

  let res = await byokFetch(`${profile.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...baseBody, stream_options: { include_usage: true } }),
    signal,
  });
  // Graceful fallback when a local OpenAI-compatible server rejects `stream_options`.
  if ((res.status === 400 || res.status === 422) && !signal.aborted) {
    let errBody = "";
    try {
      errBody = await res.text();
    } catch {
      /* abaikan error baca body pertama */
    } finally {
      if (res.body && !res.bodyUsed) await res.body.cancel().catch(() => {});
    }
    const retry = await byokFetch(`${profile.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(baseBody),
      signal,
    });
    if (retry.ok) {
      res = retry;
    } else {
      const retryErr = await retry.text();
      throw new Error(`HTTP ${retry.status}: ${(retryErr || errBody).slice(0, 300)}`);
    }
  } else if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.body || !ct.includes("text/event-stream")) {
    const j = (await res.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
      usage?: { prompt_tokens?: number };
    };
    const msg = j.choices?.[0]?.message;
    const text = msg?.content ?? "";
    if (text) cbs.onDelta(text);
    const toolCalls: ToolCallItem[] = (msg?.tool_calls ?? []).map((tc, i) => ({
      id: tc.id || `call-${Date.now()}-${i}`,
      name: tc.function?.name || "Alat",
      input: safeParseJsonObj(tc.function?.arguments ?? ""),
    }));
    return { text, toolCalls, inputTokens: j.usage?.prompt_tokens };
  }

  let text = "";
  let inputTokens: number | undefined;
  const tcAcc = new Map<number, { id: string; name: string; args: string }>();
  let lastAutoIdx = -1;
  let nextAutoIdx = 0;

  for await (const line of iterateSseLines(res.body)) {
    cbs.onActivity?.();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    let chunk: {
      usage?: { prompt_tokens?: number };
      choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
    };
    try {
      chunk = JSON.parse(data);
    } catch {
      continue;
    }
    if (chunk.usage?.prompt_tokens) inputTokens = chunk.usage.prompt_tokens;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) continue;
    if (typeof delta.content === "string" && delta.content) {
      text += delta.content;
      cbs.onDelta(delta.content);
    }
    for (const tc of delta.tool_calls ?? []) {
      let idx: number;
      if (typeof tc.index === "number" && Number.isFinite(tc.index)) {
        idx = tc.index;
        lastAutoIdx = idx;
        if (idx >= nextAutoIdx) nextAutoIdx = idx + 1;
      } else {
        // Local servers (Ollama / llama.cpp) sometimes omit `tc.index` on parallel tool calls.
        const current = lastAutoIdx >= 0 ? tcAcc.get(lastAutoIdx) : undefined;
        const startsNew =
          !current ||
          (tc.id && current.id && tc.id !== current.id) ||
          (!!tc.function?.name && !!current.name);
        if (startsNew) {
          while (tcAcc.has(nextAutoIdx)) nextAutoIdx++;
          idx = nextAutoIdx++;
          lastAutoIdx = idx;
        } else {
          idx = lastAutoIdx;
        }
      }
      const cur = tcAcc.get(idx) ?? { id: tc.id || `call-${Date.now()}-${idx}`, name: "", args: "" };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name += tc.function.name;
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      tcAcc.set(idx, cur);
    }
  }
  const toolCalls: ToolCallItem[] = [...tcAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({ id: v.id, name: v.name, input: safeParseJsonObj(v.args) }));
  return { text, toolCalls, inputTokens };
}

async function callAnthropicTurn(
  profile: ByokProfile,
  apiKey: string | null,
  systemPrompt: string,
  messages: CanonicalMsg[],
  tools: ToolSchema[],
  signal: AbortSignal,
  cbs: TurnCallbacks,
  opts?: { maxTokens?: number }
): Promise<ModelTurnOut> {
  if (!apiKey) throw new Error("API key Anthropic belum diatur.");
  const apiMsgs: { role: "user" | "assistant"; content: Record<string, unknown>[] }[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const blocks: Record<string, unknown>[] = m.parts.map((p) =>
        p.type === "text" ? { type: "text", text: p.text } : { type: "image", source: { type: "base64", media_type: p.media_type, data: p.data } }
      );
      const prev = apiMsgs[apiMsgs.length - 1];
      if (prev?.role === "user") prev.content.push(...blocks);
      else apiMsgs.push({ role: "user", content: blocks });
    } else if (m.role === "assistant") {
      const blocks: Record<string, unknown>[] = [];
      if (m.text) blocks.push({ type: "text", text: m.text });
      for (const tc of m.toolCalls) blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input });
      if (blocks.length) {
        const prev = apiMsgs[apiMsgs.length - 1];
        if (prev?.role === "assistant") prev.content.push(...blocks);
        else apiMsgs.push({ role: "assistant", content: blocks });
      }
    } else if (m.role === "tool_result") {
      const part: Record<string, unknown> = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) };
      const prev = apiMsgs[apiMsgs.length - 1];
      if (prev?.role === "user") prev.content.push(part);
      else apiMsgs.push({ role: "user", content: [part] });
    }
  }

  // Prompt Caching: attach ephemeral cache_control breakpoint to the most recent user history turn.
  for (let i = apiMsgs.length - 1; i >= 0; i--) {
    if (apiMsgs[i].role === "user" && apiMsgs[i].content.length > 0) {
      const lastIdx = apiMsgs[i].content.length - 1;
      const lastBlock = apiMsgs[i].content[lastIdx];
      if (lastBlock && (lastBlock.type === "text" || lastBlock.type === "tool_result")) {
        apiMsgs[i].content[lastIdx] = { ...lastBlock, cache_control: { type: "ephemeral" } };
        break;
      }
    }
  }

  const cachedTools = tools.map((t, i) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
    ...(i === tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
  }));

  const base = profile.baseUrl.replace(/\/v1$/, "");
  const res = await byokFetch(`${base}/v1/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      ...(profile.headers ?? {}),
    },
    body: JSON.stringify({
      model: profile.model,
      max_tokens: opts?.maxTokens ?? profile.maxTokens ?? 4096,
      ...(systemPrompt ? { system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }] } : {}),
      ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
      messages: apiMsgs,
      stream: true,
      ...(cachedTools.length ? { tools: cachedTools } : {}),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.body || !ct.includes("text/event-stream")) {
    const j = (await res.json()) as {
      content?: { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: Record<string, unknown> }[];
      usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
    };
    let text = "";
    let thinking = "";
    const toolCalls: ToolCallItem[] = [];
    for (const b of j.content ?? []) {
      if (b.type === "thinking" && b.thinking) {
        thinking += b.thinking;
        cbs.onThinkingDelta?.(b.thinking);
      } else if (b.type === "text" && b.text) {
        text += b.text;
        cbs.onDelta(b.text);
      } else if (b.type === "tool_use" && b.name) {
        toolCalls.push({ id: b.id || `toolu-${Date.now()}`, name: b.name, input: b.input ?? {} });
      }
    }
    return {
      text,
      ...(thinking ? { thinking } : {}),
      toolCalls,
      inputTokens: j.usage?.input_tokens,
      cacheReadTokens: j.usage?.cache_read_input_tokens,
      cacheCreationTokens: j.usage?.cache_creation_input_tokens,
    };
  }

  let text = "";
  let thinking = "";
  let inputTokens: number | undefined;
  let cacheReadTokens: number | undefined;
  let cacheCreationTokens: number | undefined;
  const blocks = new Map<number, { type: string; id?: string; name?: string; buf: string }>();
  for await (const line of iterateSseLines(res.body)) {
    cbs.onActivity?.();
    if (!line.startsWith("data:")) continue;
    let ev: {
      type?: string;
      index?: number;
      message?: { usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
      content_block?: { type: string; id?: string; name?: string };
      delta?: { type?: string; text?: string; thinking?: string; partial_json?: string };
    };
    try {
      ev = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    if (ev.type === "message_start" && ev.message?.usage) {
      if (ev.message.usage.input_tokens) inputTokens = ev.message.usage.input_tokens;
      if (ev.message.usage.cache_read_input_tokens) cacheReadTokens = ev.message.usage.cache_read_input_tokens;
      if (ev.message.usage.cache_creation_input_tokens) cacheCreationTokens = ev.message.usage.cache_creation_input_tokens;
    } else if (ev.type === "content_block_start" && ev.index !== undefined && ev.content_block) {
      blocks.set(ev.index, { type: ev.content_block.type, id: ev.content_block.id, name: ev.content_block.name, buf: "" });
    } else if (ev.type === "content_block_delta" && ev.index !== undefined && ev.delta) {
      if (ev.delta.type === "thinking_delta" && ev.delta.thinking) {
        thinking += ev.delta.thinking;
        cbs.onThinkingDelta?.(ev.delta.thinking);
      } else if (ev.delta.type === "text_delta" && ev.delta.text) {
        text += ev.delta.text;
        cbs.onDelta(ev.delta.text);
      } else if (ev.delta.type === "input_json_delta" && ev.delta.partial_json) {
        const b = blocks.get(ev.index);
        if (b) b.buf += ev.delta.partial_json;
      }
    }
  }
  const toolCalls: ToolCallItem[] = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, b]) => b.type === "tool_use" && b.name)
    .map(([, b], i) => ({ id: b.id || `toolu-${Date.now()}-${i}`, name: b.name!, input: safeParseJsonObj(b.buf) }));
  return {
    text,
    ...(thinking ? { thinking } : {}),
    toolCalls,
    inputTokens,
    cacheReadTokens,
    cacheCreationTokens,
  };
}

async function callGeminiTurn(
  profile: ByokProfile,
  apiKey: string | null,
  systemPrompt: string,
  messages: CanonicalMsg[],
  tools: ToolSchema[],
  signal: AbortSignal,
  cbs: TurnCallbacks,
  opts?: { maxTokens?: number }
): Promise<ModelTurnOut> {
  if (!apiKey) throw new Error("API key Gemini belum diatur.");
  const contents: { role: "user" | "model"; parts: unknown[] }[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const parts = m.parts.map((p) => (p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.media_type, data: p.data } }));
      const prev = contents[contents.length - 1];
      if (prev?.role === "user") prev.parts.push(...parts);
      else contents.push({ role: "user", parts });
    } else if (m.role === "assistant") {
      const parts: unknown[] = [];
      if (m.text) {
        parts.push({
          text: m.text,
          ...(m.thoughtSignature && !m.toolCalls.length ? { thoughtSignature: m.thoughtSignature } : {}),
        });
      }
      for (const tc of m.toolCalls) {
        const fcPart: Record<string, unknown> = { functionCall: { name: tc.name, args: tc.input } };
        if (tc.thoughtSignature) fcPart.thoughtSignature = tc.thoughtSignature;
        parts.push(fcPart);
      }
      if (parts.length) {
        const prev = contents[contents.length - 1];
        if (prev?.role === "model") prev.parts.push(...parts);
        else contents.push({ role: "model", parts });
      }
    } else if (m.role === "tool_result") {
      const part = { functionResponse: { name: m.name, response: m.isError ? { error: m.content } : { output: m.content } } };
      const prev = contents[contents.length - 1];
      if (prev?.role === "user") prev.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
    }
  }

  const body: Record<string, unknown> = {
    contents,
    ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
    generationConfig: {
      ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
      ...(opts?.maxTokens || profile.maxTokens ? { maxOutputTokens: opts?.maxTokens ?? profile.maxTokens } : {}),
    },
    ...(tools.length
      ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: stripUnsupportedGeminiSchema(t.parameters),
              })),
            },
          ],
        }
      : {}),
  };

  const url = `${profile.baseUrl}/models/${encodeURIComponent(profile.model)}:streamGenerateContent?alt=sse`;
  const res = await byokFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      ...(profile.headers ?? {}),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);

  let text = "";
  let thinking = "";
  let thoughtSignature: string | undefined;
  let inputTokens: number | undefined;
  const toolCalls: ToolCallItem[] = [];
  let tcSeq = 0;

  interface GeminiPart {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    functionCall?: { name: string; args?: Record<string, unknown> };
  }

  const consumeCandidate = (j: {
    candidates?: { content?: { parts?: GeminiPart[] } }[];
    usageMetadata?: { promptTokenCount?: number };
  }) => {
    if (j.usageMetadata?.promptTokenCount) inputTokens = j.usageMetadata.promptTokenCount;
    for (const part of j.candidates?.[0]?.content?.parts ?? []) {
      if (part.thought === true) {
        if (typeof part.text === "string" && part.text) {
          thinking += part.text;
          cbs.onThinkingDelta?.(part.text);
        }
        if (typeof part.thoughtSignature === "string" && part.thoughtSignature) {
          thoughtSignature = part.thoughtSignature;
        }
        continue;
      }
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gem-${Date.now()}-${++tcSeq}`,
          name: part.functionCall.name,
          input: part.functionCall.args ?? {},
          ...(typeof part.thoughtSignature === "string" && part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
        });
      } else if (typeof part.text === "string" && part.text) {
        text += part.text;
        cbs.onDelta(part.text);
        if (typeof part.thoughtSignature === "string" && part.thoughtSignature) {
          thoughtSignature = part.thoughtSignature;
        }
      }
    }
  };

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.body || !ct.includes("text/event-stream")) {
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [raw];
    for (const item of list) consumeCandidate(item);
    return {
      text,
      ...(thinking ? { thinking } : {}),
      ...(thoughtSignature ? { thoughtSignature } : {}),
      toolCalls,
      inputTokens,
    };
  }

  for await (const line of iterateSseLines(res.body)) {
    cbs.onActivity?.();
    if (!line.startsWith("data:")) continue;
    try {
      consumeCandidate(JSON.parse(line.slice(5).trim()));
    } catch {
      /* lewati */
    }
  }
  return {
    text,
    ...(thinking ? { thinking } : {}),
    ...(thoughtSignature ? { thoughtSignature } : {}),
    toolCalls,
    inputTokens,
  };
}

export async function callProviderTurn(
  profile: ByokProfile,
  apiKey: string | null,
  systemPrompt: string,
  messages: CanonicalMsg[],
  tools: ToolSchema[],
  signal: AbortSignal,
  onDelta: (t: string) => void,
  opts?: { maxTokens?: number; onThinkingDelta?: (t: string) => void; stallTimeoutMs?: number }
): Promise<ModelTurnOut> {
  const stallMs = opts?.stallTimeoutMs ?? PROVIDER_STALL_TIMEOUT_MS;
  const stallCtrl = new AbortController();
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => stallCtrl.abort(new Error("Model tidak merespons (inactivity timeout).")), stallMs);
  };
  resetStallTimer();
  const combinedSignal = AbortSignal.any([signal, stallCtrl.signal]);
  const cbs: TurnCallbacks = {
    onDelta: (t) => {
      resetStallTimer();
      onDelta(t);
    },
    onThinkingDelta: opts?.onThinkingDelta
      ? (t) => {
          resetStallTimer();
          opts.onThinkingDelta!(t);
        }
      : undefined,
    onActivity: resetStallTimer,
  };
  try {
    if (profile.provider === "anthropic") return await callAnthropicTurn(profile, apiKey, systemPrompt, messages, tools, combinedSignal, cbs, opts);
    if (profile.provider === "gemini") return await callGeminiTurn(profile, apiKey, systemPrompt, messages, tools, combinedSignal, cbs, opts);
    return await callOpenAiTurn(profile, apiKey, systemPrompt, messages, tools, combinedSignal, cbs, opts);
  } catch (e) {
    if (stallCtrl.signal.aborted && !signal.aborted) {
      throw new Error("Model tidak merespons (inactivity timeout).", { cause: e });
    }
    throw e;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
  }
}
