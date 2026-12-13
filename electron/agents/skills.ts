// Loader aman untuk Custom Skills (`.alexel/skills/*/SKILL.md` & `<userData>/skills/*/SKILL.md`)
// dan Custom Slash Commands (`.alexel/commands/*.md` & `<userData>/commands/*.md`).
// Workspace yang belum dipercaya (untrusted) hanya memuat definisi global; symlink escape ditolak.

import fs from "node:fs";
import path from "node:path";
import { isRealPathWithin, isSensitiveFilePath, isTrustedWorkspace, type Ctx } from "../util";

export type SkillScope = "global" | "project";
export type SkillKind = "skill" | "command";

export interface CustomSkillEntry {
  id: string;
  name: string;
  kind: SkillKind;
  scope: SkillScope;
  description: string;
  argumentHint?: string;
  body: string;
  filePath: string;
  trusted: boolean;
}

export interface SaveCustomSkillInput {
  id?: string;
  name: string;
  kind: SkillKind;
  scope: SkillScope;
  description?: string;
  argumentHint?: string;
  body: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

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

/** Parse frontmatter YAML sederhana (`name`, `description`, `args` / `argument-hint`) + isi markdown. */
export function parseSkillFrontmatter(raw: string): {
  name?: string;
  description?: string;
  argumentHint?: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!m) return { body: normalized.trim() };
  const fm: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    fm[kv[1].toLowerCase()] = val;
  }
  return {
    name: fm.name,
    description: fm.description,
    argumentHint: fm["argument-hint"] ?? fm.args,
    body: m[2].trim(),
  };
}

/** Ganti placeholder argumen (`$ARGUMENTS`, `{{args}}`, `$1..$9`) secara aman tanpa eksekusi shell. */
export function expandSkillTemplate(body: string, argsRaw: string): string {
  const trimmed = argsRaw.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  let out = body.replace(/\{\{\s*args\s*\}\}/gi, trimmed).replace(/\$ARGUMENTS\b/g, trimmed);
  out = out.replace(/\$([1-9])\b/g, (_m, idx) => parts[Number(idx) - 1] ?? "");
  return out.trim();
}

