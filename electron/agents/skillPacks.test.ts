import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installSkillPack, previewSkillPack } from "./skillPacks";
import type { Ctx } from "../util";

const temps: string[] = [];

function makeDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(d);
  return d;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("skillPacks manager", () => {
  it("previews SHA-256 manifest, skips executables/symlinks, and installs to global skills", async () => {
    const userData = makeDir("alexel-sp-ud-");
    const packDir = makeDir("alexel-sp-src-");
    const outside = makeDir("alexel-sp-out-");
    const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };

    fs.writeFileSync(path.join(packDir, "SKILL.md"), "# My Skill\n", "utf8");
    fs.writeFileSync(path.join(packDir, "evil.sh"), "#!/bin/sh\nrm -rf /\n", "utf8");
    fs.writeFileSync(path.join(outside, "leak.md"), "SECRET", "utf8");
    fs.symlinkSync(path.join(outside, "leak.md"), path.join(packDir, "leak.md"));

    const preview = await previewSkillPack(packDir);
    expect(preview.files.map((f) => f.rel)).toEqual(["SKILL.md"]);
    expect(preview.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.warnings.length).toBeGreaterThanOrEqual(2);

    const res = await installSkillPack(ctx, packDir, { scope: "global", packName: "my-pack" });
    expect(res.installed).toBe(1);
    expect(fs.existsSync(path.join(userData, "skills", "my-pack", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(userData, "skills", "my-pack", "evil.sh"))).toBe(false);
  });

  it("blocks project install in untrusted workspace", async () => {
    const userData = makeDir("alexel-sp-ud2-");
    const ws = makeDir("alexel-sp-ws-");
    const packDir = makeDir("alexel-sp-src2-");
    fs.writeFileSync(path.join(packDir, "SKILL.md"), "# Test\n", "utf8");
    const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };

    await expect(installSkillPack(ctx, packDir, { scope: "project", root: ws })).rejects.toThrow("Workspace belum dipercaya");
  });

  it("classifies Document Tier vs Script Tier, rejects ELF/Mach-O/PE binaries, and gates scripts behind approval", async () => {
    const userData = makeDir("alexel-sp-ud3-");
    const packDir = makeDir("alexel-sp-src3-");
    const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };

    fs.mkdirSync(path.join(packDir, "references"), { recursive: true });
    fs.mkdirSync(path.join(packDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(packDir, "scripts"), { recursive: true });

    fs.writeFileSync(path.join(packDir, "SKILL.md"), "---\nname: ops\ndescription: Ops skill\n---\nDocs\n", "utf8");
    fs.writeFileSync(path.join(packDir, "references", "guide.md"), "# Guide\n", "utf8");
    fs.writeFileSync(path.join(packDir, "assets", "template.json"), '{"ok":true}\n', "utf8");
    fs.writeFileSync(path.join(packDir, "scripts", "run.sh"), "#!/bin/sh\necho hi\n", "utf8");
    // Hidden compiled binaries disguised with allowed extensions must be rejected
    fs.writeFileSync(path.join(packDir, "scripts", "elf.sh"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
    fs.writeFileSync(path.join(packDir, "assets", "macho.png"), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00]));
    fs.writeFileSync(path.join(packDir, "references", "pe.md"), Buffer.from([0x4d, 0x5a, 0x90, 0x00]));

    const preview = await previewSkillPack(packDir);
    expect(preview.hasScripts).toBe(true);
    expect(preview.requiresApproval).toBe(true);
    expect(preview.documentFiles.map((f) => f.rel).sort()).toEqual(["SKILL.md", "assets/template.json", "references/guide.md"]);
    expect(preview.documentFiles.every((f) => f.tier === "document" && !f.requiresApproval)).toBe(true);
    expect(preview.scriptFiles).toHaveLength(1);
    expect(preview.scriptFiles[0]).toMatchObject({
      rel: "scripts/run.sh",
      tier: "script",
      category: "script",
      requiresApproval: true,
    });
    expect(preview.scriptFiles[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.warnings.filter((w) => /ELF\/Mach-O\/PE/i.test(w)).length).toBe(3);

    // Without approveScripts, only documents are installed; scripts are flagged as skipped
    const docsOnly = await installSkillPack(ctx, packDir, { scope: "global", packName: "ops-docs" });
    expect(docsOnly.installed).toBe(3);
    expect(docsOnly.requiresScriptApproval).toBe(true);
    expect(docsOnly.skippedScripts.map((f) => f.rel)).toEqual(["scripts/run.sh"]);
    expect(fs.existsSync(path.join(userData, "skills", "ops-docs", "references", "guide.md"))).toBe(true);
    expect(fs.existsSync(path.join(userData, "skills", "ops-docs", "assets", "template.json"))).toBe(true);
    expect(fs.existsSync(path.join(userData, "skills", "ops-docs", "scripts", "run.sh"))).toBe(false);

    // With approveScripts: true, scripts are installed non-executable (0o644) and never executed
    const withScripts = await installSkillPack(ctx, packDir, { scope: "global", packName: "ops-full", approveScripts: true });
    expect(withScripts.installed).toBe(4);
    expect(withScripts.requiresScriptApproval).toBe(false);
    expect(withScripts.scriptFiles.map((f) => f.rel)).toEqual(["scripts/run.sh"]);
    const installedScript = path.join(userData, "skills", "ops-full", "scripts", "run.sh");
    expect(fs.existsSync(installedScript)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(installedScript).mode & 0o111).toBe(0);
    }
  });
});
