// Sisi main process untuk extension host: menjalankan proses host, meneruskan permintaan UI dari host
// ke renderer (dan jawabannya), serta panggilan dari renderer ke host.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, clipboard, dialog, shell, BrowserWindow } from "electron";
import { getSecret, setSecret } from "../secrets";
import { recordSecurityAudit } from "../security";
import { augmentedPath, getExtCapabilities, hasExtCapability, isTrustedExtension, killTree, type Ctx } from "../util";
import { forkIpcWorker, type IpcWorkerHandle } from "../worker";
import { extCodeDir, extList, type InstalledExt } from "../extensions";
import { Rpc, type Msg } from "./rpc";
import { ownerHost, webviewClear, webviewCreate, webviewDispose, webviewHtml } from "./webviews";

const EXTHOST_SAFE_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TERM",
  "COLORTERM",
  "SHELL",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
  "NODE_ENV",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
]);

/** Build a minimal allowlisted environment for the Extension Host child process (never leaks host secrets). */
export function buildExtHostEnv(extra: Record<string, string> = {}, sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (!EXTHOST_SAFE_ENV_KEYS.has(upper)) continue;
    if (upper === "PATH") continue;
    out[k] = v;
  }
  out.PATH = augmentedPath();
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && k.toUpperCase() !== "NOZEL_WEBVIEW_SECRET") out[k] = v;
  }
  return out;
}

function forceKillWorkerTree(child: IpcWorkerHandle): void {
  if (child.pid && child.pid > 0) {
    killTree(
      {
        pid: child.pid,
        exitCode: child.exitCode,
        kill: (sig) => {
          if (sig === "SIGKILL" && child.pid && child.pid > 0) {
            try {
              process.kill(child.pid, "SIGKILL");
              return true;
            } catch {
              /* fallback */
            }
          }
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          return true;
        },
      },
      "SIGKILL",
      0
    );
    return;
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}

interface ExtEnvEntry {
  variable: string;
  type: 1 | 2 | 3;
  value: string;
}

const envCollectionsByWin = new Map<number, Map<string, ExtEnvEntry[]>>();

/** Apply extension `environmentVariableCollection` mutations to a terminal env map safely. */
export function applyExtensionEnvCollections(winId: number, env: Record<string, string>): Record<string, string> {
  const byExt = envCollectionsByWin.get(winId);
  if (!byExt || byExt.size === 0) return env;
  const out = { ...env };
  for (const entries of byExt.values()) {
    for (const e of entries) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(e.variable) || typeof e.value !== "string") continue;
      if (e.type === 1) out[e.variable] = e.value;
      else if (e.type === 2) out[e.variable] = (out[e.variable] ?? "") + e.value;
      else if (e.type === 3) out[e.variable] = e.value + (out[e.variable] ?? "");
    }
  }
  return out;
}

function extSecretKey(extId: string, key: string): string {
  const h = createHash("sha256").update(`${extId}\0${key}`).digest("hex").slice(0, 40);
  return `ext:${h}`;
}

const AUTH_GRANTS_FILE = "exthost-auth-grants.json";

function readAuthGrants(ctx: Ctx): Record<string, { github?: string[] }> {
  try {
    if (!ctx.userData) return {};
    const raw = fs.readFileSync(path.join(ctx.userData, AUTH_GRANTS_FILE), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, { github?: string[] }>) : {};
  } catch {
    return {};
  }
}

function writeAuthGrant(ctx: Ctx, extId: string, providerId: "github", scopes: string[]): void {
  if (!ctx.userData) return;
  const all = readAuthGrants(ctx);
  const key = extId.toLowerCase();
  const prev = Array.isArray(all[key]?.[providerId]) ? all[key][providerId]! : [];
  all[key] = { ...all[key], [providerId]: [...new Set([...prev, ...scopes])] };
  fs.mkdirSync(ctx.userData, { recursive: true });
  fs.writeFileSync(path.join(ctx.userData, AUTH_GRANTS_FILE), JSON.stringify(all, null, 2), "utf8");
}

