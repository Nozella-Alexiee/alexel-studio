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

export interface McpOAuthMeta {
  enabled: boolean;
  resourceMetadataUrl?: string;
  authorizationServer?: string;
  clientId?: string;
  scopes?: string[];
  redirectMode?: "loopback" | "uri";
  accountLabel?: string;
  tokenExpiresAt?: number;
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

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
  oauth?: McpOAuthMeta;
  allowLocalNetwork?: boolean;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpProbeResult {
  ok: boolean;
  tools: McpToolDef[];
  error?: string;
}

export interface DiscoveredMcpTool {
  serverId: string;
  serverName: string;
  transport?: McpTransport;
  tool: McpToolDef;
}

export interface McpRegistryConfig {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
}

export interface McpRegistryInputField {
  name: string;
  description?: string;
  isRequired: boolean;
  isSecret: boolean;
  default?: string;
  value?: string;
}

export interface McpRegistryArgument {
  type: "positional" | "named" | string;
  name?: string;
  value?: string;
  default?: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
}

export interface McpRegistryPackage {
  registryType: string;
  identifier: string;
  version?: string;
  runtimeHint?: string;
  transport?: { type?: string; url?: string };
  runtimeArguments?: McpRegistryArgument[];
  packageArguments?: McpRegistryArgument[];
  environmentVariables?: McpRegistryInputField[];
}

export interface McpRegistryRemote {
  type: "streamable-http" | "sse" | string;
  url: string;
  headers?: McpRegistryInputField[];
}

export interface McpRegistryServerEntry {
  name: string;
  title?: string;
  description?: string;
  version: string;
  websiteUrl?: string;
  repository?: { url?: string; source?: string; id?: string };
  packages: McpRegistryPackage[];
  remotes: McpRegistryRemote[];
  registryId: string;
  registryName: string;
  isLatest?: boolean;
  status?: string;
  updatedAt?: string;
}

export interface McpRegistrySearchResult {
  servers: McpRegistryServerEntry[];
  nextCursor: string | null;
  count: number;
  registryId: string;
  registryName: string;
}

export interface McpRegistryInstallPreview {
  serverId: string;
  serverName: string;
  version: string;
  description?: string;
  sourceKind: "package" | "remote";
  registryType?: string;
  transport: McpTransport;
  config: McpServerConfig;
  envVars: McpRegistryInputField[];
  headers: McpRegistryInputField[];
  secretKeys: { kind: "env" | "header"; name: string; secretKey: string }[];
  warnings: string[];
}

export interface McpOAuthStatus {
  connected: boolean;
  expired: boolean;
  hasRefreshToken: boolean;
  resourceMatches: boolean;
  expiresAt?: number;
  scope?: string;
  authorizationServer?: string;
  clientId?: string;
  accountLabel?: string;
}

export interface AgentSkillEntry {
  id: string;
  name: string;
  kind: "skill" | "command";
  scope: "global" | "project";
  source?: string;
  description: string;
  argumentHint?: string;
  body: string;
  filePath: string;
  trusted: boolean;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
  hasScripts?: boolean;
  scripts?: (string | { name?: string; rel?: string; sha256?: string; bytes?: number })[];
  references?: (string | { rel?: string; name?: string; bytes?: number })[];
  assets?: (string | { rel?: string; name?: string; bytes?: number })[];
}

export function normalizeSkillRefName(item: unknown): string {
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    const o = item as { rel?: unknown; name?: unknown };
    if (typeof o.rel === "string" && o.rel) return o.rel;
    if (typeof o.name === "string" && o.name) return o.name;
  }
  return "";
}

export function normalizeSkillScriptName(item: unknown): string {
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    const o = item as { name?: unknown; rel?: unknown };
    if (typeof o.name === "string" && o.name) return o.name;
    if (typeof o.rel === "string" && o.rel) return o.rel;
  }
  return "";
}

export interface AgentPluginSkillSummary {
  name: string;
  description?: string;
  relPath?: string;
  hasScripts?: boolean;
}

export interface AgentPluginCommandSummary {
  name: string;
  description?: string;
  relPath?: string;
}

export interface AgentPluginMcpSummary {
  id: string;
  name: string;
  transport?: string;
  command?: string;
  args?: string[];
  url?: string;
}

export interface AgentPluginHookSummary {
  event?: string;
  name?: string;
  command?: string;
  description?: string;
  nonExecuting?: boolean;
}

export interface AgentPluginCatalogEntry {
  id: string;
  name: string;
  version?: string;
  description?: string;
  source?: string;
}

