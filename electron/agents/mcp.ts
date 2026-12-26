// Manajemen MCP server (stdio, HTTP/Streamable-HTTP, SSE; global & per-project),
// client JSON-RPC MCP untuk penemuan & eksekusi alat, serta pengelola Project Rules
// (CLAUDE.md, AGENTS.md, .alexel/rules).

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeAtomic } from "../fsOps";
import { recordSecurityAudit } from "../security";
import { childEnv, findExecutable, isRealPathWithin, isTrustedWorkspace, isWithin, killTree, spawnable, type Ctx } from "../util";
import {
  assertSafeRemoteMcpUrl,
  checkRemoteMcpUrl,
  isSafeRemoteMcpUrl,
  isValidHttpUrl,
  loadGlobalMcpServers,
  loadMcpServers,
  loadProjectMcpServers,
  mcpServersForAcp,
  prepareGalleryInstall,
  resolveMcpServersForAcp,
  resolveServerEnv,
  sanitizeMcpServer,
  writeGlobalMcpServers,
  writeProjectMcpServers,
  type McpOAuthMeta,
  type McpScope,
  type McpServerConfig,
  type McpTransport,
} from "./mcpConfig";
import { getMcpOAuthAccessToken } from "./mcpOAuth";
import { LineRpc } from "./rpc";

export {
  assertSafeRemoteMcpUrl,
  checkRemoteMcpUrl,
  isSafeRemoteMcpUrl,
  isValidHttpUrl,
  loadGlobalMcpServers,
  loadMcpServers,
  loadProjectMcpServers,
  mcpServersForAcp,
  resolveMcpServersForAcp,
  resolveServerEnv,
  sanitizeMcpServer,
  type McpOAuthMeta,
  type McpScope,
  type McpServerConfig,
  type McpTransport,
};

export const MCP_LATEST_PROTOCOL_VERSION = "2025-11-25";
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpResourceDef {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

export interface McpPromptDef {
  name: string;
  description?: string;
  arguments?: McpPromptArgument[];
}

export interface McpPromptMessage {
  role: "user" | "assistant";
  content: { type: string; text?: string };
}

export interface McpToolCallResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
}

export interface McpProbeResult {
  ok: boolean;
  tools: McpToolDef[];
  resources?: McpResourceDef[];
  prompts?: McpPromptDef[];
  error?: string;
}

const MCP_TOOL_TIMEOUT_MS = 60_000;
const MCP_INIT_TIMEOUT_MS = 15_000;

export async function installMcpFromGallery(
  ctx: Ctx,
  root: string | null | undefined,
  opts: {
    id: string;
    name: string;
    transport: McpTransport;
    scope: McpScope;
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
    secretEnv?: Record<string, string>;
    headers?: Record<string, string>;
    secretHeaders?: Record<string, string>;
    oauth?: McpOAuthMeta;
    allowLocalNetwork?: boolean;
  }
): Promise<McpServerConfig[]> {
  const next = await prepareGalleryInstall(ctx, root, opts);
  return opts.scope === "project" ? await saveProjectMcpServers(root!, next, ctx) : await saveGlobalMcpServers(ctx, next);
}

export async function saveGlobalMcpServers(ctx: Ctx, raw: Partial<McpServerConfig>[]): Promise<McpServerConfig[]> {
  const servers = await writeGlobalMcpServers(ctx, raw);
  closePooledScope("global");
  return servers;
}

export async function saveProjectMcpServers(root: string, raw: Partial<McpServerConfig>[], ctx?: Ctx): Promise<McpServerConfig[]> {
  const servers = await writeProjectMcpServers(root, raw, ctx);
  closePooledScope("project", path.resolve(root));
  return servers;
}

// ---------------- Client MCP (stdio + HTTP/SSE JSON-RPC 2.0) ----------------

