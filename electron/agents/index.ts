// Router agen AI: Claude Code (stream-json), Codex (app-server), Gemini & agen lain (ACP),
// Antigravity (`agy`), dan BYOK / Local LLM.
// Setiap agen menulis event berbentuk stream-json Claude ke kanal `agent-event`, sehingga
// panel di renderer cukup memahami satu format (teks, alat, kartu izin, hasil).

import * as claude from "../claude";
import { agyClose, agyControl, agyLogout, agyOnce, agyOnceCancel, agySend, agyStatus, agyWarm, killAllAgy } from "./antigravity";
import { acpClose, acpControl, acpLogin, acpLogout, acpOnce, acpOnceCancel, acpSend, acpStatus, acpWarm, killAllAcp } from "./acp";
import {
  byokClose,
  byokCompact,
  byokControl,
  byokLogout,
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
import { fimCancel, fimCancelWindow, fimComplete, type FimRequest, type FimResponse } from "./fim";
import { codexClose, codexControl, codexLogout, codexOnce, codexOnceCancel, codexSend, codexSessionLoad, codexSessions, codexStatus, codexWarm, killAllCodex } from "./codex";
import { installAgentPackage, installedAgent, installNpmAgent, NPM_PACKAGES, removeAgentPackage, removeNpmAgent } from "./install";
import {
  callMcpTool,
  closeWindowMcp,
  getMcpPrompt,
  installMcpFromGallery,
  killAllMcp,
  listAllMcpPrompts,
  listAllMcpResources,
  listAllMcpTools,
  listProjectRules,
  loadMcpServers,
  mcpServersForAcp,
  probeMcpServer,
  readMcpResource,
  readProjectRulesContext,
  saveGlobalMcpServers,
  saveProjectMcpServers,
  saveProjectRule,
} from "./mcp";
import { getBuiltinMcpStatus, startBuiltinMcpHttpServer, stopBuiltinMcpHttpServer } from "./builtinMcp";
import {
  cancelOrchestratorRun,
  cleanupOrchestratorRun,
  getOrchestratorDiff,
  listOrchestratorRuns,
  mergeOrchestratorRun,
  retestOrchestratorRun,
  runWorktreeTestGate,
  startOrchestratorRun,
  stopAllOrchestratorRuns,
  type OrchestratorRunView,
  type TestGateReport,
} from "./orchestrator";
import { cleanupWorktreeOnTabClose, createAgentWorktree, diffAgentWorktree, listAgentWorktrees, mergeAgentWorktree, removeAgentWorktree } from "./worktree";
import {
  queueClearAll,
  queueClearCompleted,
  queueEnqueue,
  queueList,
  queueNotify,
  queueRemove,
  queueSetPaused,
  queueUpdate,
  type AgentQueueTask,
} from "./queue";
import {
  cancelArenaRun,
  cleanupArenaRun,
  getArenaDiff,
  listArenaRuns,
  pickArenaWinner,
  runArenaTestGate,
  startArenaRun,
  stopAllArenaRuns,
  type ArenaDiffResult,
} from "./arena";
import {
  deleteProjectMemory,
  listProjectMemory,
  readProjectMemoryContext,
  saveProjectMemory,
  type MemoryCategory,
  type ProjectMemoryEntry,
  type SaveProjectMemoryInput,
} from "./memory";
import { installSkillPack, previewSkillPack, type SkillPackInstallResult, type SkillPackPreview } from "./skillPacks";
import {
  deleteCustomSkillOrCommand,
  formatSkillsMetadataPrompt,
  listSkillMetadata,
  listSkillsAndCommands,
  readSkillDocument,
  saveCustomSkillOrCommand,
  type AgentSkill,
  type CustomSkillEntry,
  type SaveCustomSkillInput,
  type SkillDocumentResult,
  type SkillMetadataSummary,
  type SkillScriptEntry,
} from "./skills";
import {
  installAgentPlugin,
  listInstalledPlugins,
  previewAgentPlugin,
  removeInstalledPlugin,
  type AgentPluginPreview,
  type InstallAgentPluginOpts,
  type InstallAgentPluginResult,
  type InstalledAgentPlugin,
} from "./plugins";
import {
  defaultMcpRegistry,
  getMcpRegistries,
  getMcpRegistryServer,
  mapRegistryServerToConfig,
  sanitizeMcpRegistryConfig,
  searchMcpRegistry,
  type McpRegistryConfig,
  type McpRegistryInstallPreview,
  type McpRegistrySearchResult,
  type McpRegistryServerEntry,
} from "./mcpRegistry";
import {
  getMcpOAuthStatus,
  getPendingMcpOAuthMeta,
  handleMcpOAuthUriCallback,
  revokeMcpOAuthToken,
  startMcpOAuthFlow,
  type McpOAuthStatus,
} from "./mcpOAuth";
import { beginTurn, endTurn, observe } from "../checkpoints";
import { recordSecurityAudit } from "../security";
import type { Ctx } from "../util";

export type AgentId = "claude" | "codex" | "antigravity" | "acp" | "byok";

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
  close(key: string, winId?: number): void;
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
      const res = await claude.claudeDetect(ctx);
      return { ...res, source: inst ? "extension" : res.path?.includes("extensions") ? "extension" : "system" };
    },
    send: (ctx, key, cfg, content) => {
      useExtClaude(ctx);
      return claude.claudeSessionSend(ctx, key, cfg, content);
    },
    control: (ctx, key, msg) => claude.claudeSessionControl(key, msg, ctx.windowId),
    close: (key, winId) => claude.claudeSessionClose(key, winId),
    sessions: (cwd) => claude.claudeSessionsList(cwd),
    sessionLoad: (cwd, id) => claude.claudeSessionLoad(cwd, id),
    killAll: () => claude.killAllClaude(),
  },
};

