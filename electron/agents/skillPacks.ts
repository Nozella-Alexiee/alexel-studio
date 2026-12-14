// Skill Pack Manager (`agentskills.io`): previews SHA-256 manifest split into Document Tier
// (`SKILL.md`, `references/`, `assets/`) vs Script Tier (`scripts/`, requiring explicit approval),
// and installs from local folders or GitHub repos (`owner/repo[@ref]`) into `<userData>/skills/` or `.alexel/skills/`.
// Rejects path traversal (`..`), symlink escapes, and hidden ELF/Mach-O/PE binaries.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitEnv, isRealPathWithin, isSensitiveFilePath, runCapture, type Ctx } from "../util";
import { hasSymlinkComponent, isBinaryExecutableHeader } from "./skills";
import { isTrustedWorkspaceOrWorktree } from "./worktree";

export type SkillPackTier = "document" | "script";
export type SkillPackCategory = "skill" | "reference" | "asset" | "script";

export interface SkillPackFileEntry {
  rel: string;
  sha256: string;
  bytes: number;
  tier: SkillPackTier;
  category: SkillPackCategory;
  requiresApproval: boolean;
}

export interface SkillPackPreview {
  source: string;
  files: SkillPackFileEntry[];
  documentFiles: SkillPackFileEntry[];
  scriptFiles: SkillPackFileEntry[];
  hasScripts: boolean;
  requiresApproval: boolean;
  warnings: string[];
}

export interface SkillPackInstallResult {
  installed: number;
  targetDir: string;
  files: SkillPackFileEntry[];
  documentFiles: SkillPackFileEntry[];
  scriptFiles: SkillPackFileEntry[];
  skippedScripts: SkillPackFileEntry[];
  requiresScriptApproval: boolean;
}

const GITHUB_SPEC_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:@([A-Za-z0-9_./-]+))?$/;
const ROOT_DOC_EXT_RE = /\.(md|txt|json|ya?ml)$/i;
const REF_DOC_EXT_RE = /\.(md|mdx|txt|json|ya?ml|toml|xml|csv|tsv|rst|adoc)$/i;
const ASSET_EXT_RE = /\.(md|txt|json|ya?ml|toml|xml|csv|svg|html|css|tmpl|hbs|j2|png|jpg|jpeg|webp|gif|ico)$/i;
const BINARY_IMAGE_ASSET_RE = /\.(png|jpg|jpeg|webp|gif|ico)$/i;
const SCRIPT_EXT_RE = /\.(sh|bash|zsh|fish|py|js|mjs|cjs|ts|rb|ps1|bat|cmd|pl|lua|awk|sed)$/i;
const MAX_PACK_FILES = 120;
const MAX_PACK_FILE_BYTES = 256 * 1024;

function classifyRelativePath(rel: string): "script" | "reference" | "asset" | "skill" {
  const parts = rel.split("/").map((p) => p.toLowerCase());
  // Check parent directory segments (excluding filename)
  const dirParts = parts.slice(0, -1);
  if (dirParts.includes("scripts")) return "script";
  if (dirParts.includes("references")) return "reference";
  if (dirParts.includes("assets")) return "asset";
  return "skill";
}

