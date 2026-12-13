// Adapter IPC aman untuk fitur agen v1.2.0 (BYOK, MCP, Git Worktree, Project Rules, agentOnce).
// Memanggil metode pada `window.api` bila sudah disambungkan di Wave 2, atau fallback ke `call(...)` /
// mekanisme lokal yang aman tanpa menyentuh file terlarang (`ipc.ts`, `commands.ts`, `preload.ts`).

import type { AgentId } from "../agents/registry";
import { api, call, isDemo, isNative } from "../lib/ipc";

export type ActiveAgentId = AgentId | "byok";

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
  hasKey?: boolean;
}

export interface ByokPublicConfig {
  activeProfileId: string;
  persistentSecrets: boolean;
  profiles: ByokProfile[];
}

export type McpTransport = "stdio" | "http" | "sse";
export type McpScope = "global" | "project";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
  scope?: McpScope;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpProbeResult {
  ok: boolean;
  tools: McpToolDef[];
  error?: string;
}

export interface DiscoveredMcpTool {
  serverId: string;
  serverName: string;
  tool: McpToolDef;
}

export interface ProjectRuleFile {
  id: string;
  rel: string;
  path: string;
  exists: boolean;
  content: string;
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  baseBranch: string;
  repoRoot: string;
}

export interface WorktreeEntry {
  path: string;
  head: string;
  branch: string | null;
  isMain: boolean;
}

export interface WorktreeDiff {
  dirty: string[];
  committed: string[];
  stat: string;
  hasChanges: boolean;
}

type ApiExt = Record<string, ((...args: any[]) => Promise<any>) | undefined>; // eslint-disable-line @typescript-eslint/no-explicit-any
const apiExt = () => api as unknown as ApiExt;

export function isUnwiredIpcError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /tidak dikenal|unknown command|belum didukung di mode pratinjau|not available|no handler registered/i.test(msg);
}

async function invokeOrCall<T>(method: string, cmd: string, args: Record<string, unknown>, callArgs: unknown[]): Promise<T> {
  const fn = apiExt()[method];
  if (typeof fn === "function") return (await fn(...callArgs)) as T;
  return await call<T>(cmd, args);
}

// ---------------- agentOnce ----------------

export async function agentOnceCall(agent: string, runId: string, cwd: string, prompt: string, cfg?: Record<string, unknown>): Promise<string> {
  const fn = apiExt().agentOnce;
  if (typeof fn === "function") return (await fn(agent, runId, cwd, prompt, cfg)) as string;
  return await call<string>("agent_once", { agent, runId, cwd, prompt, ...(cfg ? { cfg } : {}) });
}

export async function agentOnceCancelCall(runId: string): Promise<void> {
  const fn = apiExt().agentOnceCancel;
  if (typeof fn === "function") {
    await fn(runId);
    return;
  }
  await call<void>("agent_once_cancel", { runId });
}

// ---------------- BYOK / Local LLM ----------------

