// Helper bersama main process: PATH macOS, quoting shell, menjalankan proses
// dengan batas waktu, dan env git yang tidak pernah menunggu input.

import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const isMac = process.platform === "darwin";
export const isWin = process.platform === "win32";

let cachedPath: string | null = null;
let cachedAt = 0;
/** Di Windows PATH dibaca ulang berkala: program yang baru dipasang (winget, installer) harus langsung ketemu. */
const WIN_PATH_TTL_MS = 20_000;

/** Ganti %VAR% dengan nilai env (tanpa membedakan huruf besar/kecil, seperti Windows). */
export function expandWinVars(s: string, env: NodeJS.ProcessEnv = process.env): string {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) lower[k.toLowerCase()] = v;
  return s.replace(/%([^%]+)%/g, (m, n: string) => lower[n.toLowerCase()] ?? m);
}

/**
 * Pecah string PATH Windows: buang tanda kutip pembungkus, spasi dan backslash penutup, expand %VAR%,
 * dan buang entri kosong/relatif/yang masih berisi %VAR% tak terselesaikan.
 */
export function splitWinPath(raw: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const part of raw.split(";")) {
    // Backslash penutup dibuang, kecuali akar drive ("C:\").
    const e = expandWinVars(part.trim().replace(/^"(.*)"$/, "$1"), env).replace(/([^:])[\\/]+$/, "$1");
    if (e && !e.includes("%") && /^[A-Za-z]:[\\/]|^\\\\/.test(e)) out.push(e);
  }
  return out;
}

