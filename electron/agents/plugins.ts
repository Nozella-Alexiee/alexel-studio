// Agent Plugins manager: parses standard `.claude-plugin/plugin.json` / `plugin.json` and `marketplace.json`
// catalogs from local folders, GitHub repos (`owner/repo[@ref]`), or HTTPS URLs (SSRF-guarded, on-demand only).
// Installs selected skills/commands into `<userData>/plugins/<id>/` or `<root>/.alexel/plugins/<id>/`,
// registers sanitized MCP servers with OS Keychain secrets, and records metadata in `plugins-manifest.json`.
// Hooks and scripts are strictly declarative/non-executing and NEVER run automatically.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeAtomic } from "../fsOps";
import { recordSecurityAudit } from "../security";
import { gitEnv, isRealPathWithin, isSensitiveFilePath, runCapture, type Ctx } from "../util";
import {
  assertSafeRemoteMcpUrl,
  isValidHttpUrl,
  loadGlobalMcpServers,
  loadProjectMcpServers,
  prepareGalleryInstall,
  sanitizeMcpServer,
  type McpScope,
  type McpServerConfig,
  type McpTransport,
} from "./mcpConfig";
import { saveGlobalMcpServers, saveProjectMcpServers } from "./mcp";
import {
  hasSymlinkComponent,
  indexSkillSubdirs,
  isBinaryExecutableHeader,
  parseSkillFrontmatter,
  type SkillScriptEntry,
} from "./skills";
import { isTrustedWorkspaceOrWorktree } from "./worktree";

export type PluginScope = "global" | "project";

export interface PluginSkillItem {
  id: string;
  name: string;
  description: string;
  relPath: string;
  sha256: string;
  references: string[];
  assets: string[];
  scripts: SkillScriptEntry[];
  hasScripts: boolean;
  /** Inline content when declared directly inside a remote JSON manifest. */
  inlineBody?: string;
}

export interface PluginCommandItem {
  id: string;
  name: string;
  description: string;
  argumentHint?: string;
  relPath: string;
  sha256: string;
  inlineBody?: string;
}

export interface PluginMcpServerItem {
  config: McpServerConfig;
  requiredEnv: string[];
  secretEnvKeys: string[];
}

export interface PluginHookItem {
  event: string;
  matcher?: string;
  command?: string;
  relPath?: string;
  sha256: string;
  executable: false;
}

export interface AgentPluginCatalogEntry {
  id: string;
  name: string;
  version?: string;
  description?: string;
  source?: string;
}

export interface AgentPluginPreview {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  license?: string;
  homepage?: string;
  source: string;
  sourceKind: "local" | "github" | "url";
  isMarketplace: boolean;
  catalogPlugins?: AgentPluginCatalogEntry[];
  skills: PluginSkillItem[];
  commands: PluginCommandItem[];
  mcpServers: PluginMcpServerItem[];
  hooks: PluginHookItem[];
  hasScripts: boolean;
  hasHooks: boolean;
  warnings: string[];
}

export interface InstallAgentPluginOpts {
  scope: PluginScope;
  root?: string | null;
  pluginId?: string;
  selected?: {
    skills?: boolean;
    commands?: boolean;
    mcp?: boolean;
  };
  components?: {
    skills?: boolean;
    commands?: boolean;
    mcp?: boolean;
    mcpServers?: boolean;
  };
  envValues?: Record<string, string>;
  approveScripts?: boolean;
}

export interface InstalledAgentPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  scope: PluginScope;
  source: string;
  installedAt: number;
  targetDir: string;
  skills: string[];
  commands: string[];
  mcpServerIds: string[];
  hasScripts: boolean;
  scriptsApproved: boolean;
  hasHooks: boolean;
  hookCount: number;
  hookHashes: string[];
}

export interface InstallAgentPluginResult {
  plugin: InstalledAgentPlugin;
  installedSkills: number;
  installedCommands: number;
  installedMcpServers: number;
  skippedScripts: number;
  warnings: string[];
}

const PLUGIN_USER_AGENT = "AlexelStudio/5.0.0";
const PLUGIN_HTTP_TIMEOUT_MS = 15_000;
const MAX_REMOTE_JSON_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 3;
const MAX_PLUGIN_FILE_BYTES = 256 * 1024;
const GITHUB_SPEC_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:@([A-Za-z0-9_./-]+))?$/;
const VALID_PLUGIN_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SECRET_ENV_NAME_RE = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|CREDENTIAL|PAT|APIKEY)(?:$|_)/i;
const ENV_PLACEHOLDER_RE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$|^\$([A-Za-z_][A-Za-z0-9_]*)$/;

function sha256Text(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function sanitizePluginId(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64);
  if (!s || !VALID_PLUGIN_ID.test(s)) return "agent-plugin";
  return s;
}

function sanitizeSlug(raw: string, fallback: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return s || fallback;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function parseAuthor(raw: unknown): string | undefined {
  if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 120);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    return str(o.name) ?? str(o.email);
  }
  return undefined;
}

function safeReadJsonFile(boundaryDir: string, filePath: string): Record<string, unknown> | null {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_REMOTE_JSON_BYTES) return null;
    if (hasSymlinkComponent(boundaryDir, filePath) || !isRealPathWithin(boundaryDir, filePath)) return null;
    if (isSensitiveFilePath(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function fetchJsonSafe(rawUrl: string): Promise<Record<string, unknown>> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    await assertSafeRemoteMcpUrl(currentUrl, false, { requireHttpsExceptLoopback: true });
    const res = await fetch(currentUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": PLUGIN_USER_AGENT,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(PLUGIN_HTTP_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc || hop === MAX_REDIRECT_HOPS) {
        throw new Error(`Redirect manifest plugin (${res.status}) gagal diselesaikan.`);
      }
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    if (!res.ok) {
      throw new Error(`Gagal mengambil manifest plugin (HTTP ${res.status}).`);
    }
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > MAX_REMOTE_JSON_BYTES) {
      throw new Error("Manifest plugin terlalu besar (maksimal 2 MiB).");
    }
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Manifest plugin JSON tidak valid.");
    }
    return parsed as Record<string, unknown>;
  }
  throw new Error("Terlalu banyak redirect saat mengambil manifest plugin.");
}

