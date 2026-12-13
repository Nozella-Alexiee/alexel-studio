// Konfigurasi & penyimpanan server MCP (global & per-project), resolusi rahasia env/headers,
// serta instalasi dari galeri MCP.

import fs from "node:fs";
import path from "node:path";
import { writeAtomic } from "../fsOps";
import { getSecret, setSecret } from "../secrets";
import { recordSecurityAudit } from "../security";
import { isTrustedWorkspace, type Ctx } from "../util";
import { isTrustedWorkspaceOrWorktree } from "./worktree";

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

const VALID_ID = /^[A-Za-z0-9._-]{1,64}$/;
const VALID_TRANSPORTS = new Set<McpTransport>(["stdio", "http", "sse"]);

export function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function sanitizeMcpServer(raw: Partial<McpServerConfig>, defaultScope: McpScope = "global"): McpServerConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" && VALID_ID.test(raw.id.trim()) ? raw.id.trim() : "";
  if (!id) return null;
  const transport: McpTransport = VALID_TRANSPORTS.has(raw.transport as McpTransport) ? (raw.transport as McpTransport) : "stdio";
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 100) : id;
  const enabled = raw.enabled !== false;
  const scope: McpScope = raw.scope === "project" || raw.scope === "global" ? raw.scope : defaultScope;
  const cleanMap = (m: unknown): Record<string, string> | undefined => {
    if (!m || typeof m !== "object" || Array.isArray(m)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(m)) {
      if (typeof k === "string" && k.trim() && typeof v === "string") out[k.trim()] = v;
    }
    return Object.keys(out).length ? out : undefined;
  };
  if (transport === "stdio") {
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    if (!command) return null;
    const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === "string").slice(0, 100) : [];
    const cwd = typeof raw.cwd === "string" && raw.cwd.trim() ? raw.cwd.trim() : undefined;
    return { id, name, transport, enabled, scope, command, args, env: cleanMap(raw.env), cwd };
  }
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!isValidHttpUrl(url)) return null;
  return { id, name, transport, enabled, scope, url, headers: cleanMap(raw.headers) };
}

function parseServerList(jsonText: string, scope: McpScope): McpServerConfig[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const out: McpServerConfig[] = [];
  const seen = new Set<string>();
  const push = (item: Partial<McpServerConfig>) => {
    const s = sanitizeMcpServer(item, scope);
    if (s && !seen.has(s.id)) {
      seen.add(s.id);
      out.push(s);
    }
  };
  if (Array.isArray(parsed)) {
    for (const it of parsed) push(it as Partial<McpServerConfig>);
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as { servers?: unknown; mcpServers?: Record<string, unknown> };
    if (Array.isArray(obj.servers)) {
      for (const it of obj.servers) push(it as Partial<McpServerConfig>);
    } else if (obj.mcpServers && typeof obj.mcpServers === "object") {
      for (const [id, v] of Object.entries(obj.mcpServers)) {
        if (v && typeof v === "object") {
          const item = v as Partial<McpServerConfig> & { type?: unknown };
          const explicitTransport =
            item.transport ?? (item.type === "sse" || item.type === "http" || item.type === "stdio" ? item.type : undefined);
          push({ ...item, id, transport: explicitTransport ?? (item.url ? "http" : "stdio") });
        }
      }
    }
  }
  return out;
}

const globalMcpPath = (ctx: Ctx) => path.join(ctx.userData, "mcp.json");
const projectMcpPath = (root: string) => path.join(path.resolve(root), ".alexel", "mcp.json");

export function loadGlobalMcpServers(ctx: Ctx): McpServerConfig[] {
  try {
    return parseServerList(fs.readFileSync(globalMcpPath(ctx), "utf8"), "global");
  } catch {
    return [];
  }
}

export function loadProjectMcpServers(root?: string | null, ctx?: Ctx): McpServerConfig[] {
  if (!root || !fs.existsSync(root)) return [];
  if (ctx && !isTrustedWorkspaceOrWorktree(ctx, root)) return [];
  try {
    return parseServerList(fs.readFileSync(projectMcpPath(root), "utf8"), "project");
  } catch {
    return [];
  }
}

/** Gabungan server MCP global + per-project (server project menimpa id yang sama hanya pada workspace tepercaya). */
export function loadMcpServers(ctx: Ctx, root?: string | null): McpServerConfig[] {
  const map = new Map<string, McpServerConfig>();
  for (const s of loadGlobalMcpServers(ctx)) map.set(s.id, s);
  for (const s of loadProjectMcpServers(root, ctx)) map.set(s.id, s);
  return [...map.values()];
}

