import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  askpassScriptBody,
  ghCloneRepo,
  ghIssueList,
  ghIssueView,
  ghLoginToken,
  ghLogout,
  ghPrComment,
  ghPrDiff,
  ghPrList,
  ghPrView,
  parseGitHubSlugFromRemote,
  validateGhState,
  validatePrOrIssueNumber,
  withGitAuthEnv,
} from "./github";
import { getSecret } from "./secrets";
import type { Ctx } from "./util";

const temps: string[] = [];

function makeCtx(): Ctx {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-gh-"));
  temps.push(userData);
  return { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("GitHub integration & VS Code-style auth", () => {
  it("parses GitHub remote URLs and validates PR/Issue numbers & states", () => {
    expect(parseGitHubSlugFromRemote("git@github.com:Nozella-Alexiee/alexel-studio.git")).toBe("Nozella-Alexiee/alexel-studio");
    expect(parseGitHubSlugFromRemote("https://github.com/Nozella-Alexiee/alexel-studio")).toBe("Nozella-Alexiee/alexel-studio");
    expect(validatePrOrIssueNumber("42")).toBe("42");
    expect(() => validatePrOrIssueNumber("--help")).toThrow();
    expect(validateGhState("closed")).toBe("closed");
    expect(validateGhState("evil")).toBe("open");
  });

  it("logs in with PAT into OS Keychain, provides ephemeral GIT_ASKPASS, and logs out cleanly", async () => {
    const ctx = makeCtx();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ login: "nozella", name: "Alex", avatar_url: null, html_url: "https://github.com/nozella" }), { status: 200 }))
    );

    const st = await ghLoginToken(ctx, "ghp_testtoken1234567890");
    expect(st.authenticated).toBe(true);
    expect(st.user?.login).toBe("nozella");
    expect(getSecret(ctx, "github:token")).toBe("ghp_testtoken1234567890");

    let askpassPath = "";
    await withGitAuthEnv(ctx, async (env) => {
      askpassPath = env.GIT_ASKPASS ?? "";
      expect(askpassPath).toBeTruthy();
      expect(fs.existsSync(askpassPath)).toBe(true);
      expect(env.ALEXEL_GH_TOKEN).toBe("ghp_testtoken1234567890");
    });
    expect(fs.existsSync(askpassPath)).toBe(false);

    const out = await ghLogout(ctx);
    expect(out.authenticated).toBe(false);
    expect(getSecret(ctx, "github:token")).toBeNull();
  });

  it("rejects unsafe clone arguments and path traversal slugs", async () => {
    const ctx = makeCtx();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-gh-clone-"));
    temps.push(dir);
    await expect(ghCloneRepo(ctx, "--upload-pack=evil", dir)).rejects.toThrow();
    await expect(ghCloneRepo(ctx, "https://evil.example.com/a/b.git", dir)).rejects.toThrow();
    await expect(ghCloneRepo(ctx, "octocat/..", dir)).rejects.toThrow();
    await expect(ghCloneRepo(ctx, "octocat/.", dir)).rejects.toThrow();
    await expect(ghCloneRepo(ctx, "../repo", dir)).rejects.toThrow();
    await expect(ghCloneRepo(ctx, "https://github.com/octocat/..", dir)).rejects.toThrow();
    expect(parseGitHubSlugFromRemote("https://github.com/octocat/..")).toBeNull();
  });

  it("[BE-B3-009] generates safe Windows askpass.cmd matching Username substring with delayed expansion", () => {
    const winBody = askpassScriptBody(true);
    expect(winBody).toContain("setlocal EnableDelayedExpansion");
    expect(winBody).toContain("!P:Username=!");
    expect(winBody).toContain("echo(!ALEXEL_GH_TOKEN!");
    expect(winBody).not.toContain('"%~1"=="Username"');
    expect(winBody).not.toContain("%ALEXEL_GH_TOKEN%");
  });

  it("V4-SEC-008: blocks fallback gh CLI execution in untrusted workspaces across all PR and Issue helpers", async () => {
    const ctx = makeCtx();
    const untrustedDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-gh-untrusted-"));
    temps.push(untrustedDir);

    await expect(ghPrList(ctx, untrustedDir)).rejects.toThrow(/Workspace belum dipercaya/);
    await expect(ghPrView(ctx, untrustedDir, 1)).rejects.toThrow(/Workspace belum dipercaya/);
    await expect(ghPrDiff(ctx, untrustedDir, 1)).rejects.toThrow(/Workspace belum dipercaya/);
    await expect(ghIssueList(ctx, untrustedDir)).rejects.toThrow(/Workspace belum dipercaya/);
    await expect(ghIssueView(ctx, untrustedDir, 1)).rejects.toThrow(/Workspace belum dipercaya/);
    await expect(ghPrComment(ctx, untrustedDir, 1, "hello")).rejects.toThrow(/Workspace belum dipercaya/);
  });
});
