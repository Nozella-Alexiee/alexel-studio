// Isolasi Git Worktree untuk sesi agen paralel: buat worktree terpisah di userData/worktrees,
// tinjau perubahan, gabungkan (merge) kembali ke branch utama, dan bersihkan.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { git, validRef } from "../git";
import { gitEnv, runCapture, type Ctx } from "../util";

export interface WorktreeInfo {
  path: string;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  repoRoot: string;
}

export interface WorktreeEntry {
  path: string;
  head: string;
  branch: string | null;
  isMain: boolean;
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

async function repoTopAndBranch(dir: string): Promise<{ root: string; branch: string; headSha: string }> {
  if (!dir || !fs.existsSync(dir)) throw new Error("Folder project tidak ditemukan.");
  const root = path.resolve(dir, (await git(dir, ["rev-parse", "--show-cdup"], "git rev-parse")).trim());
  const headRes = await runCapture("git", ["rev-parse", "--verify", "HEAD"], { cwd: root, env: gitEnv(), timeoutMs: 10_000 });
  if (!headRes.success) throw new Error("Repositori belum memiliki commit. Buat commit awal dulu sebelum memakai worktree.");
  const headSha = headRes.stdout.trim();
  const rawBranch = (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"], "git branch")).trim();
  // Saat detached HEAD, pakai SHA commit dasar agar diff bekerja (bukan HEAD..HEAD yang selalu kosong).
  const branch = !rawBranch || rawBranch === "HEAD" ? headSha : rawBranch;
  return { root, branch, headSha };
}

export async function createAgentWorktree(ctx: Ctx, repoDir: string, label?: string): Promise<WorktreeInfo> {
  const { root, branch: baseBranch, headSha: baseCommit } = await repoTopAndBranch(repoDir);
  const slug = (label ?? "task")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "task";
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const branch = `alexel/${slug}-${stamp}`;
  if (!validRef(branch)) throw new Error("Nama branch worktree tidak valid.");
  const baseDir = path.join(ctx.userData, "worktrees", hash(root));
  fs.mkdirSync(baseDir, { recursive: true });
  const wtPath = path.join(baseDir, `${slug}-${stamp}`);
  await git(root, ["worktree", "add", "-b", branch, wtPath, "HEAD"], "Buat worktree", 30_000);
  return { path: wtPath, branch, baseBranch, baseCommit, repoRoot: root };
}

export async function listAgentWorktrees(repoDir: string): Promise<WorktreeEntry[]> {
  if (!repoDir || !fs.existsSync(repoDir)) return [];
  let out: string;
  try {
    out = await git(repoDir, ["worktree", "list", "--porcelain"], "Daftar worktree");
  } catch {
    return [];
  }
  const entries: WorktreeEntry[] = [];
  let cur: Partial<WorktreeEntry> | null = null;
  for (const line of out.split("\n")) {
    if (!line.trim()) {
      if (cur?.path) entries.push({ path: cur.path, head: cur.head ?? "", branch: cur.branch ?? null, isMain: entries.length === 0 });
      cur = null;
      continue;
    }
    if (line.startsWith("worktree ")) cur = { path: line.slice(9).trim() };
    else if (cur && line.startsWith("HEAD ")) cur.head = line.slice(5).trim();
    else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
  }
  if (cur?.path) entries.push({ path: cur.path, head: cur.head ?? "", branch: cur.branch ?? null, isMain: entries.length === 0 });
  return entries;
}

export async function diffAgentWorktree(worktreePath: string, baseBranch = "HEAD"): Promise<{ dirty: string[]; committed: string[]; stat: string; hasChanges: boolean }> {
  if (!worktreePath || !fs.existsSync(worktreePath)) throw new Error("Folder worktree tidak ditemukan.");
  const dirtyRaw = await git(worktreePath, ["status", "--porcelain"], "Status worktree");
  const dirty = dirtyRaw.split("\n").map((l) => l.trim()).filter(Boolean);
  let committed: string[] = [];
  let stat = "";
  if (validRef(baseBranch)) {
    const names = await git(worktreePath, ["diff", "--name-only", `${baseBranch}..HEAD`], "Diff worktree").catch(() => "");
    committed = names.split("\n").filter(Boolean);
    stat = await git(worktreePath, ["diff", "--stat", baseBranch], "Stat worktree").catch(() => "");
  }
  return { dirty, committed, stat: stat.trim(), hasChanges: dirty.length > 0 || committed.length > 0 };
}

export async function mergeAgentWorktree(
  repoDir: string,
  worktreePath: string,
  branch: string,
  baseBranch?: string
): Promise<{ ok: boolean; conflicts: boolean; output: string }> {
  if (!validRef(branch)) throw new Error("Nama branch worktree tidak valid.");
  const { root, branch: currentBranch, headSha } = await repoTopAndBranch(repoDir);
  if (baseBranch && baseBranch !== "HEAD" && currentBranch !== baseBranch && headSha !== baseBranch) {
    throw new Error(`Branch aktif saat ini '${currentBranch}', bukan '${baseBranch}'. Pindah ke '${baseBranch}' dulu sebelum merge.`);
  }
  const mainDirty = (await git(root, ["status", "--porcelain"], "Status repo utama")).trim();
  if (mainDirty) {
    throw new Error("Working tree repo utama memiliki perubahan yang belum di-commit. Commit atau stash dulu sebelum merge worktree.");
  }
  if (worktreePath && fs.existsSync(worktreePath)) {
    const dirty = (await git(worktreePath, ["status", "--porcelain"], "Status worktree")).trim();
    if (dirty) {
      await git(worktreePath, ["add", "-A"], "Stage worktree");
      await git(worktreePath, ["commit", "-q", "-m", `chore(agent): simpan perubahan dari ${branch}`], "Commit worktree");
    }
  }
  const r = await runCapture("git", ["merge", "--no-edit", branch], {
    cwd: root,
    env: { ...gitEnv(), GIT_EDITOR: "true" },
    timeoutMs: 60_000,
  });
  const output = (r.stdout + r.stderr).trim();
  if (r.success) return { ok: true, conflicts: false, output };
  const conf = await runCapture("git", ["diff", "--name-only", "--diff-filter=U"], { cwd: root, env: gitEnv() });
  if (conf.stdout.trim() || /CONFLICT/i.test(output)) return { ok: false, conflicts: true, output };
  throw new Error(`Merge worktree gagal: ${output}`);
}

export async function removeAgentWorktree(repoDir: string, worktreePath: string, branch?: string, force = false) {
  const { root } = await repoTopAndBranch(repoDir);
  if (worktreePath && fs.existsSync(worktreePath)) {
    await git(root, ["worktree", "remove", ...(force ? ["--force"] : []), worktreePath], "Hapus worktree", 30_000);
  }
  await git(root, ["worktree", "prune"], "Prune worktree").catch(() => "");
  if (branch && validRef(branch) && branch.startsWith("alexel/")) {
    await git(root, ["branch", force ? "-D" : "-d", "--", branch], "Hapus branch worktree").catch(() => {});
  }
}

/** Bersihkan worktree saat tab agen ditutup: tolak penghapusan otomatis bila masih kotor kecuali `force: true`. */
export async function cleanupWorktreeOnTabClose(
  repoDir: string,
  worktreePath: string,
  branch?: string,
  opts?: { force?: boolean; baseBranch?: string }
): Promise<{ removed: boolean; hadChanges: boolean; reason?: string }> {
  if (!worktreePath || !fs.existsSync(worktreePath)) {
    return { removed: false, hadChanges: false, reason: "missing" };
  }
  const force = !!opts?.force;
  if (!force) {
    const diff = await diffAgentWorktree(worktreePath, opts?.baseBranch ?? "HEAD").catch(() => ({ dirty: [], committed: [], stat: "", hasChanges: false }));
    if (diff.hasChanges) {
      return { removed: false, hadChanges: true, reason: "unmerged-changes" };
    }
  }
  await removeAgentWorktree(repoDir, worktreePath, branch, force);
  return { removed: true, hadChanges: false };
}
