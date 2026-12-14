// Live Official & Custom MCP Registry client (`/v0.1/servers`) and `server.json` -> `McpServerConfig` mapper.
// On-demand only, neutral User-Agent, zero telemetry headers, SSRF-guarded.

import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../util";
import {
  assertSafeRemoteMcpUrl,
  isValidHttpUrl,
  sanitizeMcpServer,
  type McpScope,
  type McpServerConfig,
  type McpTransport,
  type RemoteUrlCheckOpts,
} from "./mcpConfig";

export const DEFAULT_MCP_REGISTRY_ID = "official-mcp";
export const DEFAULT_MCP_REGISTRY_NAME = "Official MCP Registry";
export const DEFAULT_MCP_REGISTRY_URL = "https://registry.modelcontextprotocol.io";

const REGISTRY_USER_AGENT = "AlexelStudio/5.0.0";
const REGISTRY_HTTP_TIMEOUT_MS = 15_000;
const MAX_REDIRECT_HOPS = 3;
const VALID_REGISTRY_ID = /^[A-Za-z0-9._-]{1,64}$/;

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

export function defaultMcpRegistry(): McpRegistryConfig {
  return {
    id: DEFAULT_MCP_REGISTRY_ID,
    name: DEFAULT_MCP_REGISTRY_NAME,
    baseUrl: DEFAULT_MCP_REGISTRY_URL,
    enabled: true,
  };
}

export function sanitizeMcpRegistryConfig(raw: unknown): McpRegistryConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && VALID_REGISTRY_ID.test(r.id.trim()) ? r.id.trim() : "";
  const baseUrl = typeof r.baseUrl === "string" ? r.baseUrl.trim().replace(/\/+$/, "") : "";
  if (!id || !isValidHttpUrl(baseUrl)) return null;
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 100) : id;
  const enabled = r.enabled !== false;
  return { id, name, baseUrl, enabled };
}

/** Load configured MCP registries from `userData/settings.json` (`mcpRegistries`), defaulting to Official MCP Registry. */
export function getMcpRegistries(ctx: Ctx): McpRegistryConfig[] {
  try {
    if (!ctx.userData) return [defaultMcpRegistry()];
    const raw = JSON.parse(fs.readFileSync(path.join(ctx.userData, "settings.json"), "utf8")) as { mcpRegistries?: unknown };
    if (!Array.isArray(raw?.mcpRegistries)) return [defaultMcpRegistry()];
    const out: McpRegistryConfig[] = [];
    const seen = new Set<string>();
    for (const item of raw.mcpRegistries) {
      const clean = sanitizeMcpRegistryConfig(item);
      if (clean && !seen.has(clean.id)) {
        seen.add(clean.id);
        out.push(clean);
      }
    }
    return out.length ? out : [defaultMcpRegistry()];
  } catch {
    return [defaultMcpRegistry()];
  }
}

function resolveRegistry(ctx: Ctx, registryId?: string): McpRegistryConfig {
  const list = getMcpRegistries(ctx);
  if (registryId) {
    const found = list.find((r) => r.id === registryId);
    if (!found) throw new Error(`MCP Registry '${registryId}' tidak ditemukan.`);
    if (!found.enabled) throw new Error(`MCP Registry '${registryId}' sedang nonaktif.`);
    return found;
  }
  const active = list.find((r) => r.enabled);
  if (!active) throw new Error("Tidak ada MCP Registry yang aktif.");
  return active;
}

