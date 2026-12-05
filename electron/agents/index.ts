// Router agen AI: Claude Code (stream-json), Codex (app-server), Gemini & agen lain (ACP),
// Antigravity (`agy`), dan BYOK / Local LLM.
// Setiap agen menulis event berbentuk stream-json Claude ke kanal `agent-event`, sehingga
// panel di renderer cukup memahami satu format (teks, alat, kartu izin, hasil).

import * as claude from "../claude";
import { agyClose, agyControl, agyOnce, agyOnceCancel, agySend, agyStatus, agyWarm, killAllAgy } from "./antigravity";
import { acpClose, acpControl, acpLogin, acpOnce, acpOnceCancel, acpSend, acpStatus, acpWarm, killAllAcp } from "./acp";
import {
  byokClose,
  byokCompact,
  byokControl,
  byokOnce,
  byokOnceCancel,
  byokSend,
  byokSessionLoad,
  byokSessions,
  byokStatus,
  byokWarm,
  getByokPublicConfig,
  getSessionTodos,
  getWorkspaceDiagnostics,
  killAllByok,
  listByokModels,
  registerBrowserBridge,
  saveByokConfig,
  setByokKey,
  setWorkspaceDiagnostics,
  testByokConnection,
  type BrowserBridge,
  type BrowserCaptureResult,
  type BrowserTelemetryResult,
  type TodoItem,
  type WorkspaceDiagnostic,
} from "./byok";
import { fimCancel, fimComplete, type FimRequest, type FimResponse } from "./fim";
import { codexClose, codexControl, codexOnce, codexOnceCancel, codexSend, codexSessionLoad, codexSessions, codexStatus, codexWarm, killAllCodex } from "./codex";
import { installAgentPackage, installedAgent, installNpmAgent, NPM_PACKAGES, removeAgentPackage, removeNpmAgent } from "./install";
import {
  callMcpTool,
  killAllMcp,
  listAllMcpTools,
  listProjectRules,
  loadMcpServers,
  mcpServersForAcp,
  probeMcpServer,
  readProjectRulesContext,
  saveGlobalMcpServers,
  saveProjectMcpServers,
  saveProjectRule,
} from "./mcp";
import { cleanupWorktreeOnTabClose, createAgentWorktree, diffAgentWorktree, listAgentWorktrees, mergeAgentWorktree, removeAgentWorktree } from "./worktree";
import { beginTurn, endTurn, observe } from "../checkpoints";
import type { Ctx } from "../util";

export type AgentId = "claude" | "codex" | "gemini" | "antigravity" | "acp" | "byok";

export interface AgentStatus {
  installed: boolean;
  path?: string | null;
  version?: string | null;
  /** null = tidak diketahui. */
  loggedIn?: boolean | null;
  plan?: string | null;
  /** Pilihan yang diterima CLI (dari --help): mode izin & effort. */
  permissionModes?: string[];
  efforts?: string[];
  /** "system" = sudah ada di komputer, "extension" = dipasang dari panel Ekstensi. */
  source?: "system" | "extension" | null;
  error?: string | null;
}

export interface AgentDriver {
  status(ctx: Ctx, cfg?: Record<string, unknown>): Promise<AgentStatus>;
  send(ctx: Ctx, key: string, cfg: Record<string, unknown>, content: unknown): void | Promise<void>;
  control(ctx: Ctx, key: string, msg: unknown): boolean | Promise<boolean>;
  close(key: string): void;
  sessions?(cwd: string, ctx: Ctx): unknown;
  sessionLoad?(cwd: string, id: string, ctx: Ctx): unknown;
  killAll(): void;
}

const useExtClaude = (ctx: Ctx) => {
  const inst = installedAgent(ctx, "claude");
  claude.setPreferredClaude(inst?.binary ?? null);
  return inst;
};

const drivers: Partial<Record<AgentId, AgentDriver>> = {
  claude: {
    status: async (ctx) => {
      const inst = useExtClaude(ctx);
      const res = await claude.claudeDetect();
      return { ...res, source: inst ? "extension" : res.path?.includes("extensions") ? "extension" : "system" };
    },
    send: (ctx, key, cfg, content) => {
      useExtClaude(ctx);
      return claude.claudeSessionSend(ctx, key, cfg, content);
    },
    control: (_ctx, key, msg) => claude.claudeSessionControl(key, msg),
    close: (key) => claude.claudeSessionClose(key),
    sessions: (cwd) => claude.claudeSessionsList(cwd),
    sessionLoad: (cwd, id) => claude.claudeSessionLoad(cwd, id),
    killAll: () => claude.killAllClaude(),
  },
};