function normalizeMcpServers(
  raw: unknown,
  defaultScope: McpScope,
  warnings: string[]
): PluginMcpServerItem[] {
  if (!raw || typeof raw !== "object") return [];
  const entries: { id: string; def: Record<string, unknown> }[] = [];

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      const id = str(o.id) ?? str(o.name);
      if (id) entries.push({ id, def: o });
    }
  } else {
    const obj = raw as Record<string, unknown>;
    const map =
      obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)
        ? (obj.mcpServers as Record<string, unknown>)
        : obj.servers && Array.isArray(obj.servers)
          ? null
          : obj;
    if (map) {
      for (const [k, v] of Object.entries(map)) {
        if (!v || typeof v !== "object" || Array.isArray(v)) continue;
        entries.push({ id: k, def: v as Record<string, unknown> });
      }
    } else if (Array.isArray(obj.servers)) {
      return normalizeMcpServers(obj.servers, defaultScope, warnings);
    }
  }

  const out: PluginMcpServerItem[] = [];
  const seen = new Set<string>();
  for (const { id, def } of entries) {
    const rawType = String(def.transport ?? def.type ?? "").toLowerCase();
    let transport: McpTransport = "stdio";
    if (rawType === "sse") transport = "sse";
    else if (rawType === "http" || rawType === "streamable-http" || rawType === "streamablehttp") transport = "http";
    else if (!def.command && typeof def.url === "string") transport = "http";

    const cleanId = sanitizeSlug(id, "plugin-mcp");
    if (seen.has(cleanId)) continue;

    const rawEnv = def.env && typeof def.env === "object" && !Array.isArray(def.env) ? (def.env as Record<string, unknown>) : undefined;
    const cleanEnv: Record<string, string> = {};
    const requiredEnv: string[] = [];
    const secretEnvKeys: string[] = [];
    if (rawEnv) {
      for (const [ek, ev] of Object.entries(rawEnv)) {
        const key = ek.trim();
        if (!key) continue;
        const val = typeof ev === "string" ? ev : ev == null ? "" : String(ev);
        const placeholder = ENV_PLACEHOLDER_RE.exec(val.trim());
        const isSecretName = SECRET_ENV_NAME_RE.test(key);
        if (placeholder || val.trim() === "" || isSecretName) {
          if (!requiredEnv.includes(key)) requiredEnv.push(key);
          if (isSecretName && !secretEnvKeys.includes(key)) secretEnvKeys.push(key);
          if (placeholder || val.trim() === "") {
            // Do not carry placeholder literal blindly as runtime env value
            continue;
          }
        }
        cleanEnv[key] = val;
      }
    }

    const rawHeaders =
      def.headers && typeof def.headers === "object" && !Array.isArray(def.headers)
        ? (def.headers as Record<string, unknown>)
        : undefined;
    const cleanHeaders: Record<string, string> = {};
    if (rawHeaders) {
      for (const [hk, hv] of Object.entries(rawHeaders)) {
        const key = hk.trim();
        if (!key) continue;
        const val = typeof hv === "string" ? hv : "";
        if (!val.trim() || ENV_PLACEHOLDER_RE.test(val.trim())) continue;
        cleanHeaders[key] = val;
      }
    }

    const sanitized = sanitizeMcpServer(
      {
        id: cleanId,
        name: str(def.name) ?? cleanId,
        transport,
        enabled: def.enabled !== false,
        scope: defaultScope,
        ...(typeof def.command === "string" ? { command: def.command } : {}),
        ...(Array.isArray(def.args) ? { args: def.args.map(String) } : {}),
        ...(Object.keys(cleanEnv).length ? { env: cleanEnv } : {}),
        ...(typeof def.url === "string" ? { url: def.url } : {}),
        ...(Object.keys(cleanHeaders).length ? { headers: cleanHeaders } : {}),
      },
      defaultScope
    );
    if (!sanitized) {
      warnings.push(`Definisi MCP server '${id}' tidak valid dan dilewati.`);
      continue;
    }
    seen.add(cleanId);
    out.push({ config: sanitized, requiredEnv, secretEnvKeys });
  }
  return out;
}

function normalizeHooksMetadata(raw: unknown, relPath?: string): PluginHookItem[] {
  if (!raw || typeof raw !== "object") return [];
  const out: PluginHookItem[] = [];
  const sourceObj =
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).hooks &&
    typeof (raw as Record<string, unknown>).hooks === "object"
      ? (raw as Record<string, unknown>).hooks
      : raw;

  if (Array.isArray(sourceObj)) {
    for (const item of sourceObj) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const o = item as Record<string, unknown>;
      const event = str(o.event) ?? str(o.name) ?? "hook";
      const matcher = str(o.matcher);
      const command = str(o.command);
      out.push({
        event,
        ...(matcher ? { matcher } : {}),
        ...(command ? { command: command.slice(0, 200) } : {}),
        ...(relPath ? { relPath } : {}),
        sha256: sha256Text(JSON.stringify(o)),
        executable: false,
      });
    }
    return out;
  }

  for (const [event, val] of Object.entries(sourceObj as Record<string, unknown>)) {
    if (Array.isArray(val)) {
      for (const entry of val) {
        if (!entry || typeof entry !== "object") continue;
        const eo = entry as Record<string, unknown>;
        const matcher = str(eo.matcher);
        const nestedHooks = Array.isArray(eo.hooks) ? eo.hooks : [eo];
        for (const h of nestedHooks) {
          if (!h || typeof h !== "object") continue;
          const ho = h as Record<string, unknown>;
          const command = str(ho.command) ?? str(ho.script);
          out.push({
            event,
            ...(matcher ? { matcher } : {}),
            ...(command ? { command: command.slice(0, 200) } : {}),
            ...(relPath ? { relPath } : {}),
            sha256: sha256Text(JSON.stringify({ event, matcher, hook: ho })),
            executable: false,
          });
        }
      }
    } else if (val && typeof val === "object") {
      const ho = val as Record<string, unknown>;
      out.push({
        event,
        ...(str(ho.matcher) ? { matcher: str(ho.matcher) } : {}),
        ...(str(ho.command) ? { command: str(ho.command)!.slice(0, 200) } : {}),
        ...(relPath ? { relPath } : {}),
        sha256: sha256Text(JSON.stringify({ event, hook: ho })),
        executable: false,
      });
    }
  }
  return out;
}