function collectPackFiles(sourceDir: string): {
  files: SkillPackFileEntry[];
  documentFiles: SkillPackFileEntry[];
  scriptFiles: SkillPackFileEntry[];
  warnings: string[];
} {
  const files: SkillPackFileEntry[] = [];
  const documentFiles: SkillPackFileEntry[] = [];
  const scriptFiles: SkillPackFileEntry[] = [];
  const warnings: string[] = [];

  const visit = (dir: string) => {
    if (files.length >= MAX_PACK_FILES) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= MAX_PACK_FILES) break;
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".DS_Store") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink() || hasSymlinkComponent(sourceDir, abs) || !isRealPathWithin(sourceDir, abs)) {
        warnings.push(`Symlink ditolak: ${path.relative(sourceDir, abs)}`);
        continue;
      }
      if (entry.isDirectory()) {
        visit(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(sourceDir, abs).replace(/\\/g, "/");
        if (isSensitiveFilePath(abs)) {
          warnings.push(`Berkas sensitif ditolak: ${rel}`);
          continue;
        }
        const st = fs.lstatSync(abs);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        if (st.size > MAX_PACK_FILE_BYTES) {
          warnings.push(`Berkas terlalu besar dilewati: ${rel}`);
          continue;
        }

        const buf = fs.readFileSync(abs);
        // Always reject hidden ELF, Mach-O, and PE binaries regardless of directory or extension
        if (isBinaryExecutableHeader(buf)) {
          warnings.push(`Biner eksekusi (ELF/Mach-O/PE) ditolak: ${rel}`);
          continue;
        }

        const category = classifyRelativePath(rel);
        const hasNullBytes = buf.subarray(0, 4096).includes(0);

        if (category === "script") {
          const hasShebang = buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21; // #!
          if (hasNullBytes || (!SCRIPT_EXT_RE.test(entry.name) && !hasShebang)) {
            warnings.push(`Berkas skrip tidak valid/biner ditolak: ${rel}`);
            continue;
          }
          const sha256 = createHash("sha256").update(buf).digest("hex");
          const item: SkillPackFileEntry = {
            rel,
            sha256,
            bytes: st.size,
            tier: "script",
            category: "script",
            requiresApproval: true,
          };
          files.push(item);
          scriptFiles.push(item);
          continue;
        }

        if (category === "reference") {
          if (hasNullBytes || !REF_DOC_EXT_RE.test(entry.name)) {
            warnings.push(`Berkas referensi non-teks dilewati: ${rel}`);
            continue;
          }
        } else if (category === "asset") {
          if (!ASSET_EXT_RE.test(entry.name) || (hasNullBytes && !BINARY_IMAGE_ASSET_RE.test(entry.name))) {
            warnings.push(`Berkas aset tidak didukung dilewati: ${rel}`);
            continue;
          }
        } else {
          if (hasNullBytes || !ROOT_DOC_EXT_RE.test(entry.name)) {
            warnings.push(`Berkas non-dokumen dilewati: ${rel}`);
            continue;
          }
        }

        const sha256 = createHash("sha256").update(buf).digest("hex");
        const item: SkillPackFileEntry = {
          rel,
          sha256,
          bytes: st.size,
          tier: "document",
          category,
          requiresApproval: false,
        };
        files.push(item);
        documentFiles.push(item);
      }
    }
  };

  visit(sourceDir);
  return { files, documentFiles, scriptFiles, warnings };
}

async function resolvePackSource(sourceRaw: string): Promise<{ dir: string; cleanup?: () => void }> {
  const s = sourceRaw.trim();
  if (!s) throw new Error("Sumber Skill Pack tidak boleh kosong.");
  const m = GITHUB_SPEC_RE.exec(s);
  if (m && !fs.existsSync(s)) {
    const [, slug, ref] = m;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-skillpack-"));
    const args = ["clone", "--depth", "1"];
    if (ref) {
      if (ref.startsWith("-")) {
        fs.rmSync(tmp, { recursive: true, force: true });
        throw new Error("Ref branch tidak valid.");
      }
      args.push("--branch", ref);
    }
    args.push("--", `https://github.com/${slug}.git`, tmp);
    const r = await runCapture("git", args, { env: gitEnv(), timeoutMs: 45_000 });
    if (!r.success) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw new Error(r.stderr.trim() || `Gagal mengambil Skill Pack dari ${slug}`);
    }
    return { dir: tmp, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
  }
  const resolved = path.resolve(s);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error("Folder Skill Pack lokal atau repositori GitHub (`owner/repo`) tidak ditemukan.");
  }
  return { dir: resolved };
}

