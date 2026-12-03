// Driver agen BYOK & Local LLM (OpenAI-compatible / Ollama / LM Studio / OpenRouter,
// Anthropic Messages API, Google Gemini REST API). Mendukung loop pemanggilan alat penuh
// (Read, Write, Edit, Bash, Glob, Grep + MCP tools) dengan event stream-json & kartu izin
// yang kompatibel dengan panel chat & checkpoint Alexel Studio.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeText } from "../fsOps";
import { walkFiles } from "../search";
import { getSecret, hasSecret, secretsPersistent, setSecret } from "../secrets";
import { childEnv, isWithin, killTree, posixShell, spawnable, type Ctx } from "../util";
import type { AgentStatus } from "./index";
import { callMcpTool, isValidHttpUrl, listAllMcpTools, readProjectRulesContext, type DiscoveredMcpTool } from "./mcp";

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

export interface ByokConfig {
  activeProfileId: string;
  profiles: ByokProfile[];
}

export const DEFAULT_BYOK_PROFILES: ByokProfile[] = [
  { id: "ollama", name: "Ollama (Local)", provider: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder:7b", requiresKey: false },
  { id: "lmstudio", name: "LM Studio (Local)", provider: "openai", baseUrl: "http://localhost:1234/v1", model: "local-model", requiresKey: false },
  { id: "openai", name: "OpenAI", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", models: ["gpt-4o", "gpt-4.1", "o3-mini"], requiresKey: true },
  { id: "openrouter", name: "OpenRouter", provider: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4", requiresKey: true },
  { id: "anthropic", name: "Anthropic API", provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-20250514", models: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219", "claude-3-5-haiku-20241022"], requiresKey: true },
  { id: "gemini", name: "Google Gemini API", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash", models: ["gemini-2.5-flash", "gemini-2.5-pro"], requiresKey: true },
];

const VALID_PROFILE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const VALID_KEY = /^[A-Za-z0-9-]{1,80}$/;
const MAX_TOOL_TURNS = 25;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_TOOL_OUT = 24_000;
const DANGEROUS_CMD_RE = /(?:^|[;&|\s])(?:sudo|mkfs|shutdown|reboot|halt|poweroff|dd\s+if=|rm\s+-[a-z]*rf?\s+\/(?:\s|$)|:\(\)\s*\{)/i;

const byokConfigPath = (ctx: Ctx) => path.join(ctx.userData, "byok.json");
const secretKey = (profileId: string) => `byok:${profileId}`;
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

export function sanitizeByokProfile(raw: Partial<ByokProfile>): ByokProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && VALID_PROFILE_ID.test(raw.id.trim()) ? raw.id.trim() : "";
  if (!id) return null;
  const provider: ByokProvider = raw.provider === "anthropic" || raw.provider === "gemini" ? raw.provider : "openai";
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim().replace(/\/+$/, "") : "";
  if (!isValidHttpUrl(baseUrl)) return null;
  const model = typeof raw.model === "string" ? raw.model.trim().slice(0, 160) : "";
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : id;
  const models = Array.isArray(raw.models) ? raw.models.filter((m): m is string => typeof m === "string" && !!m.trim()).slice(0, 100) : undefined;
  const headers: Record<string, string> = {};
  if (raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)) {
    for (const [k, v] of Object.entries(raw.headers)) if (typeof v === "string" && k.trim()) headers[k.trim()] = v;
  }
  return {
    id,
    name,
    provider,
    baseUrl,
    model: model || "default",
    ...(models?.length ? { models } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    requiresKey: raw.requiresKey !== false,
    ...(typeof raw.temperature === "number" && raw.temperature >= 0 && raw.temperature <= 2 ? { temperature: raw.temperature } : {}),
    ...(typeof raw.maxTokens === "number" && raw.maxTokens >= 64 && raw.maxTokens <= 200_000 ? { maxTokens: Math.round(raw.maxTokens) } : {}),
  };
}

export function loadByokConfig(ctx: Ctx): ByokConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(byokConfigPath(ctx), "utf8")) as Partial<ByokConfig>;
    const profiles = (Array.isArray(raw.profiles) ? raw.profiles : [])
      .map((p) => sanitizeByokProfile(p))
      .filter((p): p is ByokProfile => !!p);
    if (!profiles.length) return { activeProfileId: DEFAULT_BYOK_PROFILES[0].id, profiles: DEFAULT_BYOK_PROFILES.map((p) => ({ ...p })) };
    const activeProfileId = profiles.some((p) => p.id === raw.activeProfileId) ? raw.activeProfileId! : profiles[0].id;
    return { activeProfileId, profiles };
  } catch {
    return { activeProfileId: DEFAULT_BYOK_PROFILES[0].id, profiles: DEFAULT_BYOK_PROFILES.map((p) => ({ ...p })) };
  }
}

