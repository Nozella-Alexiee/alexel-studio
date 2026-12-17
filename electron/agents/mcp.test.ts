import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  callMcpTool,
  closeMcpServerClient,
  connectMcpServer,
  installMcpFromGallery,
  isSafeRemoteMcpUrl,
  killAllMcp,
  listAllMcpTools,
  listProjectRules,
  loadMcpServers,
  MCP_LATEST_PROTOCOL_VERSION,
  mcpServersForAcp,
  probeMcpServer,
  readProjectRulesContext,
  resolveMcpServersForAcp,
  saveGlobalMcpServers,
  saveProjectMcpServers,
  saveProjectRule,
} from "./mcp";
import { startBuiltinMcpHttpServer, stopBuiltinMcpHttpServer } from "./builtinMcp";
import { isMcpToolReadOnly } from "./byok";
import { mcpOAuthSecretKey } from "./mcpOAuth";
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

afterEach(async () => {
  killAllMcp();
  await stopBuiltinMcpHttpServer();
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

describe("Phase 3: SSRF CIDR guard, Streamable HTTP 2025-11-25, builtinMcp, resolveMcpServersForAcp & Tool Annotations", () => {
  it("enforces SSRF CIDR guard (always blocks cloud metadata, allows loopback by default, gates private LAN on allowLocalNetwork)", async () => {
    // Always blocked (even with allowLocalNetwork = true)
    const alwaysBlocked = [
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.0.1/mcp",
      "http://[fd00:ec2::254]/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://100.100.100.200/latest/meta-data/",
      "http://0.0.0.0:8080/mcp",
      "http://[::ffff:169.254.169.254]/mcp",
    ];
    for (const u of alwaysBlocked) {
      expect(await isSafeRemoteMcpUrl(u, false), `expected blocked (false): ${u}`).toBe(false);
      expect(await isSafeRemoteMcpUrl(u, true), `expected blocked (true): ${u}`).toBe(false);
    }

    // Loopback allowed by default (v4.0.0 compatibility)
    for (const u of ["http://127.0.0.1:8080/mcp", "http://localhost:3000/mcp", "http://[::1]:8080/mcp"]) {
      expect(await isSafeRemoteMcpUrl(u, false), `expected loopback allowed: ${u}`).toBe(true);
    }

    // Private LAN blocked by default, allowed only with allowLocalNetwork = true
    const privateLan = [
      "http://10.0.0.1:8080/mcp",
      "http://172.16.0.1:8080/mcp",
      "http://192.168.1.10:8080/mcp",
      "http://[fc00::1]:8080/mcp",
      "http://[fd12:3456::1]:8080/mcp",
    ];
    for (const u of privateLan) {
      expect(await isSafeRemoteMcpUrl(u, false), `expected private LAN blocked: ${u}`).toBe(false);
      expect(await isSafeRemoteMcpUrl(u, true), `expected private LAN allowed with opt-in: ${u}`).toBe(true);
    }

    // DNS resolution guard catches rebinding to metadata or private LAN
    expect(
      await isSafeRemoteMcpUrl("https://rebind.example/mcp", true, {
        lookup: async () => [{ address: "169.254.169.254", family: 4 }],
      })
    ).toBe(false);
    expect(
      await isSafeRemoteMcpUrl("https://lan.example/mcp", false, {
        lookup: async () => [{ address: "10.0.0.5", family: 4 }],
      })
    ).toBe(false);
    expect(
      await isSafeRemoteMcpUrl("https://lan.example/mcp", true, {
        lookup: async () => [{ address: "10.0.0.5", family: 4 }],
      })
    ).toBe(true);
    expect(
      await isSafeRemoteMcpUrl("https://public.example/mcp", false, {
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      })
    ).toBe(true);
  });

  it("handles Streamable HTTP protocol negotiation, MCP-Protocol-Version header, 404 session auto-reinit, DELETE on close, and 405 legacy SSE fallback", async () => {
    let activeSid = "sid-v1";
    let initCount = 0;
    let expiredOnce = false;
    const seenProtoHeaders: string[] = [];
    const seenDeleteSids: string[] = [];

    const srv = http.createServer((req, res) => {
      if (req.url === "/mcp" && req.method === "DELETE") {
        seenDeleteSids.push(String(req.headers["mcp-session-id"] ?? ""));
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === "/mcp" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string; params?: { protocolVersion?: string } };
          if (msg.method === "initialize") {
            initCount++;
            activeSid = `sid-v${initCount}`;
            expect(msg.params?.protocolVersion).toBe(MCP_LATEST_PROTOCOL_VERSION);
            res.writeHead(200, {
              "Content-Type": "application/json",
              "Mcp-Session-Id": activeSid,
              "MCP-Protocol-Version": MCP_LATEST_PROTOCOL_VERSION,
            });
            res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: MCP_LATEST_PROTOCOL_VERSION, capabilities: { tools: {} } } }));
            return;
          }
          if (msg.id === undefined) {
            res.writeHead(202, { "Mcp-Session-Id": activeSid });
            res.end();
            return;
          }
          seenProtoHeaders.push(String(req.headers["mcp-protocol-version"] ?? ""));
          // Simulate session expiry (404) once on tools/call
          if (msg.method === "tools/call" && !expiredOnce) {
            expiredOnce = true;
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Session expired" }));
            return;
          }
          if (req.headers["mcp-session-id"] !== activeSid) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": activeSid });
          if (msg.method === "tools/list") {
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  tools: [{ name: "status", description: "Check status", annotations: { readOnlyHint: true, openWorldHint: false } }],
                },
              })
            );
            return;
          }
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `ok:${activeSid}` }] } }));
        });
        return;
      }
      // Legacy SSE endpoint that rejects POST initialize with 405
      if (req.url === "/legacy-sse" && req.method === "POST") {
        res.writeHead(405);
        res.end();
        return;
      }
      if (req.url === "/legacy-sse" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write("event: endpoint\ndata: /legacy-post\n\n");
        (srv as unknown as { _legacySse?: http.ServerResponse })._legacySse = res;
        return;
      }
      if (req.url === "/legacy-post" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string };
          res.writeHead(202);
          res.end();
          const sseRes = (srv as unknown as { _legacySse?: http.ServerResponse })._legacySse;
          if (sseRes && msg.id !== undefined) {
            const result =
              msg.method === "initialize"
                ? { protocolVersion: "2024-11-05", capabilities: { tools: {} } }
                : { tools: [{ name: "legacy_tool" }] };
            sseRes.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address() as { port: number };

    try {
      const client = await connectMcpServer({
        id: "modern-http",
        name: "Modern HTTP",
        transport: "http",
        enabled: true,
        url: `http://127.0.0.1:${port}/mcp`,
      });
      const tools = await client.listTools();
      expect(tools[0]?.annotations?.readOnlyHint).toBe(true);
      const out = await client.callTool("status", {});
      expect(out.content[0]?.text).toBe("ok:sid-v2");
      expect(initCount).toBe(2);
      expect(seenProtoHeaders.every((v) => v === MCP_LATEST_PROTOCOL_VERSION)).toBe(true);

      client.close();
      const deadline = Date.now() + 2000;
      while (seenDeleteSids.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(seenDeleteSids).toEqual(["sid-v2"]);

      // Controlled fallback from HTTP transport to legacy SSE on 405
      const legacyClient = await connectMcpServer({
        id: "legacy-auto",
        name: "Legacy Auto",
        transport: "http",
        enabled: true,
        url: `http://127.0.0.1:${port}/legacy-sse`,
      });
      try {
        const legacyTools = await legacyClient.listTools();
        expect(legacyTools.map((t) => t.name)).toEqual(["legacy_tool"]);
      } finally {
        legacyClient.close();
      }
    } finally {
      (srv as unknown as { _legacySse?: http.ServerResponse })._legacySse?.end();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("upgrades builtinMcp HTTP server with MCP-Protocol-Version, Mcp-Session-Id, POST/GET/DELETE, and Origin rejection", async () => {
    const { ctx, root } = makeCtx();
    const endpoint = await startBuiltinMcpHttpServer(() => ctx, () => root);
    const auth = { Authorization: `Bearer ${endpoint.token}` };

    // 1. Rejects non-empty Origin header with 403
    const badOrigin = await fetch(endpoint.url, {
      method: "POST",
      headers: { ...auth, Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
    });
    expect(badOrigin.status).toBe(403);

    // 2. Rejects wrong bearer token with 401
    const badAuth = await fetch(endpoint.url, {
      method: "POST",
      headers: { Authorization: "Bearer wrong", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(badAuth.status).toBe(401);

    // 3. POST initialize negotiates protocolVersion and returns Mcp-Session-Id
    const initRes = await fetch(endpoint.url, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
    });
    expect(initRes.status).toBe(200);
    const sid = initRes.headers.get("mcp-session-id");
    expect(sid).toBeTruthy();
    expect(initRes.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    const initJson = (await initRes.json()) as { result: { protocolVersion: string } };
    expect(initJson.result.protocolVersion).toBe("2025-11-25");

    // 4. GET /mcp opens SSE stream for valid session
    const sseCtrl = new AbortController();
    const sseRes = await fetch(endpoint.url, {
      method: "GET",
      headers: { ...auth, Accept: "text/event-stream", "Mcp-Session-Id": sid!, "MCP-Protocol-Version": "2025-11-25" },
      signal: sseCtrl.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toContain(": connected");
    sseCtrl.abort();
    await reader.cancel().catch(() => {});

    // 5. POST tools/list with session id returns annotated built-in tools
    const listRes = await fetch(endpoint.url, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "Mcp-Session-Id": sid!, "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] } };
    expect(listJson.result.tools.find((t) => t.name === "ide_diagnostics")?.annotations?.readOnlyHint).toBe(true);
    expect(listJson.result.tools.find((t) => t.name === "ide_run_tests")?.annotations?.readOnlyHint).toBe(false);

    // 6. DELETE /mcp terminates session; subsequent POST returns 404
    const delRes = await fetch(endpoint.url, {
      method: "DELETE",
      headers: { ...auth, "Mcp-Session-Id": sid! },
    });
    expect(delRes.status).toBe(204);

    const afterDel = await fetch(endpoint.url, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json", "Mcp-Session-Id": sid! },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    expect(afterDel.status).toBe(404);
  });

  it("injects OAuth 2.1 Bearer token in resolveMcpServersForAcp only for trusted workspaces and enforces Remote MCP + openWorldHint in isMcpToolReadOnly", async () => {
    const { ctx, root } = makeCtx();
    const untrustedRoot = tmp("untrusted-acp");
    try {
      await saveGlobalMcpServers(ctx, [
        {
          id: "oauth-srv",
          name: "OAuth MCP",
          transport: "http",
          enabled: true,
          url: "https://mcp.example.com/v1",
          oauth: { enabled: true },
        },
      ]);
      setSecret(
        ctx,
        mcpOAuthSecretKey("global", "oauth-srv"),
        JSON.stringify({
          accessToken: "oauth-acp-bearer-123",
          tokenType: "Bearer",
          resource: "https://mcp.example.com/v1",
          expiresAt: Date.now() + 3600_000,
        })
      );

      // Sync mcpServersForAcp stays backward compatible (no async OAuth injection)
      const syncAcp = mcpServersForAcp(ctx, root) as { name: string; headers?: { name: string; value: string }[] }[];
      expect(syncAcp[0]?.headers).toEqual([]);

      // Async resolveMcpServersForAcp injects OAuth token for trusted workspace
      const trustedAcp = (await resolveMcpServersForAcp(ctx, root)) as { name: string; headers?: { name: string; value: string }[] }[];
      expect(trustedAcp[0]?.headers).toContainEqual({ name: "Authorization", value: "Bearer oauth-acp-bearer-123" });

      // Async resolveMcpServersForAcp MUST NOT inject OAuth token for untrusted workspace
      const untrustedAcp = (await resolveMcpServersForAcp(ctx, untrustedRoot)) as { name: string; headers?: { name: string; value: string }[] }[];
      expect(untrustedAcp[0]?.headers).toEqual([]);

      // byok.ts isMcpToolReadOnly policy checks:
      // 1. openWorldHint === true ALWAYS requires confirmation (even if readOnlyHint === true)
      expect(
        isMcpToolReadOnly({
          serverId: "web",
          serverName: "Web",
          transport: "stdio",
          tool: { name: "get_page", annotations: { readOnlyHint: true, openWorldHint: true } },
        })
      ).toBe(false);

      // 2. Remote MCP (http / sse) requires explicit annotations.readOnlyHint === true (no name heuristic fallback)
      expect(
        isMcpToolReadOnly({
          serverId: "rem",
          serverName: "Remote",
          transport: "http",
          tool: { name: "get_repository" },
        })
      ).toBe(false);
      expect(
        isMcpToolReadOnly({
          serverId: "rem",
          serverName: "Remote",
          transport: "sse",
          tool: { name: "list_issues" },
        })
      ).toBe(false);
      // Remote HTTP/SSE servers are never auto-approved based on self-declared readOnlyHint (G2-C hardening)
      expect(
        isMcpToolReadOnly({
          serverId: "rem",
          serverName: "Remote",
          transport: "http",
          tool: { name: "get_repository", annotations: { readOnlyHint: true, openWorldHint: false } },
        })
      ).toBe(false);

      // 3. Local stdio keeps heuristic fallback when annotations are absent
      expect(
        isMcpToolReadOnly({
          serverId: "loc",
          serverName: "Local",
          transport: "stdio",
          tool: { name: "get_repository" },
        })
      ).toBe(true);
      expect(
        isMcpToolReadOnly({
          serverId: "loc",
          serverName: "Local",
          transport: "stdio",
          tool: { name: "delete_repository" },
        })
      ).toBe(false);
    } finally {
      fs.rmSync(untrustedRoot, { recursive: true, force: true });
    }
  });

  it("P2-9: handles concurrent Streamable HTTP 404 session re-init, SSE POST 401 OAuth refresh, and closeMcpServerClient eviction", async () => {
    const { ctx, root } = makeCtx();
    let activeSid = "sid-1";
    let initCount = 0;
    let failedSid1 = false;
    let sseAuthedToken = "tok-v1";
    let ssePost401Once = true;
    let sseStreamRes: http.ServerResponse | null = null;
    let deleteCount = 0;

    const srv = http.createServer((req, res) => {
      if (req.url === "/token" && req.method === "POST") {
        sseAuthedToken = "tok-v2";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ access_token: "tok-v2", refresh_token: "ref-v2", expires_in: 3600, token_type: "Bearer" }));
        return;
      }
      if (req.url === "/mcp-concurrent" && req.method === "DELETE") {
        deleteCount++;
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === "/mcp-concurrent" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string; params?: { name?: string } };
          if (msg.method === "initialize") {
            initCount++;
            activeSid = `sid-${initCount}`;
            setTimeout(() => {
              res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": activeSid });
              res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: MCP_LATEST_PROTOCOL_VERSION, capabilities: { tools: {} } } }));
            }, 25);
            return;
          }
          if (msg.id === undefined) {
            res.writeHead(202, { "Mcp-Session-Id": activeSid });
            res.end();
            return;
          }
          if (
            msg.method === "tools/call" &&
            (req.headers["mcp-session-id"] === "sid-1" || (msg.params?.name === "mutateC" && req.headers["mcp-session-id"] === "sid-2"))
          ) {
            failedSid1 = true;
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "expired" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": activeSid });
          if (msg.method === "tools/list") {
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  tools: [
                    { name: "pingA", annotations: { readOnlyHint: true, idempotentHint: true } },
                    { name: "pingB", annotations: { readOnlyHint: true, idempotentHint: true } },
                    { name: "mutateC", annotations: { readOnlyHint: false, destructiveHint: true } },
                  ],
                },
              })
            );
            return;
          }
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `${msg.params?.name}:${activeSid}` }] } }));
        });
        return;
      }
      if (req.url === "/sse-oauth" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write("event: endpoint\ndata: /sse-oauth-post\n\n");
        sseStreamRes = res;
        return;
      }
      if (req.url === "/sse-oauth-post" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: number; method?: string };
          if (msg.method === "tools/call" && ssePost401Once && req.headers.authorization === "Bearer tok-v1") {
            ssePost401Once = false;
            res.writeHead(401, { "WWW-Authenticate": 'Bearer error="invalid_token"' });
            res.end();
            return;
          }
          if (msg.method === "tools/call" && req.headers.authorization !== `Bearer ${sseAuthedToken}`) {
            res.writeHead(401);
            res.end();
            return;
          }
          res.writeHead(202);
          res.end();
          if (sseStreamRes && msg.id !== undefined) {
            const result =
              msg.method === "initialize"
                ? { protocolVersion: "2024-11-05", capabilities: { tools: {} } }
                : msg.method === "tools/list"
                  ? { tools: [{ name: "sse_tool", annotations: { readOnlyHint: true, idempotentHint: true } }] }
                  : { content: [{ type: "text", text: `refreshed:${req.headers.authorization}` }] };
            sseStreamRes.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address() as { port: number };
    const httpUrl = `http://127.0.0.1:${port}/mcp-concurrent`;
    const sseUrl = `http://127.0.0.1:${port}/sse-oauth`;

    try {
      // 1. Concurrent 404 session expiry -> single re-init, both concurrent calls succeed
      await saveGlobalMcpServers(ctx, [{ id: "conc-http", name: "Conc HTTP", transport: "http", enabled: true, url: httpUrl }]);
      await listAllMcpTools(ctx, root);
      const [r1, r2] = await Promise.all([
        callMcpTool(ctx, "conc-http", "pingA", {}, root),
        callMcpTool(ctx, "conc-http", "pingB", {}, root),
      ]);
      expect(failedSid1).toBe(true);
      expect(initCount).toBe(2); // Initial + single shared re-init
      expect(r1.content[0]?.text).toBe("pingA:sid-2");
      expect(r2.content[0]?.text).toBe("pingB:sid-2");

      // Non-idempotent tool must NOT be auto-replayed on 404 session expiry (G4-A)
      await expect(callMcpTool(ctx, "conc-http", "mutateC", {}, root)).rejects.toThrow(/non-idempoten/i);

      // 2. closeMcpServerClient evicts and closes the pooled client (sending DELETE)
      closeMcpServerClient("conc-http");
      const deadline = Date.now() + 2000;
      while (deleteCount === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(deleteCount).toBe(1);

      // 3. Legacy SSE POST 401 -> refreshes OAuth token once and succeeds
      setSecret(
        ctx,
        mcpOAuthSecretKey("global", "sse-oauth-srv"),
        JSON.stringify({
          accessToken: "tok-v1",
          refreshToken: "ref-v1",
          tokenType: "Bearer",
          resource: sseUrl,
          tokenEndpoint: `http://127.0.0.1:${port}/token`,
          clientId: "cid-1",
          expiresAt: Date.now() + 3600_000,
        })
      );
      const sseClient = await connectMcpServer(
        {
          id: "sse-oauth-srv",
          name: "SSE OAuth",
          transport: "sse",
          enabled: true,
          scope: "global",
          url: sseUrl,
          oauth: { enabled: true },
        },
        root,
        undefined,
        ctx
      );
      try {
        await sseClient.listTools();
        const out = await sseClient.callTool("sse_tool", {});
        expect(out.content[0]?.text).toBe("refreshed:Bearer tok-v2");
      } finally {
        sseClient.close();
      }
    } finally {
      (sseStreamRes as http.ServerResponse | null)?.end();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
