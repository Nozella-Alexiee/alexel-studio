// Remote SSH lite lewat OpenSSH sistem (`ssh`): memakai ~/.ssh/config, agent, kunci, known_hosts,
// dan ProxyJump milik pengguna. Operasi berkas = perintah shell POSIX di server lewat satu koneksi
// master (ControlMaster) yang dipakai ulang. Berkas dibuka sebagai salinan lokal di userData/remote
// dan diunggah kembali saat disimpan, dengan pemeriksaan konflik mtime, preservasi mode POSIX,
// dukungan host IPv6 ber-kurung siku, serta SSH Port Forwarding (-L).

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { findExecutable, isAppPackaged, isWin, isWithin, killTree, psQuote, runCapture, type Ctx } from "./util";

export interface RemoteHost {
  /** Alias di ~/.ssh/config atau `user@host[:port]` / `user@[ipv6]:port`. */
  target: string;
  hostname?: string;
  user?: string;
  port?: number;
  source: "config" | "saved";
}

export interface RemoteEntry {
  name: string;
  dir: boolean;
}

export interface RemoteForward {
  id: string;
  hostId: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  mode: "control" | "process";
  createdAt: number;
}

export class RemoteConflictError extends Error {
  readonly code = "REMOTE_CONFLICT";
  constructor(
    public readonly target: string,
    public readonly remote: string,
    public readonly expectedMtime: number,
    public readonly actualMtime: number
  ) {
    super(`REMOTE_CONFLICT: Berkas remote berubah sejak terakhir dibaca (mtime ${expectedMtime} -> ${actualMtime}). Simpan paksa untuk menimpa.`);
  }
}

const MAX_FILE = 20 * 1024 * 1024;
/** Hanya untuk uji otomatis (mode dev/test): config ssh terpisah supaya ~/.ssh milik pengguna tidak disentuh. */
const testConfig = () => (!isAppPackaged() ? process.env.ALEXEL_SSH_CONFIG || null : null);

/** Host dari ~/.ssh/config (tanpa pola wildcard). */
export function parseSshConfig(text: string): RemoteHost[] {
  const out: RemoteHost[] = [];
  let cur: RemoteHost[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^(\w+)\s*=?\s*(.+)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^"|"$/g, "");
    if (key === "host") {
      cur = val.split(/\s+/).filter((h) => !/[*?!]/.test(h)).map((h) => ({ target: h, source: "config" as const }));
      out.push(...cur);
    } else if (key === "match") cur = [];
    else if (key === "hostname") cur.forEach((h) => (h.hostname = val));
    else if (key === "user") cur.forEach((h) => (h.user = val));
    else if (key === "port") cur.forEach((h) => (h.port = Number(val) || undefined));
  }
  return out;
}

const savedFile = (ctx: Ctx) => path.join(ctx.userData, "remote-hosts.json");

export function listHosts(ctx: Ctx): RemoteHost[] {
  let config: RemoteHost[] = [];
  try {
    config = parseSshConfig(fs.readFileSync(testConfig() ?? path.join(os.homedir(), ".ssh", "config"), "utf8"));
  } catch {
    /* tidak ada config */
  }
  let saved: string[] = [];
  try {
    saved = JSON.parse(fs.readFileSync(savedFile(ctx), "utf8"));
  } catch {
    /* kosong */
  }
  return [...config, ...saved.filter((t) => validTarget(t) && !config.some((c) => c.target === t)).map((t) => ({ target: t, source: "saved" as const }))];
}

export function saveHost(ctx: Ctx, target: string, remove = false) {
  if (!validTarget(target)) throw new Error("Format: user@host, user@host:port, [::1]:port, atau alias dari ~/.ssh/config.");
  let saved: string[] = [];
  try {
    saved = JSON.parse(fs.readFileSync(savedFile(ctx), "utf8"));
  } catch {
    /* kosong */
  }
  saved = remove ? saved.filter((t) => t !== target) : [...new Set([...saved, target])];
  fs.mkdirSync(ctx.userData, { recursive: true });
  fs.writeFileSync(savedFile(ctx), JSON.stringify(saved));
}

function validPortStr(p: string | undefined): boolean {
  if (!p) return true;
  if (!/^\d{1,5}$/.test(p)) return false;
  const n = Number(p);
  return n >= 1 && n <= 65535;
}

