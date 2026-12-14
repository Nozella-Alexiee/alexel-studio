// Secure loader for Agent Skills (`agentskills.io`: `<userData>/skills/*/SKILL.md`, `.alexel/skills/*/SKILL.md`,
// plus installed plugin skills) and Custom Slash Commands (`commands/*.md`).
// Untrusted workspaces only load global definitions; symlink escapes and sensitive files are rejected.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isRealPathWithin, isSensitiveFilePath, type Ctx } from "../util";
import { isTrustedWorkspaceOrWorktree } from "./worktree";

export type SkillScope = "global" | "project";
export type SkillKind = "skill" | "command";

export interface SkillScriptEntry {
  name: string;
  sha256: string;
}

export interface CustomSkillEntry {
  id: string;
  name: string;
  kind: SkillKind;
  scope: SkillScope;
  description: string;
  argumentHint?: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
  references: string[];
  assets: string[];
  scripts: SkillScriptEntry[];
  hasScripts: boolean;
  body: string;
  filePath: string;
  trusted: boolean;
}

export type AgentSkill = CustomSkillEntry;

export interface SaveCustomSkillInput {
  id?: string;
  name: string;
  kind: SkillKind;
  scope: SkillScope;
  description?: string;
  argumentHint?: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
  body: string;
}

export interface ParsedSkillFrontmatter {
  name?: string;
  description?: string;
  argumentHint?: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
  body: string;
}

export interface SkillDocumentResult {
  skillId: string;
  name: string;
  relPath: string;
  content: string;
  truncated: boolean;
  references: string[];
  assets: string[];
  scripts: SkillScriptEntry[];
  hasScripts: boolean;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  metadata?: Record<string, string>;
}

export interface SkillMetadataSummary {
  id: string;
  name: string;
  kind: SkillKind;
  scope: SkillScope;
  description: string;
  hasScripts: boolean;
  referenceCount: number;
  assetCount: number;
}

export const MAX_SKILL_DOC_BYTES = 128 * 1024;
const MAX_SCRIPT_HASH_BYTES = 1024 * 1024;
const MAX_SUBDIR_FILES = 100;
const MAX_SUBDIR_DEPTH = 4;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RESERVED_SKILL_SUBDIRS = new Set(["references", "assets", "scripts"]);

function sanitizeSlug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!s || !SLUG_RE.test(s)) throw new Error("Nama skill/command tidak valid (gunakan huruf, angka, '-' atau '_').");
  return s;
}

function unquoteYamlScalar(raw: string): string {
  const val = raw.trim();
  if ((val.startsWith('"') && val.endsWith('"') && val.length >= 2) || (val.startsWith("'") && val.endsWith("'") && val.length >= 2)) {
    return val.slice(1, -1);
  }
  return val;
}

function parseAllowedToolsScalar(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((item) => unquoteYamlScalar(item))
      .filter(Boolean);
  }
  if (trimmed.includes(",")) {
    return trimmed
      .split(",")
      .map((item) => unquoteYamlScalar(item))
      .filter(Boolean);
  }
  return trimmed
    .split(/\s+/)
    .map((item) => unquoteYamlScalar(item))
    .filter(Boolean);
}