function resolveSafeSubpath(rootDir: string, rel: string): string | null {
  const norm = rel.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm || norm.includes("\0") || path.posix.isAbsolute(norm)) return null;
  const clean = path.posix.normalize(norm);
  if (clean.startsWith("..") || clean.includes("/../")) return null;
  const abs = path.join(rootDir, ...clean.split("/"));
  if (hasSymlinkComponent(rootDir, abs) || !isRealPathWithin(rootDir, abs, true)) return null;
  return abs;
}

function collectSkillsFromDir(
  pluginRoot: string,
  skillsPaths: string[],
  warnings: string[]
): PluginSkillItem[] {
  const items: PluginSkillItem[] = [];
  const seen = new Set<string>();

  const inspectSkillDir = (skillDir: string, fallbackName: string) => {
    if (hasSymlinkComponent(pluginRoot, skillDir) || !isRealPathWithin(pluginRoot, skillDir, true)) {
      warnings.push(`Symlink skill ditolak: ${path.relative(pluginRoot, skillDir)}`);
      return;
    }
    const mdPath = path.join(skillDir, "SKILL.md");
    const st = fs.lstatSync(mdPath, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_PLUGIN_FILE_BYTES) return;
    if (!isRealPathWithin(pluginRoot, mdPath) || isSensitiveFilePath(mdPath)) return;
    const buf = fs.readFileSync(mdPath);
    if (isBinaryExecutableHeader(buf) || buf.subarray(0, 4096).includes(0)) {
      warnings.push(`Berkas SKILL.md biner ditolak: ${path.relative(pluginRoot, mdPath)}`);
      return;
    }
    const raw = buf.toString("utf8");
    const parsed = parseSkillFrontmatter(raw);
    const slug = sanitizeSlug(parsed.name || fallbackName, "skill");
    if (seen.has(slug)) return;
    seen.add(slug);
    const indexed = indexSkillSubdirs(skillDir);
    items.push({
      id: slug,
      name: (parsed.name || slug).trim(),
      description: parsed.description || "Plugin skill",
      relPath: path.relative(pluginRoot, skillDir).replace(/\\/g, "/") || ".",
      sha256: sha256Text(buf),
      references: indexed.references,
      assets: indexed.assets,
      scripts: indexed.scripts,
      hasScripts: indexed.hasScripts,
    });
  };

  for (const sp of skillsPaths) {
    const abs = resolveSafeSubpath(pluginRoot, sp);
    if (!abs || !fs.existsSync(abs)) continue;
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;

    // Direct skill directory containing SKILL.md
    if (fs.existsSync(path.join(abs, "SKILL.md"))) {
      inspectSkillDir(abs, path.basename(abs));
    }
    // Container directory with `<skill>/SKILL.md` children
    try {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        const child = path.join(abs, entry.name);
        if (fs.existsSync(path.join(child, "SKILL.md"))) {
          inspectSkillDir(child, entry.name);
        }
      }
    } catch {
      /* ignore */
    }
  }
  return items;
}

function collectCommandsFromDir(
  pluginRoot: string,
  commandsPaths: string[],
  warnings: string[]
): PluginCommandItem[] {
  const items: PluginCommandItem[] = [];
  const seen = new Set<string>();

  const inspectCommandFile = (mdPath: string) => {
    if (hasSymlinkComponent(pluginRoot, mdPath) || !isRealPathWithin(pluginRoot, mdPath)) {
      warnings.push(`Symlink command ditolak: ${path.relative(pluginRoot, mdPath)}`);
      return;
    }
    const st = fs.lstatSync(mdPath, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_PLUGIN_FILE_BYTES) return;
    if (isSensitiveFilePath(mdPath)) return;
    const buf = fs.readFileSync(mdPath);
    if (isBinaryExecutableHeader(buf) || buf.subarray(0, 4096).includes(0)) {
      warnings.push(`Berkas command biner ditolak: ${path.relative(pluginRoot, mdPath)}`);
      return;
    }
    const raw = buf.toString("utf8");
    const parsed = parseSkillFrontmatter(raw);
    const slug = sanitizeSlug(parsed.name || path.basename(mdPath, ".md"), "command");
    if (seen.has(slug)) return;
    seen.add(slug);
    items.push({
      id: slug,
      name: (parsed.name || slug).trim(),
      description: parsed.description || "Plugin command",
      ...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
      relPath: path.relative(pluginRoot, mdPath).replace(/\\/g, "/"),
      sha256: sha256Text(buf),
    });
  };

  for (const cp of commandsPaths) {
    const abs = resolveSafeSubpath(pluginRoot, cp);
    if (!abs || !fs.existsSync(abs)) continue;
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) continue;
    if (st.isFile() && abs.endsWith(".md")) {
      inspectCommandFile(abs);
    } else if (st.isDirectory()) {
      try {
        for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
          if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
          inspectCommandFile(path.join(abs, entry.name));
        }
      } catch {
        /* ignore */
      }
    }
  }
  return items;
}

function collectInlineSkills(raw: unknown): PluginSkillItem[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginSkillItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const o = entry as Record<string, unknown>;
    const name = str(o.name) ?? str(o.id);
    if (!name) continue;
    const slug = sanitizeSlug(str(o.id) ?? name, "skill");
    const body = str(o.body) ?? str(o.content) ?? "";
    out.push({
      id: slug,
      name,
      description: str(o.description) ?? "Plugin skill",
      relPath: `skills/${slug}`,
      sha256: sha256Text(body || JSON.stringify(o)),
      references: [],
      assets: [],
      scripts: [],
      hasScripts: false,
      ...(body ? { inlineBody: body } : {}),
    });
  }
  return out;
}