/**
 * Urai target SSH: `alias`, `user@host`, `user@host:2222`, `[::1]`, `[2001:db8::1]:22`, `user@[::1]:2222`.
 * Mengembalikan host siap-CLI untuk OpenSSH (`user@2001:db8::1`) dan port terpisah.
 */
export function parseTarget(t: string): { host: string; port: string | null } | null {
  if (typeof t !== "string" || !t || t.length >= 200 || t.startsWith("-")) return null;
  const ipv6 = /^((?:[\w.+-]+@)?)\[([0-9a-fA-F:]+(?:%[\w.-]+)?)\](?::(\d{1,5}))?$/.exec(t);
  if (ipv6) {
    const [, userPart, addr, port] = ipv6;
    if (!addr.includes(":") || !validPortStr(port)) return null;
    return { host: `${userPart}${addr}`, port: port ?? null };
  }
  const std = /^(?!\.+(?::|$))([\w.@%+-]+?)(?::(\d{1,5}))?$/.exec(t);
  if (!std) return null;
  const [, host, port] = std;
  if (!validPortStr(port)) return null;
  return { host, port: port ?? null };
}

/** Tidak boleh diawali "-" (dianggap opsi ssh) dan hanya karakter host/alias/IPv6 yang aman.
 *  "." / ".." ditolak karena target juga jadi nama folder salinan lokal (mirrorPath). */
export const validTarget = (t: string) => parseTarget(t) !== null;

/** Kutip tunggal untuk shell POSIX di server. */
export const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function controlDir(): string | null {
  if (isWin) return null; // OpenSSH Windows tidak mendukung ControlMaster.
  // Path socket unix dibatasi ~104 karakter: pakai /tmp, folder pribadi 0700.
  const dir = path.join("/tmp", `alexel-ssh-${process.getuid?.() ?? "u"}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

/** Opsi koneksi bersama: tanpa prompt (BatchMode) dan koneksi master yang dipakai ulang. */
export function sshOptions(target: string, opts?: { controlMaster?: boolean }): string[] {
  const parsed = parseTarget(target);
  const host = parsed?.host ?? target;
  const port = parsed?.port ?? null;
  const ctl = opts?.controlMaster === false ? null : controlDir();
  const cfgFile = testConfig();
  return [
    ...(cfgFile ? ["-F", cfgFile] : []),
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=30",
    ...(ctl ? ["-o", "ControlMaster=auto", "-o", `ControlPath=${ctl}/%C`, "-o", "ControlPersist=15m"] : ["-o", "ControlMaster=no"]),
    ...(port ? ["-p", port] : []),
    host,
  ];
}

/** Perintah terminal interaktif (bisa minta password / konfirmasi host key) yang sekaligus membuka koneksi master.
 *  Dijalankan di terminal lokal: PowerShell di Windows, shell POSIX di lainnya (kutipnya beda). */
export function terminalCommand(target: string, dir?: string, win = isWin): string {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  const opts = sshOptions(target).filter((x, i, a) => x !== "BatchMode=yes" && !(x === "-o" && a[i + 1] === "BatchMode=yes"));
  const q = (s: string) => (/^[\w./:=%@+-]+$/.test(s) ? s : win ? psQuote(s) : `'${s.replace(/'/g, `'\\''`)}'`);
  return ["ssh", "-t", ...opts.map(q), ...(dir ? [q(`cd ${sq(dir)} 2>/dev/null; exec "$SHELL" -l`)] : [])].join(" ");
}

async function ssh(target: string, cmd: string, opts: { input?: string; timeoutMs?: number } = {}): Promise<string> {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  const bin = findExecutable("ssh");
  if (!bin) throw new Error("Perintah ssh tidak ditemukan (pasang OpenSSH client).");
  const r = await runCapture(bin, [...sshOptions(target), "--", cmd], { input: opts.input, timeoutMs: opts.timeoutMs ?? 30_000 });
  if (r.timedOut) throw new Error("Server SSH tidak merespons (batas waktu).");
  if (!r.success) {
    const err = r.stderr.trim();
    if (r.code === 255) {
      if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(err)) throw new Error(`SSH_HOSTKEY:${err.split("\n").slice(-1)[0]}`);
      if (/Permission denied|publickey|password|passphrase|Too many authentication/i.test(err)) throw new Error(`SSH_AUTH:${err.split("\n").slice(-1)[0]}`);
      throw new Error(err.split("\n").slice(-2).join(" ") || "Koneksi SSH gagal.");
    }
    throw new Error(err || `Perintah gagal (kode ${r.code}).`);
  }
  return r.stdout;
}

