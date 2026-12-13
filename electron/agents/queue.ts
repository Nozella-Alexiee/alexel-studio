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

const VALID_QUEUE_STATUSES = new Set<QueueTaskStatus>(["queued", "running", "paused", "done", "failed", "cancelled"]);
const MAX_QUEUE_PROMPT_CHARS = 100_000;

function readQueueFile(ctx: Ctx, workspace: string): QueueFile {
  const file = queuePath(ctx, workspace);
  try {
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile()) return { paused: false, tasks: [] };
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
  const dir = path.dirname(file);
  const dirSt = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (dirSt?.isSymbolicLink()) throw new Error("Direktori antrean tidak boleh berupa symlink.");
  fs.mkdirSync(dir, { recursive: true });
  const fileSt = fs.lstatSync(file, { throwIfNoEntry: false });
  if (fileSt?.isSymbolicLink()) throw new Error("Berkas antrean tidak boleh berupa symlink.");
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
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
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Payload antrean tidak valid.");
  }
  if (typeof input.workspace !== "string" || typeof input.tabKey !== "string" || !input.tabKey.trim() || typeof input.agent !== "string" || !input.agent.trim()) {
    throw new Error("Parameter antrean tidak valid.");
  }
  if (typeof input.prompt !== "string" || !input.prompt.trim()) {
    throw new Error("Prompt antrean tidak boleh kosong.");
  }
  if (input.prompt.length > MAX_QUEUE_PROMPT_CHARS) {
    throw new Error(`Prompt antrean melebihi batas maksimum (${MAX_QUEUE_PROMPT_CHARS} karakter).`);
  }
  const data = readQueueFile(ctx, input.workspace);
  const task: AgentQueueTask = {
    id: (typeof input.id === "string" && input.id.trim()) || `q${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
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
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("Patch antrean tidak valid.");
  }
  if (patch.status !== undefined && !VALID_QUEUE_STATUSES.has(patch.status)) {
    throw new Error("Status tugas antrean tidak valid.");
  }
  if (patch.prompt !== undefined) {
    if (typeof patch.prompt !== "string" || !patch.prompt.trim() || patch.prompt.length > MAX_QUEUE_PROMPT_CHARS) {
      throw new Error("Prompt tugas antrean tidak valid.");
    }
  }
  const data = readQueueFile(ctx, workspace);
  const idx = data.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const cleanPatch: Partial<Pick<AgentQueueTask, "status" | "startedAt" | "finishedAt" | "checkpointId" | "error" | "prompt">> = {};
  if (patch.status !== undefined) cleanPatch.status = patch.status;
  if (typeof patch.startedAt === "number") cleanPatch.startedAt = patch.startedAt;
  if (typeof patch.finishedAt === "number") cleanPatch.finishedAt = patch.finishedAt;
  if (typeof patch.checkpointId === "string") cleanPatch.checkpointId = patch.checkpointId;
  if (typeof patch.error === "string") cleanPatch.error = patch.error;
  if (patch.prompt !== undefined) cleanPatch.prompt = patch.prompt;
  const updated: AgentQueueTask = { ...data.tasks[idx], ...cleanPatch };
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

export function queueClearCompleted(ctx: Ctx, workspace: string, opts?: { includeActive?: boolean; tabKey?: string }): QueueFile {
  const data = readQueueFile(ctx, workspace);
  if (opts?.includeActive) {
    data.tasks = opts.tabKey
      ? data.tasks.filter((t) => t.tabKey !== opts.tabKey || t.status === "running")
      : data.tasks.filter((t) => t.status === "running");
  } else {
    data.tasks = data.tasks.filter((t) => t.status === "queued" || t.status === "running" || t.status === "paused");
  }
  writeQueueFile(ctx, workspace, data);
  return data;
}

export function queueClearAll(ctx: Ctx, workspace: string, tabKey?: string): QueueFile {
  return queueClearCompleted(ctx, workspace, { includeActive: true, tabKey });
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
