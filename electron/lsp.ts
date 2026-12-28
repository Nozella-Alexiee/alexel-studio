// Language server (LSP) untuk autocomplete, hover, go-to-definition, rename, dan diagnostik asli.
// Server dijalankan per (folder project, bahasa). Pesan JSON-RPC dibingkai Content-Length di sini;
// renderer hanya menerima/mengirim JSON mentah lewat event `lsp-message` dan command `lsp_send`.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { detectManagedServer, managedById, managedInstalled, MANAGED, TOOL_SERVERS, toolById, toolInstalled } from "./managedServers";
import { childEnv, findExecutable, isTrustedWorkspace, killTree, spawnable, type Ctx } from "./util";
import { spawnNodeStdioWorker, type StdioProcessLike } from "./worker";

export interface ServerDef {
  id: string;
  name: string;
  /** Bahasa (id dari src/editor/languages.ts) yang dilayani. */
  langs: string[];
  /** Perintah dari PATH (kalau tidak dibundel). */
  bin?: string;
  args?: string[];
  bundled?: boolean;
  install?: string;
}

export const SERVERS: ServerDef[] = [
  { id: "typescript", name: "TypeScript & JavaScript", langs: ["ts", "js"], bundled: true },
  { id: "c", name: "C/C++ (clangd)", langs: ["c", "cpp"], bin: "clangd", args: [], install: process.platform === "darwin" ? "xcode-select --install" : process.platform === "win32" ? "winget install LLVM.LLVM" : "sudo apt install clangd (atau dnf/pacman)" },
];

// Preferensi TypeScript yang membuat inlay hints dan CodeLens benar-benar aktif.
// Tanpa ini typescript-language-server memakai bawaan (inlay hints mati, CodeLens butuh konfigurasi).
const TS_INLAY_HINTS = {
  includeInlayParameterNameHints: "literals",
  includeInlayParameterNameHintsWhenArgumentMatchesName: false,
  includeInlayVariableTypeHints: true,
  includeInlayVariableTypeHintsWhenTypeMatchesName: false,
  includeInlayFunctionParameterTypeHints: true,
  includeInlayFunctionLikeReturnTypeHints: true,
  includeInlayPropertyDeclarationTypeHints: true,
  includeInlayEnumMemberValueHints: true,
};
const TS_WORKSPACE_SETTINGS = {
  typescript: {
    inlayHints: TS_INLAY_HINTS,
    referencesCodeLens: { enabled: true, showOnAllFunctions: false },
    implementationsCodeLens: { enabled: true },
  },
  javascript: {
    inlayHints: TS_INLAY_HINTS,
    referencesCodeLens: { enabled: true, showOnAllFunctions: false },
    implementationsCodeLens: { enabled: true },
  },
};

const whichBin = (bin: string) => findExecutable(bin);

