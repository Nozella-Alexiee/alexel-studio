// Kernel Jupyter per berkas notebook di renderer: mulai, jalankan sel, status, dan event output.

import { create } from "zustand";
import { api, on } from "../lib/ipc";
import { useStore } from "../state/store";
import { fromHostNotebookOutputs, type HostNbOutput, type NbOutput } from "./model";

export interface KernelState {
  id: string | null;
  name: string | null;
  status: "none" | "starting" | "idle" | "busy" | "dead" | "error";
  error?: string;
}

export const useKernels = create<{ byPath: Record<string, KernelState> }>(() => ({ byPath: {} }));
const setK = (path: string, k: Partial<KernelState>) => useKernels.setState((s) => ({ byPath: { ...s.byPath, [path]: { ...(s.byPath[path] ?? { id: null, name: null, status: "none" }), ...k } } }));

export type CellEvent = { type: "output"; output: NbOutput } | { type: "clear" } | { type: "count"; count: number } | { type: "done"; status: string; count?: number };

interface ActiveCellHandler {
  path: string;
  kernelId: string;
  onEvent: (e: CellEvent) => void;
}

const cellHandlers = new Map<string, ActiveCellHandler>();

function settleCell(cellId: string, status: string) {
  const h = cellHandlers.get(cellId);
  if (!h) return;
  cellHandlers.delete(cellId);
  h.onEvent({ type: "done", status });
}

export function abortCellsForPath(path: string, status = "aborted") {
  for (const [cellId, h] of [...cellHandlers.entries()]) {
    if (h.path === path) {
      cellHandlers.delete(cellId);
      h.onEvent({ type: "done", status });
    }
  }
}

export function handleJupyterEvent(e: { kernel: string; cell?: string; type: string; state?: string; output?: NbOutput; count?: number; status?: string }) {
  if (e.type === "status") {
    for (const [path, k] of Object.entries(useKernels.getState().byPath)) {
      if (k.id === e.kernel) {
        const nextStatus = e.state === "busy" ? "busy" : e.state === "dead" ? "dead" : "idle";
        setK(path, { status: nextStatus });
        if (nextStatus === "dead") abortCellsForPath(path, "dead");
      }
    }
    return;
  }
  if (e.cell) {
    const h = cellHandlers.get(e.cell);
    if (!h) return;
    if (e.type === "done") cellHandlers.delete(e.cell);
    h.onEvent(e as unknown as CellEvent);
  }
}

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  void on<{ kernel: string; cell?: string; type: string; state?: string; output?: NbOutput; count?: number; status?: string }>("jupyter-event", handleJupyterEvent);
  // Tab notebook ditutup → kernel dimatikan (seperti VS Code).
  useStore.subscribe((s, prev) => {
    if (s.tabs === prev.tabs) return;
    for (const [path, k] of Object.entries(useKernels.getState().byPath)) if (k.id && !s.tabs[path]) void shutdownKernel(path);
  });
}

const starting = new Map<string, Promise<string>>();
/** Pesan galat ensureKernel bila tab notebook sudah ditutup sebelum kernel selesai dimulai (tidak perlu ditampilkan). */
export const NOTEBOOK_CLOSED = "NOTEBOOK_CLOSED";

export function ensureKernel(path: string, root: string, name: string | null): Promise<string> {
  wire();
  const cur = useKernels.getState().byPath[path];
  if (cur?.id && cur.status !== "dead" && cur.status !== "error" && (!name || !cur.name || cur.name === name)) {
    return Promise.resolve(cur.id);
  }
  let p = starting.get(path);
  if (!p) {
    const oldId = cur?.id;
    setK(path, { status: "starting", error: undefined });
    const startP = oldId
      ? api.jupyterShutdown(oldId).catch(() => {}).then(() => api.jupyterStart(root, name))
      : api.jupyterStart(root, name);
    p = startP
      .then(
        (k) => {
          // Tab ditutup saat kernel masih dimulai: penutupan tab tidak melihat id-nya, jadi matikan di sini.
          if (!useStore.getState().tabs[path]) {
            void api.jupyterShutdown(k.id).catch(() => {});
            setK(path, { id: null, status: "none" });
            throw new Error(NOTEBOOK_CLOSED);
          }
          setK(path, { id: k.id, name: k.name, status: "idle", error: undefined });
          return k.id;
        },
        (e: Error) => {
          setK(path, { id: null, status: "error", error: e.message });
          throw e;
        }
      )
      .finally(() => starting.delete(path));
    starting.set(path, p);
  }
  return p;
}

