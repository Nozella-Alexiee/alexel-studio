// Built-in Alexel Studio MCP Server (in-process + optional loopback HTTP JSON-RPC 2.0 endpoint).
// Exposes live LSP diagnostics, AST symbol search & Call Hierarchy, hybrid codebase search,
// and built-in test runner results/execution to any connected AI agent.

import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import {
  getCallHierarchy,
  getCodebaseIndexStatsAsync,
  searchCodebase,
  searchWorkspaceSymbols,
} from "../codebaseIndex";
import { detectTestFrameworks, getLastTestFailures, runBuiltInTests, type TestFramework } from "../testRunner";
import type { Ctx } from "../util";
import { getWorkspaceDiagnostics } from "./byok";
import type {
  McpPromptDef,
  McpPromptMessage,
  McpResourceContent,
  McpResourceDef,
  McpToolCallResult,
  McpToolDef,
} from "./mcp";
import { readProjectRulesContext } from "./mcp";
import { isTrustedWorkspaceOrWorktree, trustedWorktreeParent } from "./worktree";

export const BUILTIN_MCP_SERVER_ID = "alexel-builtin";
export const BUILTIN_MCP_SERVER_NAME = "Alexel Studio IDE";

export const BUILTIN_MCP_TOOLS: McpToolDef[] = [
  {
    name: "ide_diagnostics",
    description: "Get live LSP diagnostics (errors, warnings, info) for the active workspace or a specific file.",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "Optional relative or absolute file path filter." },
      },
    },
  },
  {
    name: "ide_symbol_search",
    description: "Search workspace symbols (functions, classes, methods, types) via Alexel Studio's worker AST index.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Symbol name or partial query." },
        limit: { type: "number", description: "Maximum number of results (default 30)." },
      },
      required: ["query"],
    },
  },
  {
    name: "ide_call_hierarchy",
    description: "Inspect AST incoming callers and outgoing callees for a function or method symbol.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Exact symbol name to inspect." },
        filePath: { type: "string", description: "Optional file path where the symbol is defined." },
        maxDepth: { type: "number", description: "Recursion depth (1-3, default 1)." },
      },
      required: ["symbol"],
    },
  },
  {
    name: "ide_codebase_search",
    description: "Hybrid SQLite FTS5 BM25 + AST + semantic search across the indexed workspace.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language or symbol query." },
        limit: { type: "number", description: "Maximum matching files (default 8)." },
      },
      required: ["query"],
    },
  },
  {
    name: "ide_test_results",
    description: "Return detected test frameworks and the most recent built-in test runner failures for the workspace.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ide_run_tests",
    description: "Run the workspace's built-in test suite (Vitest, Jest, Pytest, Go, Cargo) and return structured results.",
    inputSchema: {
      type: "object",
      properties: {
        framework: { type: "string", enum: ["vitest", "jest", "pytest", "go", "cargo"] },
        filePath: { type: "string", description: "Optional specific test file path." },
        testName: { type: "string", description: "Optional test name filter." },
      },
    },
  },
];

export const BUILTIN_MCP_RESOURCES: McpResourceDef[] = [
  {
    uri: "alexel://diagnostics",
    name: "Workspace LSP Diagnostics",
    description: "Live compiler and language server diagnostics across open/indexed files.",
    mimeType: "application/json",
  },
  {
    uri: "alexel://test-failures",
    name: "Latest Test Runner Failures",
    description: "Structured failure list and stack traces from the latest built-in test run.",
    mimeType: "application/json",
  },
  {
    uri: "alexel://project-rules",
    name: "Project Rules (CLAUDE.md / AGENTS.md)",
    description: "Combined workspace instruction files and coding conventions.",
    mimeType: "text/markdown",
  },
  {
    uri: "alexel://codebase-stats",
    name: "Codebase Index Statistics",
    description: "Live SQLite FTS5 + AST symbol/call-graph index metadata.",
    mimeType: "application/json",
  },
];

export const BUILTIN_MCP_PROMPTS: McpPromptDef[] = [
  {
    name: "fix_diagnostics",
    description: "Inspect live LSP diagnostics and propose minimal fixes.",
    arguments: [{ name: "file", description: "Optional file path to focus on", required: false }],
  },
  {
    name: "fix_failing_tests",
    description: "Analyze latest failing test cases and fix the root cause.",
    arguments: [],
  },
  {
    name: "review_call_hierarchy",
    description: "Trace callers and callees of a symbol before refactoring.",
    arguments: [{ name: "symbol", description: "Symbol name to inspect", required: true }],
  },
];

function jsonToolResult(value: unknown, isError = false): McpToolCallResult {
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
    isError,
  };
}