export async function handleMainAuthGetSession(
  ctx: Ctx,
  args: {
    providerId?: unknown;
    scopes?: unknown;
    createIfNone?: unknown;
    forceNewSession?: unknown;
    silent?: unknown;
    extId?: unknown;
    runningExtIds?: Set<string>;
    runningCapabilities?: Map<string, Set<string>>;
    win?: BrowserWindow | null;
  }
): Promise<{ id: string; accessToken: string; account: { id: string; label: string }; scopes: string[] } | null> {
  const providerId = String(args.providerId ?? "");
  if (providerId !== "github") return null;

  const extId = String(args.extId ?? "").trim();
  if (!extId || (args.runningExtIds && args.runningExtIds.size > 0 && !args.runningExtIds.has(extId.toLowerCase()))) {
    recordSecurityAudit(ctx, {
      category: "extension",
      action: "extension.auth.denied",
      target: extId || "unknown",
      decision: "denied",
      detail: "Permintaan sesi GitHub ditolak: ID ekstensi tidak sah",
    });
    return null;
  }

  const hasDiskSettings = !!ctx.userData && fs.existsSync(path.join(ctx.userData, "settings.json"));
  const hasNetCap = hasDiskSettings
    ? hasExtCapability(ctx, extId, "network")
    : args.runningCapabilities
      ? !!args.runningCapabilities.get(extId.toLowerCase())?.has("network")
      : false;
  if (!hasNetCap) {
    recordSecurityAudit(ctx, {
      category: "extension",
      action: "extension.auth.denied",
      target: extId,
      decision: "denied",
      detail: "Diblokir mengakses sesi GitHub tanpa kapabilitas 'network'",
    });
    return null;
  }

  const token = getSecret(ctx, "github:token");
  if (!token) return null;

  const scopes = Array.isArray(args.scopes)
    ? [...new Set(args.scopes.map(String).filter((s) => /^[A-Za-z0-9:._-]{1,64}$/.test(s)))].slice(0, 32)
    : [];

  const grants = readAuthGrants(ctx);
  const grantedScopes = grants[extId.toLowerCase()]?.github;
  const hasPriorGrant = Array.isArray(grantedScopes) && scopes.every((s) => grantedScopes.includes(s));

  if (!hasPriorGrant) {
    if (args.silent === true || (args.createIfNone !== true && args.forceNewSession !== true)) {
      return null;
    }
    if (!args.win) {
      recordSecurityAudit(ctx, {
        category: "extension",
        action: "extension.auth.denied",
        target: extId,
        decision: "denied",
        detail: "Permintaan sesi GitHub ditolak karena tidak ada jendela konfirmasi",
      });
      return null;
    }
    const res = await dialog.showMessageBox(args.win, {
      type: "question",
      title: "Akses Akun GitHub",
      message: `Izinkan ekstensi "${extId}" mengakses token GitHub Anda?`,
      detail: scopes.length ? `Cakupan yang diminta: ${scopes.join(", ")}` : "Akses dasar akun GitHub",
      buttons: ["Tolak", "Izinkan"],
      defaultId: 0,
      cancelId: 0,
    });
    if (res.response !== 1) {
      recordSecurityAudit(ctx, {
        category: "extension",
        action: "extension.auth.denied",
        target: extId,
        decision: "denied",
        detail: "Pengguna menolak akses sesi GitHub untuk ekstensi",
      });
      return null;
    }
    writeAuthGrant(ctx, extId, "github", scopes);
    recordSecurityAudit(ctx, {
      category: "extension",
      action: "extension.auth.granted",
      target: extId,
      decision: "allowed",
      detail: `Pengguna mengizinkan akses sesi GitHub (${scopes.join(", ") || "default"})`,
    });
  }

  return {
    id: "alexel-github-session",
    accessToken: token,
    account: { id: "github", label: "GitHub (Alexel Studio)" },
    scopes,
  };
}

export interface HostStart {
  root: string | null;
  /** Folder workspace tambahan (multi-root). */
  folders?: string[];
  settings: Record<string, unknown>;
  core?: Record<string, unknown>;
  trusted: string[];
  disabled: string[];
}

