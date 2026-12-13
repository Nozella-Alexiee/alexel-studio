// Manajer Skill Pack: pratinjau manifes (SHA-256) dan pasang Skill Pack dari folder lokal
// atau repositori GitHub (`owner/repo[@ref]`) ke `<userData>/skills/` atau `.alexel/skills/`.
// Menolak path traversal (`..`), symlink escape, dan biner/eksekusi mencurigakan.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitEnv, isRealPathWithin, isTrustedWorkspace, runCapture, type Ctx } from "../util";

export interface SkillPackFileEntry {
  rel: string;
  sha256: string;
  bytes: number;
}

export interface SkillPackPreview {
  source: string;
  files: SkillPackFileEntry[];
  warnings: string[];
}

const GITHUB_SPEC_RE = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:@([A-Za-z0-9_./-]+))?$/;
const ALLOWED_EXT_RE = /\.(md|txt|json)$/i;
const MAX_PACK_FILES = 60;
const MAX_PACK_FILE_BYTES = 256 * 1024;

function collectPackFiles(sourceDir: string): { files: SkillPackFileEntry[]; warnings: string[] } {
  const files: SkillPackFileEntry[] = [];
  const warnings: string[] = [];

  const visit = (dir: string) => {
    if (files.length >= MAX_PACK_FILES) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink() || !isRealPathWithin(sourceDir, abs)) {
        warnings.push(`Symlink ditolak: ${path.relative(sourceDir, abs)}`);
        continue;
      }
      if (entry.isDirectory()) {
        visit(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(sourceDir, abs).replace(/\\/g, "/");
        if (!ALLOWED_EXT_RE.test(entry.name)) {
          warnings.push(`Berkas non-dokumen dilewati: ${rel}`);
          continue;
        }
        const st = fs.statSync(abs);
        if (st.size > MAX_PACK_FILE_BYTES) {
          warnings.push(`Berkas terlalu besar dilewati: ${rel}`);
          continue;
        }
        const buf = fs.readFileSync(abs);
        const sha256 = createHash("sha256").update(buf).digest("hex");
        files.push({ rel, sha256, bytes: st.size });
      }
    }
  };

  visit(sourceDir);
  return { files, warnings };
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
    const { files, warnings } = collectPackFiles(dir);
    return { source, files, warnings };
  } finally {
    cleanup?.();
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

export async function installSkillPack(
  ctx: Ctx,
  source: string,
  opts: { scope: "global" | "project"; root?: string | null; packName?: string }
): Promise<{ installed: number; targetDir: string; files: SkillPackFileEntry[] }> {
  if (opts.scope === "project" && (!opts.root || !isTrustedWorkspace(ctx, opts.root))) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu.");
  }
  const { dir, cleanup } = await resolvePackSource(source);
  try {
    const { files } = collectPackFiles(dir);
    const mdFiles = files.filter((f) => f.rel.endsWith(".md"));
    if (!mdFiles.length) throw new Error("Tidak ada berkas skill/command (.md) yang valid di Skill Pack.");

    const packSlug = (opts.packName || path.basename(dir))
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

    let installed = 0;
    for (const f of mdFiles) {
      const norm = path.posix.normalize(f.rel);
      if (norm.startsWith("..") || path.isAbsolute(norm)) continue;
      const srcFile = path.join(dir, ...norm.split("/"));
      const destFile = path.join(targetDir, ...norm.split("/"));
      const destDir = path.dirname(destFile);
      if (!isRealPathWithin(targetDir, destDir, true) || hasSymlinkComponent(targetDir, destFile)) continue;
      fs.mkdirSync(destDir, { recursive: true });
      if (!isRealPathWithin(baseSkills, destDir, true)) continue;
      const destStat = fs.lstatSync(destFile, { throwIfNoEntry: false });
      if (destStat?.isSymbolicLink()) continue;
      fs.copyFileSync(srcFile, destFile);
      installed++;
    }
    return { installed, targetDir, files: mdFiles };
  } finally {
    cleanup?.();
  }
}