export async function callBuiltinMcpTool(
  ctx: Ctx,
  root: string | null | undefined,
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<McpToolCallResult> {
  const ws = root?.trim() || "";
  if (!ws) return jsonToolResult("No active workspace root is open.", true);
  if (ctx && !isTrustedWorkspaceOrWorktree(ctx, ws)) {
    return jsonToolResult("Workspace is not trusted. Trust the workspace folder first.", true);
  }

  try {
    switch (toolName) {
      case "ide_diagnostics": {
        const file = typeof args.file === "string" ? args.file : undefined;
        const diagnostics = getWorkspaceDiagnostics(ws, file);
        return jsonToolResult({ root: ws, count: diagnostics.length, diagnostics });
      }
      case "ide_symbol_search": {
        const query = String(args.query ?? "");
        const limit = typeof args.limit === "number" ? args.limit : 30;
        const symbols = await searchWorkspaceSymbols(ws, query, limit);
        return jsonToolResult({ query, count: symbols.length, symbols });
      }
      case "ide_call_hierarchy": {
        const symbol = String(args.symbol ?? "").trim();
        if (!symbol) return jsonToolResult("Missing required argument: symbol", true);
        const filePath = typeof args.filePath === "string" ? args.filePath : null;
        const maxDepth = typeof args.maxDepth === "number" ? args.maxDepth : 1;
        const hierarchy = await getCallHierarchy(ws, symbol, filePath, maxDepth);
        return jsonToolResult(hierarchy);
      }
      case "ide_codebase_search": {
        const query = String(args.query ?? "");
        const limit = typeof args.limit === "number" ? args.limit : 8;
        const hits = await searchCodebase(ws, query, { limit, maxSnippetChars: 1400 });
        return jsonToolResult({ query, count: hits.length, hits });
      }
      case "ide_test_results": {
        const frameworks = detectTestFrameworks(ws);
        const lastFailures = getLastTestFailures(ws);
        return jsonToolResult({ frameworks, lastFailures });
      }
      case "ide_run_tests": {
        const framework = typeof args.framework === "string" ? (args.framework as TestFramework) : undefined;
        const filePath = typeof args.filePath === "string" ? args.filePath : undefined;
        const testName = typeof args.testName === "string" ? args.testName : undefined;
        const trustedParent = trustedWorktreeParent(ctx, ws) ?? undefined;
        const res = await runBuiltInTests(ctx, ws, { framework, filePath, testName, trustedParent });
        return jsonToolResult({
          framework: res.framework,
          passed: res.passed,
          failed: res.failed,
          skipped: res.skipped,
          durationMs: res.durationMs,
          failedCases: res.cases.filter((c) => c.status === "failed").slice(0, 20),
        });
      }
      default:
        return jsonToolResult(`Unknown built-in MCP tool: ${toolName}`, true);
    }
  } catch (e) {
    return jsonToolResult(e instanceof Error ? e.message : String(e), true);
  }
}

export async function readBuiltinMcpResource(
  ctx: Ctx,
  root: string | null | undefined,
  uri: string
): Promise<McpResourceContent[]> {
  const ws = root?.trim() || "";
  if (ws && ctx && !isTrustedWorkspaceOrWorktree(ctx, ws)) {
    throw new Error("Workspace is not trusted. Trust the workspace folder first.");
  }
  switch (uri) {
    case "alexel://diagnostics": {
      const diagnostics = ws ? getWorkspaceDiagnostics(ws) : [];
      return [{ uri, mimeType: "application/json", text: JSON.stringify(diagnostics, null, 2) }];
    }
    case "alexel://test-failures": {
      const failures = ws ? getLastTestFailures(ws) : null;
      return [{ uri, mimeType: "application/json", text: JSON.stringify(failures ?? { cases: [] }, null, 2) }];
    }
    case "alexel://project-rules": {
      const text = ws ? readProjectRulesContext(ws, ctx) : "";
      return [{ uri, mimeType: "text/markdown", text: text || "(no project rules found)" }];
    }
    case "alexel://codebase-stats": {
      const stats = ws ? await getCodebaseIndexStatsAsync(ws) : null;
      return [{ uri, mimeType: "application/json", text: JSON.stringify(stats, null, 2) }];
    }
    default:
      throw new Error(`Unknown built-in MCP resource URI: ${uri}`);
  }
}

export async function getBuiltinMcpPrompt(
  ctx: Ctx,
  root: string | null | undefined,
  name: string,
  args: Record<string, string> = {}
): Promise<{ description?: string; messages: McpPromptMessage[] }> {
  const ws = root?.trim() || "";
  if (ws && ctx && !isTrustedWorkspaceOrWorktree(ctx, ws)) {
    throw new Error("Workspace is not trusted. Trust the workspace folder first.");
  }
  if (name === "fix_diagnostics") {
    const file = args.file?.trim() || undefined;
    const diags = ws ? getWorkspaceDiagnostics(ws, file) : [];
    const summary = diags.length
      ? diags.map((d) => `- ${d.file}:${d.line} [${d.severity}] ${d.message}`).join("\n")
      : "(no active diagnostics)";
    return {
      description: "Fix active LSP diagnostics",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Inspect and fix the following workspace diagnostics with minimal surgical edits:\n\n${summary}`,
          },
        },
      ],
    };
  }
  if (name === "fix_failing_tests") {
    const failures = ws ? getLastTestFailures(ws) : null;
    const summary = failures?.cases.length
      ? failures.cases.map((c) => `### ${c.name} (${c.file ?? ""}:${c.line ?? ""})\n${c.error ?? c.stack ?? "failed"}`).join("\n\n")
      : "(no recorded test failures)";
    return {
      description: "Diagnose and fix failing tests",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Analyze and fix these failing tests from ${failures?.framework ?? "the test suite"}:\n\n${summary}`,
          },
        },
      ],
    };
  }
  if (name === "review_call_hierarchy") {
    const symbol = args.symbol?.trim() || "";
    const ch = ws && symbol ? await getCallHierarchy(ws, symbol, null, 2) : null;
    return {
      description: `Review call hierarchy for ${symbol || "(symbol)"}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Before refactoring \`${symbol}\`, review its AST call hierarchy and verify all callers stay compatible:\n\n${JSON.stringify(ch, null, 2)}`,
          },
        },
      ],
    };
  }
  throw new Error(`Unknown built-in MCP prompt: ${name}`);
}

