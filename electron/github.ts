// Integrasi GitHub bergaya VS Code (100% lokal / zero-proxy):
// - Auth via GitHub CLI (`gh auth login --web`), OAuth Device Flow (jika client ID tersedia),
//   atau Personal Access Token (PAT) terenkripsi di OS Keychain (`electron/secrets.ts`)
// - Clone repo & HTTPS git auth memakai skrip `GIT_ASKPASS` sementara (0o700, dibersihkan di finally;
//   token tidak pernah ditulis ke URL atau `.git/config`)
// - Daftar/Detail/Diff/Buat PR & Issues bekerja baik lewat `gh` CLI maupun REST API GitHub langsung.

import { clipboard, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getSecret, setSecret } from "./secrets";
import { recordSecurityAudit } from "./security";
import { gitHardenedArgs } from "./git";
import { childEnv, findExecutable, gitEnv, isTrustedWorkspace, isWithin, runCapture, type Ctx } from "./util";

const GITHUB_SECRET_KEY = "github:token";
const GH_UA = { "User-Agent": "Alexel-Studio", Accept: "application/vnd.github+json" };

export interface GitHubUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  htmlUrl: string;
}

export interface GitHubAuthStatus {
  authenticated: boolean;
  method: "gh" | "token" | null;
  ghInstalled: boolean;
  user: GitHubUser | null;
  repo: { nameWithOwner: string; url: string; defaultBranch: string } | null;
}

export interface GitHubRepoSummary {
  nameWithOwner: string;
  description: string | null;
  isPrivate: boolean;
  url: string;
  cloneUrl: string;
  defaultBranch: string;
  updatedAt: string;
}

export interface GitHubPrSummary {
  number: number;
  title: string;
  state: string;
  author: string;
  headRefName: string;
  baseRefName: string;
  url: string;
  isDraft?: boolean;
  updatedAt: string;
  body?: string;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  state: string;
  author: string;
  url: string;
  labels: string[];
  updatedAt: string;
  body?: string;
}

const SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const NUM_RE = /^\d{1,8}$/;
const STATE_SET = new Set(["open", "closed", "all"]);

export function parseGitHubSlugFromRemote(url: string): string | null {
  const m = /github\.com[/:]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(url.trim());
  if (!m || !SLUG_RE.test(m[1])) return null;
  const [owner, repo] = m[1].split("/");
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return m[1];
}

export function validatePrOrIssueNumber(num: number | string): string {
  const s = String(num).trim();
  if (!NUM_RE.test(s) || Number(s) <= 0) throw new Error("Nomor PR/Issue tidak valid.");
  return s;
}

export function validateGhState(state?: string): "open" | "closed" | "all" {
  const s = (state ?? "open").toLowerCase();
  return STATE_SET.has(s) ? (s as "open" | "closed" | "all") : "open";
}

function isTransientNetError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err.cause as { code?: unknown } | undefined)?.code ?? (err as { code?: unknown }).code;
  if (typeof code === "string" && ["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET"].includes(code)) return true;
  return /fetch failed|ECONNRESET|broken pipe|connection reset/i.test(err.message);
}

async function fetchGitHubApi<T>(token: string, apiPath: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const canRetry = method === "GET" || method === "HEAD";
  let res!: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(`https://api.github.com${apiPath}`, {
        ...init,
        headers: {
          ...GH_UA,
          Authorization: `Bearer ${token}`,
          ...(init?.headers ?? {}),
        },
        signal: AbortSignal.timeout(15_000),
      });
      break;
    } catch (err) {
      if (!canRetry || attempt >= 2 || !isTransientNetError(err)) throw err;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`GitHub API ${res.status}: ${txt.slice(0, 200)}`);
  }
  if (init?.headers && (init.headers as Record<string, string>).Accept === "application/vnd.github.v3.diff") {
    return (await res.text()) as unknown as T;
  }
  return (await res.json()) as T;
}

async function repoSlugFromDir(dir?: string | null): Promise<string | null> {
  if (!dir || !fs.existsSync(dir)) return null;
  const r = await runCapture("git", gitHardenedArgs(["remote", "get-url", "origin"]), { cwd: dir, env: gitEnv(), timeoutMs: 5_000 }).catch(() => null);
  return r?.success ? parseGitHubSlugFromRemote(r.stdout) : null;
}