/** Nilai `Path` dari registri (Machine & User). Proses yang sudah berjalan tidak melihat perubahan PATH tanpa ini. */
function windowsRegistryPath(): string {
  const read = (key: string) => {
    try {
      const r = spawnSync("reg", ["query", key, "/v", "Path"], { encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      const m = /\bPath\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(r.stdout ?? "");
      return m ? m[1].trim() : "";
    } catch {
      return "";
    }
  };
  return [read("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"), read("HKCU\\Environment")].filter(Boolean).join(";");
}

/** Lokasi pemasangan umum di Windows (dicoba setelah PATH sebenarnya): Python3*, LLVM, MSYS2, Go, Git, .NET, WinGet. */
function windowsKnownDirs(home: string): string[] {
  const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const out = [
    path.join(local, "Microsoft", "WinGet", "Links"),
    path.join(pf, "nodejs"),
    path.join(pf, "Git", "cmd"),
    path.join(pf, "Git", "bin"),
    path.join(pf, "Go", "bin"),
    path.join(pf, "LLVM", "bin"),
    path.join(pf, "dotnet"),
    "C:\\msys64\\ucrt64\\bin",
    "C:\\msys64\\mingw64\\bin",
  ];
  for (const base of [path.join(local, "Programs", "Python"), pf]) {
    try {
      for (const n of fs.readdirSync(base)) if (/^Python3\d*/i.test(n)) out.push(path.join(base, n), path.join(base, n, "Scripts"));
    } catch {
      /* folder tidak ada */
    }
  }
  return out;
}

/** Shell POSIX pengguna: $SHELL, lalu zsh (macOS) / bash / sh yang benar-benar ada. */
export function posixShell(): string {
  const cands = [process.env.SHELL, isMac ? "/bin/zsh" : "", "/bin/bash", "/usr/bin/bash", "/bin/sh"];
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  return "/bin/sh";
}

/** PATH dari shell login+interaktif pengguna (nvm, pyenv, volta ikut), dengan batas 4 detik. */
function shellPath(): string {
  if (isWin) return [windowsRegistryPath(), process.env.PATH ?? process.env.Path ?? ""].filter(Boolean).join(";");
  const shell = posixShell();
  try {
    const r = spawnSync(shell, ["-ilc", 'printf "__ALEXEL_PATH__%s__END__" "$PATH"'], { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] });
    const m = /__ALEXEL_PATH__(.*)__END__/s.exec(r.stdout ?? "");
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

/**
 * PATH untuk semua proses anak. Urutan: PATH shell pengguna, lalu lokasi umum.
 * Entri kosong/relatif dibuang supaya `./node` dari repo tidak ikut terpanggil.
 */
export function augmentedPath(): string {
  if (cachedPath && (!isWin || Date.now() - cachedAt < WIN_PATH_TTL_MS)) return cachedPath;
  const home = os.homedir();
  const sep = isWin ? ";" : ":";
  const parts: string[] = [];
  const seen = new Set<string>();
  const push = (p: string) => {
    const key = isWin ? p.toLowerCase() : p;
    if (p && path.isAbsolute(p) && !seen.has(key)) {
      seen.add(key);
      parts.push(p);
    }
  };
  (isWin ? splitWinPath(shellPath()) : shellPath().split(sep)).forEach(push);
  if (!isWin) {
    [
      `${home}/.local/bin`,
      `${home}/.claude/local`,
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      `${home}/.cargo/bin`,
      `${home}/.bun/bin`,
      `${home}/.deno/bin`,
      `${home}/go/bin`,
      `${home}/.npm-global/bin`,
      `${home}/Library/pnpm`,
      `${home}/.composer/vendor/bin`,
      `${home}/.volta/bin`,
      `${home}/.pyenv/shims`,
      "/usr/local/go/bin",
      "/home/linuxbrew/.linuxbrew/bin",
      `${home}/.local/share/pnpm`,
      "/snap/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].forEach(push);
  } else {
    const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    [
      path.join(appData, "npm"),
      path.join(home, ".local", "bin"),
      path.join(home, ".cargo", "bin"),
      path.join(home, "scoop", "shims"),
      path.join(home, "go", "bin"),
      path.join(local, "Programs", "Microsoft VS Code", "bin"),
      path.join(local, "pnpm"),
    ].forEach(push);
    windowsKnownDirs(home).forEach(push);
  }
  (isWin ? splitWinPath(process.env.PATH ?? process.env.Path ?? "") : (process.env.PATH ?? process.env.Path ?? "").split(sep)).forEach(push);
  cachedPath = parts.join(sep);
  cachedAt = Date.now();
  return cachedPath;
}

/** Paksa PATH dihitung ulang (mis. sebelum Run, atau setelah "Periksa ulang"). */
export function refreshPath() {
  cachedPath = null;
}

export function warmPath() {
  setTimeout(() => augmentedPath(), 50);
}

const DANGEROUS_CHILD_ENV_KEYS = ["ELECTRON_RUN_AS_NODE", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES"] as const;

export function childEnv(extra: Record<string, string> = {}, opts?: { allowDangerousEnv?: boolean }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Windows: "Path" dan "PATH" bisa sama-sama ada; sisakan satu.
  for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") delete env[k];
  // AppImage menyuntikkan variabel yang tidak boleh bocor ke program pengguna.
  for (const k of ["APPIMAGE", "APPDIR", "OWD", "ARGV0", ...DANGEROUS_CHILD_ENV_KEYS]) delete env[k];
  const merged: NodeJS.ProcessEnv = { ...env, PATH: augmentedPath(), ...extra };
  if (!opts?.allowDangerousEnv) {
    for (const k of Object.keys(merged)) {
      if (DANGEROUS_CHILD_ENV_KEYS.includes(k.toUpperCase() as (typeof DANGEROUS_CHILD_ENV_KEYS)[number])) {
        delete merged[k];
      }
    }
  }
  return merged;
}

/**
 * Cari program di PATH (augmented). Di Windows mencoba ekstensi PATHEXT, mendahulukan .exe
 * lalu .cmd; tanpa ekstensi tidak dipakai (bisa mengenai skrip sh milik npm).
 */
export function findExecutable(name: string, extraDirs: string[] = []): string | null {
  const dirs = [...extraDirs, ...augmentedPath().split(isWin ? ";" : ":")];
  const exts = isWin ? [".exe", ".cmd", ".bat", ".com"] : [""];
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, name + ext);
      try {
        if (fs.statSync(p).isFile()) {
          if (!isWin) fs.accessSync(p, fs.constants.X_OK);
          return p;
        }
      } catch {
        /* lanjut */
      }
    }
  }
  return null;
}

/**
 * Quote argumen untuk cmd.exe /c. Hanya dipakai untuk shim .cmd dengan argumen sederhana
 * (flag seperti --stdio); data panjang (prompt) selalu lewat stdin, bukan argumen.
 */
export function cmdQuote(s: string): string {
  if (/[\0\r\n]/.test(s)) throw new Error("Argumen perintah tidak valid.");
  if (/^[\w.:\\/=-]+$/.test(s)) return s;
  // Tolak atau netralkan karakter ekspansi / pemisah perintah cmd.exe (%VAR%, !VAR!, &, |, <, >, ^, ").
  if (/[%!&|<>^"]/.test(s)) {
    throw new Error("Argumen mengandung karakter shell Windows yang tidak diizinkan.");
  }
  return `"${s}"`;
}

/**
 * Program + argumen yang aman untuk `spawn` tanpa `shell:true`. Shim .cmd/.bat di Windows tidak
 * boleh di-spawn langsung (Node menolak, EINVAL), jadi dijalankan lewat `cmd.exe /d /s /c`.
 */
export function spawnable(file: string, args: string[]): { cmd: string; args: string[]; verbatim: boolean } {
  if (isWin && /\.(cmd|bat)$/i.test(file)) {
    const line = [file, ...args].map(cmdQuote).join(" ");
    return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
  }
  return { cmd: file, args, verbatim: false };
}

/** Hentikan proses beserta anak-anaknya (Windows: taskkill /T; POSIX: process group + eskalasi SIGTERM -> SIGKILL). */
export function killTree(
  child: {
    pid?: number;
    exitCode?: number | null;
    kill: (sig?: NodeJS.Signals) => boolean;
    once?: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  },
  signal: NodeJS.Signals = "SIGTERM",
  graceMs = 2_000
) {
  if (isWin && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
    return;
  }
  const sendSig = (sig: NodeJS.Signals) => {
    if (child.pid && child.pid > 0) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        /* bukan process group leader atau sudah berhenti */
      }
    }
    try {
      child.kill(sig);
    } catch {
      /* sudah berhenti */
    }
  };
  sendSig(signal);
  if (signal === "SIGKILL" || graceMs <= 0) return;
  let exited = child.exitCode !== undefined && child.exitCode !== null;
  if (exited) return;
  const timer = setTimeout(() => {
    if (exited) return;
    if (child.exitCode !== undefined && child.exitCode !== null) return;
    if (child.pid && child.pid > 0) {
      try {
        process.kill(child.pid, 0);
      } catch {
        return;
      }
    }
    sendSig("SIGKILL");
  }, graceMs);
  timer.unref?.();
  const markDone = () => {
    exited = true;
    clearTimeout(timer);
  };
  child.once?.("exit", markDone);
  child.once?.("close", markDone);
}

/** Quote untuk PowerShell: '...' dengan ' digandakan. */
export function psQuote(s: string): string {
  if (s && /^[A-Za-z0-9_.\\/][A-Za-z0-9_.\\/:-]*$/.test(s)) return s;
  // PowerShell juga menganggap kutip kurung (U+2018–U+201B) sebagai kutip tunggal.
  return `'${s.replace(/['\u2018-\u201B]/g, "$&$&")}'`;
}

/** Quote satu argumen untuk shell POSIX: 'a'\''b'. */
export function shellQuote(s: string): string {
  if (s && /^[A-Za-z0-9/._\-+=:,@%]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export interface Captured {
  stdout: string;
  stderr: string;
  code: number | null;
  success: boolean;
  timedOut: boolean;
  elapsedMs: number;
}

/** Jalankan proses dan tunggu hasilnya; dibunuh bila melewati batas waktu. stdin selalu ditutup. */
export function runCapture(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; input?: string } = {}): Promise<Captured> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const sp = spawnable(cmd, args);
    const spawnOpts: SpawnOptions = { cwd: opts.cwd, env: opts.env ?? childEnv(), stdio: [opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim };
    let child;
    try {
      child = spawn(sp.cmd, sp.args, spawnOpts);
    } catch (e) {
      return reject(new Error(`Gagal menjalankan ${cmd}: ${(e as Error).message}`));
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const LIMIT = 32 * 1024 * 1024;
    child.stdout?.on("data", (b: Buffer) => {
      size += b.length;
      if (size < LIMIT) out.push(b);
    });
    child.stderr?.on("data", (b: Buffer) => err.push(b));
    if (opts.input !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(opts.input);
    }
    let timedOut = false;
    let done = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, "SIGKILL");
      grace(null, 250);
    }, opts.timeoutMs ?? 15000);
    // Cucu proses (mis. `sleep` di bawah dash, atau master ssh ControlPersist) bisa menahan pipe
    // sehingga "close" baru datang jauh setelah proses utama selesai. Setelah keluar, tunggu sebentar saja.
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const grace = (code: number | null, ms: number) => {
      if (graceTimer) return;
      graceTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code);
      }, ms);
    };
    child.on("error", (e) => {
      clearTimeout(timer);
      done = true;
      reject(new Error(e.message.includes("ENOENT") ? `Perintah tidak ditemukan: ${cmd}` : e.message));
    });
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        code,
        success: code === 0 && !timedOut,
        timedOut,
        elapsedMs: Date.now() - start,
      });
    };
    child.on("close", finish);
    child.on("exit", (code) => {
      clearTimeout(timer);
      grace(code, timedOut ? 250 : 1500);
    });
  });
}