drivers.codex = {
  status: (ctx) => codexStatus(ctx),
  send: (ctx, key, cfg, content) => codexSend(ctx, key, cfg, content),
  control: (ctx, key, msg) => codexControl(key, msg, ctx.windowId),
  close: (key, winId) => codexClose(key, winId),
  sessions: (cwd, ctx) => codexSessions(ctx, cwd),
  sessionLoad: (cwd, id, ctx) => codexSessionLoad(ctx, cwd, id),
  killAll: () => killAllCodex(),
};

drivers.acp = {
  status: (ctx, cfg) => acpStatus(ctx, "acp", cfg?.command as string | undefined),
  send: (ctx, key, cfg, content) => acpSend(ctx, "acp", key, cfg, content),
  control: (ctx, key, msg) => acpControl(key, msg, ctx.windowId),
  close: (key, winId) => acpClose(key, winId),
  killAll: () => killAllAcp(),
};

drivers.antigravity = {
  status: () => agyStatus(),
  send: (ctx, key, cfg, content) => agySend(ctx, key, cfg, content),
  control: (ctx, key, msg) => agyControl(key, msg, ctx.windowId),
  close: (key, winId) => agyClose(key, winId),
  killAll: () => killAllAgy(),
};

drivers.byok = {
  status: (ctx, cfg) => byokStatus(ctx, cfg),
  send: (ctx, key, cfg, content) => byokSend(ctx, key, cfg, content),
  control: (ctx, key, msg) => byokControl(ctx, key, msg),
  close: (key, winId) => byokClose(key, winId),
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
          if (p.run_id && p.line) observe(p.run_id, p.line, ctx.windowId);
        } else if (event === "agent-done") {
          const p = payload as { run_id?: string; replaced?: boolean };
          if (p.run_id && !p.replaced) void endTurn(p.run_id, ctx.windowId);
        }
        ctx.emit(event, payload);
      },
    };
    wrapped.set(ctx, w);
  }
  return w;
}

const onceByWindow = new Map<string, number>();

