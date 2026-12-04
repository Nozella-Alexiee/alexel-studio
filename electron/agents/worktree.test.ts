import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { git } from "../git";
import type { Ctx } from "../util";
import { cleanupWorktreeOnTabClose, createAgentWorktree, diffAgentWorktree, listAgentWorktrees, mergeAgentWorktree, removeAgentWorktree } from "./worktree";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-wt-${name}-`)));

async function initRepo() {
  const repo = tmp("repo");
  const userData = tmp("ud");
  const ctx: Ctx = { userData, emit: () => {}, trash: async (p) => fs.rmSync(p, { recursive: true, force: true }), reveal: () => {} };
  await git(repo, ["init", "-q"], "init");
  await git(repo, ["config", "user.email", "test@alexel.dev"], "cfg");
  await git(repo, ["config", "user.name", "Test"], "cfg");
  await git(repo, ["config", "core.autocrlf", "false"], "cfg");
  fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n");
  await git(repo, ["add", "-A"], "add");
  await git(repo, ["commit", "-q", "-m", "init"], "commit");
  return { repo, ctx };
}

describe("Git Worktree isolation untuk sesi agen", () => {
  it("membuat worktree terisolasi, melihat diff, merge ke branch utama, dan menghapus worktree", async () => {
    const { repo, ctx } = await initRepo();
    const wt = await createAgentWorktree(ctx, repo, "Refactor Auth");
    expect(fs.existsSync(wt.path)).toBe(true);
    expect(wt.branch.startsWith("alexel/refactor-auth-")).toBe(true);

    const list = await listAgentWorktrees(repo);
    expect(list.length).toBe(2);
    expect(list.some((w) => w.branch === wt.branch)).toBe(true);

    // Edit hanya di worktree; repo utama tetap v = 1
    fs.writeFileSync(path.join(wt.path, "app.ts"), "export const v = 2;\n");
    fs.writeFileSync(path.join(wt.path, "new.ts"), "export const ok = true;\n");
    expect(fs.readFileSync(path.join(repo, "app.ts"), "utf8")).toBe("export const v = 1;\n");

    const diff = await diffAgentWorktree(wt.path, wt.baseBranch);
    expect(diff.hasChanges).toBe(true);
    expect(diff.dirty.length).toBe(2);

    const merged = await mergeAgentWorktree(repo, wt.path, wt.branch);
    expect(merged.ok).toBe(true);
    expect(merged.conflicts).toBe(false);
    expect(fs.readFileSync(path.join(repo, "app.ts"), "utf8")).toBe("export const v = 2;\n");
    expect(fs.readFileSync(path.join(repo, "new.ts"), "utf8")).toBe("export const ok = true;\n");

    await removeAgentWorktree(repo, wt.path, wt.branch, true);
    expect(fs.existsSync(wt.path)).toBe(false);
    expect((await listAgentWorktrees(repo)).length).toBe(1);
  });

  it("detached HEAD menyimpan SHA dasar, menolak merge saat repo utama kotor/salah branch, dan cleanupWorktreeOnTabClose aman", async () => {
    const { repo, ctx } = await initRepo();
    await git(repo, ["checkout", "--detach", "HEAD"], "detach");
    const headSha = (await git(repo, ["rev-parse", "HEAD"], "sha")).trim();
    const wt = await createAgentWorktree(ctx, repo, "Detached");
    expect(wt.baseBranch).toBe(headSha);
    expect(wt.baseCommit).toBe(headSha);

    // Commit di worktree harus muncul di diff terhadap baseBranch (SHA), bukan kosong seperti HEAD..HEAD
    fs.writeFileSync(path.join(wt.path, "only-wt.ts"), "export const x = 1;\n");
    await git(wt.path, ["add", "-A"], "add");
    await git(wt.path, ["commit", "-q", "-m", "wt commit"], "commit");
    const diff = await diffAgentWorktree(wt.path, wt.baseBranch);
    expect(diff.committed).toEqual(["only-wt.ts"]);
    expect(diff.hasChanges).toBe(true);

    // Repo utama kotor -> merge harus ditolak sebelum menyentuh repo utama
    fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 999;\n");
    await expect(mergeAgentWorktree(repo, wt.path, wt.branch, wt.baseBranch)).rejects.toThrow(/Working tree repo utama/);
    await git(repo, ["checkout", "--", "app.ts"], "restore");

    // Wrong baseBranch -> merge ditolak
    await expect(mergeAgentWorktree(repo, wt.path, wt.branch, "nonexistent-branch")).rejects.toThrow(/Branch aktif/);

    // cleanupWorktreeOnTabClose tanpa force menolak bila ada perubahan
    const keep = await cleanupWorktreeOnTabClose(repo, wt.path, wt.branch, { baseBranch: wt.baseBranch });
    expect(keep).toEqual({ removed: false, hadChanges: true, reason: "unmerged-changes" });
    expect(fs.existsSync(wt.path)).toBe(true);

    // cleanupWorktreeOnTabClose dengan force menghapus bersih
    const gone = await cleanupWorktreeOnTabClose(repo, wt.path, wt.branch, { force: true, baseBranch: wt.baseBranch });
    expect(gone.removed).toBe(true);
    expect(fs.existsSync(wt.path)).toBe(false);
  });
});
