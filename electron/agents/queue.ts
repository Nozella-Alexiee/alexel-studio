// Antrean tugas otonom latar belakang per workspace:
// Disimpan persisten di `<userData>/agent-queues/<sha1(workspace)>.json` (atomic write),
// mendukung pause/resume, pembatalan, pembaruan status, dan notifikasi OS saat selesai.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Ctx } from "../util";

export type QueueTaskStatus = "queued" | "running" | "paused" | "done" | "failed" | "cancelled";

export interface AgentQueueTask {
  id: string;
  workspace: string;
  tabKey: string;
  agent: string;
  prompt: string;
  includeFile?: boolean;
  includeSelection?: boolean;
  status: QueueTaskStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  checkpointId?: string;
  error?: string;
}

interface QueueFile {
  paused: boolean;
  tasks: AgentQueueTask[];
}

function queuePath(ctx: Ctx, workspace: string): string {
  const hash = createHash("sha1").update(path.resolve(workspace || "global")).digest("hex").slice(0, 16);
  return path.join(ctx.userData, "agent-queues", `${hash}.json`);
}

function readQueueFile(ctx: Ctx, workspace: string): QueueFile {
  const file = queuePath(ctx, workspace);
  try {
    if (!fs.existsSync(file)) return { paused: false, tasks: [] };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<QueueFile>;
    return {
      paused: !!parsed.paused,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    };
  } catch {
    return { paused: false, tasks: [] };
  }
}

function writeQueueFile(ctx: Ctx, workspace: string, data: QueueFile): void {
  const file = queuePath(ctx, workspace);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function queueList(ctx: Ctx, workspace: string): QueueFile {
  return readQueueFile(ctx, workspace);
}

export function queueEnqueue(
  ctx: Ctx,
  input: {
    id?: string;
    workspace: string;
    tabKey: string;
    agent: string;
    prompt: string;
    includeFile?: boolean;
    includeSelection?: boolean;
  }
): AgentQueueTask {
  const data = readQueueFile(ctx, input.workspace);
  const task: AgentQueueTask = {
    id: input.id || `q${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    workspace: input.workspace,
    tabKey: input.tabKey,
    agent: input.agent,
    prompt: input.prompt,
    includeFile: input.includeFile,
    includeSelection: input.includeSelection,
    status: "queued",
    createdAt: Date.now(),
  };
  data.tasks.push(task);
  writeQueueFile(ctx, input.workspace, data);
  return task;
}

export function queueUpdate(
  ctx: Ctx,
  workspace: string,
  id: string,
  patch: Partial<Pick<AgentQueueTask, "status" | "startedAt" | "finishedAt" | "checkpointId" | "error" | "prompt">>
): AgentQueueTask | null {
  const data = readQueueFile(ctx, workspace);
  const idx = data.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const updated: AgentQueueTask = { ...data.tasks[idx], ...patch };
  data.tasks[idx] = updated;
  writeQueueFile(ctx, workspace, data);
  return updated;
}

export function queueRemove(ctx: Ctx, workspace: string, id: string): boolean {
  const data = readQueueFile(ctx, workspace);
  const next = data.tasks.filter((t) => t.id !== id);
  if (next.length === data.tasks.length) return false;
  data.tasks = next;
  writeQueueFile(ctx, workspace, data);
  return true;
}

export function queueSetPaused(ctx: Ctx, workspace: string, paused: boolean): QueueFile {
  const data = readQueueFile(ctx, workspace);
  data.paused = paused;
  writeQueueFile(ctx, workspace, data);
  return data;
}

export function queueClearCompleted(ctx: Ctx, workspace: string): QueueFile {
  const data = readQueueFile(ctx, workspace);
  data.tasks = data.tasks.filter((t) => t.status === "queued" || t.status === "running" || t.status === "paused");
  writeQueueFile(ctx, workspace, data);
  return data;
}

/** Tampilkan notifikasi OS saat tugas antrean selesai/gagal (aman bila berjalan di headless/test). */
export function queueNotify(title: string, body: string): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as { Notification?: { isSupported?: () => boolean; new (opts: { title: string; body: string }): { show: () => void } } };
    if (electron?.Notification?.isSupported?.()) {
      new electron.Notification({ title: title.slice(0, 120), body: body.slice(0, 240) }).show();
      return true;
    }
  } catch {
    /* headless / Vitest */
  }
  return false;
}