/** Lokasi skrip host; di aplikasi terpaket harus di luar asar supaya bisa dijalankan Node. */
export function hostScriptPath(dir = __dirname): string {
  return path.join(dir, "exthost.cjs").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

/** Ripgrep bawaan: di aplikasi terpaket di `resources/ripgrep`, saat pengembangan di `vendor/ripgrep/<os>-<arch>`. */
export function bundledRipgrep(): string | null {
  const os = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
  const exe = process.platform === "win32" ? "rg.exe" : "rg";
  const candidates = [path.join(process.resourcesPath ?? "", "ripgrep", exe), path.join(app.getAppPath(), "vendor", "ripgrep", `${os}-${process.arch}`, exe)];
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

/** Folder modul node-pty aplikasi (di luar asar saat terpaket). */
export function bundledNodePty(): string | null {
  const candidates = [path.join(app.getAppPath(), "node_modules", "node-pty").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`), path.join(app.getAppPath(), "node_modules", "node-pty")];
  return candidates.find((c) => fs.existsSync(path.join(c, "package.json"))) ?? null;
}

/** Ekstensi yang boleh dijalankan: punya kode, dipercaya, dan tidak dimatikan. */
export function runnableExtensions(ctx: Ctx, trusted: string[], disabled: string[]): { id: string; dir: string; manifest: unknown; meta: InstalledExt }[] {
  const out: { id: string; dir: string; manifest: unknown; meta: InstalledExt }[] = [];
  for (const e of extList(ctx)) {
    if (!e.hasCode || !trusted.includes(e.id) || disabled.includes(e.id)) continue;
    const dir = extCodeDir(ctx, e.id);
    try {
      out.push({ id: e.id, dir, manifest: JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")), meta: e });
    } catch {
      /* paket kode rusak: lewati */
    }
  }
  return out;
}

const managers = new Map<number, ExtHostManager>();
let windowLookup: ((winId: number) => BrowserWindow | null) | null = null;
export const setExtHostWindowLookup = (fn: (winId: number) => BrowserWindow | null) => {
  windowLookup = fn;
};
/** Satu extension host per jendela. */
export const hostManager = (ctx: Ctx): ExtHostManager => {
  const id = ctx.windowId ?? 0;
  let m = managers.get(id);
  if (!m) managers.set(id, (m = new ExtHostManager(ctx)));
  else m.setCtx(ctx);
  return m;
};
export const stopExtHost = (winId?: number, forceImmediate = false) => {
  if (winId === undefined) {
    for (const m of managers.values()) void m.stop(forceImmediate);
    managers.clear();
  } else {
    const m = managers.get(winId);
    if (m) {
      managers.delete(winId);
      void m.stop(forceImmediate);
    }
  }
};

export class ExtHostManager {
  private child: IpcWorkerHandle | null = null;
  private rpc: Rpc | null = null;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private seq = 0;
  private stopping = false;
  private startChain: Promise<unknown> = Promise.resolve();
  private runningExtIds = new Set<string>();
  private runningCapabilities = new Map<string, Set<string>>();

  constructor(private ctx: Ctx, private script = hostScriptPath()) {}

  private get winId(): number {
    return this.ctx.windowId ?? 0;
  }

  setCtx(ctx: Ctx) {
    this.ctx = ctx;
  }

  get running(): boolean {
    return !!this.child && !this.child.killed;
  }

  start(o: HostStart): Promise<{ count: number }> {
    const next = this.startChain.then(
      () => this.doStart(o),
      () => this.doStart(o)
    );
    this.startChain = next.catch(() => {});
    return next;
  }

  private async doStart(o: HostStart): Promise<{ count: number }> {
    await this.stop();
    const hasDiskSettings = !!this.ctx.userData && fs.existsSync(path.join(this.ctx.userData, "settings.json"));
    const trusted = hasDiskSettings ? o.trusted.filter((id) => isTrustedExtension(this.ctx, id)) : o.trusted;
    const exts = runnableExtensions(this.ctx, trusted, o.disabled);
    if (!exts.length) return { count: 0 };
    if (!fs.existsSync(this.script)) throw new Error("Extension host tidak ditemukan di build ini.");
    this.stopping = false;
    const child = forkIpcWorker(this.script, [], {
      env: buildExtHostEnv({
        ...(this.winId > 0 ? { NOZEL_WIN_ID: String(this.winId) } : {}),
        ...(bundledRipgrep() ? { NOZEL_RIPGREP: bundledRipgrep()! } : {}),
        ...(bundledNodePty() ? { NOZEL_NODE_PTY: bundledNodePty()! } : {}),
      }),
      replaceEnv: true,
      cwd: o.root && fs.existsSync(o.root) ? o.root : undefined,
      serviceName: "Alexel Extension Host",
    });
    this.child = child;
    // Gagal fork, atau send() setelah kanal IPC putus: tanpa listener, event "error" menjatuhkan main process.
    child.onError((e) => this.ctx.emit("exthost-event", { e: "ui/output", p: { channel: "Extension Host", text: `${e.message}\n` } }));
    const rpc = new Rpc((m) => child.send(m));
    this.rpc = rpc;
    rpc.fallback = (m, p) => this.toUi(m, p);
    let ready!: () => void;
    const readyP = new Promise<void>((r) => (ready = r));
    child.onMessage((raw) => {
      const m = raw as Msg;
      if (m.t === "evt") {
        if (m.m === "ready") return ready();
        if (m.m === "ui/webview") {
          const w = m.p as { op: string; id: number; roots?: string[]; html?: string; owner?: string };
          if (w.op === "create") {
            webviewCreate(w.id, w.roots ?? [], w.owner, this.winId);
            this.ctx.emit("exthost-event", { e: m.m, p: { ...w, host: ownerHost(w.owner, this.winId) } });
            return;
          }
          if (w.op === "html") webviewHtml(w.id, String(w.html ?? ""), this.winId);
          else if (w.op === "dispose") webviewDispose(w.id, this.winId);
        }
        if (m.m === "ui/envCollectionChanged") {
          const p = (m.p ?? {}) as { extId?: string; entries?: ExtEnvEntry[] };
          if (typeof p.extId === "string" && Array.isArray(p.entries)) {
            let map = envCollectionsByWin.get(this.winId);
            if (!map) envCollectionsByWin.set(this.winId, (map = new Map()));
            if (p.entries.length) map.set(p.extId, p.entries);
            else map.delete(p.extId);
          }
        }
        if (m.m === "security/capabilityDenied") {
          const p = (m.p ?? {}) as { extId?: string; capability?: string };
          recordSecurityAudit(this.ctx, {
            category: "extension",
            action: "extension.capability.denied",
            target: String(p.extId ?? "unknown"),
            decision: "denied",
            detail: `Diblokir karena tidak memiliki izin '${String(p.capability ?? "")}'`,
          });
        }
        this.ctx.emit("exthost-event", { e: m.m, p: m.p });
        return;
      }
      rpc.receive(m);
    });
    let errBuf = "";
    // console.log ekstensi (mis. alasan gagal aktif) ke kanal Extension Host, seperti log host VS Code.
    let outBudget = 2_000_000;
    child.stdout?.on("data", (d: Buffer) => {
      if (outBudget <= 0) return;
      outBudget -= d.length;
      this.ctx.emit("exthost-event", { e: "ui/output", p: { channel: "Extension Host", text: d.toString("utf8").slice(0, 8000) } });
    });
    child.stderr?.on("data", (d: Buffer) => {
      errBuf = (errBuf + d.toString("utf8")).slice(-4000);
      this.ctx.emit("exthost-event", { e: "ui/output", p: { channel: "Extension Host", text: d.toString("utf8") } });
    });
    child.onExit((code) => {
      rpc.failAll("Extension host berhenti");
      // Host lama bisa baru keluar setelah host pengganti dimulai: jangan sentuh milik host baru.
      if (this.child !== child) return;
      webviewClear(this.winId);
      envCollectionsByWin.delete(this.winId);
      for (const w of this.pending.values()) w.reject(new Error("Extension host berhenti"));
      this.pending.clear();
      this.child = null;
      this.rpc = null;
      this.runningExtIds.clear();
      this.runningCapabilities.clear();
      if (!this.stopping) this.ctx.emit("exthost-exit", { code, stderr: errBuf });
    });
    try {
      await Promise.race([readyP, new Promise((_r, rej) => setTimeout(() => rej(new Error("Extension host tidak siap")), 15_000))]);
    } catch (e) {
      await this.stop();
      throw e;
    }
    const capabilities: Record<string, string[]> = {};
    this.runningExtIds = new Set(exts.map((e) => e.id.toLowerCase()));
    this.runningCapabilities = new Map();
    for (const e of exts) {
      const caps = getExtCapabilities(this.ctx, e.id);
      capabilities[e.id.toLowerCase()] = caps;
      this.runningCapabilities.set(e.id.toLowerCase(), new Set(caps));
    }
    await rpc.request("init", {
      extensions: exts.map((e) => ({ id: e.id, dir: e.dir, manifest: e.manifest, webviewHost: ownerHost(e.id, this.winId) })),
      webviewHostFallback: ownerHost(undefined, this.winId),
      root: o.root,
      folders: o.folders ?? [],
      userData: this.ctx.userData,
      settings: o.settings,
      core: o.core,
      capabilities,
    });
    void rpc.request("startup").catch(() => {});
    return { count: exts.length };
  }

  async stop(forceImmediate = false): Promise<void> {
    const child = this.child;
    const rpc = this.rpc;
    this.stopping = true;
    this.child = null;
    this.rpc = null;
    this.runningExtIds.clear();
    this.runningCapabilities.clear();
    if (!child) return;
    // Handler "exit" mengabaikan host yang sudah bukan host aktif, jadi bersihkan di sini.
    webviewClear(this.winId);
    for (const w of this.pending.values()) w.reject(new Error("Extension host berhenti"));
    this.pending.clear();
    if (forceImmediate) {
      forceKillWorkerTree(child);
      return;
    }
    try {
      await rpc?.request("shutdown", undefined, 3000);
    } catch {
      /* langsung dimatikan */
    }
    const waitExit =
      child.exitCode !== null || child.killed
        ? Promise.resolve(true)
        : new Promise<boolean>((res) => {
            const t = setTimeout(() => res(false), 1500);
            child.onceExit(() => {
              clearTimeout(t);
              res(true);
            });
          });
    child.kill();
    const exited = await waitExit;
    if (!exited) forceKillWorkerTree(child);
  }

  call(m: string, p?: unknown): Promise<unknown> {
    if (!this.rpc) return Promise.reject(new Error("Extension host tidak berjalan"));
    return this.rpc.request(m, p, 20_000);
  }

  notify(e: string, p?: unknown) {
    this.rpc?.notify(e, p);
  }

  /** Jawaban renderer untuk permintaan UI dari host. */
  reply(id: number, result: unknown, error?: string) {
    const w = this.pending.get(id);
    if (!w) return;
    this.pending.delete(id);
    if (error !== undefined && error !== null) w.reject(new Error(error));
    else w.resolve(result);
  }

  /** Permintaan UI dari host: sebagian ditangani di main, selebihnya diteruskan ke renderer. */
  private async toUi(m: string, p: unknown): Promise<unknown> {
    const a = (p ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const win = (this.winId > 0 ? windowLookup?.(this.winId) : null) ?? BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    switch (m) {
      case "secret/get": {
        const extId = String(a.extId ?? "").trim();
        if (!extId || (this.runningExtIds.size > 0 && !this.runningExtIds.has(extId.toLowerCase()))) {
          throw new Error("Permission denied: invalid extension identity for secret/get.");
        }
        return getSecret(this.ctx, extSecretKey(extId, String(a.key ?? "")));
      }
      case "secret/store": {
        const extId = String(a.extId ?? "").trim();
        if (!extId || (this.runningExtIds.size > 0 && !this.runningExtIds.has(extId.toLowerCase()))) {
          throw new Error("Permission denied: invalid extension identity for secret/store.");
        }
        setSecret(this.ctx, extSecretKey(extId, String(a.key ?? "")), String(a.value ?? ""));
        return null;
      }
      case "secret/delete": {
        const extId = String(a.extId ?? "").trim();
        if (!extId || (this.runningExtIds.size > 0 && !this.runningExtIds.has(extId.toLowerCase()))) {
          throw new Error("Permission denied: invalid extension identity for secret/delete.");
        }
        setSecret(this.ctx, extSecretKey(extId, String(a.key ?? "")), null);
        return null;
      }
      case "auth/getSession":
        return handleMainAuthGetSession(this.ctx, {
          providerId: a.providerId,
          scopes: a.scopes,
          createIfNone: a.createIfNone,
          forceNewSession: a.forceNewSession,
          silent: a.silent,
          extId: a.extId,
          runningExtIds: this.runningExtIds,
          runningCapabilities: this.runningCapabilities,
          win,
        });
      case "ui/clipboardRead":
        return clipboard.readText();
      case "ui/clipboardWrite":
        clipboard.writeText(String(a.text ?? ""));
        return null;
      case "ui/openExternal": {
        const url = String(a.url ?? "");
        if (!/^(https?:|mailto:)/i.test(url)) return false;
        await shell.openExternal(url);
        return true;
      }
      case "ui/openDialog": {
        if (!win) return null;
        const r = await dialog.showOpenDialog(win, { title: a.title, defaultPath: a.defaultUri?.path, properties: [a.canSelectFiles === false ? undefined : "openFile", a.canSelectFolders ? "openDirectory" : undefined, a.canSelectMany ? "multiSelections" : undefined].filter(Boolean) as ("openFile" | "openDirectory" | "multiSelections")[] });
        return r.canceled ? null : r.filePaths;
      }
      case "ui/saveDialog": {
        if (!win) return null;
        const r = await dialog.showSaveDialog(win, { title: a.title, defaultPath: a.defaultUri?.path });
        return r.canceled || !r.filePath ? null : r.filePath;
      }
      default:
        return new Promise((resolve, reject) => {
          const id = ++this.seq;
          this.pending.set(id, { resolve, reject });
          this.ctx.emit("exthost-request", { id, m, p });
        });
    }
  }
}
