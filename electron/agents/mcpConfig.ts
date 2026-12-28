// Konfigurasi & penyimpanan server MCP (global & per-project), resolusi rahasia env/headers,
// serta instalasi dari galeri MCP.

import { createHash } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { writeAtomic } from "../fsOps";
import { getSecret, setSecret } from "../secrets";
import { recordSecurityAudit } from "../security";
import { isTrustedWorkspace, type Ctx } from "../util";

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

export type DnsLookupFn = (hostname: string) => Promise<{ address: string; family?: number }[]>;

export interface RemoteUrlCheckOpts {
  requireHttpsExceptLoopback?: boolean;
  lookup?: DnsLookupFn;
}

export interface RemoteUrlCheckResult {
  ok: boolean;
  reason?: string;
}

type IpClass = "blocked" | "loopback" | "private" | "public";

const BLOCKED_METADATA_HOSTS = new Set([
  "0.0.0.0",
  "::",
  "0:0:0:0:0:0:0:0",
  "100.100.100.200",
  "fd00:ec2::254",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function normalizeHostname(rawHost: string): string {
  return rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    val = ((val << 8) | n) >>> 0;
  }
  return val;
}

function ipv4InCidr(ip: number, base: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ip & mask) === (base & mask);
}

function classifyIpv4Number(v4: number): IpClass {
  // 0.0.0.0/8 (unspecified / this network)
  if (ipv4InCidr(v4, 0x00000000, 8)) return "blocked";
  // 169.254.0.0/16 (link-local / cloud instance metadata)
  if (ipv4InCidr(v4, 0xa9fe0000, 16)) return "blocked";
  // 100.100.100.200/32 (Alibaba Cloud metadata)
  if (v4 === 0x646464c8) return "blocked";
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  if (ipv4InCidr(v4, 0xe0000000, 4) || ipv4InCidr(v4, 0xf0000000, 4)) return "blocked";
  // 127.0.0.0/8 (loopback)
  if (ipv4InCidr(v4, 0x7f000000, 8)) return "loopback";
  // Private LAN CIDRs: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
  if (ipv4InCidr(v4, 0x0a000000, 8)) return "private";
  if (ipv4InCidr(v4, 0xac100000, 12)) return "private";
  if (ipv4InCidr(v4, 0xc0a80000, 16)) return "private";
  return "public";
}

function parseIpv6(raw: string): number[] | null {
  const ip = raw.split("%")[0].toLowerCase();
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function classifyIpAddress(rawIp: string): IpClass {
  const ip = normalizeHostname(rawIp);
  const v4 = parseIpv4(ip);
  if (v4 !== null) return classifyIpv4Number(v4);
  const g = parseIpv6(ip);
  if (!g) return "blocked";

  const allZero = g.every((x) => x === 0);
  if (allZero) return "blocked";
  const isLoopback = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
  if (isLoopback) return "loopback";

  // IPv4-mapped IPv6 (::ffff:a.b.c.d) or NAT64 well-known prefix (64:ff9b::/96)
  const isV4Mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
  const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  const isV4Compat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  if (isV4Mapped || isNat64 || isV4Compat) {
    return classifyIpv4Number(((g[6] << 16) | g[7]) >>> 0);
  }

  // AWS EC2 IPv6 metadata fd00:ec2::254 (ALWAYS blocked, even when allowLocalNetwork=true)
  if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0x0254) {
    return "blocked";
  }
  // Link-local fe80::/10 & multicast ff00::/8
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00) return "blocked";
  // Unique Local Address fc00::/7 (private IPv6 LAN)
  if ((g[0] & 0xfe00) === 0xfc00) return "private";
  return "public";
}

function isLocalhostName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost");
}

/**
 * Validate a Remote MCP / OAuth / Registry URL with DNS resolution + IP CIDR checks:
 * - Always blocks cloud metadata & link-local/unspecified targets.
 * - Allows loopback (127.0.0.1, localhost, ::1) by default for v4.0.0 compatibility.
 * - Blocks private LAN CIDRs (10/8, 172.16/12, 192.168/16, fc00::/7) unless allowLocalNetwork === true.
 */
