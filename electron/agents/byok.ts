// Driver agen BYOK & Local LLM (OpenAI-compatible / Ollama / LM Studio / OpenRouter,
// Anthropic Messages API, Google Gemini REST API). Mendukung loop pemanggilan alat penuh
// (Read, Write, Edit, Bash, Glob, Grep, GetDiagnostics, TodoWrite, Task, Browser* + MCP tools)
// dengan event stream-json, Prompt Caching, Context Compaction, & kartu izin yang aman.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeText } from "../fsOps";
import { walkFiles } from "../search";
import { getSecret, hasSecret, secretsPersistent, setSecret } from "../secrets";
import { childEnv, isSensitiveFilePath, isWithin, killTree, posixShell, spawnable, type Ctx } from "../util";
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

export interface WorkspaceDiagnostic {
  file: string;
  line: number;
  col?: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
}

export interface TodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface BrowserCaptureResult {
  url?: string;
  title?: string;
  dataUrl?: string;
  base64?: string;
  mediaType?: string;
  width?: number;
  height?: number;
  error?: string;
}

export interface BrowserTelemetryResult {
  url?: string;
  console?: { level: string; message: string; source?: string; line?: number; time?: number }[];
  network?: { url: string; method?: string; status?: number; error?: string; time?: number }[];
  inspected?: Record<string, unknown> | null;
}

export interface BrowserBridge {
  capture: (opts?: { tabId?: string; fullPage?: boolean; windowId?: number }) => Promise<BrowserCaptureResult>;
  telemetry: (opts?: { tabId?: string; limit?: number; windowId?: number }) => Promise<BrowserTelemetryResult>;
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
const PRUNE_KEEP_RECENT_TURNS = 4;
const PRUNE_MAX_OLD_CHARS = 1600;

export const DANGEROUS_CMD_RE = new RegExp(
  [
    // Privilege escalation, disk/system formatting, power, fork bombs
    String.raw`(?:^|[;&|(\s])(?:sudo|mkfs(?:\.\w+)?|shutdown|reboot|halt|poweroff|diskpart|bcdedit|cipher\s+/w)\b`,
    String.raw`(?:^|[;&|(\s])dd\s+if=`,
    String.raw`:\(\)\s*\{`,
    // Destructive Unix rm targeting root, glob *, home ~, $HOME, ., .. (including quoted/braced targets)
    String.raw`(?:^|[;&|(\s])rm\s+(?:-[a-z]*[rf][a-z]*\s+){1,3}(?:--\s+)?["']?(?:/(?:\s|$|\*|["'])|\*|~(?:/|\s|$|["'])|\$(?:\{)?HOME(?:\})?(?:/|\s|$|["'])|\.\.?(?:/|\s|$|["']))`,
    String.raw`(?:^|[;&|(\s])rm\s+[^\n]*(?:--recursive[^\n]*--force|--force[^\n]*--recursive)[^\n]*["']?(?:/(?:\s|$|\*|["'])|\*|~|\$(?:\{)?HOME(?:\})?|\.\.?(?:/|\s|$|["']))`,
    // Destructive git operations
    String.raw`(?:^|[;&|(\s])git\s+reset\s+--hard\b`,
    String.raw`(?:^|[;&|(\s])git\s+clean\s+(?:[^\n]*-[a-z]*f[a-z]*d|[^\n]*-[a-z]*d[a-z]*f|[^\n]*-f\s+[^\n]*-d|[^\n]*-d\s+[^\n]*-f)`,
    // Remote script piping to shell
    String.raw`(?:^|[;&|(\s])(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k|c)?sh\b`,
    // Windows destructive commands (cmd.exe & PowerShell)
    String.raw`(?:^|[;&|(\s])(?:rmdir|rd)\s+[^\n]*\/s\b`,
    String.raw`(?:^|[;&|(\s])(?:del|erase)\s+(?:[^\n]*\/f[^\n]*\/s|[^\n]*\/s[^\n]*\/f)\b`,
    String.raw`(?:^|[;&|(\s])format(?:\.com)?\s+(?:[a-z]:|\/)|(?:^|[;&|(\s])format-volume\b`,
    String.raw`(?:^|[;&|(\s])(?:remove-item|ri|rm|del)\b(?:[^\n]*-recurse[^\n]*-force|[^\n]*-force[^\n]*-recurse)`,
    String.raw`(?:^|[;&|(\s])reg\s+delete\b`,
  ].join("|"),
  "i"
);

export function isDangerousCommand(command: string): boolean {
  if (!command) return false;
  if (DANGEROUS_CMD_RE.test(command)) return true;
  // Unquote/unescape shell segments so obfuscations like `rm -rf "/"` or `r\m -rf \/` are also caught.
  const segments = splitShellSegmentsForDangerCheck(command);
  for (const seg of segments) {
    if (!seg.length) continue;
    if (DANGEROUS_CMD_RE.test(seg.join(" "))) return true;
    const bin = path.basename(seg[0]).toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, "");
    if (bin === "rm") {
      let hasRec = false;
      let hasForce = false;
      const targets: string[] = [];
      let endOfFlags = false;
      for (const arg of seg.slice(1)) {
        if (!endOfFlags && arg === "--") {
          endOfFlags = true;
          continue;
        }
        if (!endOfFlags && arg.startsWith("--")) {
          if (arg === "--recursive") hasRec = true;
          else if (arg === "--force") hasForce = true;
          continue;
        }
        if (!endOfFlags && arg.startsWith("-") && arg.length > 1) {
          if (/[rR]/.test(arg)) hasRec = true;
          if (/f/.test(arg)) hasForce = true;
          continue;
        }
        targets.push(arg);
      }
      if (hasRec && hasForce && targets.some((t) => /^(?:\/+\*?|\*|~(?:\/.*)?|\$\{?HOME\}?(?:\/.*)?|\.\.?(?:\/.*)?)$/i.test(t))) {
        return true;
      }
    }
  }
  return false;
}

export function isOpenAiReasoningModel(model: string): boolean {
  const m = model.trim().toLowerCase();
  const base = m.includes("/") ? m.slice(m.lastIndexOf("/") + 1) : m;
  return /^(?:o1|o3|o4)(?:$|-)|^gpt-5(?:$|-|\.)/.test(base);
}

const byokConfigPath = (ctx: Ctx) => path.join(ctx.userData, "byok.json");
const secretKey = (profileId: string) => `byok:${profileId}`;
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

// ---------------- Diagnostics & Browser Bridge Stores ----------------

const diagnosticsByRoot = new Map<string, WorkspaceDiagnostic[]>();
let browserBridge: BrowserBridge | null = null;