/** `child` berada di dalam `parent` (netral OS: pemisah / atau \\, tidak tertipu /proj vs /proj2). */
export function isWithin(parent: string, child: string, allowSame = false, caseInsensitive = isWin): boolean {
  const p = path.resolve(parent);
  const c = path.resolve(child);
  const rel = caseInsensitive ? path.relative(p.toLowerCase(), c.toLowerCase()) : path.relative(p, c);
  if (!rel) return allowSame;
  // Bukan sekadar startsWith(".."): berkas bernama "..catatan" tetap di dalam folder.
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

/** Canonicalize path lewat fs.realpathSync, naik ke induk terdekat bila berkas belum ada di disk. */
export function resolveRealPath(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    const parts: string[] = [];
    let cur = abs;
    for (;;) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      parts.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(fs.realpathSync(cur), ...parts);
      } catch {
        /* lanjut ke induk berikutnya */
      }
    }
  }
}

/** Cek batas folder untuk protokol lokal (mendukung case-insensitivity Windows dan drive root). */
export function isPathWithin(file: string, root: string, allowSame = true, win = isWin): boolean {
  const norm = (s: string) => (win ? path.win32.resolve(s).toLowerCase() : path.resolve(s));
  const a = norm(file);
  const b = norm(root);
  const sep = win ? "\\" : path.sep;
  const prefix = b.endsWith(sep) ? b : b + sep;
  return (allowSame && a === b) || a.startsWith(prefix);
}