export async function checkRemoteMcpUrl(
  rawUrl: string,
  allowLocalNetwork = false,
  opts?: RemoteUrlCheckOpts
): Promise<RemoteUrlCheckResult> {
  if (!isValidHttpUrl(rawUrl)) {
    return { ok: false, reason: "URL HTTP(S) tidak valid." };
  }
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "URL tidak dapat diparsing." };
  }
  const host = normalizeHostname(u.hostname);
  if (!host) return { ok: false, reason: "Hostname kosong." };

  if (BLOCKED_METADATA_HOSTS.has(host) || host.endsWith(".metadata.google.internal")) {
    return { ok: false, reason: `Host metadata/terlarang diblokir oleh kebijakan SSRF (${host}).` };
  }

  const checkIpClass = (cls: IpClass, addrLabel: string): RemoteUrlCheckResult | null => {
    if (cls === "blocked") {
      return { ok: false, reason: `Alamat IP metadata/terlarang diblokir oleh kebijakan SSRF (${addrLabel}).` };
    }
    if (cls === "private" && !allowLocalNetwork) {
      return { ok: false, reason: `Alamat jaringan lokal privat (${addrLabel}) diblokir. Aktifkan allowLocalNetwork untuk mengizinkan.` };
    }
    if (opts?.requireHttpsExceptLoopback && u.protocol !== "https:" && cls !== "loopback") {
      return { ok: false, reason: `HTTPS wajib digunakan untuk endpoint non-loopback (${addrLabel}).` };
    }
    return null;
  };

  if (net.isIP(host) !== 0) {
    const cls = classifyIpAddress(host);
    const err = checkIpClass(cls, host);
    return err ?? { ok: true };
  }

  if (isLocalhostName(host) && !opts?.lookup) {
    return { ok: true };
  }

  let resolved: { address: string; family?: number }[];
  try {
    resolved = opts?.lookup
      ? await opts.lookup(host)
      : await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    return { ok: false, reason: `Gagal menyelesaikan DNS untuk host '${host}'.` };
  }
  if (!Array.isArray(resolved) || resolved.length === 0) {
    return { ok: false, reason: `DNS tidak mengembalikan alamat untuk host '${host}'.` };
  }
  for (const entry of resolved) {
    const addr = entry?.address;
    if (!addr || net.isIP(normalizeHostname(addr)) === 0) {
      return { ok: false, reason: `Hasil DNS tidak valid untuk host '${host}'.` };
    }
    const cls = classifyIpAddress(addr);
    const err = checkIpClass(cls, addr);
    if (err) return err;
  }
  return { ok: true };
}

export async function isSafeRemoteMcpUrl(
  rawUrl: string,
  allowLocalNetwork = false,
  opts?: RemoteUrlCheckOpts
): Promise<boolean> {
  const res = await checkRemoteMcpUrl(rawUrl, allowLocalNetwork, opts);
  return res.ok;
}

export async function assertSafeRemoteMcpUrl(
  rawUrl: string,
  allowLocalNetwork = false,
  opts?: RemoteUrlCheckOpts
): Promise<void> {
  const res = await checkRemoteMcpUrl(rawUrl, allowLocalNetwork, opts);
  if (!res.ok) {
    throw new Error(res.reason || "URL server MCP diblokir oleh kebijakan keamanan SSRF.");
  }
}

