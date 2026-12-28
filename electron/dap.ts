// Debug Adapter Protocol (DAP): menjalankan debug adapter dan meneruskan pesan JSON mentah
// ke renderer (event `dap-message`). Adapter yang didukung:
//   lldb  — lldb-dap (C, C++, Rust, Swift), bawaan Xcode/LLVM
//   node  — js-debug resmi Microsoft (JavaScript/TypeScript), diunduh sekali dengan SHA-256 tersemat
//   python — debugpy (python -m debugpy.adapter)
//   go    — Delve (dlv dap)
// Protokolnya (initialize, launch, breakpoint, step) dijalankan di renderer (src/debug).

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { frame, parseFrames } from "./lsp";
import { childEnv, ensureCleanPath, findExecutable, isTrustedWorkspace, isWithin, killTree, runCapture, spawnable, type Ctx } from "./util";
import { forkIpcWorker, type IpcWorkerHandle } from "./worker";

export type AdapterKind = "lldb" | "node" | "python" | "go";

const JS_DEBUG = {
  version: "v1.140.0",
  url: "https://github.com/microsoft/vscode-js-debug/releases/download/v1.140.0/js-debug-dap-v1.140.0.tar.gz",
  sha256: "27dab92937ec1ab35821ae955aac867544fe06a1b6307229049f2d789af10968",
};

const jsDebugDir = (ctx: Ctx) => path.join(ctx.userData, "debug", `js-debug-${JS_DEBUG.version}`);

function findFile(dir: string, name: string, depth = 4): string | null {
  if (depth < 0 || !fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const f = findFile(p, name, depth - 1);
      if (f) return f;
    }
  }
  return null;
}

async function lldbDap(): Promise<string | null> {
  const p = findExecutable("lldb-dap") ?? findExecutable("lldb-vscode");
  if (p) return p;
  if (process.platform === "darwin") {
    const r = await runCapture("xcrun", ["-f", "lldb-dap"], { timeoutMs: 10_000 }).catch(() => null);
    if (r?.success && r.stdout.trim() && fs.existsSync(r.stdout.trim())) return r.stdout.trim();
  }
  return null;
}

/**
 * Python untuk debugpy. Windows: launcher `py -3` dulu; `python` di PATH sering hanya stub Microsoft Store
 * (WindowsApps) yang tidak menjalankan apa-apa, jadi ditolak.
 */
export function pythonLaunch(has: (n: string) => string | null = (n) => findExecutable(n), win = process.platform === "win32"): { exe: string; pre: string[]; label: string } | null {
  if (win) {
    const py = has("py");
    if (py) return { exe: py, pre: ["-3"], label: "py -3" };
    for (const n of ["python", "python3"]) {
      const p = has(n);
      if (p && !/[\\/]WindowsApps[\\/]/i.test(p)) return { exe: p, pre: [], label: n };
    }
    return null;
  }
  const p = has("python3") ?? has("python");
  return p ? { exe: p, pre: [], label: path.basename(p) } : null;
}

export interface AdapterStatus {
  kind: AdapterKind;
  available: boolean;
  /** Bisa dipasang otomatis oleh Alexel Studio (js-debug). */
  installable?: boolean;
  /** Perintah pemasangan untuk ditampilkan/dijalankan di terminal. */
  install?: string | null;
  detail?: string | null;
}

export async function adapterStatus(ctx: Ctx, kind: AdapterKind): Promise<AdapterStatus> {
  if (kind === "lldb") {
    const p = await lldbDap();
    return { kind, available: !!p, detail: p, install: p ? null : process.platform === "darwin" ? "xcode-select --install" : process.platform === "win32" ? "winget install LLVM.LLVM" : "sudo apt install lldb" };
  }
  if (kind === "node") {
    const f = findFile(jsDebugDir(ctx), "dapDebugServer.js");
    return { kind, available: !!f, installable: !f, detail: f };
  }
  if (kind === "python") {
    const py = pythonLaunch();
    if (!py) return { kind, available: false, install: process.platform === "win32" ? "winget install Python.Python.3.12" : process.platform === "darwin" ? "brew install python" : "sudo apt install python3 python3-pip" };
    const r = await runCapture(py.exe, [...py.pre, "-c", "import debugpy; print(debugpy.__version__)"], { timeoutMs: 15_000 }).catch(() => null);
    return { kind, available: !!r?.success, detail: r?.success ? `debugpy ${r.stdout.trim()}` : null, install: r?.success ? null : `${py.label} -m pip install debugpy` };
  }
  const dlv = findExecutable("dlv");
  return { kind, available: !!dlv, detail: dlv, install: dlv ? null : "go install github.com/go-delve/delve/cmd/dlv@latest" };
}

