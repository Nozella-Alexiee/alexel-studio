// Pusat Keamanan & Kepercayaan (Security & Trust Center) di main process:
// Mengagregasi status otoritatif workspace trust, extension trust, cakupan server MCP,
// integritas updater (SHA-512 + Ed25519), status OS keychain, serta log audit izin persisten.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadGlobalMcpServers, loadProjectMcpServers, type McpServerConfig } from "./agents/mcp";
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

export interface SecurityStatus {
  trustedFolders: string[];
  trustedExts: string[];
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

  return {
    trustedFolders: readTrustedFolders(ctx),
    trustedExts: readTrustedExts(ctx),
    currentRoot,
    currentRootTrusted,
    installedCodeExts,
    mcp: {
      global: loadGlobalMcpServers(ctx),
      project: loadProjectMcpServers(currentRoot, ctx),
      projectTrusted: currentRootTrusted,
      projectHasFile,
    },
    updater: updaterSecurityStatus(),
    keychain: secretSummary(ctx),
    auditLog: listSecurityAudit(ctx, 100),
  };
}