export interface McpClientHandle {
  listTools(): Promise<McpToolDef[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult>;
  listResources(): Promise<McpResourceDef[]>;
  readResource(uri: string): Promise<McpResourceContent[]>;
  listPrompts(): Promise<McpPromptDef[]>;
  getPrompt(name: string, args?: Record<string, string>): Promise<{ description?: string; messages: McpPromptMessage[] }>;
  close(): void;
}

function resolveStdioCommand(command: string): string {
  if (path.isAbsolute(command) || command.includes("/") || command.includes("\\")) return command;
  return findExecutable(command) ?? command;
}

function connectStdioMcp(server: McpServerConfig, fallbackCwd?: string | null, onClose?: () => void, ctx?: Ctx): Promise<McpClientHandle> {
  return new Promise((resolve, reject) => {
    const cmd = resolveStdioCommand(server.command!);
    const sp = spawnable(cmd, server.args ?? []);
    const safeFallback =
      fallbackCwd && (!ctx?.userData || isTrustedWorkspace(ctx, fallbackCwd)) && fs.existsSync(fallbackCwd)
        ? fallbackCwd
        : os.homedir();
    const cwd = server.cwd && fs.existsSync(server.cwd) ? server.cwd : safeFallback;
    let child: ChildProcess;
    try {
      child = spawn(sp.cmd, sp.args, {
        cwd,
        env: childEnv(resolveServerEnv(ctx, server.env)),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: sp.verbatim,
      });
    } catch (e) {
      return reject(e instanceof Error ? e : new Error(String(e)));
    }
    let closed = false;
    const notifyClose = () => {
      if (closed) return;
      closed = true;
      onClose?.();
    };
    child.on("close", notifyClose);
    child.on("error", notifyClose);
    let stderr = "";
    child.stderr?.on("data", (b: Buffer) => {
      if (stderr.length < 4000) stderr += b.toString("utf8");
    });
    const rpc = new LineRpc(
      child,
      {
        onNotify: () => {},
        onRequest: (id) => rpc.respondError(id, "Metode client MCP tidak didukung."),
      },
      true
    );
    const close = () => {
      notifyClose();
      try {
        child.stdin?.end();
      } catch {
        /* abaikan */
      }
      killTree(child);
    };
    void rpc
      .request(
        "initialize",
        {
          protocolVersion: MCP_LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "alexel_studio", version: "5.0.0" },
        },
        MCP_INIT_TIMEOUT_MS
      )
      .then((initRes: unknown) => {
        const caps = ((initRes as { capabilities?: { resources?: unknown; prompts?: unknown } } | undefined)?.capabilities) ?? {};
        rpc.notify("notifications/initialized");
        resolve({
          async listTools() {
            const res = await rpc.request<{ tools?: McpToolDef[] }>("tools/list", {}, MCP_INIT_TIMEOUT_MS);
            return Array.isArray(res?.tools) ? res.tools : [];
          },
          async callTool(name, args) {
            const res = await rpc.request<McpToolCallResult>("tools/call", { name, arguments: args }, MCP_TOOL_TIMEOUT_MS);
            return { content: Array.isArray(res?.content) ? res.content : [], isError: !!res?.isError };
          },
          async listResources() {
            if (!caps.resources) return [];
            try {
              const res = await rpc.request<{ resources?: McpResourceDef[] }>("resources/list", {}, 5000);
              return Array.isArray(res?.resources) ? res.resources : [];
            } catch {
              return [];
            }
          },
          async readResource(uri) {
            const res = await rpc.request<{ contents?: McpResourceContent[] }>("resources/read", { uri }, MCP_TOOL_TIMEOUT_MS);
            return Array.isArray(res?.contents) ? res.contents : [];
          },
          async listPrompts() {
            if (!caps.prompts) return [];
            try {
              const res = await rpc.request<{ prompts?: McpPromptDef[] }>("prompts/list", {}, 5000);
              return Array.isArray(res?.prompts) ? res.prompts : [];
            } catch {
              return [];
            }
          },
          async getPrompt(name, args) {
            const res = await rpc.request<{ description?: string; messages?: McpPromptMessage[] }>(
              "prompts/get",
              { name, ...(args ? { arguments: args } : {}) },
              MCP_TOOL_TIMEOUT_MS
            );
            return { description: res?.description, messages: Array.isArray(res?.messages) ? res.messages : [] };
          },
          close,
        });
      })
      .catch((e) => {
        close();
        const detail = stderr.trim() ? ` (${stderr.trim().slice(0, 200)})` : "";
        reject(new Error(`${e instanceof Error ? e.message : String(e)}${detail}`, { cause: e }));
      });
  });
}

const MAX_SSE_BUF_CHARS = 8 * 1024 * 1024;

/** Baca aliran SSE secara bertahap dan langsung kembalikan begitu pesan JSON-RPC dengan `reqId` diterima (tanpa menunggu stream ditutup). */
async function readSseJsonRpcStream(res: Response, reqId: number): Promise<unknown> {
  if (!res.body) throw new Error("Respons SSE MCP kosong.");
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const parseBlock = (block: string): { matched: true; value: unknown } | { matched: false } => {
    const dataLines = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart());
    if (!dataLines.length) return { matched: false };
    try {
      const msg = JSON.parse(dataLines.join("\n")) as { id?: number; result?: unknown; error?: { message?: string } };
      if (msg.id === reqId) {
        if (msg.error) throw new Error(msg.error.message || "MCP HTTP error");
        return { matched: true, value: msg.result };
      }
    } catch (e) {
      if (e instanceof Error && e.message !== "Unexpected end of JSON input" && !/JSON/i.test(e.message)) throw e;
    }
    return { matched: false };
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        buf += dec.decode(value, { stream: !done });
        if (buf.length > MAX_SSE_BUF_CHARS) {
          throw new Error("Buffer stream SSE MCP melebihi batas maksimum (8 MiB).");
        }
      }
      let idx: number;
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
        const hit = parseBlock(block);
        if (hit.matched) {
          await reader.cancel().catch(() => {});
          return hit.value;
        }
      }
      if (done) {
        if (buf.trim()) {
          const hit = parseBlock(buf);
          if (hit.matched) return hit.value;
        }
        break;
      }
    }
    throw new Error("Respons SSE MCP tidak berisi hasil JSON-RPC.");
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
}

class McpHttpStatusError extends Error {
  readonly status: number;
  readonly wwwAuthenticate: string | null;
  constructor(status: number, message: string, wwwAuthenticate: string | null = null) {
    super(message);
    this.status = status;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

function setAuthBearerHeader(headers: Record<string, string>, token: string) {
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === "authorization") delete headers[k];
  }
  headers.Authorization = `Bearer ${token}`;
}

function normalizeNegotiatedVersion(raw: unknown): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if ((MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(trimmed)) return trimmed;
    if (trimmed) return trimmed;
  }
  return "2024-11-05";
}

const MCP_SAFE_REPLAY_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "tools/list",
  "resources/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
]);

function isMcpCallSafeToReplay(
  method: string,
  params: unknown,
  toolAnnotations: Map<string, McpToolAnnotations>
): boolean {
  if (MCP_SAFE_REPLAY_METHODS.has(method)) return true;
  if (method === "tools/call" && params && typeof params === "object") {
    const name = typeof (params as { name?: unknown }).name === "string" ? (params as { name: string }).name : "";
    const ann = name ? toolAnnotations.get(name) : undefined;
    if (!ann) return false;
    return (ann.idempotentHint === true || ann.readOnlyHint === true) && ann.destructiveHint !== true;
  }
  return false;
}