function parseInlineMetadataMap(raw: string): Record<string, string> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  // Try strict JSON first
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (k.trim() && v !== undefined && v !== null) out[k.trim()] = String(v);
      }
      return Object.keys(out).length ? out : null;
    }
  } catch {
    /* fallback to simple YAML flow mapping */
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return null;
  const out: Record<string, string> = {};
  for (const part of inner.split(",")) {
    const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(part.trim());
    if (!m) continue;
    out[m[1].trim()] = unquoteYamlScalar(m[2]);
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Parse `agentskills.io` YAML frontmatter (`name`, `description`, `license`, `compatibility`,
 * `allowed-tools`/`allowedTools`, `metadata`, `argument-hint`/`args`) + markdown body.
 */
export function parseSkillFrontmatter(raw: string): ParsedSkillFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized);
  if (!m) return { body: normalized.trim() };

  const fm: Record<string, string> = {};
  let allowedTools: string[] = [];
  const metadata: Record<string, string> = {};
  let activeBlock: "allowed-tools" | "metadata" | null = null;

  for (const rawLine of m[1].split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const isIndented = /^[ \t]+/.test(rawLine);

    if (isIndented && activeBlock) {
      if (activeBlock === "allowed-tools") {
        const li = /^-\s+(.+)$/.exec(trimmed);
        if (li) {
          const tool = unquoteYamlScalar(li[1]);
          if (tool) allowedTools.push(tool);
        }
        continue;
      }
      if (activeBlock === "metadata") {
        const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed);
        if (kv && kv[2].trim() !== "") {
          metadata[kv[1].trim()] = unquoteYamlScalar(kv[2]);
        }
        continue;
      }
    }

    activeBlock = null;
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const valRaw = kv[2].trim();

    if (key === "allowed-tools" || key === "allowedtools") {
      if (!valRaw) {
        activeBlock = "allowed-tools";
      } else {
        allowedTools = [...allowedTools, ...parseAllowedToolsScalar(valRaw)];
      }
      continue;
    }

    if (key === "metadata") {
      if (!valRaw) {
        activeBlock = "metadata";
      } else {
        const inline = parseInlineMetadataMap(valRaw);
        if (inline) Object.assign(metadata, inline);
      }
      continue;
    }

    if (valRaw) {
      fm[key] = unquoteYamlScalar(valRaw);
    }
  }

  const dedupedTools = [...new Set(allowedTools)];
  return {
    name: fm.name,
    description: fm.description,
    argumentHint: fm["argument-hint"] ?? fm.args,
    ...(fm.license ? { license: fm.license } : {}),
    ...(fm.compatibility ? { compatibility: fm.compatibility } : {}),
    ...(dedupedTools.length ? { allowedTools: dedupedTools } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}),
    body: (m[2] ?? "").trim(),
  };
}

/** Replace argument placeholders (`$ARGUMENTS`, `{{args}}`, `$1..$9`) safely without shell execution. */
export function expandSkillTemplate(body: string, argsRaw: string): string {
  const trimmed = argsRaw.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  let out = body.replace(/\{\{\s*args\s*\}\}/gi, trimmed).replace(/\$ARGUMENTS\b/g, trimmed);
  out = out.replace(/\$([1-9])\b/g, (_m, idx) => parts[Number(idx) - 1] ?? "");
  return out.trim();
}

/** Detect compiled executable magic bytes (ELF, Mach-O 32/64/Fat, PE/MZ). */
export function isBinaryExecutableHeader(buf: Uint8Array): boolean {
  if (buf.length < 2) return false;
  // PE / MZ executable
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  if (buf.length < 4) return false;
  // ELF (\x7fELF)
  if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
  // Mach-O (32/64 LE/BE) & Universal/Fat binary
  const u32 = ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]) >>> 0;
  return (
    u32 === 0xfeedface ||
    u32 === 0xfeedfacf ||
    u32 === 0xcefaedfe ||
    u32 === 0xcffaedfe ||
    u32 === 0xcafebabe ||
    u32 === 0xbebafeca
  );
}

export function hasSymlinkComponent(rootDir: string, targetPath: string): boolean {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  let cur = absRoot;
  for (const seg of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, seg);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) return true;
  }
  return false;
}