/** Cek batas folder dengan canonicalization symlink pada parent dan child. */
export function isRealPathWithin(parent: string, child: string, allowSame = false): boolean {
  return isPathWithin(resolveRealPath(child), resolveRealPath(parent), allowSame);
}

const SENSITIVE_ALLOW_ENV = new Set([".env.example", ".env.sample", ".env.template", ".env.dist", ".env.schema"]);

/** True bila path mengarah ke berkas kredensial/kunci/env yang sensitif. */
export function isSensitiveFilePath(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (!base) return false;
  if (base === ".env" || (base.startsWith(".env.") && !SENSITIVE_ALLOW_ENV.has(base))) return true;
  if (/\.(pem|key|p12|pfx|jks|keystore)$/.test(base)) return true;
  if (/^(id_rsa|id_ed25519|id_ecdsa|id_dsa)(\.pub)?$/.test(base) && !base.endsWith(".pub")) return true;
  if (base === ".npmrc" || base === ".netrc" || base === ".pypirc" || base === "http-client.private.env.json") return true;
  if (/^(secrets?|credentials?)\.(json|ya?ml|toml|ini|txt|env)$/.test(base)) return true;
  if (base === "kubeconfig" || /^kubeconfig\./.test(base)) return true;
  return false;
}

let appPackagedFlag = false;
export function setAppPackaged(packaged: boolean) {
  appPackagedFlag = packaged;
}
export function isAppPackaged(): boolean {
  return appPackagedFlag;
}