/** Archive entry name safety check: relative, no `..`, no drive letter or colon. */
export function safeEntryName(n: string): boolean {
  if (!n || /^[\\/]/.test(n) || n.includes(":") || n.includes("\0")) return false;
  return !n.split(/[\\/]/).some((seg) => seg === "..");
}

/** Join destination folder and entry name, rejecting paths escaping `dest`. */
export function safeJoin(dest: string, name: string): string {
  const out = path.join(dest, name);
  if (!isWithin(dest, out)) throw new Error("Paket berisi path tidak aman.");
  return out;
}

/** Extract a gunzipped tar archive safely (regular files only, no symlinks/hardlinks). */
export function extractTar(buf: Buffer, dest: string, keep: (name: string) => boolean): number {
  let p = 0;
  let n = 0;
  let longName: string | null = null;
  while (p + 512 <= buf.length) {
    const h = buf.subarray(p, p + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number) => h.subarray(a, b).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(str(124, 136).trim() || "0", 8);
    if (!Number.isFinite(size) || size < 0 || p + 512 + size > buf.length) throw new Error("Entri arsip tar tidak valid.");
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(345, 500);
    let name = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    longName = null;
    const body = buf.subarray(p + 512, p + 512 + size);
    p += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = body.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "x" || type === "g") {
      const m = /\d+ path=([^\n]+)\n/.exec(body.toString("utf8"));
      if (m) longName = m[1];
      continue;
    }
    if (type !== "0" && type !== "\0") continue;
    name = name.replace(/^\.\//, "");
    if (!safeEntryName(name) || !keep(name)) continue;
    const out = safeJoin(dest, name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, body);
    n++;
  }
  return n;
}