async function connectHttpMcp(server: McpServerConfig, onClose?: () => void, ctx?: Ctx): Promise<McpClientHandle> {
  const url = server.url!;
  const resolvedHeaders = resolveServerEnv(ctx, server.headers);
  let seq = 0;
  let sessionId: string | null = null;
  let negotiatedProtocolVersion: string | null = null;
  let caps: { resources?: unknown; prompts?: unknown } = {};
  let reinitInFlight: Promise<void> | null = null;
  let lastBearerToken: string | null = null;
  const toolAnnotations = new Map<string, McpToolAnnotations>();
  const ctrl = new AbortController();

  const buildHeaders = async (forceRefresh = false): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...resolvedHeaders,
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;
    if (negotiatedProtocolVersion) headers["MCP-Protocol-Version"] = negotiatedProtocolVersion;
    if (server.oauth?.enabled && ctx) {
      const token = await getMcpOAuthAccessToken(ctx, server, { forceRefresh });
      if (token) {
        lastBearerToken = token;
        setAuthBearerHeader(headers, token);
      }
    }
    return headers;
  };

  const post = async <T = unknown>(
    method: string,
    params?: unknown,
    notify = false,
    timeoutMs = MCP_INIT_TIMEOUT_MS,
    retryOpts?: { retriedAuth?: boolean; retriedSession?: boolean }
  ): Promise<T> => {
    const id = notify ? undefined : ++seq;
    const sentSessionId = sessionId;
    const hadSession = sentSessionId !== null;
    const safeToReplay = isMcpCallSafeToReplay(method, params, toolAnnotations);
    const headers = await buildHeaders(false);
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...(id !== undefined ? { id } : {}), method, ...(params !== undefined ? { params } : {}) }),
      redirect: "error",
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(timeoutMs)]),
    });
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;

    // 401 Unauthorized: refresh OAuth 2.1 token once, but ONLY auto-replay read-only/idempotent requests.
    if (res.status === 401 && !retryOpts?.retriedAuth && server.oauth?.enabled && ctx) {
      const wwwAuth = res.headers.get("www-authenticate");
      await res.body?.cancel().catch(() => {});
      const refreshed = await getMcpOAuthAccessToken(ctx, server, { forceRefresh: true });
      if (refreshed) {
        lastBearerToken = refreshed;
        if (safeToReplay) {
          return await post<T>(method, params, notify, timeoutMs, { ...retryOpts, retriedAuth: true });
        }
        throw new McpHttpStatusError(
          401,
          `MCP HTTP 401: token OAuth diperbarui, tetapi eksekusi alat non-idempoten tidak diulang otomatis. Silakan jalankan ulang secara eksplisit.`,
          wwwAuth
        );
      }
      throw new McpHttpStatusError(401, `MCP HTTP 401: autentikasi OAuth 2.1 diperlukan.`, wwwAuth);
    }

    // 404 Session Expired: auto re-initialize once, but ONLY auto-replay read-only/idempotent requests.
    const reinitRetried = !!retryOpts?.retriedSession;
    if (res.status === 404 && method !== "initialize" && !reinitRetried && (hadSession || reinitInFlight !== null)) {
      await res.body?.cancel().catch(() => {});
      if (reinitInFlight) {
        await reinitInFlight;
      } else if (sessionId === sentSessionId) {
        sessionId = null;
        negotiatedProtocolVersion = null;
        reinitInFlight = initializeSession().finally(() => {
          reinitInFlight = null;
        });
        await reinitInFlight;
      }
      if (safeToReplay) {
        return await post<T>(method, params, notify, timeoutMs, { ...retryOpts, retriedSession: true });
      }
      throw new McpHttpStatusError(
        404,
        `MCP HTTP 404: sesi MCP kedaluwarsa dan telah diinisialisasi ulang, tetapi eksekusi alat non-idempoten tidak diulang otomatis untuk mencegah efek samping ganda.`
      );
    }

    if (notify) {
      await res.body?.cancel().catch(() => {});
      return undefined as T;
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw new McpHttpStatusError(res.status, `MCP HTTP ${res.status}: ${text}`, res.headers.get("www-authenticate"));
    }
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("text/event-stream")) return (await readSseJsonRpcStream(res, id!)) as T;
    const raw = await res.text();
    const msg = JSON.parse(raw) as { result?: T; error?: { message?: string } };
    if (msg.error) throw new Error(msg.error.message || "MCP error");
    return msg.result as T;
  };

  const initializeSession = async (): Promise<void> => {
    const initRes = await post<{ protocolVersion?: string; capabilities?: { resources?: unknown; prompts?: unknown } }>(
      "initialize",
      {
        protocolVersion: MCP_LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "alexel_studio", version: "5.0.0" },
      },
      false,
      MCP_INIT_TIMEOUT_MS
    );
    negotiatedProtocolVersion = normalizeNegotiatedVersion(initRes?.protocolVersion);
    caps = initRes?.capabilities ?? {};
    await post("notifications/initialized", {}, true).catch(() => {});
  };

  try {
    await initializeSession();
  } catch (e) {
    // Controlled fallback to legacy HTTP+SSE when POST initialize returns 404 or 405
    if (e instanceof McpHttpStatusError && (e.status === 404 || e.status === 405)) {
      try {
        return await connectSseMcp(server, onClose, ctx);
      } catch {
        throw e;
      }
    }
    throw e;
  }

  return {
    async listTools() {
      const res = await post<{ tools?: McpToolDef[] }>("tools/list", {}, false, MCP_INIT_TIMEOUT_MS);
      const list = Array.isArray(res?.tools) ? res.tools : [];
      toolAnnotations.clear();
      for (const t of list) {
        if (t?.name && t.annotations) toolAnnotations.set(t.name, t.annotations);
      }
      return list;
    },
    async callTool(name, args) {
      const res = await post<McpToolCallResult>("tools/call", { name, arguments: args }, false, MCP_TOOL_TIMEOUT_MS);
      return { content: Array.isArray(res?.content) ? res.content : [], isError: !!res?.isError };
    },
    async listResources() {
      if (!caps.resources) return [];
      try {
        const res = await post<{ resources?: McpResourceDef[] }>("resources/list", {}, false, 5000);
        return Array.isArray(res?.resources) ? res.resources : [];
      } catch {
        return [];
      }
    },
    async readResource(uri) {
      const res = await post<{ contents?: McpResourceContent[] }>("resources/read", { uri }, false, MCP_TOOL_TIMEOUT_MS);
      return Array.isArray(res?.contents) ? res.contents : [];
    },
    async listPrompts() {
      if (!caps.prompts) return [];
      try {
        const res = await post<{ prompts?: McpPromptDef[] }>("prompts/list", {}, false, 5000);
        return Array.isArray(res?.prompts) ? res.prompts : [];
      } catch {
        return [];
      }
    },
    async getPrompt(name, args) {
      const res = await post<{ description?: string; messages?: McpPromptMessage[] }>(
        "prompts/get",
        { name, ...(args ? { arguments: args } : {}) },
        false,
        MCP_TOOL_TIMEOUT_MS
      );
      return { description: res?.description, messages: Array.isArray(res?.messages) ? res.messages : [] };
    },
    close() {
      const sid = sessionId;
      const proto = negotiatedProtocolVersion;
      sessionId = null;
      ctrl.abort();
      if (sid) {
        const delHeaders: Record<string, string> = {
          ...resolvedHeaders,
          "Mcp-Session-Id": sid,
          ...(proto ? { "MCP-Protocol-Version": proto } : {}),
        };
        if (lastBearerToken) setAuthBearerHeader(delHeaders, lastBearerToken);
        const delCtrl = new AbortController();
        const delTimer = setTimeout(() => delCtrl.abort(), 1500);
        delTimer.unref?.();
        void fetch(url, {
          method: "DELETE",
          headers: delHeaders,
          redirect: "error",
          signal: delCtrl.signal,
        })
          .then((r) => r.body?.cancel())
          .catch(() => {})
          .finally(() => clearTimeout(delTimer));
      }
      onClose?.();
    },
  };
}

