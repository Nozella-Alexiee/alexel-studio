import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { git } from "../git";
import type { Ctx } from "../util";
import { cleanupWorktreeOnTabClose, createAgentWorktree, diffAgentWorktree, listAgentWorktrees, mergeAgentWorktree, removeAgentWorktree } from "./worktree";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-wt-${name}-`)));

async function initRepo(trusted = true) {
  const repo = tmp("repo");
  const userData = tmp("ud");
  if (trusted) {
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [repo] }));
  }
  const ctx: Ctx = { userData, emit: () => {}, trash: async (p) => fs.rmSync(p, { recursive: true, force: true }), reveal: () => {} };
  await git(repo, ["init", "-q"], "init");
  await git(repo, ["config", "user.email", "test@alexel.dev"], "cfg");
  await git(repo, ["config", "user.name", "Test"], "cfg");
  await git(repo, ["config", "core.autocrlf", "false"], "cfg");
  fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n");
  await git(repo, ["add", "-A"], "add");
  await git(repo, ["commit", "-q", "-m", "init"], "commit");
  return { repo, ctx, userData };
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

    const merged = await mergeAgentWorktree(repo, wt.path, wt.branch, undefined, ctx);
    expect(merged.ok).toBe(true);
    expect(merged.conflicts).toBe(false);
    expect(fs.readFileSync(path.join(repo, "app.ts"), "utf8")).toBe("export const v = 2;\n");
    expect(fs.readFileSync(path.join(repo, "new.ts"), "utf8")).toBe("export const ok = true;\n");

    await removeAgentWorktree(repo, wt.path, wt.branch, true, ctx);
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
    await expect(mergeAgentWorktree(repo, wt.path, wt.branch, wt.baseBranch, ctx)).rejects.toThrow(/Working tree repo utama/);
    await git(repo, ["checkout", "--", "app.ts"], "restore");

    // Wrong baseBranch -> merge ditolak
    await expect(mergeAgentWorktree(repo, wt.path, wt.branch, "nonexistent-branch", ctx)).rejects.toThrow(/Branch aktif/);

    // cleanupWorktreeOnTabClose tanpa force menolak bila ada perubahan
    const keep = await cleanupWorktreeOnTabClose(repo, wt.path, wt.branch, { baseBranch: wt.baseBranch, ctx });
    expect(keep).toEqual({ removed: false, hadChanges: true, reason: "unmerged-changes" });
    expect(fs.existsSync(wt.path)).toBe(true);

    // cleanupWorktreeOnTabClose dengan force menghapus bersih
    const gone = await cleanupWorktreeOnTabClose(repo, wt.path, wt.branch, { force: true, baseBranch: wt.baseBranch, ctx });
    expect(gone.removed).toBe(true);
    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it("[BE-B2b-001] menolak workspace tak terpercaya, worktreePath di luar worktrees/, dan menonaktifkan hook saat merge", async () => {
    const { repo, ctx } = await initRepo(false);
    await expect(createAgentWorktree(ctx, repo, "untrusted")).rejects.toThrow(/dipercaya/);
    await expect(mergeAgentWorktree(repo, "/tmp/wt", "alexel/x", undefined, ctx)).rejects.toThrow(/dipercaya/);
    await expect(removeAgentWorktree(repo, "/tmp/wt", "alexel/x", true, ctx)).rejects.toThrow(/dipercaya/);
    await expect(cleanupWorktreeOnTabClose(repo, "/tmp/wt", "alexel/x", { force: true, ctx })).rejects.toThrow(/dipercaya/);

    // Trust repo and verify merge ignores hooks + remove rejects external paths
    fs.writeFileSync(path.join(ctx.userData, "settings.json"), JSON.stringify({ trustedFolders: [repo] }));
    const wt = await createAgentWorktree(ctx, repo, "hook-test");
    fs.writeFileSync(path.join(wt.path, "app.ts"), "export const v = 3;\n");

    const marker = path.join(ctx.userData, "hook-ran.txt");
    const hookFile = path.join(repo, ".git", "hooks", "post-merge");
    fs.writeFileSync(
      hookFile,
      process.platform === "win32" ? `@echo off\r\necho ran>"${marker}"\r\n` : `#!/bin/sh\ntouch "${marker}"\n`,
      { mode: 0o755 }
    );
    const merged = await mergeAgentWorktree(repo, wt.path, wt.branch, wt.baseBranch, ctx);
    expect(merged.ok).toBe(true);
    expect(fs.existsSync(marker)).toBe(false);

    const outside = tmp("outside");
    await expect(removeAgentWorktree(repo, outside, wt.branch, true, ctx)).rejects.toThrow(/luar folder worktrees/);
    await expect(removeAgentWorktree(repo, repo, wt.branch, true, ctx)).rejects.toThrow(/luar folder worktrees/);
    await removeAgentWorktree(repo, wt.path, wt.branch, true, ctx);
    expect(fs.existsSync(wt.path)).toBe(false);
  });
});
