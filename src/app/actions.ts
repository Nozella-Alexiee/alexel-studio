// Aksi tingkat aplikasi: project, tree, tab, simpan, berkas, git, desain.
// Semua aksi membaca state terbaru lewat getState() — tidak ada closure basi.

import { hostCall, hostNotify, hostRunning, startHost, stopHost } from "../exthost/client";
import { removeWebviewPanelState, webviewIdOf } from "../exthost/webviewState";
import { applyDesign, DESIGNS, type DesignId } from "../design/designs";
import * as docs from "../editor/documents";
import { stopAllLsp } from "../editor/lsp";
import { applySavedIconTheme, applySavedTheme, reapplyExtensions } from "../extensions/registry";
import { languageFor } from "../editor/languages";
import { api, call, errMsg, isDemo, openExternal, pickFile, pickFolder, pickSavePath, setTrafficLights, setWindowTitle } from "../lib/ipc";
import { parseJsonc } from "../extensions/theme";
import { basename, dirname, isImagePath, isInside, join, normalizePath, relative, validateName } from "../lib/paths";
import {
  DEFAULT_LAYOUTS,
  DEFAULT_SETTINGS,
  ask,
  clearAllProblems,
  confirmDialog,
  getState,
  isFileTab,
  isSaver,
  newChatKey,
  promptDialog,
  setLayout,
  setState,
  stickyToast,
  toast,
  activeTabId,
  type Group,
  type Layout,
  type Settings,
  type Tab,
} from "../state/store";
import type { RunTarget } from "../lib/types";
import { applyKeybindings } from "./commands";
import { selectAgent } from "../claude/claude";
import { flushPersist, persistSession, persistSettings, settingsFileSaved } from "./persist";
import { checkFolderTrust, isFolderTrusted } from "./workspaceTrust";
import { isMac, setTitlebarOverlay } from "../lib/ipc";
import { tl } from "../i18n";

export const SETTINGS_TAB = "alexel:settings";

// ---------------- Project & tree ----------------

export async function openProjectDialog() {
  const p = await pickFolder();
  if (p) await openProject(p);
}

export async function openFolderInNewWindow() {
  const p = await pickFolder();
  if (p) await api.windowNew(p);
}

let openingProject = false;

export async function openProject(root: string, opts: { restoreTabs?: { groups: Group[]; focused: number; pinned?: string[] }; extraRoots?: string[]; workspaceFile?: string | null } = {}) {
  if (openingProject) return;
  openingProject = true;
  try {
    const prevState = getState();
    const prev = prevState.root;
    const prevAgent = prevState.settings.agent;
    const prevChatKey = prevState.chatKey;
    if (prev && prev !== root) {
      const ok = await closeAllTabs();
      if (!ok) return;
      stopAllLsp();
      void import("../terminal/terminals").then((m) => m.resetProblemMatchers());
    }
    const switching = prev !== root;
    if (switching && (prev || prevState.chatRunning || prevState.chat.length || prevState.chatSession)) {
      void api.agentClose(prevAgent, prevChatKey).catch(() => {});
    }
    clearAllProblems();
    const extraRoots = (opts.extraRoots ?? []).filter((r, i, a) => r && r !== root && a.indexOf(r) === i);
    setState({
      root,
      extraRoots,
      // Belum dipercaya → mulai terbatas sampai checkFolderTrust memutuskan (host tidak sempat jalan).
      restricted: ![root, ...extraRoots].every((d) => isFolderTrusted(d)),
      workspaceFile: opts.workspaceFile ?? null,
      dirs: {},
      expanded: Object.fromEntries([root, ...extraRoots].map((r) => [r, true])),
      git: null,
      gitMarks: {},
      gitDirs: {},
      runTargets: [],
      todos: null,
      problems: {},
      chat: [],
      chatSession: null,
      chatRunning: null,
      chatUsage: null,
      chatHistoryOpen: false,
      ...(switching ? { chatKey: newChatKey() } : {}),
    });
    const recents = [root, ...getState().recents.filter((r) => r !== root)].slice(0, 12);
    setState({ recents });
    void api.storeSave("recents", JSON.stringify(recents)).catch(() => {});
    await loadDir(root);
    await Promise.all(extraRoots.map((r) => loadDir(r).catch(() => {})));
    void api.previewRoot(root, extraRoots).catch(() => {});
    void api.watch(root, isSaver() ? 1500 : 300, extraRoots).catch((e) => console.warn(e));
    // Warm worker-isolated SQLite FTS5 + AST index in background so Cmd+T & Call Hierarchy are instant.
    void api
      .codebaseIndexStats(root)
      .then((st) => {
        if (!st.indexed) return api.codebaseReindex(root);
      })
      .catch(() => {});
    // Workspace Trust: putuskan dulu sebelum target Run dari konfigurasi folder ditampilkan.
    await checkFolderTrust([root, ...extraRoots]).catch(() => {});
    void refreshGit();
    void refreshRunTargets();
    void import("../panels/todoData").then((m) => m.refreshTodos());
    void setWindowTitle(`${basename(root)} — Alexel Studio`);
    void import("../debug/debug").then((m) => m.loadBreakpoints(root));
    if (opts.restoreTabs) {
      for (let g = 0; g < opts.restoreTabs.groups.length && g < 2; g++) {
        const grp = opts.restoreTabs.groups[g];
        for (const id of grp.tabs) {
          if (id === SETTINGS_TAB) openSettings(g);
          else if (id === WELCOME_TAB) showWelcome(g);
          else await openFile(id, { group: g, quiet: true });
        }
        if (grp.active && getState().tabs[grp.active]) activateTab(grp.active, g);
      }
      for (const id of opts.restoreTabs.pinned ?? []) if (getState().tabs[id] && !getState().tabs[id].pinned) togglePinTab(id);
      setState({ focusedGroup: Math.max(0, Math.min(opts.restoreTabs.focused, getState().groups.length - 1)) });
    }
    persistSession();
  } finally {
    openingProject = false;
  }
}

// ---------- Workspace multi-root (.code-workspace) ----------

/** Semua folder workspace: folder utama lalu folder tambahan. */
export const workspaceRoots = (s = getState()) => (s.root ? [s.root, ...s.extraRoots] : []);

function rewatch() {
  const s = getState();
  if (s.root) {
    void api.watch(s.root, isSaver() ? 1500 : 300, s.extraRoots).catch(() => {});
    void api.previewRoot(s.root, s.extraRoots).catch(() => {});
  }
  persistSession();
}

export async function addWorkspaceFolder(dir?: string | null) {
  const s = getState();
  if (!s.root) return openProjectDialog();
  const d = dir ?? (await pickFolder());
  if (!d || workspaceRoots().includes(d)) return;
  const wasRestricted = s.restricted;
  const newUntrusted = !isFolderTrusted(d);
  setState((st) => ({
    extraRoots: [...st.extraRoots, d],
    expanded: { ...st.expanded, [d]: true },
    ...(wasRestricted || newUntrusted ? { restricted: true } : {}),
  }));
  await loadDir(d).catch(() => {});
  rewatch();
  if (!wasRestricted) {
    await checkFolderTrust(workspaceRoots()).catch(() => {});
  }
  await refreshRunTargets();
}

export function removeWorkspaceFolder(dir: string) {
  setState((st) => {
    const expanded = { ...st.expanded };
    const dirs = { ...st.dirs };
    for (const k of Object.keys(dirs)) if (k === dir || k.startsWith(dir + "/")) delete dirs[k];
    delete expanded[dir];
    return { extraRoots: st.extraRoots.filter((r) => r !== dir), dirs, expanded };
  });
  rewatch();
}