export async function runCell(path: string, root: string, kernelName: string | null, cellId: string, code: string, onEvent: (e: CellEvent) => void) {
  // Settle any previous pending execution for the same cell before starting a new one.
  settleCell(cellId, "superseded");
  const id = await ensureKernel(path, root, kernelName);
  settleCell(cellId, "superseded");
  cellHandlers.set(cellId, { path, kernelId: id, onEvent });
  try {
    await api.jupyterExecute(id, cellId, code);
  } catch (e) {
    const h = cellHandlers.get(cellId);
    if (h?.onEvent === onEvent) cellHandlers.delete(cellId);
    throw e;
  }
}

export async function interruptKernel(path: string) {
  const id = useKernels.getState().byPath[path]?.id;
  if (id) await api.jupyterInterrupt(id);
}

export async function restartKernel(path: string, root?: string, kernelName?: string | null) {
  abortCellsForPath(path, "restarted");
  const cur = useKernels.getState().byPath[path];
  if (cur?.id && cur.status !== "dead" && cur.status !== "error") {
    setK(path, { status: "starting", error: undefined });
    try {
      await api.jupyterRestart(cur.id);
      setK(path, { status: "idle", error: undefined });
      return;
    } catch (e) {
      if (root === undefined) {
        setK(path, { status: "dead", error: (e as Error).message });
        throw e;
      }
      // Fall through to shutdown + fresh start if in-place restart failed.
    }
  }
  if (root !== undefined) {
    await shutdownKernel(path);
    await ensureKernel(path, root, kernelName ?? cur?.name ?? null);
  }
}

export async function switchKernel(path: string, root: string, kernelName: string): Promise<string | null> {
  const cur = useKernels.getState().byPath[path];
  if (cur?.id && cur.name === kernelName && cur.status !== "dead" && cur.status !== "error") {
    return cur.id;
  }
  const hadKernel = Boolean(cur?.id || starting.has(path) || (cur && cur.status !== "none"));
  await shutdownKernel(path);
  if (hadKernel) {
    return ensureKernel(path, root, kernelName);
  }
  setK(path, { name: kernelName });
  return null;
}

export async function shutdownKernel(path: string) {
  abortCellsForPath(path, "shutdown");
  const id = useKernels.getState().byPath[path]?.id;
  setK(path, { id: null, status: "none", error: undefined });
  if (id) await api.jupyterShutdown(id).catch(() => {});
}

export interface ExtNotebookOutputEvent {
  uri: string;
  path: string;
  cellIndex: number;
  cellId?: string;
  op: "start" | "end" | "clear" | "replace" | "append";
  outputs?: HostNbOutput[];
  executionOrder?: number;
}

type ExtNbListener = (ev: ExtNotebookOutputEvent & { nbOutputs: NbOutput[] }) => void;
const extNbListeners = new Map<string, Set<ExtNbListener>>();

/** Subscribe a `NotebookView` instance to outputs pushed from an extension `vscode.notebooks` controller. */
export function onExtNotebookOutput(path: string, listener: ExtNbListener): () => void {
  let set = extNbListeners.get(path);
  if (!set) extNbListeners.set(path, (set = new Set()));
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set?.size === 0) extNbListeners.delete(path);
  };
}

/** Dispatch `ui/notebookCellOutput` notifications from Extension Host into active `NotebookView` listeners. */
export function handleExtNotebookOutput(ev: ExtNotebookOutputEvent): void {
  const listeners = extNbListeners.get(ev.path);
  if (!listeners?.size) return;
  const nbOutputs = fromHostNotebookOutputs(ev.outputs);
  for (const fn of [...listeners]) {
    try {
      fn({ ...ev, nbOutputs });
    } catch {
      /* ignore listener error */
    }
  }
}