/** Build the ephemeral GIT_ASKPASS script body for Windows or POSIX. */
export function askpassScriptBody(isWin: boolean): string {
  if (isWin) {
    return [
      "@echo off",
      "setlocal DisableDelayedExpansion",
      "set \"P=%~1\"",
      "setlocal EnableDelayedExpansion",
      "if not defined P goto :tok",
      "set \"P=!P:\"=!\"",
      "if not defined P goto :tok",
      "if /I \"!P:Username=!\"==\"!P!\" goto :tok",
      "echo(x-access-token",
      "exit /b 0",
      ":tok",
      "echo(!ALEXEL_GH_TOKEN!",
      "",
    ].join("\r\n");
  }
  return "#!/bin/sh\ncase \"$1\" in *Username*) printf '%s\\n' 'x-access-token' ;; *) printf '%s\\n' \"$ALEXEL_GH_TOKEN\" ;; esac\n";
}

/** Jalankan callback git dengan `GIT_ASKPASS` sementara bila pengguna login memakai token Keychain. */
export async function withGitAuthEnv<T>(ctx: Ctx, fn: (extraEnv: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  if (!token) return await fn({});
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-askpass-"));
  const isWin = process.platform === "win32";
  const scriptPath = path.join(tmpDir, isWin ? "askpass.cmd" : "askpass.sh");
  const scriptBody = askpassScriptBody(isWin);
  fs.writeFileSync(scriptPath, scriptBody, { encoding: "utf8", mode: 0o700 });
  try {
    return await fn({
      GIT_ASKPASS: scriptPath,
      GIT_TERMINAL_PROMPT: "0",
      ALEXEL_GH_TOKEN: token,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function ghAuthStatus(ctx: Ctx, dir?: string | null): Promise<GitHubAuthStatus> {
  const ghBin = findExecutable("gh");
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  let user: GitHubUser | null = null;
  let method: "gh" | "token" | null = null;

  if (token) {
    try {
      const u = await fetchGitHubApi<{ login: string; name?: string | null; avatar_url?: string | null; html_url: string }>(token, "/user");
      user = { login: u.login, name: u.name ?? null, avatarUrl: u.avatar_url ?? null, htmlUrl: u.html_url };
      method = "token";
    } catch {
      /* token kadaluarsa atau offline */
    }
  }

  if (!user && ghBin) {
    const st = await runCapture(ghBin, ["auth", "status"], { env: childEnv(), timeoutMs: 8_000 }).catch(() => null);
    if (st?.success) {
      const api = await runCapture(ghBin, ["api", "user", "--jq", ".login + \"\\n\" + (.name // \"\") + \"\\n\" + (.avatar_url // \"\") + \"\\n\" + .html_url"], { env: childEnv(), timeoutMs: 10_000 }).catch(() => null);
      if (api?.success) {
        const [login, name, avatarUrl, htmlUrl] = api.stdout.trim().split("\n");
        if (login) {
          user = { login, name: name || null, avatarUrl: avatarUrl || null, htmlUrl: htmlUrl || `https://github.com/${login}` };
          method = "gh";
        }
      }
    }
  }

  let repo: GitHubAuthStatus["repo"] = null;
  const slug = await repoSlugFromDir(dir);
  if (slug) {
    repo = { nameWithOwner: slug, url: `https://github.com/${slug}`, defaultBranch: "main" };
  }

  return {
    authenticated: !!user,
    method,
    ghInstalled: !!ghBin,
    user,
    repo,
  };
}

export async function ghLoginToken(ctx: Ctx, tokenRaw: string): Promise<GitHubAuthStatus> {
  const token = tokenRaw.trim();
  if (!token || token.length < 10) throw new Error("Token GitHub tidak valid.");
  const u = await fetchGitHubApi<{ login: string; name?: string | null; avatar_url?: string | null; html_url: string }>(token, "/user");
  setSecret(ctx, GITHUB_SECRET_KEY, token);
  recordSecurityAudit(ctx, {
    category: "secret",
    action: "github.login.token",
    target: u.login,
    decision: "allowed",
    detail: "GitHub PAT disimpan di OS Keychain",
  });
  return {
    authenticated: true,
    method: "token",
    ghInstalled: !!findExecutable("gh"),
    user: { login: u.login, name: u.name ?? null, avatarUrl: u.avatar_url ?? null, htmlUrl: u.html_url },
    repo: null,
  };
}

// Client ID publik resmi OAuth App Alexel Studio untuk OAuth Device Flow (RFC 8628, tanpa client_secret).
// Dapat dioverride lewat argumen clientId atau env ALEXEL_GITHUB_CLIENT_ID.
const DEFAULT_GITHUB_DEVICE_CLIENT_ID = "Ov23liO5J2Q7DZIm2SWq";
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
let activeWebLoginAbort: AbortController | null = null;

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Login GitHub dibatalkan."));
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("Login GitHub dibatalkan."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function runGhCliWebLogin(ctx: Ctx, ghBin: string, signal: AbortSignal): Promise<GitHubAuthStatus> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ghBin,
      ["auth", "login", "--web", "--git-protocol", "https", "--hostname", "github.com", "--skip-ssh-key"],
      {
        env: { ...childEnv(), NO_COLOR: "1", BROWSER: "true" },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    let out = "";
    let opened = false;
    let reauthAnswered = false;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      clearTimeout(overallTimer);
      signal.removeEventListener("abort", onAbort);
      if (err) {
        try {
          child.kill();
        } catch {
          /* abaikan */
        }
        reject(err);
      } else {
        resolve();
      }
    };
    const onAbort = () => finish(new Error("Login GitHub dibatalkan."));
    signal.addEventListener("abort", onAbort, { once: true });
    const startupTimer = setTimeout(() => {
      if (!opened) finish(new Error("GitHub CLI tidak merespons kode perangkat dalam 20 detik. Gunakan Personal Access Token (PAT) atau jalankan `gh auth login --web` di terminal."));
    }, 20_000);
    const overallTimer = setTimeout(() => {
      finish(new Error("Waktu login GitHub habis. Silakan coba lagi."));
    }, 5 * 60_000);

    const handleChunk = (chunk: Buffer) => {
      out += chunk.toString("utf8");
      const clean = out.replace(ANSI_ESCAPE_RE, "");
      if (!reauthAnswered && !opened && /re-authenticate|already logged into/i.test(clean)) {
        reauthAnswered = true;
        child.stdin?.write("y\n");
      }
      const codeMatch = /one-time code:\s*([A-Z0-9-]{4,16})/i.exec(clean);
      if (codeMatch && !opened) {
        opened = true;
        clearTimeout(startupTimer);
        try {
          clipboard?.writeText?.(codeMatch[1]);
        } catch {
          /* unavailable in headless unit tests */
        }
        ctx.emit("github-auth-code", { userCode: codeMatch[1], verificationUri: "https://github.com/login/device" });
        try {
          void shell.openExternal("https://github.com/login/device");
        } catch {
          /* abaikan di non-Electron test */
        }
        child.stdin?.write("\n");
      }
    };
    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);
    child.on("error", (err) => finish(err));
    child.on("close", (code) => {
      if (code === 0) finish();
      else {
        const cleaned = out.replace(ANSI_ESCAPE_RE, "").trim();
        finish(new Error(cleaned || `gh auth login gagal (kode ${code}). Jalankan \`gh auth login --web\` di terminal atau gunakan PAT.`));
      }
    });
  });
  await runCapture(ghBin, ["auth", "setup-git"], { env: childEnv(), timeoutMs: 10_000 }).catch(() => null);
  recordSecurityAudit(ctx, { category: "secret", action: "github.login.gh", target: "github.com", decision: "allowed" });
  return await ghAuthStatus(ctx);
}

export async function ghLoginWeb(ctx: Ctx, clientId?: string): Promise<GitHubAuthStatus> {
  activeWebLoginAbort?.abort();
  const ac = new AbortController();
  activeWebLoginAbort = ac;
  const cid = (clientId || process.env.ALEXEL_GITHUB_CLIENT_ID || DEFAULT_GITHUB_DEVICE_CLIENT_ID).trim();

  try {
    type DeviceCodeResponse = {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      interval?: number;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    let devJson: DeviceCodeResponse | null = null;
    let deviceFlowErr: Error | null = null;

    if (cid) {
      try {
        const devRes = await fetch("https://github.com/login/device/code", {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Alexel-Studio" },
          body: new URLSearchParams({ client_id: cid, scope: "repo read:org gist read:user" }),
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(15_000)]),
        });
        if (!devRes.ok) {
          throw new Error(`Gagal memulai GitHub Device Flow (${devRes.status}).`);
        }
        devJson = (await devRes.json()) as DeviceCodeResponse;
        if (!devJson?.device_code || !devJson?.user_code || !devJson?.verification_uri) {
          throw new Error(devJson?.error_description || devJson?.error || "Respons GitHub Device Flow tidak lengkap.");
        }
      } catch (err) {
        if (ac.signal.aborted) throw new Error("Login GitHub dibatalkan.", { cause: err });
        deviceFlowErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (!devJson?.device_code || !devJson.user_code || !devJson.verification_uri) {
      const ghBin = findExecutable("gh");
      if (ghBin) {
        try {
          return await runGhCliWebLogin(ctx, ghBin, ac.signal);
        } catch (cliErr) {
          if (ac.signal.aborted) throw new Error("Login GitHub dibatalkan.", { cause: cliErr });
          const cliMsg = cliErr instanceof Error ? cliErr.message : String(cliErr);
          const devMsg = deviceFlowErr ? `Device Flow: ${deviceFlowErr.message}. ` : "";
          throw new Error(`${devMsg}GitHub CLI: ${cliMsg}`, { cause: cliErr });
        }
      }
      throw deviceFlowErr ?? new Error("Gagal memulai login GitHub via browser. Coba lagi atau gunakan Personal Access Token (PAT).");
    }

    try {
      clipboard?.writeText?.(devJson.user_code);
    } catch {
      /* unavailable in headless unit tests */
    }
    ctx.emit("github-auth-code", { userCode: devJson.user_code, verificationUri: devJson.verification_uri });
    try {
      void shell.openExternal(devJson.verification_uri);
    } catch {
      /* abaikan di non-Electron test */
    }

    const deadline = Date.now() + (devJson.expires_in ?? 300) * 1000;
    const rawInterval = devJson.interval ?? 5;
    let intervalMs = rawInterval < 1 ? Math.max(0, rawInterval * 1000) : Math.max(5000, rawInterval * 1000) + 500;
    let transientErrors = 0;
    while (Date.now() < deadline) {
      await sleepWithAbort(intervalMs, ac.signal);
      let tokRes: Response;
      try {
        tokRes = await fetch("https://github.com/login/oauth/access_token", {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Alexel-Studio" },
          body: new URLSearchParams({
            client_id: cid,
            device_code: devJson.device_code,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          }),
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(15_000)]),
        });
      } catch (pollErr) {
        if (ac.signal.aborted) throw new Error("Login GitHub dibatalkan.", { cause: pollErr });
        if (++transientErrors <= 3) continue;
        throw pollErr;
      }
      if (!tokRes.ok) {
        if (tokRes.status >= 500 && ++transientErrors <= 3) continue;
        throw new Error(`Gagal memverifikasi token GitHub (${tokRes.status}).`);
      }
      transientErrors = 0;
      const tokJson = (await tokRes.json()) as { access_token?: string; error?: string; error_description?: string; interval?: number };
      if (tokJson.access_token) return await ghLoginToken(ctx, tokJson.access_token);
      if (tokJson.error === "authorization_pending") continue;
      if (tokJson.error === "slow_down") {
        const nextSec = typeof tokJson.interval === "number" ? tokJson.interval : undefined;
        intervalMs =
          nextSec !== undefined
            ? nextSec < 1
              ? Math.max(intervalMs, nextSec * 1000)
              : Math.max(intervalMs, nextSec * 1000 + 500)
            : intervalMs + 5_000;
        continue;
      }
      if (tokJson.error) {
        throw new Error(`OAuth GitHub gagal: ${tokJson.error_description || tokJson.error}`);
      }
    }
    throw new Error("Waktu login GitHub habis. Silakan coba lagi.");
  } catch (err) {
    if (ac.signal.aborted) throw new Error("Login GitHub dibatalkan.", { cause: err });
    throw err;
  } finally {
    if (activeWebLoginAbort === ac) activeWebLoginAbort = null;
  }
}

/** Batalkan login browser GitHub yang sedang menunggu otorisasi. */
export function ghCancelWebLogin(): boolean {
  if (!activeWebLoginAbort) return false;
  activeWebLoginAbort.abort();
  return true;
}

export async function ghLogout(ctx: Ctx): Promise<GitHubAuthStatus> {
  setSecret(ctx, GITHUB_SECRET_KEY, null);
  const ghBin = findExecutable("gh");
  if (ghBin) {
    await runCapture(ghBin, ["auth", "logout", "--hostname", "github.com"], { timeoutMs: 10_000, input: "y\n" }).catch(() => null);
  }
  recordSecurityAudit(ctx, { category: "secret", action: "github.logout", target: "github.com", decision: "revoked" });
  return { authenticated: false, method: null, ghInstalled: !!ghBin, user: null, repo: null };
}

export async function ghReposList(ctx: Ctx, query?: string): Promise<GitHubRepoSummary[]> {
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const q = query?.trim().toLowerCase() ?? "";
  if (token) {
    const raw = await fetchGitHubApi<
      { full_name: string; description: string | null; private: boolean; html_url: string; clone_url: string; default_branch: string; updated_at: string }[]
    >(token, "/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member");
    return raw
      .filter((r) => !q || r.full_name.toLowerCase().includes(q) || (r.description ?? "").toLowerCase().includes(q))
      .map((r) => ({
        nameWithOwner: r.full_name,
        description: r.description,
        isPrivate: r.private,
        url: r.html_url,
        cloneUrl: r.clone_url,
        defaultBranch: r.default_branch,
        updatedAt: r.updated_at,
      }));
  }
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke akun GitHub terlebih dahulu.");
  const r = await runCapture(
    ghBin,
    ["repo", "list", "--limit", "50", "--json", "nameWithOwner,description,isPrivate,url,defaultBranchRef,updatedAt"],
    { timeoutMs: 15_000 }
  );
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal memuat repositori GitHub.");
  const list = JSON.parse(r.stdout || "[]") as {
    nameWithOwner: string;
    description: string | null;
    isPrivate: boolean;
    url: string;
    defaultBranchRef?: { name?: string };
    updatedAt: string;
  }[];
  return list
    .filter((x) => !q || x.nameWithOwner.toLowerCase().includes(q))
    .map((x) => ({
      nameWithOwner: x.nameWithOwner,
      description: x.description,
      isPrivate: x.isPrivate,
      url: x.url,
      cloneUrl: `${x.url}.git`,
      defaultBranch: x.defaultBranchRef?.name ?? "main",
      updatedAt: x.updatedAt,
    }));
}

export async function ghCloneRepo(ctx: Ctx, repoOrUrl: string, parentDir: string): Promise<{ path: string }> {
  const raw = repoOrUrl.trim();
  if (!raw || raw.startsWith("-")) throw new Error("Nama/URL repositori tidak valid.");
  if (!parentDir || !fs.existsSync(parentDir)) throw new Error("Folder tujuan tidak ditemukan.");
  const slug = SLUG_RE.test(raw) ? raw : parseGitHubSlugFromRemote(raw);
  if (!slug) throw new Error("Hanya repositori GitHub (`owner/repo` atau `https://github.com/owner/repo`) yang didukung.");
  const [owner, repoName] = slug.split("/");
  if (!owner || !repoName || owner === "." || owner === ".." || repoName === "." || repoName === "..") {
    throw new Error("Nama pemilik atau repositori GitHub tidak valid.");
  }
  const dest = path.join(parentDir, repoName);
  if (!isWithin(parentDir, dest, false)) throw new Error("Tujuan clone berada di luar folder induk.");
  const cloneUrl = `https://github.com/${slug}.git`;

  await withGitAuthEnv(ctx, async (authEnv) => {
    const r = await runCapture("git", gitHardenedArgs(["clone", "--", cloneUrl, dest]), {
      cwd: parentDir,
      env: { ...gitEnv(), ...authEnv },
      timeoutMs: 120_000,
    });
    if (!r.success) throw new Error(r.stderr.trim() || r.stdout.trim() || "Gagal clone repositori.");
  });
  return { path: dest };
}

export async function ghPrList(ctx: Ctx, dir: string, state?: string): Promise<GitHubPrSummary[]> {
  const st = validateGhState(state);
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    const raw = await fetchGitHubApi<
      { number: number; title: string; state: string; user?: { login: string }; head: { ref: string }; base: { ref: string }; html_url: string; draft?: boolean; updated_at: string; body?: string }[]
    >(token, `/repos/${slug}/pulls?state=${st}&per_page=30`);
    return raw.map((p) => ({
      number: p.number,
      title: p.title,
      state: p.state,
      author: p.user?.login ?? "",
      headRefName: p.head.ref,
      baseRefName: p.base.ref,
      url: p.html_url,
      isDraft: p.draft,
      updatedAt: p.updated_at,
      body: p.body,
    }));
  }
  requireTrustedForGhCli(ctx, dir);
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI untuk melihat Pull Request.");
  const r = await runCapture(
    ghBin,
    ["pr", "list", "--state", st, "--limit", "30", "--json", "number,title,state,author,headRefName,baseRefName,url,isDraft,updatedAt"],
    { cwd: dir, timeoutMs: 15_000 }
  );
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal memuat Pull Request.");
  const list = JSON.parse(r.stdout || "[]") as {
    number: number;
    title: string;
    state: string;
    author?: { login?: string };
    headRefName: string;
    baseRefName: string;
    url: string;
    isDraft?: boolean;
    updatedAt: string;
  }[];
  return list.map((p) => ({ ...p, author: p.author?.login ?? "" }));
}

