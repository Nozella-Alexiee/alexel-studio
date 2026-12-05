import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
import type { Ctx } from "../util";

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `alexel-mcp-${name}-`)));

function makeCtx(): { ctx: Ctx; userData: string; root: string } {
  const userData = tmp("ud");
  const root = tmp("proj");
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [root] }));
  const ctx: Ctx = {
    userData,
    emit: () => {},
    trash: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    reveal: () => {},
  };
  return { ctx, userData, root };
}

function fakeMcpServerScript(dir: string): string {
  const script = path.join(dir, "fake-mcp.mjs");
  fs.writeFileSync(
    script,
    `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echo input", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ECHO:" + (msg.params?.arguments?.text ?? "") }], isError: false } }) + "\\n");
  }
});
`
  );
  return script;
}

afterEach(() => {
  killAllMcp();
});

describe("MCP manager & client", () => {
  it("menyimpan & menggabungkan server global + project (project override global) serta format ACP", async () => {
    const { ctx, root } = makeCtx();
    await saveGlobalMcpServers(ctx, [
      { id: "fs", name: "Filesystem", transport: "stdio", enabled: true, command: "npx", args: ["-y", "mcp-fs"], env: { LOG: "1" } },
      { id: "off", name: "Disabled", transport: "http", enabled: false, url: "https://example.com/mcp" },
      { id: "bad-url", name: "Evil", transport: "http", enabled: true, url: "file:///etc/passwd" },
    ]);
    await saveProjectMcpServers(root, [
      { id: "fs", name: "Proj FS", transport: "stdio", enabled: true, command: "node", args: ["fs.js"] },
      { id: "remote", name: "Remote HTTP", transport: "http", enabled: true, url: "http://127.0.0.1:9999/mcp", headers: { Authorization: "Bearer x" } },
    ]);
    const list = loadMcpServers(ctx, root);
    expect(list.map((s) => s.id)).toEqual(["fs", "off", "remote"]);
    expect(list.find((s) => s.id === "fs")?.name).toBe("Proj FS");

    const acp = mcpServersForAcp(ctx, root);
    expect(acp).toHaveLength(2);
    expect(acp[0]).toMatchObject({ name: "Proj FS", command: "node", args: ["fs.js"], env: [] });
    expect(acp[1]).toMatchObject({ type: "http", name: "Remote HTTP", url: "http://127.0.0.1:9999/mcp", headers: [{ name: "Authorization", value: "Bearer x" }] });
  });

  it("probe & callTool lewat client stdio JSON-RPC MCP nyata", async () => {
    const { ctx, root } = makeCtx();
    const script = fakeMcpServerScript(root);
    const prevRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
    await saveProjectMcpServers(root, [
      { id: "echo-srv", name: "Echo Server", transport: "stdio", enabled: true, command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1" } },
    ]);
    try {
      const probe = await probeMcpServer({ id: "echo-srv", name: "Echo", transport: "stdio", enabled: true, command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1" } }, root);
      expect(probe.ok).toBe(true);
      expect(probe.tools.map((t) => t.name)).toEqual(["echo"]);

      const discovered = await listAllMcpTools(ctx, root);
      expect(discovered.errors).toEqual([]);
      expect(discovered.tools).toHaveLength(1);
      expect(discovered.tools[0].tool.name).toBe("echo");

      const res = await callMcpTool(ctx, "echo-srv", "echo", { text: "halo" }, root);
      expect(res.isError).toBe(false);
      expect(res.content[0].text).toBe("ECHO:halo");
    } finally {
      if (prevRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevRunAsNode;
    }
  });

  it("probe & callTool lewat client HTTP/SSE MCP", async () => {
    const { ctx, root } = makeCtx();
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (msg.id === undefined) {
          res.writeHead(204);
          return res.end();
        }
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Mcp-Session-Id", "sess-1");
        if (msg.method === "initialize") {
          return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05" } }));
        }
        if (msg.method === "tools/list") {
          return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", description: "Ping" }] } }));
        }
        if (msg.method === "tools/call") {
          return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "pong" }] } }));
        }
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not found" } }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address() as { port: number };
    try {
      await saveGlobalMcpServers(ctx, [{ id: "http-srv", name: "HTTP", transport: "http", enabled: true, url: `http://127.0.0.1:${addr.port}/mcp` }]);
      const listed = await listAllMcpTools(ctx, root);
      expect(listed.tools.map((x) => x.tool.name)).toEqual(["ping"]);
      const out = await callMcpTool(ctx, "http-srv", "ping", {}, root);
      expect(out.content[0].text).toBe("pong");
    } finally {
      srv.close();
    }
  });

  it("HTTP Streamable SSE membaca respons JSON-RPC secara inkremental tanpa hang saat stream tetap terbuka", async () => {
    const { ctx, root } = makeCtx();
    const openResponses: http.ServerResponse[] = [];
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (msg.id === undefined) {
          res.writeHead(204);
          return res.end();
        }
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const result =
          msg.method === "initialize"
            ? { protocolVersion: "2024-11-05" }
            : msg.method === "tools/list"
              ? { tools: [{ name: "stream_echo" }] }
              : { content: [{ type: "text", text: "stream-ok" }] };
        res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
        // Sengaja biarkan stream terbuka! Klien lama (res.text()) akan hang.
        openResponses.push(res);
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address() as { port: number };
    try {
      await saveGlobalMcpServers(ctx, [{ id: "stream-srv", name: "Stream HTTP", transport: "http", enabled: true, url: `http://127.0.0.1:${addr.port}/mcp` }]);
      const listed = await listAllMcpTools(ctx, root);
      expect(listed.tools.map((x) => x.tool.name)).toEqual(["stream_echo"]);
      const out = await callMcpTool(ctx, "stream-srv", "stream_echo", {}, root);
      expect(out.content[0].text).toBe("stream-ok");
    } finally {
      for (const r of openResponses) r.end();
      srv.close();
    }
  });
});

describe("Project Rules manager", () => {
  it("membaca, menyimpan, dan menolak traversal di luar project", async () => {
    const { root } = makeCtx();
    expect(listProjectRules(root).map((r) => r.rel)).toEqual(["CLAUDE.md", "AGENTS.md", ".alexel/rules"]);
    await saveProjectRule(root, "CLAUDE.md", "# Instruksi\nPakai TypeScript strict.\n");
    await saveProjectRule(root, ".alexel/rules", "Selalu jalankan unit test.");
    const ctxText = readProjectRulesContext(root);
    expect(ctxText).toContain("Project Rules (CLAUDE.md)");
    expect(ctxText).toContain("Pakai TypeScript strict.");
    expect(ctxText).toContain("Project Rules (.alexel/rules)");
    expect(ctxText).toContain("Selalu jalankan unit test.");
    await expect(saveProjectRule(root, "../../evil.txt", "x")).rejects.toThrow();
  });
});
