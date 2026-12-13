// AI Ghost-Text Fill-in-the-Middle (FIM) autocomplete engine.
// Supports fast native FIM on Ollama (/api/generate with prompt+suffix) and Codestral (/fim/completions),
// plus compact instruction FIM on OpenAI-compatible / OpenRouter, Gemini Flash, and Anthropic Haiku.
// Instant AbortController cancellation per window/requestId, strict timeout, and overlap/fence cleanup.

import fs from "node:fs";
import { isSensitiveFilePath, type Ctx } from "../util";
import {
  hasByokKey,
  isOpenAiReasoningModel,
  loadByokConfig,
  resolveByokProfileAndKey,
  type ByokProfile,
  type ByokProvider,
} from "./byok";

export interface FimRequest {
  requestId?: string;
  prefix: string;
  suffix: string;
  filePath?: string;
  language?: string;
  diagnostics?: string[];
  profileId?: string;
  model?: string;
  maxTokens?: number;
  timeoutMs?: number;
  windowId?: number;
}

export interface FimResponse {
  text: string;
  provider: ByokProvider | "ollama";
  model: string;
  latencyMs: number;
  cancelled?: boolean;
}

const DEFAULT_FIM_TIMEOUT_MS = 3500;
const DEFAULT_FIM_MAX_TOKENS = 128;
const MAX_PREFIX_CHARS = 4000;
const MAX_SUFFIX_CHARS = 1500;
const COMMON_STOP = ["\n\n\n", "<|endoftext|>", "<|fim_pad|>", "<|file_sep|>", "```"];

const inflightByReqId = new Map<string, AbortController>();
const inflightByWindow = new Map<string, { reqId: string; ctrl: AbortController }>();

function isOllamaProfile(profile: ByokProfile): boolean {
  return profile.provider === "openai" && (/11434/.test(profile.baseUrl) || profile.id === "ollama" || /\bollama\b/i.test(profile.name));
}

function isCodestralProfile(profile: ByokProfile): boolean {
  return profile.provider === "openai" && (/codestral|mistral/i.test(profile.baseUrl) || /codestral/i.test(profile.model));
}

function selectFimProfileAndKey(ctx: Ctx, req: FimRequest): { profile: ByokProfile; apiKey: string | null } | null {
  if (req.profileId) {
    const resolved = resolveByokProfileAndKey(ctx, {
      profileId: req.profileId,
      ...(req.model ? { model: req.model } : {}),
    });
    if (resolved.profile.requiresKey && !resolved.apiKey) return null;
    return resolved;
  }

  const cfg = loadByokConfig(ctx);
  // 1. Prefer the active profile if ready (either local/keyless or has an API key).
  const active = cfg.profiles.find((p) => p.id === cfg.activeProfileId) ?? cfg.profiles[0];
  if (active && (!active.requiresKey || hasByokKey(ctx, active.id))) {
    return resolveByokProfileAndKey(ctx, {
      profileId: active.id,
      ...(req.model ? { model: req.model } : {}),
    });
  }

  // 2. Fall back to the first ready profile (preferring Ollama / local keyless or any keyed profile).
  const ollama = cfg.profiles.find((p) => isOllamaProfile(p));
  if (ollama) {
    return resolveByokProfileAndKey(ctx, {
      profileId: ollama.id,
      ...(req.model ? { model: req.model } : {}),
    });
  }
  const anyReady = cfg.profiles.find((p) => !p.requiresKey || hasByokKey(ctx, p.id));
  if (!anyReady) return null;
  return resolveByokProfileAndKey(ctx, {
    profileId: anyReady.id,
    ...(req.model ? { model: req.model } : {}),
  });
}