function requireTrustedForGhCli(ctx: Ctx, dir: string): void {
  if (!dir || !isTrustedWorkspace(ctx, dir)) {
    throw new Error("Workspace belum dipercaya. Masuk ke GitHub dengan token atau percayai folder terlebih dahulu untuk menjalankan gh CLI.");
  }
}

export async function ghPrView(ctx: Ctx, dir: string, num: number | string): Promise<GitHubPrSummary> {
  const n = validatePrOrIssueNumber(num);
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    const p = await fetchGitHubApi<{
      number: number;
      title: string;
      state: string;
      user?: { login: string };
      head: { ref: string };
      base: { ref: string };
      html_url: string;
      draft?: boolean;
      updated_at: string;
      body?: string;
    }>(token, `/repos/${slug}/pulls/${n}`);
    return {
      number: p.number,
      title: p.title,
      state: p.state,
      author: p.user?.login ?? "",
      headRefName: p.head.ref,
      baseRefName: p.base.ref,
      url: p.html_url,
      isDraft: p.draft,
      updatedAt: p.updated_at,
      body: p.body,
    };
  }
  requireTrustedForGhCli(ctx, dir);
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI.");
  const r = await runCapture(
    ghBin,
    ["pr", "view", n, "--json", "number,title,state,author,headRefName,baseRefName,url,isDraft,updatedAt,body"],
    { cwd: dir, timeoutMs: 15_000 }
  );
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal memuat detail PR.");
  const p = JSON.parse(r.stdout) as {
    number: number;
    title: string;
    state: string;
    author?: { login?: string };
    headRefName: string;
    baseRefName: string;
    url: string;
    isDraft?: boolean;
    updatedAt: string;
    body?: string;
  };
  return { ...p, author: p.author?.login ?? "" };
}