drivers.codex = {
  status: (ctx) => codexStatus(ctx),
  send: (ctx, key, cfg, content) => codexSend(ctx, key, cfg, content),
  control: (_ctx, key, msg) => codexControl(key, msg),
  close: (key) => codexClose(key),
  sessions: (cwd, ctx) => codexSessions(ctx, cwd),
  sessionLoad: (cwd, id, ctx) => codexSessionLoad(ctx, cwd, id),
  killAll: () => killAllCodex(),
};

for (const id of ["gemini", "acp"] as const) {
  drivers[id] = {
    status: (ctx, cfg) => acpStatus(ctx, id, cfg?.command as string | undefined),
    send: (ctx, key, cfg, content) => acpSend(ctx, id, key, cfg, content),
    control: (_ctx, key, msg) => acpControl(key, msg),
    close: (key) => acpClose(key),
    killAll: () => killAllAcp(),
  };
}

drivers.antigravity = {
  status: () => agyStatus(),
  send: (ctx, key, cfg, content) => agySend(ctx, key, cfg, content),
  control: (_ctx, key, msg) => agyControl(key, msg),
  close: (key) => agyClose(key),
  killAll: () => killAllAgy(),
};

drivers.byok = {
  status: (ctx, cfg) => byokStatus(ctx, cfg),
  send: (ctx, key, cfg, content) => byokSend(ctx, key, cfg, content),
  control: (ctx, key, msg) => byokControl(ctx, key, msg),
  close: (key) => byokClose(key),
  sessions: (cwd, ctx) => byokSessions(ctx, cwd),
  sessionLoad: (cwd, id, ctx) => byokSessionLoad(ctx, cwd, id),
  killAll: () => killAllByok(),
};

export function registerDriver(id: AgentId, d: AgentDriver) {
  drivers[id] = d;
}

function driver(id: unknown): AgentDriver {
  const d = drivers[id as AgentId];
  if (!d) throw new Error("Agen ini belum tersedia.");
  return d;
}

export const agentStatus = (ctx: Ctx, id: unknown, cfg?: Record<string, unknown>) =>
  drivers[id as AgentId] ? driver(id).status(withCheckpoints(ctx), cfg) : Promise.resolve<AgentStatus>({ installed: false, error: "Agen ini belum tersedia." });
/**
 * Ctx untuk driver: setiap baris event agen lewat checkpoint dulu (isi berkas disalin sebelum
 * agen mengubahnya), baru diteruskan ke renderer. Satu objek per ctx dasar, karena driver
 * menyimpan ctx sesi pertama untuk seluruh umur prosesnya.
 */
const wrapped = new WeakMap<Ctx, Ctx>();
function withCheckpoints(ctx: Ctx): Ctx {
  let w = wrapped.get(ctx);
  if (!w) {
    w = {
      ...ctx,
      emit: (event, payload) => {
        if (event === "agent-event") {
          const p = payload as { run_id?: string; line?: string };
          if (p.run_id && p.line) observe(p.run_id, p.line);
        } else if (event === "agent-done") {
          const p = payload as { run_id?: string; replaced?: boolean };
          if (p.run_id && !p.replaced) void endTurn(p.run_id);
        }
        ctx.emit(event, payload);
      },
    };
    wrapped.set(ctx, w);
  }
  return w;
}

/** Siapkan proses/daftar model agen sebelum pesan pertama (semua 6 agen). */
export function agentWarm(ctx: Ctx, id: unknown, key: string, cfg: Record<string, unknown>) {
  const w = withCheckpoints(ctx);
  const c = cfg ?? {};
  if (id === "byok") return byokWarm(w, key, c);
  if (id === "codex") return codexWarm(w, key, c);
  if (id === "antigravity") return agyWarm(w, key, c);
  if (id === "gemini" || id === "acp") return acpWarm(w, id, key, c);
  if (id === "claude") {
    useExtClaude(ctx);
    return claude.claudeSessionWarm(w, key, c);
  }
}