function buildInstructionFimPrompt(prefix: string, suffix: string, req: FimRequest): { system: string; user: string } {
  const meta: string[] = [];
  if (req.filePath) meta.push(`File: ${req.filePath}`);
  if (req.language) meta.push(`Language: ${req.language}`);
  if (req.diagnostics?.length) meta.push(`Active diagnostics:\n${req.diagnostics.slice(0, 5).join("\n")}`);

  const system = [
    "You are an ultra-fast inline code autocomplete (Fill-in-the-Middle) engine.",
    "Output ONLY the exact code to insert at <CURSOR> between <PREFIX> and <SUFFIX>.",
    "Do NOT repeat any text already in <PREFIX> or <SUFFIX>.",
    "Do NOT wrap output in markdown fences, explanations, or XML tags.",
    "Keep completions concise (1 to 6 lines max). Return empty output if nothing sensible fits.",
  ].join(" ");

  const user = [
    ...(meta.length ? [meta.join("\n")] : []),
    `<PREFIX>${prefix}</PREFIX>`,
    `<SUFFIX>${suffix}</SUFFIX>`,
    "Insert code at <CURSOR>:",
  ].join("\n");

  return { system, user };
}

/** Strips accidental markdown fences, wrapper tags, and prefix/suffix overlap from FIM output. */
export function cleanFimCompletion(raw: string, prefix: string, suffix: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n/g, "\n");

  // Strip surrounding markdown code fences if the model wrapped its answer
  const fenced = /^\s*```[^\n]*\n([\s\S]*?)(?:\n```\s*$|\s*$)/.exec(text);
  if (fenced && text.trimStart().startsWith("```")) {
    text = fenced[1];
  } else {
    text = text.replace(/^```[^\n]*\n?/, "").replace(/\n?```\s*$/, "");
  }

  // Strip accidental XML-like FIM markers echoed by chat models
  text = text
    .replace(/<\/?(?:CURSOR|FILL|COMPLETION|INSERT|CODE)>/gi, "")
    .replace(/<\|(?:endoftext|fim_pad|fim_prefix|fim_middle|fim_suffix|file_sep)\|>/g, "");

  if (!text) return "";

  // Remove duplicated current-line prefix tail (common in chat-FIM models)
  const lastNl = prefix.lastIndexOf("\n");
  const curLinePrefix = prefix.slice(lastNl + 1);
  if (curLinePrefix.length >= 2) {
    const trimmedCur = curLinePrefix.trimStart();
    if (text.startsWith(curLinePrefix)) {
      text = text.slice(curLinePrefix.length);
    } else if (trimmedCur.length >= 3 && text.startsWith(trimmedCur)) {
      text = text.slice(trimmedCur.length);
    }
  }

  // Remove trailing overlap that already appears at the start of `suffix`
  if (suffix && text) {
    const suffixFirstLineEnd = suffix.indexOf("\n");
    const suffixHead = suffixFirstLineEnd >= 0 ? suffix.slice(0, suffixFirstLineEnd) : suffix.slice(0, 120);
    if (suffixHead) {
      const maxCheck = Math.min(text.length, suffixHead.length);
      for (let len = maxCheck; len >= 1; len--) {
        if (text.endsWith(suffixHead.slice(0, len))) {
          text = text.slice(0, text.length - len);
          break;
        }
      }
    }
  }

  // Avoid purely empty trailing whitespace-only suggestions unless meaningful indentation after newline
  if (!text.trim() && !text.includes("\n")) return "";
  return text;
}