async function connectSseMcp(server: McpServerConfig, onClose?: () => void, ctx?: Ctx): Promise<McpClientHandle> {
  const sseUrl = server.url!;
  const resolvedHeaders = resolveServerEnv(ctx, server.headers);
  const ctrl = new AbortController();
  let negotiatedProtocolVersion: string | null = null;
  const toolAnnotations = new Map<string, McpToolAnnotations>();

  const getSseHeaders = async (extra: Record<string, string>, forceRefresh = false): Promise<Record<string, string>> => {
    const h: Record<string, string> = { ...resolvedHeaders, ...extra };
    if (negotiatedProtocolVersion) h["MCP-Protocol-Version"] = negotiatedProtocolVersion;
    if (server.oauth?.enabled && ctx) {
      const token = await getMcpOAuthAccessToken(ctx, server, { forceRefresh });
      if (token) setAuthBearerHeader(h, token);
    }
    return h;
  };

  const connectTimer = setTimeout(() => ctrl.abort(new Error("MCP SSE connect timeout.")), MCP_INIT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(sseUrl, {
      method: "GET",
      headers: await getSseHeaders({ Accept: "text/event-stream" }, false),
      redirect: "error",
      signal: ctrl.signal,
    });
    if (res.status === 401 && server.oauth?.enabled && ctx) {
      await res.body?.cancel().catch(() => {});
      const refreshed = await getMcpOAuthAccessToken(ctx, server, { forceRefresh: true });
      if (refreshed) {
        res = await fetch(sseUrl, {
          method: "GET",
          headers: await getSseHeaders({ Accept: "text/event-stream" }, false),
          redirect: "error",
          signal: ctrl.signal,
        });
      }
    }
  } catch (e) {
    clearTimeout(connectTimer);
    if (ctrl.signal.aborted && ctrl.signal.reason instanceof Error) throw ctrl.signal.reason;
    throw e;
  }
  clearTimeout(connectTimer);
  if (!res.ok || !res.body) {
    ctrl.abort();
    throw new Error(`MCP SSE ${res.status}`);
  }
  let seq = 0;
  let closed = false;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let endpointResolve!: (u: string) => void;
  let endpointReject!: (e: Error) => void;
  const endpointReady = new Promise<string>((r, j) => {
    endpointResolve = r;
    endpointReject = j;
  });
  const epTimer = setTimeout(() => endpointReject(new Error("MCP SSE endpoint timeout.")), MCP_INIT_TIMEOUT_MS);

  const failAll = (err: Error) => {
    clearTimeout(epTimer);
    endpointReject(err);
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
    if (!closed) {
      closed = true;
      onClose?.();
    }
  };

  void (async () => {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (buf.length > MAX_SSE_BUF_CHARS) {
          await reader.cancel().catch(() => {});
          throw new Error("Buffer stream SSE MCP melebihi batas maksimum (8 MiB).");
        }
        let idx: number;
        while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
          let evName = "message";
          const dataLines: string[] = [];
          for (const l of block.split(/\r?\n/)) {
            if (l.startsWith("event:")) evName = l.slice(6).trim();
            else if (l.startsWith("data:")) dataLines.push(l.slice(5).trimStart());
          }
          const data = dataLines.join("\n");
          if (!data) continue;
          if (evName === "endpoint") {
            clearTimeout(epTimer);
            try {
              const resolved = new URL(data, sseUrl);
              if (!isValidHttpUrl(resolved.toString())) throw new Error("Endpoint SSE tidak valid.");
              if (resolved.origin !== new URL(sseUrl).origin) {
                throw new Error("Endpoint SSE lintas origin tidak diizinkan.");
              }
              await assertSafeRemoteMcpUrl(resolved.toString(), server.allowLocalNetwork === true);
              endpointResolve(resolved.toString());
            } catch (e) {
              endpointReject(e instanceof Error ? e : new Error(String(e)));
            }
          } else if (evName === "message") {
            try {
              const msg = JSON.parse(data) as { id?: number; result?: unknown; error?: { message?: string } };
              if (msg.id !== undefined && pending.has(msg.id)) {
                const p = pending.get(msg.id)!;
                pending.delete(msg.id);
                clearTimeout(p.timer);
                if (msg.error) p.reject(new Error(msg.error.message || "MCP SSE error"));
                else p.resolve(msg.result);
              }
            } catch {
              /* bukan JSON-RPC */
            }
          }
        }
      }
      failAll(new Error("Aliran SSE MCP terputus."));
    } catch (e) {
      failAll(e instanceof Error ? e : new Error(String(e)));
    }
  })();

  let postUrl: string;
  try {
    postUrl = await endpointReady;
  } catch (e) {
    ctrl.abort();
    throw e;
  }
  const postSse = async (body: string, timeoutMs: number, safeToReplay: boolean, retriedAuth = false): Promise<void> => {
    const postHeaders = await getSseHeaders({ "Content-Type": "application/json" }, false);
    const resp = await fetch(postUrl, {
      method: "POST",
      headers: postHeaders,
      body,
      redirect: "error",
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(timeoutMs)]),
    });
    // 401 Unauthorized: refresh OAuth 2.1 token once, but ONLY auto-replay read-only/idempotent requests.
    if (resp.status === 401 && !retriedAuth && server.oauth?.enabled && ctx) {
      const wwwAuth = resp.headers.get("www-authenticate");
      await resp.body?.cancel().catch(() => {});
      const refreshed = await getMcpOAuthAccessToken(ctx, server, { forceRefresh: true });
      if (refreshed) {
        if (safeToReplay) {
          return await postSse(body, timeoutMs, safeToReplay, true);
        }
        throw new McpHttpStatusError(
          401,
          `MCP HTTP 401: token OAuth diperbarui, tetapi eksekusi alat non-idempoten tidak diulang otomatis. Silakan jalankan ulang secara eksplisit.`,
          wwwAuth
        );
      }
      throw new McpHttpStatusError(401, `MCP HTTP 401: autentikasi OAuth 2.1 diperlukan.`, wwwAuth);
    }
    try {
      if (!resp.ok) {
        throw new McpHttpStatusError(resp.status, `MCP SSE POST ${resp.status}`, resp.headers.get("www-authenticate"));
      }
    } finally {
      await resp.body?.cancel().catch(() => {});
    }
  };

  const sendRpc = async <T = unknown>(method: string, params?: unknown, notify = false, timeoutMs = MCP_INIT_TIMEOUT_MS): Promise<T> => {
    const id = notify ? undefined : ++seq;
    const body = JSON.stringify({ jsonrpc: "2.0", ...(id !== undefined ? { id } : {}), method, ...(params !== undefined ? { params } : {}) });
    const safeToReplay = isMcpCallSafeToReplay(method, params, toolAnnotations);
    if (notify) {
      await postSse(body, timeoutMs, safeToReplay);
      return undefined as T;
    }

    let resolveRpc!: (v: T) => void;
    let rejectRpc!: (e: Error) => void;
    const resultPromise = new Promise<T>((resolve, reject) => {
      resolveRpc = resolve;
      rejectRpc = reject;
    });
    // Prevent unhandled rejection if the SSE stream fails while POST fetch is still in flight.
    resultPromise.catch(() => {});
    const timer = setTimeout(() => {
      pending.delete(id!);
      rejectRpc(new Error(`${method}: timeout`));
    }, timeoutMs);
    pending.set(id!, { resolve: resolveRpc as (v: unknown) => void, reject: rejectRpc, timer });

    try {
      await postSse(body, timeoutMs, safeToReplay);
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id!);
      rejectRpc(e instanceof Error ? e : new Error(String(e)));
    }
    return resultPromise;
  };

  let caps: { resources?: unknown; prompts?: unknown } = {};
  try {
    const initRes = await sendRpc<{ protocolVersion?: string; capabilities?: { resources?: unknown; prompts?: unknown } }>("initialize", {
      protocolVersion: MCP_LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "alexel_studio", version: "5.0.0" },
    });
    negotiatedProtocolVersion = normalizeNegotiatedVersion(initRes?.protocolVersion);
    caps = initRes?.capabilities ?? {};
    await sendRpc("notifications/initialized", {}, true);
  } catch (e) {
    ctrl.abort();
    throw e;
  }

  return {
    listTools: async () => {
      const r = await sendRpc<{ tools?: McpToolDef[] }>("tools/list");
      const list = Array.isArray(r?.tools) ? r.tools : [];
      toolAnnotations.clear();
      for (const t of list) {
        if (t?.name && t.annotations) toolAnnotations.set(t.name, t.annotations);
      }
      return list;
    },
    callTool: async (name, args) => {
      const r = await sendRpc<McpToolCallResult>("tools/call", { name, arguments: args }, false, MCP_TOOL_TIMEOUT_MS);
      return { content: Array.isArray(r?.content) ? r.content : [], isError: !!r?.isError };
    },
    listResources: async () => {
      if (!caps.resources) return [];
      try {
        const r = await sendRpc<{ resources?: McpResourceDef[] }>("resources/list", {}, false, 5000);
        return Array.isArray(r?.resources) ? r.resources : [];
      } catch {
        return [];
      }
    },
    readResource: async (uri) => {
      const r = await sendRpc<{ contents?: McpResourceContent[] }>("resources/read", { uri }, false, MCP_TOOL_TIMEOUT_MS);
      return Array.isArray(r?.contents) ? r.contents : [];
    },
    listPrompts: async () => {
      if (!caps.prompts) return [];
      try {
        const r = await sendRpc<{ prompts?: McpPromptDef[] }>("prompts/list", {}, false, 5000);
        return Array.isArray(r?.prompts) ? r.prompts : [];
      } catch {
        return [];
      }
    },
    getPrompt: async (name, args) => {
      const r = await sendRpc<{ description?: string; messages?: McpPromptMessage[] }>(
        "prompts/get",
        { name, ...(args ? { arguments: args } : {}) },
        false,
        MCP_TOOL_TIMEOUT_MS
      );
      return { description: r?.description, messages: Array.isArray(r?.messages) ? r.messages : [] };
    },
    close: () => {
      ctrl.abort();
      if (!closed) {
        closed = true;
        onClose?.();
      }
    },
  };
}

