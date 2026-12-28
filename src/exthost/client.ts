// Sisi renderer extension host: memulai/menghentikan host, memanggil host, dan menerima
// permintaan & peristiwa UI dari host (lihat handlers.ts).

import * as A from "../app/actions";
import { fileUri } from "../editor/lsp";
import { call, isNative, on } from "../lib/ipc";
import type { HostNbCell } from "../notebook/model";
import { getState, isFileTab, useStore } from "../state/store";
import { clearHostUi, handleEvent, handleRequest } from "./handlers";
import { resetExtHost, useExtHost } from "./state";
import { startSync, stopSync } from "./sync";

let wired = false;
let restartTimer: number | null = null;
let restarts = 0;
let hostGen = 0;

export const hostRunning = () => useExtHost.getState().running;

/** Pengaturan Alexel Studio yang terlihat ekstensi sebagai pengaturan inti VS Code. */
function coreSettings(): Record<string, unknown> {
  const s = getState().settings;
  return {
    "editor.tabSize": s.tabSize,
    "editor.fontSize": s.fontSize,
    "editor.wordWrap": s.wordWrap ? "on" : "off",
    "editor.formatOnSave": s.formatOnSave,
    "editor.minimap.enabled": s.minimap,
    "files.autoSave": s.autoSave === "delay" ? "afterDelay" : "off",
    "workbench.colorThemeKind": document.documentElement.dataset.scheme === "light" ? 1 : 2,
    // Nama tema bawaan VS Code yang setara (berkasnya disediakan host: themeDefaults.ts).
    "workbench.colorTheme": document.documentElement.dataset.scheme === "light" ? "Default Light Modern" : "Default Dark Modern",
  };
}

export async function hostCall<T = unknown>(m: string, p?: unknown): Promise<T> {
  return call<T>("exthost_call", { m, p });
}

export function hostNotify(e: string, p?: unknown) {
  void call("exthost_notify", { e, p }).catch(() => {});
}

let lastTabsSig = "";

function buildTabsPayload() {
  const s = getState();
  const groups = s.groups.map((g, idx) => ({
    viewColumn: idx + 1,
    isActive: idx === s.focusedGroup,
    tabs: g.tabs
      .map((id) => s.tabs[id])
      .filter((t): t is NonNullable<typeof t> => Boolean(t))
      .map((t) => ({
        id: t.id,
        label: t.name,
        uri: isFileTab(t.kind) ? fileUri(t.id) : undefined,
        originalUri: t.id.startsWith("compare:") ? fileUri(t.id.slice(8)) : undefined,
        modifiedUri: t.id.startsWith("compare:") ? fileUri(t.id.slice(8)) : undefined,
        kind: t.id.startsWith("compare:") ? "compare" : t.kind === "text" && /\.ipynb$/i.test(t.id) ? "notebook" : t.kind,
        isActive: g.active === t.id,
        isDirty: !!t.dirty,
        isPinned: !!t.pinned,
      })),
  }));
  const visibleEditors: { uri: string; viewColumn: number }[] = [];
  s.groups.forEach((g, idx) => {
    const active = g.active ? s.tabs[g.active] : undefined;
    if (active && active.kind === "text" && !/\.ipynb$/i.test(active.id)) {
      visibleEditors.push({ uri: fileUri(active.id), viewColumn: idx + 1 });
    }
  });
  return { groups, visibleEditors };
}

export function syncTabsToHost(force = false) {
  if (!hostRunning()) return;
  const payload = buildTabsPayload();
  const sig = JSON.stringify(payload);
  if (!force && sig === lastTabsSig) return;
  lastTabsSig = sig;
  hostNotify("host/tabsChanged", payload);
}

let lastTerminalsSig = "";

export function syncTerminalsToHost(force = false) {
  if (!hostRunning()) return;
  const s = getState();
  const payload = {
    terminals: s.terminals.map((t) => ({
      key: t.key,
      name: t.title,
      pid: t.pid ?? undefined,
      exitCode: t.status === "exited" ? (t.exitCode ?? undefined) : undefined,
    })),
    activeKey: s.activeTerminal,
  };
  const sig = JSON.stringify(payload);
  if (!force && sig === lastTerminalsSig) return;
  lastTerminalsSig = sig;
  hostNotify("host/terminalsChanged", payload);
}

export function notifyNotebookOpen(path: string, cells: HostNbCell[], metadata: Record<string, unknown>, version = 1) {
  if (!hostRunning()) return;
  hostNotify("notebook/open", { uri: fileUri(path), notebookType: "jupyter-notebook", cells, metadata, version });
}

export function notifyNotebookChange(path: string, cells: HostNbCell[], metadata: Record<string, unknown>, dirty = true) {
  if (!hostRunning()) return;
  hostNotify("notebook/change", { uri: fileUri(path), cells, metadata, dirty });
}

export function notifyNotebookClose(path: string) {
  if (!hostRunning()) return;
  hostNotify("notebook/close", { uri: fileUri(path) });
}

export function notifyNotebookActive(path: string | null, selection?: { start: number; end: number }) {
  if (!hostRunning()) return;
  const s = getState();
  const visibleUris = s.groups
    .map((g) => (g.active && /\.ipynb$/i.test(g.active) ? fileUri(g.active) : null))
    .filter((u): u is string => Boolean(u));
  hostNotify("notebook/active", {
    uri: path ? fileUri(path) : null,
    visibleUris,
    selection,
  });
}

