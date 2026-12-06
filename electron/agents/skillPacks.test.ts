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
});
