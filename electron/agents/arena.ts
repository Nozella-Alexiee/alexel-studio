// Parallel Agent Arena: jalankan 2–3 agen AI secara bersamaan pada prompt yang sama
// di Git Worktree terisolasi, streaming progres side-by-side, bandingkan diff,
// gabungkan pemenang dengan 1 klik, dan bersihkan worktree lain secara otomatis.

import fs from "node:fs";
import { git, validRef } from "../git";
import { gitEnv, isTrustedWorkspace, runCapture, type Ctx } from "../util";
import { agentClose, agentSend, type AgentId } from "./index";
import { createAgentWorktree, diffAgentWorktree, mergeAgentWorktree, removeAgentWorktree, type WorktreeInfo } from "./worktree";
import { runWorktreeTestGate, type TestGateReport } from "./orchestrator";
import { cancelBuiltInTests, type TestFramework } from "../testRunner";

export interface ArenaContender {
  agent: AgentId;
  sessionKey: string;
  worktree: WorktreeInfo;
  status: "running" | "done" | "error" | "cancelled";
  output: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface ArenaRun {
  id: string;
  repoDir: string;
  prompt: string;
  createdAt: number;
  winner?: AgentId | null;
  contenders: Record<string, ArenaContender>;
}

export interface ArenaDiffResult {
  agent: AgentId;
  branch: string;
  dirty: string[];
  committed: string[];
  stat: string;
  patch: string;
  hasChanges: boolean;
}

const MAX_RETAINED_COMPLETED_RUNS = 50;
const runs = new Map<string, ArenaRun>();
const runWindowIds = new Map<string, number | undefined>();
const pickingRuns = new Set<string>();

function isCompletedArenaRun(r: ArenaRun): boolean {
  return !Object.values(r.contenders).some((c) => c.status === "running");
}

function pruneCompletedArenaRuns(): void {
  const completed = [...runs.values()]
    .filter((r) => isCompletedArenaRun(r) && !pickingRuns.has(r.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  while (completed.length > MAX_RETAINED_COMPLETED_RUNS) {
    const oldest = completed.shift()!;
    runs.delete(oldest.id);
    runWindowIds.delete(oldest.id);
  }
}

function summarizeStreamLine(raw: string): { text?: string; error?: string } {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const content = (obj.message as { content?: unknown[] }).content;
      if (Array.isArray(content)) {
        const texts = content
          .filter((c): c is { type: string; text?: string } => !!c && typeof c === "object" && (c as { type?: string }).type === "text")
          .map((c) => c.text ?? "")
          .filter(Boolean);
        if (texts.length) return { text: texts.join("") };
      }
    }
    if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
      const ev = obj.event as { delta?: { type?: string; text?: string } };
      if (ev.delta?.type === "text_delta" && ev.delta.text) return { text: ev.delta.text };
    }
    if (obj.type === "result" && obj.is_error) {
      return { error: typeof obj.result === "string" ? obj.result : "Agen gagal menjalankan tugas." };
    }
  } catch {
    /* bukan JSON */
  }
  return {};
}

export function listArenaRuns(): {
  id: string;
  repoDir: string;
  prompt: string;
  createdAt: number;
  winner: AgentId | null;
  contenders: (Omit<ArenaContender, "worktree"> & { branch: string; worktreePath: string })[];
}[] {
  return [...runs.values()].map((r) => ({
    id: r.id,
    repoDir: r.repoDir,
    prompt: r.prompt,
    createdAt: r.createdAt,
    winner: r.winner ?? null,
    contenders: Object.values(r.contenders).map(({ worktree, ...rest }) => ({
      ...rest,
      branch: worktree.branch,
      worktreePath: worktree.path,
    })),
  }));
}

export async function startArenaRun(
  ctx: Ctx,
  opts: {
    repoDir: string;
    prompt: string;
    agents: AgentId[];
    mode?: string;
    modelOverrides?: Partial<Record<AgentId, string>>;
  }
): Promise<{
  runId: string;
  contenders: { agent: AgentId; branch: string; worktreePath: string }[];
}> {
  if (!opts.repoDir || !isTrustedWorkspace(ctx, opts.repoDir)) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk memakai Agent Arena.");
  }
  const prompt = opts.prompt.trim();
  if (!prompt) throw new Error("Prompt Agent Arena tidak boleh kosong.");
  const uniqueAgents = [...new Set(opts.agents)].slice(0, 3);
  if (uniqueAgents.length < 2) {
    throw new Error("Pilih minimal 2 agen berbeda untuk dibandingkan di Agent Arena.");
  }