/** Isi .code-workspace → daftar folder absolut (relatif terhadap folder berkasnya). */
export function workspaceFolders(file: string, text: string): string[] {
  type WsFile = { folders?: { path?: unknown }[] } | null;
  let data: WsFile;
  try {
    data = parseJsonc(text) as WsFile;
  } catch {
    return [];
  }
  const base = dirname(file);
  const out: string[] = [];
  for (const f of Array.isArray(data?.folders) ? data!.folders : []) {
    if (typeof f?.path !== "string" || !f.path) continue;
    const p = f.path.replace(/\\/g, "/");
    const abs = /^([A-Za-z]:)?\//.test(p) ? p : join(base, p);
    const norm = normalizePath(abs);
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

export async function openWorkspaceFile(file?: string | null) {
  const f = file ?? (await pickFile([{ name: "Workspace", extensions: ["code-workspace"] }]));
  if (!f) return;
  try {
    const text = (await api.readText(f)).content;
    const folders = workspaceFolders(f, text);
    const existing: string[] = [];
    for (const d of folders) if (await call<boolean>("path_is_dir", { path: d }).catch(() => false)) existing.push(d);
    if (!existing.length) return toast(tl("Workspace ini tidak berisi folder yang ada."), "error");
    await openProject(existing[0], { extraRoots: existing.slice(1), workspaceFile: f });
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

/** Simpan folder workspace saat ini ke berkas .code-workspace (path relatif bila bisa). */
export async function saveWorkspaceAs() {
  const s = getState();
  if (!s.root) return;
  const target = s.workspaceFile ?? (await pickSavePath(join(dirname(s.root), `${basename(s.root)}.code-workspace`), [{ name: "Workspace", extensions: ["code-workspace"] }]));
  if (!target) return;
  const base = dirname(target);
  const rel = (p: string) => (p === base ? "." : p.startsWith(base + "/") ? p.slice(base.length + 1) : p);
  const body = JSON.stringify({ folders: workspaceRoots().map((p) => ({ path: rel(p) })), settings: {} }, null, 2) + "\n";
  try {
    await api.writeText(target, body);
    setState({ workspaceFile: target });
    persistSession();
    toast(tl("Workspace disimpan: {name}", { name: basename(target) }), "success");
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

export async function closeProject() {
  const prevState = getState();
  const prevAgent = prevState.settings.agent;
  const prevChatKey = prevState.chatKey;
  if (!(await closeAllTabs())) return;
  void api.agentClose(prevAgent, prevChatKey).catch(() => {});
  stopAllLsp();
  void import("../terminal/terminals").then((m) => m.resetProblemMatchers());
  clearAllProblems();
  void api.unwatch().catch(() => {});
  void api.previewRoot(null).catch(() => {});
  setState({ root: null, extraRoots: [], workspaceFile: null, dirs: {}, expanded: {}, selectedTreePath: null, git: null, gitMarks: {}, gitDirs: {}, runTargets: [], todos: null, problems: {}, chat: [], chatSession: null, chatRunning: null, chatKey: newChatKey(), chatUsage: null, chatHistoryOpen: false });
  persistSession();
}

export async function loadDir(dir: string) {
  try {
    const entries = await api.listDir(dir);
    setState((s) => ({ dirs: { ...s.dirs, [dir]: entries } }));
  } catch (e) {
    setState((s) => {
      const d = { ...s.dirs };
      delete d[dir];
      const ex = { ...s.expanded };
      delete ex[dir];
      return { dirs: d, expanded: ex };
    });
    if (dir === getState().root) toast(tl("Gagal membuka folder: {error}", { error: errMsg(e) }), "error");
  }
}

export async function toggleDir(dir: string, open?: boolean) {
  const isOpen = !!getState().expanded[dir];
  const next = open ?? !isOpen;
  setState((s) => {
    const ex = { ...s.expanded };
    if (next) ex[dir] = true;
    else delete ex[dir];
    return { expanded: ex };
  });
  if (next) await loadDir(dir);
}

/** Muat ulang semua folder yang sedang terbuka (struktur tree tetap). */
export async function refreshTree() {
  const s = getState();
  if (!s.root) return;
  const roots = workspaceRoots(s);
  const open = Object.keys(s.expanded).filter((d) => roots.some((r) => isInside(r, d)));
  await Promise.all(open.map(loadDir));
}

export async function revealInTree(path: string) {
  // Folder workspace tambahan (multi-root) juga bisa ditampilkan, bukan hanya folder utama.
  const root = workspaceRoots().find((r) => isInside(r, path));
  if (!root) return;
  let d = dirname(path);
  const chain: string[] = [];
  while (d.length >= root.length) {
    chain.unshift(d);
    if (d === root) break;
    d = dirname(d);
  }
  for (const c of chain) await toggleDir(c, true);
  setState({ selectedTreePath: path });
  setLayout({ sidebar: true, sideView: "files" });
  requestAnimationFrame(() => document.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" }));
}

// ---------------- Tabs ----------------

function ensureGroup(g: number): number {
  const groups = getState().groups;
  if (g < groups.length) return g;
  setState({ groups: [...groups, { tabs: [], active: null }] });
  return getState().groups.length - 1;
}

function addTabToGroup(id: string, g: number) {
  setState((s) => {
    const groups = s.groups.map((grp, i) => (i === g ? { tabs: grp.tabs.includes(id) ? grp.tabs : [...grp.tabs, id], active: id } : grp));
    return { groups, focusedGroup: g };
  });
}

const opening = new Map<string, Promise<boolean>>();

export async function openFile(path: string, opts: { group?: number; line?: number; col?: number; len?: number; quiet?: boolean; preview?: Tab["preview"] } = {}): Promise<boolean> {
  const g = ensureGroup(opts.group ?? getState().focusedGroup);
  const existing = getState().tabs[path];
  if (!existing) {
    // Klik ganda cepat tidak membuka dua tab.
    let p = opening.get(path);
    if (!p) {
      p = createTab(path, opts);
      opening.set(path, p);
      p.finally(() => opening.delete(path));
    }
    if (!(await p)) return false;
  }
  addTabToGroup(path, g);
  if (opts.line) requestAnimationFrame(() => requestAnimationFrame(() => docs.revealPosition(g, opts.line!, opts.col, opts.len)));
  persistSession();
  return true;
}

async function createTab(path: string, opts: { quiet?: boolean; preview?: Tab["preview"] }): Promise<boolean> {
  const name = basename(path);
  if (isImagePath(path)) {
    setState((s) => ({ tabs: { ...s.tabs, [path]: { id: path, name, kind: "image", dirty: false, lang: "Gambar", preview: "code" } } }));
    return true;
  }
  if (/\.pdf$/i.test(path)) {
    setState((s) => ({ tabs: { ...s.tabs, [path]: { id: path, name, kind: "pdf", dirty: false, lang: "PDF", preview: "code" } } }));
    return true;
  }
  try {
    const doc = await docs.openDocument(path);
    if (!docs.getDoc(path)) return false;
    const lang = doc.langName;
    const isMd = doc.langId === "md";
    const isHtml = doc.langId === "html" && /\.html?$/i.test(path);
    const preview: Tab["preview"] = opts.preview ?? (isMd || isHtml ? "split" : /\.ipynb$/i.test(path) ? "preview" : "code");
    setState((s) => ({ tabs: { ...s.tabs, [path]: { id: path, name, kind: "text", dirty: false, lang, preview } } }));
    return true;
  } catch (e) {
    const msg = errMsg(e);
    if (!opts.quiet) {
      if (!msg.startsWith("BINARY")) toast(msg.replace(/^(ENCODING|BINARY): /, ""), "error");
    }
    // Berkas biner: buka penampil hex baca-saja (seperti VS Code "Hex Editor").
    if (msg.startsWith("BINARY")) {
      setState((s) => ({ tabs: { ...s.tabs, [path]: { id: path, name, kind: "binary", dirty: false, lang: "Biner", preview: "code" } } }));
      return true;
    }
    return false;
  }
}

export function openSecurityCenter() {
  setState({ securityCenterOpen: true });
}

export function closeSecurityCenter() {
  setState({ securityCenterOpen: false });
}

export function openSettings(group = getState().focusedGroup, section?: string) {
  if (!getState().tabs[SETTINGS_TAB]) {
    setState((s) => ({ tabs: { ...s.tabs, [SETTINGS_TAB]: { id: SETTINGS_TAB, name: tl("Pengaturan"), kind: "settings", dirty: false, lang: "", preview: "code" } } }));
  }
  addTabToGroup(SETTINGS_TAB, ensureGroup(group));
  if (section) setTimeout(() => document.getElementById(`set-${section}`)?.scrollIntoView({ block: "start" }), 150);
}

/** Tampilkan tab yang sudah terdaftar di store (mis. webview ekstensi) di grup tertentu. */
export function showTab(id: string, group = getState().focusedGroup) {
  addTabToGroup(id, ensureGroup(group));
}

/** Halaman detail ekstensi sebagai tab (README, versi, kecocokan). */
export function openExtension(namespace: string, name: string, displayName?: string, group = getState().focusedGroup) {
  const id = `alexel:ext:${namespace}.${name}`;
  if (!getState().tabs[id]) {
    setState((s) => ({ tabs: { ...s.tabs, [id]: { id, name: displayName ?? name, kind: "extension", dirty: false, lang: "", preview: "code" } } }));
  }
  addTabToGroup(id, ensureGroup(group));
}

export function openAgentArena(group = getState().focusedGroup) {
  const id = "alexel:arena";
  if (!getState().tabs[id]) {
    setState((s) => ({ tabs: { ...s.tabs, [id]: { id, name: tl("Agent Arena"), kind: "arena", dirty: false, lang: "", preview: "code" } } }));
  }
  addTabToGroup(id, ensureGroup(group));
}

export function openReviewMode(
  group = getState().focusedGroup,
  prReview: { number: number; title: string; diffText: string; repo?: string } | null = null
) {
  setState({ prReview });
  const id = "alexel:review";
  if (!getState().tabs[id]) {
    setState((s) => ({ tabs: { ...s.tabs, [id]: { id, name: tl("Review Mode"), kind: "review", dirty: false, lang: "", preview: "code" } } }));
  }
  addTabToGroup(id, ensureGroup(group));
}

export const WELCOME_TAB = "alexel:welcome";

/** Halaman Selamat datang sebagai tab (seperti Help → Welcome di VS Code). */
export function showWelcome(group = getState().focusedGroup) {
  if (!getState().root) {
    setState((s) => ({ groups: s.groups.map((g, i) => (i === group ? { ...g, active: null } : g)) }));
    return;
  }
  if (!getState().tabs[WELCOME_TAB]) {
    setState((s) => ({ tabs: { ...s.tabs, [WELCOME_TAB]: { id: WELCOME_TAB, name: tl("Selamat datang"), kind: "welcome", dirty: false, lang: "", preview: "code" } } }));
  }
  addTabToGroup(WELCOME_TAB, ensureGroup(group));
}

/** Buka settings.json di editor; perubahan diterapkan saat disimpan. */
export async function openSettingsJson() {
  const p = await api.settingsPath().catch(() => null);
  if (!p) return toast(tl("settings.json tidak ditemukan."), "error");
  await flushPersist();
  try {
    await api.mtime(p);
  } catch {
    await api.writeText(p, JSON.stringify(getState().settings, null, 2) + "\n").catch(() => {});
  }
  await openFile(p);
}

export function activateTab(id: string, g = getState().focusedGroup) {
  setState((s) => ({ groups: s.groups.map((grp, i) => (i === g ? { ...grp, active: id } : grp)), focusedGroup: g }));
  persistSession();
}

export function focusGroup(g: number) {
  if (g < getState().groups.length) setState({ focusedGroup: g });
}

function removeFromGroup(id: string, g: number) {
  // Grup kiri akan kosong sementara grup kanan masih ada → isi grup kanan pindah ke kiri
  // beserta state editornya (undo, kursor, LSP).
  const before = getState().groups;
  const collapseLeft = g === 0 && before.length > 1 && before[0].tabs.length === 1 && before[0].tabs[0] === id;
  if (collapseLeft) {
    docs.forgetGroupState(0, id);
    for (const t of before[1].tabs) docs.moveGroupState(t, 1, 0);
  }
  setState((s) => {
    let groups = s.groups.map((grp, i) => {
      if (i !== g) return grp;
      const idx = grp.tabs.indexOf(id);
      const tabs = grp.tabs.filter((t) => t !== id);
      const active = grp.active === id ? tabs[Math.min(idx, tabs.length - 1)] ?? null : grp.active;
      return { tabs, active };
    });
    // Grup kanan kosong → tutup split.
    if (groups.length > 1 && groups[1].tabs.length === 0) groups = [groups[0]];
    if (groups.length > 1 && groups[0].tabs.length === 0) groups = [groups[1]];
    const stillOpen = groups.some((grp) => grp.tabs.includes(id));
    const tabs = { ...s.tabs };
    if (!stillOpen) delete tabs[id];
    return { groups, tabs, focusedGroup: Math.min(s.focusedGroup, groups.length - 1) };
  });
  if (!collapseLeft) docs.forgetGroupState(g, id);
  if (!getState().groups.some((grp) => grp.tabs.includes(id))) {
    docs.closeDocument(id);
    tabSavers.delete(id);
    if (id.startsWith("alexel:env:")) void import("../env/EnvTab").then((m) => m.discardEnvDraft(id));
  }
}

/** Tab yang sedang dalam proses ditutup (mencegah prompt ganda / race group index). */
const closingTabs = new Set<string>();

/** Tutup tab berkas di semua grup tanpa bertanya (berkasnya sudah tidak ada). */
export function closeTabEverywhere(path: string) {
  for (let i = getState().groups.length - 1; i >= 0; i--) {
    if (getState().groups[i]?.tabs.includes(path)) removeFromGroup(path, i);
  }
}

export async function closeTab(id: string, g = getState().focusedGroup): Promise<boolean> {
  if (closingTabs.has(id)) return false;
  closingTabs.add(id);
  try {
    const s = getState();
    const tab = s.tabs[id];
    if (!tab) return true;
    const openElsewhere = s.groups.some((grp, i) => i !== g && grp.tabs.includes(id));
    if (tab.dirty && !openElsewhere) {
      const choice = await ask({
        kind: "choice",
        title: tl("Simpan perubahan di {name}?", { name: tab.name }),
        message: tl("Kalau tidak disimpan, perubahanmu akan hilang."),
        choices: [
          { id: "save", label: tl("Simpan") },
          { id: "discard", label: tl("Jangan simpan"), danger: true },
        ],
      });
      if (choice === "save") {
        if (!(await saveTabById(id))) return false;
      } else if (choice !== "discard") return false;
    }
    const curGroups = getState().groups;
    const targetGroup = curGroups[g]?.tabs.includes(id)
      ? g
      : curGroups.findIndex((grp) => grp.tabs.includes(id));
    if (targetGroup >= 0) removeFromGroup(id, targetGroup);
    if (tab.kind === "webview" && !getState().tabs[id]) {
      const wid = webviewIdOf(id);
      if (wid !== null) {
        hostNotify("webview/dispose", { id: wid });
        removeWebviewPanelState(wid);
        closeTabEverywhere(id);
      }
    }
    if (isFileTab(tab.kind) && !getState().tabs[id]) {
      closedTabs.push(id);
      if (closedTabs.length > 30) closedTabs.shift();
    }
    persistSession();
    return true;
  } finally {
    closingTabs.delete(id);
  }
}

/** Riwayat tab yang ditutup, untuk ⌘⇧T. */
const closedTabs: string[] = [];

export async function reopenClosedTab() {
  while (closedTabs.length) {
    const path = closedTabs.pop()!;
    if (getState().tabs[path]) continue;
    if (await openFile(path, { quiet: true })) return;
  }
  toast(tl("Tidak ada tab tertutup untuk dibuka lagi."));
}

/**
 * Pindahkan tab: urutkan ulang di grup yang sama, atau pindah ke grup lain (grup 1 = editor kanan,
 * dibuat bila belum ada). `beforeId` = sisipkan sebelum tab itu; kosong = di akhir.
 */
export function moveTab(id: string, from: number, to: number, beforeId?: string | null) {
  const s = getState();
  if (to > 1 || !s.groups[from]?.tabs.includes(id)) return;
  const insert = (tabs: string[]) => {
    const rest = tabs.filter((t) => t !== id);
    const at = beforeId ? rest.indexOf(beforeId) : -1;
    if (at < 0) rest.push(id);
    else rest.splice(at, 0, id);
    return rest;
  };
  if (from === to) {
    setState((st) => ({ groups: st.groups.map((grp, i) => (i === to ? { ...grp, tabs: insert(grp.tabs), active: id } : grp)) }));
    persistSession();
    return;
  }
  // Satu-satunya tab di satu-satunya grup: tidak ada yang bisa dibelah.
  if (s.groups.length === 1 && s.groups[0].tabs.length === 1) return;
  const target = ensureGroup(to);
  const already = getState().groups[target].tabs.includes(id);
  if (!already) docs.moveGroupState(id, from, target);
  setState((st) => ({ groups: st.groups.map((grp, i) => (i === target ? { tabs: insert(grp.tabs), active: id } : grp)), focusedGroup: target }));
  removeFromGroup(id, from);
  persistSession();
}

export async function closeOtherTabs(keep: string, g = getState().focusedGroup) {
  for (const id of [...(getState().groups[g]?.tabs ?? [])]) if (id !== keep && !getState().tabs[id]?.pinned && !(await closeTab(id, g))) return;
}

/** Sematkan / lepas tab: tab tersemat dipindah ke kiri (urutan relatif tetap). */
export function togglePinTab(id: string) {
  setState((s) => {
    const t = s.tabs[id];
    if (!t) return {};
    const tabs = { ...s.tabs, [id]: { ...t, pinned: !t.pinned } };
    const order = (list: string[]) => [...list.filter((x) => tabs[x]?.pinned), ...list.filter((x) => !tabs[x]?.pinned)];
    return { tabs, groups: s.groups.map((g) => ({ ...g, tabs: order(g.tabs) })) };
  });
  persistSession();
}

/** Tab yang ditutup "Tutup semua": tab tersemat dilewati kecuali `includePinned` (tutup folder/keluar). */
export async function closeUnpinnedTabs(): Promise<boolean> {
  const s = getState();
  if (!Object.values(s.tabs).some((t) => t.pinned)) return closeAllTabs();
  for (let g = s.groups.length - 1; g >= 0; g--) {
    for (const id of [...(getState().groups[g]?.tabs ?? [])]) if (!getState().tabs[id]?.pinned && !(await closeTab(id, g))) return false;
  }
  return true;
}

/** Tutup semua tab (termasuk yang tersemat); tanya sekali untuk semua editan yang belum disimpan. */
export async function closeAllTabs(): Promise<boolean> {
  const dirty = Object.values(getState().tabs).filter((t) => t.dirty);
  if (dirty.length) {
    const choice = await ask({
      kind: "choice",
      title: dirty.length === 1 ? tl("Simpan perubahan di {name}?", { name: dirty[0].name }) : tl("Simpan perubahan di {n} berkas?", { n: dirty.length }),
      message: dirty.map((t) => t.name).join(", "),
      choices: [
        { id: "save", label: tl("Simpan semua") },
        { id: "discard", label: tl("Jangan simpan"), danger: true },
      ],
    });
    if (choice === "save") {
      for (const t of dirty) if (!(await saveTabById(t.id))) return false;
    } else if (choice !== "discard") return false;
  }
  // Webview ekstensi ikut ditutup supaya host tidak menganggapnya masih tampil.
  for (const id of Object.keys(getState().tabs)) {
    const wid = webviewIdOf(id);
    if (wid !== null) {
      hostNotify("webview/dispose", { id: wid });
      removeWebviewPanelState(wid);
      closeTabEverywhere(id);
    } else docs.closeDocument(id);
    tabSavers.delete(id);
    if (id.startsWith("alexel:env:")) void import("../env/EnvTab").then((m) => m.discardEnvDraft(id));
  }
  setState({ tabs: {}, groups: [{ tabs: [], active: null }], focusedGroup: 0 });
  persistSession();
  return true;
}

export function cycleTab(dir: 1 | -1) {
  const s = getState();
  const grp = s.groups[s.focusedGroup];
  if (!grp?.tabs.length) return;
  const i = grp.active ? grp.tabs.indexOf(grp.active) : 0;
  activateTab(grp.tabs[(i + dir + grp.tabs.length) % grp.tabs.length]);
}

export function splitEditor() {
  const s = getState();
  const active = s.groups[s.focusedGroup]?.active;
  if (s.groups.length > 1) {
    // Sudah split → gabung lagi ke satu grup.
    const merged = [...new Set([...s.groups[0].tabs, ...s.groups[1].tabs])];
    // Tab yang hanya ada di kanan membawa state editornya ke kiri; yang ada di dua sisi cukup dilupakan.
    s.groups[1].tabs.forEach((id) => (s.groups[0].tabs.includes(id) ? docs.forgetGroupState(1, id) : docs.moveGroupState(id, 1, 0)));
    setState({ groups: [{ tabs: merged, active: s.groups[0].active ?? active ?? null }], focusedGroup: 0 });
    persistSession();
    return;
  }
  if (!active) return toast(tl("Buka berkas dulu untuk membelah editor."));
  setState({ groups: [s.groups[0], { tabs: [active], active }], focusedGroup: 1 });
  persistSession();
}

export function setTabPreview(id: string, preview: Tab["preview"]) {
  setState((s) => (s.tabs[id] ? { tabs: { ...s.tabs, [id]: { ...s.tabs[id], preview } } } : {}));
}

// ---------------- Simpan ----------------

const tabSavers = new Map<string, (opts?: { quiet?: boolean }) => Promise<boolean>>();

/** Daftarkan handler simpan khusus untuk tab non-teks (mis. EnvTab). */
export function registerTabSaver(id: string, saver: (opts?: { quiet?: boolean }) => Promise<boolean>, opts?: { persistWhileOpen?: boolean }): () => void {
  tabSavers.set(id, saver);
  return () => {
    if (opts?.persistWhileOpen && getState().tabs[id]) return;
    if (tabSavers.get(id) === saver) tabSavers.delete(id);
  };
}

export async function saveTabById(id: string, opts?: { quiet?: boolean }): Promise<boolean> {
  const custom = tabSavers.get(id);
  if (custom) return custom(opts);
  if (id.startsWith("alexel:env:")) {
    const m = await import("../env/EnvTab");
    return m.saveEnvTab(id, opts);
  }
  return docs.saveDocument(id, opts);
}

export async function saveActive() {
  const s = getState();
  const id = s.groups[s.focusedGroup]?.active;
  if (!id) return;
  if (tabSavers.has(id) || id.startsWith("alexel:env:")) {
    await saveTabById(id);
    return;
  }
  if (s.tabs[id]?.kind !== "text") return;
  await docs.saveDocument(id);
}

export async function saveAll() {
  for (const t of Object.values(getState().tabs)) if (t.dirty) await saveTabById(t.id, { quiet: true });
}

let gitTimer = 0;
let autoCommitQueue: Promise<void> = Promise.resolve();

/** Antrekan auto-commit Git Bot satu per satu supaya Save All tidak memicu race `.git/index.lock`. */
export function enqueueGitAutoCommit(repoRoot: string, path: string, push: boolean, expectedProjectRoot: string | null = getState().root): Promise<void> {
  const task = async () => {
    if (expectedProjectRoot && getState().root !== expectedProjectRoot) return;
    try {
      const m = await api.gitAutoCommit(repoRoot, path, push);
      toast(`Git Bot: ${m}`, "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      void refreshGit();
    }
  };
  const next = autoCommitQueue.then(task, task);
  autoCommitQueue = next.catch(() => {});
  return next;
}

export function afterSave(path: string, quiet?: boolean) {
  if (!quiet) toast(tl("{name} tersimpan", { name: basename(path) }), "success");
  void settingsFileSaved(path);
  // Salinan berkas Remote SSH → unggah ke server.
  if (/[\\/]remote[\\/]/.test(path))
    void api
      .remotePush(path)
      .then((m) => m && toast(tl("Diunggah ke {host}:{path}", { host: m.target, path: m.remote }), "success"))
      .catch((e) => toast(tl("Gagal mengunggah ke server: {error}", { error: errMsg(e) }), "error"));
  const s = getState();
  clearTimeout(gitTimer);
  gitTimer = window.setTimeout(() => void refreshGit(), 400);
  if (s.settings.gitBot !== "off" && s.root && s.git?.is_repo && isInside(s.root, path)) {
    void enqueueGitAutoCommit(s.git.root || s.root, path, s.settings.gitBot === "push", s.root);
  }
}

// ---------------- Operasi berkas ----------------

export function targetDir(path?: string | null): string | null {
  const s = getState();
  const roots = workspaceRoots(s);
  let p = path;
  if (!p) {
    p = s.selectedTreePath ?? activeTabId(s) ?? s.root;
  }
  if (!p) return s.root;

  // Jika path adalah salah satu root workspace (utama atau extraRoots), langsung kembalikan root tersebut.
  const exactRoot = roots.find((r) => p === r || p === r + "/" || p === r + "\\");
  if (exactRoot) {
    return exactRoot;
  }

  // Jika p terdaftar sebagai direktori di s.dirs, langsung gunakan p
  if (p in s.dirs) {
    return p;
  }

  // Cari di cache entries apakah p adalah folder
  const entries = Object.values(s.dirs).flat();
  const e = entries.find((x) => x.path === p);
  if (e) {
    return e.is_dir ? p : dirname(p);
  }

  // Jika p berada di dalam salah satu root workspace (termasuk extraRoots) dan bukan folder terdaftar:
  // Ambil direktori induknya (dirname), pastikan tidak keluar dari root pemiliknya.
  const owner = roots.find((r) => isInside(r, p));
  if (owner) {
    const parent = dirname(p);
    return isInside(owner, parent) || parent === owner ? parent : owner;
  }

  return s.root;
}

export async function newFile(inPath?: string | null) {
  const dir = targetDir(inPath);
  if (!dir) return toast(tl("Buka folder project dulu."));
  const owner = workspaceRoots().find((r) => isInside(r, dir)) ?? getState().root ?? "";
  const name = await promptDialog(tl("Berkas baru"), { message: tl("Di {dir}", { dir: relative(owner, dir) || tl("akar project") }), placeholder: tl("nama-berkas.ts"), validate: validateName, okLabel: tl("Buat") });
  if (!name) return;
  const path = join(dir, name.trim());
  try {
    await api.createFile(path);
    await toggleDir(dir, true);
    await openFile(path);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

export async function newFolder(inPath?: string | null) {
  const dir = targetDir(inPath);
  if (!dir) return toast(tl("Buka folder project dulu."));
  const owner = workspaceRoots().find((r) => isInside(r, dir)) ?? getState().root ?? "";
  const name = await promptDialog(tl("Folder baru"), { message: tl("Di {dir}", { dir: relative(owner, dir) || tl("akar project") }), placeholder: "nama-folder", validate: validateName, okLabel: tl("Buat") });
  if (!name) return;
  try {
    await api.createDir(join(dir, name.trim()));
    await toggleDir(dir, true);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

const ENV_TAB_PREFIX = "alexel:env:";

/** Dokumen terbuka + tab berkas non-teks (gambar, PDF, biner, .env) yang ada di `path` atau di dalam foldernya. */
export function openPathsUnder(path: string): string[] {
  const s = getState();
  const tabs = Object.values(s.tabs)
    .filter((t) => {
      if (isFileTab(t.kind)) return t.id === path || t.id.startsWith(path + "/");
      if (t.kind === "env" && t.id.startsWith(ENV_TAB_PREFIX)) {
        const real = t.id.slice(ENV_TAB_PREFIX.length);
        return real === path || real.startsWith(path + "/");
      }
      return false;
    })
    .map((t) => t.id);
  return [...new Set([...docs.docsUnder(path), ...tabs])];
}

function pruneDirTree(oldPath: string) {
  setState((s) => {
    const dirs = { ...s.dirs };
    const expanded = { ...s.expanded };
    let changed = false;
    for (const k of Object.keys(dirs)) {
      if (k === oldPath || k.startsWith(oldPath + "/")) {
        delete dirs[k];
        changed = true;
      }
    }
    for (const k of Object.keys(expanded)) {
      if (k === oldPath || k.startsWith(oldPath + "/")) {
        delete expanded[k];
        changed = true;
      }
    }
    const sel = s.selectedTreePath;
    const clearSel = sel && (sel === oldPath || sel.startsWith(oldPath + "/"));
    if (!changed && !clearSel) return {};
    return { dirs, expanded, ...(clearSel ? { selectedTreePath: null } : {}) };
  });
}

function retargetTabs(oldPath: string, newPath: string) {
  const affected = openPathsUnder(oldPath);
  for (const p of affected) {
    const isEnv = p.startsWith(ENV_TAB_PREFIX);
    const realOld = isEnv ? p.slice(ENV_TAB_PREFIX.length) : p;
    const realNew = newPath + realOld.slice(oldPath.length);
    const np = isEnv ? ENV_TAB_PREFIX + realNew : realNew;
    if (isEnv) {
      // Drop stale closure bound to old tabId so saveTabById routes cleanly to new tabId,
      // and migrate any unsaved draft entries to the new tabId.
      tabSavers.delete(p);
      void import("../env/EnvTab").then((m) => m.renameEnvDraft(p, np));
    } else {
      docs.renameDocument(p, np);
      const saver = tabSavers.get(p);
      if (saver) {
        tabSavers.delete(p);
        tabSavers.set(np, saver);
      }
    }
    setState((s) => {
      const tabs = { ...s.tabs };
      const t = tabs[p];
      if (t) {
        delete tabs[p];
        tabs[np] = {
          ...t,
          id: np,
          name: isEnv ? `${basename(realNew)} · ${tl("tabel")}` : basename(np),
          lang: t.kind === "text" ? languageFor(basename(np)).name : t.lang,
        };
      }
      const groups = s.groups.map((g) => ({ tabs: g.tabs.map((x) => (x === p ? np : x)), active: g.active === p ? np : g.active }));
      return { tabs, groups };
    });
  }
}

/** Ganti nama berkas/folder tanpa dialog (dipakai inline rename di Explorer). Kembalikan pesan galat, atau null bila berhasil. */
export async function renamePathTo(path: string, rawName: string): Promise<string | null> {
  const old = basename(path);
  const name = rawName.trim();
  if (!name || name === old) return null;
  const invalid = validateName(name);
  if (invalid) return invalid;
  const np = join(dirname(path), name);
  try {
    await api.rename(path, np);
    retargetTabs(path, np);
    pruneDirTree(path);
    setState((s) => ({
      selectedTreePath:
        s.selectedTreePath === path
          ? np
          : s.selectedTreePath && s.selectedTreePath.startsWith(path + "/")
            ? np + s.selectedTreePath.slice(path.length)
            : s.selectedTreePath,
    }));
    await loadDir(dirname(path));
    persistSession();
    return null;
  } catch (e) {
    return errMsg(e);
  }
}

export async function renamePath(path: string) {
  const old = basename(path);
  const name = await promptDialog(tl("Ganti nama"), { defaultValue: old, validate: validateName, okLabel: tl("Ganti") });
  if (!name || name === old) return;
  const err = await renamePathTo(path, name);
  if (err) toast(err, "error");
}

export async function movePath(path: string, toDir: string) {
  if (workspaceRoots().includes(path) || toDir === dirname(path) || isInside(path, toDir)) return;
  const np = join(toDir, basename(path));
  try {
    await api.rename(path, np);
    retargetTabs(path, np);
    pruneDirTree(path);
    await Promise.all([loadDir(dirname(path)), loadDir(toDir)]);
    persistSession();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

export async function deletePath(path: string) {
  const name = basename(path);
  if (getState().settings.confirmDelete && !(await confirmDialog(tl("Pindahkan \"{name}\" ke Trash?", { name }), tl("Bisa diurungkan sesaat setelahnya, atau dikembalikan dari Trash sistem."), tl("Pindahkan ke Trash"), true))) return;
  try {
    const token = await api.trash(path);
    // Tutup tab berkas itu dan semua isi folder (tanpa tanya; isinya sudah di Trash).
    const closed = openPathsUnder(path);
    for (const p of closed) {
      closeTabEverywhere(p);
    }
    pruneDirTree(path);
    await loadDir(dirname(path));
    if (closed.length) persistSession();
    toast(
      tl("{name} dipindah ke Trash", { name }),
      "success",
      token
        ? {
            label: tl("Urungkan"),
            run: async () => {
              try {
                await api.restoreDeleted(token, path);
                await loadDir(dirname(path));
                toast(tl("{name} dikembalikan", { name }), "success");
              } catch (e) {
                toast(errMsg(e), "error");
              }
            },
          }
        : undefined
    );
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

export async function duplicatePath(path: string) {
  try {
    const np = await api.duplicate(path);
    await loadDir(dirname(path));
    if (!isImagePath(np)) await openFile(np);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

export async function copyPath(path: string, rel = false) {
  const owner = workspaceRoots().find((r) => isInside(r, path)) ?? getState().root;
  await navigator.clipboard.writeText(rel && owner ? relative(owner, path) : path).catch(() => {});
  toast(tl("Path disalin"));
}

// ---------------- Git & data project ----------------

let gitBusy: Promise<void> | null = null;
/** Ada permintaan baru selama git status berjalan (berkas berubah / project berganti): ulangi. */
let gitAgain = false;
export async function refreshGit() {
  if (!getState().root) return;
  if (gitBusy) {
    gitAgain = true;
    return gitBusy;
  }
  gitBusy = (async () => {
    try {
      do {
        gitAgain = false;
        await refreshGitOnce();
      } while (gitAgain && getState().root);
    } finally {
      gitBusy = null;
    }
  })();
  return gitBusy;
}

async function refreshGitOnce() {
  const root = getState().root;
  if (!root) return;
  try {
    const st = await api.gitStatus(root);
    if (getState().root !== root) {
      gitAgain = true;
      return;
    }
    const marks: Record<string, string> = {};
    if (st.is_repo) {
      for (const f of st.files) {
        const cleanRel = f.path.replace(/[\\/]+$/, "");
        if (!cleanRel) continue;
        marks[join(st.root, cleanRel)] = f.untracked ? "U" : f.conflicted ? "!" : f.xy.includes("D") ? "D" : f.xy.trim()[0] === "A" ? "A" : "M";
      }
    }
    const gitDirs: Record<string, true> = {};
    for (const f of Object.keys(marks)) {
      let d = dirname(f);
      while (d.length > 1 && !gitDirs[d]) {
        gitDirs[d] = true;
        d = dirname(d);
      }
    }
    const hadRepo = getState().git?.is_repo;
    setState({ git: st, gitMarks: marks, gitDirs });
    if (!hadRepo && st.is_repo) docs.refreshHeads();
  } catch (e) {
    console.warn("git status", e);
  }
}

export async function refreshRunTargets() {
  const root = getState().root;
  if (!root) return;
  try {
    // Mode terbatas: target dari berkas konfigurasi folder (run.json, tasks.json, launch.json) disembunyikan.
    const t = (await api.runTargets(root)).filter((x) => !getState().restricted || !["config", "task", "launch"].includes(x.kind));
    // Task dari ekstensi (vscode.tasks.registerTaskProvider), bila extension host berjalan.
    const ext = hostRunning() && !getState().restricted ? await hostCall<{ id: string; label: string; source: string; command: string; cwd: string }[]>("tasks/list").catch(() => []) : [];
    const extTargets: RunTarget[] = ext.map((x) => ({ id: `ext:${x.id}`, label: x.source ? `${x.label} (${x.source})` : x.label, command: x.command, cwd: x.cwd, kind: "task", detail: tl("Task ekstensi") }));
    if (getState().root === root) setState({ runTargets: [...t, ...extTargets] });
  } catch {
    /* project tanpa konfigurasi run */
  }
}

/** Dipanggil dari event watcher `fs-changed`. */
export async function onFsChanged(paths: string[], git: boolean) {
  const s = getState();
  if (!s.root) return;
  const dirsToReload = new Set<string>();
  for (const p of paths) {
    const d = dirname(p);
    if (s.expanded[d]) dirsToReload.add(d);
    if (s.expanded[p]) dirsToReload.add(p);
  }
  await Promise.all([...dirsToReload].map(loadDir));
  // Ekstensi (createFileSystemWatcher) ikut diberi tahu; aman bila host tidak berjalan.
  if (paths.length) hostNotify("fs/changed", { paths: paths.slice(0, 200) });
  for (const p of paths) {
    if (!getState().tabs[p] || getState().tabs[p].kind !== "text") continue;
    const r = await docs.externalChange(p);
    if (r === "conflict") toast(tl("{name} berubah di disk saat ada editan yang belum disimpan.", { name: basename(p) }), "error", { label: tl("Bandingkan"), run: () => void import("./conflicts").then((m) => m.resolveConflict(p)) });
    if (r === "missing") toast(tl("{name} dihapus dari luar Alexel Studio.", { name: basename(p) }), "info");
  }
  if (git || paths.length) {
    clearTimeout(gitTimer);
    gitTimer = window.setTimeout(() => void refreshGit(), 250);
  }
  if (git) docs.refreshHeads();
  if (paths.some((p) => /(^|\/)(package\.json|Cargo\.toml|Makefile|composer\.json|go\.mod|deno\.jsonc?)$/.test(p))) void refreshRunTargets();
  void import("../panels/todoData").then((m) => m.scheduleTodoRefresh());
}

// ---------------- Desain & pengaturan ----------------

export function setDesign(id: DesignId) {
  const s = getState();
  const accent = s.settings.design === id ? s.settings.accent : null;
  updateSettings({ design: id, accent });
}

export function cycleDesign() {
  const order: DesignId[] = DESIGNS.map((d) => d.id);
  const cur = order.indexOf(getState().settings.design);
  setDesign(order[(cur + 1) % order.length]);
}

let lastSettingsSync: Promise<void> = Promise.resolve();

/** Resolves when the latest `updateSettings()` trust/host sync completes. */
export function whenSettingsSynced(): Promise<void> {
  return lastSettingsSync;
}

export function updateSettings(patch: Partial<Settings>, opts: { agentSwitched?: boolean } = {}): void {
  const prev = getState().settings;
  // Ganti agen (dari settings.json / reset) harus lewat selectAgent: proses & percakapan agen lama ditutup.
  if (!opts.agentSwitched && patch.agent !== undefined && patch.agent !== prev.agent) {
    const { agent, ...rest } = patch;
    if (Object.keys(rest).length) updateSettings(rest);
    void selectAgent(agent);
    return;
  }
  const next = { ...prev, ...patch };
  setState({ settings: next });
  if (patch.design !== undefined || patch.accent !== undefined) {
    // Diterapkan langsung. (View Transition API tertahan saat jendela tidak dirender,
    // sehingga desain tidak pernah berganti — jangan dipakai di sini.)
    applyDesign(next.design, next.accent);
    syncTrafficLights();
  }
  if (patch.design !== undefined || "extTheme" in patch) void applySavedTheme();
  if ("iconTheme" in patch) void applySavedIconTheme();
  if ("disabledExts" in patch) void reapplyExtensions();
  if (["fontSize", "tabSize", "wordWrap", "minimap", "design", "indentGuides", "bracketColors", "colorSwatches", "stickyScroll", "gitBlame", "emmet", "ghostComplete", "inlayHints", "occurrencesHighlight", "showWhitespace", "semanticHighlighting", "codeLens", "rulers", "quickFixLightbulb", "screenReaderMode", "linkedEditing", "multiCursorModifier"].some((k) => k in patch)) requestAnimationFrame(() => docs.applyEditorSettings());
  if ("keybindings" in patch) applyKeybindings(next.keybindings);
  const trustFoldersChanged = "trustedFolders" in patch;
  const trustedExtsChanged = "trustedExts" in patch;
  const immediate = trustFoldersChanged || trustedExtsChanged;
  const persisted = persistSettings(immediate);
  const syncTasks: Promise<unknown>[] = [];
  if (trustFoldersChanged) {
    const roots = workspaceRoots();
    if (roots.length && roots.some((r) => !isFolderTrusted(r, next.trustedFolders)) && !getState().restricted) {
      setState({ restricted: true });
      syncTasks.push(persisted.then(() => stopHost()).then(() => refreshRunTargets()));
    }
  }
  if (trustedExtsChanged) {
    void reapplyExtensions();
    const revokedExt = prev.trustedExts.some((id) => !next.trustedExts.some((n) => n.toLowerCase() === id.toLowerCase()));
    const addedExt = next.trustedExts.some((id) => !prev.trustedExts.some((p) => p.toLowerCase() === id.toLowerCase()));
    if (revokedExt || addedExt || next.trustedExts.length === 0 || getState().restricted) {
      syncTasks.push(
        persisted.then(async () => {
          if (revokedExt || next.trustedExts.length === 0 || getState().restricted) {
            if (hostRunning() || revokedExt || next.trustedExts.length === 0) await stopHost();
            if (!getState().restricted && next.trustedExts.length > 0) await startHost();
          } else if (addedExt && !getState().restricted) {
            await startHost();
          }
          await refreshRunTargets();
        })
      );
    }
  }
  lastSettingsSync = syncTasks.length ? Promise.all(syncTasks).then(() => undefined) : persisted;
}

/** Posisikan tombol jendela macOS di tengah title bar desain aktif. */
/** Hex #rrggbb dari warna CSS terhitung (rgb()/rgba()). */
function toHex(css: string): string {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css);
  return m ? "#" + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("") : css.trim();
}

/** Selaraskan tombol jendela OS dengan title bar desain aktif (posisi di macOS, warna di Windows/Linux). */
export function syncTrafficLights() {
  requestAnimationFrame(() => {
    const css = getComputedStyle(document.documentElement);
    const h = parseFloat(css.getPropertyValue("--titlebar-h")) || 44;
    if (isMac) return void setTrafficLights((h - 14) / 2);
    const bar = document.querySelector(".titlebar");
    const bg = bar ? getComputedStyle(bar).backgroundColor : "";
    const color = bg && !/rgba\(\d+,\s*\d+,\s*\d+,\s*0\)|transparent/.test(bg) ? toHex(bg) : toHex(css.getPropertyValue("--bg"));
    void setTitlebarOverlay({ height: h, color, symbolColor: toHex(css.getPropertyValue("--fg")) });
  });
}

export function resetLayout() {
  const d = getState().settings.design;
  setState((s) => ({ layouts: { ...s.layouts, [d]: DEFAULT_LAYOUTS[d] } }));
  persistSession();
}

export function togglePanel(tab?: Layout["panelTab"]) {
  const s = getState();
  const l = s.layouts[s.settings.design];
  if (tab && (!l.panel || l.panelTab !== tab)) setLayout({ panel: true, panelTab: tab });
  else setLayout({ panel: !l.panel });
  persistSession();
}

export function toggleSidebar(view?: Layout["sideView"]) {
  const s = getState();
  const l = s.layouts[s.settings.design];
  const w = typeof window !== "undefined" ? window.innerWidth : 1440;
  if (w < 960) {
    const effectiveSide =
      s.narrowPanel === "side" ||
      (s.narrowPanel === null && w >= 640 && l.sidebar && !l.right);
    if (view && (!effectiveSide || l.sideView !== view)) {
      setLayout({ sideView: view });
      setState({ narrowPanel: "side" });
    } else {
      setState({ narrowPanel: effectiveSide ? "none" : "side" });
    }
    return;
  }
  if (view && (!l.sidebar || l.sideView !== view)) setLayout({ sidebar: true, sideView: view });
  else setLayout({ sidebar: !l.sidebar });
  persistSession();
}

export function toggleRight(view?: Layout["rightView"]) {
  const s = getState();
  const l = s.layouts[s.settings.design];
  const w = typeof window !== "undefined" ? window.innerWidth : 1440;
  if (w < 960) {
    const effectiveRight =
      s.narrowPanel === "right" ||
      (s.narrowPanel === null && w >= 640 && l.right);
    if (view && (!effectiveRight || l.rightView !== view)) {
      setLayout({ rightView: view });
      setState({ narrowPanel: "right" });
    } else {
      setState({ narrowPanel: effectiveRight ? "none" : "right" });
    }
    return;
  }
  if (view && (!l.right || l.rightView !== view)) setLayout({ right: true, rightView: view });
  else setLayout({ right: !l.right });
  persistSession();
}

export function resetSettings() {
  // Lewat updateSettings supaya shortcut, tema, ikon & agen ikut diterapkan; persetujuan agen tetap.
  updateSettings({ ...DEFAULT_SETTINGS, claudeConsent: getState().settings.claudeConsent });
}

export const demoMode = isDemo;

/** Clone repositori Git: minta URL, pilih folder induk, lalu buka hasilnya. */
export async function cloneRepo() {
  const url = await promptDialog(tl("Clone repositori Git"), {
    message: tl("Tempel URL repositori (https:// atau git@…). Kamu akan memilih folder tujuan setelah ini."),
    placeholder: "https://github.com/user/repo.git",
    okLabel: tl("Pilih folder…"),
    validate: (v) => (/^(https:\/\/|ssh:\/\/|git@[\w.-]+:|file:\/\/)\S+$/.test(v.trim()) ? null : tl("Pakai URL https://… atau git@host:user/repo.git")),
  });
  if (!url) return;
  const parent = await pickFolder();
  if (!parent) return;
  const done = stickyToast(tl("Meng-clone {url}…", { url: url.trim() }));
  try {
    const dest = await api.gitClone(url.trim(), parent);
    done();
    toast(tl("Selesai di-clone ke {dest}", { dest }), "success");
    await openProject(dest);
  } catch (e) {
    done();
    toast(errMsg(e), "error");
  }
}

/** Tentang Alexel Studio: versi aplikasi dan komponen. */
export async function showAbout() {
  const info = await api.appInfo().catch(() => null);
  await ask({
    kind: "confirm",
    title: "Alexel Studio",
    message: tl("Editor kode gratis dan open source untuk macOS, Windows, dan Linux, dengan terminal, server bahasa, debugger, dan agen AI pilihanmu. Lisensi MIT."),
    detail: info ? `${tl("Versi")} ${info.version}\nElectron ${info.electron}${info.chrome ? `\nChromium ${info.chrome}` : ""}${info.node ? `\nNode ${info.node}` : ""}\n${info.platform} ${info.arch ?? ""}` : undefined,
    okLabel: tl("Tutup"),
    cancelLabel: "",
  });
}

/** Buka .vscode/launch.json; buat contoh bila belum ada (format sama dengan VS Code). */
export async function openLaunchJson() {
  const root = getState().root;
  if (!root) return;
  const p = join(root, ".vscode/launch.json");
  const exists = await api.readText(p).then(() => true).catch(() => false);
  if (!exists) {
    const template = {
      version: "0.2.0",
      configurations: [
        { name: tl("Node: berkas aktif"), type: "pwa-node", request: "launch", program: "${file}", cwd: "${workspaceFolder}", console: "internalConsole" },
        { name: tl("Python: berkas aktif"), type: "debugpy", request: "launch", program: "${file}", cwd: "${workspaceFolder}", console: "internalConsole" },
      ],
    };
    try {
      await api.createDir(join(root, ".vscode")).catch(() => {});
      await api.writeText(p, JSON.stringify(template, null, 2) + "\n");
    } catch (e) {
      toast(errMsg(e), "error");
      return;
    }
  }
  await openFile(p);
}

/** Cek versi baru di GitHub Releases. `manual` = dari menu (selalu beri kabar). */
export async function checkForUpdates(manual = false) {
  try {
    const r = await api.updateCheck();
    if (r.manualReason === "no-repo") {
      if (manual) toast(tl("Pemeriksaan pembaruan belum tersedia di build ini."), "info");
      return;
    }
    const current = (await api.appInfo().catch(() => null))?.version ?? "";
    if (!r.version) {
      if (manual) toast(tl("Kamu sudah memakai versi terbaru ({current}).", { current }), "success");
      return;
    }
    const text = tl("Alexel Studio {latest} sudah tersedia (kamu memakai {current}).", { latest: r.version, current });
    if (r.kind) toast(text, "info", { label: tl("Pasang pembaruan"), run: () => void installUpdate(r.version!) });
    else if (r.manualReason === "linux-package") toast(`${text} ${tl("Pasang lewat paket manager (apt/dnf) atau unduh versi baru.")}`, "info", { label: tl("Lihat"), run: () => void openExternal(r.url!) });
    else toast(text, "info", { label: tl("Lihat"), run: () => void openExternal(r.url!) });
  } catch (e) {
    if (manual) toast(tl("Gagal memeriksa pembaruan: {error}", { error: errMsg(e) }), "error");
  }
}

let updating = false;

/** Unduh pembaruan (diverifikasi SHA-512), lalu tawarkan mulai ulang. Berkas yang belum disimpan ditanya dulu. */
export async function installUpdate(version: string) {
  if (updating) return;
  updating = true;
  const done = stickyToast(tl("Mengunduh Alexel Studio {v}… kamu bisa tetap bekerja.", { v: version }));
  try {
    await api.updatePrepare();
    done();
    if (await confirmDialog(tl("Pembaruan {v} siap dipasang", { v: version }), tl("Alexel Studio ditutup lalu dibuka lagi dengan versi baru. Berkas yang belum disimpan ditanyakan dulu."), tl("Mulai ulang & perbarui"))) {
      await api.updateApply();
      await api.windowAction("quit");
    }
  } catch (e) {
    done();
    toast(tl("Pembaruan gagal: {error}", { error: errMsg(e) }), "error");
  } finally {
    updating = false;
  }
}

/** Buka halaman issue GitHub untuk melaporkan masalah (dengan info versi & OS). */
export async function reportIssue() {
  const repo = await api.appRepo().catch(() => null);
  if (!repo) return toast(tl("Alamat repositori belum diatur di build ini."), "info");
  const info = await api.appInfo().catch(() => null);
  const body = encodeURIComponent(`**Version:** ${info?.version ?? "?"}\n**OS:** ${info?.platform ?? "?"} ${info?.arch ?? ""}\n\n**What happened:**\n\n**What you expected:**\n\n**Steps:**\n1. `);
  void openExternal(`https://github.com/${repo}/issues/new?body=${body}`);
}

/** Ganti bahasa antarmuka: simpan ke pengaturan lalu muat ulang jendela. */
export async function setAppLanguage(language: "auto" | "id" | "en") {
  const next = { ...getState().settings, language };
  setState({ settings: next });
  await api.storeSave("settings", JSON.stringify(next)).catch(() => {});
  const { setLanguage } = await import("../i18n");
  setLanguage(language);
}