async function callOllamaFim(
  profile: ByokProfile,
  prefix: string,
  suffix: string,
  maxTokens: number,
  signal: AbortSignal
): Promise<{ text: string; fallbackToOpenAi?: boolean }> {
  const rootUrl = profile.baseUrl.replace(/\/v1\/?$/, "");
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(profile.headers ?? {}) };
  const res = await fetch(`${rootUrl}/api/generate`, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify({
      model: profile.model,
      prompt: prefix,
      suffix,
      raw: false,
      stream: false,
      options: {
        temperature: 0.1,
        num_predict: maxTokens,
        stop: COMMON_STOP,
      },
    }),
    signal,
  });
  if (res.status === 404) return { text: "", fallbackToOpenAi: true };
  if (!res.ok) throw new Error(`Ollama FIM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = (await res.json()) as { response?: string };
  return { text: typeof j.response === "string" ? j.response : "" };
}

async function callCodestralFim(
  profile: ByokProfile,
  apiKey: string | null,
  prefix: string,
  suffix: string,
  maxTokens: number,
  signal: AbortSignal
): Promise<{ text: string; fallbackToChat?: boolean }> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(profile.headers ?? {}) };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(`${profile.baseUrl}/fim/completions`, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify({
      model: profile.model,
      prompt: prefix,
      suffix,
      max_tokens: maxTokens,
      temperature: 0.1,
      stop: ["\n\n\n", "```"],
    }),
    signal,
  });
  if (res.status === 404) return { text: "", fallbackToChat: true };
  if (!res.ok) throw new Error(`Codestral FIM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = (await res.json()) as { choices?: { message?: { content?: string }; text?: string }[] };
  const c = j.choices?.[0];
  return { text: c?.message?.content ?? c?.text ?? "" };
}

async function callOpenAiFim(
  profile: ByokProfile,
  apiKey: string | null,
  prefix: string,
  suffix: string,
  req: FimRequest,
  maxTokens: number,
  signal: AbortSignal
): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(profile.headers ?? {}) };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const { system, user } = buildInstructionFimPrompt(prefix, suffix, req);
  const reasoning = isOpenAiReasoningModel(profile.model);
  const body: Record<string, unknown> = {
    model: profile.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    stream: false,
    ...(!reasoning ? { temperature: 0.1, stop: ["\n\n\n", "```"] } : {}),
    ...(reasoning ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
  };
  const res = await fetch(`${profile.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`OpenAI FIM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = (await res.json()) as { choices?: { message?: { content?: string }; text?: string }[] };
  const c = j.choices?.[0];
  return c?.message?.content ?? c?.text ?? "";
}

async function callGeminiFim(
  profile: ByokProfile,
  apiKey: string | null,
  prefix: string,
  suffix: string,
  req: FimRequest,
  maxTokens: number,
  signal: AbortSignal
): Promise<string> {
  if (!apiKey) throw new Error("API key Gemini belum diatur.");
  const { system, user } = buildInstructionFimPrompt(prefix, suffix, req);
  const url = `${profile.baseUrl}/models/${encodeURIComponent(profile.model)}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      ...(profile.headers ?? {}),
    },
    redirect: "error",
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: maxTokens,
        stopSequences: ["\n\n\n", "```"],
      },
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Gemini FIM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const parts = j.candidates?.[0]?.content?.parts ?? [];
  return parts
    .filter((p) => p.thought !== true && typeof p.text === "string")
    .map((p) => p.text!)
    .join("");
}

async function callAnthropicFim(
  profile: ByokProfile,
  apiKey: string | null,
  prefix: string,
  suffix: string,
  req: FimRequest,
  maxTokens: number,
  signal: AbortSignal
): Promise<string> {
  if (!apiKey) throw new Error("API key Anthropic belum diatur.");
  const { system, user } = buildInstructionFimPrompt(prefix, suffix, req);
  const base = profile.baseUrl.replace(/\/v1$/, "");
  const res = await fetch(`${base}/v1/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      ...(profile.headers ?? {}),
    },
    redirect: "error",
    body: JSON.stringify({
      model: profile.model,
      max_tokens: maxTokens,
      temperature: 0.1,
      system,
      messages: [{ role: "user", content: user }],
      stop_sequences: ["\n\n\n", "```"],
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Anthropic FIM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = (await res.json()) as { content?: { type?: string; text?: string }[] };
  return (j.content ?? [])
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text!)
    .join("");
}

export function fimCancelWindow(winId: number): boolean {
  const winKey = `win:${winId}`;
  const entry = inflightByWindow.get(winKey);
  if (!entry) return false;
  inflightByWindow.delete(winKey);
  inflightByReqId.delete(entry.reqId);
  entry.ctrl.abort();
  return true;
}

export function fimCancel(requestId?: string): boolean {
  if (requestId) {
    const ctrl = inflightByReqId.get(requestId);
    if (!ctrl) return false;
    inflightByReqId.delete(requestId);
    for (const [wk, entry] of inflightByWindow) {
      if (entry.reqId === requestId) inflightByWindow.delete(wk);
    }
    ctrl.abort();
    return true;
  }
  let cancelled = false;
  for (const ctrl of inflightByReqId.values()) {
    ctrl.abort();
    cancelled = true;
  }
  inflightByReqId.clear();
  inflightByWindow.clear();
  return cancelled;
}

