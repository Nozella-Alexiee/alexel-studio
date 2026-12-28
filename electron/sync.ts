// Sinkronisasi Settings & Skills terenkripsi (100% lokal / zero-proxy):
// - Mengumpulkan settings.json, profiles.json, dan global skills/commands
// - Wajib menyaring rahasia (API key, token, password, secrets.json tidak pernah keluar)
// - Enkripsi opsional AES-256-GCM (scryptSync + salt/IV acak)
// - Mendukung Export/Import file, GitHub Gist (via gh CLI atau REST API Keychain), & Private Git Repo.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gitHardenedArgs } from "./git";
import { getSecret } from "./secrets";
import { findExecutable, gitEnv, isRealPathWithin, runCapture, type Ctx } from "./util";

export interface SyncBundle {
  version: 1;
  exportedAt: string;
  settings: Record<string, unknown>;
  profiles: Record<string, unknown> | null;
  skills: { rel: string; content: string }[];
  commands: { rel: string; content: string }[];
}

export interface EncryptedSyncEnvelope {
  version: 1;
  encrypted: true;
  kdf: "scrypt";
  cipher: "aes-256-gcm";
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

const SENSITIVE_KEY_RE = /^(?:apiKey|api[_-]?key|x-api-key|x-goog-api-key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|password|passwd|secret|client[_-]?secret|webhook[_-]?secret|signing[_-]?key|auth|authorization|proxy-authorization|cookie|set-cookie|credentials|byokKeys|mcpEnvSecrets|privateKey|private[_-]?key|connection[_-]?string|database[_-]?url|dsn)$/i;
const GIST_ID_RE = /^[a-f0-9]{8,64}$/i;
const MARKDOWN_SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@/]+:[^\s@/]+@[^\s/]+/gi,
];

export function redactSyncText(text: string): string {
  let out = text;
  for (const re of MARKDOWN_SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}

/** Hapus seluruh field rahasia dari objek konfigurasi secara rekursif sebelum sinkronisasi. */
export function redactSyncData<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redactSyncData(v)) as unknown as T;
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = redactSyncData(v);
  }
  return out as T;
}

export function encryptSyncPayload(plaintextJson: string, passphrase: string): EncryptedSyncEnvelope {
  if (!passphrase || passphrase.length < 4) throw new Error("Passphrase minimal 4 karakter.");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintextJson, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    version: 1,
    encrypted: true,
    kdf: "scrypt",
    cipher: "aes-256-gcm",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptSyncPayload(envelope: EncryptedSyncEnvelope, passphrase: string): string {
  if (!passphrase) throw new Error("Passphrase diperlukan untuk mendekripsi data sync.");
  try {
    const salt = Buffer.from(envelope.salt, "base64");
    const iv = Buffer.from(envelope.iv, "base64");
    const tag = Buffer.from(envelope.tag, "base64");
    const ciphertext = Buffer.from(envelope.ciphertext, "base64");
    const key = scryptSync(passphrase, salt, 32);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Gagal mendekripsi bundle sync (passphrase salah atau data rusak).");
  }
}

function readJsonSafe(file: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function collectGlobalMarkdown(dir: string, nestedSkill: boolean): { rel: string; content: string }[] {
  const out: { rel: string; content: string }[] = [];
  if (!fs.existsSync(dir)) return out;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      if (nestedSkill && e.isDirectory()) {
        const md = path.join(dir, e.name, "SKILL.md");
        if (fs.existsSync(md) && isRealPathWithin(dir, md)) {
          out.push({ rel: `${e.name}/SKILL.md`, content: fs.readFileSync(md, "utf8") });
        }
      } else if (!nestedSkill && e.isFile() && e.name.endsWith(".md")) {
        const md = path.join(dir, e.name);
        if (isRealPathWithin(dir, md)) {
          out.push({ rel: e.name, content: fs.readFileSync(md, "utf8") });
        }
      }
    }
  } catch {
    /* abaikan */
  }
  return out;
}

