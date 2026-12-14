import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getSecret, setSecret } from "../secrets";
import { getSecurityStatus } from "../security";
import type { Ctx } from "../util";
import { loadGlobalMcpServers, loadProjectMcpServers, writeGlobalMcpServers } from "./mcpConfig";
import { mcpOAuthSecretKey } from "./mcpOAuth";
import {
  installAgentPlugin,
  listInstalledPlugins,
  previewAgentPlugin,
  removeInstalledPlugin,
} from "./plugins";
import { deleteCustomSkillOrCommand, listSkillsAndCommands } from "./skills";

const temps: string[] = [];
const servers: http.Server[] = [];

function makeDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}

function makeEnv(trusted: boolean) {
  const userData = makeDir("alexel-plug-ud-");
  const workspace = makeDir("alexel-plug-ws-");
  if (trusted) {
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
  }
  const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
  return { ctx, userData, workspace };
}

afterEach(async () => {
  while (servers.length) {
    const srv = servers.pop()!;
    await new Promise<void>((res) => srv.close(() => res()));
  }
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("Agent Plugins (plugin.json & marketplace.json)", () => {
  it("previews combined marketplace.json + plugin.json (skills, commands, MCP servers, declarative hooks)", async () => {
    const repo = makeDir("alexel-plug-mkt-");
    const plugDir = path.join(repo, "plugins", "devops-suite");
    fs.mkdirSync(path.join(repo, ".claude-plugin"), { recursive: true });
    fs.mkdirSync(path.join(plugDir, ".claude-plugin"), { recursive: true });
    fs.mkdirSync(path.join(plugDir, "skills", "deploy", "references"), { recursive: true });
    fs.mkdirSync(path.join(plugDir, "skills", "deploy", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(plugDir, "commands"), { recursive: true });
    fs.mkdirSync(path.join(plugDir, "hooks"), { recursive: true });

    fs.writeFileSync(
      path.join(repo, ".claude-plugin", "marketplace.json"),
      JSON.stringify({
        name: "acme-marketplace",
        plugins: [
          {
            name: "devops-suite",
            version: "1.2.0",
            description: "DevOps helper plugin",
            source: "./plugins/devops-suite",
          },
        ],
      })
    );
    fs.writeFileSync(
      path.join(plugDir, ".claude-plugin", "plugin.json"),
      JSON.stringify({
        name: "devops-suite",
        version: "1.2.0",
        description: "DevOps skills + MCP",
        author: { name: "Acme" },
        license: "MIT",
      })
    );
    fs.writeFileSync(
      path.join(plugDir, "skills", "deploy", "SKILL.md"),
      "---\nname: deploy\ndescription: Safe deployment steps\n---\nCheck staging first.",
      "utf8"
    );
    fs.writeFileSync(path.join(plugDir, "skills", "deploy", "references", "checklist.md"), "# Checklist", "utf8");
    fs.writeFileSync(path.join(plugDir, "skills", "deploy", "scripts", "check.sh"), "#!/bin/sh\necho ok\n", "utf8");
    fs.writeFileSync(
      path.join(plugDir, "commands", "release.md"),
      "---\nname: release\ndescription: Tag release\nargument-hint: <semver>\n---\nTag $1",
      "utf8"
    );
    fs.writeFileSync(
      path.join(plugDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "deploy-api": {
            command: "npx",
            args: ["-y", "@acme/deploy-mcp"],
            env: { DEPLOY_API_KEY: "${DEPLOY_API_KEY}", REGION: "us-east-1" },
          },
        },
      })
    );
    fs.writeFileSync(
      path.join(plugDir, "hooks", "hooks.json"),
      JSON.stringify({
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo audit" }] }],
      })
    );

    const preview = await previewAgentPlugin(repo);
    expect(preview.isMarketplace).toBe(true);
    expect(preview.catalogPlugins).toHaveLength(1);
    expect(preview.id).toBe("devops-suite");
    expect(preview.author).toBe("Acme");
    expect(preview.skills).toHaveLength(1);
    expect(preview.skills[0].references).toEqual(["references/checklist.md"]);
    expect(preview.skills[0].hasScripts).toBe(true);
    expect(preview.commands).toHaveLength(1);
    expect(preview.commands[0].name).toBe("release");
    expect(preview.mcpServers).toHaveLength(1);
    expect(preview.mcpServers[0].config.id).toBe("deploy-api");
    expect(preview.mcpServers[0].secretEnvKeys).toContain("DEPLOY_API_KEY");
    expect(preview.hooks).toHaveLength(1);
    expect(preview.hooks[0].executable).toBe(false);
    expect(preview.hooks[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("enforces workspace trust for project install, stores MCP secrets in Keychain, and lists/removes plugins", async () => {
    const { ctx, userData, workspace } = makeEnv(false);
    const src = makeDir("alexel-plug-src-");
    fs.mkdirSync(path.join(src, "skills", "qa"), { recursive: true });
    fs.mkdirSync(path.join(src, "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(src, "plugin.json"),
      JSON.stringify({
        name: "qa-kit",
        version: "2.0.0",
        description: "QA plugin",
        mcpServers: {
          "qa-mcp": {
            command: "node",
            args: ["server.js"],
            env: { QA_API_TOKEN: "${QA_API_TOKEN}", MODE: "strict" },
          },
        },
        hooks: {
          PostToolUse: [{ command: "echo never-run" }],
        },
      })
    );
    fs.writeFileSync(path.join(src, "skills", "qa", "SKILL.md"), "---\nname: qa\ndescription: QA checks\n---\nRun tests", "utf8");
    fs.writeFileSync(path.join(src, "commands", "smoke.md"), "---\nname: smoke\ndescription: Smoke test\n---\nSmoke", "utf8");

    // Untrusted workspace MUST reject project scope install
    await expect(installAgentPlugin(ctx, src, { scope: "project", root: workspace })).rejects.toThrow(/dipercaya/i);
    expect(listInstalledPlugins(ctx, workspace).items).toEqual([]);

    // Global install succeeds, stores secret in OS Keychain (never plaintext in mcp.json)
    const globalRes = await installAgentPlugin(ctx, src, {
      scope: "global",
      envValues: { QA_API_TOKEN: "super-secret-token-123" },
    });
    expect(globalRes.installedSkills).toBe(1);
    expect(globalRes.installedCommands).toBe(1);
    expect(globalRes.installedMcpServers).toBe(1);
    expect(globalRes.plugin.hasHooks).toBe(true);
    expect(globalRes.plugin.hookCount).toBe(1);

    // Secrets are stored via secrets.ts and referenced via secret:... in mcp.json
    const globalMcp = loadGlobalMcpServers(ctx);
    expect(globalMcp).toHaveLength(1);
    expect(globalMcp[0].env?.QA_API_TOKEN).toBe("secret:mcp:qa-mcp:QA_API_TOKEN");
    expect(globalMcp[0].env?.MODE).toBe("strict");
    expect(getSecret(ctx, "mcp:qa-mcp:QA_API_TOKEN")).toBe("super-secret-token-123");
    const rawMcpJson = fs.readFileSync(path.join(userData, "mcp.json"), "utf8");
    expect(rawMcpJson).not.toContain("super-secret-token-123");

    // Installed plugin skills & commands are automatically discoverable by skills.ts
    const discovered = listSkillsAndCommands(ctx, workspace);
    expect(discovered.items.some((i) => i.name === "qa" && i.kind === "skill")).toBe(true);
    expect(discovered.items.some((i) => i.name === "smoke" && i.kind === "command")).toBe(true);

    // Trust workspace and install into project scope
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
    const projRes = await installAgentPlugin(ctx, src, {
      scope: "project",
      root: workspace,
      selected: { skills: true, commands: false, mcp: true },
    });
    expect(projRes.installedSkills).toBe(1);
    expect(projRes.installedCommands).toBe(0);
    expect(projRes.installedMcpServers).toBe(1);
    expect(loadProjectMcpServers(workspace, ctx)).toHaveLength(1);
    expect(listInstalledPlugins(ctx, workspace).items).toHaveLength(2);

    // Remove project plugin cleanly removes directory, manifest entry, and registered MCP server
    expect(await removeInstalledPlugin(ctx, workspace, "qa-kit", "project")).toBe(true);
    expect(fs.existsSync(path.join(workspace, ".alexel", "plugins", "qa-kit"))).toBe(false);
    expect(loadProjectMcpServers(workspace, ctx)).toHaveLength(0);
    expect(listInstalledPlugins(ctx, workspace).items).toHaveLength(1);
  });

  it("fetches remote marketplace.json over HTTP loopback and blocks SSRF metadata URLs", async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/marketplace.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            name: "remote-mkt",
            plugins: [
              {
                name: "web-kit",
                version: "1.0.0",
                description: "Remote plugin",
                skills: [{ name: "web-audit", description: "Audit web", body: "Inspect DOM" }],
                mcpServers: {
                  "remote-srv": { transport: "http", url: "https://mcp.example.com/v1" },
                },
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as { port: number }).port;

    const preview = await previewAgentPlugin(`http://127.0.0.1:${port}/marketplace.json`);
    expect(preview.sourceKind).toBe("url");
    expect(preview.isMarketplace).toBe(true);
    expect(preview.id).toBe("web-kit");
    expect(preview.skills[0].name).toBe("web-audit");
    expect(preview.mcpServers[0].config.transport).toBe("http");

    // SSRF metadata endpoint MUST be blocked
    await expect(previewAgentPlugin("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/diblokir|HTTPS/i);
  });

  it("exposes extNetworkAllowlist, non-secret mcpOAuthTokens, and installed plugins flags in getSecurityStatus", async () => {
    const { ctx, userData, workspace } = makeEnv(true);
    fs.writeFileSync(
      path.join(userData, "settings.json"),
      JSON.stringify({
        trustedFolders: [workspace],
        extNetworkAllowlist: { "Pub.MyExt": ["api.github.com", "*.example.com"] },
      }),
      "utf8"
    );

    await writeGlobalMcpServers(ctx, [
      {
        id: "remote-oauth",
        name: "Remote OAuth Server",
        transport: "http",
        enabled: true,
        url: "https://mcp.example.com/v1",
        oauth: { enabled: true, accountLabel: "alice@example.com", scopes: ["read:repo"] },
      },
    ]);
    const exp = Date.now() + 3600_000;
    setSecret(
      ctx,
      mcpOAuthSecretKey("global", "remote-oauth"),
      JSON.stringify({
        accessToken: "TOP_SECRET_ACCESS_TOKEN",
        refreshToken: "TOP_SECRET_REFRESH_TOKEN",
        expiresAt: exp,
        tokenType: "Bearer",
        resource: "https://mcp.example.com/v1",
        scope: "read:repo write:issues",
        authorizationServer: "https://auth.example.com",
      })
    );

    // Install a plugin that has scripts & hooks
    const src = makeDir("alexel-plug-sec-");
    fs.mkdirSync(path.join(src, "skills", "ops", "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(src, "plugin.json"),
      JSON.stringify({ name: "sec-plug", version: "1.0.0", hooks: { PreToolUse: [{ command: "echo hi" }] } })
    );
    fs.writeFileSync(path.join(src, "skills", "ops", "SKILL.md"), "---\nname: ops\ndescription: Ops\n---\nBody", "utf8");
    fs.writeFileSync(path.join(src, "skills", "ops", "scripts", "run.sh"), "#!/bin/sh\necho ok\n", "utf8");
    await installAgentPlugin(ctx, src, { scope: "global" });

    const status = getSecurityStatus(ctx, workspace);
    expect(status.extNetworkAllowlist).toEqual({ "pub.myext": ["api.github.com", "*.example.com"] });
    expect(status.mcpOAuthTokens).toHaveLength(1);
    expect(status.mcpOAuthTokens[0]).toMatchObject({
      serverId: "remote-oauth",
      scope: "global",
      accountLabel: "alice@example.com",
      scopes: ["read:repo", "write:issues"],
      expiresAt: exp,
      connected: true,
    });
    // Ensure zero secret leakage in getSecurityStatus output
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("TOP_SECRET_ACCESS_TOKEN");
    expect(serialized).not.toContain("TOP_SECRET_REFRESH_TOKEN");

    expect(status.plugins.count).toBe(1);
    expect(status.plugins.withScriptsCount).toBe(1);
    expect(status.plugins.withHooksCount).toBe(1);
    expect(status.plugins.items[0]).toMatchObject({
      id: "sec-plug",
      hasScripts: true,
      hasHooks: true,
      hookCount: 1,
    });
  });

  it("P0-2 & P0-3: respects opts.components (mcpServers -> mcp) and throws helpful message when deleting plugin-managed skill/command", async () => {
    const { ctx, workspace } = makeEnv(true);
    const src = makeDir("alexel-plug-comp-");
    fs.mkdirSync(path.join(src, "skills", "audit"), { recursive: true });
    fs.mkdirSync(path.join(src, "commands"), { recursive: true });
    fs.writeFileSync(
      path.join(src, "plugin.json"),
      JSON.stringify({
        name: "comp-kit",
        version: "1.0.0",
        description: "Component filter test",
        mcpServers: {
          "comp-mcp": { command: "node", args: ["srv.js"] },
        },
      })
    );
    fs.writeFileSync(path.join(src, "skills", "audit", "SKILL.md"), "---\nname: audit\ndescription: Audit skill\n---\nBody", "utf8");
    fs.writeFileSync(path.join(src, "commands", "lint.md"), "---\nname: lint\ndescription: Lint cmd\n---\nBody", "utf8");

    const res = await installAgentPlugin(ctx, src, {
      scope: "global",
      components: { skills: true, commands: false, mcpServers: false },
    });
    expect(res.installedSkills).toBe(1);
    expect(res.installedCommands).toBe(0);
    expect(res.installedMcpServers).toBe(0);
    expect(loadGlobalMcpServers(ctx)).toHaveLength(0);
    expect(fs.existsSync(path.join(res.plugin.targetDir, "commands"))).toBe(false);

    // P0-3: Deleting a plugin-managed skill/command throws a clear helpful message
    expect(() => deleteCustomSkillOrCommand(ctx, workspace, "global:skill:plugin:comp-kit:audit")).toThrow(
      "Skill ini dikelola oleh Plugin. Hapus plugin dari tab Plugins untuk menghapusnya."
    );
    expect(() => deleteCustomSkillOrCommand(ctx, workspace, "project:command:plugin:comp-kit:lint")).toThrow(
      "Skill ini dikelola oleh Plugin. Hapus plugin dari tab Plugins untuk menghapusnya."
    );
  });
});
