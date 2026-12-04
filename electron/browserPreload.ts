// Preload tab browser (dunia terisolasi, tanpa akses Node untuk halaman). Tugasnya:
// 1. Meneruskan alert/confirm/prompt ke dialog native di main.
// 2. Meneruskan hasil Inspect Element for AI (tervalidasi token) ke main process.

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("__alexelDialog", (kind: string, message: unknown, def?: unknown) => ipcRenderer.sendSync("alexel-browser:dialog", String(kind), String(message ?? ""), def === undefined ? null : String(def)));

const g = globalThis as unknown as {
  addEventListener?: (type: string, fn: (e: { source?: unknown; data?: unknown }) => void) => void;
};
g.addEventListener?.("message", (e) => {
  if (e.source !== globalThis) return;
  const d = e.data as { __alexelInspect?: unknown; token?: unknown; cancelled?: unknown; payload?: unknown } | null;
  if (!d || d.__alexelInspect !== true || typeof d.token !== "string") return;
  ipcRenderer.send("alexel-browser:inspected", d.token, d.cancelled ? null : (d.payload ?? null));
});

contextBridge.executeInMainWorld({
  func: () => {
    const w = globalThis as unknown as Record<string, unknown> & { __alexelDialog: (k: string, m: unknown, d?: unknown) => unknown };
    const bridge = w.__alexelDialog;
    w.alert = (m?: unknown) => void bridge("alert", m);
    w.confirm = (m?: unknown) => bridge("confirm", m) === true;
    w.prompt = (m?: unknown, d?: unknown) => bridge("prompt", m, d) as string | null;
    delete (w as Record<string, unknown>).__alexelDialog;
  },
});
