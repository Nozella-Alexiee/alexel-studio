// Jembatan aman renderer ↔ main. Hanya dua pintu yang dibuka: invoke(command) dan on(event).
// Renderer tidak pernah mendapat akses Node atau ipcRenderer mentah.

import { contextBridge, ipcRenderer, webUtils } from "electron";

type Reply = { ok: true; value: unknown } | { ok: false; error: string };

const argv = typeof process !== "undefined" && Array.isArray(process.argv) ? process.argv : [];
const winIdArg = argv.find((a) => a.startsWith("--alexel-win-id="));
const parsedWinId = winIdArg ? Number(winIdArg.slice("--alexel-win-id=".length)) : 0;
const windowId = Number.isInteger(parsedWinId) && parsedWinId > 0 ? parsedWinId : 0;
const noRestore = argv.includes("--alexel-no-restore=1");

const eventListeners = new Map<string, Set<(payload: unknown) => void>>();
let eventListenerAttached = false;

const dispatchAlexelEvent = (_e: unknown, name: string, payload: unknown) => {
  const listeners = eventListeners.get(name);
  if (!listeners || listeners.size === 0) return;
  for (const cb of [...listeners]) {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[alexel:event] listener error for '${name}':`, err);
    }
  }
};

contextBridge.exposeInMainWorld("alexel", {
  platform: process.platform,
  windowId,
  noRestore,
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    const r = (await ipcRenderer.invoke("alexel:invoke", cmd, args)) as Reply;
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  on: (event: string, cb: (payload: unknown) => void) => {
    if (!eventListenerAttached) {
      ipcRenderer.on("alexel:event", dispatchAlexelEvent);
      eventListenerAttached = true;
    }
    let set = eventListeners.get(event);
    if (!set) {
      set = new Set();
      eventListeners.set(event, set);
    }
    set.add(cb);
    return () => {
      const current = eventListeners.get(event);
      if (!current) return;
      current.delete(cb);
      if (current.size === 0) eventListeners.delete(event);
    };
  },
  /** Path asli berkas yang di-drop dari Finder. */
  pathForFile: (file: File) => {
    const p = webUtils.getPathForFile(file);
    // Bentuk path sama dengan yang dikirim main process (lihat toUiPaths).
    return process.platform === "win32" ? p.replace(/\\/g, "/").replace(/^[a-z]:/, (d) => d.toUpperCase()) : p;
  },
});