export interface AgentPluginPreviewItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  source?: string;
  skills: AgentPluginSkillSummary[];
  commands: AgentPluginCommandSummary[];
  mcpServers: AgentPluginMcpSummary[];
  hooks: AgentPluginHookSummary[];
  warnings: string[];
  sha256?: string;
}

export interface InstalledAgentPlugin {
  id: string;
  name: string;
  version?: string;
  description?: string;
  source?: string;
  scope: "global" | "project";
  installedAt?: number;
  skills?: string[];
  commands?: string[];
  mcpServerIds?: string[];
  mcpServers?: string[];
  hookCount?: number;
  hooks?: AgentPluginHookSummary[];
  hasHooks?: boolean;
  hasScripts?: boolean;
  scriptsApproved?: boolean;
}

export interface ExtHostLmToolView {
  name: string;
  owner?: string;
  displayName?: string;
  description?: string;
  inputSchema?: unknown;
  tags?: string[];
}

export interface ExtHostMcpDefView {
  providerId: string;
  owner?: string;
  label: string;
  kind: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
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

export async function mcpRegistryList(): Promise<McpRegistryConfig[]> {
  return await invokeOrCall<McpRegistryConfig[]>("mcpRegistryList", "mcp_registry_list", {}, []);
}

export async function mcpRegistrySave(registries: McpRegistryConfig[]): Promise<McpRegistryConfig[]> {
  return await invokeOrCall<McpRegistryConfig[]>("mcpRegistrySave", "mcp_registry_save", { registries }, [registries]);
}

export async function mcpRegistrySearch(opts?: {
  query?: string;
  limit?: number;
  cursor?: string;
  registryId?: string;
}): Promise<McpRegistrySearchResult> {
  const payload = opts ?? {};
  return await invokeOrCall<McpRegistrySearchResult>("mcpRegistrySearch", "mcp_registry_search", payload, [payload]);
}

export async function mcpInstallFromRegistryOrGallery(
  root: string | null | undefined,
  opts: {
    id: string;
    name: string;
    transport: McpTransport;
    scope: McpScope;
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    secretEnv?: Record<string, string>;
    headers?: Record<string, string>;
    secretHeaders?: Record<string, string>;
    oauth?: McpOAuthMeta;
    allowLocalNetwork?: boolean;
  }
): Promise<McpServerConfig[]> {
  return await call<McpServerConfig[]>("mcp_gallery_install", { root: root ?? null, opts });
}

export async function mcpRegistryServer(
  serverName: string,
  version = "latest",
  registryId?: string
): Promise<McpRegistryServerEntry> {
  return await invokeOrCall<McpRegistryServerEntry>(
    "mcpRegistryServer",
    "mcp_registry_server",
    { serverName, version, ...(registryId ? { registryId } : {}) },
    [serverName, version, registryId]
  );
}

export async function mcpOAuthConnect(
  server: Partial<McpServerConfig>,
  opts?: { root?: string | null; scopes?: string[] }
): Promise<{ ok: boolean; oauth?: McpOAuthMeta; status?: McpOAuthStatus; error?: string }> {
  return await invokeOrCall<{ ok: boolean; oauth?: McpOAuthMeta; status?: McpOAuthStatus; error?: string }>(
    "mcpOAuthConnect",
    "mcp_oauth_connect",
    { server, ...(opts ?? {}) },
    [server, opts]
  );
}

export async function mcpOAuthDisconnect(
  serverId: string,
  scope: McpScope = "global",
  root?: string | null
): Promise<{ ok: boolean }> {
  return await invokeOrCall<{ ok: boolean }>(
    "mcpOAuthDisconnect",
    "mcp_oauth_disconnect",
    { serverId, scope, ...(root ? { root } : {}) },
    [serverId, scope, root]
  );
}

export async function mcpOAuthStatus(server: Partial<McpServerConfig>): Promise<McpOAuthStatus> {
  return await invokeOrCall<McpOAuthStatus>("mcpOAuthStatus", "mcp_oauth_status", { server }, [server]);
}

// ---------------- Agent Plugins, Skills & ExtHost v5 ----------------

function normalizePluginPreviewItem(raw: Record<string, unknown>, fallbackSource: string): AgentPluginPreviewItem {
  const comps = (raw.components && typeof raw.components === "object" ? raw.components : raw) as Record<string, unknown>;
  const rawSkills = Array.isArray(comps.skills) ? comps.skills : [];
  const rawCommands = Array.isArray(comps.commands) ? comps.commands : [];
  const rawMcp = Array.isArray(comps.mcpServers) ? comps.mcpServers : [];
  const rawHooks = Array.isArray(comps.hooks) ? comps.hooks : [];
  return {
    id: String(raw.id ?? raw.name ?? "plugin"),
    name: String(raw.name ?? raw.id ?? "Plugin"),
    version: typeof raw.version === "string" ? raw.version : undefined,
    description: typeof raw.description === "string" ? raw.description : undefined,
    author: typeof raw.author === "string" ? raw.author : undefined,
    source: typeof raw.source === "string" ? raw.source : fallbackSource,
    skills: rawSkills.map((s) =>
      typeof s === "string"
        ? { name: s }
        : {
            name: String((s as Record<string, unknown>).name ?? "skill"),
            description: typeof (s as Record<string, unknown>).description === "string" ? String((s as Record<string, unknown>).description) : undefined,
            relPath: typeof (s as Record<string, unknown>).relPath === "string" ? String((s as Record<string, unknown>).relPath) : undefined,
            hasScripts: Boolean((s as Record<string, unknown>).hasScripts),
          }
    ),
    commands: rawCommands.map((c) =>
      typeof c === "string"
        ? { name: c }
        : {
            name: String((c as Record<string, unknown>).name ?? "command"),
            description: typeof (c as Record<string, unknown>).description === "string" ? String((c as Record<string, unknown>).description) : undefined,
            relPath: typeof (c as Record<string, unknown>).relPath === "string" ? String((c as Record<string, unknown>).relPath) : undefined,
          }
    ),
    mcpServers: rawMcp.map((m) => {
      const obj = (m && typeof m === "object" ? m : { id: String(m), name: String(m) }) as Record<string, unknown>;
      const cfg = (obj.config && typeof obj.config === "object" ? obj.config : obj) as Record<string, unknown>;
      return {
        id: String(cfg.id ?? cfg.name ?? obj.id ?? obj.name ?? "mcp"),
        name: String(cfg.name ?? cfg.id ?? obj.name ?? obj.id ?? "MCP"),
        transport: typeof cfg.transport === "string" ? cfg.transport : undefined,
        command: typeof cfg.command === "string" ? cfg.command : undefined,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
        url: typeof cfg.url === "string" ? cfg.url : undefined,
      };
    }),
    hooks: rawHooks.map((h) => {
      const obj = (h && typeof h === "object" ? h : { name: String(h) }) as Record<string, unknown>;
      return {
        event: typeof obj.event === "string" ? obj.event : undefined,
        name: typeof obj.name === "string" ? obj.name : undefined,
        command: typeof obj.command === "string" ? obj.command : undefined,
        description: typeof obj.description === "string" ? obj.description : undefined,
        nonExecuting: obj.nonExecuting !== false,
      };
    }),
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
    sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
  };
}

function normalizeCatalogEntries(raw: unknown): AgentPluginCatalogEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
    .map((c) => ({
      id: String(c.id ?? c.name ?? "plugin"),
      name: String(c.name ?? c.id ?? "Plugin"),
      version: typeof c.version === "string" ? c.version : undefined,
      description: typeof c.description === "string" ? c.description : undefined,
      source: typeof c.source === "string" ? c.source : undefined,
    }));
  return list.length ? list : undefined;
}