function safeReadMarkdown(allowedBase: string, filePath: string): string | null {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (st.size > 128 * 1024) return null;
    if (!isRealPathWithin(allowedBase, filePath)) return null;
    if (isSensitiveFilePath(filePath)) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function hasSymlinkComponent(rootDir: string, targetPath: string): boolean {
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

function scanScope(baseDir: string, scope: SkillScope): CustomSkillEntry[] {
  const out: CustomSkillEntry[] = [];
  const skillsDir = path.join(baseDir, "skills");
  if (fs.existsSync(skillsDir) && isRealPathWithin(baseDir, skillsDir)) {
    try {
      for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
        const skillDir = path.join(skillsDir, entry.name);
        if (!isRealPathWithin(skillsDir, skillDir)) continue;
        const mdPath = path.join(skillDir, "SKILL.md");
        const content = safeReadMarkdown(skillDir, mdPath);
        if (content != null) {
          const parsed = parseSkillFrontmatter(content);
          const slug = entry.name.toLowerCase();
          out.push({
            id: `${scope}:skill:${slug}`,
            name: (parsed.name || slug).trim(),
            kind: "skill",
            scope,
            description: parsed.description || "Custom skill",
            argumentHint: parsed.argumentHint,
            body: parsed.body,
            filePath: mdPath,
            trusted: true,
          });
        }
        // Support nested skill pack layout: skills/<pack>/<skill>/SKILL.md
        try {
          for (const sub of fs.readdirSync(skillDir, { withFileTypes: true })) {
            if (sub.isSymbolicLink() || !sub.isDirectory()) continue;
            const nestedDir = path.join(skillDir, sub.name);
            if (!isRealPathWithin(skillDir, nestedDir)) continue;
            const nestedMd = path.join(nestedDir, "SKILL.md");
            const nestedContent = safeReadMarkdown(nestedDir, nestedMd);
            if (nestedContent == null) continue;
            const parsed = parseSkillFrontmatter(nestedContent);
            const packSlug = entry.name.toLowerCase();
            const skillSlug = sub.name.toLowerCase();
            out.push({
              id: `${scope}:skill:${packSlug}/${skillSlug}`,
              name: (parsed.name || skillSlug).trim(),
              kind: "skill",
              scope,
              description: parsed.description || "Custom skill",
              argumentHint: parsed.argumentHint,
              body: parsed.body,
              filePath: nestedMd,
              trusted: true,
            });
          }
        } catch {
          /* abaikan sub-folder yang tidak bisa dibaca */
        }
      }
    } catch {
      /* abaikan folder yang tidak bisa dibaca */
    }
  }

  const cmdsDir = path.join(baseDir, "commands");
  if (fs.existsSync(cmdsDir) && isRealPathWithin(baseDir, cmdsDir)) {
    try {
      for (const entry of fs.readdirSync(cmdsDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;
        const mdPath = path.join(cmdsDir, entry.name);
        const content = safeReadMarkdown(cmdsDir, mdPath);
        if (content == null) continue;
        const parsed = parseSkillFrontmatter(content);
        const slug = entry.name.slice(0, -3).toLowerCase();
        out.push({
          id: `${scope}:command:${slug}`,
          name: (parsed.name || slug).trim(),
          kind: "command",
          scope,
          description: parsed.description || "Custom slash command",
          argumentHint: parsed.argumentHint,
          body: parsed.body,
          filePath: mdPath,
          trusted: true,
        });
      }
    } catch {
      /* abaikan */
    }
  }
  return out;
}

export function listSkillsAndCommands(ctx: Ctx, root?: string | null): { items: CustomSkillEntry[]; projectTrusted: boolean } {
  const items: CustomSkillEntry[] = scanScope(ctx.userData, "global");
  const projectTrusted = !!(root && isTrustedWorkspace(ctx, root));
  if (root && projectTrusted) {
    const alexelDir = path.join(root, ".alexel");
    if (fs.existsSync(alexelDir) && isRealPathWithin(root, alexelDir)) {
      items.push(...scanScope(alexelDir, "project"));
    }
  }
  return { items, projectTrusted };
}

export function saveCustomSkillOrCommand(ctx: Ctx, root: string | null | undefined, input: SaveCustomSkillInput): CustomSkillEntry {
  const slug = sanitizeSlug(input.id || input.name);
  if (input.scope === "project") {
    if (!root || !isTrustedWorkspace(ctx, root)) {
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
  if (input.description?.trim()) headerLines.push(`description: ${input.description.trim().replace(/\r?\n/g, " ")}`);
  if (input.argumentHint?.trim()) headerLines.push(`argument-hint: ${input.argumentHint.trim().replace(/\r?\n/g, " ")}`);
  headerLines.push(`---`, "");
  const content = `${headerLines.join("\n")}${input.body.trim()}\n`;
  fs.writeFileSync(target, content, { encoding: "utf8", mode: 0o644 });
  return {
    id: `${input.scope}:${input.kind}:${slug}`,
    name: slug,
    kind: input.kind,
    scope: input.scope,
    description: input.description?.trim() || (input.kind === "skill" ? "Custom skill" : "Custom slash command"),
    argumentHint: input.argumentHint?.trim() || undefined,
    body: input.body.trim(),
    filePath: target,
    trusted: true,
  };
}

export function deleteCustomSkillOrCommand(ctx: Ctx, root: string | null | undefined, id: string): boolean {
  const m = /^(global|project):(skill|command):([a-z0-9_-]+(?:\/[a-z0-9_-]+)?)$/i.exec(id.trim());
  if (!m) throw new Error("ID skill/command tidak valid.");
  const scope = m[1].toLowerCase() as SkillScope;
  const kind = m[2].toLowerCase() as SkillKind;
  const slug = m[3];
  if (kind === "command" && slug.includes("/")) throw new Error("ID skill/command tidak valid.");
  if (scope === "project" && (!root || !isTrustedWorkspace(ctx, root))) {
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
