// Self-contained zero-dependency Node.js Remote Agent Daemon source (v4).
// Deployed over SSH, `wsl.exe`, or `docker exec` and communicates via multiplexed NDJSON JSON-RPC 2.0
// over stdio to serve remote FS, file watching, LSP, DAP, Extension Host, and AI Agent channels.

export const REMOTE_DAEMON_VERSION = "4.0.0";

export const REMOTE_DAEMON_SCRIPT = String.raw`
"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const readline = require("node:readline");

const channels = new Map();
const watchers = new Map();
let seq = 0;

function send(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + "\n");
  } catch {}
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function respondError(id, message, code = -32000) {
  send({ jsonrpc: "2.0", id, error: { code, message: String(message) } });
}

function loadParcelWatcher() {
  try {
    return require("@parcel/watcher");
  } catch {
    return null;
  }
}

async function startWatch(dir) {
  const root = path.resolve(dir);
  const watchId = "w-" + (++seq);
  const parcel = loadParcelWatcher();
  if (parcel && typeof parcel.subscribe === "function") {
    const sub = await parcel.subscribe(
      root,
      (err, events) => {
        if (err || !Array.isArray(events)) return;
        const paths = events.map((e) => e.path).filter(Boolean).slice(0, 500);
        if (paths.length) notify("watch.event", { watchId, root, paths, backend: "parcel" });
      },
      { ignore: ["**/node_modules/**", "**/.git/objects/**", "**/dist/**"] }
    );
    watchers.set(watchId, { close: () => sub.unsubscribe().catch(() => {}) });
    return { watchId, root, backend: "parcel" };
  }

  let pending = new Set();
  let timer = null;
  const flush = () => {
    timer = null;
    const paths = Array.from(pending).slice(0, 500);
    pending.clear();
    if (paths.length) notify("watch.event", { watchId, root, paths, backend: "fs.watch" });
  };
  let watcher;
  try {
    watcher = fs.watch(root, { recursive: true }, (_ev, filename) => {
      if (!filename) return;
      const full = path.join(root, String(filename));
      if (full.includes("node_modules") || full.includes(".git")) return;
      pending.add(full);
      if (!timer) timer = setTimeout(flush, 120);
    });
  } catch {
    watcher = fs.watch(root, (_ev, filename) => {
      if (!filename) return;
      pending.add(path.join(root, String(filename)));
      if (!timer) timer = setTimeout(flush, 120);
    });
  }
  watchers.set(watchId, {
    close: () => {
      if (timer) clearTimeout(timer);
      try { watcher.close(); } catch {}
    },
  });
  return { watchId, root, backend: "fs.watch" };
}

function spawnChannel(params) {
  const kind = String(params.kind || "agent");
  const command = String(params.command || "");
  if (!command) throw new Error("Missing command for remote channel.");
  const args = Array.isArray(params.args) ? params.args.map(String) : [];
  const cwd = params.cwd && fs.existsSync(String(params.cwd)) ? String(params.cwd) : process.cwd();
  const extraEnv = params.env && typeof params.env === "object" ? params.env : {};
  const channelId = kind + "-" + (++seq);

  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });

  channels.set(channelId, { child, kind });

  child.stdout?.on("data", (buf) => {
    notify("proc.stdout", { channelId, kind, data: buf.toString("utf8") });
  });
  child.stderr?.on("data", (buf) => {
    notify("proc.stderr", { channelId, kind, data: buf.toString("utf8") });
  });
  child.on("error", (err) => {
    notify("proc.error", { channelId, kind, message: err.message });
  });
  child.on("close", (code, signal) => {
    channels.delete(channelId);
    notify("proc.exit", { channelId, kind, code, signal });
  });

  return { channelId, kind, pid: child.pid || null };
}

async function execCommand(params) {
  const command = String(params.command || "");
  if (!command) throw new Error("Missing command.");
  const args = Array.isArray(params.args) ? params.args.map(String) : [];
  const cwd = params.cwd && fs.existsSync(String(params.cwd)) ? String(params.cwd) : process.cwd();
  const timeoutMs = Math.min(120000, Math.max(1000, Number(params.timeoutMs) || 30000));
  return await new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
    }, timeoutMs);
    child.stdout?.on("data", (d) => { if (stdout.length < 512000) stdout += d.toString("utf8"); });
    child.stderr?.on("data", (d) => { if (stderr.length < 512000) stderr += d.toString("utf8"); });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr: stderr + e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

async function handle(method, params) {
  const p = params || {};
  switch (method) {
    case "sys.info":
      return {
        version: "4.0.0",
        pid: process.pid,
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        hostname: os.hostname(),
        home: os.homedir(),
        cwd: process.cwd(),
        capabilities: ["fs", "watch", "lsp", "dap", "exthost", "agent", "exec"],
      };
    case "fs.list": {
      const dir = path.resolve(String(p.dir || "."));
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      return entries.map((e) => ({ name: e.name, dir: e.isDirectory() }));
    }
    case "fs.read": {
      const file = path.resolve(String(p.path || ""));
      const content = await fsp.readFile(file, "utf8");
      const st = await fsp.stat(file);
      return { content, mtimeMs: st.mtimeMs, size: st.size };
    }
    case "fs.write": {
      const file = path.resolve(String(p.path || ""));
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, String(p.content ?? ""), "utf8");
      const st = await fsp.stat(file);
      return { mtimeMs: st.mtimeMs, size: st.size };
    }
    case "fs.mkdir": {
      await fsp.mkdir(path.resolve(String(p.path || "")), { recursive: true });
      return { ok: true };
    }
    case "fs.rm": {
      await fsp.rm(path.resolve(String(p.path || "")), { recursive: true, force: true });
      return { ok: true };
    }
    case "watch.start":
      return startWatch(String(p.dir || "."));
    case "watch.stop": {
      const w = watchers.get(String(p.watchId || ""));
      if (w) {
        watchers.delete(String(p.watchId || ""));
        w.close();
        return { ok: true };
      }
      return { ok: false };
    }
    case "proc.spawn":
      return spawnChannel(p);
    case "proc.write": {
      const ch = channels.get(String(p.channelId || ""));
      if (!ch || !ch.child.stdin || ch.child.stdin.destroyed) return { ok: false };
      ch.child.stdin.write(String(p.data ?? ""));
      return { ok: true };
    }
    case "proc.eof": {
      const ch = channels.get(String(p.channelId || ""));
      if (!ch || !ch.child.stdin) return { ok: false };
      ch.child.stdin.end();
      return { ok: true };
    }
    case "proc.kill": {
      const ch = channels.get(String(p.channelId || ""));
      if (!ch) return { ok: false };
      try { ch.child.kill(); } catch {}
      channels.delete(String(p.channelId || ""));
      return { ok: true };
    }
    case "exec.run":
      return execCommand(p);
    case "sys.shutdown":
      cleanup();
      setTimeout(() => process.exit(0), 10);
      return { ok: true };
    default:
      throw new Error("Unknown remote daemon method: " + method);
  }
}

function cleanup() {
  for (const w of watchers.values()) w.close();
  watchers.clear();
  for (const ch of channels.values()) {
    try { ch.child.kill(); } catch {}
  }
  channels.clear();
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!msg || typeof msg.method !== "string") return;
  const id = msg.id;
  Promise.resolve(handle(msg.method, msg.params))
    .then((res) => { if (id !== undefined) respond(id, res); })
    .catch((err) => { if (id !== undefined) respondError(id, err && err.message ? err.message : String(err)); });
});
rl.on("close", () => {
  cleanup();
  process.exit(0);
});
process.on("SIGTERM", () => { cleanup(); process.exit(0); });
process.on("SIGINT", () => { cleanup(); process.exit(0); });

notify("daemon.ready", { version: "4.0.0", pid: process.pid });
`;
