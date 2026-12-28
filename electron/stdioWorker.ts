// Jembatan stdin/stdout untuk menjalankan skrip Node berbasis --stdio (LSP, Gemini ACP)
// di dalam Electron.utilityProcess (yang tidak memiliki pipe stdin bawaan).
// Dipanggil sebagai: stdioWorker.cjs <targetScript> [...args]

import childProcess from "node:child_process";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

// Packaged Electron builds disable FuseV1Options.RunAsNode. When bundled Node LSPs
// (e.g. typescript-language-server) call child_process.fork(tsserver), patch fork()
// to spawn a standalone system `node` binary with an IPC channel instead.
if (process.versions?.electron) {
  const findNode = (): string | null => {
    const isWin = process.platform === "win32";
    const sep = isWin ? ";" : ":";
    const bins = isWin ? ["node.exe"] : ["node"];
    const extra = isWin
      ? [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "nodejs")]
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
    let realSelf = process.execPath;
    try { realSelf = fs.realpathSync(process.execPath); } catch { /* ignore */ }
    for (const dir of [...(process.env.PATH || process.env.Path || "").split(sep), ...extra].filter(Boolean)) {
      for (const bin of bins) {
        const full = path.join(dir, bin);
        try {
          if (!fs.statSync(full).isFile()) continue;
          if (!isWin) fs.accessSync(full, fs.constants.X_OK);
          let realFull = full;
          try { realFull = fs.realpathSync(full); } catch { /* ignore */ }
          if (realFull !== realSelf) return full;
        } catch { /* continue */ }
      }
    }
    return null;
  };
  let cachedNode: string | null = null;
  const origFork = childProcess.fork.bind(childProcess);
  const origSpawn = childProcess.spawn.bind(childProcess);
  const patchedFork = ((modulePath: string | URL, argsOrOpts?: readonly string[] | childProcess.ForkOptions, maybeOpts?: childProcess.ForkOptions) => {
    const opts = Array.isArray(argsOrOpts) ? maybeOpts : (argsOrOpts as childProcess.ForkOptions | undefined);
    const args = Array.isArray(argsOrOpts) ? argsOrOpts.map(String) : [];
    const explicitExec = typeof opts?.execPath === "string" && opts.execPath ? opts.execPath : undefined;
    if (!explicitExec || explicitExec === process.execPath) {
      if (!cachedNode) cachedNode = findNode();
      if (cachedNode) {
        const modStr = modulePath instanceof URL ? modulePath.pathname : String(modulePath);
        const execArgv = Array.isArray(opts?.execArgv) ? opts.execArgv.map(String) : [];
        const stdio = opts?.stdio !== undefined
          ? (typeof opts.stdio === "string" ? [opts.stdio, opts.stdio, opts.stdio, "ipc"] : Array.isArray(opts.stdio) ? (opts.stdio.includes("ipc") ? [...opts.stdio] : [...opts.stdio, "ipc"]) : opts.stdio)
          : opts?.silent ? ["pipe", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe", "ipc"];
        const spawnOpts: Record<string, unknown> = { ...(opts ?? {}), stdio };
        delete spawnOpts.execPath;
        delete spawnOpts.execArgv;
        delete spawnOpts.silent;
        if (spawnOpts.env && typeof spawnOpts.env === "object") {
          const cleanEnv = { ...(spawnOpts.env as Record<string, unknown>) };
          delete cleanEnv.ELECTRON_RUN_AS_NODE;
          spawnOpts.env = cleanEnv;
        }
        return origSpawn(cachedNode, [...execArgv, modStr, ...args], spawnOpts as childProcess.SpawnOptions);
      }
    }
    return origFork(modulePath, argsOrOpts as readonly string[], maybeOpts);
  }) as typeof childProcess.fork;
  try {
    (childProcess as { fork: typeof childProcess.fork }).fork = patchedFork;
  } catch { /* ignore */ }
}

const target = process.argv[2];
if (!target) {
  process.stderr.write("stdioWorker: missing target script path\n");
  process.exit(1);
}

const targetArgs = process.argv.slice(3);
process.argv = [process.execPath, target, ...targetArgs];

const virtualStdin = new PassThrough();
try {
  Object.defineProperty(process, "stdin", {
    value: virtualStdin,
    configurable: true,
    enumerable: true,
  });
} catch {
  // Jika properti tidak dapat dikonfigurasi, biarkan stdin apa adanya.
}

type StdinMsg = { t?: string; data?: string | Uint8Array | ArrayBuffer | ArrayBufferView | { type?: string; data?: number[] } };

function handleMsg(raw: unknown) {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as StdinMsg;
  if (msg.t === "stdin" && msg.data !== undefined) {
    let buf: Buffer;
    if (typeof msg.data === "string") {
      buf = Buffer.from(msg.data, "utf8");
    } else if (msg.data instanceof Uint8Array) {
      buf = Buffer.from(msg.data.buffer, msg.data.byteOffset, msg.data.byteLength);
    } else if (msg.data instanceof ArrayBuffer) {
      buf = Buffer.from(msg.data);
    } else if (ArrayBuffer.isView(msg.data)) {
      buf = Buffer.from(msg.data.buffer, msg.data.byteOffset, msg.data.byteLength);
    } else if (typeof msg.data === "object" && msg.data !== null && msg.data.type === "Buffer" && Array.isArray(msg.data.data)) {
      buf = Buffer.from(msg.data.data);
    } else {
      return;
    }
    virtualStdin.write(buf);
  } else if (msg.t === "eof") {
    virtualStdin.end();
    if (!parentPort && process.connected && typeof process.disconnect === "function") {
      process.disconnect();
    }
  }
}

const parentPort = (process as NodeJS.Process & {
  parentPort?: { on: (e: string, cb: (ev: { data: unknown }) => void) => void; start?: () => void };
}).parentPort;

if (parentPort) {
  parentPort.on("message", (ev) => handleMsg(ev?.data));
  parentPort.start?.();
} else if (typeof process.on === "function") {
  process.on("message", (m) => handleMsg(m));
}

async function runTarget() {
  const abs = path.resolve(target);
  if (/\.(mjs|mts)$/i.test(abs)) {
    await import(pathToFileURL(abs).href);
    return;
  }
  const req = Module.createRequire(abs);
  try {
    req(abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ERR_REQUIRE_ESM") {
      await import(pathToFileURL(abs).href);
      return;
    }
    throw e;
  }
}

runTarget().catch((e) => {
  process.stderr.write(`${e instanceof Error ? e.stack || e.message : String(e)}\n`);
  process.exit(1);
});