export async function connectMcpServer(server: McpServerConfig, cwd?: string | null, onClose?: () => void, ctx?: Ctx): Promise<McpClientHandle> {
  if (server.transport === "stdio") {
    if (!server.command) throw new Error("Perintah server stdio kosong.");
    return connectStdioMcp(server, cwd, onClose, ctx);
  }
  if (!server.url || !isValidHttpUrl(server.url)) throw new Error("URL server MCP tidak valid.");
  await assertSafeRemoteMcpUrl(server.url, server.allowLocalNetwork === true);
  if (server.transport === "sse") return connectSseMcp(server, onClose, ctx);
  return connectHttpMcp(server, onClose, ctx);
}

/** Uji satu konfigurasi MCP server dan ambil daftar tool-nya, lalu tutup koneksi. */
export async function probeMcpServer(raw: Partial<McpServerConfig>, cwd?: string | null, ctx?: Ctx): Promise<McpProbeResult> {
  const s = sanitizeMcpServer(raw, raw.scope ?? "global");
  if (!s) return { ok: false, tools: [], error: "Konfigurasi MCP tidak valid." };
  if (ctx) {
    if (cwd && !isTrustedWorkspace(ctx, cwd)) {
      return { ok: false, tools: [], error: "Folder workspace belum dipercaya untuk menguji server MCP." };
    }
    if (s.scope === "project" && (!cwd || !isTrustedWorkspace(ctx, cwd))) {
      return { ok: false, tools: [], error: "Folder workspace belum dipercaya untuk menguji server MCP proyek." };
    }
    if (s.transport === "stdio" && s.cwd && !isTrustedWorkspace(ctx, s.cwd)) {
      return { ok: false, tools: [], error: "Direktori kerja server MCP stdio belum dipercaya." };
    }
  }
  let client: McpClientHandle | null = null;
  try {
    client = await connectMcpServer(s, cwd, undefined, ctx);
    const [tools, resources, prompts] = await Promise.all([
      client.listTools(),
      client.listResources().catch(() => []),
      client.listPrompts().catch(() => []),
    ]);
    return { ok: true, tools, resources, prompts };
  } catch (e) {
    return { ok: false, tools: [], error: e instanceof Error ? e.message : String(e) };
  } finally {
    client?.close();
  }
}