function safeReadMarkdown(allowedBase: string, filePath: string): string | null {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (st.size > MAX_SKILL_DOC_BYTES) return null;
    if (hasSymlinkComponent(allowedBase, filePath) || !isRealPathWithin(allowedBase, filePath)) return null;
    if (isSensitiveFilePath(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    if (isBinaryExecutableHeader(buf) || buf.subarray(0, 4096).includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

function walkSkillSubdir(skillDir: string, subName: "references" | "assets" | "scripts"): string[] {
  const root = path.join(skillDir, subName);
  const st = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
  if (hasSymlinkComponent(skillDir, root) || !isRealPathWithin(skillDir, root)) return [];

  const found: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (depth > MAX_SUBDIR_DEPTH || found.length >= MAX_SUBDIR_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= MAX_SUBDIR_FILES) break;
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".DS_Store") continue;
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (hasSymlinkComponent(skillDir, abs) || !isRealPathWithin(skillDir, abs)) continue;
      if (entry.isDirectory()) {
        visit(abs, depth + 1);
      } else if (entry.isFile()) {
        if (isSensitiveFilePath(abs)) continue;
        found.push(abs);
      }
    }
  };
  visit(root, 0);
  return found.sort();
}

/** Index standard `agentskills.io` subdirectories (`references/`, `assets/`, `scripts/`) safely. */
export function indexSkillSubdirs(skillDir: string): {
  references: string[];
  assets: string[];
  scripts: SkillScriptEntry[];
  hasScripts: boolean;
} {
  const references = walkSkillSubdir(skillDir, "references").map((abs) =>
    path.relative(skillDir, abs).replace(/\\/g, "/")
  );
  const assets = walkSkillSubdir(skillDir, "assets").map((abs) =>
    path.relative(skillDir, abs).replace(/\\/g, "/")
  );
  const scriptsRoot = path.join(skillDir, "scripts");
  const scripts: SkillScriptEntry[] = [];
  for (const abs of walkSkillSubdir(skillDir, "scripts")) {
    try {
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_SCRIPT_HASH_BYTES) continue;
      const buf = fs.readFileSync(abs);
      const sha256 = createHash("sha256").update(buf).digest("hex");
      const name = path.relative(scriptsRoot, abs).replace(/\\/g, "/");
      scripts.push({ name, sha256 });
    } catch {
      /* ignore unreadable script */
    }
  }
  return { references, assets, scripts, hasScripts: scripts.length > 0 };
}

function buildSkillEntry(
  id: string,
  fallbackSlug: string,
  scope: SkillScope,
  skillDir: string,
  mdPath: string,
  content: string
): CustomSkillEntry {
  const parsed = parseSkillFrontmatter(content);
  const indexed = indexSkillSubdirs(skillDir);
  return {
    id,
    name: (parsed.name || fallbackSlug).trim(),
    kind: "skill",
    scope,
    description: parsed.description || "Custom skill",
    ...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
    ...(parsed.license ? { license: parsed.license } : {}),
    ...(parsed.compatibility ? { compatibility: parsed.compatibility } : {}),
    ...(parsed.allowedTools ? { allowedTools: parsed.allowedTools } : {}),
    ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
    references: indexed.references,
    assets: indexed.assets,
    scripts: indexed.scripts,
    hasScripts: indexed.hasScripts,
    body: parsed.body,
    filePath: mdPath,
    trusted: true,
  };
}

function scanSkillsFolder(skillsDir: string, baseBoundary: string, scope: SkillScope, idPrefix = ""): CustomSkillEntry[] {
  const out: CustomSkillEntry[] = [];
  if (!fs.existsSync(skillsDir) || hasSymlinkComponent(baseBoundary, skillsDir) || !isRealPathWithin(baseBoundary, skillsDir)) {
    return out;
  }
  try {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const skillDir = path.join(skillsDir, entry.name);
      if (!isRealPathWithin(skillsDir, skillDir)) continue;
      const mdPath = path.join(skillDir, "SKILL.md");
      const content = safeReadMarkdown(skillDir, mdPath);
      if (content != null) {
        const slug = entry.name.toLowerCase();
        out.push(buildSkillEntry(`${scope}:skill:${idPrefix}${slug}`, slug, scope, skillDir, mdPath, content));
      }
      // Support nested skill pack layout: skills/<pack>/<skill>/SKILL.md
      try {
        for (const sub of fs.readdirSync(skillDir, { withFileTypes: true })) {
          if (sub.isSymbolicLink() || !sub.isDirectory()) continue;
          if (RESERVED_SKILL_SUBDIRS.has(sub.name.toLowerCase())) continue;
          const nestedDir = path.join(skillDir, sub.name);
          if (!isRealPathWithin(skillDir, nestedDir)) continue;
          const nestedMd = path.join(nestedDir, "SKILL.md");
          const nestedContent = safeReadMarkdown(nestedDir, nestedMd);
          if (nestedContent == null) continue;
          const packSlug = entry.name.toLowerCase();
          const skillSlug = sub.name.toLowerCase();
          out.push(
            buildSkillEntry(
              `${scope}:skill:${idPrefix}${packSlug}/${skillSlug}`,
              skillSlug,
              scope,
              nestedDir,
              nestedMd,
              nestedContent
            )
          );
        }
      } catch {
        /* ignore unreadable sub-folders */
      }
    }
  } catch {
    /* ignore unreadable skills folder */
  }
  return out;
}

