// Webview dari ekstensi: tab editor berisi iframe ber-sandbox (nozelweb://), pesan dua arah dengan host.

import { create } from "zustand";
import { bridge } from "../lib/ipc";
import { getState, setState, useStore } from "../state/store";
import { hostNotify } from "./client";
import { colorFor, paletteFromDocument, vscodeThemeVars } from "./vscodeTheme";

export const WEBVIEW_PREFIX = "nozel:webview:";
/** Sama dengan ownerHost() di electron/exthost/webviews.ts: origin berbeda tiap ekstensi dan jendela. */
export function ownerHost(owner: string | undefined): string {
  let h = 0x811c9dc5;
  for (const c of owner ?? "anon") h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  const base = `w${h.toString(16).padStart(8, "0")}`;
  const winId = bridge?.windowId ?? 0;
  return winId > 0 ? `${base}-${winId}` : base;
}
export const webviewSrc = (id: number, owner: string | undefined, host?: string) => `nozelweb://${host || ownerHost(owner)}/v/${id}/index.html`;
export const webviewTabId = (id: number) => `${WEBVIEW_PREFIX}${id}`;
export const webviewIdOf = (tabId: string): number | null => (tabId.startsWith(WEBVIEW_PREFIX) ? Number(tabId.slice(WEBVIEW_PREFIX.length)) : null);

export const useWebviews = create<{ panels: Record<number, { title: string; rev: number; viewType: string; owner?: string; host?: string; icon?: string; iconLight?: string }>; views: Record<string, number> }>(() => ({ panels: {}, views: {} }));

const frames = new Map<number, HTMLIFrameElement>();
const loaded = new Set<number>();
const queue = new Map<number, unknown[]>();

/** Variabel tema gaya VS Code (--vscode-*) dari warna desain yang aktif (lihat vscodeTheme.ts). */
export function themeVars(): { vars: Record<string, string>; dark: boolean } {
  const p = paletteFromDocument(getState().settings.fontSize);
  return { dark: p.dark, vars: vscodeThemeVars(p) };
}

/** Variabel tambahan yang dilaporkan tiap webview (selain daftar bawaan). */
const extraVars = new Map<number, Set<string>>();

function sendTheme(id: number) {
  const f = frames.get(id);
  if (!f?.contentWindow) return;
  const t = themeVars();
  const extra = extraVars.get(id);
  if (extra?.size) {
    const p = paletteFromDocument(getState().settings.fontSize);
    for (const n of extra) if (!(n in t.vars)) t.vars[n] = colorFor(n.slice("--vscode-".length), p);
  }
  f.contentWindow.postMessage({ __alexelTheme: true, ...t }, "*");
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
  loaded.add(id);
  sendTheme(id);
  for (const m of queue.get(id) ?? []) frame.contentWindow?.postMessage({ __alexelPost: true, message: m }, "*");
  queue.delete(id);
}

const trace = (dir: string, id: number, m: unknown) => {
  if (!(window as unknown as { __webviewDebug?: boolean }).__webviewDebug) return;
  const x = m as { type?: string; request?: { type?: string }; message?: { type?: string; request?: { type?: string } } | unknown[] };
  const t = Array.isArray(x?.message) ? `${x.type}:${String(x.message[0])}` : `${x?.type}:${(x?.message as { type?: string; request?: { type?: string } } | undefined)?.type ?? ""}${x?.request?.type ?? (x?.message as { request?: { type?: string } } | undefined)?.request?.type ?? ""}`;
  void import("../app/output").then((o) => o.logOutput("Webview", `${dir} ${panels(id)} ${t}`));
};

export function postToWebview(id: number, message: unknown) {
  trace("->page", id, message);
  const f = frames.get(id);
  // Dibungkus: skrip awal di dalam iframe mengirim ulang sebagai event satu-origin, seperti di VS Code
  // (banyak halaman webview menolak pesan yang origin-nya bukan window.location.origin).
  if (f?.contentWindow && loaded.has(id)) f.contentWindow.postMessage({ __alexelPost: true, message }, "*");
  else queue.set(id, [...(queue.get(id) ?? []), message]);
}

const panels = (id: number) => useWebviews.getState().panels[id]?.viewType ?? String(id);

let listening = false;
export function listenWebviewMessages() {
  if (listening) return;
  listening = true;
  window.addEventListener("message", (e) => {
    const d = e.data as { __alexelWebview?: number; type?: string; message?: unknown } | null;
    if (!d || typeof d.__alexelWebview !== "number") return;
    const f = frames.get(d.__alexelWebview);
    if (!f || e.source !== f.contentWindow) return; // hanya dari iframe milik panel itu
    if (d.type === "msg") trace("<-page", d.__alexelWebview, d.message);
    if (d.type === "msg") hostNotify("webview/message", { id: d.__alexelWebview, message: d.message });
    // Galat/peringatan dari dalam webview dicatat di Output → Webview (membantu melacak ekstensi yang tak tampil).
    // Halaman memakai variabel --vscode-* yang belum ada di daftar bawaan: hitung dari namanya lalu kirim.
    else if (d.type === "vars") {
      const names = ((d as unknown as { names?: unknown[] }).names ?? []).filter((x): x is string => typeof x === "string" && /^--vscode-[\w.-]+$/.test(x)).slice(0, 2000);
      const set = extraVars.get(d.__alexelWebview) ?? new Set<string>();
      names.forEach((n) => set.add(n));
      extraVars.set(d.__alexelWebview, set);
      sendTheme(d.__alexelWebview);
    } else if (d.type === "log") {
      const m = d as unknown as { level: string; text: string };
      void import("../app/output").then((o) => o.logOutput("Webview", `[${panels(d.__alexelWebview as number)}] ${m.level}: ${String(m.text).slice(0, 2000)}`));
    }
  });
}

/** Webview untuk tampilan sidebar (tanpa tab): hanya dicatat; iframe-nya dirender panel Tampilan ekstensi. */
export function registerViewWebview(id: number, viewId: string, title: string, viewType: string, owner?: string, host?: string) {
  useWebviews.setState((s) => ({ panels: { ...s.panels, [id]: { title, rev: 0, viewType, owner, host } }, views: { ...s.views, [viewId]: id } }));
}

export function openWebviewTab(id: number, title: string, viewType: string, owner: string | undefined, column: number, host?: string) {
  useWebviews.setState((s) => ({ panels: { ...s.panels, [id]: { title, rev: 0, viewType, owner, host } } }));
  const tid = webviewTabId(id);
  setState((s) => ({ tabs: { ...s.tabs, [tid]: { id: tid, name: title, kind: "webview", dirty: false, lang: "", preview: "code" } } }));
  void import("../app/actions").then((A) => A.showTab(tid, column === -2 || column === 2 ? 1 : getState().focusedGroup));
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
  void import("../app/actions").then((A) => A.closeTabEverywhere(tid));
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
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const id of frames.keys()) sendTheme(id);
    void import("./client").then((c) => c.notifyConfig());
  }));
});
