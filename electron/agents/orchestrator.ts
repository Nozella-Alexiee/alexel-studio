// Autonomous Multi-Agent Orchestrator v2:
// Runs background coding agents inside isolated Git Worktrees and executes an automated
// Test-Gate (Vitest / Jest / Pytest / Go / Cargo) inside the worktree before proposing merge to main.

import fs from "node:fs";
import { git, validRef } from "../git";
import { cancelBuiltInTests, detectTestFrameworks, runBuiltInTests, type TestCaseResult, type TestFramework, type TestRunResult } from "../testRunner";
import { gitEnv, isTrustedWorkspace, runCapture, type Ctx } from "../util";
import { agentClose, agentSend, type AgentId } from "./index";
import { createAgentWorktree, diffAgentWorktree, mergeAgentWorktree, removeAgentWorktree, type WorktreeInfo } from "./worktree";

export type OrchestratorStatus =
  | "queued"
  | "running"
  | "testing"
  | "ready_to_merge"
  | "test_failed"
  | "merged"
  | "error"
  | "cancelled";

export interface TestGateReport {
  status: "passed" | "failed" | "skipped";
  framework: TestFramework | null;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  summary: string;
  failedCases: TestCaseResult[];
  ranAt: number;
}

export interface OrchestratorRun {
  id: string;
  repoDir: string;
  prompt: string;
  agent: AgentId;
  sessionKey: string;
  worktree: WorktreeInfo;
  status: OrchestratorStatus;
  output: string;
  error?: string;
  requireTestGate: boolean;
  testFramework?: TestFramework;
  testGate: TestGateReport | null;
  createdAt: number;
  finishedAt?: number;
}

export interface OrchestratorRunView extends Omit<OrchestratorRun, "worktree"> {
  branch: string;
  baseBranch: string;
  worktreePath: string;
}

export type TestGateRunner = (
  ctx: Ctx,
  worktreePath: string,
  opts?: { framework?: TestFramework }
) => Promise<TestRunResult>;

const MAX_RETAINED_COMPLETED_RUNS = 50;
const orchestratorRuns = new Map<string, OrchestratorRun>();
const runWindowIds = new Map<string, number | undefined>();
const runEmitters = new Map<string, () => void>();
const activeTests = new Map<string, Promise<unknown>>();
const mergingRuns = new Set<string>();

function isTerminalRunStatus(status: OrchestratorStatus): boolean {
  return status === "merged" || status === "error" || status === "cancelled";
}

function pruneCompletedOrchestratorRuns(): void {
  const completed = [...orchestratorRuns.values()]
    .filter((r) => isTerminalRunStatus(r.status) && !mergingRuns.has(r.id))
    .sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt));
  while (completed.length > MAX_RETAINED_COMPLETED_RUNS) {
    const oldest = completed.shift()!;
    orchestratorRuns.delete(oldest.id);
    runWindowIds.delete(oldest.id);
    runEmitters.delete(oldest.id);
  }
}

function toView(r: OrchestratorRun): OrchestratorRunView {
  const { worktree, ...rest } = r;
  return {
    ...rest,
    branch: worktree.branch,
    baseBranch: worktree.baseBranch,
    worktreePath: worktree.path,
  };
}

/** Run automated Test-Gate inside an isolated worktree directory (Vitest, Jest, Pytest, Go, Cargo). */
export async function runWorktreeTestGate(
  ctx: Ctx,
  repoDir: string,
  worktreePath: string,
  opts?: { framework?: TestFramework; testRunner?: TestGateRunner }
): Promise<TestGateReport> {
  if (!isTrustedWorkspace(ctx, repoDir)) {
    throw new Error("Workspace must be trusted before running Test-Gate.");
  }
  const detected = detectTestFrameworks(worktreePath);
  const framework = opts?.framework ?? detected[0]?.framework ?? null;
  if (!framework && !opts?.testRunner) {
    return {
      status: "skipped",
      framework: null,
      passed: 0,
      failed: 0,
      skipped: 0,
      durationMs: 0,
      summary: "No supported test framework detected (Vitest, Jest, Pytest, Go, Cargo).",
      failedCases: [],
      ranAt: Date.now(),
    };
  }

  try {
    const runner = opts?.testRunner ?? ((c, dir, o) => runBuiltInTests(c, dir, { ...o, trustedParent: repoDir }));
    const res = await runner(ctx, worktreePath, framework ? { framework } : undefined);
    const failedCases = res.cases.filter((c) => c.status === "failed");
    const passedGate = !res.cancelled && res.failed === 0;
    return {
      status: passedGate ? "passed" : "failed",
      framework: res.framework,
      passed: res.passed,
      failed: res.failed,
      skipped: res.skipped,
      durationMs: res.durationMs,
      summary: passedGate
        ? `${res.framework}: ${res.passed} passed${res.skipped ? `, ${res.skipped} skipped` : ""} (${res.durationMs}ms)`
        : `${res.framework}: ${res.failed} failed, ${res.passed} passed (${res.durationMs}ms)`,
      failedCases: failedCases.slice(0, 20),
      ranAt: Date.now(),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      status: "failed",
      framework,
      passed: 0,
      failed: 1,
      skipped: 0,
      durationMs: 0,
      summary: `Test-Gate error: ${msg}`,
      failedCases: [{ name: "Test-Gate", status: "failed", error: msg }],
      ranAt: Date.now(),
    };
  }
}