export async function agentSend(ctx: Ctx, id: unknown, key: string, cfg: Record<string, unknown>, content: unknown) {
  const d = driver(id);
  const w = withCheckpoints(ctx);
  await beginTurn(w, key, cfg?.turnId, cfg?.cwd, cfg?.extraRoots);
  return d.send(w, key, cfg ?? {}, content);
}
export const agentControl = (ctx: Ctx, id: unknown, key: string, msg: unknown) => (drivers[id as AgentId] ? driver(id).control(withCheckpoints(ctx), key, msg) : false);
export const agentClose = (id: unknown, key: string) => drivers[id as AgentId]?.close(key);
export const agentSessions = (ctx: Ctx, id: unknown, cwd: string) => driver(id).sessions?.(cwd, ctx) ?? [];
export function agentSessionLoad(ctx: Ctx, id: unknown, cwd: string, sid: string) {
  const d = driver(id);
  if (!d.sessionLoad) throw new Error("Agen ini belum menyimpan riwayat.");
  return d.sessionLoad(cwd, sid, ctx);
}
export function killAllAgents() {
  for (const d of Object.values(drivers)) d?.killAll();
  fimCancel();
  killAllMcp();
}

/**
 * Satu permintaan tanpa percakapan (Cmd+K, pesan commit, DB/HTTP AI), baca saja.
 * Mendukung semua agen: Claude, Codex, Gemini/ACP, Antigravity, dan BYOK.
 */
export async function agentOnce(ctx: Ctx, id: unknown, runId: string, cwd: string, prompt: string, cfg?: Record<string, unknown>): Promise<string> {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(runId)) throw new Error("Permintaan tidak valid.");
  if (id === "codex") return codexOnce(ctx, runId, cwd, prompt);
  if (id === "byok") return byokOnce(ctx, runId, cwd, prompt, cfg);
  if (id === "gemini" || id === "acp") return acpOnce(ctx, id, runId, cwd, prompt, typeof cfg?.command === "string" ? cfg.command : undefined);
  if (id === "antigravity") return agyOnce(runId, cwd, prompt);
  useExtClaude(ctx);
  try {
    return await claude.claudeOnce(runId, cwd, prompt, cfg?.model === "default" ? "default" : "fast");
  } catch (e) {
    if (id !== "claude" && /belum terpasang/.test((e as Error).message)) {
      throw new Error("Agen ini belum bisa menjawab permintaan singkat. Pasang agen aktif atau atur BYOK untuk fitur ini.", { cause: e });
    }
    throw e;
  }
}

export function agentOnceCancel(runId: string) {
  if (codexOnceCancel(runId)) return;
  if (acpOnceCancel(runId)) return;
  if (agyOnceCancel(runId)) return;
  if (byokOnceCancel(runId)) return;
  claude.claudeCancel(runId);
}

export const agentInstall = (ctx: Ctx, id: unknown) => (NPM_PACKAGES[String(id)] ? installNpmAgent(ctx, String(id)) : installAgentPackage(ctx, String(id)));
export const agentUninstall = (ctx: Ctx, id: unknown) => (NPM_PACKAGES[String(id)] ? removeNpmAgent(ctx, String(id)) : removeAgentPackage(ctx, String(id)));
/** Masuk ke agen ACP (Gemini) lewat metode autentikasinya sendiri. */
export const agentLogin = (ctx: Ctx, id: unknown, cfg?: Record<string, unknown>) => {
  if (id !== "gemini" && id !== "acp") throw new Error("Masuk untuk agen ini dilakukan lewat terminal.");
  return acpLogin(ctx, id, cfg?.command as string | undefined);
};
export const agentInstalled = (ctx: Ctx, id: unknown) => installedAgent(ctx, String(id));

// Ekspor bersih helper MCP, BYOK, FIM, Diagnostics, Browser Bridge, Worktree, dan Project Rules untuk integrasi commands.ts.
export {
  byokCompact,
  fimComplete,
  fimCancel,
  getByokPublicConfig,
  saveByokConfig,
  setByokKey,
  listByokModels,
  testByokConnection,
  setWorkspaceDiagnostics,
  getWorkspaceDiagnostics,
  registerBrowserBridge,
  getSessionTodos,
  loadMcpServers,
  saveGlobalMcpServers,
  saveProjectMcpServers,
  probeMcpServer,
  listAllMcpTools,
  callMcpTool,
  mcpServersForAcp,
  listProjectRules,
  saveProjectRule,
  readProjectRulesContext,
  createAgentWorktree,
  listAgentWorktrees,
  diffAgentWorktree,
  mergeAgentWorktree,
  removeAgentWorktree,
  cleanupWorktreeOnTabClose,
};
export type { BrowserBridge, BrowserCaptureResult, BrowserTelemetryResult, FimRequest, FimResponse, TodoItem, WorkspaceDiagnostic };