function sanitizeMcpOAuthMeta(raw: unknown): McpOAuthMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const enabled = Boolean(o.enabled);
  const out: McpOAuthMeta = { enabled };
  if (typeof o.resourceMetadataUrl === "string" && isValidHttpUrl(o.resourceMetadataUrl.trim())) {
    out.resourceMetadataUrl = o.resourceMetadataUrl.trim();
  }
  if (typeof o.authorizationServer === "string" && isValidHttpUrl(o.authorizationServer.trim())) {
    out.authorizationServer = o.authorizationServer.trim();
  }
  if (typeof o.clientId === "string" && o.clientId.trim()) {
    out.clientId = o.clientId.trim().slice(0, 256);
  }
  if (Array.isArray(o.scopes)) {
    const scopes = o.scopes
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((s) => s.trim().slice(0, 128))
      .slice(0, 32);
    if (scopes.length) out.scopes = scopes;
  }
  if (o.redirectMode === "loopback" || o.redirectMode === "uri") {
    out.redirectMode = o.redirectMode;
  }
  if (typeof o.accountLabel === "string" && o.accountLabel.trim()) {
    out.accountLabel = o.accountLabel.trim().slice(0, 128);
  }
  if (typeof o.tokenExpiresAt === "number" && Number.isFinite(o.tokenExpiresAt) && o.tokenExpiresAt > 0) {
    out.tokenExpiresAt = Math.floor(o.tokenExpiresAt);
  }
  return out;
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
  const oauth = sanitizeMcpOAuthMeta(raw.oauth);
  const allowLocalNetwork = raw.allowLocalNetwork === true ? true : undefined;
  return {
    id,
    name,
    transport,
    enabled,
    scope,
    url,
    headers: cleanMap(raw.headers),
    ...(oauth ? { oauth } : {}),
    ...(allowLocalNetwork ? { allowLocalNetwork } : {}),
  };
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
  if (ctx && !isTrustedWorkspace(ctx, root)) return [];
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

const SENSITIVE_MCP_KEY_RE = /(?:^|[_-])(auth(?:orization)?|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|password|passwd|credential|cookie|session[_-]?key)(?:$|[_-])/i;
const SENSITIVE_MCP_VAL_RE = /^(?:Bearer\s+\S{8,}|Basic\s+[A-Za-z0-9+/=]{8,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/;

function scopedMcpSecretKey(serverId: string, keyName: string, scope: "global" | "project", root?: string | null): string {
  const safeId = serverId.replace(/[^\w.-]/g, "_").slice(0, 64);
  const safeKey = keyName.replace(/[^\w.-]/g, "_").slice(0, 64);
  const scopeTag = scope === "project" && root ? `project:${createHash("sha256").update(path.resolve(root)).digest("hex").slice(0, 12)}` : "global";
  return `mcp:${scopeTag}:${safeId}:${safeKey}`.slice(0, 195);
}

function migrateSensitiveRecord(
  ctx: Ctx | undefined,
  serverId: string,
  map: Record<string, string> | undefined,
  scope: "global" | "project",
  root?: string | null
): Record<string, string> | undefined {
  if (!map || !ctx) return map;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === "string" && v.trim() && !v.startsWith("secret:") && (SENSITIVE_MCP_KEY_RE.test(k) || SENSITIVE_MCP_VAL_RE.test(v.trim()))) {
      const secretKey = scopedMcpSecretKey(serverId, k, scope, root);
      try {
        setSecret(ctx, secretKey, v);
        out[k] = `secret:${secretKey}`;
        continue;
      } catch {
        throw new Error(`Gagal menyimpan rahasia MCP "${k}" ke OS Keychain (penulisan plaintext ke mcp.json dibatalkan).`);
      }
    }
    out[k] = v;
  }
  return out;
}

function migrateServerSecrets(ctx: Ctx | undefined, server: McpServerConfig, root?: string | null): McpServerConfig {
  if (!ctx) return server;
  const scope = server.scope === "project" ? "project" : "global";
  if (server.transport === "stdio") {
    return { ...server, env: migrateSensitiveRecord(ctx, server.id, server.env, scope, root) };
  }
  return { ...server, headers: migrateSensitiveRecord(ctx, server.id, server.headers, scope, root) };
}

