// Kernel notebook lewat Jupyter Server lokal: server dijalankan sekali per project (token acak, hanya
// 127.0.0.1), kernel dibuat lewat REST, sel dijalankan lewat WebSocket (protokol pesan Jupyter v5).
// Output dikirim ke renderer sebagai event "jupyter-event".

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import WebSocket from "ws";
import { childEnv, findExecutable, isTrustedWorkspace, isWin, killTree, resolveRealPath, spawnable, type Ctx } from "./util";

interface Server {
  key: string;
  root: string;
  winIds: Set<number>;
  proc: ChildProcess;
  port: number;
  token: string;
  ready: Promise<void>;
  log: string;
  stopped?: boolean;
}

interface Kernel {
  id: string;
  winId: number;
  emit: Ctx["emit"];
  server: Server;
  ws: WebSocket;
  session: string;
  /** msg_id execute_request → id sel di renderer. */
  runs: Map<string, string>;
  name: string;
}

const servers = new Map<string, Server>();
const kernels = new Map<string, Kernel>();

function rootKey(root: string): string {
  const real = resolveRealPath(root);
  return isWin ? real.toLowerCase() : real;
}

function assertTrustedRoot(ctx: Ctx | undefined, root: string) {
  if (!ctx || !root || !isTrustedWorkspace(ctx, root)) {
    throw new Error("Workspace belum dipercaya: Jupyter Notebook diblokir di mode terbatas.");
  }
}

/** Cari `jupyter`: setelan pengguna, venv project (hanya workspace tepercaya), lalu PATH. */
export function findJupyter(root: string, configured?: string | null, ctx?: Ctx): string | null {
  if (configured && fs.existsSync(configured) && fs.statSync(configured).isFile()) return configured;
  if (!ctx || isTrustedWorkspace(ctx, root)) {
    const bin = isWin ? path.join("Scripts", "jupyter.exe") : path.join("bin", "jupyter");
    for (const v of [".venv", "venv", "env", ".env-py"]) {
      const p = path.join(root, v, bin);
      if (fs.existsSync(p)) return p;
    }
  }
  return findExecutable("jupyter");
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.unref();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => res(port));
    });
  });
}

/** Server yang sedang dinyalakan per root: panggilan bersamaan (daftar kernel + mulai kernel) memakai satu proses. */
const starting = new Map<string, Promise<Server>>();
const winEpoch = new Map<number, number>();

async function startServer(root: string, configured?: string | null, ctx?: Ctx): Promise<Server> {
  const key = rootKey(root);
  const winId = ctx?.windowId ?? 0;
  const cur = servers.get(key);
  if (cur && cur.proc.exitCode === null && !cur.stopped) {
    cur.winIds.add(winId);
    await cur.ready;
    return cur;
  }
  const pending = starting.get(key);
  if (pending) {
    const s = await pending;
    s.winIds.add(winId);
    return s;
  }
  const p = launchServer(root, key, configured, ctx).finally(() => starting.delete(key));
  starting.set(key, p);
  return p;
}