export function buildSyncBundle(ctx: Ctx): SyncBundle {
  const settings = redactSyncData(readJsonSafe(path.join(ctx.userData, "settings.json")) ?? {});
  const profilesRaw = readJsonSafe(path.join(ctx.userData, "profiles.json"));
  const profiles = profilesRaw ? redactSyncData(profilesRaw) : null;
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    profiles,
    skills: collectGlobalMarkdown(path.join(ctx.userData, "skills"), true).map((item) => ({ ...item, content: redactSyncText(item.content) })),
    commands: collectGlobalMarkdown(path.join(ctx.userData, "commands"), false).map((item) => ({ ...item, content: redactSyncText(item.content) })),
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isSymlinkTarget(p: string): boolean {
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  return !!st?.isSymbolicLink();
}

const MACHINE_LOCAL_SECURITY_KEYS = ["trustedFolders", "trustedExts", "extCapabilities", "extNetworkAllowlist"] as const;

export function applySyncBundle(ctx: Ctx, bundle: SyncBundle): { settingsApplied: boolean; skillsRestored: number; commandsRestored: number } {
  if (!isPlainObject(bundle) || bundle.version !== 1 || !isPlainObject(bundle.settings)) {
    throw new Error("Format bundle sync tidak valid.");
  }
  if (bundle.profiles !== null && bundle.profiles !== undefined && !isPlainObject(bundle.profiles)) {
    throw new Error("Format profiles sync tidak valid.");
  }
  fs.mkdirSync(ctx.userData, { recursive: true });
  const settingsPath = path.join(ctx.userData, "settings.json");
  if (isSymlinkTarget(settingsPath) || !isRealPathWithin(ctx.userData, settingsPath)) {
    throw new Error("Target settings.json tidak valid.");
  }
  let existingLocal: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    if (isPlainObject(parsed)) existingLocal = parsed;
  } catch {
    /* fresh settings */
  }
  const safeSettings = redactSyncData(bundle.settings) as Record<string, unknown>;
  for (const k of MACHINE_LOCAL_SECURITY_KEYS) {
    if (k in existingLocal) safeSettings[k] = existingLocal[k];
    else delete safeSettings[k];
  }
  const tmpSettings = `${settingsPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpSettings, JSON.stringify(safeSettings, null, 2) + "\n", "utf8");
  fs.renameSync(tmpSettings, settingsPath);
  if (bundle.profiles) {
    const profilesPath = path.join(ctx.userData, "profiles.json");
    if (isSymlinkTarget(profilesPath) || !isRealPathWithin(ctx.userData, profilesPath)) {
      throw new Error("Target profiles.json tidak valid.");
    }
    fs.writeFileSync(profilesPath, JSON.stringify(redactSyncData(bundle.profiles), null, 2) + "\n", "utf8");
  }

  let skillsRestored = 0;
  const skillsBase = path.join(ctx.userData, "skills");
  const skillsList = Array.isArray(bundle.skills) ? bundle.skills : [];
  for (const s of skillsList) {
    if (!isPlainObject(s) || typeof s.rel !== "string" || typeof s.content !== "string") continue;
    const cleanRel = path.posix.normalize(s.rel).replace(/^\/+/, "");
    if (!cleanRel || cleanRel === "." || cleanRel.includes("..") || cleanRel.includes("\0")) continue;
    const target = path.join(skillsBase, ...cleanRel.split("/"));
    const targetDir = path.dirname(target);
    if (!isRealPathWithin(ctx.userData, targetDir, true) || isSymlinkTarget(skillsBase)) continue;
    fs.mkdirSync(targetDir, { recursive: true });
    if (isRealPathWithin(skillsBase, targetDir, true) && !isSymlinkTarget(target) && isRealPathWithin(skillsBase, target)) {
      fs.writeFileSync(target, s.content, "utf8");
      skillsRestored++;
    }
  }

  let commandsRestored = 0;
  const cmdsBase = path.join(ctx.userData, "commands");
  const cmdsList = Array.isArray(bundle.commands) ? bundle.commands : [];
  for (const c of cmdsList) {
    if (!isPlainObject(c) || typeof c.rel !== "string" || typeof c.content !== "string") continue;
    const cleanRel = path.posix.normalize(c.rel).replace(/^\/+/, "");
    if (!cleanRel || cleanRel === "." || cleanRel.includes("..") || cleanRel.includes("\0") || !cleanRel.endsWith(".md")) continue;
    const target = path.join(cmdsBase, ...cleanRel.split("/"));
    const targetDir = path.dirname(target);
    if (!isRealPathWithin(ctx.userData, targetDir, true) || isSymlinkTarget(cmdsBase)) continue;
    fs.mkdirSync(targetDir, { recursive: true });
    if (isRealPathWithin(cmdsBase, targetDir, true) && !isSymlinkTarget(target) && isRealPathWithin(cmdsBase, target)) {
      fs.writeFileSync(target, c.content, "utf8");
      commandsRestored++;
    }
  }

  return { settingsApplied: true, skillsRestored, commandsRestored };
}

export function syncExportBundle(ctx: Ctx, passphrase?: string): string {
  const bundle = buildSyncBundle(ctx);
  const raw = JSON.stringify(bundle, null, 2);
  if (passphrase?.trim()) {
    return JSON.stringify(encryptSyncPayload(raw, passphrase.trim()), null, 2);
  }
  return raw;
}

export function syncImportBundle(ctx: Ctx, payloadText: string, passphrase?: string) {
  const parsed = JSON.parse(payloadText) as SyncBundle | EncryptedSyncEnvelope;
  let bundle: SyncBundle;
  if ("encrypted" in parsed && parsed.encrypted) {
    const plain = decryptSyncPayload(parsed, passphrase?.trim() ?? "");
    bundle = JSON.parse(plain) as SyncBundle;
  } else {
    bundle = parsed as SyncBundle;
  }
  return applySyncBundle(ctx, bundle);
}

const GIST_FILENAME = "alexel-studio-sync.json";

export async function syncPushGist(ctx: Ctx, opts?: { gistId?: string; passphrase?: string }): Promise<{ gistId: string; url: string }> {
  const content = syncExportBundle(ctx, opts?.passphrase);
  const token = getSecret(ctx, "github:token");
  const gistId = opts?.gistId?.trim();
  if (gistId && !GIST_ID_RE.test(gistId)) throw new Error("Gist ID tidak valid.");

  if (token) {
    const endpoint = gistId ? `https://api.github.com/gists/${gistId}` : "https://api.github.com/gists";
    const res = await fetch(endpoint, {
      method: gistId ? "PATCH" : "POST",
      headers: {
        "User-Agent": "Alexel-Studio",
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        description: "Alexel Studio Settings & Skills Sync",
        public: false,
        files: { [GIST_FILENAME]: { content } },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub Gist API ${res.status}`);
    const j = (await res.json()) as { id: string; html_url: string };
    return { gistId: j.id, url: j.html_url };
  }

  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke akun GitHub atau pasang gh CLI untuk memakai Gist Sync.");
  fs.mkdirSync(ctx.userData, { recursive: true });
  const tmp = path.join(ctx.userData, GIST_FILENAME);
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  try {
    if (gistId) {
      const r = await runCapture(ghBin, ["gist", "edit", gistId, tmp], { timeoutMs: 20_000 });
      if (!r.success) throw new Error(r.stderr.trim() || "Gagal memperbarui Gist.");
      return { gistId, url: `https://gist.github.com/${gistId}` };
    }
    const r = await runCapture(ghBin, ["gist", "create", "--desc", "Alexel Studio Settings & Skills Sync", tmp], { timeoutMs: 20_000 });
    if (!r.success) throw new Error(r.stderr.trim() || "Gagal membuat Gist.");
    const url = r.stdout.trim();
    return { gistId: url.split("/").pop() ?? "", url };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export async function syncPullGist(ctx: Ctx, gistIdRaw: string, passphrase?: string) {
  const gistId = gistIdRaw.trim();
  if (!GIST_ID_RE.test(gistId)) throw new Error("Gist ID tidak valid.");
  const token = getSecret(ctx, "github:token");
  if (token) {
    const res = await fetch(`https://api.github.com/gists/${gistId}`, {
      headers: { "User-Agent": "Alexel-Studio", Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub Gist API ${res.status}`);
    const j = (await res.json()) as { files?: Record<string, { content?: string }> };
    const text = j.files?.[GIST_FILENAME]?.content;
    if (!text) throw new Error("Berkas sync tidak ditemukan di Gist ini.");
    return syncImportBundle(ctx, text, passphrase);
  }
  const ghBin = findExecutable("gh");
  if (!ghBin) throw new Error("Masuk ke akun GitHub atau pasang gh CLI.");
  const r = await runCapture(ghBin, ["gist", "view", gistId, "--filename", GIST_FILENAME, "--raw"], { timeoutMs: 20_000 });
  if (!r.success) throw new Error(r.stderr.trim() || "Gagal mengunduh Gist.");
  return syncImportBundle(ctx, r.stdout, passphrase);
}

function validateSyncGitUrl(url: string): string {
  const u = url.trim();
  if (!u || u.startsWith("-") || /^ext::/i.test(u) || !/^(https:\/\/|git@|ssh:\/\/)/i.test(u)) {
    throw new Error("URL repositori Git sync tidak valid (hanya https://, git@, atau ssh://).");
  }
  return u;
}

async function ensureSyncOrigin(syncDir: string, repoUrl: string, env: NodeJS.ProcessEnv): Promise<void> {
  const cur = await runCapture("git", gitHardenedArgs(["remote", "get-url", "origin"]), { cwd: syncDir, env, timeoutMs: 10_000 }).catch(() => null);
  if (cur?.success && cur.stdout.trim() === repoUrl) return;
  const updated = await runCapture("git", gitHardenedArgs(["remote", "set-url", "origin", repoUrl]), { cwd: syncDir, env, timeoutMs: 10_000 });
  if (updated.success) return;
  const added = await runCapture("git", gitHardenedArgs(["remote", "add", "origin", repoUrl]), { cwd: syncDir, env, timeoutMs: 10_000 });
  if (!added.success) throw new Error(updated.stderr.trim() || added.stderr.trim() || "Gagal memperbarui remote origin sync.");
}

export async function syncPushGit(ctx: Ctx, repoUrlRaw: string, passphrase?: string): Promise<{ ok: boolean }> {
  const repoUrl = validateSyncGitUrl(repoUrlRaw);
  const syncDir = path.join(ctx.userData, "sync-repo");
  const { withGitAuthEnv } = await import("./github");
  return withGitAuthEnv(ctx, async (authEnv) => {
    const env = { ...gitEnv(), ...authEnv };
    if (!fs.existsSync(path.join(syncDir, ".git"))) {
      fs.rmSync(syncDir, { recursive: true, force: true });
      const cl = await runCapture("git", gitHardenedArgs(["clone", "--", repoUrl, syncDir]), { env, timeoutMs: 30_000 });
      if (!cl.success) throw new Error(cl.stderr.trim() || "Gagal clone repo sync.");
    } else {
      await ensureSyncOrigin(syncDir, repoUrl, env);
      await runCapture("git", gitHardenedArgs(["pull", "--ff-only"]), { cwd: syncDir, env, timeoutMs: 30_000 }).catch(() => null);
    }
    fs.writeFileSync(path.join(syncDir, GIST_FILENAME), syncExportBundle(ctx, passphrase), { encoding: "utf8", mode: 0o600 });
    await runCapture("git", gitHardenedArgs(["add", GIST_FILENAME]), { cwd: syncDir, env });
    const diff = await runCapture("git", gitHardenedArgs(["diff", "--cached", "--quiet"]), { cwd: syncDir, env });
    if (!diff.success) {
      const commit = await runCapture(
        "git",
        gitHardenedArgs(["-c", "user.name=Alexel Studio", "-c", "user.email=sync@alexel.local", "commit", "-m", "chore(sync): update Alexel Studio settings"]),
        { cwd: syncDir, env }
      );
      if (!commit.success) throw new Error(commit.stderr.trim() || "Gagal commit bundle sync.");
    }
    let push = await runCapture("git", gitHardenedArgs(["push"]), { cwd: syncDir, env, timeoutMs: 30_000 });
    if (!push.success && /no upstream branch/i.test(push.stderr)) {
      push = await runCapture("git", gitHardenedArgs(["push", "-u", "origin", "HEAD"]), { cwd: syncDir, env, timeoutMs: 30_000 });
    }
    if (!push.success) throw new Error(push.stderr.trim() || "Gagal push ke repo sync.");
    return { ok: true };
  });
}

export async function syncPullGit(ctx: Ctx, repoUrlRaw: string, passphrase?: string) {
  const repoUrl = validateSyncGitUrl(repoUrlRaw);
  const syncDir = path.join(ctx.userData, "sync-repo");
  const { withGitAuthEnv } = await import("./github");
  return withGitAuthEnv(ctx, async (authEnv) => {
    const env = { ...gitEnv(), ...authEnv };
    if (!fs.existsSync(path.join(syncDir, ".git"))) {
      fs.rmSync(syncDir, { recursive: true, force: true });
      const cl = await runCapture("git", gitHardenedArgs(["clone", "--", repoUrl, syncDir]), { env, timeoutMs: 30_000 });
      if (!cl.success) throw new Error(cl.stderr.trim() || "Gagal clone repo sync.");
    } else {
      await ensureSyncOrigin(syncDir, repoUrl, env);
      const pull = await runCapture("git", gitHardenedArgs(["pull", "--ff-only"]), { cwd: syncDir, env, timeoutMs: 30_000 });
      if (!pull.success) throw new Error(pull.stderr.trim() || "Gagal pull repo sync.");
    }
    const file = path.join(syncDir, GIST_FILENAME);
    if (!fs.existsSync(file)) throw new Error("Berkas sync belum ada di repositori ini.");
    return syncImportBundle(ctx, fs.readFileSync(file, "utf8"), passphrase);
  });
}
