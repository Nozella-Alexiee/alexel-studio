import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteProjectMemory, listProjectMemory, readProjectMemoryContext, saveProjectMemory } from "./memory";
import type { Ctx } from "../util";

const temps: string[] = [];

function setup(trusted: boolean) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-mem-ud-"));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-mem-ws-"));
  temps.push(userData, workspace);
  if (trusted) {
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ trustedFolders: [workspace] }), "utf8");
  }
  const ctx: Ctx = { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
  return { ctx, workspace };
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("project memory (.alexel/memory/)", () => {
  it("blocks access in untrusted workspaces", () => {
    const { ctx, workspace } = setup(false);
    expect(listProjectMemory(ctx, workspace)).toEqual({ entries: [], trusted: false });
    expect(() =>
      saveProjectMemory(ctx, workspace, { category: "architecture", title: "Stack", content: "React + Electron" })
    ).toThrow("Workspace belum dipercaya");
  });

  it("supports CRUD, secret rejection, and 6 KB context cap", () => {
    const { ctx, workspace } = setup(true);
    expect(() =>
      saveProjectMemory(ctx, workspace, {
        category: "preference",
        title: "Key",
        content: "sk-proj-1234567890abcdefghijklmnop",
      })
    ).toThrow("menolak API key");

    const e1 = saveProjectMemory(ctx, workspace, {
      category: "architecture",
      title: "State",
      content: "Use Zustand stores in src/state/store.ts",
    });
    const e2 = saveProjectMemory(ctx, workspace, {
      category: "convention",
      title: "Big",
      content: "x".repeat(3800),
    });
    saveProjectMemory(ctx, workspace, {
      category: "decision",
      title: "Big2",
      content: "y".repeat(3800),
    });

    const listed = listProjectMemory(ctx, workspace);
    expect(listed.trusted).toBe(true);
    expect(listed.entries).toHaveLength(3);

    const summary = readProjectMemoryContext(ctx, workspace, { maxChars: 6000 });
    expect(summary.length).toBeLessThanOrEqual(6000);
    expect(summary).toContain("Big2");

    expect(deleteProjectMemory(ctx, workspace, e1.id)).toBe(true);
    expect(deleteProjectMemory(ctx, workspace, e2.id)).toBe(true);
    expect(listProjectMemory(ctx, workspace).entries).toHaveLength(1);
  });

  it("rejects symlinked memory.json", () => {
    const { ctx, workspace } = setup(true);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-mem-out-"));
    temps.push(outside);
    const target = path.join(outside, "leak.json");
    fs.writeFileSync(target, "[]", "utf8");

    const memDir = path.join(workspace, ".alexel", "memory");
    fs.mkdirSync(memDir, { recursive: true });
    fs.symlinkSync(target, path.join(memDir, "memory.json"));

    expect(listProjectMemory(ctx, workspace).entries).toEqual([]);
    expect(readProjectMemoryContext(ctx, workspace)).toBe("");
  });
});
