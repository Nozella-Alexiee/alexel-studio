// IPC adapter for MCP Server Manager, Registry, and OAuth.
// Extracted verbatim from the former src/claude/agentIpc.ts.

import { api, call, isDemo, isNative } from "./ipc";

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

// ---------------- MCP Server Manager ----------------

const DEMO_MCP_KEY = "alexel.demo.mcp";

function demoReadMcp(): McpServerConfig[] {
  try {
    const raw = localStorage.getItem(DEMO_MCP_KEY);
    if (raw) return JSON.parse(raw) as McpServerConfig[];
  } catch {
    /* ignore */
  }
  return [];
}

function demoWriteMcp(list: McpServerConfig[]) {
  try {
    localStorage.setItem(DEMO_MCP_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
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

export async function exthostLmTools(): Promise<ExtHostLmToolView[]> {
  return await invokeOrCall<ExtHostLmToolView[]>("exthostLmTools", "exthost_lm_tools", {}, []);
}

export async function exthostMcpDefs(): Promise<ExtHostMcpDefView[]> {
  return await invokeOrCall<ExtHostMcpDefView[]>("exthostMcpDefs", "exthost_mcp_defs", {}, []);
}