function scanCommandsFolder(cmdsDir: string, baseBoundary: string, scope: SkillScope, idPrefix = ""): CustomSkillEntry[] {
  const out: CustomSkillEntry[] = [];
  if (!fs.existsSync(cmdsDir) || hasSymlinkComponent(baseBoundary, cmdsDir) || !isRealPathWithin(baseBoundary, cmdsDir)) {
    return out;
  }
  try {
    for (const entry of fs.readdirSync(cmdsDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
      const mdPath = path.join(cmdsDir, entry.name);
      const content = safeReadMarkdown(cmdsDir, mdPath);
      if (content == null) continue;
      const parsed = parseSkillFrontmatter(content);
      const slug = entry.name.slice(0, -3).toLowerCase();
      out.push({
        id: `${scope}:command:${idPrefix}${slug}`,
        name: (parsed.name || slug).trim(),
        kind: "command",
        scope,
        description: parsed.description || "Custom slash command",
        ...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
        ...(parsed.license ? { license: parsed.license } : {}),
        ...(parsed.compatibility ? { compatibility: parsed.compatibility } : {}),
        ...(parsed.allowedTools ? { allowedTools: parsed.allowedTools } : {}),
        ...(parsed.metadata ? { metadata: parsed.metadata } : {}),
        references: [],
        assets: [],
        scripts: [],
        hasScripts: false,
        body: parsed.body,
        filePath: mdPath,
        trusted: true,
      });
    }
  } catch {
    /* ignore */
  }
  return out;
}

function scanScope(baseDir: string, scope: SkillScope): CustomSkillEntry[] {
  const out: CustomSkillEntry[] = [];
  out.push(...scanSkillsFolder(path.join(baseDir, "skills"), baseDir, scope));
  out.push(...scanCommandsFolder(path.join(baseDir, "commands"), baseDir, scope));

  // Discover skills & commands installed by Agent Plugins (`plugins/<id>/{skills,commands}`)
  const pluginsDir = path.join(baseDir, "plugins");
  if (fs.existsSync(pluginsDir) && !hasSymlinkComponent(baseDir, pluginsDir) && isRealPathWithin(baseDir, pluginsDir)) {
    try {
      for (const entry of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        const pluginDir = path.join(pluginsDir, entry.name);
        if (!isRealPathWithin(pluginsDir, pluginDir)) continue;
        const prefix = `plugin:${entry.name.toLowerCase()}/`;
        out.push(...scanSkillsFolder(path.join(pluginDir, "skills"), pluginDir, scope, prefix));
        out.push(...scanCommandsFolder(path.join(pluginDir, "commands"), pluginDir, scope, prefix));
      }
    } catch {
      /* ignore */
    }
  }
  return out;
}

export function listSkillsAndCommands(ctx: Ctx, root?: string | null): { items: CustomSkillEntry[]; projectTrusted: boolean } {
  const items: CustomSkillEntry[] = scanScope(ctx.userData, "global");
  const projectTrusted = !!(root && isTrustedWorkspaceOrWorktree(ctx, root));
  if (root && projectTrusted) {
    const alexelDir = path.join(root, ".alexel");
    if (fs.existsSync(alexelDir) && isRealPathWithin(root, alexelDir)) {
      items.push(...scanScope(alexelDir, "project"));
    }
  }
  return { items, projectTrusted };
}

/**
 * Load full `SKILL.md` (when `relPath` is omitted or `"SKILL.md"`) or a read-only `references/`/`assets/` file
 * for an accessible skill (128 KiB cap, strict `isRealPathWithin` + symlink guard, NEVER reads/executes `scripts/`).
 */
export function readSkillDocument(
  ctx: Ctx,
  root: string | null | undefined,
  skillId: string,
  relPath?: string | null
): SkillDocumentResult {
  const query = skillId.trim();
  if (!query) throw new Error("ID skill tidak boleh kosong.");
  const { items } = listSkillsAndCommands(ctx, root);
  const lower = query.toLowerCase();
  const entry =
    items.find((i) => i.id === query) ??
    items.find((i) => i.id.toLowerCase() === lower) ??
    items.find((i) => i.scope === "project" && i.name.toLowerCase() === lower) ??
    items.find((i) => i.name.toLowerCase() === lower);

  if (!entry) {
    throw new Error(`Skill atau command '${query}' tidak ditemukan atau berada di workspace yang belum dipercaya.`);
  }

  const skillDir = path.dirname(entry.filePath);
  const rawRel = (relPath ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const isMainDoc = !rawRel || rawRel.toLowerCase() === "skill.md";

  let targetPath: string;
  let normalizedRel: string;

  if (isMainDoc) {
    targetPath = entry.filePath;
    normalizedRel = entry.kind === "skill" ? "SKILL.md" : path.basename(entry.filePath);
  } else {
    if (entry.kind !== "skill") {
      throw new Error("Custom command hanya memiliki satu berkas markdown dan tidak memiliki subdirektori.");
    }
    if (rawRel.includes("\0") || path.posix.isAbsolute(rawRel)) {
      throw new Error("Path dokumen skill tidak valid.");
    }
    const norm = path.posix.normalize(rawRel);
    if (norm.startsWith("..") || norm.includes("/../") || norm === "..") {
      throw new Error("Path traversal di luar direktori skill ditolak.");
    }
    if (norm === "scripts" || norm.startsWith("scripts/")) {
      throw new Error("Akses langsung ke berkas di scripts/ tidak diizinkan melalui ReadSkill; skrip memerlukan persetujuan eksekusi eksplisit.");
    }
    if (!norm.startsWith("references/") && !norm.startsWith("assets/")) {
      throw new Error("ReadSkill hanya dapat membaca SKILL.md atau berkas di bawah references/ dan assets/.");
    }
    targetPath = path.join(skillDir, ...norm.split("/"));
    normalizedRel = norm;
  }

  if (hasSymlinkComponent(skillDir, targetPath) || !isRealPathWithin(skillDir, targetPath)) {
    throw new Error("Path berkas skill berada di luar direktori yang diizinkan atau menggunakan symlink.");
  }
  if (isSensitiveFilePath(targetPath)) {
    throw new Error("Berkas sensitif tidak diizinkan dibaca melalui ReadSkill.");
  }
  const st = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Berkas '${normalizedRel}' tidak ditemukan pada skill '${entry.name}'.`);
  }

  const readBytes = Math.min(st.size, MAX_SKILL_DOC_BYTES);
  const buf = Buffer.alloc(readBytes);
  if (readBytes > 0) {
    const fd = fs.openSync(targetPath, "r");
    try {
      fs.readSync(fd, buf, 0, readBytes, 0);
    } finally {
      fs.closeSync(fd);
    }
  }
  if (isBinaryExecutableHeader(buf) || buf.subarray(0, 4096).includes(0)) {
    throw new Error(`Berkas '${normalizedRel}' berupa biner dan tidak dapat dibaca sebagai dokumen teks.`);
  }

  return {
    skillId: entry.id,
    name: entry.name,
    relPath: normalizedRel,
    content: buf.toString("utf8"),
    truncated: st.size > MAX_SKILL_DOC_BYTES,
    references: entry.references,
    assets: entry.assets,
    scripts: entry.scripts,
    hasScripts: entry.hasScripts,
    ...(entry.license ? { license: entry.license } : {}),
    ...(entry.compatibility ? { compatibility: entry.compatibility } : {}),
    ...(entry.allowedTools ? { allowedTools: entry.allowedTools } : {}),
    ...(entry.metadata ? { metadata: entry.metadata } : {}),
  };
}

/** Compact Tier 1 skill metadata (no full SKILL.md bodies) for progressive disclosure. */
export function listSkillMetadata(ctx: Ctx, root?: string | null): SkillMetadataSummary[] {
  const { items } = listSkillsAndCommands(ctx, root);
  return items
    .filter((i) => i.kind === "skill")
    .map((i) => ({
      id: i.id,
      name: i.name,
      kind: i.kind,
      scope: i.scope,
      description: i.description.replace(/\s+/g, " ").trim().slice(0, 160),
      hasScripts: i.hasScripts,
      referenceCount: i.references.length,
      assetCount: i.assets.length,
    }));
}

/**
 * Format compact Tier 1 metadata block (~50–80 tokens/skill) for agent system prompts.
 * Never embeds full SKILL.md bodies; agents call `ReadSkill` on demand for Tier 2/3.
 */
export function formatSkillsMetadataPrompt(ctx: Ctx, root?: string | null, maxSkills = 40): string {
  const list = listSkillMetadata(ctx, root).slice(0, maxSkills);
  if (!list.length) return "";
  const lines = [
    "Available Agent Skills (Progressive Disclosure — ONLY metadata is shown; call `ReadSkill` with `skill_id` to load full `SKILL.md` or `references/`/`assets/` on demand; executing `scripts/` always requires Bash confirmation + workspace trust):",
  ];
  for (const s of list) {
    const flags: string[] = [];
    if (s.referenceCount > 0) flags.push(`refs:${s.referenceCount}`);
    if (s.assetCount > 0) flags.push(`assets:${s.assetCount}`);
    if (s.hasScripts) flags.push("hasScripts:true");
    const suffix = flags.length ? ` (${flags.join(", ")})` : "";
    lines.push(`- [${s.id}] ${s.name}: ${s.description}${suffix}`);
  }
  return lines.join("\n");
}

export function saveCustomSkillOrCommand(ctx: Ctx, root: string | null | undefined, input: SaveCustomSkillInput): CustomSkillEntry {
  const slug = sanitizeSlug(input.id || input.name);
  if (input.scope === "project") {
    if (!root || !isTrustedWorkspaceOrWorktree(ctx, root)) {
      throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menyimpan skill/command proyek.");
    }
  }
  const scopeRoot = input.scope === "global" ? ctx.userData : root!;
  const baseDir = input.scope === "global" ? ctx.userData : path.join(root!, ".alexel");
  const subDir = input.kind === "skill" ? path.join(baseDir, "skills", slug) : path.join(baseDir, "commands");
  const target = input.kind === "skill" ? path.join(subDir, "SKILL.md") : path.join(subDir, `${slug}.md`);
  if (!isRealPathWithin(scopeRoot, subDir, true) || hasSymlinkComponent(scopeRoot, target)) {
    throw new Error("Path target berada di luar direktori yang diizinkan.");
  }
  fs.mkdirSync(subDir, { recursive: true });
  if (!isRealPathWithin(baseDir, subDir, true) || !isRealPathWithin(baseDir, target)) {
    throw new Error("Path target berada di luar direktori yang diizinkan.");
  }
  const existingTarget = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existingTarget?.isSymbolicLink()) {
    throw new Error("Path target tidak boleh berupa symlink.");
  }
  const headerLines = [`---`, `name: ${slug}`];
  const cleanLine = (s: string) => s.trim().replace(/\r?\n/g, " ");
  if (input.description?.trim()) headerLines.push(`description: ${cleanLine(input.description)}`);
  if (input.argumentHint?.trim()) headerLines.push(`argument-hint: ${cleanLine(input.argumentHint)}`);
  if (input.license?.trim()) headerLines.push(`license: ${cleanLine(input.license)}`);
  if (input.compatibility?.trim()) headerLines.push(`compatibility: ${cleanLine(input.compatibility)}`);
  if (Array.isArray(input.allowedTools) && input.allowedTools.length) {
    const cleanTools = input.allowedTools.map(cleanLine).filter(Boolean);
    if (cleanTools.length) headerLines.push(`allowed-tools: ${cleanTools.join(" ")}`);
  }
  if (input.metadata && Object.keys(input.metadata).length) {
    headerLines.push(`metadata:`);
    for (const [k, v] of Object.entries(input.metadata)) {
      if (/^[A-Za-z0-9_.-]+$/.test(k) && v !== undefined) {
        headerLines.push(`  ${k}: ${JSON.stringify(cleanLine(String(v)))}`);
      }
    }
  }
  headerLines.push(`---`, "");
  const content = `${headerLines.join("\n")}${input.body.trim()}\n`;
  fs.writeFileSync(target, content, { encoding: "utf8", mode: 0o644 });
  const indexed = input.kind === "skill" ? indexSkillSubdirs(subDir) : { references: [], assets: [], scripts: [], hasScripts: false };
  return {
    id: `${input.scope}:${input.kind}:${slug}`,
    name: slug,
    kind: input.kind,
    scope: input.scope,
    description: input.description?.trim() || (input.kind === "skill" ? "Custom skill" : "Custom slash command"),
    ...(input.argumentHint?.trim() ? { argumentHint: input.argumentHint.trim() } : {}),
    ...(input.license?.trim() ? { license: input.license.trim() } : {}),
    ...(input.compatibility?.trim() ? { compatibility: input.compatibility.trim() } : {}),
    ...(input.allowedTools?.length ? { allowedTools: input.allowedTools.map(cleanLine).filter(Boolean) } : {}),
    ...(input.metadata && Object.keys(input.metadata).length ? { metadata: { ...input.metadata } } : {}),
    references: indexed.references,
    assets: indexed.assets,
    scripts: indexed.scripts,
    hasScripts: indexed.hasScripts,
    body: input.body.trim(),
    filePath: target,
    trusted: true,
  };
}

export function deleteCustomSkillOrCommand(ctx: Ctx, root: string | null | undefined, id: string): boolean {
  const trimmed = id.trim();
  if (/^(global|project):(skill|command):plugin:/i.test(trimmed)) {
    throw new Error("Skill ini dikelola oleh Plugin. Hapus plugin dari tab Plugins untuk menghapusnya.");
  }
  const m = /^(global|project):(skill|command):([a-z0-9_-]+(?:\/[a-z0-9_-]+)?)$/i.exec(trimmed);
  if (!m) throw new Error("ID skill/command tidak valid.");
  const scope = m[1].toLowerCase() as SkillScope;
  const kind = m[2].toLowerCase() as SkillKind;
  const slug = m[3];
  if (kind === "command" && slug.includes("/")) throw new Error("ID skill/command tidak valid.");
  if (scope === "project" && (!root || !isTrustedWorkspaceOrWorktree(ctx, root))) {
    throw new Error("Workspace belum dipercaya.");
  }
  const baseDir = scope === "global" ? ctx.userData : path.join(root!, ".alexel");
  if (kind === "skill") {
    const dir = path.join(baseDir, "skills", ...slug.split("/"));
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !isRealPathWithin(path.join(baseDir, "skills"), dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }
  const file = path.join(baseDir, "commands", `${slug}.md`);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !isRealPathWithin(path.join(baseDir, "commands"), file)) return false;
  fs.unlinkSync(file);
  return true;
}
