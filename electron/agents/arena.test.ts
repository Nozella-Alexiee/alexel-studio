import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { _registerTestArenaRun, cleanupArenaRun, getArenaDiff, pickArenaWinner } from "./arena";
import { createAgentWorktree } from "./worktree";
import type { Ctx } from "../util";

const temps: string[] = [];

function setupRepo(): { ctx: Ctx; repo: string } {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-arena-ud-"));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-arena-repo-"));
  temps.push(userData, repo);
  execFileSync("git", ["init"], { cwd: repo });
  execFileSync("git", ["config", "user.email", "test@alexel.dev"], { cwd: repo });
  execFileSync("git", ["config", "user.name", "Alexel Test"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "app.txt"), "base\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repo });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [repo] }), "utf8");
  const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
  return { ctx, repo };
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("Agent Arena worktree lifecycle", () => {
  it("computes diff, merges winner, and cleans up losing worktrees", async () => {
    const { ctx, repo } = setupRepo();
    const wtClaude = await createAgentWorktree(ctx, repo, "arena-claude");
    const wtCodex = await createAgentWorktree(ctx, repo, "arena-codex");

    fs.writeFileSync(path.join(wtClaude.path, "app.txt"), "claude solution\n", "utf8");
    fs.writeFileSync(path.join(wtCodex.path, "app.txt"), "codex solution\n", "utf8");

    _registerTestArenaRun({
      id: "run-test-1",
      repoDir: repo,
      prompt: "improve app",
      createdAt: Date.now(),
      contenders: {
        claude: { agent: "claude", sessionKey: "k1", worktree: wtClaude, status: "done", output: "ok", startedAt: Date.now() },
        codex: { agent: "codex", sessionKey: "k2", worktree: wtCodex, status: "done", output: "ok", startedAt: Date.now() },
      },
    });

    const diff = await getArenaDiff("run-test-1", "claude");
    expect(diff.hasChanges).toBe(true);
    expect(diff.patch).toContain("claude solution");

    const res = await pickArenaWinner(ctx, "run-test-1", "claude");
    expect(res.ok).toBe(true);
    expect(res.conflicts).toBe(false);
    expect(res.cleanedLosers).toEqual(["codex"]);
    expect(fs.readFileSync(path.join(repo, "app.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("claude solution\n");
    expect(fs.existsSync(wtCodex.path)).toBe(false);
    expect(fs.existsSync(wtClaude.path)).toBe(false);
  });

  it("cleans up all worktrees on discard", async () => {
    const { ctx, repo } = setupRepo();
    const wt1 = await createAgentWorktree(ctx, repo, "arena-claude");
    const wt2 = await createAgentWorktree(ctx, repo, "arena-byok");

    _registerTestArenaRun({
      id: "run-test-2",
      repoDir: repo,
      prompt: "discard me",
      createdAt: Date.now(),
      contenders: {
        claude: { agent: "claude", sessionKey: "k3", worktree: wt1, status: "done", output: "", startedAt: Date.now() },
        byok: { agent: "byok", sessionKey: "k4", worktree: wt2, status: "done", output: "", startedAt: Date.now() },
      },
    });

    expect(await cleanupArenaRun("run-test-2")).toBe(true);
    expect(fs.existsSync(wt1.path)).toBe(false);
    expect(fs.existsSync(wt2.path)).toBe(false);
  });

  it("[BE-B2b-005] preserves losing contenders' worktrees and branches when winner merge has conflicts", async () => {
    const { ctx, repo } = setupRepo();
    const wtClaude = await createAgentWorktree(ctx, repo, "arena-claude");
    const wtCodex = await createAgentWorktree(ctx, repo, "arena-codex");

    // Winner edits app.txt, main branch also advances with a conflicting edit to app.txt
    fs.writeFileSync(path.join(wtClaude.path, "app.txt"), "claude conflict change\n", "utf8");
    fs.writeFileSync(path.join(wtCodex.path, "app.txt"), "codex clean alt\n", "utf8");

    fs.writeFileSync(path.join(repo, "app.txt"), "main conflicting change\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "main conflict"], { cwd: repo });

    _registerTestArenaRun({
      id: "run-conflict-1",
      repoDir: repo,
      prompt: "conflict test",
      createdAt: Date.now(),
      contenders: {
        claude: { agent: "claude", sessionKey: "kc1", worktree: wtClaude, status: "done", output: "ok", startedAt: Date.now() },
        codex: { agent: "codex", sessionKey: "kc2", worktree: wtCodex, status: "done", output: "ok", startedAt: Date.now() },
      },
    });

    const res = await pickArenaWinner(ctx, "run-conflict-1", "claude");
    expect(res.ok).toBe(false);
    expect(res.conflicts).toBe(true);
    expect(res.cleanedLosers).toEqual([]);

    // Losing contender's worktree, branch, and diff must remain intact!
    expect(fs.existsSync(wtCodex.path)).toBe(true);
    expect(fs.existsSync(wtClaude.path)).toBe(true);
    const branches = execFileSync("git", ["branch", "--list", wtCodex.branch], { cwd: repo, encoding: "utf8" });
    expect(branches).toContain(wtCodex.branch);
    const loserDiff = await getArenaDiff("run-conflict-1", "codex");
    expect(loserDiff.hasChanges).toBe(true);
    expect(loserDiff.patch).toContain("codex clean alt");

    // Clean up conflicted merge state and arena run
    execFileSync("git", ["merge", "--abort"], { cwd: repo });
    await cleanupArenaRun("run-conflict-1");
  });
});
