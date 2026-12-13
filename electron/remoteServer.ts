// True Remote Server Architecture (SSH / WSL / Devcontainer v4):
// Deploys & multiplexes a lightweight Node.js remote daemon over SSH, `wsl.exe`, or `docker exec`
// so remote LSP, DAP, Extension Host, file watcher, and AI agents run natively on the target host.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { parseTarget } from "./remote";
import { REMOTE_DAEMON_SCRIPT } from "./remoteDaemonSource";
import { childEnv, findExecutable, killTree, type Ctx } from "./util";

export type RemoteTransportTarget =
  | { kind: "ssh"; target: string; remoteNode?: string; root?: string }
  | { kind: "wsl"; distro: string; remoteNode?: string; root?: string }
  | { kind: "docker"; containerId: string; remoteNode?: string; root?: string }
  | { kind: "local"; cwd?: string; root?: string };

export type RemoteChannelKind = "lsp" | "dap" | "exthost" | "agent";

export interface RemoteDaemonInfo {
  version: string;
  pid: number;
  platform: string;
  arch: string;
  nodeVersion: string;
  hostname: string;
  home: string;
  cwd: string;
  capabilities: string[];
}

export interface RemoteSessionSummary {
  sessionId: string;
  target: RemoteTransportTarget;
  info: RemoteDaemonInfo;
  connectedAt: number;
}

const DISTRO_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CONTAINER_RE = /^(?!-)[\w.-]{1,128}$/;
const NODE_BIN_RE = /^(?!-)[A-Za-z0-9_./:-]{1,128}$/;

/** Build a safe, injection-free spawn specification to bootstrap the remote daemon over stdio. */
export function buildRemoteDaemonTransport(target: RemoteTransportTarget): { cmd: string; args: string[]; cwd?: string } {
  const b64 = Buffer.from(REMOTE_DAEMON_SCRIPT, "utf8").toString("base64");
  const bootstrapCode = `eval(Buffer.from("${b64}","base64").toString("utf8"))`;

  if (target.kind === "local") {
    let cmd = process.execPath;
    if (process.versions.electron) {
      const node = findExecutable("node");
      if (!node) throw new Error("Node.js tidak ditemukan di PATH untuk menjalankan remote daemon lokal.");
      cmd = node;
    }
    return {
      cmd,
      args: ["-e", bootstrapCode],
      cwd: target.cwd,
    };
  }

  const nodeBin = target.remoteNode?.trim() || "node";
  if (!NODE_BIN_RE.test(nodeBin)) {
    throw new Error("Invalid remote Node binary path.");
  }

  if (target.kind === "ssh") {
    const parsed = parseTarget(target.target);
    if (!parsed) throw new Error(`Invalid SSH target: ${target.target}`);
    const ssh = findExecutable("ssh") ?? "ssh";
    const args = [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
    ];
    if (parsed.port) args.push("-p", parsed.port);
    // Pass base64 bootstrap safely inside single-quoted POSIX arg without shell expansion.
    const remoteCmd = `${nodeBin} -e 'eval(Buffer.from("${b64}","base64").toString("utf8"))'`;
    args.push("--", parsed.host, remoteCmd);
    return { cmd: ssh, args };
  }

  if (target.kind === "wsl") {
    const distro = target.distro.trim();
    if (!DISTRO_RE.test(distro)) throw new Error(`Invalid WSL distro name: ${target.distro}`);
    return {
      cmd: "wsl.exe",
      args: ["-d", distro, "--", nodeBin, "-e", bootstrapCode],
    };
  }

  if (target.kind === "docker") {
    const cid = target.containerId.trim();
    if (!CONTAINER_RE.test(cid)) throw new Error(`Invalid container ID: ${target.containerId}`);
    const docker = findExecutable("docker") ?? "docker";
    return {
      cmd: docker,
      args: ["exec", "-i", cid, nodeBin, "-e", bootstrapCode],
    };
  }

  throw new Error("Unsupported remote transport target.");
}