function collectInlineCommands(raw: unknown): PluginCommandItem[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginCommandItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const o = entry as Record<string, unknown>;
    const name = str(o.name) ?? str(o.id);
    if (!name) continue;
    const slug = sanitizeSlug(str(o.id) ?? name, "command");
    const body = str(o.body) ?? str(o.content) ?? "";
    out.push({
      id: slug,
      name,
      description: str(o.description) ?? "Plugin command",
      ...(str(o.argumentHint) || str(o["argument-hint"]) ? { argumentHint: str(o.argumentHint) ?? str(o["argument-hint"]) } : {}),
      relPath: `commands/${slug}.md`,
      sha256: sha256Text(body || JSON.stringify(o)),
      ...(body ? { inlineBody: body } : {}),
    });
  }
  return out;
}

interface ResolvedPluginContext {
  sourceKind: "local" | "github" | "url";
  rootDir?: string;
  pluginDir?: string;
  manifest: Record<string, unknown>;
  isMarketplace: boolean;
  catalogPlugins?: AgentPluginCatalogEntry[];
  warnings: string[];
  cleanup?: () => void;
}

function findLocalManifests(dir: string): {
  pluginManifestPath: string | null;
  marketplaceManifestPath: string | null;
} {
  const pluginCandidates = [path.join(dir, ".claude-plugin", "plugin.json"), path.join(dir, "plugin.json")];
  const marketCandidates = [path.join(dir, ".claude-plugin", "marketplace.json"), path.join(dir, "marketplace.json")];
  const pluginManifestPath = pluginCandidates.find((p) => fs.existsSync(p) && isRealPathWithin(dir, p)) ?? null;
  const marketplaceManifestPath = marketCandidates.find((p) => fs.existsSync(p) && isRealPathWithin(dir, p)) ?? null;
  return { pluginManifestPath, marketplaceManifestPath };
}

function parseCatalogEntries(rawPlugins: unknown): AgentPluginCatalogEntry[] {
  if (!Array.isArray(rawPlugins)) return [];
  const out: AgentPluginCatalogEntry[] = [];
  for (const p of rawPlugins) {
    if (!p || typeof p !== "object" || Array.isArray(p)) continue;
    const o = p as Record<string, unknown>;
    const name = str(o.name) ?? str(o.id);
    if (!name) continue;
    out.push({
      id: sanitizePluginId(str(o.id) ?? name),
      name,
      ...(str(o.version) ? { version: str(o.version) } : {}),
      ...(str(o.description) ? { description: str(o.description) } : {}),
      ...(typeof o.source === "string" && o.source.trim() ? { source: o.source.trim() } : {}),
    });
  }
  return out;
}

