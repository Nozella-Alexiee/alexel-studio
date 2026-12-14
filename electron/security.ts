// Pusat Keamanan & Kepercayaan (Security & Trust Center) di main process:
// Mengagregasi status otoritatif workspace trust, extension trust & domain allowlist,
// cakupan server MCP & token OAuth non-rahasia, plugin agen terpasang,
// integritas updater (SHA-512 + Ed25519), status OS keychain, serta log audit izin persisten.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadGlobalMcpServers, loadProjectMcpServers, type McpServerConfig } from "./agents/mcp";
import { getMcpOAuthStatus } from "./agents/mcpOAuth";
import { listInstalledPlugins } from "./agents/plugins";
import { extList } from "./extensions";
import { secretSummary } from "./secrets";
import { updaterSecurityStatus } from "./updateFeed";
import { getExtCapabilities, isTrustedExtension, isTrustedWorkspace, readTrustedExts, readTrustedFolders, type Ctx, type ExtCapability } from "./util";

export type SecurityAuditCategory = "trust" | "extension" | "mcp" | "agent" | "updater" | "secret";
export type SecurityAuditDecision = "allowed" | "denied" | "revoked" | "info";

export interface SecurityAuditEntry {
  id: string;
  ts: number;
  category: SecurityAuditCategory;
  action: string;
  target: string;
  decision: SecurityAuditDecision;
  detail?: string;
}

export interface SecurityAuditInput {
  category: SecurityAuditCategory;
  action: string;
  target: string;
  decision: SecurityAuditDecision;
  detail?: string;
}

export interface SecurityMcpOAuthTokenSummary {
  serverId: string;
  serverName: string;
  scope: "global" | "project";
  accountLabel?: string;
  scopes: string[];
  expiresAt?: number;
  connected: boolean;
  expired: boolean;
  authorizationServer?: string;
}

export interface SecurityPluginSummary {
  id: string;
  name: string;
  version: string;
  scope: "global" | "project";
  hasScripts: boolean;
  scriptsApproved: boolean;
  hasHooks: boolean;
  hookCount: number;
  skillCount: number;
  commandCount: number;
  mcpCount: number;
}

export interface SecurityPluginsStatus {
  count: number;
  globalCount: number;
  projectCount: number;
  withScriptsCount: number;
  withHooksCount: number;
  items: SecurityPluginSummary[];
}

export interface SecurityStatus {
  trustedFolders: string[];
  trustedExts: string[];
  extNetworkAllowlist: Record<string, string[]>;
  currentRoot: string | null;
  currentRootTrusted: boolean;
  installedCodeExts: {
    id: string;
    name: string;
    version: string;
    publisher: string;
    trusted: boolean;
    capabilities: ExtCapability[];
  }[];
  mcp: {
    global: McpServerConfig[];
    project: McpServerConfig[];
    projectTrusted: boolean;
    projectHasFile: boolean;
  };
  mcpOAuthTokens: SecurityMcpOAuthTokenSummary[];
  plugins: SecurityPluginsStatus;
  updater: {
    sha512: boolean;
    ed25519Configured: boolean;
    pubKeyFingerprint: string | null;
  };
  keychain: {
    persistent: boolean;
    count: number;
  };
  auditLog: SecurityAuditEntry[];
}

const MAX_AUDIT_ENTRIES = 200;
const VALID_CATEGORIES = new Set<SecurityAuditCategory>(["trust", "extension", "mcp", "agent", "updater", "secret"]);
const VALID_DECISIONS = new Set<SecurityAuditDecision>(["allowed", "denied", "revoked", "info"]);

const auditFile = (ctx: Ctx) => path.join(ctx.userData, "security-audit.json");
const clip = (s: unknown, max: number) => String(s ?? "").replace(/[\r\n\0]+/g, " ").trim().slice(0, max);

function readNetworkAllowlist(ctx: Ctx): Record<string, string[]> {
  if (!ctx.userData) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ctx.userData, "settings.json"), "utf8")) as { extNetworkAllowlist?: unknown };
    const map = raw?.extNetworkAllowlist;
    if (!map || typeof map !== "object" || Array.isArray(map)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const domains = v.map((d) => String(d).trim().toLowerCase()).filter(Boolean);
      if (domains.length) out[k.toLowerCase()] = [...new Set(domains)];
    }
    return out;
  } catch {
    return {};
  }
}

function readAuditEntries(ctx: Ctx): SecurityAuditEntry[] {
  if (!ctx.userData) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(auditFile(ctx), "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.filter((e): e is SecurityAuditEntry => !!e && typeof e === "object" && typeof e.id === "string" && typeof e.ts === "number");
  } catch {
    return [];
  }
}