function normRootKey(root: string): string {
  const resolved = path.resolve(root);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function setWorkspaceDiagnostics(root: string, items: WorkspaceDiagnostic[]): void {
  if (!root) return;
  const key = normRootKey(root);
  diagnosticsByRoot.set(
    key,
    (Array.isArray(items) ? items : []).map((d) => ({
      file: String(d.file ?? ""),
      line: Math.max(1, Number(d.line) || 1),
      ...(typeof d.col === "number" ? { col: Math.max(1, d.col) } : {}),
      severity: d.severity === "error" || d.severity === "warning" || d.severity === "info" || d.severity === "hint" ? d.severity : "error",
      message: String(d.message ?? ""),
      ...(d.source ? { source: String(d.source) } : {}),
    }))
  );
}

export function getWorkspaceDiagnostics(root: string, file?: string): WorkspaceDiagnostic[] {
  if (!root) return [];
  const key = normRootKey(root);
  const all = diagnosticsByRoot.get(key) ?? [];
  if (!file || !file.trim()) return all.slice();
  const absTarget = path.resolve(root, file.trim());
  const relTarget = path.relative(path.resolve(root), absTarget).split(path.sep).join("/");
  const norm = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  const wantAbs = norm(absTarget);
  const wantRel = norm(relTarget);
  return all.filter((d) => {
    const dAbs = norm(path.resolve(root, d.file));
    const dRel = norm(d.file.replace(/\\/g, "/").replace(/^\.\//, ""));
    return dAbs === wantAbs || dRel === wantRel;
  });
}

export function registerBrowserBridge(bridge: BrowserBridge | null): void {
  browserBridge = bridge;
}

// ---------------- Config & Secrets ----------------

const CLOUD_PROFILE_IDS = new Set(["openai", "openrouter", "anthropic", "gemini"]);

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

async function byokFetch(url: string, init: RequestInit = {}): Promise<Response> {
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

export function sanitizeByokProfile(raw: Partial<ByokProfile>): ByokProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && VALID_PROFILE_ID.test(raw.id.trim()) ? raw.id.trim() : "";
  if (!id) return null;
  const provider: ByokProvider = raw.provider === "anthropic" || raw.provider === "gemini" ? raw.provider : "openai";
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim().replace(/\/+$/, "") : "";
  const requiresKey = raw.requiresKey !== false;
  const allowLoopback = !(CLOUD_PROFILE_IDS.has(id) && requiresKey);
  if (!isSafeByokUrl(baseUrl, { allowLoopback })) return null;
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
    requiresKey,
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

function urlTargetOf(raw: string): string {
  try {
    const u = new URL(raw);
    const normPath = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.origin}${normPath}${u.search}`;
  } catch {
    return raw.trim().replace(/\/+$/, "");
  }
}

export function resolveByokProfileAndKey(ctx: Ctx, rawCfg?: Record<string, unknown>): { profile: ByokProfile; apiKey: string | null } {
  const stored = loadByokConfig(ctx);
  const reqId = typeof rawCfg?.profileId === "string" && rawCfg.profileId ? rawCfg.profileId : stored.activeProfileId;
  let profile = stored.profiles.find((p) => p.id === reqId) ?? stored.profiles[0];
  let targetChanged = false;
  if (rawCfg?.profile && typeof rawCfg.profile === "object") {
    const rawProf = rawCfg.profile as Partial<ByokProfile>;
    if (typeof rawProf.baseUrl === "string" && rawProf.baseUrl.trim() && !isSafeByokUrl(rawProf.baseUrl.trim(), { allowLoopback: true })) {
      throw new Error("Base URL profil BYOK diblokir oleh kebijakan keamanan SSRF.");
    }
    const custom = sanitizeByokProfile(rawProf);
    if (custom) {
      const orig = stored.profiles.find((p) => p.id === custom.id);
      if (!orig || urlTargetOf(orig.baseUrl) !== urlTargetOf(custom.baseUrl) || orig.provider !== custom.provider) {
        targetChanged = true;
      }
      if (targetChanged && custom.requiresKey !== false && isLoopbackUrl(custom.baseUrl)) {
        throw new Error("Override Base URL ke loopback hanya diizinkan untuk profil lokal (requiresKey: false).");
      }
      profile = custom;
    }
  }
  const overrideModel = typeof rawCfg?.model === "string" && rawCfg.model && rawCfg.model !== "default" ? rawCfg.model : null;
  if (overrideModel) profile = { ...profile, model: overrideModel };
  const apiKey =
    (typeof rawCfg?.apiKey === "string" && rawCfg.apiKey.trim() ? rawCfg.apiKey.trim() : null) ??
    (targetChanged ? null : getSecret(ctx, secretKey(profile.id)));
  return { profile, apiKey };
}

export async function byokStatus(ctx: Ctx, cfg?: Record<string, unknown>): Promise<AgentStatus> {
  const { profile, apiKey } = resolveByokProfileAndKey(ctx, cfg);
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
    efforts: [],
    source: "system",
    error: null,
  };
}

export async function byokLogout(ctx: Ctx, cfg?: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
  killAllByok();
  const { profile } = resolveByokProfileAndKey(ctx, cfg);
  if (!profile.requiresKey) {
    return { ok: true, message: `Sesi ${profile.name} ditutup (provider lokal tidak memakai API key).` };
  }
  setByokKey(ctx, profile.id, null);
  return { ok: true, message: `API key untuk ${profile.name} telah dihapus.` };
}

const NON_CHAT_OPENAI_MODEL_RE = /^(text-embedding|embedding|whisper|tts-|dall-e|omni-moderation|moderation|babbage|davinci|gpt-image|sora)/i;
const isOpenAiChatModel = (id: string) => {
  const base = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  return !NON_CHAT_OPENAI_MODEL_RE.test(id) && !NON_CHAT_OPENAI_MODEL_RE.test(base);
};

export async function listByokModels(
  ctx: Ctx,
  rawCfg?: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ value: string; displayName: string; description?: string }[]> {
  const { profile, apiKey } = resolveByokProfileAndKey(ctx, rawCfg);
  const out = new Map<string, { value: string; displayName: string; description?: string }>();
  const add = (id: string, name?: string, desc?: string) => {
    if (id && !out.has(id)) out.set(id, { value: id, displayName: name || id, ...(desc ? { description: desc } : {}) });
  };
  if (profile.model && profile.model !== "default") add(profile.model, profile.model, profile.name);
  for (const m of profile.models ?? []) add(m, m, profile.name);

  const mkSig = (ms: number) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

  try {
    if (profile.provider === "openai") {
      const headers: Record<string, string> = { ...(profile.headers ?? {}) };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const r = await byokFetch(`${profile.baseUrl}/models`, { headers, signal: mkSig(10_000) });
      if (r.ok) {
        const j = (await r.json()) as { data?: { id?: string }[]; models?: { name?: string; model?: string }[] };
        for (const m of j.data ?? []) if (m.id && isOpenAiChatModel(m.id)) add(m.id);
        for (const m of j.models ?? []) {
          const mid = m.model || m.name;
          if (mid && isOpenAiChatModel(mid)) add(mid);
        }
      } else if (/11434/.test(profile.baseUrl)) {
        const rootUrl = profile.baseUrl.replace(/\/v1$/, "");
        const tags = await byokFetch(`${rootUrl}/api/tags`, { signal: mkSig(8_000) });
        if (tags.ok) {
          const tj = (await tags.json()) as { models?: { name?: string }[] };
          for (const m of tj.models ?? []) if (m.name) add(m.name, m.name, "Ollama");
        }
      }
    } else if (profile.provider === "anthropic" && apiKey) {
      const base = profile.baseUrl.replace(/\/v1$/, "");
      let afterId: string | undefined;
      for (let page = 0; page < 5; page++) {
        const qs = new URLSearchParams({ limit: "100" });
        if (afterId) qs.set("after_id", afterId);
        const r = await byokFetch(`${base}/v1/models?${qs.toString()}`, {
          headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", ...(profile.headers ?? {}) },
          signal: mkSig(10_000),
        });
        if (!r.ok) break;
        const j = (await r.json()) as { data?: { id?: string; display_name?: string }[]; has_more?: boolean; last_id?: string };
        const items = j.data ?? [];
        for (const m of items) if (m.id) add(m.id, m.display_name || m.id, "Anthropic");
        const nextCursor = j.last_id || items[items.length - 1]?.id;
        if (!j.has_more || !nextCursor || nextCursor === afterId) break;
        afterId = nextCursor;
      }
    } else if (profile.provider === "gemini" && apiKey) {
      let pageToken: string | undefined;
      for (let page = 0; page < 5; page++) {
        const qs = new URLSearchParams({ pageSize: "100" });
        if (pageToken) qs.set("pageToken", pageToken);
        const r = await byokFetch(`${profile.baseUrl}/models?${qs.toString()}`, {
          headers: { "x-goog-api-key": apiKey, ...(profile.headers ?? {}) },
          signal: mkSig(10_000),
        });
        if (!r.ok) break;
        const j = (await r.json()) as { models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[]; nextPageToken?: string };
        for (const m of j.models ?? []) {
          if (m.supportedGenerationMethods && !m.supportedGenerationMethods.includes("generateContent")) continue;
          const id = (m.name ?? "").replace(/^models\//, "");
          if (id) add(id, m.displayName || id, "Gemini");
        }
        if (!j.nextPageToken || j.nextPageToken === pageToken) break;
        pageToken = j.nextPageToken;
      }
    }
  } catch {
    /* kembalikan daftar lokal yang tersedia */
  }
  return [...out.values()];
}

export async function testByokConnection(ctx: Ctx, rawCfg?: Record<string, unknown>): Promise<{ ok: boolean; latencyMs: number; model: string; error?: string }> {
  const started = Date.now();
  const { profile, apiKey } = resolveByokProfileAndKey(ctx, rawCfg);
  if (profile.requiresKey && !apiKey) return { ok: false, latencyMs: 0, model: profile.model, error: "API key belum diatur." };
  try {
    await runCompletionOnce(profile, apiKey, "Reply with OK.", [], { maxTokens: 16 });
    return { ok: true, latencyMs: Date.now() - started, model: profile.model };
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
  thoughtSignature?: string;
}

export type CanonicalMsg =
  | { role: "user"; parts: ContentPart[] }
  | { role: "assistant"; text: string; thinking?: string; thoughtSignature?: string; toolCalls: ToolCallItem[] }
  | { role: "tool_result"; toolCallId: string; name: string; content: string; isError: boolean };

interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const SUBAGENT_READ_ONLY_TOOLS: ToolSchema[] = [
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
  {
    name: "GetDiagnostics",
    description: "Read current LSP and Problems diagnostics for the workspace or a specific file.",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Optional file path to filter diagnostics." },
        severity: { type: "string", enum: ["all", "error", "warning"], description: "Severity filter (default 'all')." },
      },
    },
  },
];

const READ_ONLY_TOOLS: ToolSchema[] = [
  ...SUBAGENT_READ_ONLY_TOOLS,
  {
    name: "TodoWrite",
    description: "Create or update the structured task checklist rendered as a live progress card in the UI.",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "array",
          description: "Ordered list of task items.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Unique short task identifier." },
              content: { type: "string", description: "Clear task description." },
              status: { type: "string", enum: ["pending", "in_progress", "completed"], description: "Current task status." },
            },
            required: ["id", "content", "status"],
          },
        },
      },
      required: ["todos"],
    },
  },
  {
    name: "Task",
    description: "Launch an isolated read-only sub-agent (Read, Glob, Grep, GetDiagnostics) to research code in parallel without cluttering the main conversation context.",
    parameters: {
      type: "object",
      properties: {
        description: { type: "string", description: "Short 3-5 word summary of the sub-agent task." },
        prompt: { type: "string", description: "Detailed read-only research instructions." },
        max_turns: { type: "number", description: "Maximum tool steps for the sub-agent (default 8, max 12)." },
      },
      required: ["prompt"],
    },
  },
];

const BROWSER_TOOLS: ToolSchema[] = [
  {
    name: "BrowserScreenshot",
    description: "Capture a screenshot and metadata of the active embedded Alexel Studio browser tab.",
    parameters: {
      type: "object",
      properties: {
        tab_id: { type: "string", description: "Optional browser tab ID." },
        full_page: { type: "boolean", description: "Capture full page if supported." },
      },
    },
  },
  {
    name: "BrowserLogs",
    description: "Read recent console errors/warnings, failed network requests, and inspected element info from the embedded browser tab.",
    parameters: {
      type: "object",
      properties: {
        tab_id: { type: "string", description: "Optional browser tab ID." },
        limit: { type: "number", description: "Max log entries to return (default 50)." },
      },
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

// ---------------- History Hygiene & Pruning ----------------

/** Ensures every assistant toolCall has a matching tool_result and merges adjacent user turns. */
export function reconcileHistory(messages: CanonicalMsg[]): CanonicalMsg[] {
  const repaired: CanonicalMsg[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "assistant") {
      if (!m.text && !m.toolCalls.length) continue;
      repaired.push(m);
      if (m.toolCalls.length) {
        const seen = new Set<string>();
        let j = i + 1;
        while (j < messages.length && messages[j].role === "tool_result") {
          const tr = messages[j] as Extract<CanonicalMsg, { role: "tool_result" }>;
          seen.add(tr.toolCallId);
          repaired.push(tr);
          j++;
        }
        for (const tc of m.toolCalls) {
          if (!seen.has(tc.id)) {
            repaired.push({
              role: "tool_result",
              toolCallId: tc.id,
              name: tc.name,
              content: "[Cancelled: execution interrupted]",
              isError: true,
            });
          }
        }
        i = j - 1;
      }
    } else if (m.role === "user") {
      const prev = repaired[repaired.length - 1];
      if (prev?.role === "user") {
        repaired[repaired.length - 1] = { role: "user", parts: [...prev.parts, ...m.parts] };
      } else {
        repaired.push(m);
      }
    } else {
      // Orphan tool_result without preceding assistant tool call: drop safely
      const prev = repaired[repaired.length - 1];
      if (prev && (prev.role === "tool_result" || (prev.role === "assistant" && prev.toolCalls.length > 0))) {
        repaired.push(m);
      }
    }
  }
  return repaired;
}

/** Prunes oversized tool outputs older than `keepRecentTurns` assistant turns to save prompt tokens. */
export function pruneOldToolOutputs(
  messages: CanonicalMsg[],
  keepRecentTurns = PRUNE_KEEP_RECENT_TURNS,
  maxOldChars = PRUNE_MAX_OLD_CHARS
): CanonicalMsg[] {
  let assistantTurns = 0;
  const turnIndices = new Set<number>();
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      assistantTurns++;
      if (assistantTurns <= keepRecentTurns) turnIndices.add(i);
    }
  }
  // Find the earliest index considered "recent"
  let recentCutoff = messages.length;
  for (const idx of turnIndices) if (idx < recentCutoff) recentCutoff = idx;

  return messages.map((m, idx) => {
    if (m.role !== "tool_result" || idx >= recentCutoff || m.content.length <= maxOldChars) return m;
    const headLen = Math.min(600, Math.floor(maxOldChars * 0.55));
    const tailLen = Math.min(300, Math.floor(maxOldChars * 0.25));
    const omitted = m.content.length - headLen - tailLen;
    if (omitted <= 64) return m;
    const pruned = `${m.content.slice(0, headLen)}\n... [pruned ${omitted} chars of older ${m.name} output] ...\n${m.content.slice(-tailLen)}`;
    return { ...m, content: pruned };
  });
}

// ---------------- Sesi & riwayat ----------------

interface ApprovalWaiter {
  resolve: (r: { allowed: boolean; reason?: string; updatedInput?: Record<string, unknown> }) => void;
}

interface ByokSession {
  id: string;
  tabKey: string;
  winId: number;
  cwd: string;
  mode: string;
  allowDangerous: boolean;
  profile: ByokProfile;
  messages: CanonicalMsg[];
  todos: TodoItem[];
  alwaysAllowed: Set<string>;
  approvals: Map<string, ApprovalWaiter>;
  abort: AbortController | null;
  activeChild: { pid?: number; kill: (sig?: NodeJS.Signals) => boolean } | null;
  running: boolean;
  closed: boolean;
  seq: number;
}

const sessions = new Map<string, ByokSession>();
const warmSeq = new Map<string, number>();
const sessionKeyOf = (key: string, winId?: number) => `${winId ?? 0}:${key}`;
const emitLine = (ctx: Ctx, key: string, obj: unknown) => ctx.emit("agent-event", { run_id: key, line: JSON.stringify(obj) });

export function getSessionTodos(key: string, winId?: number): TodoItem[] {
  const direct = sessions.get(sessionKeyOf(key, winId));
  const found =
    direct ?? (winId === undefined ? [...sessions.values()].find((s) => s.tabKey === key) : undefined);
  return (found?.todos ?? []).map((t) => ({ ...t }));
}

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
  if (!VALID_KEY.test(id)) throw new Error("Sesi tidak valid.");
  const full = path.join(byokSessionDir(ctx, cwd), `${id}.jsonl`);
  if (!fs.existsSync(full)) throw new Error("Sesi tidak ditemukan.");
  const msgs: CanonicalMsg[] = [];
  for (const line of fs.readFileSync(full, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line) as { type?: string; summary?: unknown; message?: { content?: unknown } };
      if (ev.type === "compact" && typeof ev.summary === "string") {
        msgs.length = 0;
        msgs.push(
          { role: "user", parts: [{ type: "text", text: `[Compacted Session Context]\n${ev.summary}` }] },
          { role: "assistant", text: "Konteks percakapan sebelumnya telah diringkas. Siap melanjutkan.", toolCalls: [] }
        );
      } else if (ev.type === "user") {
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
  return reconcileHistory(msgs);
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

const MCP_MUTATING_RE = /(?:^|[_.\-\s])(write|create|delete|remove|rm|drop|update|edit|patch|put|post|insert|upsert|exec|execute|run|shell|cmd|bash|eval|send|publish|deploy|push|merge|commit|reset|kill|stop|start|restart|modify|set|add|append|truncate|rename|move|chmod|chown|install|uninstall|apply|migrate)(?:$|[_.\-\s])/i;
const MCP_READONLY_RE = /^(?:get|list|read|search|find|query|describe|inspect|show|fetch|check|status|diff|log|logs|count|stat|view|lookup|resolve|health|ping)(?:$|[._-])/i;

export function isMcpToolReadOnly(mcpTarget: DiscoveredMcpTool): boolean {
  const ann = (mcpTarget.tool as { annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }).annotations;
  if (ann?.destructiveHint === true) return false;
  if (ann?.readOnlyHint === false) return false;
  if (ann?.readOnlyHint === true) return true;
  const name = mcpTarget.tool.name ?? "";
  if (MCP_MUTATING_RE.test(name)) return false;
  return MCP_READONLY_RE.test(name);
}

const TWO_TOKEN_RUNNERS = new Set(["npm", "pnpm", "yarn", "git", "cargo", "go", "docker", "kubectl", "dotnet"]);
const NEVER_ALWAYS_ALLOW_BINS = new Set([
  // Shells & command wrappers
  "sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh",
  "pwsh", "powershell", "cmd",
  "command", "nohup", "nice", "time", "timeout", "env", "exec", "eval", "xargs", "sudo", "su", "doas",
  "builtin", "strace", "ltrace", "watch", "setsid", "stdbuf",
  // Scripting & package-exec runtimes
  "node", "bun", "deno", "npx", "tsx", "ts-node", "uvx", "pipx", "pnpx",
  "python", "python3", "perl", "ruby", "php", "lua", "uv", "pip", "pip3",
  // Network / remote / arbitrary file-action utilities
  "curl", "wget", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "socat",
  "awk", "sed", "find",
]);

interface ShellToken {
  raw: string;
  value: string;
  quoted: boolean;
  escaped: boolean;
  hasExpansion: boolean;
}

interface ShellParseResult {
  ok: boolean;
  hasMeta: boolean;
  hasExpansion: boolean;
  tokens: ShellToken[];
}

function splitShellSegmentsForDangerCheck(cmd: string): string[][] {
  const segments: string[][] = [[]];
  let cur = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < cmd.length && (cmd[i + 1] === '"' || cmd[i + 1] === "\\" || cmd[i + 1] === "$" || cmd[i + 1] === "`")) {
        cur += cmd[++i];
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\\" && i + 1 < cmd.length && !/^[A-Za-z]:\\/.test(cmd.slice(Math.max(0, i - 2), i + 2))) {
      cur += cmd[++i];
      inToken = true;
      continue;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "\n" || ch === "\r" || ch === "(" || ch === ")") {
      if (inToken) {
        segments[segments.length - 1].push(cur);
        cur = "";
        inToken = false;
      }
      if (segments[segments.length - 1].length) segments.push([]);
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (inToken) {
        segments[segments.length - 1].push(cur);
        cur = "";
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (inToken) segments[segments.length - 1].push(cur);
  return segments;
}

function tokenizeShellCommand(cmd: string): ShellParseResult {
  const tokens: ShellToken[] = [];
  let hasMeta = false;
  let hasExpansion = false;
  let cur: ShellToken | null = null;
  let quote: "'" | '"' | null = null;
  const ensureCur = () => {
    if (!cur) cur = { raw: "", value: "", quoted: false, escaped: false, hasExpansion: false };
    return cur;
  };
  const flushCur = () => {
    if (cur) {
      tokens.push(cur);
      cur = null;
    }
  };

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === "\0" || ch === "\r" || ch === "\n") {
      hasMeta = true;
      break;
    }
    if (quote === "'") {
      const t = ensureCur();
      t.raw += ch;
      if (ch === "'") quote = null;
      else t.value += ch;
      continue;
    }
    if (quote === '"') {
      const t = ensureCur();
      t.raw += ch;
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "\\" && i + 1 < cmd.length) {
        t.escaped = true;
        const next = cmd[++i];
        t.raw += next;
        t.value += next;
        continue;
      }
      if (ch === "$" || ch === "`") {
        t.hasExpansion = true;
        hasExpansion = true;
        if (ch === "`" || (ch === "$" && cmd[i + 1] === "(")) hasMeta = true;
      }
      t.value += ch;
      continue;
    }

    if (ch === " " || ch === "\t") {
      flushCur();
      continue;
    }
    if (!cur && ch === "#") {
      hasMeta = true;
      break;
    }
    if (ch === ";" || ch === "&" || ch === "|" || ch === "<" || ch === ">" || ch === "`" || ch === "(" || ch === ")" || ch === "{" || ch === "}") {
      hasMeta = true;
      if (ch === "`") hasExpansion = true;
      break;
    }
    if (ch === "'" || ch === '"') {
      const t = ensureCur();
      t.quoted = true;
      t.raw += ch;
      quote = ch;
      continue;
    }
    if (ch === "\\") {
      const t = ensureCur();
      t.raw += ch;
      // Preserve Windows path separators on win32; on POSIX unquoted `\` is an escape.
      if (process.platform !== "win32") {
        t.escaped = true;
        if (i + 1 >= cmd.length) {
          hasMeta = true;
          break;
        }
        const next = cmd[++i];
        t.raw += next;
        t.value += next;
      } else {
        t.value += ch;
      }
      continue;
    }
    const t = ensureCur();
    if (ch === "$") {
      t.hasExpansion = true;
      hasExpansion = true;
      if (cmd[i + 1] === "(") hasMeta = true;
    }
    t.raw += ch;
    t.value += ch;
  }
  flushCur();
  if (quote !== null) hasMeta = true;
  for (const t of tokens) {
    if (/%[A-Za-z_][A-Za-z0-9_]*%|![A-Za-z_][A-Za-z0-9_]*!/.test(t.value)) {
      t.hasExpansion = true;
      hasExpansion = true;
    }
  }
  return { ok: !hasMeta && !hasExpansion, hasMeta, hasExpansion, tokens };
}

function isUnsafeShellPathArg(cwd: string, rawArg: string): boolean {
  const arg = rawArg.trim();
  if (!arg) return false;
  if (arg === "~" || arg.startsWith("~/") || arg.startsWith("~\\") || /^~[^/\\]+/.test(arg)) return true;
  if (arg.startsWith("\\\\") || arg.startsWith("//")) return true;
  const segments = arg.replace(/\\/g, "/").split("/");
  if (segments.includes("..")) return true;
  if (arg.startsWith("/") || /^[A-Za-z]:/.test(arg)) {
    return !isInsideWorkspace(cwd, arg);
  }
  const resolved = path.resolve(cwd, arg);
  if (!isInsideWorkspace(cwd, resolved)) return true;
  if (isSensitiveTarget(resolved)) return true;
  return false;
}

export function computeAlwaysKey(
  toolName: string,
  cwd: string,
  targetPath: string | null,
  command?: string,
  mcpTarget?: DiscoveredMcpTool
): string | null {
  if (targetPath && isSensitiveTarget(targetPath)) return null;
  if (mcpTarget) {
    return `mcp:${mcpTarget.serverId}:${mcpTarget.tool.name}`;
  }
  if (toolName === "Write" || toolName === "Edit") {
    if (!targetPath || !isInsideWorkspace(cwd, targetPath)) return null;
    return `${toolName}:inside`;
  }
  if (toolName === "Bash") {
    const cmd = (command ?? "").trim();
    if (!cmd || isDangerousCommand(cmd)) return null;
    const parsed = tokenizeShellCommand(cmd);
    if (!parsed.ok || !parsed.tokens.length) return null;
    for (const t of parsed.tokens) {
      if (t.quoted || t.hasExpansion || (process.platform !== "win32" && t.escaped)) return null;
    }
    const tok0 = parsed.tokens[0].value;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok0)) return null;
    if ((tok0.includes("/") || tok0.includes("\\") || tok0.startsWith("~")) && isUnsafeShellPathArg(cwd, tok0)) {
      return null;
    }
    for (const tok of parsed.tokens.slice(1)) {
      const v = tok.value;
      if (/^-(?:c|e|exec|-eval|-command|-encodedcommand)$/i.test(v)) return null;
      if (isUnsafeShellPathArg(cwd, v)) return null;
      const eq = v.indexOf("=");
      if (eq >= 0) {
        const rhs = v.slice(eq + 1);
        if (rhs.startsWith("!") || isUnsafeShellPathArg(cwd, rhs)) return null;
      }
      if (/^-[A-Za-z].+/.test(v) && !v.startsWith("--")) {
        const attached = v.slice(2);
        if ((attached.startsWith("/") || attached.startsWith("\\") || attached.startsWith("~") || attached.startsWith(".") || /^[A-Za-z]:/.test(attached)) && isUnsafeShellPathArg(cwd, attached)) {
          return null;
        }
      }
    }
    const base = path.basename(tok0).toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, "");
    if (!base || NEVER_ALWAYS_ALLOW_BINS.has(base) || /^python\d*(?:\.\d+)*$/.test(base)) return null;
    const tok1 = parsed.tokens[1]?.value;
    const prefix = TWO_TOKEN_RUNNERS.has(base) && tok1 && !tok1.startsWith("-") ? `${base} ${tok1}` : base;
    const key = `Bash:${prefix}`;
    return SAFE_ALWAYS_KEY_RE.test(key) ? key : null;
  }
  if (toolName === "Read" || toolName === "Glob" || toolName === "Grep") {
    if (targetPath && isInsideWorkspace(cwd, targetPath)) return `${toolName}:inside`;
    return null;
  }
  return null;
}

