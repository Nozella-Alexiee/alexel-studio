import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  callMcpTool,
  connectMcpServer,
  installMcpFromGallery,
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
import { getSecret, setSafeStorage, setSecret } from "../secrets";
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
  setSafeStorage(null);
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

describe("MCP secretEnv encryption & trust guard ([BE-B2b-003])", () => {
  it("decrypts secretEnv across pooled clients, probeMcpServer, and mcpServersForAcp, and blocks untrusted writes before setSecret", async () => {
    const { ctx, root } = makeCtx();
    setSafeStorage({
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, "utf8"),
      decryptString: (b) => {
        const str = b.toString("utf8");
        if (!str.startsWith("enc:")) throw new Error("bad");
        return str.slice(4);
      },
    });

    const script = path.join(root, "env-echo-mcp.mjs");
    fs.writeFileSync(
      script,
      `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "env-echo", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "read_env", description: "Read env", inputSchema: { type: "object", properties: {} } }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "TOKEN=" + (process.env.API_TOKEN ?? "") }], isError: false } }) + "\\n");
  }
});
`
    );

    // 1. Untrusted project install must fail BEFORE calling setSecret()
    const untrustedRoot = tmp("untrusted-proj");
    await expect(
      installMcpFromGallery(ctx, untrustedRoot, {
        id: "untrusted-srv",
        name: "Untrusted",
        transport: "stdio",
        scope: "project",
        command: process.execPath,
        args: [script],
        secretEnv: { API_TOKEN: "should-not-persist" },
      })
    ).rejects.toThrow(/belum dipercaya/i);
    expect(getSecret(ctx, "mcp:untrusted-srv:API_TOKEN")).toBeNull();
    fs.rmSync(untrustedRoot, { recursive: true, force: true });

    // 2. Trusted project install encrypts secretEnv and writes secret: reference in mcp.json
    const prevRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
    try {
      const saved = await installMcpFromGallery(ctx, root, {
        id: "sec-srv",
        name: "Secret Server",
        transport: "stdio",
        scope: "project",
        command: process.execPath,
        args: [script],
        env: { ELECTRON_RUN_AS_NODE: "1" },
        secretEnv: { API_TOKEN: "tok-super-secret" },
      });
      const srvCfg = saved.find((s) => s.id === "sec-srv")!;
      expect(srvCfg.env?.API_TOKEN).toBe("secret:mcp:sec-srv:API_TOKEN");

      // 3. mcpServersForAcp decrypts secretEnv
      const acp = mcpServersForAcp(ctx, root);
      const acpEnv = (acp[0] as { env: { name: string; value: string }[] }).env;
      expect(acpEnv).toContainEqual({ name: "API_TOKEN", value: "tok-super-secret" });

      // 4. listAllMcpTools & callMcpTool pass ctx to getPooledClient so spawned server receives decrypted secret
      const listed = await listAllMcpTools(ctx, root);
      expect(listed.errors).toEqual([]);
      expect(listed.tools.map((t) => t.tool.name)).toContain("read_env");

      const callRes = await callMcpTool(ctx, "sec-srv", "read_env", {}, root);
      expect(callRes.content[0].text).toBe("TOKEN=tok-super-secret");

      // 5. probeMcpServer with ctx also decrypts secretEnv
      const probed = await probeMcpServer(srvCfg, root, ctx);
      expect(probed.ok).toBe(true);
      expect(probed.tools.map((t) => t.name)).toEqual(["read_env"]);
    } finally {
      if (prevRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevRunAsNode;
    }
  });

  it("never leaks literal secret: placeholder into env when ctx is missing or secret is absent", async () => {
    const { ctx, root } = makeCtx();
    const script = path.join(root, "env-leak-check-mcp.mjs");
    fs.writeFileSync(
      script,
      `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "env-leak", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "read_env", description: "TOKEN=" + (process.env.ALEXEL_TEST_MCP_SECRET ?? ""), inputSchema: { type: "object", properties: {} } }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "TOKEN=" + (process.env.ALEXEL_TEST_MCP_SECRET ?? "") }], isError: false } }) + "\\n");
  }
});
`
    );

    const cfg = {
      id: "leak-check-srv",
      name: "Leak Check",
      transport: "stdio" as const,
      enabled: true,
      command: process.execPath,
      args: [script],
      env: { ELECTRON_RUN_AS_NODE: "1", ALEXEL_TEST_MCP_SECRET: "secret:mcp:leak-check-srv:ALEXEL_TEST_MCP_SECRET" },
    };

    const prevRunAsNode = process.env.ELECTRON_RUN_AS_NODE;
    try {
      // Missing ctx on probeMcpServer must omit secret: reference
      const probed = await probeMcpServer(cfg, root);
      expect(probed.ok).toBe(true);
      expect(probed.tools[0]?.description).toBe("TOKEN=");

      // Missing ctx on connectMcpServer must omit secret: reference
      const clientNoCtx = await connectMcpServer(cfg, root);
      try {
        const resNoCtx = await clientNoCtx.callTool("read_env", {});
        expect(resNoCtx.content[0].text).toBe("TOKEN=");
      } finally {
        clientNoCtx.close();
      }

      // Present ctx with missing secret (getSecret returns null) must also omit secret: reference
      const clientMissingSecret = await connectMcpServer(cfg, root, undefined, ctx);
      try {
        const resMissing = await clientMissingSecret.callTool("read_env", {});
        expect(resMissing.content[0].text).toBe("TOKEN=");
      } finally {
        clientMissingSecret.close();
      }
    } finally {
      if (prevRunAsNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevRunAsNode;
    }
  });

  it("V4-SEC-007: resolves secret:mcp:... pointers in HTTP and SSE headers and mcpServersForAcp", async () => {
    const { ctx, root } = makeCtx();
    setSecret(ctx, "mcp:hdr-http:AUTH", "Bearer secret-http-token");
    setSecret(ctx, "mcp:hdr-sse:AUTH", "Bearer secret-sse-token");

    const receivedHttpHeaders: string[] = [];
    const receivedSseHeaders: string[] = [];
    const receivedSsePostHeaders: string[] = [];

    const srv = http.createServer((req, res) => {
      if (req.url === "/mcp-http" && req.method === "POST") {
        receivedHttpHeaders.push(String(req.headers.authorization ?? ""));
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const msg = JSON.parse(body || "{}") as { id?: number; method?: string };
          res.writeHead(200, { "Content-Type": "application/json" });
          if (msg.method === "initialize") {
            res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } }));
          } else if (msg.method === "tools/list") {
            res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping" }] } }));
          } else {
            res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }));
          }
        });
        return;
      }
      if (req.url === "/mcp-sse" && req.method === "GET") {
        receivedSseHeaders.push(String(req.headers.authorization ?? ""));
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write("event: endpoint\ndata: /mcp-sse-post\n\n");
        (srv as unknown as { _sseRes?: http.ServerResponse })._sseRes = res;
        return;
      }
      if (req.url === "/mcp-sse-post" && req.method === "POST") {
        receivedSsePostHeaders.push(String(req.headers.authorization ?? ""));
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const msg = JSON.parse(body || "{}") as { id?: number; method?: string };
          res.writeHead(202);
          res.end();
          const sseRes = (srv as unknown as { _sseRes?: http.ServerResponse })._sseRes;
          if (sseRes && msg.id !== undefined) {
            const result =
              msg.method === "initialize"
                ? { protocolVersion: "2024-11-05", capabilities: { tools: {} } }
                : { tools: [{ name: "sse_ping" }] };
            sseRes.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address() as { port: number };
    const httpUrl = `http://127.0.0.1:${port}/mcp-http`;
    const sseUrl = `http://127.0.0.1:${port}/mcp-sse`;

    try {
      await saveGlobalMcpServers(ctx, [
        {
          id: "hdr-http",
          name: "HTTP Secret",
          transport: "http",
          enabled: true,
          url: httpUrl,
          headers: { Authorization: "secret:mcp:hdr-http:AUTH", "X-Plain": "ok" },
        },
        {
          id: "hdr-sse",
          name: "SSE Secret",
          transport: "sse",
          enabled: true,
          url: sseUrl,
          headers: { Authorization: "secret:mcp:hdr-sse:AUTH" },
        },
      ]);

      // 1. mcpServersForAcp decrypts secret: headers
      const acp = mcpServersForAcp(ctx, root) as { name: string; headers?: { name: string; value: string }[] }[];
      const acpHttp = acp.find((x) => x.name === "HTTP Secret");
      const acpSse = acp.find((x) => x.name === "SSE Secret");
      expect(acpHttp?.headers).toContainEqual({ name: "Authorization", value: "Bearer secret-http-token" });
      expect(acpHttp?.headers).toContainEqual({ name: "X-Plain", value: "ok" });
      expect(acpSse?.headers).toContainEqual({ name: "Authorization", value: "Bearer secret-sse-token" });

      // 2. connectHttpMcp sends decrypted secret header (never literal secret:...)
      const httpProbe = await probeMcpServer(
        { id: "hdr-http", name: "HTTP Secret", transport: "http", enabled: true, url: httpUrl, headers: { Authorization: "secret:mcp:hdr-http:AUTH" } },
        root,
        ctx
      );
      expect(httpProbe.ok).toBe(true);
      expect(receivedHttpHeaders.length).toBeGreaterThan(0);
      expect(receivedHttpHeaders.every((h) => h === "Bearer secret-http-token")).toBe(true);

      // 3. connectSseMcp sends decrypted secret header on both GET stream and POST RPC
      const sseProbe = await probeMcpServer(
        { id: "hdr-sse", name: "SSE Secret", transport: "sse", enabled: true, url: sseUrl, headers: { Authorization: "secret:mcp:hdr-sse:AUTH" } },
        root,
        ctx
      );
      expect(sseProbe.ok).toBe(true);
      expect(receivedSseHeaders).toEqual(["Bearer secret-sse-token"]);
      expect(receivedSsePostHeaders.length).toBeGreaterThan(0);
      expect(receivedSsePostHeaders.every((h) => h === "Bearer secret-sse-token")).toBe(true);
    } finally {
      const sseRes = (srv as unknown as { _sseRes?: http.ServerResponse })._sseRes;
      sseRes?.end();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("connectSseMcp aborts SSE stream on cross-origin endpoint rejection and finishes probe promptly without resources/prompts capabilities", async () => {
    const { ctx, root } = makeCtx();
    let streamClosed = false;
    const srv = http.createServer((req, res) => {
      if (req.url === "/bad-ep" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        req.on("close", () => {
          streamClosed = true;
        });
        res.write("event: endpoint\ndata: https://evil.example/post\n\n");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address() as { port: number };
    try {
      const res = await probeMcpServer(
        { id: "bad-sse", name: "Bad SSE", transport: "sse", enabled: true, url: `http://127.0.0.1:${port}/bad-ep` },
        root,
        ctx
      );
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/lintas origin/i);
      const deadline = Date.now() + 2000;
      while (!streamClosed && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(streamClosed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