/** Unduh js-debug (debug adapter resmi VS Code untuk Node/TS) sekali, dengan SHA-256 tersemat. */
export async function installJsDebug(ctx: Ctx): Promise<string> {
  const res = await fetch(JS_DEBUG.url, { signal: AbortSignal.timeout(5 * 60_000) });
  if (!res.ok) throw new Error(`Unduhan js-debug gagal (${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(buf).digest("hex") !== JS_DEBUG.sha256) throw new Error("Checksum js-debug tidak cocok; berkas dibuang.");
  const dir = jsDebugDir(ctx);
  fs.rmSync(dir, { recursive: true, force: true });
  extractTar(zlib.gunzipSync(buf), dir, () => true);
  const f = findFile(dir, "dapDebugServer.js");
  if (!f) throw new Error("js-debug tidak berisi dapDebugServer.js.");
  return f;
}

// ---------------- Sesi adapter ----------------

interface Conn {
  write: (s: string) => void;
  close: () => void;
}

interface DapSession {
  id: string;
  key: string;
  winId: number;
  proc?: ChildProcess;
  worker?: IpcWorkerHandle;
  conn?: Conn;
  /** Port TCP adapter (js-debug, dlv) untuk sesi anak (startDebugging). */
  port?: number;
  buf: Buffer;
  stderr: string;
  exited?: boolean;
}

const sessions = new Map<string, DapSession>();
const validId = (s: unknown): s is string => typeof s === "string" && /^[\w-]{1,64}$/.test(s);
const sessionKey = (winId: number, id: string) => `${winId}::${id}`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

const MAX_DAP_BUF = 32 * 1024 * 1024;

function onData(ctx: Ctx, s: DapSession, chunk: Buffer) {
  if (s.buf.length + chunk.length > MAX_DAP_BUF) {
    s.stderr += "\nDAP frame buffer exceeded 32 MiB limit.";
    s.conn?.close();
    if (!s.exited) {
      s.exited = true;
      if (sessions.get(s.key) === s) sessions.delete(s.key);
      ctx.emit("dap-exit", { id: s.id, code: -1, stderr: s.stderr.slice(0, 4000) });
    }
    return;
  }
  const { messages, rest } = parseFrames(Buffer.concat([s.buf, chunk]));
  s.buf = rest;
  for (const message of messages) ctx.emit("dap-message", { id: s.id, message });
}

function connectTcp(ctx: Ctx, s: DapSession, port: number, tries = 40): Promise<void> {
  return new Promise((resolve, reject) => {
    const attempt = (n: number) => {
      if (sessions.get(s.key) !== s || s.exited) {
        reject(new Error("Sesi debug dihentikan."));
        return;
      }
      const sock = net.connect(port, "127.0.0.1");
      const onError = (e: Error) => {
        sock.destroy();
        if (sessions.get(s.key) !== s || s.exited) reject(new Error("Sesi debug dihentikan."));
        else if (n <= 0) reject(e);
        else setTimeout(() => attempt(n - 1), 150);
      };
      sock.once("connect", () => {
        if (sessions.get(s.key) !== s || s.exited) {
          sock.destroy();
          reject(new Error("Sesi debug dihentikan."));
          return;
        }
        // Listener percobaan dilepas: ECONNRESET setelah tersambung tidak boleh memicu sambung ulang.
        sock.off("error", onError);
        sock.on("error", () => sock.destroy());
        s.conn = { write: (x) => sock.write(x), close: () => sock.destroy() };
        sock.on("data", (c: Buffer) => onData(ctx, s, c));
        sock.on("close", () => {
          if (sessions.get(s.key) === s && !s.proc && !s.worker && !s.exited) {
            s.exited = true;
            sessions.delete(s.key);
            ctx.emit("dap-exit", { id: s.id, code: 0, stderr: "" });
          }
        });
        resolve();
      });
      sock.once("error", onError);
    };
    attempt(tries);
  });
}

function finalizeProcExit(ctx: Ctx, s: DapSession, code: number | null) {
  if (s.exited) return;
  s.exited = true;
  if (sessions.get(s.key) === s) sessions.delete(s.key);
  // Sesi anak yang memakai adapter ini ikut berakhir (hanya milik jendela ini).
  for (const [k, c] of sessions) if (c.winId === s.winId && c.port && c.port === s.port && !c.proc && !c.worker && !c.exited) {
    c.exited = true;
    c.conn?.close();
    sessions.delete(k);
    ctx.emit("dap-exit", { id: c.id, code, stderr: "" });
  }
  ctx.emit("dap-exit", { id: s.id, code, stderr: s.stderr.slice(0, 4000) });
}

function watchProc(ctx: Ctx, s: DapSession, proc: ChildProcess) {
  s.proc = proc;
  proc.stderr?.on("data", (b: Buffer) => {
    if (s.stderr.length < 8000) s.stderr += b.toString("utf8");
  });
  proc.on("error", (e) => (s.stderr += e.message));
  proc.on("close", (code) => finalizeProcExit(ctx, s, code));
}

function watchWorker(ctx: Ctx, s: DapSession, worker: IpcWorkerHandle) {
  s.worker = worker;
  worker.stderr?.on("data", (b: Buffer) => {
    if (s.stderr.length < 8000) s.stderr += b.toString("utf8");
  });
  worker.onError((e) => (s.stderr += e.message));
  worker.onExit((code) => finalizeProcExit(ctx, s, code));
}

export async function dapStart(ctx: Ctx, id: string, kind: AdapterKind, cwd: string): Promise<{ id: string }> {
  if (!validId(id)) throw new Error("Sesi debug tidak valid.");
  if (!cwd || !isTrustedWorkspace(ctx, cwd)) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menjalankan debugger.");
  }
  const winId = ctx.windowId ?? 0;
  const key = sessionKey(winId, id);
  if (sessions.has(key)) throw new Error("Sesi debug sudah berjalan.");
  const dir = cwd && fs.existsSync(cwd) && fs.statSync(cwd).isDirectory() ? cwd : os.homedir();
  const s: DapSession = { id, key, winId, buf: Buffer.alloc(0), stderr: "" };
  sessions.set(key, s);
  try {
    if (kind === "lldb" || kind === "python") {
      const py = kind === "python" ? pythonLaunch() : null;
      const exe = kind === "lldb" ? await lldbDap() : py?.exe;
      if (!exe) throw new Error(kind === "lldb" ? "lldb-dap tidak ditemukan." : "Python tidak ditemukan.");
      const sp = spawnable(exe, kind === "python" ? [...(py?.pre ?? []), "-m", "debugpy.adapter"] : []);
      const proc = spawn(sp.cmd, sp.args, { cwd: dir, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
      watchProc(ctx, s, proc);
      proc.stdout?.on("data", (c: Buffer) => onData(ctx, s, c));
      proc.stdin?.on("error", () => {});
      s.conn = { write: (x) => proc.stdin?.write(x), close: () => proc.stdin?.end() };
    } else {
      const port = await freePort();
      s.port = port;
      if (kind === "node") {
        const server = findFile(jsDebugDir(ctx), "dapDebugServer.js");
        if (!server) throw new Error("js-debug belum dipasang.");
        // Worker utilityProcess menjalankan adapter; program pengguna tetap memakai `node` dari PATH.
        const worker = forkIpcWorker(server, [String(port), "127.0.0.1"], { cwd: dir, serviceName: "Alexel Debug Adapter" });
        watchWorker(ctx, s, worker);
      } else {
        const dlv = findExecutable("dlv");
        if (!dlv) throw new Error("Delve (dlv) tidak ditemukan.");
        const sp = spawnable(dlv, ["dap", "--listen", `127.0.0.1:${port}`]);
        const proc = spawn(sp.cmd, sp.args, { cwd: dir, env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
        watchProc(ctx, s, proc);
      }
      await connectTcp(ctx, s, port);
    }
    return { id };
  } catch (e) {
    sessions.delete(key);
    if (s.proc) killTree(s.proc);
    if (s.worker) s.worker.kill();
    throw e;
  }
}

/** Sesi anak untuk permintaan `startDebugging` (js-debug): koneksi baru ke adapter yang sama. */
export async function dapStartChild(ctx: Ctx, parent: string, id: string): Promise<{ id: string }> {
  const winId = ctx.windowId ?? 0;
  const p = sessions.get(sessionKey(winId, parent));
  if (!p?.port) throw new Error("Adapter ini tidak mendukung sesi anak.");
  const key = sessionKey(winId, id);
  if (!validId(id) || sessions.has(key)) throw new Error("Sesi debug tidak valid.");
  const s: DapSession = { id, key, winId, buf: Buffer.alloc(0), stderr: "", port: p.port };
  sessions.set(key, s);
  try {
    await connectTcp(ctx, s, p.port);
  } catch (e) {
    // Gagal tersambung: jangan tinggalkan sesi tanpa koneksi (id-nya tidak bisa dipakai ulang).
    if (sessions.get(key) === s) sessions.delete(key);
    throw e;
  }
  return { id };
}

export function dapSend(id: string, message: unknown, winId = 0) {
  const s = sessions.get(sessionKey(winId, id));
  if (!s?.conn) throw new Error("Sesi debug tidak berjalan.");
  s.conn.write(frame(typeof message === "string" ? message : JSON.stringify(message)));
}

export function dapStop(id: string, winId = 0) {
  const key = sessionKey(winId, id);
  const s = sessions.get(key);
  if (!s) return;
  sessions.delete(key);
  s.conn?.close();
  if (s.proc) {
    const t = setTimeout(() => s.proc && killTree(s.proc), 1500);
    s.proc.once("close", () => clearTimeout(t));
  }
  if (s.worker) {
    const w = s.worker;
    const t = setTimeout(() => w.kill(), 1500);
    w.onceExit(() => clearTimeout(t));
  }
}

export function killWindowDap(winId: number) {
  for (const [key, s] of [...sessions.entries()]) {
    if (s.winId !== winId) continue;
    sessions.delete(key);
    s.conn?.close();
    if (s.proc) killTree(s.proc);
    if (s.worker) s.worker.kill();
  }
}

export function killAllDap() {
  for (const s of sessions.values()) {
    s.conn?.close();
    if (s.proc) killTree(s.proc);
    if (s.worker) s.worker.kill();
  }
  sessions.clear();
}

/** Kompilasi C/C++ dengan simbol debug ke folder sementara (untuk "debug berkas ini"). */
export async function buildForDebug(file: string, ctx?: Ctx): Promise<string> {
  ensureCleanPath(file);
  const abs = path.resolve(file);
  if (abs.startsWith("-")) throw new Error("Path berkas tidak valid.");
  if (ctx && !isTrustedWorkspace(ctx, path.dirname(abs))) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk mengompilasi berkas.");
  }
  const ext = path.extname(abs).toLowerCase();
  const cpp = [".cpp", ".cc", ".cxx", ".c++"].includes(ext);
  if (![".c", ...(cpp ? [ext] : [])].includes(ext) && !cpp) throw new Error("Hanya berkas C/C++ yang bisa dikompilasi otomatis.");
  const cc = findExecutable(cpp ? "clang++" : "clang") ?? findExecutable(cpp ? "g++" : "gcc");
  if (!cc) throw new Error("Compiler C/C++ tidak ditemukan.");
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "u";
  const tmpDir = path.join(os.tmpdir(), `alexel-tmp-${uid}`);
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpDir, 0o700);
    } catch {
      /* abaikan bila bukan pemilik */
    }
  }
  const out = path.join(tmpDir, `alexel-debug-${createHash("sha1").update(abs).digest("hex").slice(0, 10)}${process.platform === "win32" ? ".exe" : ""}`);
  const r = await runCapture(cc, ["-g", "-O0", "-o", out, "--", abs], { cwd: path.dirname(abs), timeoutMs: 120_000 });
  if (!r.success) throw new Error(`Kompilasi gagal:\n${(r.stderr || r.stdout).trim().slice(0, 3000)}`);
  return out;
}