const SAFE_ALWAYS_KEY_RE = /^(?:(?:Write|Edit|Read|Glob|Grep):inside|Bash:[A-Za-z0-9._-]+(?:\s+[A-Za-z0-9._:-]+)?|mcp:[A-Za-z0-9._-]+:[A-Za-z0-9._:-]+)$/;

async function requestPermission(
  ctx: Ctx,
  key: string,
  s: ByokSession,
  toolName: string,
  toolUseId: string,
  input: Record<string, unknown>,
  alwaysKey: string | null
): Promise<{ allowed: boolean; reason?: string; updatedInput?: Record<string, unknown> }> {
  if (alwaysKey && s.alwaysAllowed.has(alwaysKey)) return { allowed: true };
  const reqId = `byok-${++s.seq}`;
  emitLine(ctx, key, {
    type: "control_request",
    request_id: reqId,
    request: {
      subtype: "can_use_tool",
      tool_name: toolName,
      tool_use_id: toolUseId,
      input,
      permission_suggestions: alwaysKey ? [{ type: "byok", scope: "session", key: alwaysKey }] : [],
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

function resolvePathThroughSymlinks(p: string, maxHops = 40): string | null {
  let cur = path.resolve(p);
  let hops = 0;
  while (hops <= maxHops) {
    const parts: string[] = [];
    let node = cur;
    while (true) {
      const lst = fs.lstatSync(node, { throwIfNoEntry: false });
      if (lst) {
        if (lst.isSymbolicLink()) {
          try {
            const real = fs.realpathSync(node);
            return parts.length ? path.join(real, ...parts) : real;
          } catch {
            // Broken/dangling symlink: follow readlink target manually instead of falling back to parent!
            if (++hops > maxHops) return null;
            const linkRaw = fs.readlinkSync(node);
            const linkAbs = path.resolve(path.dirname(node), linkRaw);
            cur = parts.length ? path.join(linkAbs, ...parts) : linkAbs;
            break;
          }
        }
        try {
          const real = fs.realpathSync(node);
          return parts.length ? path.join(real, ...parts) : real;
        } catch {
          return parts.length ? path.join(node, ...parts) : node;
        }
      }
      const parent = path.dirname(node);
      if (parent === node) {
        return parts.length ? path.join(node, ...parts) : node;
      }
      parts.unshift(path.basename(node));
      node = parent;
    }
  }
  return null;
}

function isSensitiveTarget(targetPath: string): boolean {
  if (isSensitiveFilePath(targetPath)) return true;
  const resolved = resolvePathThroughSymlinks(targetPath);
  return resolved ? isSensitiveFilePath(resolved) : true;
}

function isInsideWorkspace(cwd: string, targetPath: string): boolean {
  if (!isWithin(cwd, targetPath, true)) return false;
  try {
    const realRoot = fs.realpathSync(cwd);
    const realTarget = resolvePathThroughSymlinks(targetPath);
    if (!realTarget) return false;
    return isWithin(realRoot, realTarget, true);
  } catch {
    return false;
  }
}

const ALWAYS_READ_ONLY_BUILTINS = new Set(["GetDiagnostics", "TodoWrite", "Task", "BrowserScreenshot", "BrowserLogs"]);

export function checkPermissionPolicy(
  mode: string,
  toolName: string,
  cwd: string,
  targetPath: string | null,
  command?: string,
  opts?: { allowDangerous?: boolean; mcpTarget?: DiscoveredMcpTool }
): "allow" | "ask" | "deny" {
  if (mode === "bypassPermissions" && opts?.allowDangerous === true) return "allow";
  const inside = targetPath ? isInsideWorkspace(cwd, targetPath) : true;
  const sensitive = targetPath ? isSensitiveTarget(targetPath) : false;
  if (sensitive) {
    return mode === "plan" ? "deny" : "ask";
  }
  if (ALWAYS_READ_ONLY_BUILTINS.has(toolName) && inside) return "allow";
  if (mode === "plan") {
    if ((toolName === "Read" || toolName === "Glob" || toolName === "Grep" || ALWAYS_READ_ONLY_BUILTINS.has(toolName)) && inside) return "allow";
    return "deny";
  }
  if (!inside) return "ask";
  if (toolName === "Read" || toolName === "Glob" || toolName === "Grep") return "allow";
  if (mode === "acceptEdits" && (toolName === "Write" || toolName === "Edit")) return "allow";
  if (mode === "auto") {
    if (toolName === "Bash") {
      return !command || isDangerousCommand(command) || computeAlwaysKey("Bash", cwd, null, command) === null ? "ask" : "allow";
    }
    if (opts?.mcpTarget) return isMcpToolReadOnly(opts.mcpTarget) ? "allow" : "ask";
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

async function executeReadOnlyTool(cwd: string, name: string, input: Record<string, unknown>, targetPath: string | null): Promise<string> {
  if (name === "Read") {
    const abs = targetPath!;
    const st = await fsp.stat(abs);
    if (st.isDirectory()) throw new Error("Itu folder, bukan berkas.");
    if (st.size > MAX_READ_BYTES) throw new Error(`Berkas terlalu besar (${st.size} byte).`);
    const buf = await fsp.readFile(abs);
    if (buf.subarray(0, 4096).includes(0)) throw new Error("Berkas biner tidak bisa dibaca sebagai teks.");
    const lines = buf.toString("utf8").split("\n");
    const offset = Math.max(1, Number(input.offset) || 1);
    const limit = Math.min(1000, Math.max(1, Number(input.limit) || 400));
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    let content = slice.map((l, i) => `${offset + i}\t${l}`).join("\n");
    if (offset - 1 + limit < lines.length) content += `\n…(${lines.length - (offset - 1 + limit)} baris lagi)`;
    return content;
  }
  if (name === "Glob") {
    const pattern = String(input.pattern ?? "").trim();
    if (!pattern) throw new Error("Pola glob kosong.");
    const base = targetPath ?? cwd;
    const all = await walkFiles(base);
    const rx = globPatternToRegExp(pattern);
    const hits = all
      .filter((p) => !isSensitiveTarget(p))
      .map((p) => path.relative(base, p).split(path.sep).join("/"))
      .filter((r) => rx.test(r))
      .slice(0, 200);
    return hits.length ? hits.join("\n") : "(tidak ada berkas yang cocok)";
  }
  if (name === "Grep") {
    const pat = String(input.pattern ?? "");
    if (!pat) throw new Error("Pola grep kosong.");
    const flags = input.case_sensitive ? "" : "i";
    let rx: RegExp;
    try {
      rx = new RegExp(pat, flags);
    } catch {
      rx = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    }
    const base = targetPath ?? cwd;
    const inc = typeof input.include === "string" ? input.include.toLowerCase() : "";
    const candidates = (fs.existsSync(base) && fs.statSync(base).isFile() ? [base] : await walkFiles(base)).filter(
      (p) => !isSensitiveTarget(p)
    );
    const out: string[] = [];
    for (const p of candidates) {
      if (out.length >= 150) break;
      const rel = path.relative(cwd, p).split(path.sep).join("/");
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
    return out.length ? out.join("\n") : "(tidak ada kecocokan)";
  }
  if (name === "GetDiagnostics") {
    const fileFilter = typeof input.file_path === "string" && input.file_path.trim() ? input.file_path.trim() : undefined;
    const sevFilter = typeof input.severity === "string" ? input.severity.toLowerCase() : "all";
    let list = getWorkspaceDiagnostics(cwd, fileFilter);
    if (sevFilter === "error" || sevFilter === "warning") list = list.filter((d) => d.severity === sevFilter);
    if (!list.length) return "(tidak ada diagnostik / masalah ditemukan)";
    return list
      .slice(0, 120)
      .map((d) => {
        const rel = path.isAbsolute(d.file) ? path.relative(cwd, d.file).split(path.sep).join("/") : d.file;
        const pos = d.col ? `${d.line}:${d.col}` : `${d.line}`;
        return `${rel}:${pos} [${d.severity}]${d.source ? ` (${d.source})` : ""} ${d.message}`;
      })
      .join("\n");
  }
  throw new Error(`Alat baca tidak dikenal: ${name}`);
}

async function runReadOnlySubAgent(
  s: ByokSession,
  apiKey: string | null,
  prompt: string,
  maxTurns: number
): Promise<string> {
  const cap = Math.min(12, Math.max(1, Math.round(maxTurns) || 8));
  const subMessages: CanonicalMsg[] = [{ role: "user", parts: [{ type: "text", text: prompt }] }];
  const systemPrompt = [
    "You are a focused read-only research sub-agent inside Alexel Studio.",
    `Workspace directory: ${s.cwd}`,
    "You ONLY have read-only tools (Read, Glob, Grep, GetDiagnostics). Never claim to modify files.",
    "Investigate concisely and return a clear, structured summary with exact file paths and line numbers.",
  ].join("\n");

  const signal = s.abort?.signal ?? AbortSignal.timeout(90_000);
  let lastText = "";
  for (let step = 0; step < cap; step++) {
    if (signal.aborted) throw new Error("interrupted");
    const turn = await callProviderTurn(
      s.profile,
      apiKey,
      systemPrompt,
      pruneOldToolOutputs(reconcileHistory(subMessages)),
      SUBAGENT_READ_ONLY_TOOLS,
      signal,
      () => {}
    );
    if (turn.text) lastText = turn.text;
    subMessages.push({
      role: "assistant",
      text: turn.text,
      ...(turn.thinking ? { thinking: turn.thinking } : {}),
      ...(turn.thoughtSignature ? { thoughtSignature: turn.thoughtSignature } : {}),
      toolCalls: turn.toolCalls,
    });
    if (!turn.toolCalls.length) return turn.text || "(sub-agent returned empty response)";

    for (const tc of turn.toolCalls) {
      if (signal.aborted) throw new Error("interrupted");
      let out: string;
      let isErr = false;
      try {
        if (!SUBAGENT_READ_ONLY_TOOLS.some((t) => t.name === tc.name)) {
          throw new Error(`Alat '${tc.name}' tidak diizinkan di sub-agen read-only.`);
        }
        let targetPath: string | null = null;
        if (tc.name === "Read") targetPath = resolveToolPath(s.cwd, tc.input.file_path);
        else if ((tc.name === "Glob" || tc.name === "Grep") && typeof tc.input.path === "string" && tc.input.path.trim()) {
          targetPath = resolveToolPath(s.cwd, tc.input.path);
        }
        if (targetPath && (!isInsideWorkspace(s.cwd, targetPath) || isSensitiveTarget(targetPath))) {
          throw new Error("Sub-agen read-only hanya boleh mengakses berkas non-sensitif di dalam workspace.");
        }
        out = (await executeReadOnlyTool(s.cwd, tc.name, tc.input, targetPath)).slice(0, MAX_TOOL_OUT);
      } catch (e) {
        isErr = true;
        out = e instanceof Error ? e.message : String(e);
      }
      subMessages.push({ role: "tool_result", toolCallId: tc.id, name: tc.name, content: out, isError: isErr });
    }
  }
  return lastText || "(sub-agent reached turn limit without final summary)";
}

async function executeToolCall(
  ctx: Ctx,
  key: string,
  s: ByokSession,
  tc: ToolCallItem,
  mcpMap: Map<string, DiscoveredMcpTool>,
  apiKey: string | null
): Promise<{ content: string; isError: boolean }> {
  const mcpTarget = mcpMap.get(tc.name);
  const displayName = mcpTarget ? "MCP" : tc.name;
  let execInput: Record<string, unknown> = { ...tc.input };
  let cardInput: Record<string, unknown> = execInput;
  let targetPath: string | null = null;

  try {
    if (tc.name === "Read" || tc.name === "Write" || tc.name === "Edit") {
      targetPath = resolveToolPath(s.cwd, execInput.file_path);
      const resolved = resolvePathThroughSymlinks(targetPath);
      const pointsOutside = !isInsideWorkspace(s.cwd, targetPath) && isWithin(s.cwd, targetPath, true);
      if (resolved && (pointsOutside || (isSensitiveFilePath(resolved) && !isSensitiveFilePath(targetPath)))) {
        cardInput = { ...execInput, file_path: resolved, symlink_path: targetPath, resolved_path: resolved };
      } else {
        cardInput = { ...execInput, file_path: targetPath };
      }
    } else if ((tc.name === "Glob" || tc.name === "Grep") && typeof execInput.path === "string" && execInput.path.trim()) {
      targetPath = resolveToolPath(s.cwd, execInput.path);
      const resolved = resolvePathThroughSymlinks(targetPath);
      const pointsOutside = !isInsideWorkspace(s.cwd, targetPath) && isWithin(s.cwd, targetPath, true);
      if (resolved && (pointsOutside || (isSensitiveFilePath(resolved) && !isSensitiveFilePath(targetPath)))) {
        cardInput = { ...execInput, path: resolved, symlink_path: targetPath, resolved_path: resolved };
      }
    } else if (tc.name === "GetDiagnostics" && typeof execInput.file_path === "string" && execInput.file_path.trim()) {
      targetPath = resolveToolPath(s.cwd, execInput.file_path);
      const resolved = resolvePathThroughSymlinks(targetPath);
      const pointsOutside = !isInsideWorkspace(s.cwd, targetPath) && isWithin(s.cwd, targetPath, true);
      if (resolved && (pointsOutside || (isSensitiveFilePath(resolved) && !isSensitiveFilePath(targetPath)))) {
        cardInput = { ...execInput, file_path: resolved, symlink_path: targetPath, resolved_path: resolved };
      }
    } else if (tc.name === "TodoWrite") {
      const rawTodos = Array.isArray(execInput.todos) ? execInput.todos : [];
      const normalized: TodoItem[] = rawTodos.map((item: unknown, idx: number) => {
        const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        const st = obj.status === "completed" || obj.status === "in_progress" ? obj.status : "pending";
        return {
          id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `todo-${idx + 1}`,
          content: String(obj.content ?? "").trim(),
          status: st,
        };
      });
      execInput = { todos: normalized };
      cardInput = execInput;
    } else if (mcpTarget) {
      cardInput = { server: mcpTarget.serverName, tool: mcpTarget.tool.name, arguments: execInput };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    emitLine(ctx, key, { type: "assistant", message: { id: `t-${tc.id}`, content: [{ type: "tool_use", id: tc.id, name: displayName, input: cardInput }] } });
    emitLine(ctx, key, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: tc.id, content: msg, is_error: true }] } });
    return { content: msg, isError: true };
  }

  const commandStr = typeof execInput.command === "string" ? execInput.command : undefined;
  const alwaysKey = computeAlwaysKey(tc.name, s.cwd, targetPath, commandStr, mcpTarget);

  // Emit tool_use SEBELUM eksekusi & izin agar checkpoints.ts menyalin isi berkas asli terlebih dahulu.
  emitLine(ctx, key, {
    type: "assistant",
    message: { id: `t-${tc.id}`, content: [{ type: "tool_use", id: tc.id, name: displayName, input: cardInput }] },
  });

  const policy = checkPermissionPolicy(s.mode, tc.name, s.cwd, targetPath, commandStr, {
    allowDangerous: s.allowDangerous,
    mcpTarget,
  });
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
    if (ans.updatedInput && typeof ans.updatedInput === "object") {
      if (mcpTarget && ans.updatedInput.arguments && typeof ans.updatedInput.arguments === "object" && !Array.isArray(ans.updatedInput.arguments)) {
        execInput = { ...(ans.updatedInput.arguments as Record<string, unknown>) };
      } else {
        execInput = { ...execInput, ...ans.updatedInput };
      }
      if ((tc.name === "Read" || tc.name === "Write" || tc.name === "Edit") && typeof execInput.file_path === "string") {
        targetPath = resolveToolPath(s.cwd, execInput.file_path);
      } else if ((tc.name === "Glob" || tc.name === "Grep") && typeof execInput.path === "string" && execInput.path.trim()) {
        targetPath = resolveToolPath(s.cwd, execInput.path);
      }
    }
  }

  let content: string;
  let isError = false;
  try {
    if (tc.name === "Read" || tc.name === "Glob" || tc.name === "Grep" || tc.name === "GetDiagnostics") {
      content = await executeReadOnlyTool(s.cwd, tc.name, execInput, targetPath);
    } else if (tc.name === "TodoWrite") {
      const todos = (execInput.todos as TodoItem[]) ?? [];
      s.todos = todos;
      const done = todos.filter((t) => t.status === "completed").length;
      const active = todos.filter((t) => t.status === "in_progress").length;
      const pending = todos.length - done - active;
      content = `Daftar tugas diperbarui (${todos.length} item: ${done} selesai, ${active} berjalan, ${pending} menunggu).`;
    } else if (tc.name === "Task") {
      const subPrompt = String(execInput.prompt ?? "").trim();
      if (!subPrompt) throw new Error("Prompt sub-agen Task tidak boleh kosong.");
      content = await runReadOnlySubAgent(s, apiKey, subPrompt, Number(execInput.max_turns) || 8);
    } else if (tc.name === "BrowserScreenshot") {
      if (!browserBridge) throw new Error("Browser bridge belum terhubung.");
      const cap = await browserBridge.capture({
        tabId: typeof execInput.tab_id === "string" ? execInput.tab_id : undefined,
        fullPage: execInput.full_page === true,
        windowId: ctx.windowId,
      });
      if (cap.error) throw new Error(cap.error);
      const b64Len = (cap.base64 ?? cap.dataUrl ?? "").length;
      content = JSON.stringify(
        {
          captured: true,
          url: cap.url ?? "",
          title: cap.title ?? "",
          width: cap.width,
          height: cap.height,
          mediaType: cap.mediaType ?? "image/png",
          dataBytes: b64Len,
        },
        null,
        2
      );
    } else if (tc.name === "BrowserLogs") {
      if (!browserBridge) throw new Error("Browser bridge belum terhubung.");
      const tel = await browserBridge.telemetry({
        tabId: typeof execInput.tab_id === "string" ? execInput.tab_id : undefined,
        limit: Math.min(200, Math.max(1, Number(execInput.limit) || 50)),
        windowId: ctx.windowId,
      });
      const sections: string[] = [];
      if (tel.url) sections.push(`URL: ${tel.url}`);
      if (tel.console?.length) {
        sections.push(
          "Console:\n" +
            tel.console
              .map((c) => `[${c.level}] ${c.message}${c.source ? ` (${c.source}${c.line ? `:${c.line}` : ""})` : ""}`)
              .join("\n")
        );
      }
      if (tel.network?.length) {
        sections.push(
          "Network Errors:\n" +
            tel.network
              .map((n) => `${n.method ?? "GET"} ${n.url} -> ${n.status ?? n.error ?? "failed"}`)
              .join("\n")
        );
      }
      if (tel.inspected) {
        sections.push(`Inspected Element:\n${JSON.stringify(tel.inspected, null, 2)}`);
      }
      content = sections.length ? sections.join("\n\n") : "(tidak ada log browser terbaru)";
    } else if (tc.name === "Write") {
      const abs = targetPath!;
      await writeText(ctx, abs, String(execInput.content ?? ""));
      content = `Berhasil menulis ${path.relative(s.cwd, abs) || abs}.`;
    } else if (tc.name === "Edit") {
      const abs = targetPath!;
      const oldStr = String(execInput.old_string ?? "");
      const newStr = String(execInput.new_string ?? "");
      const replaceAll = execInput.replace_all === true;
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
      const cmd = String(execInput.command ?? "").trim();
      if (!cmd) throw new Error("Perintah kosong.");
      const res = await runShellCommand(s, cmd, Number(execInput.timeout_ms) || 30_000);
      content = res.output;
      isError = res.isError;
    } else if (mcpTarget) {
      const r = await callMcpTool(ctx, mcpTarget.serverId, mcpTarget.tool.name, execInput, s.cwd);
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
  thinking?: string;
  thoughtSignature?: string;
  toolCalls: ToolCallItem[];
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

interface TurnCallbacks {
  onDelta: (t: string) => void;
  onThinkingDelta?: (t: string) => void;
  onActivity?: () => void;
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

async function callProviderTurn(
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

// ---------------- Session Send / Compact / Control / Warm / Once ----------------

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

export async function byokWarm(ctx: Ctx, key: string, rawCfg: Record<string, unknown> = {}, signal?: AbortSignal) {
  const sk = sessionKeyOf(key, ctx.windowId);
  const token = (warmSeq.get(sk) ?? 0) + 1;
  warmSeq.set(sk, token);
  const { profile } = resolveByokProfileAndKey(ctx, rawCfg);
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
          commands: [{ name: "compact", description: "Ringkas riwayat percakapan BYOK untuk menghemat konteks." }],
        },
      },
    });
  const force = rawCfg?.force === true;
  if (signal?.aborted) return;
  if (!force) emitModels(localModels);
  emitLine(ctx, key, { type: "system", subtype: "init", session_id: sessions.get(sk)?.id ?? key, model: profile.model });
  const pending = listByokModels(ctx, rawCfg, signal)
    .then((models) => {
      if (!signal?.aborted && warmSeq.get(sk) === token) {
        if (models.length) emitModels(models);
        else if (force) emitModels(localModels);
      }
    })
    .catch(() => {
      if (force && !signal?.aborted && warmSeq.get(sk) === token) emitModels(localModels);
    });
  if (force) await pending;
}

export async function byokCompact(
  ctx: Ctx,
  opts: { key: string; cwd?: string; profileId?: string; model?: string }
): Promise<{ ok: boolean; beforeCount: number; afterCount: number; summary: string }> {
  if (!VALID_KEY.test(opts.key)) throw new Error("Sesi tidak valid.");
  const sk = sessionKeyOf(opts.key, ctx.windowId);
  const s = sessions.get(sk);
  if (!s) {
    return { ok: false, beforeCount: 0, afterCount: 0, summary: "Belum ada sesi BYOK aktif untuk diringkas." };
  }
  if (s.running) throw new Error("Tunggu giliran BYOK selesai sebelum meringkas konteks.");
  const beforeCount = s.messages.length;
  if (beforeCount < 2) {
    return { ok: true, beforeCount, afterCount: beforeCount, summary: "Riwayat masih ringkas." };
  }

  const { profile, apiKey } = resolveByokProfileAndKey(ctx, {
    ...(opts.profileId ? { profileId: opts.profileId } : { profile: s.profile }),
    ...(opts.model ? { model: opts.model } : {}),
  });
  if (profile.requiresKey && !apiKey) throw new Error(`API key untuk ${profile.name} belum diatur.`);

  const cleanHistory = reconcileHistory(s.messages);
  const transcript = cleanHistory
    .map((m) => {
      if (m.role === "user") {
        const txt = m.parts.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n");
        return `USER:\n${txt.slice(0, 2000)}`;
      }
      if (m.role === "assistant") {
        const calls = m.toolCalls.length ? `\n[Tools: ${m.toolCalls.map((t) => t.name).join(", ")}]` : "";
        return `ASSISTANT:\n${m.text.slice(0, 2000)}${calls}`;
      }
      return `TOOL(${m.name}): ${m.content.slice(0, 600)}`;
    })
    .join("\n\n")
    .slice(-48_000);

  s.running = true;
  s.abort = new AbortController();
  try {
    const compactPrompt = [
      "Summarize the conversation below into a concise, high-signal technical handoff for continuing the coding session.",
      "Include: 1) User goals & key decisions, 2) Files read/modified with exact paths, 3) Errors/diagnostics discovered, 4) Remaining tasks & next steps.",
      "Be compact and factual.",
      "",
      transcript,
    ].join("\n");

    const signal = AbortSignal.any([s.abort.signal, AbortSignal.timeout(60_000)]);
    const out = await callProviderTurn(
      profile,
      apiKey,
      "You produce crisp, structured context compaction summaries for a coding agent.",
      [{ role: "user", parts: [{ type: "text", text: compactPrompt }] }],
      [],
      signal,
      () => {},
      { maxTokens: 1500 }
    );
    const summary = out.text.trim() || "Ringkasan konteks percakapan sebelumnya.";
    s.messages = [
      { role: "user", parts: [{ type: "text", text: `[Compacted Session Context]\n${summary}` }] },
      { role: "assistant", text: "Konteks percakapan sebelumnya telah diringkas. Siap melanjutkan.", toolCalls: [] },
    ];
    const afterCount = s.messages.length;
    const noticeId = `byok-compact-${Date.now()}-${++s.seq}`;
    const noticeText = `Konteks percakapan diringkas (${beforeCount} → ${afterCount} pesan).\n\n${summary}`;
    emitLine(ctx, opts.key, {
      type: "assistant",
      message: { id: noticeId, content: [{ type: "text", text: noticeText }] },
    });
    appendHistoryLines(ctx, s.cwd, s.id, [
      { type: "assistant", message: { id: noticeId, content: [{ type: "text", text: noticeText }] } },
      { type: "compact", summary },
    ]);
    return { ok: true, beforeCount, afterCount, summary };
  } finally {
    s.running = false;
    s.abort = null;
  }
}

export async function byokSend(ctx: Ctx, key: string, raw: Record<string, unknown>, content: unknown) {
  if (!VALID_KEY.test(key)) throw new Error("Sesi tidak valid.");
  const parts = parseUserParts(content);
  const { profile, apiKey } = resolveByokProfileAndKey(ctx, raw);
  if (profile.requiresKey && !apiKey) throw new Error(`API key untuk ${profile.name} belum diatur.`);

  const winId = ctx.windowId ?? 0;
  const sk = sessionKeyOf(key, winId);
  const cwd = typeof raw.cwd === "string" && raw.cwd && fs.existsSync(raw.cwd) ? path.resolve(raw.cwd) : os.homedir();
  const allowDangerous = Boolean(raw.allowDangerous ?? raw.allowDangerousModes);
  const rawMode = typeof raw.mode === "string" ? raw.mode : "default";
  const mode = rawMode === "bypassPermissions" && !allowDangerous ? "default" : rawMode;
  const resume = typeof raw.resume === "string" && VALID_KEY.test(raw.resume) ? raw.resume : null;

  let s = sessions.get(sk);
  if (s && s.cwd !== cwd) {
    byokClose(key, winId);
    s = undefined;
  }

  let needsWarm = false;
  const turnAbort = new AbortController();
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
      tabKey: key,
      winId,
      cwd,
      mode,
      allowDangerous,
      profile,
      messages: restoredMsgs,
      todos: [],
      alwaysAllowed: new Set(),
      approvals: new Map(),
      abort: turnAbort,
      activeChild: null,
      running: true,
      closed: false,
      seq: 0,
    };
    sessions.set(sk, s);
    needsWarm = true;
  } else {
    if (s.running) throw new Error("Sesi BYOK masih memproses permintaan sebelumnya.");
    s.profile = profile;
    s.allowDangerous = allowDangerous;
    s.mode = mode;
    s.running = true;
    s.abort = turnAbort;
  }

  if (needsWarm) {
    try {
      await byokWarm(ctx, key, raw, turnAbort.signal);
    } catch (e) {
      s.running = false;
      if (s.abort === turnAbort) s.abort = null;
      throw e;
    }
    // If closed, interrupted, or superseded while warming, abort cleanly instead of starting an orphaned loop.
    if (s.closed || turnAbort.signal.aborted || sessions.get(sk) !== s) {
      s.running = false;
      if (s.abort === turnAbort) s.abort = null;
      return;
    }
  }

  // Normalize prior history before appending so we never send bricked turns
  s.messages = reconcileHistory(s.messages);
  const prevSnapshotLen = s.messages.length;
  const prevLast = s.messages[s.messages.length - 1];
  const mergedIntoPrevUser = prevLast?.role === "user";
  const prevUserPartsLen = mergedIntoPrevUser ? prevLast.parts.length : 0;
  if (mergedIntoPrevUser) {
    s.messages[s.messages.length - 1] = { role: "user", parts: [...prevLast.parts, ...parts] };
  } else {
    s.messages.push({ role: "user", parts });
  }
  appendHistoryLines(ctx, s.cwd, s.id, [{ type: "user", message: { role: "user", content } }]);

  const sess = s;
  const started = Date.now();

  void (async () => {
    let steps = 0;
    let failed = false;
    let hitMaxTurns = false;
    let completedCleanly = false;
    let errText = "";
    let pushedAssistantInTurn = false;
    try {
      const rulesCtx = readProjectRulesContext(sess.cwd, ctx);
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

      const browserTools = browserBridge ? BROWSER_TOOLS : [];
      const tools =
        sess.mode === "plan"
          ? [...READ_ONLY_TOOLS, ...browserTools]
          : [...READ_ONLY_TOOLS, ...browserTools, ...WRITE_TOOLS, ...mcpSchemas];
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
        let sawThinking = false;
        const promptMessages = pruneOldToolOutputs(reconcileHistory(sess.messages));
        const turn = await callProviderTurn(
          sess.profile,
          apiKey,
          systemPrompt,
          promptMessages,
          tools,
          sess.abort!.signal,
          (delta) => {
            if (!startedStream) {
              startedStream = true;
              emitLine(ctx, key, { type: "stream_event", event: { type: "message_start", message: { id: msgId } } });
            }
            emitLine(ctx, key, {
              type: "stream_event",
              event: { type: "content_block_delta", index: sawThinking ? 1 : 0, delta: { type: "text_delta", text: delta } },
            });
          },
          {
            onThinkingDelta: (delta) => {
              sawThinking = true;
              if (!startedStream) {
                startedStream = true;
                emitLine(ctx, key, { type: "stream_event", event: { type: "message_start", message: { id: msgId } } });
              }
              emitLine(ctx, key, {
                type: "stream_event",
                event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: delta } },
              });
            },
          }
        );
        if (turn.inputTokens || turn.cacheReadTokens || turn.cacheCreationTokens) {
          emitLine(ctx, key, {
            type: "stream_event",
            event: {
              type: "message_start",
              message: {
                id: `u-${msgId}`,
                usage: {
                  input_tokens: turn.inputTokens ?? 0,
                  ...(turn.cacheReadTokens ? { cache_read_input_tokens: turn.cacheReadTokens } : {}),
                  ...(turn.cacheCreationTokens ? { cache_creation_input_tokens: turn.cacheCreationTokens } : {}),
                },
              },
            },
          });
        }
        if (turn.text || turn.thinking) {
          const contentBlocks: unknown[] = [];
          if (turn.thinking) contentBlocks.push({ type: "thinking", thinking: turn.thinking });
          if (turn.text) contentBlocks.push({ type: "text", text: turn.text });
          emitLine(ctx, key, { type: "assistant", message: { id: msgId, content: contentBlocks } });
          if (turn.text) {
            appendHistoryLines(ctx, sess.cwd, sess.id, [{ type: "assistant", message: { id: msgId, content: [{ type: "text", text: turn.text }] } }]);
          }
        }
        if (turn.text || turn.toolCalls.length) {
          sess.messages.push({
            role: "assistant",
            text: turn.text,
            ...(turn.thinking ? { thinking: turn.thinking } : {}),
            ...(turn.thoughtSignature ? { thoughtSignature: turn.thoughtSignature } : {}),
            toolCalls: turn.toolCalls,
          });
          pushedAssistantInTurn = true;
        }
        if (!turn.toolCalls.length) {
          completedCleanly = true;
          break;
        }

        // Execute contiguous `Task` calls in parallel; all other tools sequentially to preserve permission & checkpoint ordering.
        for (let i = 0; i < turn.toolCalls.length; ) {
          if (sess.abort?.signal.aborted) {
            for (let rem = i; rem < turn.toolCalls.length; rem++) {
              const rtc = turn.toolCalls[rem];
              sess.messages.push({
                role: "tool_result",
                toolCallId: rtc.id,
                name: rtc.name,
                content: "[Cancelled: execution interrupted]",
                isError: true,
              });
            }
            throw new Error("interrupted");
          }
          if (turn.toolCalls[i].name === "Task") {
            let end = i + 1;
            while (end < turn.toolCalls.length && turn.toolCalls[end].name === "Task") end++;
            const batch = turn.toolCalls.slice(i, end);
            const results = await Promise.all(batch.map((tc) => executeToolCall(ctx, key, sess, tc, mcpMap, apiKey)));
            for (let k = 0; k < batch.length; k++) {
              sess.messages.push({
                role: "tool_result",
                toolCallId: batch[k].id,
                name: batch[k].name,
                content: results[k].content,
                isError: results[k].isError,
              });
            }
            i = end;
          } else {
            const tc = turn.toolCalls[i];
            const res = await executeToolCall(ctx, key, sess, tc, mcpMap, apiKey);
            sess.messages.push({ role: "tool_result", toolCallId: tc.id, name: tc.name, content: res.content, isError: res.isError });
            i++;
          }
        }
      }
      if (!completedCleanly && steps >= MAX_TOOL_TURNS) {
        hitMaxTurns = true;
      }
    } catch (e) {
      failed = true;
      errText = sess.abort?.signal.aborted ? "interrupted" : e instanceof Error ? e.message : String(e);
    } finally {
      // Anti-brick guarantee: repair any unpaired tool_calls and roll back or cap hanging turns.
      sess.messages = reconcileHistory(sess.messages);
      if (failed && !pushedAssistantInTurn) {
        if (mergedIntoPrevUser && sess.messages[prevSnapshotLen - 1]?.role === "user") {
          const u = sess.messages[prevSnapshotLen - 1] as Extract<CanonicalMsg, { role: "user" }>;
          sess.messages[prevSnapshotLen - 1] = { role: "user", parts: u.parts.slice(0, prevUserPartsLen) };
        } else {
          sess.messages.splice(prevSnapshotLen);
        }
      } else if ((failed || hitMaxTurns) && sess.messages[sess.messages.length - 1]?.role === "tool_result") {
        sess.messages.push({
          role: "assistant",
          text: hitMaxTurns ? "[Stopped: tool turn limit reached]" : "[Execution interrupted before final response]",
          toolCalls: [],
        });
      }
      sess.running = false;
      sess.abort = null;
      sess.activeChild = null;
    }

    if (hitMaxTurns) {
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
  const s = sessions.get(sessionKeyOf(key, ctx.windowId));
  if (!s) return false;
  const m = msg as {
    type?: string;
    request?: { subtype?: string; mode?: string; model?: string };
    response?: {
      request_id?: string;
      response?: {
        behavior?: string;
        message?: string;
        updatedPermissions?: unknown[];
        updatedInput?: Record<string, unknown>;
      };
    };
  };
  if (m?.type === "control_response") {
    const reqId = String(m.response?.request_id ?? "");
    const w = s.approvals.get(reqId);
    if (!w) return false;
    s.approvals.delete(reqId);
    const r = m.response?.response ?? {};
    const allow = r.behavior === "allow";
    if (allow && Array.isArray(r.updatedPermissions)) {
      for (const p of r.updatedPermissions as { key?: string }[]) {
        if (typeof p?.key === "string" && SAFE_ALWAYS_KEY_RE.test(p.key)) s.alwaysAllowed.add(p.key);
      }
    }
    const updatedInput =
      r.updatedInput && typeof r.updatedInput === "object" && !Array.isArray(r.updatedInput) ? r.updatedInput : undefined;
    w.resolve({ allowed: allow, reason: r.message, updatedInput });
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
      else s.profile = resolveByokProfileAndKey(ctx).profile;
      return true;
    }
    if (sub === "set_permission_mode" && m.request?.mode) {
      if (m.request.mode === "bypassPermissions" && !s.allowDangerous) {
        throw new Error("Mode berbahaya belum diizinkan di Pengaturan.");
      }
      s.mode = m.request.mode;
      return true;
    }
  }
  return false;
}

function closeByokEntry(sk: string) {
  warmSeq.delete(sk);
  const s = sessions.get(sk);
  if (!s) return;
  s.closed = true;
  sessions.delete(sk);
  s.abort?.abort();
  if (s.activeChild) killTree(s.activeChild, "SIGKILL");
  for (const [, w] of s.approvals) w.resolve({ allowed: false, reason: "Ditutup." });
  s.approvals.clear();
}

export function byokClose(key: string, winId?: number) {
  if (winId !== undefined) {
    closeByokEntry(sessionKeyOf(key, winId));
    return;
  }
  const zeroKey = sessionKeyOf(key, 0);
  if (sessions.has(zeroKey) || warmSeq.has(zeroKey)) {
    closeByokEntry(zeroKey);
    return;
  }
  for (const [sk, s] of [...sessions.entries()]) {
    if (s.tabKey === key) closeByokEntry(sk);
  }
}

export function closeWindowByok(winId: number) {
  const prefix = `${winId}:`;
  for (const sk of [...warmSeq.keys()]) if (sk.startsWith(prefix)) warmSeq.delete(sk);
  for (const [sk, s] of [...sessions.entries()]) {
    if (s.winId === winId) closeByokEntry(sk);
  }
}

export function killAllByok() {
  for (const sk of [...sessions.keys()]) closeByokEntry(sk);
  warmSeq.clear();
}

// ---------------- One-shot (Cmd+K, commit msg, DB/HTTP AI) ----------------

const onceControllers = new Map<string, { ctrl: AbortController; winId: number }>();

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
  const { profile, apiKey } = resolveByokProfileAndKey(ctx, cfg);
  if (profile.requiresKey && !apiKey) throw new Error(`API key untuk ${profile.name} belum diatur.`);
  onceControllers.get(runId)?.ctrl.abort();
  const ctrl = new AbortController();
  const entry = { ctrl, winId: ctx.windowId ?? 0 };
  onceControllers.set(runId, entry);
  try {
    const rules = cwd && fs.existsSync(cwd) ? readProjectRulesContext(cwd, ctx) : "";
    return await runCompletionOnce(profile, apiKey, prompt, rules ? [rules] : [], { signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error("Dibatalkan.", { cause: e });
    throw e;
  } finally {
    if (onceControllers.get(runId) === entry) onceControllers.delete(runId);
  }
}

export function byokOnceCancel(runId: string): boolean {
  const entry = onceControllers.get(runId);
  if (!entry) return false;
  entry.ctrl.abort();
  return true;
}

export function byokOnceCancelWindow(winId: number): number {
  let count = 0;
  for (const [id, entry] of [...onceControllers.entries()]) {
    if (entry.winId === winId) {
      entry.ctrl.abort();
      onceControllers.delete(id);
      count++;
    }
  }
  return count;
}