export async function executeNotebookCellsWithController(controllerId: string, path: string, cellIndices: number[]) {
  if (!hostRunning()) return null;
  return hostCall("notebook/executeCells", { controllerId, uri: fileUri(path), cellIndices });
}

function wire() {
  if (wired) return;
  wired = true;
  void on<{ id: number; m: string; p: unknown }>("exthost-request", async ({ id, m, p }) => {
    try {
      const result = await handleRequest(m, p);
      await call("exthost_reply", { id, result: result ?? null });
    } catch (e) {
      await call("exthost_reply", { id, error: e instanceof Error ? e.message : String(e) }).catch(() => {});
    }
  });
  void on<{ e: string; p: unknown }>("exthost-event", ({ e, p }) => handleEvent(e, p));
  void on<{ code: number | null }>("exthost-exit", () => {
    stopSync();
    clearHostUi();
    resetExtHost();
    // Host mati sendiri: coba lagi beberapa kali, lalu menyerah (pemakai bisa mulai ulang dari panel Ekstensi).
    if (restarts++ < 3) scheduleRestart(1500);
  });
}

export async function startHost(): Promise<void> {
  if (!isNative) return;
  // Mode terbatas (folder belum dipercaya): kode ekstensi tidak dijalankan.
  if (getState().restricted) {
    if (hostRunning()) await stopHost();
    return;
  }
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  wire();
  const gen = ++hostGen;
  const s = getState();
  useExtHost.setState({ starting: true });
  clearHostUi();
  try {
    const r = await call<{ count: number }>("exthost_start", { root: s.root, folders: s.extraRoots, settings: s.settings.extSettings, core: coreSettings(), trusted: s.settings.trustedExts, disabled: s.settings.disabledExts });
    if (gen !== hostGen) return;
    resetExtHost();
    if (r.count > 0) {
      useExtHost.setState({ running: true, count: r.count });
      startSync();
      syncTabsToHost(true);
      syncTerminalsToHost(true);
      // Task dari ekstensi baru tersedia setelah ekstensinya aktif.
      setTimeout(() => {
        if (gen === hostGen) void A.refreshRunTargets();
      }, 4000);
    }
  } catch (e) {
    if (gen !== hostGen) return;
    console.warn("Extension host gagal dimulai", e);
    useExtHost.setState({ running: false });
  } finally {
    if (gen === hostGen) useExtHost.setState({ starting: false });
  }
}

export async function stopHost() {
  hostGen++;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  stopSync();
  await call("exthost_stop").catch(() => {});
  clearHostUi();
  resetExtHost();
}

/** Mulai ulang host (ditunda; beberapa perubahan beruntun jadi satu). */
export function scheduleRestart(ms = 400) {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = window.setTimeout(() => {
    restartTimer = null;
    void startHost();
  }, ms);
}

/** Kirim ulang pengaturan ke host (mis. setelah tema terang/gelap berganti; skemanya baru terbaca dari DOM). */
export function notifyConfig() {
  if (hostRunning()) hostNotify("config/set", { settings: getState().settings.extSettings, core: coreSettings() });
}

let watching = false;
/** Pantau perubahan yang mengharuskan host dimulai ulang: folder, ekstensi dipercaya/dimatikan, daftar terpasang. */
export function watchHostInputs() {
  if (watching) return;
  watching = true;
  let key = "";
  const sig = () => {
    const s = getState();
    return JSON.stringify([s.root, s.extraRoots, s.restricted, s.settings.trustedExts, s.settings.disabledExts]);
  };
  key = sig();
  useStore.subscribe((s, prev) => {
    if (
      s.root === prev.root &&
      s.extraRoots === prev.extraRoots &&
      s.restricted === prev.restricted &&
      s.settings.trustedExts === prev.settings.trustedExts &&
      s.settings.disabledExts === prev.settings.disabledExts
    ) {
      return;
    }
    const k = sig();
    if (k === key) return;
    key = k;
    restarts = 0;
    if (s.restricted && hostRunning()) {
      void stopHost();
      return;
    }
    scheduleRestart();
  });
  // Pengaturan berubah: cukup kabari host (tanpa restart).
  let cfg = JSON.stringify([getState().settings.extSettings, coreSettings()]);
  useStore.subscribe((s, prev) => {
    if (s.settings === prev.settings) return;
    const next = JSON.stringify([s.settings.extSettings, coreSettings()]);
    if (next === cfg) return;
    cfg = next;
    if (hostRunning()) hostNotify("config/set", { settings: s.settings.extSettings, core: coreSettings() });
  });
  // Sinkronisasi tab & split pane ke `window.tabGroups` dan `window.visibleTextEditors`.
  useStore.subscribe((s, prev) => {
    if (s.groups === prev.groups && s.focusedGroup === prev.focusedGroup && s.tabs === prev.tabs) return;
    syncTabsToHost();
  });
  // Sinkronisasi terminal ke `window.terminals` dan `window.activeTerminal`.
  useStore.subscribe((s, prev) => {
    if (s.terminals === prev.terminals && s.activeTerminal === prev.activeTerminal) return;
    syncTerminalsToHost();
  });
}
