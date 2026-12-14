import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deleteCustomSkillOrCommand,
  expandSkillTemplate,
  formatSkillsMetadataPrompt,
  listSkillsAndCommands,
  parseSkillFrontmatter,
  readSkillDocument,
  saveCustomSkillOrCommand,
} from "./skills";
import type { Ctx } from "../util";

const temps: string[] = [];

function setupEnv(trusted: boolean) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-skills-ud-"));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-skills-ws-"));
  temps.push(userData, workspace);
  if (trusted) {
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
  }
  const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
  return { ctx, userData, workspace };
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("custom skills & commands loader", () => {
  it("parses frontmatter and expands arguments safely", () => {
    const parsed = parseSkillFrontmatter("---\nname: review\ndescription: Review PR\nargument-hint: <branch>\n---\nCheck $1 with $ARGUMENTS and {{args}}");
    expect(parsed.name).toBe("review");
    expect(parsed.description).toBe("Review PR");
    expect(parsed.argumentHint).toBe("<branch>");
    expect(expandSkillTemplate(parsed.body, "main --strict")).toBe("Check main with main --strict and main --strict");
  });

  it("loads global skills always, and workspace skills only when trusted", () => {
    const { ctx, workspace } = setupEnv(false);
    saveCustomSkillOrCommand(ctx, workspace, {
      name: "global-audit",
      kind: "command",
      scope: "global",
      description: "Audit globally",
      body: "Audit $ARGUMENTS",
    });

    // Write project skill directly on disk for untrusted workspace
    const projSkillDir = path.join(workspace, ".alexel", "skills", "proj-only");
    fs.mkdirSync(projSkillDir, { recursive: true });
    fs.writeFileSync(path.join(projSkillDir, "SKILL.md"), "---\nname: proj-only\ndescription: Secret project skill\n---\nHello", "utf8");

    const untrustedRes = listSkillsAndCommands(ctx, workspace);
    expect(untrustedRes.projectTrusted).toBe(false);
    expect(untrustedRes.items.map((i) => i.name)).toEqual(["global-audit"]);

    // Trust workspace and verify project skill loads
    fs.writeFileSync(path.join(ctx.userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
    const trustedRes = listSkillsAndCommands(ctx, workspace);
    expect(trustedRes.projectTrusted).toBe(true);
    expect(trustedRes.items.map((i) => i.name).sort()).toEqual(["global-audit", "proj-only"]);
  });

  it("rejects symlink escapes in .alexel/commands", () => {
    const { ctx, workspace } = setupEnv(true);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-outside-"));
    temps.push(outside);
    const secretFile = path.join(outside, "leak.md");
    fs.writeFileSync(secretFile, "SECRET LEAK", "utf8");

    const cmdDir = path.join(workspace, ".alexel", "commands");
    fs.mkdirSync(cmdDir, { recursive: true });
    fs.symlinkSync(secretFile, path.join(cmdDir, "evil.md"));

    const res = listSkillsAndCommands(ctx, workspace);
    expect(res.items.some((i) => i.name === "evil")).toBe(false);
  });

  it("saves and deletes project skills when trusted", () => {
    const { ctx, workspace } = setupEnv(true);
    const saved = saveCustomSkillOrCommand(ctx, workspace, {
      name: "deploy-check",
      kind: "skill",
      scope: "project",
      description: "Pre-deploy checklist",
      body: "Verify $1",
    });
    expect(fs.existsSync(saved.filePath)).toBe(true);
    expect(deleteCustomSkillOrCommand(ctx, workspace, saved.id)).toBe(true);
    expect(fs.existsSync(saved.filePath)).toBe(false);
  });

  it("discovers nested skills/<pack>/<skill>/SKILL.md and rejects symlink targets on save", () => {
    const { ctx, workspace } = setupEnv(true);
    const nestedDir = path.join(workspace, ".alexel", "skills", "my-pack", "lint-fix");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, "SKILL.md"), "---\nname: lint-fix\ndescription: Nested pack skill\n---\nRun lint", "utf8");

    const listed = listSkillsAndCommands(ctx, workspace);
    expect(listed.items.some((i) => i.id === "project:skill:my-pack/lint-fix" && i.name === "lint-fix")).toBe(true);

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-skills-out-"));
    temps.push(outside);
    const targetFile = path.join(outside, "pwned.md");
    fs.writeFileSync(targetFile, "SAFE", "utf8");
    const cmdDir = path.join(workspace, ".alexel", "commands");
    fs.mkdirSync(cmdDir, { recursive: true });
    fs.symlinkSync(targetFile, path.join(cmdDir, "trap.md"));

    expect(() =>
      saveCustomSkillOrCommand(ctx, workspace, { name: "trap", kind: "command", scope: "project", body: "evil" })
    ).toThrow(/di luar|symlink/i);
    expect(fs.readFileSync(targetFile, "utf8")).toBe("SAFE");
  });

  it("parses full agentskills.io YAML frontmatter (license, compatibility, allowed-tools, metadata)", () => {
    const raw = [
      "---",
      "name: release-helper",
      "description: Guides release verification",
      "license: Apache-2.0",
      "compatibility: Requires Node.js 20+ and git",
      "allowed-tools: Bash(git:*) Read Write",
      "argument-hint: <version>",
      "metadata:",
      "  author: alexel-org",
      '  version: "2.1"',
      "---",
      "Release steps for $1",
    ].join("\n");
    const parsed = parseSkillFrontmatter(raw);
    expect(parsed.name).toBe("release-helper");
    expect(parsed.license).toBe("Apache-2.0");
    expect(parsed.compatibility).toBe("Requires Node.js 20+ and git");
    expect(parsed.allowedTools).toEqual(["Bash(git:*)", "Read", "Write"]);
    expect(parsed.metadata).toEqual({ author: "alexel-org", version: "2.1" });
    expect(parsed.argumentHint).toBe("<version>");
    expect(parsed.body).toBe("Release steps for $1");

    const listStyle = parseSkillFrontmatter(
      ["---", "name: list-tools", "allowedTools:", "  - Read", "  - Grep", "metadata: { team: core, tier: 1 }", "---", "Body"].join("\n")
    );
    expect(listStyle.allowedTools).toEqual(["Read", "Grep"]);
    expect(listStyle.metadata).toEqual({ team: "core", tier: "1" });
  });

  it("indexes references/, assets/, scripts/ (with SHA-256) and enforces readSkillDocument sandboxing", () => {
    const { ctx, workspace } = setupEnv(true);
    const skillDir = path.join(workspace, ".alexel", "skills", "pdf-ops");
    fs.mkdirSync(path.join(skillDir, "references"), { recursive: true });
    fs.mkdirSync(path.join(skillDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(skillDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: pdf-ops\ndescription: PDF workflow\nlicense: MIT\n---\nFull PDF instructions body SECRET_BODY_TOKEN",
      "utf8"
    );
    fs.writeFileSync(path.join(skillDir, "references", "guide.md"), "# Guide\nUse pypdf cleanly.", "utf8");
    fs.writeFileSync(path.join(skillDir, "assets", "schema.json"), '{"type":"object"}', "utf8");
    fs.writeFileSync(path.join(skillDir, "scripts", "merge.sh"), "#!/bin/sh\necho merge\n", "utf8");

    // Symlink escape inside references/ must be ignored & rejected
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-skill-ref-out-"));
    temps.push(outside);
    const secretOutside = path.join(outside, "escape.md");
    fs.writeFileSync(secretOutside, "TOP_SECRET", "utf8");
    fs.symlinkSync(secretOutside, path.join(skillDir, "references", "escape.md"));

    const listed = listSkillsAndCommands(ctx, workspace);
    const skill = listed.items.find((i) => i.name === "pdf-ops")!;
    expect(skill).toBeTruthy();
    expect(skill.license).toBe("MIT");
    expect(skill.references).toEqual(["references/guide.md"]);
    expect(skill.assets).toEqual(["assets/schema.json"]);
    expect(skill.hasScripts).toBe(true);
    expect(skill.scripts).toHaveLength(1);
    expect(skill.scripts[0].name).toBe("merge.sh");
    expect(skill.scripts[0].sha256).toMatch(/^[a-f0-9]{64}$/);

    // Tier 1 metadata prompt never includes full SKILL.md body
    const metaPrompt = formatSkillsMetadataPrompt(ctx, workspace);
    expect(metaPrompt).toContain("pdf-ops");
    expect(metaPrompt).toContain("hasScripts:true");
    expect(metaPrompt).not.toContain("SECRET_BODY_TOKEN");

    // Tier 2: ReadSkill loads SKILL.md on demand
    const mainDoc = readSkillDocument(ctx, workspace, skill.id);
    expect(mainDoc.relPath).toBe("SKILL.md");
    expect(mainDoc.content).toContain("SECRET_BODY_TOKEN");
    expect(mainDoc.references).toEqual(["references/guide.md"]);

    // Tier 3: ReadSkill loads references/ & assets/ read-only, blocks scripts/ & symlink escapes
    const refDoc = readSkillDocument(ctx, workspace, skill.id, "references/guide.md");
    expect(refDoc.content).toContain("Use pypdf cleanly.");
    const assetDoc = readSkillDocument(ctx, workspace, skill.id, "assets/schema.json");
    expect(assetDoc.content).toBe('{"type":"object"}');

    expect(() => readSkillDocument(ctx, workspace, skill.id, "scripts/merge.sh")).toThrow(/scripts\//i);
    expect(() => readSkillDocument(ctx, workspace, skill.id, "references/escape.md")).toThrow(/symlink|di luar/i);
    expect(() => readSkillDocument(ctx, workspace, skill.id, "../outside.md")).toThrow(/traversal|tidak valid|di luar/i);
  });
});
