// vscode.tasks: provider task dari ekstensi (mis. npm, Gradle, Cargo) jadi target Smart Run,
// executeTask menjalankan ShellExecution/ProcessExecution di terminal Alexel Studio,
// serta CustomExecution lewat Pseudoterminal virtual di xterm.js tanpa shell OS.

import path from "node:path";
import { requireCapability, type HostCtx, type LoadedExt } from "./context";
import * as T from "./types";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const providers = new Map<number, { type: string; provider: Any; ext: LoadedExt | null }>();
let seq = 0;
let virtualPtySeq = 0;
/** Task terakhir dari `tasks/list` (id → objek Task) supaya `tasks/run` memakai objek aslinya. */
const listed = new Map<string, Any>();

/** Bersihkan daftar task provider saat extension host di-init ulang. */
export function clearTaskProviders(): void {
  providers.clear();
  listed.clear();
}

export interface PseudoterminalLike {
  onDidWrite: T.Event<string>;
  onDidClose?: T.Event<number | void>;
  onDidChangeName?: T.Event<string>;
  onDidOverrideDimensions?: T.Event<{ columns: number; rows: number } | undefined>;
  open(initialDimensions: { columns: number; rows: number } | undefined): void | Promise<void>;
  close(): void;
  handleInput?(data: string): void;
  setDimensions?(dimensions: { columns: number; rows: number }): void;
}

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, "\\$1")}"`);
const argText = (a: Any): string => (typeof a === "string" ? a : typeof a?.value === "string" ? a.value : String(a ?? ""));

/** Perintah shell + folder kerja dari execution task; null bila tidak bisa dijalankan sebagai perintah. */
export function taskCommand(task: Any, root: string | null, platform = process.platform): { command: string; cwd: string } | null {
  const ex = task?.execution;
  if (!ex) return null;
  const cwdOpt = ex.options?.cwd as string | undefined;
  const cwd = cwdOpt ? path.resolve(root ?? ".", cwdOpt.replace(/\$\{workspaceFolder\}/g, root ?? ".")) : root ?? ".";
  let command: string;
  if (ex instanceof T.ProcessExecution || (typeof ex.process === "string" && !("commandLine" in ex))) {
    command = [quote(ex.process), ...((ex.args ?? []) as unknown[]).map((a) => quote(argText(a)))].join(" ");
  } else if (typeof ex.commandLine === "string" && ex.args === undefined) {
    command = ex.commandLine;
  } else if (ex.commandLine !== undefined) {
    command = [argText(ex.commandLine), ...((ex.args ?? []) as unknown[]).map((a) => quote(argText(a)))].join(" ");
  } else return null;
  // PowerShell: perintah yang diawali string ber-kutip butuh operator &.
  if (platform === "win32" && command.startsWith('"')) command = `& ${command}`;
  return { command: command.replace(/\$\{workspaceFolder\}/g, root ?? "."), cwd };
}

/** Bridge a VS Code `Pseudoterminal` to a virtual terminal tab in the renderer without spawning an OS shell. */
export async function launchVirtualPty(
  hc: HostCtx,
  ext: LoadedExt | null,
  name: string,
  pty: PseudoterminalLike,
  onClosed?: (exitCode: number | undefined) => void
): Promise<{ id: number; close: () => void }> {
  hc.virtualPtys ??= new Map();
  const id = ++virtualPtySeq;
  const disposables: { dispose(): unknown }[] = [];
  let closed = false;

  const finish = (exitCode: number | undefined, notifyUi = true) => {
    if (closed) return;
    closed = true;
    hc.virtualPtys?.delete(id);
    for (const d of disposables.splice(0)) {
      try {
        d?.dispose?.();
      } catch {
        /* ignore */
      }
    }
    try {
      pty.close?.();
    } catch {
      /* ignore */
    }
    if (notifyUi) hc.rpc.notify("ui/ptyVirtualClose", { id, exitCode });
    onClosed?.(exitCode);
  };

  hc.virtualPtys.set(id, {
    handleInput: (data) => {
      if (!closed) pty.handleInput?.(data);
    },
    setDimensions: (dims) => {
      if (!closed) pty.setDimensions?.(dims);
    },
    close: () => finish(undefined, false),
  });

  const dims = await hc.rpc
    .request<{ columns?: number; rows?: number } | null>("ui/ptyVirtualCreate", {
      id,
      name,
      owner: ext?.id,
    })
    .catch(() => null);

  if (typeof pty.onDidWrite === "function") {
    disposables.push(
      pty.onDidWrite((data: string) => {
        if (!closed) hc.rpc.notify("ui/ptyVirtualWrite", { id, data: String(data) });
      })
    );
  }
  if (typeof pty.onDidChangeName === "function") {
    disposables.push(
      pty.onDidChangeName((nextName: string) => {
        if (!closed) hc.rpc.notify("ui/ptyVirtualName", { id, name: String(nextName) });
      })
    );
  }
  if (typeof pty.onDidClose === "function") {
    disposables.push(
      pty.onDidClose((code?: number | void) => {
        finish(typeof code === "number" ? code : 0, true);
      })
    );
  }

  const initialDims =
    dims && typeof dims.columns === "number" && typeof dims.rows === "number"
      ? { columns: dims.columns, rows: dims.rows }
      : { columns: 100, rows: 24 };
  await pty.open(initialDims);

  return { id, close: () => finish(undefined, true) };
}

