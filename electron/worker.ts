// Abstraksi worker internal berbasis Electron.utilityProcess.fork() (tanpa ELECTRON_RUN_AS_NODE=1)
// dengan fallback child_process.fork / spawn(process.execPath) saat berjalan di luar Electron (mis. Vitest).

import { fork, spawn, type ChildProcess, type Serializable } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { augmentedPath, childEnv, killTree, runCapture } from "./util";

export interface WorkerOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** When true, do not inherit full `process.env`; use only `opts.env` (plus augmented PATH if omitted). */
  replaceEnv?: boolean;
  serviceName?: string;
}

const DANGEROUS_WORKER_ENV_KEYS = new Set(["ELECTRON_RUN_AS_NODE", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES"]);

function resolveWorkerEnv(opts: WorkerOptions): NodeJS.ProcessEnv {
  if (!opts.replaceEnv) return childEnv(opts.env);
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(opts.env ?? {})) {
    if (v === undefined) continue;
    if (DANGEROUS_WORKER_ENV_KEYS.has(k.toUpperCase())) continue;
    env[k] = v;
  }
  if (!Object.keys(env).some((k) => k.toUpperCase() === "PATH")) {
    env.PATH = augmentedPath();
  }
  return env;
}

function killUtilityTree(child: ElectronUtilityProcess, getExitCode: () => number | null): boolean {
  if (child.pid && child.pid > 0) {
    killTree({
      pid: child.pid,
      get exitCode() {
        return getExitCode();
      },
      kill: (sig) => {
        if (sig === "SIGKILL" && child.pid && child.pid > 0) {
          try {
            process.kill(child.pid, "SIGKILL");
            return true;
          } catch {
            /* fallback to utilityProcess.kill() */
          }
        }
        try {
          return child.kill();
        } catch {
          return false;
        }
      },
      once: (ev, cb) => child.once(ev, cb),
    });
    return true;
  }
  try {
    return child.kill();
  } catch {
    return false;
  }
}

export interface IpcWorkerHandle {
  readonly pid: number | undefined;
  readonly exitCode: number | null;
  readonly killed: boolean;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  send: (msg: unknown) => void;
  onMessage: (cb: (msg: unknown) => void) => void;
  onExit: (cb: (code: number | null) => void) => void;
  onceExit: (cb: (code: number | null) => void) => void;
  onError: (cb: (err: Error) => void) => void;
  kill: () => void;
}

export interface StdioProcessLike {
  readonly pid?: number;
  readonly exitCode: number | null;
  readonly killed: boolean;
  readonly stdin: {
    writable: boolean;
    destroyed?: boolean;
    write: (chunk: string | Buffer | Uint8Array) => boolean;
    end: () => void;
    on: (event: string, cb: (...args: unknown[]) => void) => unknown;
  } | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  on: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  once: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  off: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  kill: (signal?: NodeJS.Signals) => boolean;
}

interface ElectronUtilityProcess {
  pid?: number;
  stdout: Readable | null;
  stderr: Readable | null;
  postMessage: (msg: unknown) => void;
  kill: () => boolean;
  on: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  once: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
  off: (event: string, cb: (...args: any[]) => void) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
}

interface ElectronUtilityProcessApi {
  fork: (
    modulePath: string,
    args?: string[],
    options?: { env?: NodeJS.ProcessEnv; cwd?: string; stdio?: "pipe" | "ignore" | "inherit"; serviceName?: string }
  ) => ElectronUtilityProcess;
}

function getElectronUtilityProcess(): ElectronUtilityProcessApi | null {
  if (!process.versions?.electron) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const elec = require("electron") as { utilityProcess?: ElectronUtilityProcessApi };
    return elec?.utilityProcess ?? null;
  } catch {
    return null;
  }
}