const DEMO_BYOK_KEY = "alexel.demo.byok";
const DEFAULT_BYOK_PROFILES: ByokProfile[] = [
  { id: "ollama", name: "Ollama (Local)", provider: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen2.5-coder:7b", requiresKey: false, hasKey: false },
  { id: "lmstudio", name: "LM Studio (Local)", provider: "openai", baseUrl: "http://localhost:1234/v1", model: "local-model", requiresKey: false, hasKey: false },
  { id: "openai", name: "OpenAI", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", models: ["gpt-4o", "gpt-4.1", "o3-mini"], requiresKey: true, hasKey: false },
  { id: "openrouter", name: "OpenRouter", provider: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4", requiresKey: true, hasKey: false },
  { id: "anthropic", name: "Anthropic API", provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-20250514", models: ["claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219", "claude-3-5-haiku-20241022"], requiresKey: true, hasKey: false },
  { id: "gemini", name: "Google Gemini API", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash", models: ["gemini-2.5-flash", "gemini-2.5-pro"], requiresKey: true, hasKey: false },
];

function demoReadByok(): ByokPublicConfig {
  try {
    const raw = localStorage.getItem(DEMO_BYOK_KEY);
    if (raw) return JSON.parse(raw) as ByokPublicConfig;
  } catch {
    /* abaikan */
  }
  return { activeProfileId: DEFAULT_BYOK_PROFILES[0].id, persistentSecrets: false, profiles: DEFAULT_BYOK_PROFILES.map((p) => ({ ...p })) };
}

function demoWriteByok(cfg: ByokPublicConfig) {
  try {
    localStorage.setItem(DEMO_BYOK_KEY, JSON.stringify(cfg));
  } catch {
    /* abaikan */
  }
}

export async function byokGetConfig(): Promise<ByokPublicConfig> {
  try {
    if (typeof apiExt().byokConfig === "function") return (await apiExt().byokConfig!()) as ByokPublicConfig;
    return await invokeOrCall<ByokPublicConfig>("byokGetConfig", "byok_config", {}, []);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) return demoReadByok();
    throw e;
  }
}

export async function byokSaveConfig(cfg: { activeProfileId: string; profiles: ByokProfile[] }): Promise<ByokPublicConfig> {
  try {
    if (typeof apiExt().byokSave === "function") return (await apiExt().byokSave!(cfg)) as ByokPublicConfig;
    return await invokeOrCall<ByokPublicConfig>("byokSaveConfig", "byok_save", { config: cfg }, [cfg]);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) {
      const prev = demoReadByok();
      const next: ByokPublicConfig = {
        activeProfileId: cfg.activeProfileId,
        persistentSecrets: prev.persistentSecrets,
        profiles: cfg.profiles.map((p) => ({ ...p, hasKey: prev.profiles.find((x) => x.id === p.id)?.hasKey ?? p.hasKey ?? false })),
      };
      demoWriteByok(next);
      return next;
    }
    throw e;
  }
}

export async function byokSetKey(profileId: string, apiKey: string | null): Promise<void> {
  try {
    await invokeOrCall<void>("byokSetKey", "byok_set_key", { profileId, apiKey }, [profileId, apiKey]);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) {
      const cur = demoReadByok();
      cur.profiles = cur.profiles.map((p) => (p.id === profileId ? { ...p, hasKey: !!(apiKey && apiKey.trim()) } : p));
      demoWriteByok(cur);
      return;
    }
    throw e;
  }
}

export async function byokListModels(cfg?: Record<string, unknown>): Promise<{ value: string; displayName: string; description?: string }[]> {
  try {
    if (typeof apiExt().byokModels === "function") return (await apiExt().byokModels!(cfg)) as { value: string; displayName: string; description?: string }[];
    return await invokeOrCall<{ value: string; displayName: string; description?: string }[]>("byokListModels", "byok_models", { cfg: cfg ?? null }, [cfg]);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) {
      const cur = demoReadByok();
      const p = cur.profiles.find((x) => x.id === (cfg?.profileId ?? cur.activeProfileId)) ?? cur.profiles[0];
      return [p.model, ...(p.models ?? [])].filter((v, i, a) => v && a.indexOf(v) === i).map((m) => ({ value: m, displayName: m, description: p.name }));
    }
    throw e;
  }
}

export async function byokTestConnection(cfg?: Record<string, unknown>): Promise<{ ok: boolean; latencyMs: number; model: string; error?: string }> {
  if (typeof apiExt().byokTest === "function") return (await apiExt().byokTest!(cfg)) as { ok: boolean; latencyMs: number; model: string; error?: string };
  return await invokeOrCall("byokTestConnection", "byok_test", { cfg: cfg ?? null }, [cfg]);
}

export async function byokCompact(key: string, cwd?: string | null): Promise<{ ok: boolean; summary?: string; error?: string }> {
  const opts = { key, ...(cwd ? { cwd } : {}) };
  return await invokeOrCall<{ ok: boolean; summary?: string; error?: string }>("byokCompact", "byok_compact", opts, [opts]);
}

// ---------------- MCP Server Manager ----------------

const DEMO_MCP_KEY = "alexel.demo.mcp";

function demoReadMcp(): McpServerConfig[] {
  try {
    const raw = localStorage.getItem(DEMO_MCP_KEY);
    if (raw) return JSON.parse(raw) as McpServerConfig[];
  } catch {
    /* abaikan */
  }
  return [];
}

function demoWriteMcp(list: McpServerConfig[]) {
  try {
    localStorage.setItem(DEMO_MCP_KEY, JSON.stringify(list));
  } catch {
    /* abaikan */
  }
}

export async function mcpLoad(root?: string | null): Promise<McpServerConfig[]> {
  try {
    if (typeof apiExt().mcpList === "function") return (await apiExt().mcpList!(root)) as McpServerConfig[];
    return await invokeOrCall<McpServerConfig[]>("mcpLoad", "mcp_list", { root: root ?? null }, [root]);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) return demoReadMcp();
    throw e;
  }
}

export async function mcpSaveGlobal(servers: McpServerConfig[]): Promise<McpServerConfig[]> {
  try {
    return await invokeOrCall<McpServerConfig[]>("mcpSaveGlobal", "mcp_save_global", { servers }, [servers]);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) {
      const projectOnly = demoReadMcp().filter((s) => s.scope === "project");
      const next = [...servers.map((s) => ({ ...s, scope: "global" as const })), ...projectOnly];
      demoWriteMcp(next);
      return servers;
    }
    throw e;
  }
}

export async function mcpSaveProject(root: string, servers: McpServerConfig[]): Promise<McpServerConfig[]> {
  try {
    return await invokeOrCall<McpServerConfig[]>("mcpSaveProject", "mcp_save_project", { root, servers }, [root, servers]);
  } catch (e) {
    if (!isNative && isDemo && isUnwiredIpcError(e)) {
      const globalOnly = demoReadMcp().filter((s) => s.scope !== "project");
      const next = [...globalOnly, ...servers.map((s) => ({ ...s, scope: "project" as const }))];
      demoWriteMcp(next);
      return servers;
    }
    throw e;
  }
}

export async function mcpProbe(server: Partial<McpServerConfig>, cwd?: string | null): Promise<McpProbeResult> {
  return await invokeOrCall<McpProbeResult>("mcpProbe", "mcp_probe", { server, cwd: cwd ?? null }, [server, cwd]);
}