async function resolvePluginSource(
  sourceRaw: string,
  opts?: { pluginId?: string }
): Promise<ResolvedPluginContext> {
  const s = sourceRaw.trim();
  if (!s) throw new Error("Sumber plugin tidak boleh kosong.");
  const warnings: string[] = [];

  // 1. HTTPS (or local loopback test) URL to plugin.json or marketplace.json
  if (isValidHttpUrl(s)) {
    const json = await fetchJsonSafe(s);
    if (Array.isArray(json.plugins)) {
      const catalogPlugins = parseCatalogEntries(json.plugins);
      if (!catalogPlugins.length) throw new Error("Katalog marketplace.json tidak memiliki daftar plugin yang valid.");
      const rawList = json.plugins as Record<string, unknown>[];
      const chosenIdx = opts?.pluginId
        ? catalogPlugins.findIndex((c) => c.id === sanitizePluginId(opts.pluginId!) || c.name.toLowerCase() === opts.pluginId!.toLowerCase())
        : 0;
      if (chosenIdx < 0) throw new Error(`Plugin '${opts?.pluginId}' tidak ditemukan di katalog marketplace.json.`);
      const chosenRaw = rawList[chosenIdx] ?? {};
      let mergedManifest: Record<string, unknown> = { ...chosenRaw };

      // If entry references a relative JSON path on the same origin, fetch it safely
      const entrySource = str(chosenRaw.source);
      if (entrySource && !isValidHttpUrl(entrySource) && !GITHUB_SPEC_RE.test(entrySource) && !entrySource.includes("..")) {
        const base = new URL(s);
        const relClean = entrySource.replace(/^\.\//, "").replace(/\/+$/, "");
        const candidateUrl = relClean.endsWith(".json")
          ? new URL(relClean, base).toString()
          : new URL(`${relClean}/.claude-plugin/plugin.json`, base).toString();
        if (new URL(candidateUrl).origin === base.origin) {
          const remotePlugin = await fetchJsonSafe(candidateUrl).catch(() => null);
          if (remotePlugin) mergedManifest = { ...chosenRaw, ...remotePlugin };
        }
      }
      return {
        sourceKind: "url",
        manifest: mergedManifest,
        isMarketplace: true,
        catalogPlugins,
        warnings,
      };
    }
    return {
      sourceKind: "url",
      manifest: json,
      isMarketplace: false,
      warnings,
    };
  }

  // 2. GitHub repo spec `owner/repo[@ref]`
  let rootDir: string;
  let sourceKind: "local" | "github" = "local";
  let cleanup: (() => void) | undefined;

  const ghMatch = GITHUB_SPEC_RE.exec(s);
  if (ghMatch && !fs.existsSync(s)) {
    const [, slug, ref] = ghMatch;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-plugin-"));
    const args = ["clone", "--depth", "1"];
    if (ref) {
      if (ref.startsWith("-")) {
        fs.rmSync(tmp, { recursive: true, force: true });
        throw new Error("Ref branch plugin tidak valid.");
      }
      args.push("--branch", ref);
    }
    args.push("--", `https://github.com/${slug}.git`, tmp);
    const r = await runCapture("git", args, { env: gitEnv(), timeoutMs: 45_000 });
    if (!r.success) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error(r.stderr.trim() || `Gagal mengambil plugin dari GitHub (${slug}).`);
    }
    rootDir = tmp;
    sourceKind = "github";
    cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  } else {
    const resolved = path.resolve(s);
    if (!fs.existsSync(resolved)) {
      throw new Error("Sumber plugin (folder lokal, GitHub `owner/repo`, atau URL HTTPS) tidak ditemukan.");
    }
    const st = fs.statSync(resolved);
    if (st.isFile()) {
      // Allow pointing directly to `plugin.json` or `marketplace.json`
      const parentDir = path.dirname(resolved);
      rootDir = path.basename(parentDir) === ".claude-plugin" ? path.dirname(parentDir) : parentDir;
    } else if (st.isDirectory()) {
      rootDir = resolved;
    } else {
      throw new Error("Sumber plugin lokal tidak valid.");
    }
  }

  try {
    const { pluginManifestPath, marketplaceManifestPath } = findLocalManifests(rootDir);

    // Marketplace catalog takes precedence if marketplace.json exists and either no root plugin.json or pluginId requested
    if (marketplaceManifestPath && (!pluginManifestPath || opts?.pluginId)) {
      const mkt = safeReadJsonFile(rootDir, marketplaceManifestPath);
      if (!mkt || !Array.isArray(mkt.plugins)) {
        throw new Error("Berkas marketplace.json tidak valid atau tidak memiliki array 'plugins'.");
      }
      const catalogPlugins = parseCatalogEntries(mkt.plugins);
      if (!catalogPlugins.length) throw new Error("Katalog marketplace.json kosong.");
      const rawList = mkt.plugins as Record<string, unknown>[];
      const chosenIdx = opts?.pluginId
        ? catalogPlugins.findIndex((c) => c.id === sanitizePluginId(opts.pluginId!) || c.name.toLowerCase() === opts.pluginId!.toLowerCase())
        : 0;
      if (chosenIdx < 0) throw new Error(`Plugin '${opts?.pluginId}' tidak ditemukan di marketplace.json.`);
      const chosenRaw = rawList[chosenIdx] ?? {};
      let pluginDir = rootDir;
      let mergedManifest: Record<string, unknown> = { ...chosenRaw };

      const entrySource = str(chosenRaw.source);
      if (entrySource && !isValidHttpUrl(entrySource)) {
        const subDir = resolveSafeSubpath(rootDir, entrySource);
        if (!subDir || !fs.existsSync(subDir) || !fs.statSync(subDir).isDirectory()) {
          throw new Error(`Subfolder plugin '${entrySource}' tidak ditemukan atau di luar repositori.`);
        }
        pluginDir = subDir;
        const inner = findLocalManifests(pluginDir);
        if (inner.pluginManifestPath) {
          const innerJson = safeReadJsonFile(pluginDir, inner.pluginManifestPath);
          if (innerJson) mergedManifest = { ...chosenRaw, ...innerJson };
        }
      }

      return {
        sourceKind,
        rootDir,
        pluginDir,
        manifest: mergedManifest,
        isMarketplace: true,
        catalogPlugins,
        warnings,
        cleanup,
      };
    }

    if (pluginManifestPath) {
      const pj = safeReadJsonFile(rootDir, pluginManifestPath);
      if (!pj) throw new Error("Berkas plugin.json tidak valid.");
      return {
        sourceKind,
        rootDir,
        pluginDir: rootDir,
        manifest: pj,
        isMarketplace: false,
        warnings,
        cleanup,
      };
    }

    // Fallback: directory without manifest but containing skills/ or commands/ or .mcp.json
    const hasKnown =
      fs.existsSync(path.join(rootDir, "skills")) ||
      fs.existsSync(path.join(rootDir, "commands")) ||
      fs.existsSync(path.join(rootDir, ".mcp.json"));
    if (!hasKnown) {
      throw new Error("Tidak ditemukan plugin.json, marketplace.json, atau struktur plugin yang valid.");
    }
    return {
      sourceKind,
      rootDir,
      pluginDir: rootDir,
      manifest: { name: path.basename(rootDir), version: "0.0.0", description: "Local plugin" },
      isMarketplace: false,
      warnings,
      cleanup,
    };
  } catch (e) {
    cleanup?.();
    throw e;
  }
}