export function stdioWorkerScriptPath(dir = __dirname): string {
  return path.join(dir, "stdioWorker.cjs").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** Jalankan skrip JS dengan kanal IPC terstruktur via utilityProcess.fork (atau child_process.fork di Node/uji). */
export function forkIpcWorker(script: string, args: string[] = [], opts: WorkerOptions = {}): IpcWorkerHandle {
  const env = resolveWorkerEnv(opts);
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : undefined;
  const up = getElectronUtilityProcess();

  if (up) {
    const child = up.fork(script, args, { env, cwd, stdio: "pipe", serviceName: opts.serviceName });
    let exitCode: number | null = null;
    let killed = false;
    child.once("exit", (code: number) => {
      exitCode = code;
    });
    return {
      get pid() {
        return child.pid;
      },
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      stdout: child.stdout,
      stderr: child.stderr,
      send: (msg) => {
        if (exitCode === null && !killed) child.postMessage(msg);
      },
      onMessage: (cb) => child.on("message", cb),
      onExit: (cb) => child.on("exit", (code: number) => cb(code)),
      onceExit: (cb) => child.once("exit", (code: number) => cb(code)),
      onError: (cb) => child.on("error", (type: string, location: string) => cb(new Error(`${type}: ${location}`))),
      kill: () => {
        killed = true;
        killUtilityTree(child, () => exitCode);
      },
    };
  }

  const child: ChildProcess = fork(script, args, {
    env,
    cwd,
    serialization: "advanced",
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  return {
    get pid() {
      return child.pid;
    },
    get exitCode() {
      return child.exitCode;
    },
    get killed() {
      return child.killed;
    },
    stdout: child.stdout,
    stderr: child.stderr,
    send: (msg) => {
      if (child.connected) child.send(msg as Serializable);
    },
    onMessage: (cb) => child.on("message", cb),
    onExit: (cb) => child.on("exit", (code) => cb(code)),
    onceExit: (cb) => child.once("exit", (code) => cb(code)),
    onError: (cb) => child.on("error", cb),
    kill: () => killTree(child),
  };
}

/**
 * Jalankan skrip Node berbasis --stdio (LSP, Gemini ACP) di dalam utilityProcess.fork lewat stdioWorker.cjs.
 * Di luar Electron (Vitest/Node), memakai spawn(process.execPath) langsung tanpa ELECTRON_RUN_AS_NODE.
 */
export function spawnNodeStdioWorker(script: string, args: string[] = [], opts: WorkerOptions = {}): StdioProcessLike {
  const env = resolveWorkerEnv(opts);
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : undefined;
  const up = getElectronUtilityProcess();
  const bridgeScript = stdioWorkerScriptPath();

  if (up && fs.existsSync(bridgeScript)) {
    const child = up.fork(bridgeScript, [script, ...args], {
      env,
      cwd,
      stdio: "pipe",
      serviceName: opts.serviceName,
    });
    const emitter = new EventEmitter();
    let exitCode: number | null = null;
    let killed = false;
    let stdinDestroyed = false;

    child.on("exit", (code: number) => {
      exitCode = code;
      stdinDestroyed = true;
      emitter.emit("exit", code, null);
      emitter.emit("close", code, null);
    });
    child.on("error", (type: string, location: string) => {
      emitter.emit("error", new Error(`${type}: ${location}`));
    });

    const stdin = {
      get writable() {
        return !stdinDestroyed && exitCode === null && !killed;
      },
      get destroyed() {
        return stdinDestroyed;
      },
      write(chunk: string | Buffer | Uint8Array) {
        if (stdinDestroyed || exitCode !== null || killed) return false;
        const data = typeof chunk === "string" ? chunk : new Uint8Array(chunk);
        child.postMessage({ t: "stdin", data });
        return true;
      },
      end() {
        if (stdinDestroyed) return;
        stdinDestroyed = true;
        if (exitCode === null && !killed) child.postMessage({ t: "eof" });
      },
      on(_event: string, _cb: (...args: unknown[]) => void) {
        return stdin;
      },
    };

    return {
      get pid() {
        return child.pid;
      },
      get exitCode() {
        return exitCode;
      },
      get killed() {
        return killed;
      },
      stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      on: (e, cb) => emitter.on(e, cb),
      once: (e, cb) => emitter.once(e, cb),
      off: (e, cb) => emitter.off(e, cb),
      kill: () => {
        killed = true;
        stdinDestroyed = true;
        return killUtilityTree(child, () => exitCode);
      },
    };
  }

  if (process.versions.electron) {
    throw new Error(`Worker bridge tidak ditemukan: ${bridgeScript}`);
  }
  return spawn(process.execPath, [script, ...args], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

/** Jalankan skrip Node singkat (mis. cek `--version`) via utilityProcess di Electron atau spawn di Node. */
export async function captureNodeWorker(
  script: string,
  args: string[] = [],
  opts: WorkerOptions & { timeoutMs?: number } = {}
): Promise<{ success: boolean; stdout: string; stderr: string; code: number | null }> {
  const up = getElectronUtilityProcess();
  if (!up) {
    return runCapture(process.execPath, [script, ...args], {
      cwd: opts.cwd,
      env: childEnv(opts.env),
      timeoutMs: opts.timeoutMs ?? 20_000,
    });
  }

  const env = childEnv(opts.env);
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : undefined;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  return new Promise((resolve) => {
    const child = up.fork(script, args, { env, cwd, stdio: "pipe", serviceName: opts.serviceName ?? "Alexel Node Probe" });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ success: code === 0, stdout, stderr, code });
    };

    const timer = setTimeout(() => {
      killUtilityTree(child, () => (settled ? 0 : null));
      finish(null);
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 256_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 256_000) stderr += d.toString("utf8");
    });
    child.on("error", (type: string, location: string) => {
      stderr += `${type}: ${location}`;
      finish(null);
    });
    child.once("exit", (code: number) => finish(code));
  });
}
