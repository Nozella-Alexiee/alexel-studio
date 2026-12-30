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
  ghLoginWeb,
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
import { getSecret, setSafeStorage } from "./secrets";
import type { Ctx } from "./util";

// Hermetic: ghLogout() shells out to the real `gh auth logout`, which would wipe the developer's own
// GitHub CLI login every time the suite runs. Intercept only that call; everything else stays real.
vi.mock("./util", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./util")>();
  return {
    ...actual,
    runCapture: ((cmd: string, args: string[], opts?: unknown) => {
      if (Array.isArray(args) && args[0] === "auth" && (args[1] === "logout" || args[1] === "login" || args[1] === "refresh")) {
        return Promise.resolve({ success: true, stdout: "", stderr: "", timedOut: false, code: 0 });
      }
      return (actual.runCapture as (c: string, a: string[], o?: unknown) => Promise<unknown>)(cmd, args, opts);
    }) as typeof actual.runCapture,
  };
});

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

  it("ghLoginWeb calls GitHub OAuth Device Flow API directly, emits github-auth-code, polls pending/slow_down, and saves token", async () => {
    const events: { event: string; payload: unknown }[] = [];
    const ctx = makeCtx();
    ctx.emit = (event: string, payload: unknown) => {
      events.push({ event, payload });
    };

    let pollCount = 0;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dev_code_123",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 60,
            interval: 0.01,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/login/oauth/access_token")) {
        pollCount++;
        if (pollCount === 1) {
          return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 200 });
        }
        if (pollCount === 2) {
          return new Response(JSON.stringify({ error: "slow_down", interval: 0.01 }), { status: 200 });
        }
        return new Response(JSON.stringify({ access_token: "gho_deviceflowtoken123456" }), { status: 200 });
      }
      if (url.endsWith("/user")) {
        return new Response(
          JSON.stringify({ login: "nozella", name: "Alex", avatar_url: null, html_url: "https://github.com/nozella" }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const st = await ghLoginWeb(ctx);
    expect(st.authenticated).toBe(true);
    expect(st.method).toBe("token");
    expect(st.user?.login).toBe("nozella");
    expect(getSecret(ctx, "github:token")).toBe("gho_deviceflowtoken123456");
    expect(pollCount).toBe(3);
    expect(events).toContainEqual({
      event: "github-auth-code",
      payload: { userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" },
    });
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/login/device/code"))).toBe(true);
  });

  it("[v5.7.1] falls back to session memory if OS Keychain encryptString fails during GitHub login", async () => {
    const ctx = makeCtx();
    setSafeStorage({
      isEncryptionAvailable: () => true,
      encryptString: () => {
        throw new Error("Keychain locked");
      },
      decryptString: () => {
        throw new Error("Keychain locked");
      },
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ login: "nozella", name: "Alex", avatar_url: null, html_url: "https://github.com/nozella" }), { status: 200 }))
    );
    try {
      const st = await ghLoginToken(ctx, "ghp_keychainfallback12345");
      expect(st.authenticated).toBe(true);
      expect(st.user?.login).toBe("nozella");
      expect(getSecret(ctx, "github:token")).toBe("ghp_keychainfallback12345");
      expect(warnSpy).toHaveBeenCalled();
      await ghLogout(ctx);
      expect(getSecret(ctx, "github:token")).toBeNull();
    } finally {
      setSafeStorage(null);
    }
  });
});