export async function mcpListTools(cwd?: string | null): Promise<{ tools: DiscoveredMcpTool[]; errors: { serverId: string; error: string }[] }> {
  if (typeof apiExt().mcpTools === "function") return (await apiExt().mcpTools!(cwd)) as { tools: DiscoveredMcpTool[]; errors: { serverId: string; error: string }[] };
  return await invokeOrCall("mcpListTools", "mcp_tools", { cwd: cwd ?? null }, [cwd]);
}

export async function mcpCallTool(
  serverId: string,
  toolName: string,
  args: Record<string, unknown>,
  cwd?: string | null
): Promise<{ content: { type: string; text?: string }[]; isError?: boolean }> {
  return await invokeOrCall<{ content: { type: string; text?: string }[]; isError?: boolean }>(
    "mcpCallTool",
    "mcp_call_tool",
    { serverId, toolName, args, cwd: cwd ?? null },
    [serverId, toolName, args, cwd]
  );
}

// ---------------- Project Rules ----------------

function joinRoot(root: string, rel: string) {
  const r = root.replace(/[\\/]+$/, "");
  return `${r}/${rel.replace(/^\/+/, "")}`;
}

async function fallbackRulesList(root: string): Promise<ProjectRuleFile[]> {
  const rels = ["CLAUDE.md", "AGENTS.md"];
  const rulesDir = joinRoot(root, ".alexel/rules");
  const kinds = await api.pathKinds([rulesDir]).catch(() => [null]);
  if (kinds[0] === "dir") {
    const entries = await api.listDir(rulesDir).catch(() => []);
    const matched = entries.filter((e) => !e.is_dir && /\.(md|txt|rules)$/i.test(e.name)).map((e) => `.alexel/rules/${e.name}`).sort();
    rels.push(...(matched.length ? matched : [".alexel/rules/default.md"]));
  } else {
    rels.push(".alexel/rules");
  }
  const out: ProjectRuleFile[] = [];
  for (const rel of rels) {
    const abs = joinRoot(root, rel);
    try {
      const t = await api.readText(abs);
      out.push({ id: rel, rel, path: abs, exists: true, content: t.content });
    } catch {
      out.push({ id: rel, rel, path: abs, exists: false, content: "" });
    }
  }
  return out;
}

export async function rulesList(root: string): Promise<ProjectRuleFile[]> {
  if (!root) return [];
  try {
    return await invokeOrCall<ProjectRuleFile[]>("rulesList", "rules_list", { root }, [root]);
  } catch (e) {
    if (isUnwiredIpcError(e)) return await fallbackRulesList(root);
    throw e;
  }
}

export async function rulesSave(root: string, relPath: string, content: string): Promise<ProjectRuleFile> {
  try {
    return await invokeOrCall<ProjectRuleFile>("rulesSave", "rules_save", { root, relPath, content }, [root, relPath, content]);
  } catch (e) {
    if (isUnwiredIpcError(e)) {
      let targetRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
      let abs = joinRoot(root, targetRel);
      if (targetRel === ".alexel/rules") {
        const kinds = await api.pathKinds([abs]).catch(() => [null]);
        if (kinds[0] === "dir") {
          targetRel = ".alexel/rules/default.md";
          abs = joinRoot(root, targetRel);
        }
      }
      const parent = abs.slice(0, abs.lastIndexOf("/"));
      if (parent) await api.createDir(parent).catch(() => {});
      await api.writeText(abs, content);
      return { id: targetRel, rel: targetRel, path: abs, exists: true, content };
    }
    throw e;
  }
}

// ---------------- Git Worktree Isolation ----------------

export async function worktreeCreate(repoDir: string, label?: string): Promise<WorktreeInfo> {
  return await invokeOrCall<WorktreeInfo>("worktreeCreate", "worktree_create", { repoDir, label: label ?? null }, [repoDir, label]);
}

export async function worktreeList(repoDir: string): Promise<WorktreeEntry[]> {
  try {
    return await invokeOrCall<WorktreeEntry[]>("worktreeList", "worktree_list", { repoDir }, [repoDir]);
  } catch (e) {
    if (isUnwiredIpcError(e)) return [];
    throw e;
  }
}

export async function worktreeDiff(worktreePath: string, baseBranch = "HEAD"): Promise<WorktreeDiff> {
  return await invokeOrCall<WorktreeDiff>("worktreeDiff", "worktree_diff", { worktreePath, baseBranch }, [worktreePath, baseBranch]);
}

export async function worktreeMerge(repoDir: string, worktreePath: string, branch: string): Promise<{ ok: boolean; conflicts: boolean; output: string }> {
  return await invokeOrCall("worktreeMerge", "worktree_merge", { repoDir, worktreePath, branch }, [repoDir, worktreePath, branch]);
}

export async function worktreeRemove(repoDir: string, worktreePath: string, branch?: string, force = false): Promise<void> {
  await invokeOrCall<void>("worktreeRemove", "worktree_remove", { repoDir, worktreePath, branch: branch ?? null, force }, [repoDir, worktreePath, branch, force]);
}
