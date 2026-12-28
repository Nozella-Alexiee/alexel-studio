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
import { isTrustedWorkspace, type Ctx } from "../util";
import { getWorkspaceDiagnostics } from "../workspaceDiagnostics";
import type {
  McpPromptDef,
  McpPromptMessage,
  McpResourceContent,
  McpResourceDef,
  McpToolCallResult,
  McpToolDef,
} from "./mcp";
import {
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  readProjectRulesContext,
} from "./mcp";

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
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ide_test_results",
    description: "Return detected test frameworks and the most recent built-in test runner failures for the workspace.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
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
  if (ctx && !isTrustedWorkspace(ctx, ws)) {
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
        const res = await runBuiltInTests(ctx, ws, { framework, filePath, testName });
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
  if (ws && ctx && !isTrustedWorkspace(ctx, ws)) {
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
  if (ws && ctx && !isTrustedWorkspace(ctx, ws)) {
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

interface BuiltinMcpSession {
  id: string;
  protocolVersion: string;
  createdAt: number;
  sseStreams: Set<http.ServerResponse>;
}

const SUPPORTED_PROTOCOL_SET = new Set<string>(MCP_SUPPORTED_PROTOCOL_VERSIONS);
const MAX_BUILTIN_SESSIONS = 64;

function singleHeader(val: string | string[] | undefined): string {
  return (Array.isArray(val) ? val[0] : val ?? "").trim();
}

let activeStartPromise: Promise<BuiltinMcpEndpoint> | null = null;

/**
 * Start a loopback-only (127.0.0.1) Streamable HTTP MCP JSON-RPC server secured by a per-session
 * bearer token so external MCP-capable agents can query Alexel Studio's live IDE state.
 * Supports MCP-Protocol-Version negotiation, Mcp-Session-Id lifecycle, POST/GET(SSE)/DELETE `/mcp`,
 * and strict Origin header rejection.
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
  if (activeStartPromise) return activeStartPromise;
  activeStartPromise = (async () => {

  const token = randomBytes(24).toString("hex");
  const expectedAuth = Buffer.from(`Bearer ${token}`, "utf8");
  const sessions = new Map<string, BuiltinMcpSession>();

  const closeSessionStreams = (sess: BuiltinMcpSession) => {
    for (const stream of sess.sseStreams) {
      try {
        stream.end();
      } catch {
        /* ignore */
      }
    }
    sess.sseStreams.clear();
  };

  const server = http.createServer(async (req, res) => {
    // Reject any non-empty Origin header to prevent browser-based DNS rebinding / CSRF
    const originHeader = singleHeader(req.headers.origin);
    if (originHeader.length > 0) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden" }));
      return;
    }

    const givenAuth = Buffer.from(singleHeader(req.headers.authorization), "utf8");
    if (givenAuth.length !== expectedAuth.length || !timingSafeEqual(givenAuth, expectedAuth)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || "/mcp", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Bad Request" }));
      return;
    }
    const pathname = reqUrl.pathname.replace(/\/+$/, "") || "/";
    if (pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
      return;
    }

    const reqProtoHeader = singleHeader(req.headers["mcp-protocol-version"]);
    if (reqProtoHeader && !SUPPORTED_PROTOCOL_SET.has(reqProtoHeader)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Unsupported MCP-Protocol-Version: ${reqProtoHeader}` }));
      return;
    }

    // DELETE /mcp: terminate an active MCP session
    if (req.method === "DELETE") {
      const sid = singleHeader(req.headers["mcp-session-id"]);
      if (!sid) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Missing Mcp-Session-Id" }));
        return;
      }
      const sess = sessions.get(sid);
      if (!sess) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session not found" }));
        return;
      }
      closeSessionStreams(sess);
      sessions.delete(sid);
      res.writeHead(204);
      res.end();
      return;
    }

    // GET /mcp: Streamable HTTP SSE stream for server notifications
    if (req.method === "GET") {
      const sid = singleHeader(req.headers["mcp-session-id"]);
      if (!sid) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Missing Mcp-Session-Id" }));
        return;
      }
      const sess = sessions.get(sid);
      if (!sess) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session not found" }));
        return;
      }
      const accept = singleHeader(req.headers.accept).toLowerCase();
      if (accept && !accept.includes("text/event-stream") && !accept.includes("*/*")) {
        res.writeHead(406, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not Acceptable: Accept must include text/event-stream" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Mcp-Session-Id": sess.id,
        "MCP-Protocol-Version": sess.protocolVersion,
      });
      res.write(": connected\n\n");
      sess.sseStreams.add(res);
      const keepalive = setInterval(() => {
        if (!res.writableEnded) res.write(": keepalive\n\n");
      }, 25_000);
      keepalive.unref?.();
      const cleanupStream = () => {
        clearInterval(keepalive);
        sess.sseStreams.delete(res);
      };
      req.on("close", cleanupStream);
      res.on("close", cleanupStream);
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json", Allow: "POST, GET, DELETE" });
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

    const params = msg.params ?? {};

    // Initialize creates a new session and negotiates MCP-Protocol-Version
    if (msg.method === "initialize") {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion.trim() : "";
      const negotiated = SUPPORTED_PROTOCOL_SET.has(requested) ? requested : MCP_LATEST_PROTOCOL_VERSION;
      const sid = randomBytes(16).toString("hex");
      if (sessions.size >= MAX_BUILTIN_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey) {
          const old = sessions.get(oldestKey);
          if (old) closeSessionStreams(old);
          sessions.delete(oldestKey);
        }
      }
      sessions.set(sid, { id: sid, protocolVersion: negotiated, createdAt: Date.now(), sseStreams: new Set() });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": sid,
        "MCP-Protocol-Version": negotiated,
      });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id ?? null,
          result: {
            protocolVersion: negotiated,
            capabilities: { tools: {}, resources: {}, prompts: {} },
            serverInfo: { name: BUILTIN_MCP_SERVER_ID, version: "5.0.0" },
          },
        })
      );
      return;
    }

    const sid = singleHeader(req.headers["mcp-session-id"]);
    if (!sid) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Missing Mcp-Session-Id" }));
      return;
    }
    const sess = sessions.get(sid);
    if (!sess) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Session not found" }));
      return;
    }

    const sessionHeaders = {
      "Content-Type": "application/json",
      "Mcp-Session-Id": sess.id,
      "MCP-Protocol-Version": sess.protocolVersion,
    };

    // JSON-RPC notifications (no id) return 202 Accepted per MCP Streamable HTTP spec
    if (msg.id === undefined) {
      res.writeHead(202, { "Mcp-Session-Id": sess.id, "MCP-Protocol-Version": sess.protocolVersion });
      res.end();
      return;
    }

    const sendOk = (result: unknown) => {
      res.writeHead(200, sessionHeaders);
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result }));
    };
    const sendErr = (code: number, message: string) => {
      res.writeHead(200, sessionHeaders);
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } }));
    };

    try {
      const srv = activeServer;
      if (!srv) {
        res.writeHead(503, sessionHeaders);
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32000, message: "MCP server shutting down" } }));
        return;
      }
      const ctx = srv.getCtx();
      const root = srv.getRoot();

      switch (msg.method) {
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
        for (const sess of sessions.values()) closeSessionStreams(sess);
        sessions.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
  activeServer = { endpoint, getCtx, getRoot };
  return endpoint;
  })();
  try {
    return await activeStartPromise;
  } finally {
    activeStartPromise = null;
  }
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