interface PooledClient {
  serverId: string;
  scope: McpScope;
  root: string | null;
  winIds: Set<number>;
  promise: Promise<McpClientHandle>;
}
const clientPool = new Map<string, PooledClient>();

/** Tutup dan keluarkan koneksi client MCP yang sedang di-pool untuk `serverId` tertentu. */
export function closeMcpServerClient(serverId: string, scope?: McpScope, root?: string | null): void {
  const normRoot = root ? path.resolve(root) : null;
  for (const [k, v] of [...clientPool.entries()]) {
    if (v.serverId !== serverId) continue;
    if (scope && v.scope !== scope) continue;
    if (scope === "project" && normRoot && v.root !== normRoot) continue;
    clientPool.delete(k);
    void v.promise.then((c) => c.close()).catch(() => {});
  }
}

function closePooledScope(scope: McpScope, root?: string | null) {
  const normRoot = root ? path.resolve(root) : null;
  for (const [k, v] of clientPool) {
    if (v.scope !== scope) continue;
    if (scope === "project" && normRoot && v.root !== normRoot) continue;
    clientPool.delete(k);
    void v.promise.then((c) => c.close()).catch(() => {});
  }
}

/** Tutup koneksi MCP project yang hanya dimiliki jendela `winId` (tanpa mengganggu jendela lain). */
export function closeWindowMcp(winId: number) {
  for (const [k, v] of [...clientPool.entries()]) {
    v.winIds.delete(winId);
    if (v.scope === "project" && v.winIds.size === 0) {
      clientPool.delete(k);
      void v.promise.then((c) => c.close()).catch(() => {});
    }
  }
}

export function killAllMcp() {
  for (const [, v] of clientPool) {
    void v.promise.then((c) => c.close()).catch(() => {});
  }
  clientPool.clear();
}

async function getPooledClient(ctx: Ctx, server: McpServerConfig, cwd?: string | null): Promise<McpClientHandle> {
  const winId = ctx.windowId ?? 0;
  const normRoot = cwd ? path.resolve(cwd) : null;
  const scope = server.scope ?? "global";
  const cfgHash = createHash("sha256")
    .update(JSON.stringify([server.args ?? [], server.env ?? {}, server.headers ?? {}, server.cwd ?? "", server.allowLocalNetwork === true]))
    .digest("hex")
    .slice(0, 12);
  const rootPart = scope === "global" ? "global" : normRoot ?? "";
  const key = `${ctx.userData ?? ""}:${scope}:${rootPart}:${server.id}:${server.transport}:${server.command ?? server.url ?? ""}:${cfgHash}`;
  const hit = clientPool.get(key);
  if (hit) {
    hit.winIds.add(winId);
    try {
      return await hit.promise;
    } catch {
      if (clientPool.get(key) === hit) clientPool.delete(key);
    }
  }
  const entry: PooledClient = {
    serverId: server.id,
    scope,
    root: scope === "project" ? normRoot : null,
    winIds: new Set([winId]),
    promise: Promise.resolve(null as unknown as McpClientHandle),
  };
  const onClose = () => {
    if (clientPool.get(key) === entry) clientPool.delete(key);
  };
  entry.promise = connectMcpServer(server, cwd, onClose, ctx);
  clientPool.set(key, entry);
  try {
    return await entry.promise;
  } catch (e) {
    if (clientPool.get(key) === entry) clientPool.delete(key);
    throw e;
  }
}