export async function connect(target: string): Promise<{ home: string; system: string }> {
  const out = await ssh(target, 'printf "%s\\n" "$HOME"; uname -s 2>/dev/null || echo ?', { timeoutMs: 20_000 });
  const [home, system] = out.split("\n");
  return { home: home || "/", system: system || "?" };
}

export async function listDir(target: string, dir: string): Promise<RemoteEntry[]> {
  const out = await ssh(target, `cd -- ${sq(dir)} && LC_ALL=C ls -1Ap`);
  return out
    .split("\n")
    .filter((n) => n && n !== "./" && n !== "../")
    .map((n) => ({ name: n.replace(/\/$/, ""), dir: n.endsWith("/") }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

const mirrorRoot = (ctx: Ctx) => path.join(ctx.userData, "remote");
/** Salinan lokal: userData/remote/<target>/<path remote>. */
export function mirrorPath(ctx: Ctx, target: string, remote: string): string {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  if (remote.includes("\\") || remote.includes("\0") || /^[A-Za-z]:/.test(remote)) {
    throw new Error("Path tidak valid.");
  }
  const rel = path.posix.normalize(remote).replace(/^\/+/, "");
  if (rel.split("/").includes("..")) throw new Error("Path tidak valid.");
  const out = path.join(mirrorRoot(ctx), encodeURIComponent(target), ...rel.split("/"));
  if (!isWithin(mirrorRoot(ctx), out, false)) throw new Error("Path tidak valid.");
  return out;
}

/** Kebalikan mirrorPath, atau null bila bukan salinan remote. */
export function fromMirror(ctx: Ctx, local: string): { target: string; remote: string } | null {
  const rel = path.relative(mirrorRoot(ctx), path.resolve(local));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const [t, ...rest] = rel.split(path.sep);
  let target: string;
  try {
    target = decodeURIComponent(t);
  } catch {
    return null;
  }
  return validTarget(target) && rest.length ? { target, remote: "/" + rest.join("/") } : null;
}

/** mtime terakhir yang diketahui per berkas mirror lokal (epoch detik dari server remote). */
const mirrorMtimes = new Map<string, number>();

export function portableMtimeExpr(remote: string): string {
  const q = sq(remote);
  return `{ stat -c '%Y' ${q} 2>/dev/null || stat -f '%m' ${q} 2>/dev/null || echo 0; }`;
}

/** Perintah POSIX portabel untuk menulis berkas remote atomik + preservasi mode + deteksi konflik mtime. */
export function buildPushCommand(remote: string, opts?: { expectedMtime?: number | null; force?: boolean }): string {
  const q = sq(remote);
  const parts: string[] = [];
  if (!opts?.force && opts?.expectedMtime && opts.expectedMtime > 0) {
    const exp = Math.floor(opts.expectedMtime);
    parts.push(
      `cur=$(${portableMtimeExpr(remote)})`,
      `if [ "$cur" != "0" ] && [ "$cur" != "${exp}" ]; then printf 'ALEXEL_CONFLICT:%s:%s\\n' '${exp}' "$cur" >&2; exit 42; fi`
    );
  }
  parts.push(
    `m=$(stat -c '%a' ${q} 2>/dev/null || stat -f '%Lp' ${q} 2>/dev/null || true)`,
    `t=${q}.alexel-tmp-$$`,
    `if cat > "$t"; then { [ -z "$m" ] || chmod "$m" "$t" 2>/dev/null || true; } && mv -f -- "$t" ${q} && ${portableMtimeExpr(remote)}; else rc=$?; rm -f -- "$t"; exit $rc; fi`
  );
  return parts.join("; ");
}

/** Unduh berkas teks ke salinan lokal; kembalikan path lokal untuk dibuka di editor. */
export async function openRemote(ctx: Ctx, target: string, remote: string): Promise<string> {
  const metaOut = await ssh(target, `wc -c < ${sq(remote)}; ${portableMtimeExpr(remote)}`);
  const [sizeStr, mtimeStr] = metaOut.trim().split(/\r?\n/);
  const size = Number((sizeStr ?? "").trim());
  if (size > MAX_FILE) throw new Error("Berkas lebih dari 20 MB.");
  const text = await ssh(target, `cat -- ${sq(remote)}`, { timeoutMs: 120_000 });
  if (text.includes("\u0000")) throw new Error("Berkas biner tidak bisa diedit lewat Remote SSH.");
  const local = mirrorPath(ctx, target, remote);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, text);
  const mtime = Number((mtimeStr ?? "").trim());
  if (Number.isFinite(mtime) && mtime > 0) mirrorMtimes.set(path.resolve(local), mtime);
  return local;
}

/** Unggah salinan lokal ke server (dipanggil setelah berkas remote disimpan). Menolak bila mtime remote berubah kecuali `force: true`. */
export async function pushMirror(
  ctx: Ctx,
  local: string,
  opts?: { force?: boolean; expectedMtime?: number | null }
): Promise<{ target: string; remote: string; mtime?: number } | null> {
  const m = fromMirror(ctx, local);
  if (!m) return null;
  const resolvedLocal = path.resolve(local);
  const text = fs.readFileSync(local, "utf8");
  const expectedMtime = opts?.expectedMtime !== undefined ? opts.expectedMtime : (mirrorMtimes.get(resolvedLocal) ?? null);
  const cmd = buildPushCommand(m.remote, { expectedMtime, force: opts?.force });
  try {
    const out = await ssh(m.target, cmd, { input: text, timeoutMs: 120_000 });
    const nextMtime = Number(out.trim().split(/\r?\n/).pop() ?? "0");
    if (Number.isFinite(nextMtime) && nextMtime > 0) {
      mirrorMtimes.set(resolvedLocal, nextMtime);
      return { ...m, mtime: nextMtime };
    }
    return m;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const hit = /ALEXEL_CONFLICT:(\d+):(\d+)/.exec(msg);
    if (hit) {
      throw new RemoteConflictError(m.target, m.remote, Number(hit[1]), Number(hit[2]));
    }
    throw e;
  }
}

export async function remoteOp(target: string, op: "mkdir" | "touch" | "rm" | "mv", a: string, b?: string) {
  if (op === "mkdir") await ssh(target, `mkdir -p -- ${sq(a)}`);
  else if (op === "touch") await ssh(target, `[ -e ${sq(a)} ] && { echo exists >&2; exit 3; }; : > ${sq(a)}`);
  else if (op === "rm") {
    // Pengaman: tidak pernah menghapus "/", "/home", "~", atau path relatif.
    if (!a.startsWith("/") || path.posix.normalize(a).split("/").filter(Boolean).length < 2) throw new Error("Menolak menghapus folder tingkat atas.");
    await ssh(target, `rm -rf -- ${sq(a)}`);
  } else if (op === "mv" && b) await ssh(target, `mv -- ${sq(a)} ${sq(b)}`);
}

// ---------------- SSH Port Forwarding (-L localPort:remoteHost:remotePort) ----------------

interface ActiveForward extends RemoteForward {
  spec: string;
  proc?: ChildProcess;
}

const forwards = new Map<string, ActiveForward>();

function validatePort(port: number, label: string): number {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${label} tidak valid (1–65535).`);
  return n;
}

export function buildForwardSpec(localPort: number, remoteHost: string, remotePort: number): string {
  const lp = validatePort(localPort, "Port lokal");
  const rp = validatePort(remotePort, "Port remote");
  const rh = (remoteHost || "127.0.0.1").trim();
  if (!/^(?:localhost|[\w.-]+|\[[0-9a-fA-F:]+\]|[0-9a-fA-F:]+)$/.test(rh) || rh.startsWith("-")) {
    throw new Error("Host tujuan port forwarding tidak valid.");
  }
  const hostSpec = rh.includes(":") && !rh.startsWith("[") ? `[${rh}]` : rh;
  return `127.0.0.1:${lp}:${hostSpec}:${rp}`;
}

function toPublicForward(f: ActiveForward): RemoteForward & { status: "active" } {
  return {
    id: f.id,
    hostId: f.hostId,
    localPort: f.localPort,
    remoteHost: f.remoteHost,
    remotePort: f.remotePort,
    mode: f.mode,
    createdAt: f.createdAt,
    status: "active",
  };
}

function waitLocalPortOpen(port: number, proc: ChildProcess, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderr = "";
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      proc.off("exit", onExit);
      proc.off("error", onErr);
      if (err) reject(err);
      else resolve();
    };
    proc.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 2000) stderr += d.toString("utf8");
    });
    const onExit = (code: number | null) => done(new Error(stderr.trim() || `Tunnel SSH berhenti (kode ${code ?? "?"}).`));
    const onErr = (e: Error) => done(e);
    proc.once("exit", onExit);
    proc.once("error", onErr);
    const poll = setInterval(() => {
      const sock = net.createConnection({ host: "127.0.0.1", port });
      sock.once("connect", () => {
        sock.destroy();
        done();
      });
      sock.once("error", () => sock.destroy());
    }, 120);
    const timer = setTimeout(() => {
      if (proc.exitCode === null) done();
      else done(new Error(stderr.trim() || "Tunnel SSH gagal dimulai (timeout)."));
    }, timeoutMs);
  });
}

export function remoteForwardList(hostId?: string): RemoteForward[] {
  const list = [...forwards.values()];
  return (hostId ? list.filter((f) => f.hostId === hostId) : list).map(toPublicForward);
}

export async function remoteForwardAdd(opts: {
  hostId: string;
  localPort: number;
  remoteHost?: string;
  remotePort: number;
}): Promise<RemoteForward> {
  const hostId = String(opts.hostId ?? "").trim();
  if (!validTarget(hostId)) throw new Error("Host SSH tidak valid.");
  const localPort = validatePort(opts.localPort, "Port lokal");
  const remotePort = validatePort(opts.remotePort, "Port remote");
  const remoteHost = (opts.remoteHost?.trim() || "127.0.0.1");
  const spec = buildForwardSpec(localPort, remoteHost, remotePort);

  for (const existing of forwards.values()) {
    if (existing.localPort === localPort) {
      throw new Error(`Port lokal ${localPort} sudah dipakai tunnel lain (${existing.hostId} → ${existing.remoteHost}:${existing.remotePort}).`);
    }
  }

  const bin = findExecutable("ssh");
  if (!bin) throw new Error("Perintah ssh tidak ditemukan (pasang OpenSSH client).");
  const id = randomUUID();

  // POSIX: pakai ControlMaster yang sudah aktif via `ssh -O forward` bila tersedia.
  if (!isWin) {
    const ctlOpts = sshOptions(hostId);
    const hostArg = ctlOpts[ctlOpts.length - 1];
    const prefix = ctlOpts.slice(0, -1);
    const check = await runCapture(bin, [...prefix, "-O", "check", hostArg], { timeoutMs: 3000 }).catch(() => null);
    if (check?.success) {
      const fwd = await runCapture(bin, [...prefix, "-O", "forward", "-L", spec, hostArg], { timeoutMs: 8000 });
      if (fwd.success) {
        const entry: ActiveForward = { id, hostId, localPort, remoteHost, remotePort, mode: "control", createdAt: Date.now(), spec };
        forwards.set(id, entry);
        return toPublicForward(entry);
      }
      throw new Error(fwd.stderr.trim() || "Gagal membuka port forwarding lewat ControlMaster.");
    }
  }

  // Fallback (Windows atau belum ada ControlMaster): proses tunnel terkelola (`ssh -N -L ...`).
  const procOpts = sshOptions(hostId, { controlMaster: false });
  const hostArg = procOpts[procOpts.length - 1];
  const prefix = procOpts.slice(0, -1);
  const proc = spawn(bin, [...prefix, "-N", "-o", "ExitOnForwardFailure=yes", "-L", spec, hostArg], {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  try {
    await waitLocalPortOpen(localPort, proc, 5000);
  } catch (e) {
    killTree(proc);
    throw e;
  }
  const entry: ActiveForward = { id, hostId, localPort, remoteHost, remotePort, mode: "process", createdAt: Date.now(), spec, proc };
  forwards.set(id, entry);
  proc.once("exit", () => {
    if (forwards.get(id) === entry) forwards.delete(id);
  });
  proc.once("error", () => {
    if (forwards.get(id) === entry) forwards.delete(id);
  });
  return toPublicForward(entry);
}

export async function remoteForwardRemove({ id }: { id: string }): Promise<{ removed: boolean }> {
  const entry = forwards.get(id);
  if (!entry) return { removed: false };
  forwards.delete(id);
  if (entry.mode === "process" && entry.proc) {
    killTree(entry.proc);
    return { removed: true };
  }
  if (entry.mode === "control" && !isWin) {
    const bin = findExecutable("ssh");
    if (bin) {
      const ctlOpts = sshOptions(entry.hostId);
      const hostArg = ctlOpts[ctlOpts.length - 1];
      const prefix = ctlOpts.slice(0, -1);
      await runCapture(bin, [...prefix, "-O", "cancel", "-L", entry.spec, hostArg], { timeoutMs: 5000 }).catch(() => {});
    }
  }
  return { removed: true };
}

export function remoteForwardCleanupAll(hostId?: string): void {
  const bin = findExecutable("ssh");
  for (const [id, entry] of [...forwards.entries()]) {
    if (hostId && entry.hostId !== hostId) continue;
    forwards.delete(id);
    if (entry.mode === "process" && entry.proc) {
      killTree(entry.proc);
    } else if (entry.mode === "control" && bin && !isWin) {
      const ctlOpts = sshOptions(entry.hostId);
      const hostArg = ctlOpts[ctlOpts.length - 1];
      const prefix = ctlOpts.slice(0, -1);
      void runCapture(bin, [...prefix, "-O", "cancel", "-L", entry.spec, hostArg], { timeoutMs: 3000 }).catch(() => {});
    }
  }
}

export function closeMaster(target: string) {
  remoteForwardCleanupAll(target);
  const bin = findExecutable("ssh");
  if (!bin || isWin || !validTarget(target)) return;
  const opts = sshOptions(target);
  void runCapture(bin, [...opts.slice(0, -1), "-O", "exit", opts[opts.length - 1]], { timeoutMs: 5000 }).catch(() => {});
}

// ---------------- Remote SSH v3: Remote Search & Remote Git ----------------

export interface RemoteSearchMatch {
  path: string;
  rel: string;
  line: number;
  col: number;
  len: number;
  text: string;
}

export interface RemoteSearchResult {
  matches: RemoteSearchMatch[];
  files_searched: number;
  truncated: boolean;
}

export function parseRemoteRgJson(stdout: string, remoteRoot: string, maxResults = 500): RemoteSearchResult {
  const matches: RemoteSearchMatch[] = [];
  const files = new Set<string>();
  let truncated = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as {
        type?: string;
        data?: {
          path?: { text?: string };
          lines?: { text?: string };
          line_number?: number;
          submatches?: { start?: number; end?: number }[];
        };
      };
      if (ev.type !== "match" || !ev.data) continue;
      const rel = (ev.data.path?.text ?? "").replace(/^\.\//, "");
      if (!rel) continue;
      files.add(rel);
      if (matches.length >= maxResults) {
        truncated = true;
        break;
      }
      const sub = ev.data.submatches?.[0];
      const col = (sub?.start ?? 0) + 1;
      const len = Math.max(1, (sub?.end ?? 0) - (sub?.start ?? 0));
      matches.push({
        path: path.posix.join(remoteRoot, rel),
        rel,
        line: ev.data.line_number ?? 1,
        col,
        len,
        text: (ev.data.lines?.text ?? "").replace(/\r?\n$/, "").slice(0, 300),
      });
    } catch {
      /* abaikan baris non-JSON */
    }
  }
  return { matches, files_searched: files.size, truncated };
}

export function parseRemoteGrepOutput(stdout: string, remoteRoot: string, query: string, maxResults = 500): RemoteSearchResult {
  const matches: RemoteSearchMatch[] = [];
  const files = new Set<string>();
  let truncated = false;
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^([^:]+):(\d+):(.*)$/.exec(line);
    if (!m) continue;
    const rel = m[1].replace(/^\.\//, "");
    files.add(rel);
    if (matches.length >= maxResults) {
      truncated = true;
      break;
    }
    matches.push({
      path: path.posix.join(remoteRoot, rel),
      rel,
      line: Number(m[2]) || 1,
      col: 1,
      len: Math.max(1, query.length),
      text: m[3].slice(0, 300),
    });
  }
  return { matches, files_searched: files.size, truncated };
}

export async function remoteSearch(
  target: string,
  remoteRoot: string,
  query: string,
  opts?: { caseSensitive?: boolean; regex?: boolean; maxResults?: number }
): Promise<RemoteSearchResult> {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  if (!query) return { matches: [], files_searched: 0, truncated: false };
  const maxResults = Math.max(1, Math.min(2000, opts?.maxResults ?? 500));
  const rgFlags = ["--json", "--max-count", "50", ...(opts?.caseSensitive ? ["-s"] : ["-i"]), ...(opts?.regex ? [] : ["-F"])];
  const grepFlags = ["-rn", ...(opts?.caseSensitive ? [] : ["-i"]), ...(opts?.regex ? ["-E"] : ["-F"])];
  const cmd = `cd -- ${sq(remoteRoot)} && if command -v rg >/dev/null 2>&1; then rg ${rgFlags.join(" ")} -- ${sq(query)} . || true; else grep ${grepFlags.join(" ")} --exclude-dir=.git --exclude-dir=node_modules -- ${sq(query)} . || true; fi`;
  const out = await ssh(target, cmd, { timeoutMs: 45_000 });
  if (out.trimStart().startsWith("{")) return parseRemoteRgJson(out, remoteRoot, maxResults);
  return parseRemoteGrepOutput(out, remoteRoot, query, maxResults);
}

export function parseRemoteGitStatus(stdout: string, remoteRoot: string) {
  let branch = "HEAD";
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: { path: string; xy: string; staged: boolean; unstaged: boolean; untracked: boolean; conflicted: boolean }[] = [];

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("# branch.head ")) branch = line.slice(14).trim() || "HEAD";
    else if (line.startsWith("# branch.upstream ")) upstream = line.slice(18).trim() || null;
    else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+)\s+-(\d+)/.exec(line);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
      const parts = line.split(" ");
      const xy = parts[1] ?? "..";
      const filePath = line.startsWith("2 ") ? parts.slice(9).join(" ").split("\t")[0] : parts.slice(8).join(" ");
      files.push({
        path: filePath,
        xy,
        staged: xy[0] !== ".",
        unstaged: xy[1] !== ".",
        untracked: false,
        conflicted: false,
      });
    } else if (line.startsWith("u ")) {
      const parts = line.split(" ");
      files.push({ path: parts.slice(10).join(" "), xy: parts[1] ?? "UU", staged: false, unstaged: true, untracked: false, conflicted: true });
    } else if (line.startsWith("? ")) {
      files.push({ path: line.slice(2), xy: "??", staged: false, unstaged: true, untracked: true, conflicted: false });
    }
  }
  return { is_repo: true, root: remoteRoot, branch, upstream, ahead, behind, files };
}

export function parseRemoteGitBranches(stdout: string): { current: string; local: string[] } {
  let current = "";
  const local: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const [head, name] = t.split("|");
    if (!name) continue;
    local.push(name);
    if (head === "*") current = name;
  }
  return { current: current || local[0] || "", local };
}

export async function remoteGitStatus(target: string, remoteRoot: string) {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  try {
    const out = await ssh(target, `git -c core.fsmonitor=false -c core.quotePath=false -C ${sq(remoteRoot)} status --porcelain=v2 --branch`);
    return parseRemoteGitStatus(out, remoteRoot);
  } catch {
    return { is_repo: false, root: remoteRoot, branch: "", upstream: null, ahead: 0, behind: 0, files: [] };
  }
}

export async function remoteGitDiff(target: string, remoteRoot: string, relPath?: string, staged = false): Promise<string> {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  const stagedFlag = staged ? " --cached" : "";
  const pathArg = relPath ? ` -- ${sq(relPath)}` : "";
  return await ssh(target, `git -c core.fsmonitor=false -C ${sq(remoteRoot)} diff${stagedFlag}${pathArg}`);
}

export async function remoteGitBranches(target: string, remoteRoot: string): Promise<{ current: string; local: string[] }> {
  if (!validTarget(target)) throw new Error("Host tidak valid.");
  const out = await ssh(target, `git -c core.fsmonitor=false -C ${sq(remoteRoot)} branch --format=%(HEAD)|%(refname:short)`);
  return parseRemoteGitBranches(out);
}

export const _test = { mirrorMtimes, forwards };
