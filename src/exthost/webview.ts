// Webview dari ekstensi: tab editor berisi iframe ber-sandbox (nozelweb://), pesan dua arah dengan host.

import { create } from "zustand";
import * as A from "../app/actions";
import { getState, setState, useStore } from "../state/store";
import { hostNotify, notifyConfig } from "./client";
import { colorFor, paletteFromDocument, vscodeThemeVars } from "./vscodeTheme";

export const WEBVIEW_PREFIX = "nozel:webview:";

export function webviewOrigin(id: number): string | null {
  const host = useWebviews.getState().panels[id]?.host;
  return host ? `nozelweb://${host}` : null;
}

export const webviewSrc = (id: number, _owner: string | undefined, host?: string, rev?: number) => {
  if (!host) return "";
  return `nozelweb://${host}/v/${id}/index.html${rev ? `?rev=${rev}` : ""}`;
};
export const webviewTabId = (id: number) => `${WEBVIEW_PREFIX}${id}`;
export const webviewIdOf = (tabId: string): number | null => (tabId.startsWith(WEBVIEW_PREFIX) ? Number(tabId.slice(WEBVIEW_PREFIX.length)) : null);

export const useWebviews = create<{ panels: Record<number, { title: string; rev: number; viewType: string; owner?: string; host?: string; icon?: string; iconLight?: string }>; views: Record<string, number> }>(() => ({ panels: {}, views: {} }));

const frames = new Map<number, HTMLIFrameElement>();
const loaded = new Set<number>();
const queue = new Map<number, unknown[]>();
const savedStates = new Map<number, unknown>();
const lastViewState = new Map<number, { active: boolean; visible: boolean }>();

export const getWebviewState = (id: number): unknown => savedStates.get(id);

export function markWebviewReloading(id: number) {
  loaded.delete(id);
}

export function notifyWebviewViewState(id: number, active: boolean, visible: boolean) {
  if (!useWebviews.getState().panels[id]) return;
  const prev = lastViewState.get(id);
  if (prev && prev.active === active && prev.visible === visible) return;
  lastViewState.set(id, { active, visible });
  hostNotify("webview/state", { id, active, visible });
}

/** Variabel tema gaya VS Code (--vscode-*) dari warna desain yang aktif (lihat vscodeTheme.ts). */
export function themeVars(): { vars: Record<string, string>; dark: boolean } {
  const p = paletteFromDocument(getState().settings.fontSize);
  return { dark: p.dark, vars: vscodeThemeVars(p) };
}

/** Variabel tambahan yang dilaporkan tiap webview (selain daftar bawaan). */
const extraVars = new Map<number, Set<string>>();

function sendTheme(id: number) {
  const f = frames.get(id);
  const targetOrigin = webviewOrigin(id);
  if (!f?.contentWindow || !targetOrigin) return;
  const t = themeVars();
  const extra = extraVars.get(id);
  if (extra?.size) {
    const p = paletteFromDocument(getState().settings.fontSize);
    for (const n of extra) if (!(n in t.vars)) t.vars[n] = colorFor(n.slice("--vscode-".length), p);
  }
  f.contentWindow.postMessage({ __alexelTheme: true, ...t }, targetOrigin);
}

export function registerFrame(id: number, frame: HTMLIFrameElement | null) {
  if (!frame) {
    frames.delete(id);
    loaded.delete(id);
    return;
  }
  // `loaded` tidak direset di sini: load bisa terjadi sebelum efek ini jalan (dibersihkan saat frame lama dilepas).
  frames.set(id, frame);
}

/** Dipanggil dari `onLoad` iframe (terpasang saat elemen dibuat, jadi tidak ketinggalan peristiwa load). */
export function frameLoaded(id: number, frame: HTMLIFrameElement) {
  if (frames.get(id) !== frame) frames.set(id, frame);
  const targetOrigin = webviewOrigin(id);
  if (!targetOrigin) return;
  loaded.add(id);
  sendTheme(id);
  if (savedStates.has(id)) {
    frame.contentWindow?.postMessage({ __alexelState: true, state: savedStates.get(id) }, targetOrigin);
  }
  for (const m of queue.get(id) ?? []) frame.contentWindow?.postMessage({ __alexelPost: true, message: m }, targetOrigin);
  queue.delete(id);
}

const trace = (dir: string, id: number, m: unknown) => {
  if (typeof window === "undefined" || !(window as unknown as { __webviewDebug?: boolean }).__webviewDebug) return;
  const x = m as { type?: string; request?: { type?: string }; message?: { type?: string; request?: { type?: string } } | unknown[] };
  const t = Array.isArray(x?.message) ? `${x.type}:${String(x.message[0])}` : `${x?.type}:${(x?.message as { type?: string; request?: { type?: string } } | undefined)?.type ?? ""}${x?.request?.type ?? (x?.message as { request?: { type?: string } } | undefined)?.request?.type ?? ""}`;
  void import("../app/output").then((o) => o.logOutput("Webview", `${dir} ${panels(id)} ${t}`));
};