async function fetchRegistryJson(
  rawUrl: string,
  opts?: { allowLocalNetwork?: boolean; lookup?: RemoteUrlCheckOpts["lookup"] }
): Promise<unknown> {
  const allowLocal = opts?.allowLocalNetwork === true;
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    await assertSafeRemoteMcpUrl(currentUrl, allowLocal, {
      lookup: opts?.lookup,
      requireHttpsExceptLoopback: true,
    });
    const res = await fetch(currentUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": REGISTRY_USER_AGENT,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REGISTRY_HTTP_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc || hop === MAX_REDIRECT_HOPS) {
        throw new Error(`Redirect MCP Registry (${res.status}) gagal diselesaikan.`);
      }
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(`MCP Registry HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
    }
    return await res.json();
  }
  throw new Error("Terlalu banyak redirect pada MCP Registry.");
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function parseInputField(raw: unknown): McpRegistryInputField | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const name = str(o.name);
  if (!name) return null;
  const def = typeof o.default === "string" ? o.default : undefined;
  const val = typeof o.value === "string" ? o.value : undefined;
  return {
    name,
    ...(str(o.description) ? { description: str(o.description) } : {}),
    isRequired: Boolean(o.isRequired ?? o.is_required),
    isSecret: Boolean(o.isSecret ?? o.is_secret),
    ...(def !== undefined ? { default: def } : {}),
    ...(val !== undefined ? { value: val } : {}),
  };
}

function parseArgument(raw: unknown): McpRegistryArgument | null {
  if (typeof raw === "string") {
    return { type: "positional", value: raw };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const type = str(o.type) ?? (str(o.name) ? "named" : "positional");
  return {
    type,
    ...(str(o.name) ? { name: str(o.name) } : {}),
    ...(typeof o.value === "string" ? { value: o.value } : {}),
    ...(typeof o.default === "string" ? { default: o.default } : {}),
    ...(str(o.description) ? { description: str(o.description) } : {}),
    ...(o.isRequired !== undefined || o.is_required !== undefined ? { isRequired: Boolean(o.isRequired ?? o.is_required) } : {}),
    ...(o.isSecret !== undefined || o.is_secret !== undefined ? { isSecret: Boolean(o.isSecret ?? o.is_secret) } : {}),
  };
}

function parsePackage(raw: unknown): McpRegistryPackage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const registryType = (str(o.registryType) ?? str(o.registry_type) ?? str(o.registry_name) ?? "").toLowerCase();
  const identifier = str(o.identifier) ?? str(o.name);
  if (!registryType || !identifier) return null;
  const rawEnv = o.environmentVariables ?? o.environment_variables;
  const envVars = Array.isArray(rawEnv) ? rawEnv.map(parseInputField).filter((x): x is McpRegistryInputField => !!x) : undefined;
  const rawRunArgs = o.runtimeArguments ?? o.runtime_arguments;
  const runtimeArguments = Array.isArray(rawRunArgs) ? rawRunArgs.map(parseArgument).filter((x): x is McpRegistryArgument => !!x) : undefined;
  const rawPkgArgs = o.packageArguments ?? o.package_arguments;
  const packageArguments = Array.isArray(rawPkgArgs) ? rawPkgArgs.map(parseArgument).filter((x): x is McpRegistryArgument => !!x) : undefined;
  const transportObj =
    o.transport && typeof o.transport === "object" && !Array.isArray(o.transport)
      ? {
          ...(str((o.transport as Record<string, unknown>).type) ? { type: str((o.transport as Record<string, unknown>).type) } : {}),
          ...(str((o.transport as Record<string, unknown>).url) ? { url: str((o.transport as Record<string, unknown>).url) } : {}),
        }
      : typeof o.transport === "string"
        ? { type: o.transport }
        : undefined;
  return {
    registryType,
    identifier,
    ...(str(o.version) ? { version: str(o.version) } : {}),
    ...(str(o.runtimeHint ?? o.runtime_hint) ? { runtimeHint: str(o.runtimeHint ?? o.runtime_hint) } : {}),
    ...(transportObj ? { transport: transportObj } : {}),
    ...(runtimeArguments?.length ? { runtimeArguments } : {}),
    ...(packageArguments?.length ? { packageArguments } : {}),
    ...(envVars?.length ? { environmentVariables: envVars } : {}),
  };
}

function parseRemote(raw: unknown): McpRegistryRemote | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const url = str(o.url);
  if (!url || !isValidHttpUrl(url)) return null;
  const type = (str(o.type) ?? str(o.transport_type) ?? "streamable-http").toLowerCase();
  const headers = Array.isArray(o.headers)
    ? o.headers.map(parseInputField).filter((x): x is McpRegistryInputField => !!x)
    : undefined;
  return {
    type,
    url,
    ...(headers?.length ? { headers } : {}),
  };
}

/** Parse a single `/v0.1/servers` envelope or raw `server.json` object into a normalized `McpRegistryServerEntry`. */
export function parseRegistryServerEntry(raw: unknown, registry: Pick<McpRegistryConfig, "id" | "name">): McpRegistryServerEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const envelope = raw as Record<string, unknown>;
  const serverObj =
    envelope.server && typeof envelope.server === "object" && !Array.isArray(envelope.server)
      ? (envelope.server as Record<string, unknown>)
      : envelope;
  const metaObj =
    envelope._meta && typeof envelope._meta === "object" && !Array.isArray(envelope._meta)
      ? (envelope._meta as Record<string, unknown>)
      : undefined;
  const officialMeta = (metaObj?.["io.modelcontextprotocol.registry/official"] ?? metaObj) as Record<string, unknown> | undefined;

  const name = str(serverObj.name);
  if (!name) return null;
  const version = str(serverObj.version) ?? "latest";
  const repoObj =
    serverObj.repository && typeof serverObj.repository === "object" && !Array.isArray(serverObj.repository)
      ? (serverObj.repository as Record<string, unknown>)
      : undefined;
  const repository = repoObj
    ? {
        ...(str(repoObj.url) ? { url: str(repoObj.url) } : {}),
        ...(str(repoObj.source) ? { source: str(repoObj.source) } : {}),
        ...(str(repoObj.id) ? { id: str(repoObj.id) } : {}),
      }
    : undefined;
  const packages = Array.isArray(serverObj.packages)
    ? serverObj.packages.map(parsePackage).filter((x): x is McpRegistryPackage => !!x)
    : [];
  const remotes = Array.isArray(serverObj.remotes)
    ? serverObj.remotes.map(parseRemote).filter((x): x is McpRegistryRemote => !!x)
    : [];

  return {
    name,
    ...(str(serverObj.title) ? { title: str(serverObj.title) } : {}),
    ...(str(serverObj.description) ? { description: str(serverObj.description) } : {}),
    version,
    ...(str(serverObj.websiteUrl ?? serverObj.website_url) ? { websiteUrl: str(serverObj.websiteUrl ?? serverObj.website_url) } : {}),
    ...(repository && Object.keys(repository).length ? { repository } : {}),
    packages,
    remotes,
    registryId: registry.id,
    registryName: registry.name,
    ...(officialMeta && typeof officialMeta.isLatest === "boolean" ? { isLatest: officialMeta.isLatest } : {}),
    ...(officialMeta && str(officialMeta.status) ? { status: str(officialMeta.status) } : {}),
    ...(officialMeta && str(officialMeta.updatedAt) ? { updatedAt: str(officialMeta.updatedAt) } : {}),
  };
}

/**
 * Search or browse MCP servers from the Official or a configured custom MCP Registry (`/v0.1/servers`).
 * Per `/v0.1/servers` API specification, `search` is only sent when trimmed query length >= 3;
 * shorter (1–2 char) queries fetch the list and filter client-side.
 */
export async function searchMcpRegistry(
  ctx: Ctx,
  opts: {
    query?: string;
    limit?: number;
    cursor?: string;
    registryId?: string;
    updatedSince?: string;
    allowLocalNetwork?: boolean;
    lookup?: RemoteUrlCheckOpts["lookup"];
  } = {}
): Promise<McpRegistrySearchResult> {
  const registry = resolveRegistry(ctx, opts.registryId);
  const limit = Math.max(1, Math.min(100, Math.floor(Number(opts.limit) || 24)));
  const trimmed = (opts.query ?? "").trim();

  const url = new URL(`${registry.baseUrl}/v0.1/servers`);
  url.searchParams.set("limit", String(limit));
  if (trimmed.length >= 3) {
    url.searchParams.set("search", trimmed);
  }
  if (opts.cursor && opts.cursor.trim()) {
    url.searchParams.set("cursor", opts.cursor.trim());
  }
  if (opts.updatedSince && opts.updatedSince.trim()) {
    url.searchParams.set("updated_since", opts.updatedSince.trim());
  }

  const raw = (await fetchRegistryJson(url.toString(), {
    allowLocalNetwork: opts.allowLocalNetwork,
    lookup: opts.lookup,
  })) as { servers?: unknown[]; metadata?: { nextCursor?: unknown; next_cursor?: unknown } } | null;

  const list = Array.isArray(raw?.servers) ? raw.servers : [];
  let servers = list
    .map((item) => parseRegistryServerEntry(item, registry))
    .filter((x): x is McpRegistryServerEntry => !!x);

  // Client-side filter for 1-2 character queries (API requires >= 3 chars for server-side search)
  if (trimmed.length > 0 && trimmed.length < 3) {
    const q = trimmed.toLowerCase();
    servers = servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.title?.toLowerCase().includes(q) ?? false) ||
        (s.description?.toLowerCase().includes(q) ?? false)
    );
  }

  const meta = raw?.metadata;
  const nextCursor = str(meta?.nextCursor ?? meta?.next_cursor) ?? null;
  return {
    servers,
    nextCursor,
    count: servers.length,
    registryId: registry.id,
    registryName: registry.name,
  };
}

/** Fetch a specific MCP server version (or `"latest"`) from the configured MCP Registry. */
export async function getMcpRegistryServer(
  ctx: Ctx,
  serverName: string,
  version = "latest",
  registryId?: string,
  opts?: { allowLocalNetwork?: boolean; lookup?: RemoteUrlCheckOpts["lookup"] }
): Promise<McpRegistryServerEntry> {
  const cleanName = serverName.trim();
  if (!cleanName || /[\0\r\n]/.test(cleanName)) {
    throw new Error("Nama server MCP tidak valid.");
  }
  const cleanVersion = (version || "latest").trim() || "latest";
  if (/[\0\r\n]/.test(cleanVersion)) {
    throw new Error("Versi server MCP tidak valid.");
  }
  const registry = resolveRegistry(ctx, registryId);
  const url = `${registry.baseUrl}/v0.1/servers/${encodeURIComponent(cleanName)}/versions/${encodeURIComponent(cleanVersion)}`;
  const raw = await fetchRegistryJson(url, opts);
  const entry = parseRegistryServerEntry(raw, registry);
  if (!entry) throw new Error(`Metadata server '${cleanName}@${cleanVersion}' tidak valid.`);
  return entry;
}

function deriveServerId(name: string, explicitId?: string): string {
  const raw = (explicitId?.trim() || name.trim())
    .replace(/\//g, "-")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return raw || "mcp-server";
}

function serializeArguments(args?: McpRegistryArgument[]): string[] {
  if (!args?.length) return [];
  const out: string[] = [];
  for (const a of args) {
    const val = a.value ?? a.default;
    if (a.type === "named" && a.name) {
      out.push(a.name);
      if (val !== undefined && val !== "") out.push(val);
    } else if (val !== undefined && val !== "") {
      out.push(val);
    }
  }
  return out;
}

/**
 * Convert an MCP Registry `server.json` entry into an install preview containing:
 * - Draft `McpServerConfig` (`npm` -> `npx`, `pypi` -> `uvx`, `oci` -> `docker run -i --rm`, `remotes` -> `http`/`sse`)
 * - Declared `envVars` and `headers` (with `isSecret`, `isRequired`, `default`)
 * - Keychain secret key pointers (`secret:mcp:<serverId>:<key>`) so secrets are never written plaintext.
 */
export function mapRegistryServerToConfig(
  entry: McpRegistryServerEntry,
  opts: {
    selectedPackageIndex?: number;
    selectedRemoteIndex?: number;
    envValues?: Record<string, string>;
    headerValues?: Record<string, string>;
    scope?: McpScope;
    serverId?: string;
  } = {}
): McpRegistryInstallPreview {
  const serverId = deriveServerId(entry.name, opts.serverId);
  const serverName = entry.title || entry.name;
  const scope: McpScope = opts.scope === "project" ? "project" : "global";
  const warnings: string[] = [];
  const secretKeys: { kind: "env" | "header"; name: string; secretKey: string }[] = [];

  const useRemote =
    opts.selectedRemoteIndex !== undefined ||
    (opts.selectedPackageIndex === undefined && entry.packages.length === 0 && entry.remotes.length > 0);

  if (useRemote) {
    const remoteIdx = opts.selectedRemoteIndex ?? Math.max(0, entry.remotes.findIndex((r) => r.type === "streamable-http"));
    const remote = entry.remotes[remoteIdx] ?? entry.remotes[0];
    if (!remote) {
      throw new Error(`Server '${entry.name}' tidak memiliki endpoint remote maupun paket yang dapat dipasang.`);
    }
    const transport: McpTransport = remote.type === "sse" ? "sse" : "http";
    const declaredHeaders = remote.headers ?? [];
    const headers: Record<string, string> = {};
    const declaredNames = new Set<string>();

    for (const h of declaredHeaders) {
      declaredNames.add(h.name);
      const supplied = opts.headerValues?.[h.name];
      if (h.isSecret) {
        const secretKey = `mcp:${serverId}:${h.name}`;
        secretKeys.push({ kind: "header", name: h.name, secretKey });
        if (h.isRequired || (supplied && supplied.trim())) {
          headers[h.name] = `secret:${secretKey}`;
        }
      } else {
        const val = supplied ?? h.value ?? h.default;
        if (val !== undefined && val !== "") headers[h.name] = val;
      }
    }
    for (const [k, v] of Object.entries(opts.headerValues ?? {})) {
      if (!declaredNames.has(k) && v.trim()) headers[k] = v;
    }

    const config = sanitizeMcpServer(
      {
        id: serverId,
        name: serverName,
        transport,
        enabled: true,
        scope,
        url: remote.url,
        ...(Object.keys(headers).length ? { headers } : {}),
      },
      scope
    );
    if (!config) throw new Error(`Konfigurasi remote MCP '${entry.name}' tidak valid.`);

    return {
      serverId,
      serverName,
      version: entry.version,
      ...(entry.description ? { description: entry.description } : {}),
      sourceKind: "remote",
      transport,
      config,
      envVars: [],
      headers: declaredHeaders,
      secretKeys,
      warnings,
    };
  }

  const preferredIdx =
    opts.selectedPackageIndex ??
    Math.max(
      0,
      entry.packages.findIndex((p) => p.registryType === "npm" || p.registryType === "pypi" || p.registryType === "oci")
    );
  const pkg = entry.packages[preferredIdx] ?? entry.packages[0];
  if (!pkg) {
    throw new Error(`Server '${entry.name}' tidak memiliki paket maupun endpoint remote.`);
  }

  const declaredEnv = pkg.environmentVariables ?? [];
  const env: Record<string, string> = {};
  const declaredEnvNames = new Set<string>();
  for (const ev of declaredEnv) {
    declaredEnvNames.add(ev.name);
    const supplied = opts.envValues?.[ev.name];
    if (ev.isSecret) {
      const secretKey = `mcp:${serverId}:${ev.name}`;
      secretKeys.push({ kind: "env", name: ev.name, secretKey });
      if (ev.isRequired || (supplied && supplied.trim())) {
        env[ev.name] = `secret:${secretKey}`;
      }
    } else {
      const val = supplied ?? ev.value ?? ev.default;
      if (val !== undefined && val !== "") env[ev.name] = val;
    }
  }
  for (const [k, v] of Object.entries(opts.envValues ?? {})) {
    if (!declaredEnvNames.has(k) && v.trim()) env[k] = v;
  }

  const runtimeArgs = serializeArguments(pkg.runtimeArguments);
  const pkgArgs = serializeArguments(pkg.packageArguments);
  const regType = pkg.registryType.toLowerCase();

  let command: string;
  let args: string[];

  if (regType === "npm") {
    command = pkg.runtimeHint || "npx";
    const hasExplicitVer = pkg.identifier.indexOf("@", 1) > 0;
    const spec = pkg.version && !hasExplicitVer ? `${pkg.identifier}@${pkg.version}` : pkg.identifier;
    args = command === "npx" ? ["-y", ...runtimeArgs, spec, ...pkgArgs] : [...runtimeArgs, spec, ...pkgArgs];
  } else if (regType === "pypi") {
    command = pkg.runtimeHint || "uvx";
    const spec = pkg.version && !pkg.identifier.includes("==") ? `${pkg.identifier}==${pkg.version}` : pkg.identifier;
    args = [...runtimeArgs, spec, ...pkgArgs];
  } else if (regType === "oci") {
    command = pkg.runtimeHint || "docker";
    const hasTagOrDigest = pkg.identifier.includes(":") || pkg.identifier.includes("@");
    const image = pkg.version && !hasTagOrDigest ? `${pkg.identifier}:${pkg.version}` : pkg.identifier;
    const envFlags: string[] = [];
    for (const key of Object.keys(env)) {
      envFlags.push("-e", key);
    }
    args = ["run", "-i", "--rm", ...envFlags, ...runtimeArgs, image, ...pkgArgs];
  } else {
    command = pkg.runtimeHint || regType;
    args = [...runtimeArgs, pkg.identifier, ...pkgArgs];
    warnings.push(`Tipe paket '${pkg.registryType}' mungkin memerlukan runtime manual (${command}).`);
  }

  const config = sanitizeMcpServer(
    {
      id: serverId,
      name: serverName,
      transport: "stdio",
      enabled: true,
      scope,
      command,
      args,
      ...(Object.keys(env).length ? { env } : {}),
    },
    scope
  );
  if (!config) throw new Error(`Konfigurasi paket MCP '${entry.name}' tidak valid.`);

  return {
    serverId,
    serverName,
    version: entry.version,
    ...(entry.description ? { description: entry.description } : {}),
    sourceKind: "package",
    registryType: pkg.registryType,
    transport: "stdio",
    config,
    envVars: declaredEnv,
    headers: [],
    secretKeys,
    warnings,
  };
}
