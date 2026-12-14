import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverClaudeCommands, mergeClaudeInitLine } from "../claude";
import type { Ctx } from "../util";
import { discoverAcpCommands, prependAcpSkillsMetadata } from "./acp";
import { _test as agyTest, agyWarm, discoverAgyCommands, parseAgyCliCommands } from "./antigravity";
import { buildByokSystemPrompt, executeReadSkillTool } from "./byok";
import { _test as codexTest, codexWarm, discoverCodexCommands } from "./codex";

const temps: string[] = [];
const posix = process.platform === "win32" ? it.skip : it;

function makeDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}

function makeEnv(trusted: boolean) {
  const userData = makeDir("alexel-cmd-ud-");
  const homeDir = makeDir("alexel-cmd-home-");
  const workspace = makeDir("alexel-cmd-ws-");
  if (trusted) {
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
  }
  const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
  return { ctx, userData, homeDir, workspace };
}

afterEach(() => {
  agyTest.setLastModels([]);
  agyTest.clearCliCommandCache();
  codexTest.resetCache();
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("Native zero-hardcode / command & skill discovery", () => {
  it("discoverAgyCommands discovers builtin/config skills, trusted .agents skills & workflows, and enforces workspace trust", async () => {
    const { ctx, userData, homeDir, workspace } = makeEnv(false);

    // Global Antigravity skills
    const builtinSkill = path.join(homeDir, ".gemini", "antigravity", "builtin", "skills", "pdf");
    const configSkill = path.join(homeDir, ".gemini", "config", "skills", "lean-code");
    fs.mkdirSync(builtinSkill, { recursive: true });
    fs.mkdirSync(configSkill, { recursive: true });
    fs.writeFileSync(path.join(builtinSkill, "SKILL.md"), "---\nname: pdf\ndescription: Handle PDFs\n---\nBody", "utf8");
    fs.writeFileSync(path.join(configSkill, "SKILL.md"), "---\nname: lean-code\ndescription: Minimal code discipline\n---\nBody", "utf8");

    // Project Antigravity skills & workflows
    const projSkill = path.join(workspace, ".agents", "skills", "proj-deploy");
    const projWfDir = path.join(workspace, ".agents", "workflows");
    fs.mkdirSync(projSkill, { recursive: true });
    fs.mkdirSync(projWfDir, { recursive: true });
    fs.writeFileSync(path.join(projSkill, "SKILL.md"), "---\nname: proj-deploy\ndescription: Deploy project\n---\nDeploy", "utf8");
    fs.writeFileSync(path.join(projWfDir, "release.md"), "---\ndescription: Run release workflow\n---\nSteps", "utf8");

    // Untrusted workspace MUST NOT include project skills/workflows
    const untrusted = await discoverAgyCommands(ctx, workspace, { homeDir, bin: null, skipCliProbe: true });
    expect(untrusted.length).toBeGreaterThan(0);
    expect(untrusted.some((c) => c.name === "pdf" && c.source === "skill")).toBe(true);
    expect(untrusted.some((c) => c.name === "lean-code" && c.source === "skill")).toBe(true);
    expect(untrusted.some((c) => c.name === "plan" && c.source === "cli")).toBe(true);
    expect(untrusted.some((c) => c.name === "proj-deploy")).toBe(false);
    expect(untrusted.some((c) => c.name === "release")).toBe(false);

    // Trust workspace -> project skills & workflows are discovered
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
    const trusted = await discoverAgyCommands(ctx, workspace, { homeDir, bin: null, skipCliProbe: true });
    expect(trusted.some((c) => c.name === "proj-deploy" && c.source === "skill")).toBe(true);
    expect(trusted.some((c) => c.name === "release" && c.source === "workflow")).toBe(true);
  });

  posix("discoverAgyCommands parses live slash commands from mock agy CLI binary and caches with TTL", async () => {
    const { ctx, homeDir, workspace } = makeEnv(true);
    const binDir = makeDir("alexel-mock-agy-");
    const binPath = path.join(binDir, "agy");
    fs.writeFileSync(
      binPath,
      '#!/bin/sh\nif [ "$1" = "commands" ]; then\n  printf "Slash Commands:\\n  /turbo    Run turbo mode\\n  /audit    Security audit\\n"\nfi\n',
      { mode: 0o755 }
    );

    const parsed = parseAgyCliCommands("Slash Commands:\n  /turbo    Run turbo mode\n  /audit    Security audit\n");
    expect(parsed).toEqual([
      { name: "turbo", description: "Run turbo mode", source: "cli" },
      { name: "audit", description: "Security audit", source: "cli" },
    ]);

    const cmds = await discoverAgyCommands(ctx, workspace, { homeDir, bin: binPath });
    expect(cmds.some((c) => c.name === "turbo" && c.source === "cli")).toBe(true);
    expect(cmds.some((c) => c.name === "audit" && c.source === "cli")).toBe(true);

    // Verify agyWarm emits discovered commands (never hardcoded empty [])
    agyTest.setLastModels([{ value: "gemini-4-hydrogen", displayName: "Gemini 4", supportsEffort: false, supportedEffortLevels: [] }]);
    const emitted: unknown[] = [];
    const warmCtx: Ctx = { ...ctx, emit: (_ev, payload) => emitted.push(payload) };
    await agyWarm(warmCtx, "chat-agy-1", { cwd: workspace });
    expect(emitted.length).toBeGreaterThan(0);
    const line = JSON.parse((emitted[0] as { line: string }).line);
    expect(Array.isArray(line.response.response.commands)).toBe(true);
    expect(line.response.response.commands.length).toBeGreaterThan(0);
  });

  it("discoverCodexCommands combines RPC skills/prompts + ~/.codex + trusted <cwd>/.codex", async () => {
    const { ctx, userData, homeDir, workspace } = makeEnv(false);

    // Global ~/.codex prompts & skills
    fs.mkdirSync(path.join(homeDir, ".codex", "prompts"), { recursive: true });
    fs.mkdirSync(path.join(homeDir, ".codex", "skills", "refactor"), { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".codex", "prompts", "pr-review.md"), "---\ndescription: Review PR carefully\n---\nCheck diff", "utf8");
    fs.writeFileSync(path.join(homeDir, ".codex", "skills", "refactor", "SKILL.md"), "---\nname: refactor\ndescription: Safe refactor\n---\nBody", "utf8");

    // Project <cwd>/.codex prompts & skills
    fs.mkdirSync(path.join(workspace, ".codex", "prompts"), { recursive: true });
    fs.mkdirSync(path.join(workspace, ".codex", "skills", "secret-proj"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".codex", "prompts", "proj-prompt.md"), "---\ndescription: Project prompt\n---\nHi", "utf8");
    fs.writeFileSync(path.join(workspace, ".codex", "skills", "secret-proj", "SKILL.md"), "---\nname: secret-proj\ndescription: Project skill\n---\nHi", "utf8");

    // Mock RPC returning skills/list and failing prompts/list gracefully
    const mockRpc = {
      request: vi.fn(async (method: string) => {
        if (method === "skills/list") {
          return { data: [{ skills: [{ name: "rpc-skill", description: "From app-server RPC" }] }] };
        }
        throw new Error("Method not found");
      }),
    };

    const untrusted = await discoverCodexCommands(ctx, workspace, mockRpc, { homeDir });
    expect(untrusted.some((c) => c.name === "rpc-skill" && c.source === "skill")).toBe(true);
    expect(untrusted.some((c) => c.name === "pr-review" && c.source === "prompt")).toBe(true);
    expect(untrusted.some((c) => c.name === "refactor" && c.source === "skill")).toBe(true);
    expect(untrusted.some((c) => c.name === "compact" && c.source === "cli")).toBe(true);
    expect(untrusted.some((c) => c.name === "proj-prompt")).toBe(false);
    expect(untrusted.some((c) => c.name === "secret-proj")).toBe(false);

    // Trust workspace -> project .codex prompts & skills appear
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
    const trusted = await discoverCodexCommands(ctx, workspace, mockRpc, { homeDir });
    expect(trusted.some((c) => c.name === "proj-prompt" && c.source === "prompt")).toBe(true);
    expect(trusted.some((c) => c.name === "secret-proj" && c.source === "skill")).toBe(true);
  });

  it("discoverClaudeCommands and mergeClaudeInitLine merge live CLI commands with ~/.claude and trusted <cwd>/.claude", () => {
    const { ctx, userData, homeDir, workspace } = makeEnv(false);
    const claudeHome = path.join(homeDir, ".claude");
    fs.mkdirSync(path.join(claudeHome, "commands"), { recursive: true });
    fs.mkdirSync(path.join(claudeHome, "skills", "perf"), { recursive: true });
    fs.writeFileSync(path.join(claudeHome, "commands", "ship.md"), "---\ndescription: Ship release\n---\nShip it", "utf8");
    fs.writeFileSync(path.join(claudeHome, "skills", "perf", "SKILL.md"), "---\nname: perf\ndescription: Profile hot paths\n---\nProfile", "utf8");

    fs.mkdirSync(path.join(workspace, ".claude", "commands"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".claude", "commands", "local-only.md"), "---\ndescription: Local cmd\n---\nLocal", "utf8");

    expect(discoverClaudeCommands(ctx, workspace, { configDir: claudeHome }).some((c) => c.name === "local-only")).toBe(false);

    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
    const initResp = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "init-tab1",
        response: { models: [], commands: [{ name: "compact", description: "Compact context" }] },
      },
    });
    const mergedResp = JSON.parse(mergeClaudeInitLine(ctx, workspace, initResp, { configDir: claudeHome }));
    const names = mergedResp.response.response.commands.map((c: { name: string }) => c.name);
    expect(names).toContain("compact");
    expect(names).toContain("ship");
    expect(names).toContain("perf");
    expect(names).toContain("local-only");

    const sysInit = JSON.stringify({ type: "system", subtype: "init", slash_commands: ["/compact"] });
    const mergedSys = JSON.parse(mergeClaudeInitLine(ctx, workspace, sysInit, { configDir: claudeHome }));
    expect(mergedSys.slash_commands).toContain("ship");
    expect(mergedSys.slash_commands).toContain("local-only");
  });

  it("Progressive Disclosure in BYOK & ACP injects Tier 1 metadata only and loads full SKILL.md via ReadSkill on demand", () => {
    const { ctx, workspace } = makeEnv(true);
    const skillDir = path.join(workspace, ".alexel", "skills", "db-migrate");
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.mkdirSync(path.join(skillDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: db-migrate\ndescription: Safe database migrations\n---\nFULL_MIGRATION_BODY_SECRET",
      "utf8"
    );
    fs.writeFileSync(path.join(skillDir, "references", "postgres.md"), "Always backup first.", "utf8");
    fs.writeFileSync(path.join(skillDir, "scripts", "backup.sh"), "#!/bin/sh\necho backup\n", "utf8");

    // BYOK Tier 1: system prompt has compact metadata, NOT full SKILL.md body
    const sysPrompt = buildByokSystemPrompt(ctx, workspace, "default", "");
    expect(sysPrompt).toContain("db-migrate");
    expect(sysPrompt).toContain("Safe database migrations");
    expect(sysPrompt).toContain("hasScripts:true");
    expect(sysPrompt).not.toContain("FULL_MIGRATION_BODY_SECRET");

    // BYOK Tier 2/3: ReadSkill loads SKILL.md and references/ on demand, blocks scripts/
    const tier2 = executeReadSkillTool(ctx, workspace, { skill_id: "project:skill:db-migrate" });
    expect(tier2).toContain("FULL_MIGRATION_BODY_SECRET");
    expect(tier2).toContain("references/postgres.md");
    expect(tier2).toContain("scripts/backup.sh");

    const tier3 = executeReadSkillTool(ctx, workspace, { skill_id: "db-migrate", rel_path: "references/postgres.md" });
    expect(tier3).toContain("Always backup first.");

    expect(() => executeReadSkillTool(ctx, workspace, { skill_id: "db-migrate", rel_path: "scripts/backup.sh" })).toThrow(/scripts\//i);

    // ACP Tier 1: prepends compact metadata for regular prompts, leaves raw slash commands untouched
    const regular = prependAcpSkillsMetadata(ctx, workspace, [{ type: "text", text: "Fix the bug" }]);
    expect(regular.injected).toBe(true);
    expect(String(regular.prompt[0].text)).toContain("db-migrate");
    expect(String(regular.prompt[0].text)).not.toContain("FULL_MIGRATION_BODY_SECRET");

    const rawSlash = prependAcpSkillsMetadata(ctx, workspace, [{ type: "text", text: "/compact" }]);
    expect(rawSlash.injected).toBe(false);
    expect(rawSlash.prompt).toEqual([{ type: "text", text: "/compact" }]);

    // ACP commands discovery merges CLI commands + local skills
    const acpCmds = discoverAcpCommands(ctx, workspace, [{ name: "memory", description: "Show memory" }]);
    expect(acpCmds.some((c) => c.name === "memory" && c.source === "cli")).toBe(true);
    expect(acpCmds.some((c) => c.name === "db-migrate" && c.source === "skill")).toBe(true);
  });

  it("P1-8: agyWarm and codexWarm emit init-${key} with discovered commands even when models are empty", async () => {
    const { ctx, workspace } = makeEnv(true);
    // Add project skills/prompts so local discovery always has non-empty commands
    const agySkillDir = path.join(workspace, ".agents", "skills", "local-agy-skill");
    fs.mkdirSync(agySkillDir, { recursive: true });
    fs.writeFileSync(path.join(agySkillDir, "SKILL.md"), "---\nname: local-agy-skill\ndescription: Local Agy skill\n---\nBody", "utf8");

    const codexPromptsDir = path.join(workspace, ".codex", "prompts");
    fs.mkdirSync(codexPromptsDir, { recursive: true });
    fs.writeFileSync(path.join(codexPromptsDir, "local-codex-prompt.md"), "---\ndescription: Local Codex prompt\n---\nBody", "utf8");

    const origPath = process.env.PATH;
    const origHome = process.env.HOME;
    const emptyDir = makeDir("alexel-empty-bin-");
    process.env.PATH = emptyDir;
    process.env.HOME = emptyDir;
    try {
      agyTest.setLastModels([]);
      const agyEmitted: { run_id: string; line: string }[] = [];
      await agyWarm({ ...ctx, emit: (_ev, p) => agyEmitted.push(p as { run_id: string; line: string }) }, "tab-agy-empty", { cwd: workspace });
      expect(agyEmitted.length).toBeGreaterThan(0);
      const agyMsg = JSON.parse(agyEmitted[0].line);
      expect(agyMsg.response.request_id).toBe("init-tab-agy-empty");
      expect(agyMsg.response.response.models).toEqual([]);
      expect(agyMsg.response.response.commands.some((c: { name: string }) => c.name === "local-agy-skill")).toBe(true);

      codexTest.resetCache();
      const codexEmitted: { run_id: string; line: string }[] = [];
      await codexWarm({ ...ctx, emit: (_ev, p) => codexEmitted.push(p as { run_id: string; line: string }) }, "tab-codex-empty", { cwd: workspace });
      expect(codexEmitted.length).toBeGreaterThan(0);
      const codexMsg = JSON.parse(codexEmitted[0].line);
      expect(codexMsg.response.request_id).toBe("init-tab-codex-empty");
      expect(codexMsg.response.response.models).toEqual([]);
      expect(codexMsg.response.response.commands.some((c: { name: string }) => c.name === "local-codex-prompt")).toBe(true);
    } finally {
      process.env.PATH = origPath;
      process.env.HOME = origHome;
    }
  });
});