export interface DiscoveredMcpTool {
  serverId: string;
  serverName: string;
  transport?: McpTransport;
  tool: McpToolDef;
}

export interface DiscoveredMcpResource {
  serverId: string;
  serverName: string;
  resource: McpResourceDef;
}

export interface DiscoveredMcpPrompt {
  serverId: string;
  serverName: string;
  prompt: McpPromptDef;
}

/** Ambil daftar seluruh tool dari semua server MCP yang aktif (opsional sertakan built-in Alexel Studio IDE MCP). */
export async function listAllMcpTools(
  ctx: Ctx,
  cwd?: string | null,
  opts?: { includeBuiltin?: boolean }
): Promise<{ tools: DiscoveredMcpTool[]; errors: { serverId: string; error: string }[] }> {
  const servers = loadMcpServers(ctx, cwd).filter((s) => s.enabled);
  const tools: DiscoveredMcpTool[] = [];
  const errors: { serverId: string; error: string }[] = [];
  if (opts?.includeBuiltin && cwd) {
    const builtin = await import("./builtinMcp");
    for (const t of builtin.BUILTIN_MCP_TOOLS) {
      tools.push({ serverId: builtin.BUILTIN_MCP_SERVER_ID, serverName: builtin.BUILTIN_MCP_SERVER_NAME, transport: "stdio", tool: t });
    }
  }
  await Promise.all(
    servers.map(async (s) => {
      try {
        const c = await getPooledClient(ctx, s, cwd);
        const list = await c.listTools();
        for (const t of list) tools.push({ serverId: s.id, serverName: s.name, transport: s.transport, tool: t });
      } catch (e) {
        errors.push({ serverId: s.id, error: e instanceof Error ? e.message : String(e) });
      }
    })
  );
  return { tools, errors };
}

export async function callMcpTool(ctx: Ctx, serverId: string, toolName: string, args: Record<string, unknown>, cwd?: string | null): Promise<McpToolCallResult> {
  if (serverId === "alexel-builtin") {
    const builtin = await import("./builtinMcp");
    return builtin.callBuiltinMcpTool(ctx, cwd, toolName, args);
  }
  if (cwd && !isTrustedWorkspace(ctx, cwd)) {
    try {
      recordSecurityAudit(ctx, {
        category: "mcp",
        action: "call_mcp_tool",
        target: `${serverId}/${toolName}`,
        decision: "denied",
        detail: "Workspace belum dipercaya",
      });
    } catch {
      /* abaikan */
    }
    throw new Error("Folder workspace belum dipercaya untuk menjalankan alat MCP eksternal.");
  }
  const server = loadMcpServers(ctx, cwd).find((s) => s.id === serverId && s.enabled);
  if (!server) throw new Error(`Server MCP '${serverId}' tidak ditemukan atau nonaktif.`);
  const client = await getPooledClient(ctx, server, cwd);
  return client.callTool(toolName, args);
}

/** Ambil daftar seluruh resource dari semua server MCP aktif + built-in Alexel Studio IDE MCP. */
export async function listAllMcpResources(
  ctx: Ctx,
  cwd?: string | null
): Promise<{ resources: DiscoveredMcpResource[]; errors: { serverId: string; error: string }[] }> {
  const servers = loadMcpServers(ctx, cwd).filter((s) => s.enabled);
  const resources: DiscoveredMcpResource[] = [];
  const errors: { serverId: string; error: string }[] = [];
  if (cwd) {
    const builtin = await import("./builtinMcp");
    for (const r of builtin.BUILTIN_MCP_RESOURCES) {
      resources.push({ serverId: builtin.BUILTIN_MCP_SERVER_ID, serverName: builtin.BUILTIN_MCP_SERVER_NAME, resource: r });
    }
  }
  await Promise.all(
    servers.map(async (s) => {
      try {
        const c = await getPooledClient(ctx, s, cwd);
        const list = await c.listResources();
        for (const r of list) resources.push({ serverId: s.id, serverName: s.name, resource: r });
      } catch (e) {
        errors.push({ serverId: s.id, error: e instanceof Error ? e.message : String(e) });
      }
    })
  );
  return { resources, errors };
}

export async function readMcpResource(ctx: Ctx, serverId: string, uri: string, cwd?: string | null): Promise<McpResourceContent[]> {
  if (serverId === "alexel-builtin") {
    const builtin = await import("./builtinMcp");
    return builtin.readBuiltinMcpResource(ctx, cwd, uri);
  }
  const server = loadMcpServers(ctx, cwd).find((s) => s.id === serverId && s.enabled);
  if (!server) throw new Error(`Server MCP '${serverId}' tidak ditemukan atau nonaktif.`);
  const client = await getPooledClient(ctx, server, cwd);
  return client.readResource(uri);
}

/** Ambil daftar seluruh prompt reusable dari semua server MCP aktif + built-in Alexel Studio IDE MCP. */
export async function listAllMcpPrompts(
  ctx: Ctx,
  cwd?: string | null
): Promise<{ prompts: DiscoveredMcpPrompt[]; errors: { serverId: string; error: string }[] }> {
  const servers = loadMcpServers(ctx, cwd).filter((s) => s.enabled);
  const prompts: DiscoveredMcpPrompt[] = [];
  const errors: { serverId: string; error: string }[] = [];
  if (cwd) {
    const builtin = await import("./builtinMcp");
    for (const p of builtin.BUILTIN_MCP_PROMPTS) {
      prompts.push({ serverId: builtin.BUILTIN_MCP_SERVER_ID, serverName: builtin.BUILTIN_MCP_SERVER_NAME, prompt: p });
    }
  }
  await Promise.all(
    servers.map(async (s) => {
      try {
        const c = await getPooledClient(ctx, s, cwd);
        const list = await c.listPrompts();
        for (const p of list) prompts.push({ serverId: s.id, serverName: s.name, prompt: p });
      } catch (e) {
        errors.push({ serverId: s.id, error: e instanceof Error ? e.message : String(e) });
      }
    })
  );
  return { prompts, errors };
}