interface PendingRpc {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

interface RemoteSession {
  id: string;
  windowId: number;
  target: RemoteTransportTarget;
  child: ChildProcess;
  info: RemoteDaemonInfo;
  connectedAt: number;
  seq: number;
  pending: Map<number, PendingRpc>;
  listeners: Set<(method: string, params: Record<string, unknown>) => void>;
}

const sessions = new Map<string, RemoteSession>();

function sendRpc<T>(session: RemoteSession, method: string, params?: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
  if (!session.child.stdin || session.child.stdin.destroyed) {
    return Promise.reject(new Error("Remote daemon connection is closed."));
  }
  const id = ++session.seq;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pending.delete(id);
      reject(new Error(`Remote daemon RPC timeout (${method}).`));
    }, timeoutMs);
    session.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    session.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) + "\n");
  });
}

/** Connect to a remote host/WSL/Devcontainer by launching the multiplexed remote agent daemon over stdio. */
export async function connectRemoteServer(
  ctx: Ctx,
  target: RemoteTransportTarget,
  opts?: { timeoutMs?: number; root?: string }
): Promise<RemoteSessionSummary> {
  const spec = buildRemoteDaemonTransport(target);
  const scopeRoot = opts?.root ?? target.root ?? (target.kind === "local" ? target.cwd : undefined);
  const child = spawn(spec.cmd, spec.args, {
    cwd: spec.cwd,
    env: childEnv(scopeRoot && target.kind === "local" ? { ALEXEL_REMOTE_ROOT: scopeRoot } : {}),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdin?.on("error", () => {});

  const sessionId = `rs-${randomUUID().slice(0, 10)}`;
  const session: RemoteSession = {
    id: sessionId,
    windowId: ctx.windowId ?? 0,
    target,
    child,
    info: {
      version: "4.0.0",
      pid: child.pid ?? 0,
      platform: "unknown",
      arch: "unknown",
      nodeVersion: "",
      hostname: "",
      home: "",
      cwd: "",
      capabilities: [],
    },
    connectedAt: Date.now(),
    seq: 0,
    pending: new Map(),
    listeners: new Set(),
  };

  let stderrBuf = "";
  let lineBuf = "";
  let readyResolve!: () => void;
  let readyReject!: (e: Error) => void;
  const readyPromise = new Promise<void>((res, rej) => {
    readyResolve = res;
    readyReject = rej;
  });

  const failSession = (reason: string) => {
    sessions.delete(sessionId);
    const err = new Error(reason);
    readyReject(err);
    for (const p of session.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    session.pending.clear();
    ctx.emit("remote-server-event", { sessionId, method: "daemon.disconnected", params: { reason } });
  };

  child.stderr?.on("data", (d: Buffer) => {
    if (stderrBuf.length < 4000) stderrBuf += d.toString("utf8");
  });

  child.stdout?.on("data", (chunk: Buffer) => {
    lineBuf += chunk.toString("utf8");
    let nl: number;
    while ((nl = lineBuf.indexOf("\n")) >= 0) {
      const raw = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (!raw) continue;
      let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(raw) as typeof msg;
      } catch {
        continue;
      }
      if (typeof msg.id === "number") {
        const p = session.pending.get(msg.id);
        if (p) {
          session.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || "Remote daemon error"));
          else p.resolve(msg.result);
        }
      } else if (typeof msg.method === "string") {
        const params = msg.params ?? {};
        if (msg.method === "daemon.ready") readyResolve();
        for (const fn of session.listeners) fn(msg.method, params);
        ctx.emit("remote-server-event", { sessionId, method: msg.method, params });
      }
    }
  });

  child.on("error", (err) => failSession(`Remote daemon spawn error: ${err.message}`));
  child.on("close", (code) => failSession(`Remote daemon exited (code ${code ?? "null"})${stderrBuf ? `: ${stderrBuf.trim().slice(0, 200)}` : ""}`));

  sessions.set(sessionId, session);

  const timeoutMs = opts?.timeoutMs ?? 20_000;
  let readyTimer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      readyPromise,
      new Promise<never>((_, rej) => {
        readyTimer = setTimeout(() => rej(new Error("Remote daemon handshake timeout.")), timeoutMs);
      }),
    ]);
    clearTimeout(readyTimer);
    if (scopeRoot) {
      await sendRpc(session, "sys.setRoot", { root: scopeRoot }, 10_000);
    }
    session.info = await sendRpc<RemoteDaemonInfo>(session, "sys.info", {}, 10_000);
    return {
      sessionId,
      target: session.target,
      info: session.info,
      connectedAt: session.connectedAt,
    };
  } catch (e) {
    clearTimeout(readyTimer);
    disconnectRemoteServer(sessionId);
    throw e;
  }
}