// ---------------- Loopback HTTP JSON-RPC 2.0 MCP Server ----------------

export interface BuiltinMcpEndpoint {
  url: string;
  token: string;
  port: number;
  close: () => Promise<void>;
}

let activeServer: { endpoint: BuiltinMcpEndpoint; getCtx: () => Ctx; getRoot: () => string | null } | null = null;

/**
 * Start a loopback-only (127.0.0.1) Streamable HTTP MCP JSON-RPC server secured by a per-session
 * bearer token so external MCP-capable agents can query Alexel Studio's live IDE state.
 */
export async function startBuiltinMcpHttpServer(
  getCtx: () => Ctx,
  getRoot: () => string | null
): Promise<BuiltinMcpEndpoint> {
  if (activeServer) {
    activeServer.getCtx = getCtx;
    activeServer.getRoot = getRoot;
    return activeServer.endpoint;
  }

  const token = randomBytes(24).toString("hex");
  const expectedAuth = Buffer.from(`Bearer ${token}`, "utf8");
  const server = http.createServer(async (req, res) => {
    if (req.headers.origin) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden" }));
      return;
    }
    const givenAuth = Buffer.from(typeof req.headers.authorization === "string" ? req.headers.authorization : "", "utf8");
    if (givenAuth.length !== expectedAuth.length || !timingSafeEqual(givenAuth, expectedAuth)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > 512 * 1024) {
        res.writeHead(413);
        res.end();
        return;
      }
      chunks.push(buf);
    }
    const body = Buffer.concat(chunks).toString("utf8");

    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(body) as typeof msg;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      return;
    }

    const sendOk = (result: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
    };
    const sendErr = (code: number, message: string) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } }));
    };

    try {
      const ctx = activeServer!.getCtx();
      const root = activeServer!.getRoot();
      const params = msg.params ?? {};

      switch (msg.method) {
        case "initialize":
          return sendOk({
            protocolVersion: "2024-11-05",
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: BUILTIN_MCP_SERVER_ID, version: "3.0.0" },
          });
        case "notifications/initialized":
          return sendOk({});
        case "tools/list":
          return sendOk({ tools: BUILTIN_MCP_TOOLS });
        case "tools/call": {
          const r = await callBuiltinMcpTool(ctx, root, String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
          return sendOk(r);
        }
        case "resources/list":
          return sendOk({ resources: BUILTIN_MCP_RESOURCES });
        case "resources/read": {
          const contents = await readBuiltinMcpResource(ctx, root, String(params.uri ?? ""));
          return sendOk({ contents });
        }
        case "prompts/list":
          return sendOk({ prompts: BUILTIN_MCP_PROMPTS });
        case "prompts/get": {
          const r = await getBuiltinMcpPrompt(ctx, root, String(params.name ?? ""), (params.arguments ?? {}) as Record<string, string>);
          return sendOk(r);
        }
        default:
          return sendErr(-32601, `Method not found: ${String(msg.method)}`);
      }
    } catch (e) {
      return sendErr(-32603, e instanceof Error ? e.message : String(e));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const endpoint: BuiltinMcpEndpoint = {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        activeServer = null;
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
  activeServer = { endpoint, getCtx, getRoot };
  return endpoint;
}

export function getBuiltinMcpStatus(): { running: boolean; url: string | null; tools: number; resources: number; prompts: number } {
  return {
    running: !!activeServer,
    url: activeServer?.endpoint.url ?? null,
    tools: BUILTIN_MCP_TOOLS.length,
    resources: BUILTIN_MCP_RESOURCES.length,
    prompts: BUILTIN_MCP_PROMPTS.length,
  };
}

export async function stopBuiltinMcpHttpServer(): Promise<void> {
  if (activeServer) {
    await activeServer.endpoint.close();
  }
}