function arenaAgentMode(agent: AgentId, override?: string): string {
  if (override) return override;
  if (agent === "codex") return "workspace-write";
  if (agent === "antigravity") return "accept-edits";
  return "acceptEdits";
}

  const runId = `arena-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const createdWorktrees: WorktreeInfo[] = [];
  const contenders: Record<string, ArenaContender> = {};

  try {
    for (const agent of uniqueAgents) {
      const wt = await createAgentWorktree(ctx, opts.repoDir, `arena-${agent}`);
      createdWorktrees.push(wt);
      const sessionKey = `${runId}-${agent}`;
      contenders[agent] = {
        agent,
        sessionKey,
        worktree: wt,
        status: "running",
        output: "",
        startedAt: Date.now(),
      };
    }
  } catch (e) {
    for (const wt of createdWorktrees) {
      await removeAgentWorktree(opts.repoDir, wt.path, wt.branch, true).catch(() => {});
    }
    throw e;
  }

  const run: ArenaRun = {
    id: runId,
    repoDir: opts.repoDir,
    prompt,
    createdAt: Date.now(),
    winner: null,
    contenders,
  };
  runs.set(runId, run);
  runWindowIds.set(runId, ctx.windowId);
  pruneCompletedArenaRuns();

  const arenaCtx: Ctx = {
    ...ctx,
    emit: (event, payload) => {
      if (event === "agent-event") {
        const p = payload as { run_id?: string; line?: string };
        const contender = Object.values(run.contenders).find((c) => c.sessionKey === p.run_id);
        if (contender && p.line) {
          const parsed = summarizeStreamLine(p.line);
          if (parsed.text) {
            contender.output = (contender.output + parsed.text).slice(-40_000);
          }
          if (parsed.error) {
            contender.status = "error";
            contender.error = parsed.error;
          }
          ctx.emit("arena-event", {
            runId,
            agent: contender.agent,
            line: p.line,
            output: contender.output,
            status: contender.status,
          });
        }
      } else if (event === "agent-done") {
        const p = payload as { run_id?: string; code?: number; error?: string };
        const contender = Object.values(run.contenders).find((c) => c.sessionKey === p.run_id);
        if (contender) {
          contender.finishedAt = Date.now();
          if (contender.status === "running") {
            contender.status = p.code === 0 || !p.error ? "done" : "error";
            if (p.error) contender.error = p.error;
          }
          ctx.emit("arena-done", {
            runId,
            agent: contender.agent,
            status: contender.status,
            error: contender.error ?? null,
          });
          pruneCompletedArenaRuns();
        }
      }
      ctx.emit(event, payload);
    },
  };

  for (const agent of uniqueAgents) {
    const c = contenders[agent];
    const cfg: Record<string, unknown> = {
      cwd: c.worktree.path,
      mode: arenaAgentMode(agent, opts.mode),
      ...(opts.modelOverrides?.[agent] ? { model: opts.modelOverrides[agent] } : {}),
    };
    Promise.resolve(agentSend(arenaCtx, agent, c.sessionKey, cfg, [{ type: "text", text: prompt }])).catch((err: unknown) => {
      c.status = "error";
      c.error = err instanceof Error ? err.message : String(err);
      c.finishedAt = Date.now();
      ctx.emit("arena-done", { runId, agent: c.agent, status: "error", error: c.error });
    });
  }

  return {
    runId,
    contenders: uniqueAgents.map((a) => ({
      agent: a,
      branch: contenders[a].worktree.branch,
      worktreePath: contenders[a].worktree.path,
    })),
  };
}

export async function getArenaDiff(runId: string, agentId: AgentId): Promise<ArenaDiffResult> {
  const run = runs.get(runId);
  const c = run?.contenders[agentId];
  if (!run || !c) throw new Error("Sesi Agent Arena tidak ditemukan.");
  const summary = await diffAgentWorktree(c.worktree.path, c.worktree.baseBranch);
  let patch = "";
  if (fs.existsSync(c.worktree.path) && validRef(c.worktree.baseBranch)) {
    const r = await runCapture("git", ["diff", c.worktree.baseBranch], { cwd: c.worktree.path, env: gitEnv(), timeoutMs: 20_000 });
    patch = r.stdout;
  }
  if (!patch.trim() && summary.dirty.length) {
    patch = await git(c.worktree.path, ["status", "--short"], "Status worktree arena").catch(() => "");
  }
  return {
    agent: agentId,
    branch: c.worktree.branch,
    dirty: summary.dirty,
    committed: summary.committed,
    stat: summary.stat,
    patch: patch.slice(0, 120_000),
    hasChanges: summary.hasChanges,
  };
}

export function cancelArenaRun(runId: string): boolean {
  const run = runs.get(runId);
  if (!run) return false;
  const winId = runWindowIds.get(runId);
  for (const c of Object.values(run.contenders)) {
    agentClose(c.agent, c.sessionKey, winId);
    cancelBuiltInTests(c.worktree.path);
    if (c.status === "running") {
      c.status = "cancelled";
      c.finishedAt = Date.now();
    }
  }
  return true;
}

/** Gabungkan worktree pemenang ke branch utama, lalu bersihkan semua worktree yang kalah secara otomatis. */
export async function pickArenaWinner(
  ctx: Ctx,
  runId: string,
  winnerAgentId: AgentId
): Promise<{ ok: boolean; conflicts: boolean; output: string; cleanedLosers: AgentId[] }> {
  if (!ctx) throw new Error("Context dibutuhkan.");
  const run = runs.get(runId);
  const winner = run?.contenders[winnerAgentId];
  if (!run || !winner) throw new Error("Kandidat pemenang Arena tidak ditemukan.");
  if (pickingRuns.has(runId)) throw new Error("Penggabungan pemenang Arena sedang berlangsung.");

  pickingRuns.add(runId);
  try {
    const winId = runWindowIds.get(runId) ?? ctx.windowId;
    for (const c of Object.values(run.contenders)) {
      agentClose(c.agent, c.sessionKey, winId);
      cancelBuiltInTests(c.worktree.path);
    }

    const mergeRes = await mergeAgentWorktree(
      run.repoDir,
      winner.worktree.path,
      winner.worktree.branch,
      winner.worktree.baseBranch,
      ctx
    );

    const cleanedLosers: AgentId[] = [];
    if (mergeRes.ok && !mergeRes.conflicts) {
      for (const c of Object.values(run.contenders)) {
        if (c.agent === winnerAgentId) continue;
        await removeAgentWorktree(run.repoDir, c.worktree.path, c.worktree.branch, true, ctx).catch(() => {});
        cleanedLosers.push(c.agent);
      }
      await removeAgentWorktree(run.repoDir, winner.worktree.path, winner.worktree.branch, true, ctx).catch(() => {});
      run.winner = winnerAgentId;
      runs.delete(runId);
      runWindowIds.delete(runId);
    }

    return { ...mergeRes, cleanedLosers };
  } finally {
    pickingRuns.delete(runId);
  }
}

export async function cleanupArenaRun(runId: string): Promise<boolean> {
  const run = runs.get(runId);
  if (!run) return false;
  cancelArenaRun(runId);
  for (const c of Object.values(run.contenders)) {
    await removeAgentWorktree(run.repoDir, c.worktree.path, c.worktree.branch, true).catch(() => {});
  }
  runs.delete(runId);
  runWindowIds.delete(runId);
  return true;
}

/** Stop all active Arena contender agents and test runners (used on app quit). */
export function stopAllArenaRuns(): void {
  for (const id of [...runs.keys()]) {
    cancelArenaRun(id);
  }
  pruneCompletedArenaRuns();
}

/** Run automated Test-Gate verification inside a specific Arena contender's isolated worktree. */
export async function runArenaTestGate(
  ctx: Ctx,
  runId: string,
  agentId: AgentId,
  framework?: TestFramework
): Promise<TestGateReport> {
  const run = runs.get(runId);
  const c = run?.contenders[agentId];
  if (!run || !c) throw new Error("Sesi Agent Arena tidak ditemukan.");
  return runWorktreeTestGate(ctx, run.repoDir, c.worktree.path, { framework });
}

/** Khusus unit test: registrasikan run buatan untuk menguji lifecycle diff/merge/cleanup worktree. */
export function _registerTestArenaRun(run: ArenaRun): void {
  runs.set(run.id, run);
}
