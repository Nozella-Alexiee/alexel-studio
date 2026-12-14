import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ctx } from "../util";
import {
  DEFAULT_MCP_REGISTRY_ID,
  DEFAULT_MCP_REGISTRY_URL,
  getMcpRegistries,
  getMcpRegistryServer,
  mapRegistryServerToConfig,
  searchMcpRegistry,
  type McpRegistryServerEntry,
} from "./mcpRegistry";

const temps: string[] = [];

function makeCtx(settings: Record<string, unknown> = {}): Ctx {
  const userData = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "alexel-mcpreg-")));
  temps.push(userData);
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(settings), "utf8");
  return {
    userData,
    emit: () => {},
    trash: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    reveal: () => {},
  };
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("MCP Registry client (`/v0.1/servers` & `server.json` mapper)", () => {
  it("defaults to Official MCP Registry and supports custom registries from settings.json", () => {
    const ctxDefault = makeCtx();
    const defs = getMcpRegistries(ctxDefault);
    expect(defs).toHaveLength(1);
    expect(defs[0]).toMatchObject({
      id: DEFAULT_MCP_REGISTRY_ID,
      baseUrl: DEFAULT_MCP_REGISTRY_URL,
      enabled: true,
    });

    const ctxCustom = makeCtx({
      mcpRegistries: [
        { id: "corp", name: "Corp MCP", baseUrl: "https://mcp.corp.example/", enabled: true },
        { id: "bad", name: "Bad", baseUrl: "file:///etc/passwd", enabled: true },
      ],
    });
    const list = getMcpRegistries(ctxCustom);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      id: "corp",
      name: "Corp MCP",
      baseUrl: "https://mcp.corp.example",
      enabled: true,
    });
  });

  it("sends search param only when query length >= 3, filters 1-2 char queries client-side, sends neutral UA, and fetches versions", async () => {
    const seenRequests: { path: string; search: string | null; ua: string; headers: http.IncomingHttpHeaders }[] = [];

    const catalog = [
      {
        server: {
          name: "io.github.modelcontextprotocol/filesystem",
          title: "Filesystem MCP",
          description: "Local file operations",
          version: "1.2.0",
          repository: { url: "https://github.com/modelcontextprotocol/servers", source: "github" },
          packages: [
            {
              registryType: "npm",
              identifier: "@modelcontextprotocol/server-filesystem",
              version: "1.2.0",
              packageArguments: [{ type: "positional", value: "/workspace" }],
            },
          ],
        },
        _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } },
      },
      {
        server: {
          name: "io.github.acme/db-tools",
          title: "DB Tools",
          description: "Database query assistant",
          version: "0.4.1",
          packages: [
            {
              registryType: "pypi",
              identifier: "acme-db-mcp",
              version: "0.4.1",
              environmentVariables: [
                { name: "DB_URL", description: "Database connection URL", isRequired: true, isSecret: true },
                { name: "DB_POOL", isRequired: false, isSecret: false, default: "5" },
              ],
            },
          ],
        },
      },
    ];

    const srv = http.createServer((req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1");
      seenRequests.push({
        path: u.pathname,
        search: u.searchParams.get("search"),
        ua: String(req.headers["user-agent"] ?? ""),
        headers: req.headers,
      });

      if (u.pathname === "/v0.1/servers") {
        const q = u.searchParams.get("search")?.toLowerCase();
        const filtered = q
          ? catalog.filter((c) => c.server.name.toLowerCase().includes(q) || c.server.description.toLowerCase().includes(q))
          : catalog;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ servers: filtered, metadata: { nextCursor: "cur-2", count: filtered.length } }));
        return;
      }

      if (u.pathname === "/v0.1/servers/io.github.acme%2Fdb-tools/versions/latest") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(catalog[1]));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address() as { port: number };

    try {
      const ctx = makeCtx({
        mcpRegistries: [{ id: "local-reg", name: "Local Mock Registry", baseUrl: `http://127.0.0.1:${port}`, enabled: true }],
      });

      // 1. Short 2-char query: must NOT pass `search=` to server, must filter client-side
      const shortRes = await searchMcpRegistry(ctx, { query: "db", limit: 20, registryId: "local-reg" });
      expect(seenRequests[0].search).toBeNull();
      expect(seenRequests[0].ua).toBe("AlexelStudio/5.0.0");
      expect(seenRequests[0].headers["x-machine-id"]).toBeUndefined();
      expect(shortRes.servers.map((s) => s.name)).toEqual(["io.github.acme/db-tools"]);
      expect(shortRes.nextCursor).toBe("cur-2");

      // 2. >= 3-char query: must pass `search=` to server
      const longRes = await searchMcpRegistry(ctx, { query: "file", limit: 10, cursor: "cur-1", registryId: "local-reg" });
      expect(seenRequests[1].search).toBe("file");
      expect(longRes.servers.map((s) => s.name)).toEqual(["io.github.modelcontextprotocol/filesystem"]);

      // 3. Fetch specific server version
      const detail = await getMcpRegistryServer(ctx, "io.github.acme/db-tools", "latest", "local-reg");
      expect(detail.name).toBe("io.github.acme/db-tools");
      expect(detail.version).toBe("0.4.1");
      expect(detail.packages[0]?.registryType).toBe("pypi");
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("maps npm, pypi, oci packages and streamable-http/sse remotes to McpServerConfig with Keychain secret references", () => {
    // 1. npm package
    const npmEntry: McpRegistryServerEntry = {
      name: "io.github.org/fs-server",
      title: "FS Server",
      version: "2.1.0",
      packages: [
        {
          registryType: "npm",
          identifier: "@org/mcp-fs",
          version: "2.1.0",
          packageArguments: [{ type: "positional", value: "." }],
          environmentVariables: [
            { name: "API_KEY", isRequired: true, isSecret: true },
            { name: "LOG_LEVEL", isRequired: false, isSecret: false, default: "info" },
          ],
        },
      ],
      remotes: [],
      registryId: "official-mcp",
      registryName: "Official",
    };
    const npmPreview = mapRegistryServerToConfig(npmEntry, { envValues: { API_KEY: "plaintext-never-stored" } });
    expect(npmPreview.sourceKind).toBe("package");
    expect(npmPreview.config.transport).toBe("stdio");
    expect(npmPreview.config.command).toBe("npx");
    expect(npmPreview.config.args).toEqual(["-y", "@org/mcp-fs@2.1.0", "."]);
    expect(npmPreview.config.env?.API_KEY).toBe(`secret:mcp:${npmPreview.serverId}:API_KEY`);
    expect(npmPreview.config.env?.LOG_LEVEL).toBe("info");
    expect(JSON.stringify(npmPreview.config)).not.toContain("plaintext-never-stored");
    expect(npmPreview.secretKeys).toEqual([{ kind: "env", name: "API_KEY", secretKey: `mcp:${npmPreview.serverId}:API_KEY` }]);

    // 2. pypi package
    const pypiEntry: McpRegistryServerEntry = {
      name: "io.github.org/py-server",
      version: "0.9.0",
      packages: [{ registryType: "pypi", identifier: "mcp-py-tools", version: "0.9.0" }],
      remotes: [],
      registryId: "official-mcp",
      registryName: "Official",
    };
    const pypiPreview = mapRegistryServerToConfig(pypiEntry);
    expect(pypiPreview.config.command).toBe("uvx");
    expect(pypiPreview.config.args).toEqual(["mcp-py-tools==0.9.0"]);

    // 3. oci container package (passes env keys via `-e KEY`, never `-e KEY=secret`)
    const ociEntry: McpRegistryServerEntry = {
      name: "io.github.org/docker-server",
      version: "1.0.0",
      packages: [
        {
          registryType: "oci",
          identifier: "ghcr.io/org/mcp-server",
          version: "1.0.0",
          environmentVariables: [
            { name: "GH_TOKEN", isRequired: true, isSecret: true },
            { name: "MODE", isRequired: false, isSecret: false, default: "readonly" },
          ],
        },
      ],
      remotes: [],
      registryId: "official-mcp",
      registryName: "Official",
    };
    const ociPreview = mapRegistryServerToConfig(ociEntry);
    expect(ociPreview.config.command).toBe("docker");
    expect(ociPreview.config.args).toEqual(["run", "-i", "--rm", "-e", "GH_TOKEN", "-e", "MODE", "ghcr.io/org/mcp-server:1.0.0"]);
    expect(ociPreview.config.env?.GH_TOKEN).toBe(`secret:mcp:${ociPreview.serverId}:GH_TOKEN`);

    // 4. remotes (streamable-http and sse)
    const remoteEntry: McpRegistryServerEntry = {
      name: "com.example/cloud-mcp",
      title: "Cloud MCP",
      version: "3.0.0",
      packages: [],
      remotes: [
        {
          type: "streamable-http",
          url: "https://mcp.example.com/v1",
          headers: [
            { name: "Authorization", isRequired: true, isSecret: true },
            { name: "X-Region", isRequired: false, isSecret: false, default: "ap-southeast-1" },
          ],
        },
        {
          type: "sse",
          url: "https://mcp.example.com/sse",
        },
      ],
      registryId: "official-mcp",
      registryName: "Official",
    };
    const httpPreview = mapRegistryServerToConfig(remoteEntry, { selectedRemoteIndex: 0 });
    expect(httpPreview.sourceKind).toBe("remote");
    expect(httpPreview.config.transport).toBe("http");
    expect(httpPreview.config.url).toBe("https://mcp.example.com/v1");
    expect(httpPreview.config.headers).toEqual({
      Authorization: `secret:mcp:${httpPreview.serverId}:Authorization`,
      "X-Region": "ap-southeast-1",
    });

    const ssePreview = mapRegistryServerToConfig(remoteEntry, { selectedRemoteIndex: 1 });
    expect(ssePreview.config.transport).toBe("sse");
    expect(ssePreview.config.url).toBe("https://mcp.example.com/sse");
  });
});
