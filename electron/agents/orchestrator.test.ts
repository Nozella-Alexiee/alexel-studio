import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setWorkspaceDiagnostics } from "./byok";
import {
  BUILTIN_MCP_SERVER_ID,
  callBuiltinMcpTool,
  getBuiltinMcpPrompt,
  readBuiltinMcpResource,
  startBuiltinMcpHttpServer,
  stopBuiltinMcpHttpServer,
} from "./builtinMcp";
import { connectMcpServer, listAllMcpPrompts, listAllMcpResources, listAllMcpTools } from "./mcp";
import {
  cleanupOrchestratorRun,
  getOrchestratorDiff,
  listOrchestratorRuns,
  mergeOrchestratorRun,
  retestOrchestratorRun,
  startOrchestratorRun,
} from "./orchestrator";
import { indexWorkspace, setCodebaseUserData, stopCodebaseWorker } from "../codebaseIndex";
import type { Ctx } from "../util";

const temps: string[] = [];

function makeTemp(prefix = "alexel-orch-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function makeCtx(userData: string, trustedFolders: string[]): Ctx {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders }), "utf8");
  return {
    userData,
    windowId: 1,
    emit: () => {},
    trash: async () => {},
    reveal: () => {},
  };
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@alexel.dev"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Alexel Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Demo\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

async function waitForStatus(runId: string, expected: string[], timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = listOrchestratorRuns().find((x) => x.id === runId);
    if (r && expected.includes(r.status)) return r;
    await new Promise((res) => setTimeout(res, 25));
  }
  return listOrchestratorRuns().find((x) => x.id === runId);
}