export async function agentPluginPreview(
  source: string,
  pluginId?: string
): Promise<{ plugins: AgentPluginPreviewItem[]; warnings: string[]; catalogPlugins?: AgentPluginCatalogEntry[]; isMarketplace?: boolean }> {
  const payload = { source, ...(pluginId ? { pluginId } : {}) };
  const res = await invokeOrCall<unknown>("agentPluginPreview", "agent_plugin_preview", payload, [source, pluginId]);
  if (res && typeof res === "object") {
    const obj = res as Record<string, unknown>;
    const catalogPlugins = normalizeCatalogEntries(obj.catalogPlugins);
    const isMarketplace = Boolean(obj.isMarketplace || (catalogPlugins && catalogPlugins.length > 0));
    if (Array.isArray(obj.plugins)) {
      return {
        plugins: obj.plugins
          .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
          .map((p) => normalizePluginPreviewItem(p, source)),
        warnings: Array.isArray(obj.warnings) ? obj.warnings.map(String) : [],
        ...(catalogPlugins ? { catalogPlugins } : {}),
        ...(isMarketplace ? { isMarketplace } : {}),
      };
    }
    const single = normalizePluginPreviewItem(obj, source);
    return {
      plugins: [single],
      warnings: single.warnings,
      ...(catalogPlugins ? { catalogPlugins } : {}),
      ...(isMarketplace ? { isMarketplace } : {}),
    };
  }
  return { plugins: [], warnings: [] };
}