function buildPreviewFromResolved(source: string, resolved: ResolvedPluginContext, defaultScope: McpScope = "global"): AgentPluginPreview {
  const { manifest, pluginDir, warnings } = resolved;
  const name = str(manifest.name) ?? (pluginDir ? path.basename(pluginDir) : "agent-plugin");
  const id = sanitizePluginId(str(manifest.id) ?? name);
  const version = str(manifest.version) ?? "1.0.0";
  const description = str(manifest.description) ?? "";
  const author = parseAuthor(manifest.author);
  const license = str(manifest.license);
  const homepage = str(manifest.homepage);

  // Skills
  let skills: PluginSkillItem[] = [];
  if (pluginDir) {
    const skillPaths =
      typeof manifest.skills === "string"
        ? [manifest.skills]
        : Array.isArray(manifest.skills) && manifest.skills.every((x) => typeof x === "string")
          ? (manifest.skills as string[])
          : ["skills"];
    skills = collectSkillsFromDir(pluginDir, skillPaths, warnings);
  }
  if (!skills.length && Array.isArray(manifest.skills)) {
    skills = collectInlineSkills(manifest.skills);
  }

  // Commands
  let commands: PluginCommandItem[] = [];
  if (pluginDir) {
    const cmdPaths =
      typeof manifest.commands === "string"
        ? [manifest.commands]
        : Array.isArray(manifest.commands) && manifest.commands.every((x) => typeof x === "string")
          ? (manifest.commands as string[])
          : ["commands"];
    commands = collectCommandsFromDir(pluginDir, cmdPaths, warnings);
  }
  if (!commands.length && Array.isArray(manifest.commands)) {
    commands = collectInlineCommands(manifest.commands);
  }

  // MCP Servers (sanitized via mcpConfig)
  let rawMcp: unknown = manifest.mcpServers;
  if (typeof rawMcp === "string" && pluginDir) {
    const mcpAbs = resolveSafeSubpath(pluginDir, rawMcp);
    rawMcp = mcpAbs ? safeReadJsonFile(pluginDir, mcpAbs) : null;
  } else if (!rawMcp && pluginDir) {
    const defaultMcp = path.join(pluginDir, ".mcp.json");
    if (fs.existsSync(defaultMcp)) rawMcp = safeReadJsonFile(pluginDir, defaultMcp);
  }
  const mcpServers = normalizeMcpServers(rawMcp, defaultScope, warnings);

  // Hooks (declarative non-executing metadata with SHA-256)
  let hooks: PluginHookItem[] = [];
  if (typeof manifest.hooks === "string" && pluginDir) {
    const hooksAbs = resolveSafeSubpath(pluginDir, manifest.hooks);
    const parsedHooks = hooksAbs ? safeReadJsonFile(pluginDir, hooksAbs) : null;
    if (parsedHooks) hooks = normalizeHooksMetadata(parsedHooks, manifest.hooks);
  } else if (manifest.hooks && typeof manifest.hooks === "object") {
    hooks = normalizeHooksMetadata(manifest.hooks, "plugin.json");
  } else if (pluginDir) {
    const defaultHooks = path.join(pluginDir, "hooks", "hooks.json");
    if (fs.existsSync(defaultHooks)) {
      const parsedHooks = safeReadJsonFile(pluginDir, defaultHooks);
      if (parsedHooks) hooks = normalizeHooksMetadata(parsedHooks, "hooks/hooks.json");
    }
  }

  const hasScripts = skills.some((s) => s.hasScripts);
  const hasHooks = hooks.length > 0;
  if (hasHooks) {
    warnings.push(`Plugin ini mendeklarasikan ${hooks.length} hook; hook bersifat deklaratif dan tidak pernah dijalankan otomatis.`);
  }
  if (hasScripts) {
    warnings.push("Plugin ini menyertakan skrip di scripts/; skrip tidak pernah dieksekusi otomatis.");
  }

  return {
    id,
    name,
    version,
    description,
    ...(author ? { author } : {}),
    ...(license ? { license } : {}),
    ...(homepage ? { homepage } : {}),
    source,
    sourceKind: resolved.sourceKind,
    isMarketplace: resolved.isMarketplace,
    ...(resolved.catalogPlugins ? { catalogPlugins: resolved.catalogPlugins } : {}),
    skills,
    commands,
    mcpServers,
    hooks,
    hasScripts,
    hasHooks,
    warnings,
  };
}

/** Preview a plugin or `marketplace.json` catalog without installing or executing any code. */
export async function previewAgentPlugin(
  source: string,
  opts?: { pluginId?: string }
): Promise<AgentPluginPreview> {
  const resolved = await resolvePluginSource(source, opts);
  try {
    return buildPreviewFromResolved(source, resolved);
  } finally {
    resolved.cleanup?.();
  }
}

function manifestPathForScope(ctx: Ctx, scope: PluginScope, root?: string | null): string {
  return scope === "global"
    ? path.join(ctx.userData, "plugins-manifest.json")
    : path.join(path.resolve(root!), ".alexel", "plugins-manifest.json");
}

function pluginsBaseForScope(ctx: Ctx, scope: PluginScope, root?: string | null): string {
  return scope === "global"
    ? path.join(ctx.userData, "plugins")
    : path.join(path.resolve(root!), ".alexel", "plugins");
}

function readPluginManifest(filePath: string): InstalledAgentPlugin[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { plugins?: unknown };
    if (!Array.isArray(raw?.plugins)) return [];
    return raw.plugins.filter(
      (p): p is InstalledAgentPlugin => !!p && typeof p === "object" && typeof (p as InstalledAgentPlugin).id === "string"
    );
  } catch {
    return [];
  }
}

async function writePluginManifest(filePath: string, plugins: InstalledAgentPlugin[]): Promise<void> {
  await writeAtomic(filePath, JSON.stringify({ plugins }, null, 2) + "\n");
}

function copySafeSkillTree(
  srcSkillDir: string,
  destSkillDir: string,
  approveScripts: boolean
): { copiedFiles: number; skippedScripts: number } {
  let copiedFiles = 0;
  let skippedScripts = 0;

  const copyFileSafe = (srcFile: string, destFile: string) => {
    const st = fs.lstatSync(srcFile, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_PLUGIN_FILE_BYTES) return;
    if (!isRealPathWithin(srcSkillDir, srcFile) || hasSymlinkComponent(srcSkillDir, srcFile)) return;
    if (isSensitiveFilePath(srcFile)) return;
    const buf = fs.readFileSync(srcFile);
    if (isBinaryExecutableHeader(buf)) return;
    const destParent = path.dirname(destFile);
    if (!isRealPathWithin(destSkillDir, destParent, true) || hasSymlinkComponent(destSkillDir, destFile)) return;
    fs.mkdirSync(destParent, { recursive: true });
    if (fs.lstatSync(destFile, { throwIfNoEntry: false })?.isSymbolicLink()) return;
    // Always write non-executable mode 0o644
    fs.writeFileSync(destFile, buf, { mode: 0o644 });
    copiedFiles++;
  };

  fs.mkdirSync(destSkillDir, { recursive: true });
  const mdSrc = path.join(srcSkillDir, "SKILL.md");
  if (fs.existsSync(mdSrc)) copyFileSafe(mdSrc, path.join(destSkillDir, "SKILL.md"));

  const walkSub = (subName: "references" | "assets" | "scripts") => {
    const subRoot = path.join(srcSkillDir, subName);
    const st = fs.lstatSync(subRoot, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
    if (!isRealPathWithin(srcSkillDir, subRoot)) return;
    const visit = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".DS_Store") continue;
        if (entry.isSymbolicLink()) continue;
        const abs = path.join(dir, entry.name);
        if (!isRealPathWithin(srcSkillDir, abs) || hasSymlinkComponent(srcSkillDir, abs)) continue;
        if (entry.isDirectory()) {
          visit(abs);
        } else if (entry.isFile()) {
          if (subName === "scripts" && !approveScripts) {
            skippedScripts++;
            continue;
          }
          const rel = path.relative(srcSkillDir, abs);
          copyFileSafe(abs, path.join(destSkillDir, rel));
        }
      }
    };
    visit(subRoot);
  };

  walkSub("references");
  walkSub("assets");
  walkSub("scripts");
  return { copiedFiles, skippedScripts };
}

