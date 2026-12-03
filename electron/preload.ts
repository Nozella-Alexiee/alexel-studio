// Jembatan aman renderer ↔ main. Hanya dua pintu yang dibuka: invoke(command) dan on(event).
// Renderer tidak pernah mendapat akses Node atau ipcRenderer mentah.

import { contextBridge, ipcRenderer, webUtils } from "electron";

type Reply = { ok: true; value: unknown } | { ok: false; error: string };

const argv = typeof process !== "undefined" && Array.isArray(process.argv) ? process.argv : [];
const winIdArg = argv.find((a) => a.startsWith("--nozel-win-id="));
const parsedWinId = winIdArg ? Number(winIdArg.slice("--nozel-win-id=".length)) : 0;
const windowId = Number.isInteger(parsedWinId) && parsedWinId > 0 ? parsedWinId : 0;
const noRestore = argv.includes("--nozel-no-restore=1");

contextBridge.exposeInMainWorld("nozel", {
  platform: process.platform,
  windowId,
  noRestore,
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    const r = (await ipcRenderer.invoke("nozel:invoke", cmd, args)) as Reply;
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  on: (event: string, cb: (payload: unknown) => void) => {
    const listener = (_e: unknown, name: string, payload: unknown) => {
      if (name === event) cb(payload);
    };
    ipcRenderer.on("nozel:event", listener);
    return () => ipcRenderer.removeListener("nozel:event", listener);
  },
  /** Path asli berkas yang di-drop dari Finder. */
  pathForFile: (file: File) => {
    const p = webUtils.getPathForFile(file);
    // Bentuk path sama dengan yang dikirim main process (lihat toUiPaths).
    return process.platform === "win32" ? p.replace(/\\/g, "/").replace(/^[a-z]:/, (d) => d.toUpperCase()) : p;
  },
});