async function launchServer(root: string, key: string, configured?: string | null, ctx?: Ctx): Promise<Server> {
  assertTrustedRoot(ctx, root);
  const exe = findJupyter(root, configured, ctx);
  if (!exe) throw new Error("JUPYTER_MISSING");
  const winId = ctx?.windowId ?? 0;
  const epoch = winEpoch.get(winId) ?? 0;
  const port = await freePort();
  if ((winEpoch.get(winId) ?? 0) !== epoch) {
    throw new Error("Jupyter Server dihentikan.");
  }
  const token = randomBytes(24).toString("hex");
  const realRoot = resolveRealPath(root);
  // Windows: jupyter bisa berupa shim .cmd (conda/pipx) yang tidak bisa di-spawn langsung.
  // Token dikirim lewat env `JUPYTER_TOKEN` agar tidak terlihat di daftar argumen proses OS.
  const sp = spawnable(exe, ["server", "--no-browser", `--port=${port}`, "--ip=127.0.0.1", `--ServerApp.root_dir=${realRoot}`, "--ServerApp.port_retries=0"]);
  const proc = spawn(sp.cmd, sp.args, { cwd: realRoot, env: childEnv({ JUPYTER_TOKEN: token }), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
  const s: Server = { key, root: realRoot, winIds: new Set([winId]), proc, port, token, log: "", ready: Promise.resolve() };
  const onData = (d: Buffer) => (s.log = (s.log + d.toString()).slice(-8000));
  proc.stdout?.on("data", onData);
  proc.stderr?.on("data", onData);
  // Gagal dijalankan (EACCES/ENOENT): tanpa listener ini event "error" menjatuhkan main process.
  let spawnErr: Error | null = null;
  proc.on("error", (e) => (spawnErr = e));
  s.ready = new Promise<void>((res, rej) => {
    const t0 = Date.now();
    const poll = async () => {
      if (s.stopped) return rej(new Error("Jupyter Server dihentikan."));
      if (spawnErr) return rej(new Error(`Jupyter tidak bisa dijalankan: ${spawnErr.message}`));
      if (proc.exitCode !== null) return rej(new Error(`Jupyter Server berhenti: ${s.log.trim().split("\n").slice(-4).join("\n")}`));
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/status`, {
          headers: { Authorization: `token ${token}` },
          signal: AbortSignal.timeout(3_000),
        });
        if (r.ok) return res();
      } catch {
        /* belum siap */
      }
      if (s.stopped) return rej(new Error("Jupyter Server dihentikan."));
      if (Date.now() - t0 > 60_000) return rej(new Error("Jupyter Server tidak siap dalam 60 detik."));
      setTimeout(poll, 300);
    };
    void poll();
  });
  proc.on("exit", () => {
    for (const [id, k] of kernels) if (k.server === s) kernels.delete(id);
    if (servers.get(key) === s) servers.delete(key);
  });
  servers.set(key, s);
  try {
    await s.ready;
  } catch (e) {
    // Server yang tidak pernah siap jangan dipakai ulang (dan jangan dibiarkan hidup).
    if (servers.get(key) === s) servers.delete(key);
    if (proc.exitCode === null && !spawnErr) killTree(proc);
    throw e;
  }
  return s;
}

async function api<T>(s: Server, method: string, p: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${s.port}${p}`, {
    method,
    headers: { Authorization: `token ${s.token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`Jupyter ${method} ${p}: ${r.status} ${await r.text().catch(() => "")}`.slice(0, 400));
  const t = await r.text();
  return (t ? JSON.parse(t) : null) as T;
}

export async function kernelSpecs(root: string, configured?: string | null, ctx?: Ctx): Promise<{ default: string; specs: { name: string; display: string; language: string }[] }> {
  assertTrustedRoot(ctx, root);
  const s = await startServer(root, configured, ctx);
  const r = await api<{ default: string; kernelspecs: Record<string, { name: string; spec: { display_name: string; language: string } }> }>(s, "GET", "/api/kernelspecs");
  return { default: r.default, specs: Object.values(r.kernelspecs).map((k) => ({ name: k.name, display: k.spec.display_name, language: k.spec.language })) };
}

function msg(session: string, type: string, content: unknown, channel = "shell") {
  return { header: { msg_id: randomUUID(), username: "alexel", session, msg_type: type, version: "5.3", date: new Date().toISOString() }, parent_header: {}, metadata: {}, content, buffers: [], channel };
}

/** Buat kernel; kembalikan id. Output sel dikirim lewat event. */
export async function startKernel(ctx: Ctx, root: string, name: string | null, configured?: string | null): Promise<{ id: string; name: string }> {
  assertTrustedRoot(ctx, root);
  const s = await startServer(root, configured, ctx);
  const k = await api<{ id: string; name: string }>(s, "POST", "/api/kernels", name ? { name } : {});
  if (s.stopped || servers.get(s.key) !== s) {
    await api(s, "DELETE", `/api/kernels/${k.id}`).catch(() => {});
    throw new Error("Jupyter Server sudah dihentikan.");
  }
  const session = randomUUID();
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/kernels/${k.id}/channels?session_id=${session}`, { headers: { Authorization: `token ${s.token}` } });
  const kernel: Kernel = { id: k.id, winId: ctx.windowId ?? 0, emit: ctx.emit, server: s, ws, session, runs: new Map(), name: k.name };
  kernels.set(k.id, kernel);
  let opened = false;
  ws.on("message", (raw) => {
    let m: { header: { msg_type: string }; parent_header: { msg_id?: string }; content: Record<string, unknown>; channel?: string };
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const type = m.header?.msg_type;
    if (type === "status") ctx.emit("jupyter-event", { kernel: k.id, type: "status", state: m.content.execution_state });
    const cell = m.parent_header?.msg_id ? kernel.runs.get(m.parent_header.msg_id) : undefined;
    if (!cell) return;
    if (type === "stream" || type === "display_data" || type === "execute_result" || type === "error" || type === "update_display_data") {
      const out = type === "stream" ? { output_type: "stream", name: m.content.name, text: m.content.text } : type === "error" ? { output_type: "error", ename: m.content.ename, evalue: m.content.evalue, traceback: m.content.traceback } : { output_type: type === "update_display_data" ? "display_data" : type, data: m.content.data, metadata: m.content.metadata ?? {}, ...(type === "execute_result" ? { execution_count: m.content.execution_count } : {}) };
      ctx.emit("jupyter-event", { kernel: k.id, cell, type: "output", output: out });
    } else if (type === "clear_output") ctx.emit("jupyter-event", { kernel: k.id, cell, type: "clear" });
    else if (type === "execute_input") ctx.emit("jupyter-event", { kernel: k.id, cell, type: "count", count: m.content.execution_count });
    else if (type === "execute_reply") {
      ctx.emit("jupyter-event", { kernel: k.id, cell, type: "done", status: m.content.status, count: m.content.execution_count });
      kernel.runs.delete(m.parent_header.msg_id!);
    }
  });
  ws.on("close", () => {
    if (kernels.get(k.id) === kernel) kernels.delete(k.id);
    for (const cell of kernel.runs.values()) ctx.emit("jupyter-event", { kernel: k.id, cell, type: "done", status: "error" });
    kernel.runs.clear();
    if (opened) ctx.emit("jupyter-event", { kernel: k.id, type: "status", state: "dead" });
  });
  // Galat sesudah tersambung juga harus punya listener (tanpa itu "error" WebSocket menjatuhkan main process).
  ws.on("error", () => {});
  try {
    await new Promise<void>((res, rej) => {
      const timer = setTimeout(() => rej(new Error("Waktu koneksi WebSocket kernel Jupyter habis.")), 15_000);
      ws.once("open", () => {
        opened = true;
        clearTimeout(timer);
        res();
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        rej(err);
      });
      ws.once("close", () => {
        clearTimeout(timer);
        rej(new Error("WebSocket kernel Jupyter tertutup sebelum siap."));
      });
    });
  } catch (e) {
    kernels.delete(k.id);
    try {
      ws.terminate();
    } catch {
      /* abaikan */
    }
    await api(s, "DELETE", `/api/kernels/${k.id}`).catch(() => {});
    throw e;
  }
  return { id: k.id, name: k.name };
}

function kernel(id: string, ctx?: Ctx, winId?: number): Kernel {
  const k = kernels.get(id);
  if (!k || k.ws.readyState !== WebSocket.OPEN) throw new Error("Kernel tidak berjalan.");
  const checkWinId = winId !== undefined && winId > 0 ? winId : ctx?.windowId;
  if (checkWinId !== undefined && k.winId !== checkWinId) {
    throw new Error("Kernel tidak ditemukan di jendela ini.");
  }
  if (ctx) {
    assertTrustedRoot(ctx, k.server.root);
  }
  return k;
}

export function execute(id: string, cell: string, code: string, ctx?: Ctx, winId?: number) {
  const k = kernel(id, ctx, winId);
  const m = msg(k.session, "execute_request", { code, silent: false, store_history: true, user_expressions: {}, allow_stdin: false, stop_on_error: true });
  k.runs.set(m.header.msg_id, cell);
  k.ws.send(JSON.stringify(m));
}

export async function interrupt(id: string, ctx?: Ctx, winId?: number) {
  const k = kernel(id, ctx, winId);
  await api(k.server, "POST", `/api/kernels/${id}/interrupt`);
}

export async function restart(id: string, ctx?: Ctx, winId?: number) {
  const k = kernel(id, ctx, winId);
  await api(k.server, "POST", `/api/kernels/${id}/restart`);
  const emit = ctx?.emit ?? k.emit;
  for (const cell of k.runs.values()) {
    emit("jupyter-event", { kernel: k.id, cell, type: "done", status: "aborted" });
  }
  k.runs.clear();
}

export async function shutdownKernel(id: string, ctx?: Ctx, winId?: number) {
  const k = kernels.get(id);
  if (!k) return;
  const checkWinId = winId !== undefined && winId > 0 ? winId : ctx?.windowId;
  if (checkWinId !== undefined && k.winId !== checkWinId) {
    throw new Error("Kernel tidak ditemukan di jendela ini.");
  }
  if (ctx) {
    assertTrustedRoot(ctx, k.server.root);
  }
  kernels.delete(id);
  try {
    k.ws.close();
    await api(k.server, "DELETE", `/api/kernels/${id}`);
  } catch {
    /* server sudah mati */
  }
}

/** Hentikan semua kernel & server Jupyter milik satu jendela (dipakai saat reload / tutup jendela). */
export function stopWindowJupyter(winId: number) {
  winEpoch.set(winId, (winEpoch.get(winId) ?? 0) + 1);
  const touchedServers = new Set<Server>();
  for (const [id, k] of [...kernels.entries()]) {
    if (k.winId !== winId) continue;
    kernels.delete(id);
    touchedServers.add(k.server);
    try {
      k.ws.close();
    } catch {
      /* abaikan */
    }
    void api(k.server, "DELETE", `/api/kernels/${id}`).catch(() => {});
  }
  for (const s of [...servers.values()]) {
    if (s.winIds.delete(winId)) touchedServers.add(s);
  }
  for (const s of touchedServers) {
    const stillUsed = s.winIds.size > 0 || [...kernels.values()].some((k) => k.server === s);
    if (!stillUsed) {
      s.stopped = true;
      if (servers.get(s.key) === s) servers.delete(s.key);
      if (s.proc.exitCode === null) killTree(s.proc);
    }
  }
}

export function stopAllJupyter() {
  for (const k of winEpoch.keys()) winEpoch.set(k, (winEpoch.get(k) ?? 0) + 1);
  winEpoch.set(0, (winEpoch.get(0) ?? 0) + 1);
  for (const k of kernels.values()) k.ws.close();
  kernels.clear();
  for (const s of servers.values()) {
    s.stopped = true;
    if (s.proc.exitCode === null) killTree(s.proc);
  }
  servers.clear();
}

export const _test = { servers, kernels };