export async function getMcpPrompt(
  ctx: Ctx,
  serverId: string,
  name: string,
  args?: Record<string, string>,
  cwd?: string | null
): Promise<{ description?: string; messages: McpPromptMessage[] }> {
  if (serverId === "alexel-builtin") {
    const builtin = await import("./builtinMcp");
    return builtin.getBuiltinMcpPrompt(ctx, cwd, name, args);
  }
  const server = loadMcpServers(ctx, cwd).find((s) => s.id === serverId && s.enabled);
  if (!server) throw new Error(`Server MCP '${serverId}' tidak ditemukan atau nonaktif.`);
  const client = await getPooledClient(ctx, server, cwd);
  return client.getPrompt(name, args);
}

/** Alias untuk Interactive MCP Playground (`mcp_call_tool`). */
export const mcpCallTool = callMcpTool;

// ---------------- Project Rules (CLAUDE.md, AGENTS.md, .alexel/rules) ----------------

export interface ProjectRuleFile {
  id: string;
  rel: string;
  path: string;
  exists: boolean;
  content: string;
}

const MAX_RULE_BYTES = 128 * 1024;
const MAX_RULE_CONTEXT_CHARS = 32_000;

export function listProjectRules(root?: string | null): ProjectRuleFile[] {
  if (!root || !fs.existsSync(root)) return [];
  const base = path.resolve(root);
  const out: ProjectRuleFile[] = [];
  const readOne = (rel: string, id = rel) => {
    const abs = path.resolve(base, rel);
    if (!isWithin(base, abs) || !isRealPathWithin(base, abs)) return;
    let exists = false;
    let content = "";
    try {
      const st = fs.lstatSync(abs);
      if (!st.isSymbolicLink() && st.isFile() && st.size <= MAX_RULE_BYTES) {
        exists = true;
        content = fs.readFileSync(abs, "utf8");
      }
    } catch {
      /* belum ada */
    }
    out.push({ id, rel, path: abs, exists, content });
  };
  readOne("CLAUDE.md");
  readOne("AGENTS.md");
  const alexelRules = path.join(base, ".alexel", "rules");
  try {
    if (fs.existsSync(alexelRules) && fs.statSync(alexelRules).isDirectory()) {
      const files = fs.readdirSync(alexelRules).filter((f) => /\.(md|txt|rules)$/i.test(f)).sort();
      if (files.length) {
        for (const f of files) readOne(`.alexel/rules/${f}`, `.alexel/rules/${f}`);
      } else {
        readOne(".alexel/rules/default.md", ".alexel/rules/default.md");
      }
    } else {
      readOne(".alexel/rules");
    }
  } catch {
    readOne(".alexel/rules");
  }
  return out;
}

const ALLOWED_RULE_REL = /^(CLAUDE\.md|AGENTS\.md|\.alexel\/rules(\.md|\/[\w.-]+\.(md|txt|rules))?)$/;

export async function saveProjectRule(root: string, relPath: string, content: string, ctx?: Ctx): Promise<ProjectRuleFile> {
  if (!root || !fs.existsSync(root)) throw new Error("Folder project tidak ditemukan.");
  if (ctx && !isTrustedWorkspace(ctx, root)) {
    try {
      recordSecurityAudit(ctx, { category: "mcp", action: "save_project_rule", target: root, decision: "denied", detail: "Workspace belum dipercaya" });
    } catch {
      /* abaikan */
    }
    throw new Error("Folder workspace belum dipercaya untuk menyimpan aturan proyek.");
  }
  const normRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!ALLOWED_RULE_REL.test(normRel)) throw new Error("Path aturan project tidak diizinkan.");
  const base = path.resolve(root);
  let target = path.resolve(base, normRel);
  if (!isWithin(base, target) || !isRealPathWithin(base, target)) throw new Error("Path keluar dari folder project.");
  // Jika .alexel/rules sudah berupa direktori, tulis ke .alexel/rules/default.md.
  if (normRel === ".alexel/rules" && fs.existsSync(target) && fs.lstatSync(target).isDirectory()) {
    target = path.join(target, "default.md");
    if (!isRealPathWithin(base, target)) throw new Error("Path keluar dari folder project.");
  }
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) throw new Error("Symlink aturan project tidak diizinkan.");
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await writeAtomic(target, content);
  const rel = path.relative(base, target).split(path.sep).join("/");
  return { id: rel, rel, path: target, exists: true, content };
}

/** Gabungkan semua aturan project yang ada untuk disuntikkan ke prompt sistem agen BYOK. */
export function readProjectRulesContext(root?: string | null, ctx?: Ctx): string {
  if (!root) return "";
  if (ctx && !isTrustedWorkspace(ctx, root)) return "";
  const rules = listProjectRules(root).filter((r) => r.exists && r.content.trim());
  if (!rules.length) return "";
  let out = "";
  for (const r of rules) {
    const block = `## Project Rules (${r.rel})\n${r.content.trim()}\n\n`;
    if (out.length + block.length > MAX_RULE_CONTEXT_CHARS) {
      out += block.slice(0, Math.max(0, MAX_RULE_CONTEXT_CHARS - out.length)) + "\n…(truncated)\n";
      break;
    }
    out += block;
  }
  return out.trim();
}