export function postToWebview(id: number, message: unknown) {
  trace("->page", id, message);
  const f = frames.get(id);
  const targetOrigin = webviewOrigin(id);
  // Dibungkus: skrip awal di dalam iframe mengirim ulang sebagai event satu-origin, seperti di VS Code
  // (banyak halaman webview menolak pesan yang origin-nya bukan window.location.origin).
  if (f?.contentWindow && loaded.has(id) && targetOrigin) f.contentWindow.postMessage({ __alexelPost: true, message }, targetOrigin);
  else queue.set(id, [...(queue.get(id) ?? []), message]);
}

const panels = (id: number) => useWebviews.getState().panels[id]?.viewType ?? String(id);

export function handleWebviewMessageEvent(e: Pick<MessageEvent, "data" | "origin" | "source">) {
  const d = e.data as { __alexelWebview?: number; type?: string; message?: unknown; state?: unknown } | null;
  if (!d || typeof d.__alexelWebview !== "number") return;
  const id = d.__alexelWebview;
  const f = frames.get(id);
  const expectedOrigin = webviewOrigin(id);
  if (!f || e.source !== f.contentWindow || !expectedOrigin || e.origin !== expectedOrigin) return;
  if (d.type === "msg") {
    trace("<-page", id, d.message);
    hostNotify("webview/message", { id, message: d.message });
  } else if (d.type === "state") {
    savedStates.set(id, d.state);
  } else if (d.type === "vars") {
    const names = ((d as unknown as { names?: unknown[] }).names ?? []).filter((x): x is string => typeof x === "string" && /^--vscode-[\w.-]+$/.test(x)).slice(0, 2000);
    const set = extraVars.get(id) ?? new Set<string>();
    names.forEach((n) => set.add(n));
    extraVars.set(id, set);
    sendTheme(id);
  } else if (d.type === "log") {
    const m = d as unknown as { level: string; text: string };
    void import("../app/output").then((o) => o.logOutput("Webview", `[${panels(id)}] ${m.level}: ${String(m.text).slice(0, 2000)}`));
  }
}

let listening = false;
export function listenWebviewMessages() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("message", handleWebviewMessageEvent);
}

/** Webview untuk tampilan sidebar (tanpa tab): hanya dicatat; iframe-nya dirender panel Tampilan ekstensi. */
export function registerViewWebview(id: number, viewId: string, title: string, viewType: string, owner?: string, host?: string) {
  useWebviews.setState((s) => ({ panels: { ...s.panels, [id]: { title, rev: 0, viewType, owner, host } }, views: { ...s.views, [viewId]: id } }));
}

export function openWebviewTab(id: number, title: string, viewType: string, owner: string | undefined, column: number, host?: string) {
  useWebviews.setState((s) => ({ panels: { ...s.panels, [id]: { title, rev: 0, viewType, owner, host } } }));
  const tid = webviewTabId(id);
  setState((s) => ({ tabs: { ...s.tabs, [tid]: { id: tid, name: title, kind: "webview", dirty: false, lang: "", preview: "code" } } }));
  A.showTab(tid, column === -2 || column === 2 ? 1 : getState().focusedGroup);
}

export function closeWebviewTab(id: number) {
  const tid = webviewTabId(id);
  useWebviews.setState((s) => {
    const panels = { ...s.panels };
    delete panels[id];
    const views = Object.fromEntries(Object.entries(s.views).filter(([, v]) => v !== id));
    return { panels, views };
  });
  frames.delete(id);
  loaded.delete(id);
  queue.delete(id);
  extraVars.delete(id);
  savedStates.delete(id);
  lastViewState.delete(id);
  A.closeTabEverywhere(tid);
}

/** Tutup seluruh webview ekstensi secara sinkron (saat host berhenti / mulai ulang). */
export function clearAllWebviews() {
  for (const id of Object.keys(useWebviews.getState().panels)) {
    closeWebviewTab(Number(id));
  }
  savedStates.clear();
  lastViewState.clear();
}

/** Iframe panel ini sudah selesai dimuat (dipakai uji). */
export const webviewLoaded = (id: number) => loaded.has(id);

// Desain/aksen/tema ekstensi/ukuran huruf berganti: kirim ulang tema ke semua webview yang terbuka
// (setelah CSS desain baru diterapkan).
let themeKey = "";
useStore.subscribe((st) => {
  const k = JSON.stringify([st.settings.design, st.settings.accent, st.settings.extTheme, st.settings.fontSize]);
  if (k === themeKey) return;
  themeKey = k;
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const id of frames.keys()) sendTheme(id);
    notifyConfig();
  }));
});