export async function ghPrDiff(ctx: Ctx, dir: string, num: number | string): Promise<string> {
  const n = validatePrOrIssueNumber(num);
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    return await fetchGitHubApi<string>(token, `/repos/${slug}/pulls/${n}`, {
      headers: { Accept: "application/vnd.github.v3.diff" },
    });
  }
  requireTrustedForGhCli(ctx, dir);
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI.");
  const r = await runCapture(ghBin, ["pr", "diff", n], { cwd: dir, timeoutMs: 20_000 });
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal memuat diff PR.");
  return r.stdout;
}

export async function ghPrCreate(
  ctx: Ctx,
  dir: string,
  input: { title: string; body?: string; base?: string; head?: string; draft?: boolean }
): Promise<{ url: string; number?: number }> {
  if (!dir || !isTrustedWorkspace(ctx, dir)) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk membuat Pull Request.");
  }
  const title = input.title.trim();
  if (!title) throw new Error("Judul Pull Request tidak boleh kosong.");
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    const headBranch =
      input.head?.trim() ||
      (await runCapture("git", gitHardenedArgs(["rev-parse", "--abbrev-ref", "HEAD"]), { cwd: dir, env: gitEnv(), timeoutMs: 5_000 })).stdout.trim();
    const created = await fetchGitHubApi<{ html_url: string; number: number }>(token, `/repos/${slug}/pulls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        body: input.body ?? "",
        head: headBranch,
        base: input.base?.trim() || "main",
        draft: !!input.draft,
      }),
    });
    return { url: created.html_url, number: created.number };
  }
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI untuk membuat PR.");
  const args = ["pr", "create", "--title", title, "--body", input.body ?? ""];
  if (input.base?.trim()) args.push("--base", input.base.trim());
  if (input.head?.trim()) args.push("--head", input.head.trim());
  if (input.draft) args.push("--draft");
  const r = await runCapture(ghBin, args, { cwd: dir, timeoutMs: 20_000 });
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal membuat PR.");
  return { url: r.stdout.trim() };
}

export async function ghIssueList(ctx: Ctx, dir: string, state?: string): Promise<GitHubIssueSummary[]> {
  const st = validateGhState(state);
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    const raw = await fetchGitHubApi<
      { number: number; title: string; state: string; user?: { login: string }; html_url: string; labels?: { name: string }[]; updated_at: string; body?: string; pull_request?: unknown }[]
    >(token, `/repos/${slug}/issues?state=${st}&per_page=30`);
    return raw
      .filter((i) => !i.pull_request)
      .map((i) => ({
        number: i.number,
        title: i.title,
        state: i.state,
        author: i.user?.login ?? "",
        url: i.html_url,
        labels: (i.labels ?? []).map((l) => l.name),
        updatedAt: i.updated_at,
        body: i.body,
      }));
  }
  requireTrustedForGhCli(ctx, dir);
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI untuk melihat Issues.");
  const r = await runCapture(
    ghBin,
    ["issue", "list", "--state", st, "--limit", "30", "--json", "number,title,state,author,url,labels,updatedAt"],
    { cwd: dir, timeoutMs: 15_000 }
  );
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal memuat Issues.");
  const list = JSON.parse(r.stdout || "[]") as {
    number: number;
    title: string;
    state: string;
    author?: { login?: string };
    url: string;
    labels?: { name: string }[];
    updatedAt: string;
  }[];
  return list.map((i) => ({ ...i, author: i.author?.login ?? "", labels: (i.labels ?? []).map((l) => l.name) }));
}

export async function ghIssueView(ctx: Ctx, dir: string, num: number | string): Promise<GitHubIssueSummary> {
  const n = validatePrOrIssueNumber(num);
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    const i = await fetchGitHubApi<{
      number: number;
      title: string;
      state: string;
      user?: { login: string };
      html_url: string;
      labels?: { name: string }[];
      updated_at: string;
      body?: string;
    }>(token, `/repos/${slug}/issues/${n}`);
    return {
      number: i.number,
      title: i.title,
      state: i.state,
      author: i.user?.login ?? "",
      url: i.html_url,
      labels: (i.labels ?? []).map((l) => l.name),
      updatedAt: i.updated_at,
      body: i.body,
    };
  }
  requireTrustedForGhCli(ctx, dir);
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI.");
  const r = await runCapture(
    ghBin,
    ["issue", "view", n, "--json", "number,title,state,author,url,labels,updatedAt,body"],
    { cwd: dir, timeoutMs: 15_000 }
  );
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal memuat detail Issue.");
  const i = JSON.parse(r.stdout) as {
    number: number;
    title: string;
    state: string;
    author?: { login?: string };
    url: string;
    labels?: { name: string }[];
    updatedAt: string;
    body?: string;
  };
  return { ...i, author: i.author?.login ?? "", labels: (i.labels ?? []).map((l) => l.name) };
}

export async function ghPrComment(ctx: Ctx, dir: string, num: number | string, body: string): Promise<{ ok: boolean; url?: string }> {
  if (!dir || !isTrustedWorkspace(ctx, dir)) {
    throw new Error("Workspace belum dipercaya: mengirim komentar PR diblokir di mode terbatas.");
  }
  const n = validatePrOrIssueNumber(num);
  const text = body.trim();
  if (!text) throw new Error("Komentar PR tidak boleh kosong.");
  const token = getSecret(ctx, GITHUB_SECRET_KEY);
  const slug = await repoSlugFromDir(dir);
  if (token && slug) {
    const res = await fetchGitHubApi<{ html_url?: string }>(token, `/repos/${slug}/issues/${n}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: text }),
    });
    return { ok: true, url: res.html_url };
  }
  requireTrustedForGhCli(ctx, dir);
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke GitHub atau pasang gh CLI untuk mengirim komentar PR.");
  const r = await runCapture(ghBin, ["pr", "comment", n, "--body", text], { cwd: dir, timeoutMs: 20_000 });
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal mengirim komentar PR.");
  return { ok: true, url: r.stdout.trim() || undefined };
}
