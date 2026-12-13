import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { queueClearCompleted, queueEnqueue, queueList, queueNotify, queueRemove, queueSetPaused, queueUpdate } from "./queue";
import type { Ctx } from "../util";

const temps: string[] = [];

function makeCtx(): Ctx {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "alexel-queue-"));
  temps.push(userData);
  return { userData, windowId: 1, emit: () => {}, trash: async () => {}, reveal: () => {} };
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("persistent agent task queue", () => {
  it("persists enqueue, status updates, pause/resume, remove, and clearCompleted", () => {
    const ctx = makeCtx();
    const ws = "/tmp/my-project";

    const t1 = queueEnqueue(ctx, { workspace: ws, tabKey: "tab1", agent: "claude", prompt: "Fix tests" });
    const t2 = queueEnqueue(ctx, { workspace: ws, tabKey: "tab1", agent: "claude", prompt: "Update docs" });
    expect(queueList(ctx, ws).tasks).toHaveLength(2);

    queueSetPaused(ctx, ws, true);
    expect(queueList(ctx, ws).paused).toBe(true);

    const updated = queueUpdate(ctx, ws, t1.id, { status: "done", finishedAt: Date.now() });
    expect(updated?.status).toBe("done");

    const cleared = queueClearCompleted(ctx, ws);
    expect(cleared.tasks.map((t) => t.id)).toEqual([t2.id]);

    expect(queueRemove(ctx, ws, t2.id)).toBe(true);
    expect(queueList(ctx, ws).tasks).toHaveLength(0);
  });

  it("handles queueNotify safely in non-Electron environments", () => {
    expect(typeof queueNotify("Done", "Task finished")).toBe("boolean");
  });

  it("validates queueEnqueue and queueUpdate payloads", () => {
    const ctx = makeCtx();
    const ws = "/tmp/my-project-val";
    expect(() => queueEnqueue(ctx, null as never)).toThrow(/tidak valid/i);
    expect(() => queueEnqueue(ctx, { workspace: ws, tabKey: "t", agent: "claude", prompt: "   " })).toThrow(/kosong/i);
    expect(() => queueEnqueue(ctx, { workspace: ws, tabKey: "t", agent: "claude", prompt: "x".repeat(100_001) })).toThrow(/batas/i);
    const task = queueEnqueue(ctx, { workspace: ws, tabKey: "t", agent: "claude", prompt: "Valid task" });
    expect(() => queueUpdate(ctx, ws, task.id, { status: "bogus" as never })).toThrow(/status/i);
  });
});