/** Path modul yang dibundel; di aplikasi terpaket, modul ada di app.asar.unpacked. */
function bundledPath(rel: string): string {
  return require.resolve(rel).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

export function serverStatus(ctx: Ctx) {
  const own = SERVERS.map((s) => ({
    id: s.id,
    name: s.name,
    langs: s.langs,
    available: s.bundled ? true : !!(s.bin && whichBin(s.bin)),
    bundled: !!s.bundled,
    install: s.install ?? null,
    managed: false,
    removable: false,
    version: null as string | null,
    extensionIds: [] as string[],
  }));
  // Server bahasa populer dengan auto-install (atau deteksi biner sistem).
  const tools = TOOL_SERVERS.map((t) => {
    const det = detectManagedServer(ctx, t.id);
    const managedInst = det?.source === "managed";
    return {
      id: t.id,
      name: t.name,
      langs: t.langs,
      available: !!det?.installed,
      bundled: false,
      install: t.manualInstall,
      managed: true,
      removable: managedInst,
      version: det?.version ?? null,
      extensionIds: t.extensionIds,
    };
  });
  // Server VSIX terkurasi sekali klik: tersedia bila sudah dipasang dari aplikasi ini.
  const managed = MANAGED.map((m) => {
    const inst = !!managedInstalled(ctx, m);
    return {
      id: m.id,
      name: m.name,
      langs: m.langs,
      available: inst,
      bundled: false,
      install: null,
      managed: true,
      removable: inst,
      version: m.vsix.version,
      extensionIds: m.extensionIds,
    };
  });
  return [...own, ...tools, ...managed];
}

interface Running {
  key: string;
  serverId: string;
  winId: number;
  proc: StdioProcessLike;
  buf: Buffer;
}
const running = new Map<string, Running>();

const MAX_LSP_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_LSP_HEADER_BYTES = 64 * 1024;

/** Pecah stream stdout menjadi pesan JSON berdasarkan header Content-Length. */
export function parseFrames(buf: Buffer): { messages: string[]; rest: Buffer } {
  const messages: string[] = [];
  let b = buf;
  for (;;) {
    const sep = b.indexOf("\r\n\r\n");
    if (sep < 0) {
      if (b.length > MAX_LSP_HEADER_BYTES) b = Buffer.alloc(0);
      break;
    }
    if (sep > MAX_LSP_HEADER_BYTES) {
      b = b.subarray(sep + 4);
      continue;
    }
    const header = b.subarray(0, sep).toString("ascii");
    const m = /Content-Length:\s*(\d+)/i.exec(header);
    if (!m) {
      b = b.subarray(sep + 4);
      continue;
    }
    const len = Number(m[1]);
    if (!Number.isSafeInteger(len) || len < 0 || len > MAX_LSP_FRAME_BYTES) {
      b = Buffer.alloc(0);
      break;
    }
    if (b.length < sep + 4 + len) break;
    messages.push(b.subarray(sep + 4, sep + 4 + len).toString("utf8"));
    b = b.subarray(sep + 4 + len);
  }
  return { messages, rest: b };
}

export const frame = (json: string) => `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`;

export function lspStart(ctx: Ctx, serverId: string, root: string): { key: string; initializationOptions: unknown; settings: Record<string, unknown> | null } {
  const managed = managedById(serverId);
  const tool = toolById(serverId);
  const def = SERVERS.find((s) => s.id === serverId);
  if (!def && !managed && !tool) throw new Error(`Server bahasa tidak dikenal: ${serverId}`);
  if (!root || !isTrustedWorkspace(ctx, root)) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menjalankan language server.");
  }
  let settings = managed?.settings ?? tool?.settings ?? null;
  const winId = ctx.windowId ?? 0;
  const key = winId > 0 ? `${serverId}::${root}::w${winId}` : `${serverId}::${root}`;
  let initializationOptions: unknown = undefined;
  if (managed) initializationOptions = managed.init?.(managedInstalled(ctx, managed)?.dir ?? "");
  if (def?.bundled) {
    const bundledTs = bundledPath("bundled-typescript/lib/tsserver.js");
    initializationOptions = {
      tsserver: isTrustedWorkspace(ctx, root) ? { fallbackPath: bundledTs } : { path: bundledTs },
      preferences: {
        includeCompletionsForModuleExports: true,
        includeCompletionsWithInsertText: true,
        ...TS_INLAY_HINTS,
      },
    };
    settings = TS_WORKSPACE_SETTINGS;
  }
  const existing = running.get(key);
  if (existing && existing.proc.exitCode === null && !existing.proc.killed) {
    return { key, initializationOptions, settings };
  }
  if (existing) running.delete(key);

  let proc: StdioProcessLike;
  const cwd = fs.existsSync(root) ? root : undefined;
  if (managed) {
    const inst = managedInstalled(ctx, managed);
    if (!inst) throw new Error(`${managed.name} belum dipasang.`);
    proc = spawnNodeStdioWorker(inst.entry, managed.args, { cwd, serviceName: `Alexel LSP (${managed.name})` });
  } else if (tool) {
    const inst = toolInstalled(ctx, tool);
    if (inst) {
      if (inst.runtime === "node") {
        proc = spawnNodeStdioWorker(inst.entry, tool.args, { cwd, serviceName: `Alexel LSP (${tool.name})` });
      } else {
        const sp = spawnable(inst.entry, tool.args);
        proc = spawn(sp.cmd, sp.args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
      }
    } else {
      const sys = tool.systemBin ? whichBin(tool.systemBin) : null;
      if (!sys) throw new Error(`${tool.name} belum terpasang. Pasang dari Pengaturan atau jalankan: ${tool.manualInstall}`);
      const sp = spawnable(sys, tool.args);
      proc = spawn(sp.cmd, sp.args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
    }
  } else if (def!.bundled) {
    // Always launch bundled typescript-language-server via spawnNodeStdioWorker (Electron.utilityProcess)
    // so hoisted transitive dependencies inside app.asar resolve transparently instead of failing under
    // system `node` with ERR_MODULE_NOT_FOUND. Outside Electron (unit tests), spawnNodeStdioWorker falls
    // back to spawn(process.execPath).
    const tsLspEntry = bundledPath("typescript-language-server/lib/cli.mjs");
    proc = spawnNodeStdioWorker(tsLspEntry, ["--stdio"], { cwd, serviceName: "Alexel LSP (TypeScript)" });
  } else {
    const p = def!.bin ? whichBin(def!.bin) : null;
    if (!p) throw new Error(`${def!.name} belum terpasang. Pasang dengan: ${def!.install}`);
    const sp = spawnable(p, def!.args ?? []);
    proc = spawn(sp.cmd, sp.args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: sp.verbatim });
  }
  proc.stdin?.on("error", () => {}); // server mati di tengah tulis: EPIPE jangan sampai crash main
  const r: Running = { key, serverId, winId, proc, buf: Buffer.alloc(0) };
  running.set(key, r);
  proc.stdout?.on("data", (chunk: Buffer) => {
    if (r.buf.length + chunk.length > MAX_LSP_FRAME_BYTES + MAX_LSP_HEADER_BYTES) {
      r.buf = Buffer.alloc(0);
      return;
    }
    const { messages, rest } = parseFrames(Buffer.concat([r.buf, chunk]));
    r.buf = rest;
    for (const message of messages) ctx.emit("lsp-message", { key, message });
  });
  // Log server diteruskan ke panel Output (dibatasi supaya server yang cerewet tidak membanjiri UI).
  let logBudget = 200_000;
  proc.stderr?.on("data", (b: Buffer) => {
    if (logBudget <= 0) return;
    const text = b.toString("utf8").slice(0, 4000);
    logBudget -= text.length;
    ctx.emit("lsp-log", { key, text });
  });
  let exited = false;
  const gone = (code: number | null) => {
    if (exited) return;
    exited = true;
    const owned = running.get(key) === r;
    if (owned) running.delete(key);
    if (owned) ctx.emit("lsp-exit", { key, code });
  };
  proc.on("exit", gone);
  proc.on("error", () => gone(null));
  return { key, initializationOptions, settings };
}

export function lspSend(key: string, message: string, winId?: number) {
  const r = running.get(key);
  if (!r?.proc.stdin?.writable) throw new Error("Server bahasa tidak berjalan.");
  if (winId && winId > 0 && r.winId > 0 && r.winId !== winId) throw new Error("Akses language server lintas jendela ditolak.");
  r.proc.stdin.write(frame(message));
}

export function lspStop(key: string, winId?: number) {
  const r = running.get(key);
  if (!r) return;
  if (winId && winId > 0 && r.winId > 0 && r.winId !== winId) return;
  running.delete(key);
  killTree(r.proc);
}

/** Hentikan semua proses LSP milik satu serverId (dipakai saat lsp_remove). */
export function stopLspById(serverId: string) {
  for (const [key, r] of [...running.entries()]) {
    if (r.serverId !== serverId) continue;
    running.delete(key);
    killTree(r.proc);
  }
}

/** Hentikan semua proses LSP milik satu serverId dan tunggu proses benar-benar keluar (mencegah EBUSY di Windows). */
export async function stopLspByIdAndWait(serverId: string, timeoutMs = 3000): Promise<void> {
  const waits: Promise<void>[] = [];
  for (const [key, r] of [...running.entries()]) {
    if (r.serverId !== serverId) continue;
    running.delete(key);
    const proc = r.proc;
    if (proc.exitCode === null) {
      waits.push(
        new Promise<void>((res) => {
          const timer = setTimeout(res, timeoutMs);
          const done = () => {
            clearTimeout(timer);
            res();
          };
          proc.once("exit", done);
          proc.once("close", done);
          proc.once("error", done);
        })
      );
    }
    killTree(proc);
  }
  if (waits.length) await Promise.all(waits);
}

/** Hentikan semua proses LSP milik satu jendela. */
export function killWindowLsp(winId: number) {
  for (const [key, r] of [...running.entries()]) {
    if (r.winId !== winId) continue;
    running.delete(key);
    killTree(r.proc);
  }
}

export function killAllLsp() {
  for (const r of running.values()) killTree(r.proc);
  running.clear();
}

export const _test = { running };