/** Siapkan proses/daftar model agen sebelum pesan pertama (semua 6 agen). */
export function agentWarm(ctx: Ctx, id: unknown, key: string, cfg: Record<string, unknown>) {
  const w = withCheckpoints(ctx);
  const c = cfg ?? {};
  if (id === "byok") return byokWarm(w, key, c);
  if (id === "codex") return codexWarm(w, key, c);
  if (id === "antigravity") return agyWarm(w, key, c);
  if (id === "acp") return acpWarm(w, "acp", key, c);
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
export const agentControl = (ctx: Ctx, id: unknown, key: string, msg: unknown) =>
  drivers[id as AgentId] ? driver(id).control(withCheckpoints(ctx), key, msg) : false;
export const agentClose = (id: unknown, key: string, winId?: number) => {
  const d = drivers[id as AgentId];
  if (!d) return;
  d.close(key, winId);
};
export const agentSessions = (ctx: Ctx, id: unknown, cwd: string) => driver(id).sessions?.(cwd, ctx) ?? [];
export function agentSessionLoad(ctx: Ctx, id: unknown, cwd: string, sid: string) {
  const d = driver(id);
  if (!d.sessionLoad) throw new Error("Agen ini belum menyimpan riwayat.");
  return d.sessionLoad(cwd, sid, ctx);
}
export function killAllAgents() {
  stopAllOrchestratorRuns();
  stopAllArenaRuns();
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
  if (ctx.windowId) onceByWindow.set(runId, ctx.windowId);
  try {
    if (id === "codex") return await codexOnce(ctx, runId, cwd, prompt);
    if (id === "byok") return await byokOnce(ctx, runId, cwd, prompt, cfg);
    if (id === "acp") return await acpOnce(ctx, "acp", runId, cwd, prompt, typeof cfg?.command === "string" ? cfg.command : undefined);
    if (id === "antigravity") return await agyOnce(runId, cwd, prompt);
    useExtClaude(ctx);
    try {
      return await claude.claudeOnce(runId, cwd, prompt, cfg?.model === "default" ? "default" : "fast", ctx);
    } catch (e) {
      if (id !== "claude" && /belum terpasang/.test((e as Error).message)) {
        throw new Error("Agen ini belum bisa menjawab permintaan singkat. Pasang agen aktif atau atur BYOK untuk fitur ini.", { cause: e });
      }
      throw e;
    }
  } finally {
    onceByWindow.delete(runId);
  }
}

export function agentOnceCancel(runId: string) {
  onceByWindow.delete(runId);
  if (codexOnceCancel(runId)) return;
  if (acpOnceCancel(runId)) return;
  if (agyOnceCancel(runId)) return;
  if (byokOnceCancel(runId)) return;
  claude.claudeCancel(runId);
}

export function cancelWindowOnceRuns(winId: number) {
  for (const [runId, w] of [...onceByWindow.entries()]) {
    if (w === winId) agentOnceCancel(runId);
  }
  fimCancelWindow(winId);
}

export const agentInstall = (ctx: Ctx, id: unknown) => (NPM_PACKAGES[String(id)] ? installNpmAgent(ctx, String(id)) : installAgentPackage(ctx, String(id)));
export const agentUninstall = (ctx: Ctx, id: unknown) => (NPM_PACKAGES[String(id)] ? removeNpmAgent(ctx, String(id)) : removeAgentPackage(ctx, String(id)));
/** Masuk ke agen ACP (Gemini) lewat metode autentikasinya sendiri. */
export const agentLogin = (ctx: Ctx, id: unknown, cfg?: Record<string, unknown>) => {
  if (id !== "acp") throw new Error("Masuk untuk agen ini dilakukan lewat terminal.");
  return acpLogin(ctx, "acp", cfg?.command as string | undefined);
};

export interface AgentLogoutResult {
  ok: boolean;
  message: string;
  fallbackTerminal?: string;
}

/** Keluar dari akun agen AI (Codex, Claude Code, Antigravity, ACP, BYOK). */
export async function agentLogout(ctx: Ctx, id: unknown, cfg?: Record<string, unknown>): Promise<AgentLogoutResult> {
  const agent = String(id ?? "");
  let res: AgentLogoutResult;
  if (agent === "codex") res = await codexLogout(ctx);
  else if (agent === "claude") res = await claude.claudeLogout();
  else if (agent === "antigravity") res = await agyLogout();
  else if (agent === "acp") res = await acpLogout("acp", typeof cfg?.command === "string" ? cfg.command : undefined);
  else if (agent === "byok") res = await byokLogout(ctx, cfg);
  else throw new Error("Agen ini tidak mendukung logout.");
  recordSecurityAudit(ctx, {
    category: "agent",
    action: "agent.logout",
    target: agent,
    decision: res.ok ? "allowed" : "denied",
    detail: res.message,
  });
  return res;
}
export const agentInstalled = (ctx: Ctx, id: unknown) => installedAgent(ctx, String(id));

// Ekspor bersih helper MCP, BYOK, FIM, Diagnostics, Browser Bridge, Worktree, dan Project Rules untuk integrasi commands.ts.
export {
  byokCompact,
  fimComplete,
  fimCancel,
  fimCancelWindow,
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
  closeWindowMcp,
  listAllMcpResources,
  readMcpResource,
  listAllMcpPrompts,
  getMcpPrompt,
  getBuiltinMcpStatus,
  startBuiltinMcpHttpServer,
  stopBuiltinMcpHttpServer,
  installMcpFromGallery,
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
  listSkillsAndCommands,
  saveCustomSkillOrCommand,
  deleteCustomSkillOrCommand,
  readSkillDocument,
  listSkillMetadata,
  formatSkillsMetadataPrompt,
  previewAgentPlugin,
  installAgentPlugin,
  listInstalledPlugins,
  removeInstalledPlugin,
  defaultMcpRegistry,
  getMcpRegistries,
  sanitizeMcpRegistryConfig,
  searchMcpRegistry,
  getMcpRegistryServer,
  mapRegistryServerToConfig,
  startMcpOAuthFlow,
  revokeMcpOAuthToken,
  getMcpOAuthStatus,
  handleMcpOAuthUriCallback,
  getPendingMcpOAuthMeta,
  listProjectMemory,
  saveProjectMemory,
  deleteProjectMemory,
  readProjectMemoryContext,
  startArenaRun,
  getArenaDiff,
  cancelArenaRun,
  pickArenaWinner,
  cleanupArenaRun,
  listArenaRuns,
  runArenaTestGate,
  stopAllArenaRuns,
  startOrchestratorRun,
  listOrchestratorRuns,
  getOrchestratorDiff,
  retestOrchestratorRun,
  mergeOrchestratorRun,
  cancelOrchestratorRun,
  cleanupOrchestratorRun,
  runWorktreeTestGate,
  stopAllOrchestratorRuns,
  queueList,
  queueEnqueue,
  queueUpdate,
  queueRemove,
  queueSetPaused,
  queueClearCompleted,
  queueClearAll,
  queueNotify,
  previewSkillPack,
  installSkillPack,
};
export type {
  AgentPluginPreview,
  AgentQueueTask,
  AgentSkill,
  ArenaDiffResult,
  BrowserBridge,
  BrowserCaptureResult,
  BrowserTelemetryResult,
  CustomSkillEntry,
  FimRequest,
  FimResponse,
  InstallAgentPluginOpts,
  InstallAgentPluginResult,
  InstalledAgentPlugin,
  McpOAuthStatus,
  McpRegistryConfig,
  McpRegistryInstallPreview,
  McpRegistrySearchResult,
  McpRegistryServerEntry,
  MemoryCategory,
  OrchestratorRunView,
  ProjectMemoryEntry,
  SaveCustomSkillInput,
  SaveProjectMemoryInput,
  SkillDocumentResult,
  SkillMetadataSummary,
  SkillPackInstallResult,
  SkillPackPreview,
  SkillScriptEntry,
  TestGateReport,
  TodoItem,
  WorkspaceDiagnostic,
};