function defaultModeFor(agent: AgentId, override?: string): string {
  if (override) return override;
  if (agent === "codex") return "workspace-write";
  if (agent === "antigravity") return "accept-edits";
  return "acceptEdits";
}

function extractTextFromAgentLine(raw: string): string {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
      const delta = (obj.event as { delta?: { type?: string; text?: string } }).delta;
      if (delta?.type === "text_delta" && delta.text) return delta.text;
    }
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const content = (obj.message as { content?: { type: string; text?: string }[] }).content;
      if (Array.isArray(content)) return content.filter((c) => c.type === "text" && c.text).map((c) => c.text).join("");
    }
  } catch {
    /* ignore non-JSON lines */
  }
  return "";
}

export function listOrchestratorRuns(): OrchestratorRunView[] {
  return [...orchestratorRuns.values()].sort((a, b) => b.createdAt - a.createdAt).map(toView);
}

/**
 * Start a background worktree agent task that automatically runs Test-Gate verification
 * when the agent completes, before marking the run ready to merge into the main branch.
 */
export async function startOrchestratorRun(
  ctx: Ctx,
  opts: {
    repoDir: string;
    prompt: string;
    agent: AgentId;
    label?: string;
    mode?: string;
    model?: string;
    requireTestGate?: boolean;
    testFramework?: TestFramework;
    /** Optional test hooks for deterministic unit testing. */
    agentExecutor?: (wtPath: string, run: OrchestratorRun) => Promise<void>;
    testRunner?: TestGateRunner;
  }
): Promise<OrchestratorRunView> {
  if (!opts.repoDir || !isTrustedWorkspace(ctx, opts.repoDir)) {
    throw new Error("Workspace belum dipercaya. Percayai folder terlebih dahulu untuk menjalankan Orchestrator.");
  }
  const prompt = opts.prompt.trim();
  if (!prompt) throw new Error("Prompt tugas tidak boleh kosong.");

  const wt = await createAgentWorktree(ctx, opts.repoDir, opts.label || `orch-${opts.agent}`);
  const id = `orch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const sessionKey = id;

  const run: OrchestratorRun = {
    id,
    repoDir: opts.repoDir,
    prompt,
    agent: opts.agent,
    sessionKey,
    worktree: wt,
    status: "running",
    output: "",
    requireTestGate: opts.requireTestGate !== false,
    testFramework: opts.testFramework,
    testGate: null,
    createdAt: Date.now(),
  };
  orchestratorRuns.set(id, run);
  runWindowIds.set(id, ctx.windowId);
  pruneCompletedOrchestratorRuns();

  const emitUpdate = () => ctx.emit("orchestrator-event", toView(run));
  runEmitters.set(id, emitUpdate);
  emitUpdate();

  const finalizeAfterAgent = async () => {
    if (run.status === "cancelled" || run.status === "error") {
      run.finishedAt = Date.now();
      emitUpdate();
      return;
    }
    if (run.requireTestGate) {
      run.status = "testing";
      emitUpdate();
      const testPromise = runWorktreeTestGate(ctx, run.repoDir, run.worktree.path, {
        framework: run.testFramework,
        testRunner: opts.testRunner,
      });
      activeTests.set(id, testPromise);
      let report: TestGateReport;
      try {
        report = await testPromise;
      } finally {
        if (activeTests.get(id) === testPromise) activeTests.delete(id);
      }
      if ((run.status as OrchestratorStatus) === "cancelled") {
        run.finishedAt = Date.now();
        emitUpdate();
        return;
      }
      run.testGate = report;
      run.status = report.status === "failed" ? "test_failed" : "ready_to_merge";
    } else {
      run.status = "ready_to_merge";
    }
    run.finishedAt = Date.now();
    emitUpdate();
  };

  if (opts.agentExecutor) {
    void Promise.resolve(opts.agentExecutor(wt.path, run))
      .then(() => finalizeAfterAgent())
      .catch((err: unknown) => {
        run.status = "error";
        run.error = err instanceof Error ? err.message : String(err);
        run.finishedAt = Date.now();
        emitUpdate();
      });
    return toView(run);
  }

  const scopedCtx: Ctx = {
    ...ctx,
    emit: (event, payload) => {
      if (event === "agent-event") {
        const p = payload as { run_id?: string; line?: string };
        if (p.run_id === sessionKey && p.line) {
          const text = extractTextFromAgentLine(p.line);
          if (text) {
            run.output = (run.output + text).slice(-40_000);
            emitUpdate();
          }
        }
      } else if (event === "agent-done") {
        const p = payload as { run_id?: string; code?: number; error?: string };
        if (p.run_id === sessionKey) {
          if (p.error || (typeof p.code === "number" && p.code !== 0)) {
            run.status = "error";
            run.error = p.error || `Agent exited with code ${p.code}`;
          }
          void finalizeAfterAgent();
        }
      }
      ctx.emit(event, payload);
    },
  };

  const cfg: Record<string, unknown> = {
    cwd: wt.path,
    mode: defaultModeFor(opts.agent, opts.mode),
    ...(opts.model ? { model: opts.model } : {}),
  };
  void Promise.resolve(agentSend(scopedCtx, opts.agent, sessionKey, cfg, [{ type: "text", text: prompt }])).catch((err: unknown) => {
    run.status = "error";
    run.error = err instanceof Error ? err.message : String(err);
    run.finishedAt = Date.now();
    emitUpdate();
  });

  return toView(run);
}

export async function retestOrchestratorRun(
  ctx: Ctx,
  runId: string,
  opts?: { framework?: TestFramework; testRunner?: TestGateRunner }
): Promise<OrchestratorRunView> {
  const run = orchestratorRuns.get(runId);
  if (!run) throw new Error("Tugas Orchestrator tidak ditemukan.");
  if (run.status === "merged" || run.status === "running" || run.status === "testing" || run.status === "cancelled" || run.status === "queued") {
    throw new Error(`Tidak dapat menjalankan ulang Test-Gate pada status '${run.status}'.`);
  }
  if (!fs.existsSync(run.worktree.path)) {
    throw new Error("Folder worktree untuk tugas Orchestrator ini sudah tidak ada.");
  }
  run.status = "testing";
  ctx.emit("orchestrator-event", toView(run));
  const testPromise = runWorktreeTestGate(ctx, run.repoDir, run.worktree.path, {
    framework: opts?.framework ?? run.testFramework,
    testRunner: opts?.testRunner,
  });
  activeTests.set(runId, testPromise);
  let report: TestGateReport;
  try {
    report = await testPromise;
  } finally {
    if (activeTests.get(runId) === testPromise) activeTests.delete(runId);
  }
  if ((run.status as OrchestratorStatus) === "cancelled") {
    ctx.emit("orchestrator-event", toView(run));
    return toView(run);
  }
  run.testGate = report;
  run.status = report.status === "failed" ? "test_failed" : "ready_to_merge";
  ctx.emit("orchestrator-event", toView(run));
  return toView(run);
}

export async function getOrchestratorDiff(runId: string): Promise<{
  branch: string;
  dirty: string[];
  committed: string[];
  stat: string;
  patch: string;
  hasChanges: boolean;
}> {
  const run = orchestratorRuns.get(runId);
  if (!run) throw new Error("Tugas Orchestrator tidak ditemukan.");
  const summary = await diffAgentWorktree(run.worktree.path, run.worktree.baseBranch);
  let patch = "";
  if (fs.existsSync(run.worktree.path) && validRef(run.worktree.baseBranch)) {
    const r = await runCapture("git", ["diff", run.worktree.baseBranch], { cwd: run.worktree.path, env: gitEnv(), timeoutMs: 20_000 });
    patch = r.stdout;
  }
  if (!patch.trim() && summary.dirty.length) {
    patch = await git(run.worktree.path, ["status", "--short"], "Status worktree").catch(() => "");
  }
  return {
    branch: run.worktree.branch,
    dirty: summary.dirty,
    committed: summary.committed,
    stat: summary.stat,
    patch: patch.slice(0, 120_000),
    hasChanges: summary.hasChanges,
  };
}

/** Merge a verified worktree run into main. Blocks automatically when Test-Gate failed unless explicitly bypassed. */
export async function mergeOrchestratorRun(
  ctx: Ctx,
  runId: string,
  opts?: { forceBypassTestGate?: boolean }
): Promise<{ ok: boolean; conflicts: boolean; output: string }> {
  const run = orchestratorRuns.get(runId);
  if (!run) throw new Error("Tugas Orchestrator tidak ditemukan.");
  if (run.status === "queued" || run.status === "running") {
    throw new Error("Agen Orchestrator masih berjalan; tunggu sampai selesai sebelum merge.");
  }
  if (run.status === "testing") {
    throw new Error("Test-Gate sedang berjalan; tunggu sampai selesai sebelum merge.");
  }
  if (run.status === "merged") {
    throw new Error("Tugas Orchestrator ini sudah digabungkan sebelumnya.");
  }
  if (run.status === "cancelled") {
    throw new Error("Tugas Orchestrator telah dibatalkan dan tidak dapat digabungkan.");
  }
  if (mergingRuns.has(runId)) {
    throw new Error("Proses merge untuk tugas Orchestrator ini sedang berlangsung.");
  }
  if (run.requireTestGate && !opts?.forceBypassTestGate) {
    if (!run.testGate) {
      throw new Error("Test-Gate belum dijalankan untuk worktree ini. Jalankan verifikasi test terlebih dahulu.");
    }
    if (run.testGate.status === "failed") {
      throw new Error(`Merge diblokir oleh Test-Gate (${run.testGate.summary}). Perbaiki test atau paksa merge secara eksplisit.`);
    }
  }
  mergingRuns.add(runId);
  try {
    const merged = await mergeAgentWorktree(run.repoDir, run.worktree.path, run.worktree.branch, run.worktree.baseBranch, ctx);
    if (merged.ok) {
      run.status = "merged";
      run.finishedAt = Date.now();
      await removeAgentWorktree(run.repoDir, run.worktree.path, run.worktree.branch, true, ctx).catch(() => {});
      ctx.emit("orchestrator-event", toView(run));
      pruneCompletedOrchestratorRuns();
    }
    return merged;
  } finally {
    mergingRuns.delete(runId);
  }
}

export function cancelOrchestratorRun(runId: string): boolean {
  const run = orchestratorRuns.get(runId);
  if (!run) return false;
  if (run.status === "running" || run.status === "queued" || run.status === "testing") {
    if (run.status === "running" || run.status === "queued") {
      agentClose(run.agent, run.sessionKey, runWindowIds.get(runId));
    }
    if (run.status === "testing") {
      cancelBuiltInTests(run.worktree.path);
    }
    run.status = "cancelled";
    run.finishedAt = Date.now();
    runEmitters.get(runId)?.();
  }
  return true;
}

export async function cleanupOrchestratorRun(runId: string): Promise<boolean> {
  const run = orchestratorRuns.get(runId);
  if (!run) return false;
  cancelOrchestratorRun(runId);
  const pendingTest = activeTests.get(runId);
  if (pendingTest) {
    await Promise.race([pendingTest.catch(() => {}), new Promise<void>((r) => setTimeout(r, 3_000))]);
  }
  await removeAgentWorktree(run.repoDir, run.worktree.path, run.worktree.branch, true).catch(() => {});
  orchestratorRuns.delete(runId);
  runWindowIds.delete(runId);
  runEmitters.delete(runId);
  return true;
}

/** Stop all active orchestrator agents and test runners (used on app quit). */
export function stopAllOrchestratorRuns(): void {
  for (const id of [...orchestratorRuns.keys()]) {
    cancelOrchestratorRun(id);
  }
  pruneCompletedOrchestratorRuns();
}