export async function saveByokConfig(ctx: Ctx, raw: Partial<ByokConfig>): Promise<ByokConfig> {
  const profiles = (Array.isArray(raw.profiles) ? raw.profiles : [])
    .map((p) => sanitizeByokProfile(p))
    .filter((p): p is ByokProfile => !!p);
  const finalProfiles = profiles.length ? profiles : DEFAULT_BYOK_PROFILES.map((p) => ({ ...p }));
  const activeProfileId = finalProfiles.some((p) => p.id === raw.activeProfileId) ? raw.activeProfileId! : finalProfiles[0].id;
  const next: ByokConfig = { activeProfileId, profiles: finalProfiles };
  await fsp.mkdir(ctx.userData, { recursive: true });
  const tmp = `${byokConfigPath(ctx)}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2) + "\n");
  await fsp.rename(tmp, byokConfigPath(ctx));
  return next;
}

export function setByokKey(ctx: Ctx, profileId: string, apiKey: string | null) {
  if (!VALID_PROFILE_ID.test(profileId)) throw new Error("ID profil BYOK tidak valid.");
  setSecret(ctx, secretKey(profileId), apiKey && apiKey.trim() ? apiKey.trim() : null);
}

export function hasByokKey(ctx: Ctx, profileId: string): boolean {
  return VALID_PROFILE_ID.test(profileId) && hasSecret(ctx, secretKey(profileId));
}

export function getByokPublicConfig(ctx: Ctx) {
  const cfg = loadByokConfig(ctx);
  return {
    activeProfileId: cfg.activeProfileId,
    persistentSecrets: secretsPersistent(),
    profiles: cfg.profiles.map((p) => ({ ...p, hasKey: hasByokKey(ctx, p.id) })),
  };
}

function resolveProfileAndKey(ctx: Ctx, rawCfg?: Record<string, unknown>): { profile: ByokProfile; apiKey: string | null } {
  const stored = loadByokConfig(ctx);
  const reqId = typeof rawCfg?.profileId === "string" ? rawCfg.profileId : stored.activeProfileId;
  let profile = stored.profiles.find((p) => p.id === reqId) ?? stored.profiles[0];
  if (rawCfg?.profile && typeof rawCfg.profile === "object") {
    const custom = sanitizeByokProfile(rawCfg.profile as Partial<ByokProfile>);
    if (custom) profile = custom;
  }
  const overrideModel = typeof rawCfg?.model === "string" && rawCfg.model && rawCfg.model !== "default" ? rawCfg.model : null;
  if (overrideModel) profile = { ...profile, model: overrideModel };
  const apiKey =
    (typeof rawCfg?.apiKey === "string" && rawCfg.apiKey.trim() ? rawCfg.apiKey.trim() : null) ??
    getSecret(ctx, secretKey(profile.id));
  return { profile, apiKey };
}

export async function byokStatus(ctx: Ctx, cfg?: Record<string, unknown>): Promise<AgentStatus> {
  const { profile, apiKey } = resolveProfileAndKey(ctx, cfg);
  if (profile.requiresKey && !apiKey) {
    return {
      installed: true,
      path: profile.baseUrl,
      version: profile.model,
      loggedIn: false,
      plan: profile.name,
      source: "system",
      error: `API key untuk ${profile.name} belum diatur.`,
    };
  }
  return {
    installed: true,
    path: profile.baseUrl,
    version: profile.model,
    loggedIn: true,
    plan: profile.name,
    permissionModes: ["default", "acceptEdits", "plan", "auto"],
    efforts: ["low", "medium", "high"],
    source: "system",
    error: null,
  };
}

export async function listByokModels(ctx: Ctx, rawCfg?: Record<string, unknown>): Promise<{ value: string; displayName: string; description?: string }[]> {
  const { profile, apiKey } = resolveProfileAndKey(ctx, rawCfg);
  const out = new Map<string, { value: string; displayName: string; description?: string }>();
  const add = (id: string, name?: string, desc?: string) => {
    if (id && !out.has(id)) out.set(id, { value: id, displayName: name || id, ...(desc ? { description: desc } : {}) });
  };
  if (profile.model && profile.model !== "default") add(profile.model, profile.model, profile.name);
  for (const m of profile.models ?? []) add(m, m, profile.name);

  try {
    if (profile.provider === "openai") {
      const headers: Record<string, string> = { ...(profile.headers ?? {}) };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const r = await fetch(`${profile.baseUrl}/models`, { headers, signal: AbortSignal.timeout(10_000) });
      if (r.ok) {
        const j = (await r.json()) as { data?: { id?: string }[]; models?: { name?: string; model?: string }[] };
        for (const m of j.data ?? []) if (m.id) add(m.id);
        for (const m of j.models ?? []) if (m.model || m.name) add(m.model || m.name!);
      } else if (/11434/.test(profile.baseUrl)) {
        const rootUrl = profile.baseUrl.replace(/\/v1$/, "");
        const tags = await fetch(`${rootUrl}/api/tags`, { signal: AbortSignal.timeout(8_000) });
        if (tags.ok) {
          const tj = (await tags.json()) as { models?: { name?: string }[] };
          for (const m of tj.models ?? []) if (m.name) add(m.name, m.name, "Ollama");
        }
      }
    } else if (profile.provider === "anthropic" && apiKey) {
      const base = profile.baseUrl.replace(/\/v1$/, "");
      const r = await fetch(`${base}/v1/models`, {
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", ...(profile.headers ?? {}) },
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) {
        const j = (await r.json()) as { data?: { id?: string; display_name?: string }[] };
        for (const m of j.data ?? []) if (m.id) add(m.id, m.display_name || m.id, "Anthropic");
      }
    } else if (profile.provider === "gemini" && apiKey) {
      const r = await fetch(`${profile.baseUrl}/models`, {
        headers: { "x-goog-api-key": apiKey, ...(profile.headers ?? {}) },
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) {
        const j = (await r.json()) as { models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[] };
        for (const m of j.models ?? []) {
          if (m.supportedGenerationMethods && !m.supportedGenerationMethods.includes("generateContent")) continue;
          const id = (m.name ?? "").replace(/^models\//, "");
          if (id) add(id, m.displayName || id, "Gemini");
        }
      }
    }
  } catch {
    /* kembalikan daftar lokal yang tersedia */
  }
  return [...out.values()];
}

export async function testByokConnection(ctx: Ctx, rawCfg?: Record<string, unknown>): Promise<{ ok: boolean; latencyMs: number; model: string; error?: string }> {
  const started = Date.now();
  const { profile, apiKey } = resolveProfileAndKey(ctx, rawCfg);
  if (profile.requiresKey && !apiKey) return { ok: false, latencyMs: 0, model: profile.model, error: "API key belum diatur." };
  try {
    const text = await runCompletionOnce(profile, apiKey, "Reply with OK.", [], { maxTokens: 16 });
    return { ok: true, latencyMs: Date.now() - started, model: profile.model, ...(text ? {} : {}) };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, model: profile.model, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------- Tipe pesan internal & skema alat ----------------

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; media_type: string; data: string };

interface ToolCallItem {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

type CanonicalMsg =
  | { role: "user"; parts: ContentPart[] }
  | { role: "assistant"; text: string; toolCalls: ToolCallItem[] }
  | { role: "tool_result"; toolCallId: string; name: string; content: string; isError: boolean };

interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const READ_ONLY_TOOLS: ToolSchema[] = [
  {
    name: "Read",
    description: "Read a UTF-8 text file from the workspace with optional line offset and limit.",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Path to file (relative to project root or absolute)." },
        offset: { type: "number", description: "1-based start line number." },
        limit: { type: "number", description: "Maximum number of lines to read (default 400)." },
      },
      required: ["file_path"],
    },
  },
  {
    name: "Glob",
    description: "Find files matching a glob pattern (e.g. 'src/**/*.ts') inside the project.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern to match relative file paths." },
        path: { type: "string", description: "Optional directory scope inside project." },
      },
      required: ["pattern"],
    },
  },
  {
    name: "Grep",
    description: "Search file contents in the project using regex or text pattern.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regex or text pattern to search." },
        path: { type: "string", description: "Optional subdirectory or file to search." },
        include: { type: "string", description: "Optional substring or extension filter (e.g. '.ts')." },
        case_sensitive: { type: "boolean", description: "Case-sensitive search (default false)." },
      },
      required: ["pattern"],
    },
  },
];

const WRITE_TOOLS: ToolSchema[] = [
  {
    name: "Write",
    description: "Write or overwrite a file with full content.",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Target file path." },
        content: { type: "string", description: "Full file contents to write." },
      },
      required: ["file_path", "content"],
    },
  },
  {
    name: "Edit",
    description: "Replace an exact string occurrence inside an existing file.",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Target file path." },
        old_string: { type: "string", description: "Exact existing text to replace." },
        new_string: { type: "string", description: "Replacement text." },
        replace_all: { type: "boolean", description: "Replace all occurrences (default false)." },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },
  {
    name: "Bash",
    description: "Execute a shell command in the project working directory.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        description: { type: "string", description: "Short explanation of why the command is run." },
        timeout_ms: { type: "number", description: "Timeout in milliseconds (max 120000)." },
      },
      required: ["command"],
    },
  },
];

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

// ---------------- Sesi & riwayat ----------------

interface ApprovalWaiter {
  resolve: (r: { allowed: boolean; reason?: string }) => void;
}

interface ByokSession {
  id: string;
  cwd: string;
  mode: string;
  profile: ByokProfile;
  messages: CanonicalMsg[];
  alwaysAllowed: Set<string>;
  approvals: Map<string, ApprovalWaiter>;
  abort: AbortController | null;
  activeChild: { pid?: number; kill: (sig?: NodeJS.Signals) => boolean } | null;
  running: boolean;
  seq: number;
}

const sessions = new Map<string, ByokSession>();
const warmSeq = new Map<string, number>();
const emitLine = (ctx: Ctx, key: string, obj: unknown) => ctx.emit("agent-event", { run_id: key, line: JSON.stringify(obj) });

function byokSessionDir(ctx: Ctx, cwd: string) {
  return path.join(ctx.userData, "byok-sessions", hash(path.resolve(cwd || os.homedir())));
}

function appendHistoryLines(ctx: Ctx, cwd: string, sessionId: string, lines: unknown[]) {
  try {
    const dir = byokSessionDir(ctx, cwd);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${sessionId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  } catch {
    /* penyimpanan riwayat opsional */
  }
}

export function byokSessions(ctx: Ctx, cwd: string) {
  const dir = byokSessionDir(ctx, cwd);
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const out: { id: string; title: string; time_ms: number; messages: number }[] = [];
  for (const f of files) {
    const id = f.slice(0, -6);
    if (!VALID_KEY.test(id)) continue;
    const full = path.join(dir, f);
    try {
      const st = fs.statSync(full);
      const raw = fs.readFileSync(full, "utf8");
      let title = "";
      let messages = 0;
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        const d = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
        if (d.type === "user" || d.type === "assistant") messages++;
        if (!title && d.type === "user") {
          const c = d.message?.content;
          const t = typeof c === "string" ? c : Array.isArray(c) ? (c.find((x: { type?: string }) => x?.type === "text")?.text ?? "") : "";
          const marker = String(t).lastIndexOf("### Permintaan\n");
          const clean = marker >= 0 ? String(t).slice(marker + 15) : String(t);
          title = clean.replace(/\s+/g, " ").trim().slice(0, 120);
        }
      }
      if (messages) out.push({ id, title: title || "Percakapan tanpa judul", time_ms: st.mtimeMs, messages });
    } catch {
      /* lewati */
    }
  }
  return out.sort((a, b) => b.time_ms - a.time_ms).slice(0, 100);
}

export function byokSessionLoad(ctx: Ctx, cwd: string, id: string): string[] {
  if (!VALID_KEY.test(id)) throw new Error("Sesi tidak valid.");
  const full = path.join(byokSessionDir(ctx, cwd), `${id}.jsonl`);
  if (!fs.existsSync(full)) throw new Error("Sesi tidak ditemukan.");
  const out: string[] = [];
  for (const l of fs.readFileSync(full, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      const d = JSON.parse(l) as { type?: string; message?: unknown };
      if (d.type === "user" || d.type === "assistant") out.push(JSON.stringify(d));
    } catch {
      /* lewati */
    }
  }
  return out.slice(-600);
}

function loadCanonicalFromHistory(ctx: Ctx, cwd: string, id: string): CanonicalMsg[] {
  const msgs: CanonicalMsg[] = [];
  for (const line of byokSessionLoad(ctx, cwd, id)) {
    try {
      const ev = JSON.parse(line) as { type: string; message?: { content?: unknown } };
      if (ev.type === "user") {
        const c = ev.message?.content;
        if (typeof c === "string") msgs.push({ role: "user", parts: [{ type: "text", text: c }] });
        else if (Array.isArray(c)) {
          const texts = c.filter((x: { type?: string; text?: string }) => x?.type === "text" && x.text).map((x: { text: string }) => ({ type: "text" as const, text: x.text }));
          if (texts.length) msgs.push({ role: "user", parts: texts });
        }
      } else if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
        const text = ev.message.content.filter((x: { type?: string }) => x?.type === "text").map((x: { text?: string }) => x.text ?? "").join("");
        if (text) msgs.push({ role: "assistant", text, toolCalls: [] });
      }
    } catch {
      /* abaikan */
    }
  }
  return msgs;
}

// ---------------- Eksekusi alat & izin ----------------

function globPatternToRegExp(pattern: string): RegExp {
  const norm = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let rx = "^";
  for (let i = 0; i < norm.length; i++) {
    const c = norm[i];
    if (c === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          rx += "(?:.*/)?";
          i += 2;
        } else {
          rx += ".*";
          i++;
        }
      } else {
        rx += "[^/]*";
      }
    } else if (c === "?") {
      rx += "[^/]";
    } else if ("^$.|+()[]{}\\".includes(c)) {
      rx += "\\" + c;
    } else {
      rx += c;
    }
  }
  rx += "$";
  return new RegExp(rx, process.platform === "win32" ? "i" : "");
}

function resolveToolPath(cwd: string, rawPath: unknown): string {
  if (typeof rawPath !== "string" || !rawPath.trim()) throw new Error("Path berkas tidak valid.");
  return path.resolve(cwd, rawPath.trim());
}

async function requestPermission(
  ctx: Ctx,
  key: string,
  s: ByokSession,
  toolName: string,
  toolUseId: string,
  input: Record<string, unknown>,
  alwaysKey: string
): Promise<{ allowed: boolean; reason?: string }> {
  if (s.alwaysAllowed.has(alwaysKey)) return { allowed: true };
  const reqId = `byok-${++s.seq}`;
  emitLine(ctx, key, {
    type: "control_request",
    request_id: reqId,
    request: {
      subtype: "can_use_tool",
      tool_name: toolName,
      tool_use_id: toolUseId,
      input,
      permission_suggestions: [{ type: "byok", scope: "session", key: alwaysKey }],
    },
  });
  return new Promise((resolve) => {
    const onAbort = () => {
      s.approvals.delete(reqId);
      resolve({ allowed: false, reason: "Dibatalkan." });
    };
    s.abort?.signal.addEventListener("abort", onAbort, { once: true });
    s.approvals.set(reqId, {
      resolve: (r) => {
        s.abort?.signal.removeEventListener("abort", onAbort);
        resolve(r);
      },
    });
  });
}

function realAncestor(p: string): string {
  let cur = path.resolve(p);
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  try {
    return fs.realpathSync(cur);
  } catch {
    return cur;
  }
}

function isInsideWorkspace(cwd: string, targetPath: string): boolean {
  if (!isWithin(cwd, targetPath, true)) return false;
  try {
    const realRoot = fs.realpathSync(cwd);
    const realTarget = realAncestor(targetPath);
    return isWithin(realRoot, realTarget, true);
  } catch {
    return false;
  }
}

function checkPermissionPolicy(
  mode: string,
  toolName: string,
  cwd: string,
  targetPath: string | null,
  command?: string
): "allow" | "ask" | "deny" {
  if (mode === "bypassPermissions") return "allow";
  const inside = targetPath ? isInsideWorkspace(cwd, targetPath) : true;
  if (mode === "plan") {
    if ((toolName === "Read" || toolName === "Glob" || toolName === "Grep") && inside) return "allow";
    return "deny";
  }
  if (!inside) return "ask";
  if (toolName === "Read" || toolName === "Glob" || toolName === "Grep") return "allow";
  if (mode === "acceptEdits" && (toolName === "Write" || toolName === "Edit")) return "allow";
  if (mode === "auto") {
    if (toolName === "Bash") return command && DANGEROUS_CMD_RE.test(command) ? "ask" : "allow";
    return "allow";
  }
  return "ask";
}

function runShellCommand(s: ByokSession, command: string, timeoutMs: number): Promise<{ output: string; isError: boolean }> {
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const sp = isWin ? { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", command], verbatim: false } : spawnable(posixShell(), ["-c", command]);
    let child;
    try {
      child = spawn(sp.cmd, sp.args, { cwd: s.cwd, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
    } catch (e) {
      return resolve({ output: e instanceof Error ? e.message : String(e), isError: true });
    }
    s.activeChild = child;
    const chunks: Buffer[] = [];
    let total = 0;
    const push = (b: Buffer) => {
      if (total < MAX_TOOL_OUT) chunks.push(b);
      total += b.length;
    };
    child.stdout?.on("data", push);
    child.stderr?.on("data", push);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, "SIGKILL");
    }, Math.min(120_000, Math.max(1000, timeoutMs)));
    const onAbort = () => killTree(child, "SIGKILL");
    s.abort?.signal.addEventListener("abort", onAbort, { once: true });
    child.on("close", (code) => {
      clearTimeout(timer);
      s.abort?.signal.removeEventListener("abort", onAbort);
      if (s.activeChild === child) s.activeChild = null;
      let text = Buffer.concat(chunks).toString("utf8").slice(0, MAX_TOOL_OUT);
      if (timedOut) text = `${text}\n[Command timed out]`.trim();
      else if (code !== 0 && !text) text = `Exit code ${code}`;
      resolve({ output: text || "(no output)", isError: timedOut || code !== 0 });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      s.abort?.signal.removeEventListener("abort", onAbort);
      if (s.activeChild === child) s.activeChild = null;
      resolve({ output: e.message, isError: true });
    });
  });
}

async function executeToolCall(
  ctx: Ctx,
  key: string,
  s: ByokSession,
  tc: ToolCallItem,
  mcpMap: Map<string, DiscoveredMcpTool>
): Promise<{ content: string; isError: boolean }> {
  const mcpTarget = mcpMap.get(tc.name);
  const displayName = mcpTarget ? "MCP" : tc.name;
  let cardInput: Record<string, unknown> = tc.input;
  let targetPath: string | null = null;
  let alwaysKey = tc.name;

  try {
    if (tc.name === "Read" || tc.name === "Write" || tc.name === "Edit") {
      targetPath = resolveToolPath(s.cwd, tc.input.file_path);
      cardInput = { ...tc.input, file_path: targetPath };
    } else if ((tc.name === "Glob" || tc.name === "Grep") && typeof tc.input.path === "string" && tc.input.path.trim()) {
      targetPath = resolveToolPath(s.cwd, tc.input.path);
    } else if (mcpTarget) {
      cardInput = { server: mcpTarget.serverName, tool: mcpTarget.tool.name, arguments: tc.input };
      alwaysKey = `mcp:${mcpTarget.serverId}`;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    emitLine(ctx, key, { type: "assistant", message: { id: `t-${tc.id}`, content: [{ type: "tool_use", id: tc.id, name: displayName, input: cardInput }] } });
    emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: tc.id, content: msg, is_error: true }] } });
    return { content: msg, isError: true };
  }

  // Emit tool_use SEBELUM eksekusi & izin agar checkpoints.ts menyalin isi berkas asli terlebih dahulu.
  emitLine(ctx, key, {
    type: "assistant",
    message: { id: `t-${tc.id}`, content: [{ type: "tool_use", id: tc.id, name: displayName, input: cardInput }] },
  });

  const policy = checkPermissionPolicy(s.mode, tc.name, s.cwd, targetPath, typeof tc.input.command === "string" ? tc.input.command : undefined);
  if (policy === "deny") {
    const msg = "Mode Rencana aktif: perubahan berkas dan perintah shell tidak diizinkan.";
    emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: tc.id, content: msg, is_error: true }] } });
    return { content: msg, isError: true };
  }
  if (policy === "ask") {
    const ans = await requestPermission(ctx, key, s, displayName, tc.id, cardInput, alwaysKey);
    if (!ans.allowed) {
      const msg = ans.reason ? `Ditolak oleh pengguna: ${ans.reason}` : "Ditolak oleh pengguna.";
      emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: tc.id, content: msg, is_error: true }] } });
      return { content: msg, isError: true };
    }
  }

  let content: string;
  let isError = false;
  try {
    if (tc.name === "Read") {
      const abs = targetPath!;
      const st = await fsp.stat(abs);
      if (st.isDirectory()) throw new Error("Itu folder, bukan berkas.");
      if (st.size > MAX_READ_BYTES) throw new Error(`Berkas terlalu besar (${st.size} byte).`);
      const buf = await fsp.readFile(abs);
      if (buf.subarray(0, 4096).includes(0)) throw new Error("Berkas biner tidak bisa dibaca sebagai teks.");
      const lines = buf.toString("utf8").split("\n");
      const offset = Math.max(1, Number(tc.input.offset) || 1);
      const limit = Math.min(1000, Math.max(1, Number(tc.input.limit) || 400));
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      content = slice.map((l, i) => `${offset + i}\t${l}`).join("\n");
      if (offset - 1 + limit < lines.length) content += `\n…(${lines.length - (offset - 1 + limit)} baris lagi)`;
    } else if (tc.name === "Write") {
      const abs = targetPath!;
      await writeText(ctx, abs, String(tc.input.content ?? ""));
      content = `Berhasil menulis ${path.relative(s.cwd, abs) || abs}.`;
    } else if (tc.name === "Edit") {
      const abs = targetPath!;
      const oldStr = String(tc.input.old_string ?? "");
      const newStr = String(tc.input.new_string ?? "");
      const replaceAll = tc.input.replace_all === true;
      const cur = await fsp.readFile(abs, "utf8");
      if (!oldStr) throw new Error("old_string tidak boleh kosong.");
      const first = cur.indexOf(oldStr);
      if (first < 0) throw new Error("old_string tidak ditemukan di berkas.");
      if (!replaceAll && cur.indexOf(oldStr, first + oldStr.length) >= 0) {
        throw new Error("old_string muncul lebih dari sekali; beri konteks lebih panjang atau set replace_all: true.");
      }
      const next = replaceAll ? cur.split(oldStr).join(newStr) : cur.slice(0, first) + newStr + cur.slice(first + oldStr.length);
      await writeText(ctx, abs, next);
      content = `Berhasil mengedit ${path.relative(s.cwd, abs) || abs}.`;
    } else if (tc.name === "Bash") {
      const cmd = String(tc.input.command ?? "").trim();
      if (!cmd) throw new Error("Perintah kosong.");
      const res = await runShellCommand(s, cmd, Number(tc.input.timeout_ms) || 30_000);
      content = res.output;
      isError = res.isError;
    } else if (tc.name === "Glob") {
      const pattern = String(tc.input.pattern ?? "").trim();
      if (!pattern) throw new Error("Pola glob kosong.");
      const base = targetPath ?? s.cwd;
      const all = await walkFiles(base);
      const rx = globPatternToRegExp(pattern);
      const hits = all
        .map((p) => path.relative(base, p).split(path.sep).join("/"))
        .filter((r) => rx.test(r))
        .slice(0, 200);
      content = hits.length ? hits.join("\n") : "(tidak ada berkas yang cocok)";
    } else if (tc.name === "Grep") {
      const pat = String(tc.input.pattern ?? "");
      if (!pat) throw new Error("Pola grep kosong.");
      const flags = tc.input.case_sensitive ? "" : "i";
      let rx: RegExp;
      try {
        rx = new RegExp(pat, flags);
      } catch {
        rx = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
      }
      const base = targetPath ?? s.cwd;
      const inc = typeof tc.input.include === "string" ? tc.input.include.toLowerCase() : "";
      const candidates = fs.existsSync(base) && fs.statSync(base).isFile() ? [base] : await walkFiles(base);
      const out: string[] = [];
      for (const p of candidates) {
        if (out.length >= 150) break;
        const rel = path.relative(s.cwd, p).split(path.sep).join("/");
        if (inc && !rel.toLowerCase().includes(inc)) continue;
        try {
          const st = await fsp.stat(p);
          if (st.size > MAX_READ_BYTES) continue;
          const buf = await fsp.readFile(p);
          if (buf.subarray(0, 4096).includes(0)) continue;
          const lines = buf.toString("utf8").split("\n");
          for (let i = 0; i < lines.length && out.length < 150; i++) {
            if (rx.test(lines[i])) out.push(`${rel}:${i + 1}: ${lines[i].slice(0, 240)}`);
          }
        } catch {
          /* lewati berkas tak terbaca */
        }
      }
      content = out.length ? out.join("\n") : "(tidak ada kecocokan)";
    } else if (mcpTarget) {
      const r = await callMcpTool(ctx, mcpTarget.serverId, mcpTarget.tool.name, tc.input, s.cwd);
      isError = !!r.isError;
      content = r.content.map((c) => c.text ?? JSON.stringify(c)).join("\n") || "(kosong)";
    } else {
      throw new Error(`Alat tidak dikenal: ${tc.name}`);
    }
  } catch (e) {
    isError = true;
    content = e instanceof Error ? e.message : String(e);
  }

  const trimmed = content.slice(0, MAX_TOOL_OUT);
  emitLine(ctx, key, {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: tc.id, content: trimmed, is_error: isError }] },
  });
  return { content: trimmed, isError };
}

// ---------------- Adaptor Provider LLM (Streaming SSE + JSON fallback) ----------------

interface ModelTurnOut {
  text: string;
  toolCalls: ToolCallItem[];
  inputTokens?: number;
}

async function* iterateSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      yield line;
    }
  }
  if (buf.trim()) yield buf.replace(/\r$/, "");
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
  onDelta: (t: string) => void,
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

  const body: Record<string, unknown> = {
    model: profile.model,
    messages: apiMsgs,
    stream: true,
    ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
    ...(opts?.maxTokens || profile.maxTokens ? { max_tokens: opts?.maxTokens ?? profile.maxTokens } : {}),
    ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
  };

  const res = await fetch(`${profile.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.body || !ct.includes("text/event-stream")) {
    const j = (await res.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
      usage?: { prompt_tokens?: number };
    };
    const msg = j.choices?.[0]?.message;
    const text = msg?.content ?? "";
    if (text) onDelta(text);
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
  for await (const line of iterateSseLines(res.body)) {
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
      onDelta(delta.content);
    }
    for (const tc of delta.tool_calls ?? []) {
      const idx = tc.index ?? 0;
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
  onDelta: (t: string) => void,
  opts?: { maxTokens?: number }
): Promise<ModelTurnOut> {
  if (!apiKey) throw new Error("API key Anthropic belum diatur.");
  const apiMsgs: { role: "user" | "assistant"; content: unknown[] }[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      apiMsgs.push({
        role: "user",
        content: m.parts.map((p) =>
          p.type === "text" ? { type: "text", text: p.text } : { type: "image", source: { type: "base64", media_type: p.media_type, data: p.data } }
        ),
      });
    } else if (m.role === "assistant") {
      const blocks: unknown[] = [];
      if (m.text) blocks.push({ type: "text", text: m.text });
      for (const tc of m.toolCalls) blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input });
      if (blocks.length) apiMsgs.push({ role: "assistant", content: blocks });
    } else if (m.role === "tool_result") {
      const part = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) };
      const prev = apiMsgs[apiMsgs.length - 1];
      if (prev?.role === "user") prev.content.push(part);
      else apiMsgs.push({ role: "user", content: [part] });
    }
  }

  const base = profile.baseUrl.replace(/\/v1$/, "");
  const res = await fetch(`${base}/v1/messages`, {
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
      ...(systemPrompt ? { system: systemPrompt } : {}),
      ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
      messages: apiMsgs,
      stream: true,
      ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.body || !ct.includes("text/event-stream")) {
    const j = (await res.json()) as {
      content?: { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }[];
      usage?: { input_tokens?: number };
    };
    let text = "";
    const toolCalls: ToolCallItem[] = [];
    for (const b of j.content ?? []) {
      if (b.type === "text" && b.text) {
        text += b.text;
        onDelta(b.text);
      } else if (b.type === "tool_use" && b.name) {
        toolCalls.push({ id: b.id || `toolu-${Date.now()}`, name: b.name, input: b.input ?? {} });
      }
    }
    return { text, toolCalls, inputTokens: j.usage?.input_tokens };
  }

  let text = "";
  let inputTokens: number | undefined;
  const blocks = new Map<number, { type: string; id?: string; name?: string; buf: string }>();
  for await (const line of iterateSseLines(res.body)) {
    if (!line.startsWith("data:")) continue;
    let ev: {
      type?: string;
      index?: number;
      message?: { usage?: { input_tokens?: number } };
      content_block?: { type: string; id?: string; name?: string };
      delta?: { type?: string; text?: string; partial_json?: string };
    };
    try {
      ev = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    if (ev.type === "message_start" && ev.message?.usage?.input_tokens) inputTokens = ev.message.usage.input_tokens;
    else if (ev.type === "content_block_start" && ev.index !== undefined && ev.content_block) {
      blocks.set(ev.index, { type: ev.content_block.type, id: ev.content_block.id, name: ev.content_block.name, buf: "" });
    } else if (ev.type === "content_block_delta" && ev.index !== undefined && ev.delta) {
      if (ev.delta.type === "text_delta" && ev.delta.text) {
        text += ev.delta.text;
        onDelta(ev.delta.text);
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
  return { text, toolCalls, inputTokens };
}

async function callGeminiTurn(
  profile: ByokProfile,
  apiKey: string | null,
  systemPrompt: string,
  messages: CanonicalMsg[],
  tools: ToolSchema[],
  signal: AbortSignal,
  onDelta: (t: string) => void,
  opts?: { maxTokens?: number }
): Promise<ModelTurnOut> {
  if (!apiKey) throw new Error("API key Gemini belum diatur.");
  const contents: { role: "user" | "model"; parts: unknown[] }[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      contents.push({
        role: "user",
        parts: m.parts.map((p) => (p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.media_type, data: p.data } })),
      });
    } else if (m.role === "assistant") {
      const parts: unknown[] = [];
      if (m.text) parts.push({ text: m.text });
      for (const tc of m.toolCalls) parts.push({ functionCall: { name: tc.name, args: tc.input } });
      if (parts.length) contents.push({ role: "model", parts });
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
  const res = await fetch(url, {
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
  let inputTokens: number | undefined;
  const toolCalls: ToolCallItem[] = [];
  let tcSeq = 0;

  const consumeCandidate = (j: {
    candidates?: { content?: { parts?: { text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }[] } }[];
    usageMetadata?: { promptTokenCount?: number };
  }) => {
    if (j.usageMetadata?.promptTokenCount) inputTokens = j.usageMetadata.promptTokenCount;
    for (const part of j.candidates?.[0]?.content?.parts ?? []) {
      if (typeof part.text === "string" && part.text) {
        text += part.text;
        onDelta(part.text);
      } else if (part.functionCall?.name) {
        toolCalls.push({
          id: `gem-${Date.now()}-${++tcSeq}`,
          name: part.functionCall.name,
          input: part.functionCall.args ?? {},
        });
      }
    }
  };

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.body || !ct.includes("text/event-stream")) {
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [raw];
    for (const item of list) consumeCandidate(item);
    return { text, toolCalls, inputTokens };
  }

  for await (const line of iterateSseLines(res.body)) {
    if (!line.startsWith("data:")) continue;
    try {
      consumeCandidate(JSON.parse(line.slice(5).trim()));
    } catch {
      /* lewati */
    }
  }
  return { text, toolCalls, inputTokens };
}

async function callProviderTurn(
  profile: ByokProfile,
  apiKey: string | null,
  systemPrompt: string,
  messages: CanonicalMsg[],
  tools: ToolSchema[],
  signal: AbortSignal,
  onDelta: (t: string) => void,
  opts?: { maxTokens?: number }
): Promise<ModelTurnOut> {
  if (profile.provider === "anthropic") return callAnthropicTurn(profile, apiKey, systemPrompt, messages, tools, signal, onDelta, opts);
  if (profile.provider === "gemini") return callGeminiTurn(profile, apiKey, systemPrompt, messages, tools, signal, onDelta, opts);
  return callOpenAiTurn(profile, apiKey, systemPrompt, messages, tools, signal, onDelta, opts);
}

// ---------------- Session Send / Control / Warm / Once ----------------

function parseUserParts(content: unknown): ContentPart[] {
  const blocks = (Array.isArray(content) ? content : [{ type: "text", text: String(content) }]) as {
    type?: string;
    text?: string;
    source?: { media_type?: string; data?: string };
  }[];
  const out: ContentPart[] = [];
  for (const b of blocks) {
    if (b?.type === "text" && typeof b.text === "string") out.push({ type: "text", text: b.text });
    else if (b?.type === "image" && b.source?.media_type && typeof b.source.data === "string") {
      out.push({ type: "image", media_type: b.source.media_type, data: b.source.data });
    }
  }
  if (!out.length) throw new Error("Pesan kosong.");
  return out;
}

export async function byokWarm(ctx: Ctx, key: string, rawCfg: Record<string, unknown> = {}) {
  const token = (warmSeq.get(key) ?? 0) + 1;
  warmSeq.set(key, token);
  const { profile } = resolveProfileAndKey(ctx, rawCfg);
  const localModels = [profile.model, ...(profile.models ?? [])]
    .filter((v, i, a) => v && v !== "default" && a.indexOf(v) === i)
    .map((v) => ({ value: v, displayName: v, description: profile.name }));
  const emitModels = (models: { value: string; displayName: string; description?: string }[]) =>
    emitLine(ctx, key, {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: `init-${key}`,
        response: {
          models,
          modes: [
            { id: "default", label: "Tanya dulu", hint: "Agen meminta izin sebelum mengedit berkas atau menjalankan perintah." },
            { id: "acceptEdits", label: "Edit otomatis", hint: "Edit berkas langsung diterapkan; perintah shell tetap ditanyakan." },
            { id: "plan", label: "Rencana", hint: "Hanya membaca dan menyusun rencana, tanpa mengubah apa pun." },
            { id: "auto", label: "Otomatis", hint: "Edit dan perintah workspace aman berjalan otomatis." },
          ],
          commands: [],
        },
      },
    });
  emitModels(localModels);
  emitLine(ctx, key, { type: "system", subtype: "init", session_id: sessions.get(key)?.id ?? key, model: profile.model });
  void listByokModels(ctx, rawCfg)
    .then((models) => {
      if (models.length && warmSeq.get(key) === token) emitModels(models);
    })
    .catch(() => {});
}

export async function byokSend(ctx: Ctx, key: string, raw: Record<string, unknown>, content: unknown) {
  if (!VALID_KEY.test(key)) throw new Error("Sesi tidak valid.");
  const parts = parseUserParts(content);
  const { profile, apiKey } = resolveProfileAndKey(ctx, raw);
  if (profile.requiresKey && !apiKey) throw new Error(`API key untuk ${profile.name} belum diatur.`);

  const cwd = typeof raw.cwd === "string" && raw.cwd && fs.existsSync(raw.cwd) ? path.resolve(raw.cwd) : os.homedir();
  const mode = typeof raw.mode === "string" ? raw.mode : "default";
  const resume = typeof raw.resume === "string" && VALID_KEY.test(raw.resume) ? raw.resume : null;

  let s = sessions.get(key);
  if (s && s.cwd !== cwd) {
    byokClose(key);
    s = undefined;
  }
  if (!s) {
    const sid = resume ?? `byok-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    let restoredMsgs: CanonicalMsg[] = [];
    if (resume) {
      try {
        restoredMsgs = loadCanonicalFromHistory(ctx, cwd, resume);
      } catch {
        restoredMsgs = [];
      }
    }
    s = {
      id: sid,
      cwd,
      mode,
      profile,
      messages: restoredMsgs,
      alwaysAllowed: new Set(),
      approvals: new Map(),
      abort: null,
      activeChild: null,
      running: false,
      seq: 0,
    };
    sessions.set(key, s);
    await byokWarm(ctx, key, raw);
  } else {
    s.profile = profile;
    s.mode = mode;
  }

  if (s.running) throw new Error("Sesi BYOK masih memproses permintaan sebelumnya.");
  s.messages.push({ role: "user", parts });
  appendHistoryLines(ctx, s.cwd, s.id, [{ type: "user", message: { role: "user", content } }]);

  const sess = s;
  sess.running = true;
  sess.abort = new AbortController();
  const started = Date.now();

  void (async () => {
    let steps = 0;
    let failed = false;
    let errText = "";
    try {
      const rulesCtx = readProjectRulesContext(sess.cwd);
      const mcpDiscovery = await listAllMcpTools(ctx, sess.cwd).catch(() => ({ tools: [], errors: [] }));
      const mcpMap = new Map<string, DiscoveredMcpTool>();
      const mcpSchemas: ToolSchema[] = [];
      mcpDiscovery.tools.forEach((entry, i) => {
        const safe = `mcp__${i}_${entry.tool.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40)}`;
        mcpMap.set(safe, entry);
        mcpSchemas.push({
          name: safe,
          description: `[MCP ${entry.serverName}] ${entry.tool.description ?? entry.tool.name}`,
          parameters: entry.tool.inputSchema ?? { type: "object", properties: {} },
        });
      });

      const tools = sess.mode === "plan" ? READ_ONLY_TOOLS : [...READ_ONLY_TOOLS, ...WRITE_TOOLS, ...mcpSchemas];
      const systemPrompt = [
        `You are an AI coding agent working inside Alexel Studio.`,
        `Current workspace directory: ${sess.cwd}`,
        `Use tools directly when inspecting or modifying files. Keep edits minimal and verify when appropriate.`,
        sess.mode === "plan" ? `PLAN MODE IS ACTIVE: Only read files and propose a clear plan. Do NOT attempt edits or shell commands.` : "",
        rulesCtx,
      ]
        .filter(Boolean)
        .join("\n\n");

      while (steps < MAX_TOOL_TURNS) {
        if (sess.abort?.signal.aborted) throw new Error("interrupted");
        steps++;
        const msgId = `byok-${Date.now()}-${++sess.seq}`;
        let startedStream = false;
        const turn = await callProviderTurn(sess.profile, apiKey, systemPrompt, sess.messages, tools, sess.abort!.signal, (delta) => {
          if (!startedStream) {
            startedStream = true;
            emitLine(ctx, key, { type: "stream_event", event: { type: "message_start", message: { id: msgId } } });
          }
          emitLine(ctx, key, { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: delta } } });
        });
        if (turn.inputTokens) {
          emitLine(ctx, key, { type: "stream_event", event: { type: "message_start", message: { id: `u-${msgId}`, usage: { input_tokens: turn.inputTokens } } } });
        }
        if (turn.text) {
          emitLine(ctx, key, { type: "assistant", message: { id: msgId, content: [{ type: "text", text: turn.text }] } });
          appendHistoryLines(ctx, sess.cwd, sess.id, [{ type: "assistant", message: { id: msgId, content: [{ type: "text", text: turn.text }] } }]);
        }
        sess.messages.push({ role: "assistant", text: turn.text, toolCalls: turn.toolCalls });
        if (!turn.toolCalls.length) break;

        for (const tc of turn.toolCalls) {
          if (sess.abort?.signal.aborted) throw new Error("interrupted");
          const res = await executeToolCall(ctx, key, sess, tc, mcpMap);
          sess.messages.push({ role: "tool_result", toolCallId: tc.id, name: tc.name, content: res.content, isError: res.isError });
        }
      }
      if (steps >= MAX_TOOL_TURNS) {
        emitLine(ctx, key, {
          type: "result",
          subtype: "error_max_turns",
          is_error: true,
          result: "Batas langkah alat tercapai.",
          session_id: sess.id,
          duration_ms: Date.now() - started,
          num_turns: steps,
        });
        return;
      }
    } catch (e) {
      failed = true;
      errText = sess.abort?.signal.aborted ? "interrupted" : e instanceof Error ? e.message : String(e);
    } finally {
      sess.running = false;
      sess.abort = null;
      sess.activeChild = null;
    }

    emitLine(ctx, key, {
      type: "result",
      subtype: failed ? "error_during_execution" : "success",
      is_error: failed,
      result: failed ? errText : "",
      session_id: sess.id,
      duration_ms: Date.now() - started,
      num_turns: steps,
      modelUsage: { [sess.profile.model]: { contextWindow: 128_000 } },
    });
  })();
}

export function byokControl(ctx: Ctx, key: string, msg: unknown): boolean {
  const s = sessions.get(key);
  if (!s) return false;
  const m = msg as {
    type?: string;
    request?: { subtype?: string; mode?: string; model?: string };
    response?: { request_id?: string; response?: { behavior?: string; message?: string; updatedPermissions?: unknown[] } };
  };
  if (m?.type === "control_response") {
    const reqId = String(m.response?.request_id ?? "");
    const w = s.approvals.get(reqId);
    if (!w) return false;
    s.approvals.delete(reqId);
    const r = m.response?.response ?? {};
    const allow = r.behavior === "allow";
    if (allow && Array.isArray(r.updatedPermissions)) {
      for (const p of r.updatedPermissions as { key?: string }[]) if (p?.key) s.alwaysAllowed.add(p.key);
    }
    w.resolve({ allowed: allow, reason: r.message });
    return true;
  }
  if (m?.type === "control_request") {
    const sub = m.request?.subtype;
    if (sub === "interrupt") {
      s.abort?.abort();
      if (s.activeChild) killTree(s.activeChild, "SIGKILL");
      for (const [, w] of s.approvals) w.resolve({ allowed: false, reason: "Dibatalkan." });
      s.approvals.clear();
      return true;
    }
    if (sub === "set_model" && m.request?.model) {
      if (m.request.model !== "default") s.profile = { ...s.profile, model: m.request.model };
      else s.profile = resolveProfileAndKey(ctx).profile;
      return true;
    }
    if (sub === "set_permission_mode" && m.request?.mode) {
      s.mode = m.request.mode;
      return true;
    }
  }
  return false;
}

export function byokClose(key: string) {
  warmSeq.delete(key);
  const s = sessions.get(key);
  if (!s) return;
  sessions.delete(key);
  s.abort?.abort();
  if (s.activeChild) killTree(s.activeChild, "SIGKILL");
  for (const [, w] of s.approvals) w.resolve({ allowed: false, reason: "Ditutup." });
  s.approvals.clear();
}

export function killAllByok() {
  for (const key of [...sessions.keys()]) byokClose(key);
}

// ---------------- One-shot (Cmd+K, commit msg, DB/HTTP AI) ----------------

const onceControllers = new Map<string, AbortController>();

async function runCompletionOnce(
  profile: ByokProfile,
  apiKey: string | null,
  prompt: string,
  rulesParts: string[],
  opts?: { maxTokens?: number; signal?: AbortSignal }
): Promise<string> {
  const ctrl = new AbortController();
  const signal = opts?.signal ? AbortSignal.any([ctrl.signal, opts.signal, AbortSignal.timeout(180_000)]) : AbortSignal.any([ctrl.signal, AbortSignal.timeout(180_000)]);
  const sys = rulesParts.filter(Boolean).join("\n\n");
  const out = await callProviderTurn(profile, apiKey, sys, [{ role: "user", parts: [{ type: "text", text: prompt }] }], [], signal, () => {}, { maxTokens: opts?.maxTokens });
  return out.text;
}

export async function byokOnce(ctx: Ctx, runId: string, cwd: string, prompt: string, cfg?: Record<string, unknown>): Promise<string> {
  const { profile, apiKey } = resolveProfileAndKey(ctx, cfg);
  if (profile.requiresKey && !apiKey) throw new Error(`API key untuk ${profile.name} belum diatur.`);
  const ctrl = new AbortController();
  onceControllers.set(runId, ctrl);
  try {
    const rules = cwd && fs.existsSync(cwd) ? readProjectRulesContext(cwd) : "";
    return await runCompletionOnce(profile, apiKey, prompt, rules ? [rules] : [], { signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error("Dibatalkan.", { cause: e });
    throw e;
  } finally {
    onceControllers.delete(runId);
  }
}

export function byokOnceCancel(runId: string): boolean {
  const c = onceControllers.get(runId);
  if (!c) return false;
  c.abort();
  return true;
}