/**
 * Install selected components (`skills`, `commands`, `mcp`) of an Agent Plugin into global or project scope.
 * Project installs strictly require `isTrustedWorkspaceOrWorktree(ctx, root)`.
 * Secrets from `envValues` are persisted in OS Keychain; hooks/scripts NEVER execute automatically.
 */
export async function installAgentPlugin(
  ctx: Ctx,
  source: string,
  opts: InstallAgentPluginOpts
): Promise<InstallAgentPluginResult> {
  const scope: PluginScope = opts.scope === "project" ? "project" : "global";
  if (scope === "project") {
    if (!opts.root || !fs.existsSync(opts.root) || !isTrustedWorkspaceOrWorktree(ctx, opts.root)) {
      try {
        recordSecurityAudit(ctx, {
          category: "agent",
          action: "plugin.install",
          target: String(opts.root ?? source),
          decision: "denied",
          detail: "Workspace belum dipercaya",
        });
      } catch {
        /* ignore */
      }
      throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk memasang plugin proyek.");
    }
  }

  const resolved = await resolvePluginSource(source, { pluginId: opts.pluginId });
  try {
    const preview = buildPreviewFromResolved(source, resolved, scope);
    const installSkills = (opts.selected?.skills ?? opts.components?.skills) !== false;
    const installCommands = (opts.selected?.commands ?? opts.components?.commands) !== false;
    const installMcp = (opts.selected?.mcp ?? opts.components?.mcp ?? opts.components?.mcpServers) !== false;
    const approveScripts = opts.approveScripts === true;

    const scopeRoot = scope === "global" ? ctx.userData : path.resolve(opts.root!);
    const pluginsBase = pluginsBaseForScope(ctx, scope, opts.root);
    const targetDir = path.join(pluginsBase, preview.id);
    if (!isRealPathWithin(scopeRoot, targetDir, false) || hasSymlinkComponent(scopeRoot, targetDir)) {
      throw new Error("Target instalasi plugin berada di luar direktori yang diizinkan.");
    }

    fs.mkdirSync(targetDir, { recursive: true });
    if (!isRealPathWithin(pluginsBase, targetDir)) {
      throw new Error("Target instalasi plugin berada di luar folder plugins.");
    }

    const installedSkillIds: string[] = [];
    const installedCommandIds: string[] = [];
    const installedMcpServerIds: string[] = [];
    let skippedScripts = 0;

    if (installSkills && preview.skills.length > 0) {
      const skillsTargetRoot = path.join(targetDir, "skills");
      fs.mkdirSync(skillsTargetRoot, { recursive: true });
      for (const sk of preview.skills) {
        const destSkillDir = path.join(skillsTargetRoot, sk.id);
        if (!isRealPathWithin(skillsTargetRoot, destSkillDir, false) || hasSymlinkComponent(skillsTargetRoot, destSkillDir)) continue;
        if (resolved.pluginDir) {
          const srcSkillDir = sk.relPath === "." ? resolved.pluginDir : resolveSafeSubpath(resolved.pluginDir, sk.relPath);
          if (srcSkillDir && fs.existsSync(srcSkillDir)) {
            const res = copySafeSkillTree(srcSkillDir, destSkillDir, approveScripts);
            skippedScripts += res.skippedScripts;
            if (res.copiedFiles > 0) installedSkillIds.push(sk.id);
            continue;
          }
        }
        if (sk.inlineBody) {
          fs.mkdirSync(destSkillDir, { recursive: true });
          const md = `---\nname: ${sk.name}\ndescription: ${sk.description.replace(/\r?\n/g, " ")}\n---\n\n${sk.inlineBody}\n`;
          fs.writeFileSync(path.join(destSkillDir, "SKILL.md"), md, { encoding: "utf8", mode: 0o644 });
          installedSkillIds.push(sk.id);
        }
      }
    }

    if (installCommands && preview.commands.length > 0) {
      const cmdsTargetRoot = path.join(targetDir, "commands");
      fs.mkdirSync(cmdsTargetRoot, { recursive: true });
      for (const cmd of preview.commands) {
        const destFile = path.join(cmdsTargetRoot, `${cmd.id}.md`);
        if (!isRealPathWithin(cmdsTargetRoot, destFile) || hasSymlinkComponent(cmdsTargetRoot, destFile)) continue;
        if (resolved.pluginDir) {
          const srcFile = resolveSafeSubpath(resolved.pluginDir, cmd.relPath);
          if (srcFile && fs.existsSync(srcFile)) {
            const buf = fs.readFileSync(srcFile);
            if (!isBinaryExecutableHeader(buf)) {
              fs.writeFileSync(destFile, buf, { mode: 0o644 });
              installedCommandIds.push(cmd.id);
              continue;
            }
          }
        }
        if (cmd.inlineBody) {
          const md = `---\nname: ${cmd.name}\ndescription: ${cmd.description.replace(/\r?\n/g, " ")}\n---\n\n${cmd.inlineBody}\n`;
          fs.writeFileSync(destFile, md, { encoding: "utf8", mode: 0o644 });
          installedCommandIds.push(cmd.id);
        }
      }
    }

    if (installMcp && preview.mcpServers.length > 0) {
      const suppliedEnv = opts.envValues ?? {};
      for (const item of preview.mcpServers) {
        const cfg = item.config;
        const plainEnv: Record<string, string> = { ...(cfg.env ?? {}) };
        const secretEnv: Record<string, string> = {};
        const relevantKeys = new Set([...item.requiredEnv, ...item.secretEnvKeys, ...Object.keys(suppliedEnv)]);
        for (const key of relevantKeys) {
          const val = suppliedEnv[key];
          if (typeof val !== "string" || !val.trim()) continue;
          if (item.secretEnvKeys.includes(key) || SECRET_ENV_NAME_RE.test(key)) {
            secretEnv[key] = val.trim();
            delete plainEnv[key];
          } else {
            plainEnv[key] = val.trim();
          }
        }
        const nextServers = await prepareGalleryInstall(ctx, opts.root, {
          id: cfg.id,
          name: cfg.name,
          transport: cfg.transport,
          scope,
          command: cfg.command,
          args: cfg.args,
          url: cfg.url,
          env: Object.keys(plainEnv).length ? plainEnv : undefined,
          secretEnv: Object.keys(secretEnv).length ? secretEnv : undefined,
          headers: cfg.headers,
          oauth: cfg.oauth,
          allowLocalNetwork: cfg.allowLocalNetwork,
        });
        if (scope === "project") {
          await saveProjectMcpServers(opts.root!, nextServers, ctx);
        } else {
          await saveGlobalMcpServers(ctx, nextServers);
        }
        installedMcpServerIds.push(cfg.id);
      }
    }

    const record: InstalledAgentPlugin = {
      id: preview.id,
      name: preview.name,
      version: preview.version,
      description: preview.description,
      scope,
      source: preview.source,
      installedAt: Date.now(),
      targetDir,
      skills: installedSkillIds,
      commands: installedCommandIds,
      mcpServerIds: installedMcpServerIds,
      hasScripts: preview.hasScripts,
      scriptsApproved: preview.hasScripts && approveScripts,
      hasHooks: preview.hasHooks,
      hookCount: preview.hooks.length,
      hookHashes: preview.hooks.map((h) => h.sha256),
    };

    const mPath = manifestPathForScope(ctx, scope, opts.root);
    const existing = readPluginManifest(mPath).filter((p) => p.id !== record.id);
    existing.push(record);
    await writePluginManifest(mPath, existing);

    try {
      recordSecurityAudit(ctx, {
        category: "agent",
        action: "plugin.install",
        target: `${scope}:${record.id}`,
        decision: "allowed",
        detail: `v${record.version} skills=${installedSkillIds.length} cmds=${installedCommandIds.length} mcp=${installedMcpServerIds.length} hooks=${record.hookCount} scriptsApproved=${record.scriptsApproved}`,
      });
    } catch {
      /* ignore */
    }

    return {
      plugin: record,
      installedSkills: installedSkillIds.length,
      installedCommands: installedCommandIds.length,
      installedMcpServers: installedMcpServerIds.length,
      skippedScripts,
      warnings: preview.warnings,
    };
  } finally {
    resolved.cleanup?.();
  }
}