/** Resolve pointer `"secret:..."` dari OS Keychain untuk `env` maupun HTTP/SSE `headers`. */
export function resolveServerEnv(ctx: Ctx | undefined, env?: Record<string, string>): Record<string, string> {
  if (!env) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string" && v.startsWith("secret:")) {
      if (!ctx) continue;
      const val = getSecret(ctx, v.slice(7));
      if (val != null && val !== "") out[k] = val;
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function writeGlobalMcpServers(ctx: Ctx, raw: Partial<McpServerConfig>[]): Promise<McpServerConfig[]> {
  const servers = raw.map((s) => sanitizeMcpServer(s, "global")).filter((s): s is McpServerConfig => !!s);
  await writeAtomic(globalMcpPath(ctx), JSON.stringify({ servers }, null, 2) + "\n");
  try {
    recordSecurityAudit(ctx, { category: "mcp", action: "save_global_mcp", target: `${servers.length} server`, decision: "allowed" });
  } catch {
    /* abaikan jika userData tidak tersedia di uji minimal */
  }
  return servers;
}

export async function writeProjectMcpServers(root: string, raw: Partial<McpServerConfig>[], ctx?: Ctx): Promise<McpServerConfig[]> {
  if (!root || !fs.existsSync(root)) throw new Error("Folder project tidak ditemukan.");
  if (ctx && !isTrustedWorkspace(ctx, root)) {
    try {
      recordSecurityAudit(ctx, { category: "mcp", action: "save_project_mcp", target: root, decision: "denied", detail: "Workspace belum dipercaya" });
    } catch {
      /* abaikan */
    }
    throw new Error("Folder workspace belum dipercaya untuk menyimpan konfigurasi MCP proyek.");
  }
  const servers = raw.map((s) => sanitizeMcpServer(s, "project")).filter((s): s is McpServerConfig => !!s);
  await writeAtomic(projectMcpPath(root), JSON.stringify({ servers }, null, 2) + "\n");
  if (ctx) {
    try {
      recordSecurityAudit(ctx, { category: "mcp", action: "save_project_mcp", target: root, decision: "allowed", detail: `${servers.length} server` });
    } catch {
      /* abaikan */
    }
  }
  return servers;
}

export async function prepareGalleryInstall(
  ctx: Ctx,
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
  }
): Promise<McpServerConfig[]> {
  if (opts.scope === "project") {
    if (!root || !fs.existsSync(root)) throw new Error("Folder project tidak ditemukan.");
    if (!isTrustedWorkspace(ctx, root)) {
      try {
        recordSecurityAudit(ctx, { category: "mcp", action: "save_project_mcp", target: root, decision: "denied", detail: "Workspace belum dipercaya" });
      } catch {
        /* abaikan */
      }
      throw new Error("Folder workspace belum dipercaya untuk menyimpan konfigurasi MCP proyek.");
    }
  }
  const mergedEnv: Record<string, string> = { ...(opts.env ?? {}) };
  const pendingSecrets: { key: string; value: string }[] = [];
  for (const [k, v] of Object.entries(opts.secretEnv ?? {})) {
    if (!v.trim()) continue;
    const secretKey = `mcp:${opts.id}:${k}`;
    pendingSecrets.push({ key: secretKey, value: v.trim() });
    mergedEnv[k] = `secret:${secretKey}`;
  }
  const candidate = sanitizeMcpServer(
    {
      id: opts.id,
      name: opts.name,
      transport: opts.transport,
      enabled: true,
      scope: opts.scope,
      command: opts.command,
      args: opts.args,
      url: opts.url,
      env: Object.keys(mergedEnv).length ? mergedEnv : undefined,
    },
    opts.scope
  );
  if (!candidate) throw new Error("Konfigurasi MCP tidak valid.");
  for (const sec of pendingSecrets) {
    setSecret(ctx, sec.key, sec.value);
  }
  const existing = opts.scope === "project" ? loadProjectMcpServers(root!, ctx) : loadGlobalMcpServers(ctx);
  const next = existing.filter((s) => s.id !== candidate.id);
  next.push(candidate);
  return next;
}

/**
 * Format server MCP untuk ACP `session/new` (`mcpServers`).
 * Hanya server aktif (`enabled !== false`) yang diteruskan.
 */
export function mcpServersForAcp(ctx: Ctx, cwd?: string | null): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const s of loadMcpServers(ctx, cwd)) {
    if (!s.enabled) continue;
    if (s.transport === "stdio" && s.command) {
      out.push({
        name: s.name || s.id,
        command: s.command,
        args: s.args ?? [],
        env: Object.entries(resolveServerEnv(ctx, s.env)).map(([name, value]) => ({ name, value })),
      });
    } else if ((s.transport === "http" || s.transport === "sse") && s.url) {
      out.push({
        type: s.transport,
        name: s.name || s.id,
        url: s.url,
        headers: Object.entries(resolveServerEnv(ctx, s.headers)).map(([name, value]) => ({ name, value })),
      });
    }
  }
  return out;
}