function getOwnedSession(sessionId: string, winId?: number): RemoteSession {
  const s = sessions.get(sessionId);
  if (!s) throw new Error(`Remote session '${sessionId}' not found.`);
  if (winId !== undefined && s.windowId !== winId) {
    throw new Error("Permission denied: cross-window remote session access.");
  }
  return s;
}

export function listRemoteServers(winId?: number): RemoteSessionSummary[] {
  const out: RemoteSessionSummary[] = [];
  for (const s of sessions.values()) {
    if (winId !== undefined && s.windowId !== winId) continue;
    out.push({
      sessionId: s.id,
      target: s.target,
      info: s.info,
      connectedAt: s.connectedAt,
    });
  }
  return out;
}

export function onRemoteServerNotification(
  sessionId: string,
  cb: (method: string, params: Record<string, unknown>) => void,
  winId?: number
): () => void {
  const s = sessions.get(sessionId);
  if (!s || (winId !== undefined && s.windowId !== winId)) return () => {};
  s.listeners.add(cb);
  return () => s.listeners.delete(cb);
}

export async function remoteDaemonCall<T = unknown>(
  sessionId: string,
  method: string,
  params?: Record<string, unknown>,
  timeoutMs = 30_000,
  winId?: number
): Promise<T> {
  const s = getOwnedSession(sessionId, winId);
  return sendRpc<T>(s, method, params, timeoutMs);
}

/** Spawn a multiplexed remote LSP, DAP, Extension Host, or AI Agent channel inside the target host/container. */
export async function remoteSpawnChannel(
  sessionId: string,
  opts: { kind: RemoteChannelKind; command: string; args?: string[]; cwd?: string; env?: Record<string, string> },
  winId?: number
): Promise<{ channelId: string; kind: RemoteChannelKind; pid: number | null }> {
  return remoteDaemonCall(sessionId, "proc.spawn", opts as unknown as Record<string, unknown>, 30_000, winId);
}

export async function remoteChannelWrite(sessionId: string, channelId: string, data: string, winId?: number): Promise<{ ok: boolean }> {
  return remoteDaemonCall(sessionId, "proc.write", { channelId, data }, 30_000, winId);
}

export async function remoteChannelKill(sessionId: string, channelId: string, winId?: number): Promise<{ ok: boolean }> {
  return remoteDaemonCall(sessionId, "proc.kill", { channelId }, 30_000, winId);
}

export async function remoteWatchStart(sessionId: string, dir: string, winId?: number): Promise<{ watchId: string; root: string; backend: string }> {
  return remoteDaemonCall(sessionId, "watch.start", { dir }, 30_000, winId);
}

export async function remoteWatchStop(sessionId: string, watchId: string, winId?: number): Promise<{ ok: boolean }> {
  return remoteDaemonCall(sessionId, "watch.stop", { watchId }, 30_000, winId);
}

export function disconnectRemoteServer(sessionId: string, winId?: number): boolean {
  const s = sessions.get(sessionId);
  if (!s) return false;
  if (winId !== undefined && s.windowId !== winId) return false;
  sessions.delete(sessionId);
  try {
    s.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id: ++s.seq, method: "sys.shutdown" }) + "\n");
    s.child.stdin?.end();
  } catch {
    /* ignore */
  }
  killTree(s.child);
  for (const p of s.pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error("Remote daemon disconnected."));
  }
  s.pending.clear();
  return true;
}

export function stopWindowRemoteServers(winId: number): void {
  for (const [id, s] of [...sessions.entries()]) {
    if (s.windowId === winId) disconnectRemoteServer(id);
  }
}

export function stopAllRemoteServers(): void {
  for (const id of [...sessions.keys()]) disconnectRemoteServer(id);
}