/** List installed Agent Plugins (global always; project only when workspace is trusted). */
export function listInstalledPlugins(
  ctx: Ctx,
  root?: string | null
): { items: InstalledAgentPlugin[]; projectTrusted: boolean } {
  const globalItems = readPluginManifest(manifestPathForScope(ctx, "global"));
  const projectTrusted = !!(root && isTrustedWorkspaceOrWorktree(ctx, root));
  const projectItems =
    root && projectTrusted ? readPluginManifest(manifestPathForScope(ctx, "project", root)) : [];
  return {
    items: [...globalItems, ...projectItems],
    projectTrusted,
  };
}

/** Remove an installed Agent Plugin, its files, and any MCP servers it registered in that scope. */
export async function removeInstalledPlugin(
  ctx: Ctx,
  root: string | null | undefined,
  id: string,
  scope?: PluginScope
): Promise<boolean> {
  const cleanId = id.trim().toLowerCase();
  if (!cleanId || !VALID_PLUGIN_ID.test(cleanId)) throw new Error("ID plugin tidak valid.");

  const scopesToCheck: PluginScope[] = scope ? [scope] : ["project", "global"];
  for (const sc of scopesToCheck) {
    if (sc === "project") {
      if (!root) continue;
      if (!isTrustedWorkspaceOrWorktree(ctx, root)) {
        if (scope === "project") throw new Error("Workspace belum dipercaya.");
        continue;
      }
    }
    const mPath = manifestPathForScope(ctx, sc, root);
    const list = readPluginManifest(mPath);
    const found = list.find((p) => p.id.toLowerCase() === cleanId);
    if (!found) continue;

    // Remove plugin directory safely
    const base = pluginsBaseForScope(ctx, sc, root);
    const dir = path.join(base, found.id);
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isSymbolicLink() && isRealPathWithin(base, dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // Remove MCP servers registered by this plugin in the same scope
    if (found.mcpServerIds.length > 0) {
      const removeIds = new Set(found.mcpServerIds);
      if (sc === "project" && root) {
        const cur = loadProjectMcpServers(root, ctx);
        const next = cur.filter((s) => !removeIds.has(s.id));
        if (next.length !== cur.length) await saveProjectMcpServers(root, next, ctx);
      } else if (sc === "global") {
        const cur = loadGlobalMcpServers(ctx);
        const next = cur.filter((s) => !removeIds.has(s.id));
        if (next.length !== cur.length) await saveGlobalMcpServers(ctx, next);
      }
    }

    await writePluginManifest(
      mPath,
      list.filter((p) => p.id.toLowerCase() !== cleanId)
    );
    try {
      recordSecurityAudit(ctx, {
        category: "agent",
        action: "plugin.remove",
        target: `${sc}:${found.id}`,
        decision: "revoked",
      });
    } catch {
      /* ignore */
    }
    return true;
  }
  return false;
}