export async function writeGlobalMcpServers(ctx: Ctx, raw: Partial<McpServerConfig>[]): Promise<McpServerConfig[]> {
  const servers = raw
    .map((s) => sanitizeMcpServer(s, "global"))
    .filter((s): s is McpServerConfig => !!s)
    .map((s) => migrateServerSecrets(ctx, s));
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
  const servers = raw
    .map((s) => sanitizeMcpServer(s, "project"))
    .filter((s): s is McpServerConfig => !!s)
    .map((s) => migrateServerSecrets(ctx, s, root));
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
    headers?: Record<string, string>;
    secretHeaders?: Record<string, string>;
    oauth?: McpOAuthMeta;
    allowLocalNetwork?: boolean;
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
  const mergedHeaders: Record<string, string> = { ...(opts.headers ?? {}) };
  const pendingSecrets: { key: string; value: string }[] = [];
  for (const [k, v] of Object.entries(opts.secretEnv ?? {})) {
    if (!v.trim()) continue;
    const secretKey = `mcp:${opts.id}:${k}`;
    pendingSecrets.push({ key: secretKey, value: v.trim() });
    mergedEnv[k] = `secret:${secretKey}`;
  }
  for (const [k, v] of Object.entries(opts.secretHeaders ?? {})) {
    if (!v.trim()) continue;
    const secretKey = `mcp:${opts.id}:${k}`;
    pendingSecrets.push({ key: secretKey, value: v.trim() });
    mergedHeaders[k] = `secret:${secretKey}`;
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
      headers: Object.keys(mergedHeaders).length ? mergedHeaders : undefined,
      oauth: opts.oauth,
      allowLocalNetwork: opts.allowLocalNetwork,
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
 * Dipertahankan sinkron untuk kompatibilitas penuh dengan pemanggil & test v4.0.0.
 */
export function mcpServersForAcp(ctx: Ctx, cwd?: string | null): Record<string, unknown>[] {
  const workspaceTrusted = Boolean(cwd && isTrustedWorkspace(ctx, cwd));
  const secretCtx = workspaceTrusted ? ctx : undefined;
  const out: Record<string, unknown>[] = [];
  for (const s of loadMcpServers(ctx, cwd)) {
    if (!s.enabled) continue;
    if (s.transport === "stdio" && s.command) {
      out.push({
        name: s.name || s.id,
        command: s.command,
        args: s.args ?? [],
        env: Object.entries(resolveServerEnv(secretCtx, s.env)).map(([name, value]) => ({ name, value })),
      });
    } else if ((s.transport === "http" || s.transport === "sse") && s.url) {
      out.push({
        type: s.transport,
        name: s.name || s.id,
        url: s.url,
        headers: Object.entries(resolveServerEnv(secretCtx, s.headers)).map(([name, value]) => ({ name, value })),
      });
    }
  }
  return out;
}

/**
 * Format asinkron server MCP untuk ACP `session/new` dengan injeksi OAuth 2.1 Bearer token
 * (refresh otomatis bila kadaluwarsa, hanya untuk workspace terpercaya).
 */
export async function resolveMcpServersForAcp(ctx: Ctx, cwd?: string | null): Promise<Record<string, unknown>[]> {
  const workspaceTrusted = Boolean(cwd && isTrustedWorkspace(ctx, cwd));
  const secretCtx = workspaceTrusted ? ctx : undefined;
  const servers = loadMcpServers(ctx, cwd);
  const out: Record<string, unknown>[] = [];
  let oauthMod: typeof import("./mcpOAuth") | null = null;

  for (const s of servers) {
    if (!s.enabled) continue;
    if (s.transport === "stdio" && s.command) {
      out.push({
        name: s.name || s.id,
        command: s.command,
        args: s.args ?? [],
        env: Object.entries(resolveServerEnv(secretCtx, s.env)).map(([name, value]) => ({ name, value })),
      });
    } else if ((s.transport === "http" || s.transport === "sse") && s.url) {
      const headers = resolveServerEnv(secretCtx, s.headers);
      if (s.oauth?.enabled && workspaceTrusted) {
        if (!oauthMod) oauthMod = await import("./mcpOAuth");
        const token = await oauthMod.getMcpOAuthAccessToken(ctx, s).catch(() => null);
        if (token) {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === "authorization") delete headers[k];
          }
          headers.Authorization = `Bearer ${token}`;
        }
      }
      out.push({
        type: s.transport,
        name: s.name || s.id,
        url: s.url,
        headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      });
    }
  }
  return out;
}