function writeAuditEntries(ctx: Ctx, entries: SecurityAuditEntry[]) {
  if (!ctx.userData) return;
  fs.mkdirSync(ctx.userData, { recursive: true });
  const target = auditFile(ctx);
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(entries.slice(0, MAX_AUDIT_ENTRIES), null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function recordSecurityAudit(ctx: Ctx, input: SecurityAuditInput): SecurityAuditEntry {
  const category = VALID_CATEGORIES.has(input.category) ? input.category : "trust";
  const decision = VALID_DECISIONS.has(input.decision) ? input.decision : "info";
  const entry: SecurityAuditEntry = {
    id: `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
    ts: Date.now(),
    category,
    action: clip(input.action, 80) || "event",
    target: clip(input.target, 240) || "-",
    decision,
    ...(input.detail ? { detail: clip(input.detail, 280) } : {}),
  };
  const next = [entry, ...readAuditEntries(ctx)].slice(0, MAX_AUDIT_ENTRIES);
  writeAuditEntries(ctx, next);
  return entry;
}

export function listSecurityAudit(ctx: Ctx, limit = 100): SecurityAuditEntry[] {
  const n = Math.max(1, Math.min(MAX_AUDIT_ENTRIES, Number(limit) || 100));
  return readAuditEntries(ctx).slice(0, n);
}

export function clearSecurityAudit(ctx: Ctx): void {
  writeAuditEntries(ctx, []);
}

export function getSecurityStatus(ctx: Ctx, root?: string | null): SecurityStatus {
  const currentRoot = root && typeof root === "string" && root.trim() ? root : null;
  const currentRootTrusted = currentRoot ? isTrustedWorkspace(ctx, currentRoot) : false;
  const projectHasFile = currentRoot ? fs.existsSync(path.join(path.resolve(currentRoot), ".alexel", "mcp.json")) : false;
  const installedCodeExts = extList(ctx)
    .filter((e) => !!e.hasCode)
    .map((e) => ({
      id: e.id,
      name: e.displayName || e.name || e.id,
      version: e.version,
      publisher: e.publisher || e.namespace || "",
      trusted: isTrustedExtension(ctx, e.id),
      capabilities: getExtCapabilities(ctx, e.id),
    }));

  const globalMcp = loadGlobalMcpServers(ctx);
  const projectMcp = loadProjectMcpServers(currentRoot, ctx);

  // Collect non-secret active OAuth token metadata across visible MCP servers
  const mcpOAuthTokens: SecurityMcpOAuthTokenSummary[] = [];
  for (const srv of [...globalMcp, ...projectMcp]) {
    const scope = srv.scope === "project" ? "project" : "global";
    const status = getMcpOAuthStatus(ctx, srv);
    if (!status.connected && !status.hasRefreshToken && status.expiresAt === undefined) continue;
    const scopeList = status.scope
      ? status.scope.split(/\s+/).filter(Boolean)
      : Array.isArray(srv.oauth?.scopes)
        ? srv.oauth.scopes
        : [];
    mcpOAuthTokens.push({
      serverId: srv.id,
      serverName: srv.name,
      scope,
      ...(status.accountLabel ? { accountLabel: status.accountLabel } : {}),
      scopes: scopeList,
      ...(status.expiresAt !== undefined ? { expiresAt: status.expiresAt } : {}),
      connected: status.connected,
      expired: status.expired,
      ...(status.authorizationServer ? { authorizationServer: status.authorizationServer } : {}),
    });
  }

  const pluginList = listInstalledPlugins(ctx, currentRoot).items;
  const plugins: SecurityPluginsStatus = {
    count: pluginList.length,
    globalCount: pluginList.filter((p) => p.scope === "global").length,
    projectCount: pluginList.filter((p) => p.scope === "project").length,
    withScriptsCount: pluginList.filter((p) => p.hasScripts).length,
    withHooksCount: pluginList.filter((p) => p.hasHooks).length,
    items: pluginList.map((p) => ({
      id: p.id,
      name: p.name,
      version: p.version,
      scope: p.scope,
      hasScripts: p.hasScripts,
      scriptsApproved: p.scriptsApproved,
      hasHooks: p.hasHooks,
      hookCount: p.hookCount,
      skillCount: p.skills.length,
      commandCount: p.commands.length,
      mcpCount: p.mcpServerIds.length,
    })),
  };

  return {
    trustedFolders: readTrustedFolders(ctx),
    trustedExts: readTrustedExts(ctx),
    extNetworkAllowlist: readNetworkAllowlist(ctx),
    currentRoot,
    currentRootTrusted,
    installedCodeExts,
    mcp: {
      global: globalMcp,
      project: projectMcp,
      projectTrusted: currentRootTrusted,
      projectHasFile,
    },
    mcpOAuthTokens,
    plugins,
    updater: updaterSecurityStatus(),
    keychain: secretSummary(ctx),
    auditLog: listSecurityAudit(ctx, 100),
  };
}
