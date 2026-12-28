// Terminal sungguhan lewat node-pty. Output digabung per ~8 ms supaya IPC tidak banjir.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IPty } from "node-pty";
import { spawn } from "node:child_process";
import { buildDockerExecPtyCommand, buildWslPtyCommand } from "./containers";
import { applyExtensionEnvCollections } from "./exthost/manager";
import { childEnv, findExecutable, isWin, posixShell, refreshPath, type Ctx } from "./util";

interface Session {
  winId: number;
  pty: IPty;
  buf: string;
  timer: NodeJS.Timeout | null;
  killTimer?: NodeJS.Timeout | null;
  watchdogTimer?: NodeJS.Timeout | null;
  killed?: boolean;
  started: number;
}

const sessions = new Map<number, Session>();
let next = 0;
let ptyMod: typeof import("node-pty") | null = null;

function loadPty(): typeof import("node-pty") {
  if (ptyMod) return ptyMod;
  // Windows terpaket: ConPTY memuat worker lewat path modulnya; muat dari folder unpacked supaya worker
  // tidak dibaca dari dalam app.asar. Gagal → pakai require biasa.
  if (isWin && __dirname.includes("app.asar")) {
    try {
      const unpacked = path.join(path.dirname(require.resolve("node-pty/package.json")).replace("app.asar", "app.asar.unpacked"), "lib", "index.js");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      if (fs.existsSync(unpacked)) ptyMod = require(unpacked) as typeof import("node-pty");
    } catch {
      /* pakai require biasa di bawah */
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  if (!ptyMod) ptyMod = require("node-pty") as typeof import("node-pty");
  // Prebuild node-pty kadang tanpa izin eksekusi spawn-helper (macOS) → perbaiki.
  try {
    const base = path.dirname(require.resolve("node-pty/package.json")).replace("app.asar", "app.asar.unpacked");
    const helper = path.join(base, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755);
  } catch {
    /* abaikan */
  }
  return ptyMod;
}

/** Windows: PowerShell 7 (pwsh) bila ada, kalau tidak Windows PowerShell (path absolut, bukan pencarian PATH node-pty). */
export function defaultShell(): string {
  if (isWin) return findExecutable("pwsh") ?? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return posixShell();
}

const WIN_UTF8 = "[Console]::OutputEncoding=[Text.Encoding]::UTF8";

/**
 * Skrip PowerShell untuk satu perintah Run: output UTF-8, lalu perintahnya, lalu `exit` yang meneruskan
 * kode keluar program (tanpa ini `-Command` hanya melaporkan 0/1 dan kegagalan kompilasi bisa terbaca sukses).
 */
export function winScript(command: string): string {
  return `${WIN_UTF8}; ${command}; if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE } elseif (-not $?) { exit 1 }`;
}

/** Argumen shell. Windows: UTF-8 dan ExecutionPolicy Bypass (shim npm/npx .ps1) untuk Run maupun terminal interaktif. */
export function shellArgs(command?: string | null, win = isWin): string[] {
  if (win) {
    const base = ["-NoLogo", "-ExecutionPolicy", "Bypass"];
    return command?.trim() ? [...base, "-Command", winScript(command)] : [...base, "-NoExit", "-Command", WIN_UTF8];
  }
  return command?.trim() ? ["-l", "-c", command] : ["-l"];
}

export type PtyTarget =
  | { kind: "wsl"; distro?: string; cwd?: string }
  | { kind: "container"; containerId: string; cwd?: string; workdir?: string; user?: string }
  | { kind: "devcontainer"; containerId: string; cwd?: string; workdir?: string; user?: string };

export function ptySpawn(
  ctx: Ctx,
  cwd: string,
  cols: number,
  rows: number,
  command?: string | null,
  extraEnv?: Record<string, unknown> | null,
  target?: PtyTarget | null
): number {
  const pty = loadPty();
  if (isWin) refreshPath(); // program yang baru dipasang harus langsung ketemu
  let shell = defaultShell();
  let args = shellArgs(command);
  if (target?.kind === "wsl") {
    const cmd = buildWslPtyCommand(target.distro ?? "", target.cwd, command);
    shell = findExecutable(cmd.file) ?? cmd.file;
    args = cmd.args;
  } else if (target?.kind === "container" || target?.kind === "devcontainer") {
    const cmd = buildDockerExecPtyCommand(target.containerId, target.cwd ?? target.workdir, target.user, command);
    shell = findExecutable(cmd.file) ?? cmd.file;
    args = cmd.args;
  }
  const dir = cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory() ? cwd : os.homedir();
  // Variabel tambahan (mis. env dari debug adapter): hanya nama valid & nilai string.
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(extraEnv ?? {})) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string") extra[k] = v;
  const baseEnv = childEnv({ TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "AlexelStudio", ...(process.env.LANG ? {} : { LANG: "en_US.UTF-8" }), ...extra }) as Record<string, string>;
  const env = applyExtensionEnvCollections(ctx.windowId ?? 0, baseEnv);
  const safeCols = Number.isFinite(cols) ? Math.max(10, Math.round(cols)) : 80;
  const safeRows = Number.isFinite(rows) ? Math.max(2, Math.round(rows)) : 24;
  const p = pty.spawn(shell, args, { name: "xterm-256color", cols: safeCols, rows: safeRows, cwd: dir, env });
  const id = ++next;
  const s: Session = { winId: ctx.windowId ?? 0, pty: p, buf: "", timer: null, started: Date.now() };
  sessions.set(id, s);
  let gotData = false;
  // Shell interaktif selalu mencetak prompt. Tidak ada keluaran sama sekali di Windows berarti ConPTY gagal start:
  // tampilkan petunjuk daripada tab kosong yang tampak "berjalan".
  if (isWin && !command?.trim()) {
    s.watchdogTimer = setTimeout(() => {
      if (!gotData && !s.killed && sessions.has(id)) ctx.emit("pty-data", { id, data: "\r\n\x1b[31m[Terminal tidak merespons. Coba tutup tab ini dan buka lagi; bila tetap kosong, jalankan Alexel Studio sebagai pengguna biasa (bukan administrator) dan laporkan di GitHub Issues.]\x1b[0m\r\n" });
    }, 6000);
    s.watchdogTimer.unref?.();
  }
  const flush = () => {
    s.timer = null;
    if (s.killed) {
      s.buf = "";
      return;
    }
    if (s.buf) {
      ctx.emit("pty-data", { id, data: s.buf });
      s.buf = "";
    }
  };
  p.onData((d) => {
    gotData = true;
    if (s.killed) return;
    s.buf += d;
    if (s.buf.length > 64 * 1024) flush();
    else if (!s.timer) s.timer = setTimeout(flush, 8);
  });
  p.onExit(({ exitCode }) => {
    if (s.timer) clearTimeout(s.timer);
    if (s.killTimer) clearTimeout(s.killTimer);
    if (s.watchdogTimer) clearTimeout(s.watchdogTimer);
    s.timer = null;
    s.killTimer = null;
    s.watchdogTimer = null;
    if (!s.killed) flush();
    sessions.delete(id);
    // Windows: tanpa kill() worker conout, handle ConPTY dan conhost bocor satu set per Run.
    if (isWin) {
      try {
        p.kill();
      } catch {
        /* sudah dilepas */
      }
    }
    if (!s.killed) ctx.emit("pty-exit", { id, code: exitCode, elapsed_ms: Date.now() - s.started });
  });
  return id;
}

export function ptyWrite(id: number, data: string, winId?: number) {
  const s = sessions.get(id);
  if (!s || s.killed) throw new Error("Terminal sudah ditutup.");
  if (s.winId > 0 && (!winId || winId <= 0 || s.winId !== winId)) throw new Error("Akses terminal lintas jendela ditolak.");
  s.pty.write(data);
}

export function ptyResize(id: number, cols: number, rows: number, winId?: number) {
  const s = sessions.get(id);
  if (!s || s.killed) return;
  if (s.winId > 0 && (!winId || winId <= 0 || s.winId !== winId)) return;
  const safeCols = Number.isFinite(cols) ? Math.max(10, Math.round(cols)) : 80;
  const safeRows = Number.isFinite(rows) ? Math.max(2, Math.round(rows)) : 24;
  s.pty.resize(safeCols, safeRows);
}

/** Internal kill implementation without ownership check (callers must verify ownership or be window/app teardown). */
function killSession(id: number, s: Session, immediate = false) {
  s.killed = true;
  if (s.timer) {
    clearTimeout(s.timer);
    s.timer = null;
  }
  if (s.watchdogTimer) {
    clearTimeout(s.watchdogTimer);
    s.watchdogTimer = null;
  }
  s.buf = "";
  const pid = s.pty.pid;
  if (!Number.isInteger(pid) || pid <= 0) {
    try {
      s.pty.kill();
    } catch {
      /* sudah mati */
    }
    return;
  }
  if (isWin) {
    // Windows tidak punya sinyal/grup proses: hentikan seluruh pohon proses.
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
    if (immediate) {
      try {
        s.pty.kill();
      } catch {
        /* sudah mati */
      }
    }
    return;
  }
  if (immediate) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      /* bukan grup proses atau sudah mati */
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* bukan grup proses atau sudah mati */
    }
    try {
      s.pty.kill("SIGKILL");
    } catch {
      /* sudah mati */
    }
    return;
  }
  try {
    process.kill(-pid, "SIGHUP");
  } catch {
    try {
      s.pty.kill();
    } catch {
      /* sudah mati */
    }
  }
  if (s.killTimer) clearTimeout(s.killTimer);
  s.killTimer = setTimeout(() => {
    s.killTimer = null;
    if (sessions.has(id)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* sudah mati atau bukan leader grup */
      }
      try {
        s.pty.kill("SIGKILL");
      } catch {
        /* sudah mati */
      }
    }
  }, 1500);
  s.killTimer.unref?.();
}

/** Hentikan sesi: SIGHUP ke seluruh grup proses, lalu SIGKILL kalau masih hidup. */
export function ptyKill(id: number, winId?: number) {
  const s = sessions.get(id);
  if (!s) return;
  if (s.winId > 0 && (!winId || winId <= 0 || s.winId !== winId)) return;
  killSession(id, s);
}

/** Return the OS process id for a live PTY session scoped to `winId`, or null if missing/unauthorized. */
export function ptyPid(id: number, winId?: number): number | null {
  const s = sessions.get(id);
  if (!s || s.killed) return null;
  if (s.winId > 0 && (!winId || winId <= 0 || s.winId !== winId)) return null;
  return Number.isInteger(s.pty.pid) && s.pty.pid > 0 ? s.pty.pid : null;
}

export function ptyKillWindow(winId: number) {
  for (const [id, s] of [...sessions.entries()]) if (s.winId === winId) killSession(id, s);
}

export function killAllPtys() {
  for (const [id, s] of [...sessions.entries()]) killSession(id, s, true);
}
