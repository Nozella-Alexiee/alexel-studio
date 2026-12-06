import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MCP_GALLERY } from "../agents/mcpGallery";

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("i18n parity & stale-agent quality guard", () => {
  it("contains English translations in src/i18n/en.ts for all static tl() keys and MCP gallery items", () => {
    const root = process.cwd();
    const enText = fs.readFileSync(path.join(root, "src/i18n/en.ts"), "utf8");
    const existing = new Set(
      [...enText.matchAll(/^\s*"((?:[^"\\]|\\.)+)"\s*:/gm)].map((m) => JSON.parse(`"${m[1]}"`) as string)
    );
    const missing: string[] = [];
    for (const file of walkTs(path.join(root, "src"))) {
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(/\btl\(\s*"((?:[^"\\]|\\.)+)"/g)) {
        const key = JSON.parse(`"${m[1]}"`) as string;
        if (!existing.has(key)) missing.push(`${path.relative(root, file)}: ${key}`);
      }
    }
    for (const item of MCP_GALLERY) {
      if (!existing.has(item.description)) missing.push(`mcpGallery(${item.id}): ${item.description}`);
    }
    expect(missing).toEqual([]);
  });

  it("does not reference removed standalone Gemini CLI agent in Dashboard, registry, or README", () => {
    const root = process.cwd();
    const dashboard = fs.readFileSync(path.join(root, "src/panels/Dashboard.tsx"), "utf8");
    const registry = fs.readFileSync(path.join(root, "src/agents/registry.ts"), "utf8");
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");

    expect(dashboard).not.toContain("Claude Code, Codex, Gemini");
    expect(registry).not.toMatch(/id:\s*"gemini"/);
    expect(readme).not.toContain("Gemini CLI");
  });
});