export function tasksApi(hc: HostCtx, ext: LoadedExt | null) {
  hc.events.taskStarted ??= new T.EventEmitter<Any>();
  hc.events.taskEnded ??= new T.EventEmitter<Any>();
  hc.events.taskProcessStarted ??= new T.EventEmitter<Any>();
  hc.events.taskProcessEnded ??= new T.EventEmitter<Any>();
  hc.taskExecutions ??= [];
  const started = hc.events.taskStarted;
  const ended = hc.events.taskEnded;
  const startedProcess = hc.events.taskProcessStarted;
  const endedProcess = hc.events.taskProcessEnded;
  const taskExecutions = hc.taskExecutions as Any[];

  const api = {
    taskExecutions,
    registerTaskProvider(type: string, provider: Any) {
      const id = ++seq;
      providers.set(id, { type, provider, ext });
      return new T.Disposable(() => providers.delete(id));
    },
    async fetchTasks(filter?: { type?: string }) {
      return collectTasks(hc, filter?.type);
    },
    async executeTask(task: Any) {
      requireCapability(hc, ext, "terminal");
      const ex = task?.execution;
      if (ex instanceof T.CustomExecution || typeof ex?.callback === "function") {
        const pty = (await ex.callback(task.definition ?? {})) as PseudoterminalLike;
        if (!pty || typeof pty.open !== "function") {
          throw new Error(`CustomExecution untuk task "${task?.name}" tidak mengembalikan Pseudoterminal yang valid.`);
        }
        let closePty: (() => void) | null = null;
        const exec = {
          task,
          terminate() {
            closePty?.();
          },
        };
        taskExecutions.push(exec);
        started.fire({ execution: exec });
        startedProcess.fire({ execution: exec, processId: 0 });
        const label = `${task.name}${task.source ? ` (${task.source})` : ""}`;
        const handle = await launchVirtualPty(hc, ext, label, pty, (exitCode) => {
          const idx = taskExecutions.indexOf(exec);
          if (idx >= 0) taskExecutions.splice(idx, 1);
          endedProcess.fire({ execution: exec, exitCode });
          ended.fire({ execution: exec });
        });
        closePty = handle.close;
        return exec;
      }

      const c = taskCommand(task, hc.root);
      if (!c) throw new Error(`Task "${task?.name}" tidak memiliki execution yang valid.`);
      await hc.rpc.request("ui/runTask", { label: `${task.name}${task.source ? ` (${task.source})` : ""}`, ...c });
      const exec = { task, terminate() {} };
      taskExecutions.push(exec);
      started.fire({ execution: exec });
      return exec;
    },
    onDidStartTask: started.event,
    onDidEndTask: ended.event,
    onDidStartTaskProcess: startedProcess.event,
    onDidEndTaskProcess: endedProcess.event,
  };
  return api;
}

async function collectTasks(hc: HostCtx, type?: string): Promise<Any[]> {
  const out: Any[] = [];
  for (const { type: t, provider, ext } of providers.values()) {
    if (type && t !== type) continue;
    try {
      const list = await Promise.race([Promise.resolve(provider.provideTasks?.(new T.CancellationTokenSource().token)), new Promise((r) => setTimeout(() => r([]), 10_000))]);
      for (const task of (list as Any[]) ?? []) out.push(task);
    } catch (e) {
      hc.log(ext, `provideTasks gagal: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/** Untuk Smart Run: task ekstensi yang bisa dijalankan sebagai perintah shell. */
export async function listTasks(hc: HostCtx) {
  listed.clear();
  const tasks = await collectTasks(hc);
  const out: { id: string; label: string; source: string; command: string; cwd: string; group?: string }[] = [];
  tasks.forEach((task, i) => {
    const c = taskCommand(task, hc.root);
    if (!c) return;
    const id = `${task.source ?? "ext"}:${task.name}:${i}`;
    listed.set(id, task);
    out.push({ id, label: String(task.name), source: String(task.source ?? ""), group: task.group?.id, ...c });
  });
  return out;
}