export async function agentPluginInstall(
  source: string,
  opts: {
    scope: "global" | "project";
    root?: string | null;
    pluginId?: string;
    components?: { skills?: boolean; commands?: boolean; mcpServers?: boolean; hooks?: boolean };
    selected?: { skills?: boolean; commands?: boolean; mcp?: boolean };
    envValues?: Record<string, string>;
    approveScripts?: boolean;
  }
): Promise<{ installed?: number; plugin?: InstalledAgentPlugin; warnings?: string[] }> {
  const selected =
    opts.selected ??
    (opts.components
      ? {
          skills: opts.components.skills,
          commands: opts.components.commands,
          mcp: opts.components.mcpServers,
        }
      : undefined);
  const payloadOpts = {
    ...opts,
    ...(selected ? { selected } : {}),
  };
  return await invokeOrCall("agentPluginInstall", "agent_plugin_install", { source, opts: payloadOpts }, [source, payloadOpts]);
}

export async function agentPluginsList(root?: string | null): Promise<{ items: InstalledAgentPlugin[]; projectTrusted?: boolean }> {
  const res = await invokeOrCall<unknown>("agentPluginsList", "agent_plugins_list", { root: root ?? null }, [root]);
  if (Array.isArray(res)) return { items: res as InstalledAgentPlugin[] };
  if (res && typeof res === "object") {
    const obj = res as Record<string, unknown>;
    return {
      items: Array.isArray(obj.items) ? (obj.items as InstalledAgentPlugin[]) : Array.isArray(obj.plugins) ? (obj.plugins as InstalledAgentPlugin[]) : [],
      projectTrusted: typeof obj.projectTrusted === "boolean" ? obj.projectTrusted : undefined,
    };
  }
  return { items: [] };
}

export async function agentPluginRemove(id: string, opts?: { scope?: "global" | "project"; root?: string | null }): Promise<boolean> {
  return await invokeOrCall<boolean>("agentPluginRemove", "agent_plugin_remove", { id, ...(opts ?? {}) }, [id, opts]);
}

export async function agentSkillsListDetailed(root?: string | null): Promise<{ items: AgentSkillEntry[]; projectTrusted: boolean }> {
  const res = await call<{ items: AgentSkillEntry[]; projectTrusted: boolean }>("agent_skills_list", { root: root ?? null });
  return { items: Array.isArray(res?.items) ? res.items : [], projectTrusted: Boolean(res?.projectTrusted) };
}

export async function agentSkillRead(
  id: string,
  opts?: { root?: string | null; relPath?: string; refPath?: string }
): Promise<{ id: string; content: string; references?: string[]; scripts?: string[]; filePath?: string }> {
  const relPath = opts?.relPath ?? opts?.refPath;
  const raw = await invokeOrCall<Record<string, unknown>>(
    "agentSkillRead",
    "agent_skill_read",
    { id, root: opts?.root ?? null, ...(relPath ? { relPath } : {}) },
    [id, { root: opts?.root ?? null, ...(relPath ? { relPath } : {}) }]
  );
  const references = Array.isArray(raw?.references)
    ? raw.references.map(normalizeSkillRefName).filter(Boolean)
    : undefined;
  const scripts = Array.isArray(raw?.scripts)
    ? raw.scripts.map(normalizeSkillScriptName).filter(Boolean)
    : undefined;
  return {
    id: String(raw?.skillId ?? raw?.id ?? id),
    content: typeof raw?.content === "string" ? raw.content : "",
    ...(references ? { references } : {}),
    ...(scripts ? { scripts } : {}),
    ...(typeof raw?.filePath === "string" ? { filePath: raw.filePath } : {}),
  };
}

export async function exthostLmTools(): Promise<ExtHostLmToolView[]> {
  return await invokeOrCall<ExtHostLmToolView[]>("exthostLmTools", "exthost_lm_tools", {}, []);
}

export async function exthostMcpDefs(): Promise<ExtHostMcpDefView[]> {
  return await invokeOrCall<ExtHostMcpDefView[]>("exthostMcpDefs", "exthost_mcp_defs", {}, []);
}

export async function exthostChatInvoke(
  participantId: string,
  prompt: string,
  command?: string
): Promise<{ text?: string; markdown?: string; error?: string }> {
  return await invokeOrCall(
    "exthostChatInvoke",
    "exthost_chat_invoke",
    { id: participantId, prompt, ...(command ? { command } : {}) },
    [participantId, prompt, command]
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