function readSettingsJson(ctx: Ctx): Record<string, unknown> | null {
  try {
    if (!ctx.userData) return null;
    const raw = fs.readFileSync(path.join(ctx.userData, "settings.json"), "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Daftar folder terpercaya dari userData/settings.json. */
export function readTrustedFolders(ctx: Ctx): string[] {
  const s = readSettingsJson(ctx);
  return Array.isArray(s?.trustedFolders) ? s.trustedFolders.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

/** Daftar ekstensi berkode terpercaya dari userData/settings.json. */
export function readTrustedExts(ctx: Ctx): string[] {
  const s = readSettingsJson(ctx);
  return Array.isArray(s?.trustedExts) ? s.trustedExts.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

/** Periksa apakah folder workspace dipercaya di userData/settings.json (otoritatif di main process). */
export function isTrustedWorkspace(ctx: Ctx, root: string): boolean {
  const trusted = readTrustedFolders(ctx);
  if (!trusted.length) return false;
  const r = resolveRealPath(root);
  return trusted.some((t) => {
    const tr = resolveRealPath(t);
    return r === tr || isPathWithin(r, tr, true);
  });
}

/** Periksa apakah ekstensi kode dipercaya pengguna di userData/settings.json. */
export function isTrustedExtension(ctx: Ctx, extId: string): boolean {
  const trusted = readTrustedExts(ctx);
  const norm = extId.toLowerCase();
  return trusted.some((t) => t.toLowerCase() === norm);
}

export type ExtCapability = "filesystem" | "network" | "terminal" | "env";
export const ALL_EXT_CAPABILITIES: ExtCapability[] = ["filesystem", "network", "terminal", "env"];

/** Peta izin kapabilitas per ekstensi dari settings.json. */
export function readExtCapabilities(ctx: Ctx): Record<string, ExtCapability[]> {
  const s = readSettingsJson(ctx);
  const raw = s?.extCapabilities;
  if (!raw || typeof raw !== "object") return {};
  const valid = new Set<string>(ALL_EXT_CAPABILITIES);
  const out: Record<string, ExtCapability[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue;
    out[k.toLowerCase()] = v.filter((c): c is ExtCapability => typeof c === "string" && valid.has(c));
  }
  return out;
}

/** Kapabilitas aktif untuk sebuah ekstensi: trusted default = penuh (4), untrusted = kosong. */
export function getExtCapabilities(ctx: Ctx, extId: string): ExtCapability[] {
  if (!isTrustedExtension(ctx, extId)) return [];
  const map = readExtCapabilities(ctx);
  const key = extId.toLowerCase();
  return key in map ? map[key] : [...ALL_EXT_CAPABILITIES];
}

export function hasExtCapability(ctx: Ctx, extId: string, cap: ExtCapability): boolean {
  return getExtCapabilities(ctx, extId).includes(cap);
}

/** Env git: prompt kredensial mati, ssh batch mode, lock opsional mati. */
export function gitEnv(): NodeJS.ProcessEnv {
  return childEnv({
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=15",
    LC_ALL: "C",
  });
}

/** Tolak path relatif, karakter null/kontrol, device namespace Windows, atau '..'. */
export function ensureCleanPath(p: string) {
  if (typeof p !== "string" || !p || /[\0\r\n]/.test(p)) throw new Error("Path tidak valid.");
  if (isWin && /^\\\\[.?]\\/.test(p)) throw new Error("Path perangkat tidak diizinkan.");
  if (!path.isAbsolute(p)) throw new Error("Path harus absolut.");
  if (p.split(/[\\/]+/).includes("..")) throw new Error("Path tidak boleh mengandung '..'.");
}

export const HEAVY_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".gradle",
  "Pods",
  ".turbo",
  ".cache",
  "dist-electron",
  "release",
]);

/** Konteks yang diberikan main process ke setiap modul (supaya modul bisa dites tanpa Electron). */
export interface Ctx {
  userData: string;
  /** ID internal jendela pemilik konteks ini (opsional; 0/undefined untuk konteks default/tes). */
  windowId?: number;
  emit: (event: string, payload: unknown) => void;
  /** Pindahkan ke Trash (shell.trashItem di Electron). */
  trash: (p: string) => Promise<void>;
  /** Tampilkan di Finder (shell.showItemInFolder). */
  reveal: (p: string) => void;
}