afterEach(async () => {
  await stopBuiltinMcpHttpServer();
  stopCodebaseWorker();
  setCodebaseUserData(null);
  for (const r of listOrchestratorRuns()) {
    await cleanupOrchestratorRun(r.id).catch(() => {});
  }
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("Phase 3: Autonomous Multi-Agent Orchestrator v2 & Full MCP (Resources, Prompts, Built-in IDE Server)", () => {
  it("exposes live LSP diagnostics, AST symbols, call hierarchy, resources, and prompts via built-in MCP (in-process & HTTP)", async () => {
    const ws = makeTemp("alexel-mcpws-");
    const ud = makeTemp("alexel-mcpud-");
    setCodebaseUserData(ud);
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, "src/math.ts"),
      "export function square(n: number) { return n * n; }\nexport function sumSquares(a: number, b: number) { return square(a) + square(b); }\n",
      "utf8"
    );
    fs.writeFileSync(path.join(ws, "CLAUDE.md"), "Always keep functions pure.\n", "utf8");
    await indexWorkspace(ws, { force: true });

    setWorkspaceDiagnostics(ws, [{ file: "src/math.ts", line: 1, severity: "error", message: "Unused parameter" }]);
    const ctx = makeCtx(ud, [ws]);

    // In-process discovery includes built-in IDE MCP tools, resources, prompts
    const toolsRes = await listAllMcpTools(ctx, ws, { includeBuiltin: true });
    expect(toolsRes.tools.some((t) => t.serverId === BUILTIN_MCP_SERVER_ID && t.tool.name === "ide_diagnostics")).toBe(true);
    expect(toolsRes.tools.some((t) => t.serverId === BUILTIN_MCP_SERVER_ID && t.tool.name === "ide_call_hierarchy")).toBe(true);

    const resList = await listAllMcpResources(ctx, ws);
    expect(resList.resources.some((r) => r.resource.uri === "alexel://diagnostics")).toBe(true);

    const promptList = await listAllMcpPrompts(ctx, ws);
    expect(promptList.prompts.some((p) => p.prompt.name === "fix_diagnostics")).toBe(true);

    // Direct built-in calls
    const diagCall = await callBuiltinMcpTool(ctx, ws, "ide_diagnostics", { file: "src/math.ts" });
    expect(diagCall.isError).toBe(false);
    expect(diagCall.content[0]?.text).toContain("Unused parameter");

    const chCall = await callBuiltinMcpTool(ctx, ws, "ide_call_hierarchy", { symbol: "square" });
    expect(chCall.content[0]?.text).toContain("sumSquares");

    const rulesRes = await readBuiltinMcpResource(ctx, ws, "alexel://project-rules");
    expect(rulesRes[0]?.text).toContain("Always keep functions pure");

    const fixPrompt = await getBuiltinMcpPrompt(ctx, ws, "fix_diagnostics", { file: "src/math.ts" });
    expect(fixPrompt.messages[0]?.content.text).toContain("Unused parameter");

    // Loopback HTTP JSON-RPC 2.0 MCP Server + connectMcpServer round-trip (tools + resources + prompts)
    const endpoint = await startBuiltinMcpHttpServer(() => ctx, () => ws);
    const client = await connectMcpServer({
      id: "builtin-http-test",
      name: "Built-in HTTP Test",
      transport: "http",
      enabled: true,
      url: endpoint.url,
      headers: { Authorization: `Bearer ${endpoint.token}` },
    });
    try {
      const remoteTools = await client.listTools();
      expect(remoteTools.map((t) => t.name)).toContain("ide_symbol_search");

      const symResult = await client.callTool("ide_symbol_search", { query: "sumSquares" });
      expect(symResult.content[0]?.text).toContain("sumSquares");

      const remoteResources = await client.listResources();
      expect(remoteResources.map((r) => r.uri)).toContain("alexel://diagnostics");

      const diagResource = await client.readResource("alexel://diagnostics");
      expect(diagResource[0]?.text).toContain("Unused parameter");

      const remotePrompts = await client.listPrompts();
      expect(remotePrompts.map((p) => p.name)).toContain("review_call_hierarchy");

      const pRes = await client.getPrompt("review_call_hierarchy", { symbol: "square" });
      expect(pRes.messages[0]?.content.text).toContain("sumSquares");
    } finally {
      client.close();
    }
  });

  it("blocks merge when Test-Gate fails and merges cleanly into main once Test-Gate passes", async () => {
    const repo = makeTemp("alexel-orch-repo-");
    const ud = makeTemp("alexel-orch-ud-");
    initGitRepo(repo);
    const ctx = makeCtx(ud, [repo]);

    // 1. Start background worktree run whose Test-Gate initially fails
    const run = await startOrchestratorRun(ctx, {
      repoDir: repo,
      prompt: "Add feature file",
      agent: "claude",
      requireTestGate: true,
      agentExecutor: async (wtPath) => {
        fs.writeFileSync(path.join(wtPath, "feature.txt"), "v3 orchestrator feature\n", "utf8");
      },
      testRunner: async () => ({
        framework: "vitest",
        passed: 3,
        failed: 1,
        skipped: 0,
        durationMs: 42,
        cases: [{ name: "should validate edge case", status: "failed", error: "Expected 2 to be 3" }],
        rawOutput: "FAIL",
      }),
    });

    const failedState = await waitForStatus(run.id, ["test_failed"]);
    expect(failedState?.status).toBe("test_failed");
    expect(failedState?.testGate?.status).toBe("failed");

    const diff = await getOrchestratorDiff(run.id);
    expect(diff.hasChanges).toBe(true);

    // Merge MUST be blocked by Test-Gate
    await expect(mergeOrchestratorRun(ctx, run.id)).rejects.toThrow(/Test-Gate/i);
    expect(fs.existsSync(path.join(repo, "feature.txt"))).toBe(false);

    // 2. Re-run Test-Gate with passing result -> transitions to ready_to_merge
    const retested = await retestOrchestratorRun(ctx, run.id, {
      testRunner: async () => ({
        framework: "vitest",
        passed: 4,
        failed: 0,
        skipped: 0,
        durationMs: 30,
        cases: [{ name: "should validate edge case", status: "passed" }],
        rawOutput: "PASS",
      }),
    });
    expect(retested.status).toBe("ready_to_merge");
    expect(retested.testGate?.status).toBe("passed");

    // 3. Merge into main succeeds and cleans up worktree
    const merged = await mergeOrchestratorRun(ctx, run.id);
    expect(merged.ok).toBe(true);
    expect(merged.conflicts).toBe(false);
    expect(fs.readFileSync(path.join(repo, "feature.txt"), "utf8")).toContain("v3 orchestrator feature");
  });
});