export async function previewSkillPack(source: string): Promise<SkillPackPreview> {
  const { dir, cleanup } = await resolvePackSource(source);
  try {
    const { files, documentFiles, scriptFiles, warnings } = collectPackFiles(dir);
    return {
      source,
      files,
      documentFiles,
      scriptFiles,
      hasScripts: scriptFiles.length > 0,
      requiresApproval: scriptFiles.length > 0,
      warnings,
    };
  } finally {
    cleanup?.();
  }
}

export async function installSkillPack(
  ctx: Ctx,
  source: string,
  opts: { scope: "global" | "project"; root?: string | null; packName?: string; approveScripts?: boolean }
): Promise<SkillPackInstallResult> {
  if (opts.scope === "project" && (!opts.root || !isTrustedWorkspaceOrWorktree(ctx, opts.root))) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu.");
  }
  const { dir, cleanup } = await resolvePackSource(source);
  try {
    const { documentFiles, scriptFiles } = collectPackFiles(dir);
    const hasMarkdown = documentFiles.some((f) => f.rel.toLowerCase().endsWith(".md"));
    if (!hasMarkdown) throw new Error("Tidak ada berkas skill/command (.md) yang valid di Skill Pack.");

    const packSlug =
      (opts.packName || path.basename(dir))
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "skill-pack";
    const scopeRoot = opts.scope === "global" ? ctx.userData : opts.root!;
    const baseSkills = opts.scope === "global" ? path.join(ctx.userData, "skills") : path.join(opts.root!, ".alexel", "skills");
    const targetDir = path.join(baseSkills, packSlug);
    if (!isRealPathWithin(scopeRoot, targetDir, false) || hasSymlinkComponent(scopeRoot, targetDir)) {
      throw new Error("Target instalasi berada di luar folder skills.");
    }
    fs.mkdirSync(targetDir, { recursive: true });
    if (!isRealPathWithin(baseSkills, targetDir)) {
      throw new Error("Target instalasi berada di luar folder skills.");
    }

    const approvedScripts = opts.approveScripts === true ? scriptFiles : [];
    const skippedScripts = opts.approveScripts === true ? [] : scriptFiles;
    const toInstall = [...documentFiles, ...approvedScripts];

    const copiedDocs: SkillPackFileEntry[] = [];
    const copiedScripts: SkillPackFileEntry[] = [];
    for (const f of toInstall) {
      const norm = path.posix.normalize(f.rel);
      if (norm.startsWith("..") || path.isAbsolute(norm)) continue;
      const srcFile = path.join(dir, ...norm.split("/"));
      const destFile = path.join(targetDir, ...norm.split("/"));
      const destDir = path.dirname(destFile);
      if (!isRealPathWithin(dir, srcFile) || hasSymlinkComponent(dir, srcFile)) continue;
      if (!isRealPathWithin(targetDir, destDir, true) || hasSymlinkComponent(targetDir, destFile)) continue;
      fs.mkdirSync(destDir, { recursive: true });
      if (!isRealPathWithin(baseSkills, destDir, true)) continue;
      const destStat = fs.lstatSync(destFile, { throwIfNoEntry: false });
      if (destStat?.isSymbolicLink()) continue;
      // Write file with non-executable permissions (0o644) — scripts are never auto-chmod +x or executed
      const buf = fs.readFileSync(srcFile);
      if (isBinaryExecutableHeader(buf)) continue;
      fs.writeFileSync(destFile, buf, { mode: 0o644 });
      if (f.tier === "script") copiedScripts.push(f);
      else copiedDocs.push(f);
    }

    const copiedAll = [...copiedDocs, ...copiedScripts];
    return {
      installed: copiedAll.length,
      targetDir,
      files: copiedAll,
      documentFiles: copiedDocs,
      scriptFiles: copiedScripts,
      skippedScripts,
      requiresScriptApproval: skippedScripts.length > 0,
    };
  } finally {
    cleanup?.();
  }
}