function isSensitiveFimFile(filePath?: string): boolean {
  if (!filePath) return false;
  if (isSensitiveFilePath(filePath)) return true;
  try {
    if (isSensitiveFilePath(fs.realpathSync(filePath))) return true;
  } catch {
    /* file may not exist on disk yet */
  }
  return false;
}

export async function fimComplete(ctx: Ctx, req: FimRequest): Promise<FimResponse> {
  const started = Date.now();
  if (isSensitiveFimFile(req.filePath)) {
    return { text: "", provider: "openai", model: "", latencyMs: 0 };
  }
  const resolved = selectFimProfileAndKey(ctx, req);
  if (!resolved) {
    return { text: "", provider: "openai", model: "", latencyMs: 0 };
  }
  const { profile, apiKey } = resolved;

  const prefix = (req.prefix ?? "").slice(-MAX_PREFIX_CHARS);
  const suffix = (req.suffix ?? "").slice(0, MAX_SUFFIX_CHARS);
  const maxTokens = Math.min(256, Math.max(16, Math.round(req.maxTokens ?? DEFAULT_FIM_MAX_TOKENS)));
  const timeoutMs = Math.min(10_000, Math.max(300, Math.round(req.timeoutMs ?? DEFAULT_FIM_TIMEOUT_MS)));

  const reqId = req.requestId?.trim() || `fim-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const winKey = `win:${req.windowId ?? ctx.windowId ?? 0}`;

  // Cancel any stale in-flight completion for the same window or requestId immediately
  const prevWin = inflightByWindow.get(winKey);
  if (prevWin) {
    inflightByReqId.delete(prevWin.reqId);
    prevWin.ctrl.abort();
  }
  const prevReq = inflightByReqId.get(reqId);
  if (prevReq) prevReq.abort();

  const ctrl = new AbortController();
  inflightByReqId.set(reqId, ctrl);
  inflightByWindow.set(winKey, { reqId, ctrl });
  const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(timeoutMs)]);

  let providerTag: ByokProvider | "ollama" = profile.provider;
  try {
    let raw = "";
    if (isOllamaProfile(profile)) {
      providerTag = "ollama";
      const ol = await callOllamaFim(profile, prefix, suffix, maxTokens, signal);
      if (ol.fallbackToOpenAi) {
        providerTag = "openai";
        raw = await callOpenAiFim(profile, apiKey, prefix, suffix, req, maxTokens, signal);
      } else {
        raw = ol.text;
      }
    } else if (isCodestralProfile(profile)) {
      const cod = await callCodestralFim(profile, apiKey, prefix, suffix, maxTokens, signal);
      raw = cod.fallbackToChat ? await callOpenAiFim(profile, apiKey, prefix, suffix, req, maxTokens, signal) : cod.text;
    } else if (profile.provider === "gemini") {
      raw = await callGeminiFim(profile, apiKey, prefix, suffix, req, maxTokens, signal);
    } else if (profile.provider === "anthropic") {
      raw = await callAnthropicFim(profile, apiKey, prefix, suffix, req, maxTokens, signal);
    } else {
      raw = await callOpenAiFim(profile, apiKey, prefix, suffix, req, maxTokens, signal);
    }

    const text = cleanFimCompletion(raw, prefix, suffix);
    return { text, provider: providerTag, model: profile.model, latencyMs: Date.now() - started };
  } catch (e) {
    if (ctrl.signal.aborted || signal.aborted) {
      return { text: "", provider: providerTag, model: profile.model, latencyMs: Date.now() - started, cancelled: true };
    }
    throw e;
  } finally {
    if (inflightByReqId.get(reqId) === ctrl) inflightByReqId.delete(reqId);
    if (inflightByWindow.get(winKey)?.ctrl === ctrl) inflightByWindow.delete(winKey);
  }
}
