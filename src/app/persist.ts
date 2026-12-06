// Simpan & pulihkan pengaturan dan sesi (folder, tab, layout per desain).

import * as A from "./actions";
import { applyKeybindings } from "./commands";
import { applyDesign, DESIGNS } from "../design/designs";
import { api, bridge } from "../lib/ipc";
import { DEFAULT_LAYOUTS, DEFAULT_SETTINGS, getState, isFileTab, setLayoutPersistHook, setState, toast, type Group, type Layout, type Settings } from "../state/store";
import { tl } from "../i18n";

interface SessionFile {
  v: 1;
  root: string | null;
  groups: Group[];
  focused: number;
  layouts: Record<string, Layout>;
  pinned?: string[];
  extraRoots?: string[];
  workspaceFile?: string | null;
}

let sessionTimer = 0;
let settingsTimer = 0;
let restoring = true;

export function persistSession() {
  if (restoring || bridge?.noRestore) return;
  clearTimeout(sessionTimer);
  sessionTimer = window.setTimeout(() => {
    const s = getState();
    const file: SessionFile = {
      v: 1,
      root: s.root,
      groups: s.groups.map((g) => ({ tabs: g.tabs.filter((t) => (s.tabs[t] && isFileTab(s.tabs[t].kind)) || t === "nozel:settings"), active: g.active })),
      focused: s.focusedGroup,
      layouts: s.layouts,
      pinned: Object.values(s.tabs).filter((t) => t.pinned).map((t) => t.id),
      extraRoots: s.extraRoots,
      workspaceFile: s.workspaceFile,
    };
    void api.storeSave("session", JSON.stringify(file)).catch(() => {});
  }, 500);
}

setLayoutPersistHook(persistSession);

export function persistSettings(immediate = false): Promise<void> {
  clearTimeout(settingsTimer);
  if (immediate) {
    return api.storeSave("settings", JSON.stringify(getState().settings)).catch(() => {});
  }
  settingsTimer = window.setTimeout(() => {
    void api.storeSave("settings", JSON.stringify(getState().settings)).catch(() => {});
  }, 300);
  return Promise.resolve();
}

function parse<T>(s: string | null): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

export function sanitizeSettings(raw: Partial<Settings> | null, migrate = false): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  if (!DESIGNS.some((d) => d.id === s.design)) s.design = DEFAULT_SETTINGS.design;
  s.fontSize = Math.min(28, Math.max(9, Number(s.fontSize) || 13));
  s.tabSize = [2, 4, 8].includes(Number(s.tabSize)) ? Number(s.tabSize) : 2;
  s.terminalFontSize = Math.min(24, Math.max(9, Number(s.terminalFontSize) || 12));
  // Pengaturan lama: "read" → plan, "edit" → acceptEdits.
  const mode = s.claudeMode as string;
  // bypassPermissions tidak pernah jadi mode awal (mode berbahaya harus dipilih sadar tiap sesi).
  s.claudeMode = mode === "edit" ? "acceptEdits" : mode === "read" ? "plan" : mode === "acceptEdits" || mode === "plan" || mode === "auto" ? mode : "default";
  s.claudeUltracode = s.claudeUltracode === true;
  s.allowDangerousModes = s.allowDangerousModes === true;
  if (typeof s.claudeModel !== "string" || !/^[A-Za-z0-9._[\]-]{1,80}$/.test(s.claudeModel)) s.claudeModel = "default";
  if (!["auto", "low", "medium", "high", "xhigh", "max"].includes(s.claudeEffort)) s.claudeEffort = "auto";
  // Versi lama menampilkan dialog di setiap pesan; sekarang cukup persetujuan sekali.
  if (raw && !("claudeConsent" in raw)) {
    s.claudeConfirm = false;
    // Pengguna versi Nozel: pindah sekali ke tata letak Studio (seperti VS Code). Bisa diganti lagi kapan saja.
    s.design = "studio";
  }
  s.claudeConsent = s.claudeConsent === true;
  s.agentReview = s.agentReview !== false;
  if (!["off", "delay", "focus"].includes(s.autoSave)) s.autoSave = "off";
  // Nilai salah ketik di settings.json tidak boleh menyalakan Git Bot (afterSave hanya memeriksa !== "off").
  if (!["off", "commit", "push"].includes(s.gitBot)) s.gitBot = "off";
  if (!["auto", "on", "off"].includes(s.powerMode)) s.powerMode = "auto";
  if (s.accent !== null && (typeof s.accent !== "string" || !/^#[0-9a-f]{3,8}$/i.test(s.accent))) s.accent = null;
  s.confirmDelete = s.confirmDelete !== false;
  s.showResources = s.showResources === true;
  s.updateCheck = s.updateCheck !== false;
  // Pengguna versi lama (antarmuka Indonesia) tetap berbahasa Indonesia.
  // Hanya saat memulihkan sesi: settings.json yang ditulis tangan tanpa baris language tidak boleh membalik bahasa.
  if (migrate && raw && !("language" in raw)) s.language = "id";
  // Berkas yang diedit tangan bisa membawa tipe salah; konsumen memakai .includes/.map tanpa pemeriksaan.
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 500) : []);
  s.trustedExts = strs(s.trustedExts);
  s.trustedFolders = strs(s.trustedFolders);
  s.disabledExts = strs(s.disabledExts);
  if (!s.extSettings || typeof s.extSettings !== "object" || Array.isArray(s.extSettings)) s.extSettings = {};
  s.ideIntegration = s.ideIntegration !== false;
  s.claudeFast = s.claudeFast === true;
  s.claudeThinking = s.claudeThinking !== false;
  s.formatOnSave = s.formatOnSave === true;
  s.httpTimeout = Math.min(600, Math.max(5, Number(s.httpTimeout) || 60));
  s.dbRowLimit = [100, 500, 1000, 5000, 10000].includes(Number(s.dbRowLimit)) ? Number(s.dbRowLimit) : 1000;
  s.gitBlame = s.gitBlame === true;
  s.indentGuides = s.indentGuides !== false;
  s.bracketColors = s.bracketColors !== false;
  s.colorSwatches = s.colorSwatches !== false;
  s.emmet = s.emmet !== false;
  s.stickyScroll = s.stickyScroll !== false;
  s.ghostComplete = s.ghostComplete !== false;
  if (!["auto", "id", "en"].includes(s.language)) s.language = "auto";
  if ((s.agent as string) === "gemini") s.agent = "antigravity";
  if (!["claude", "codex", "antigravity", "acp", "byok"].includes(s.agent)) s.agent = "claude";
  if (!s.agentPrefs || typeof s.agentPrefs !== "object") s.agentPrefs = {};
  if (typeof s.acpCommand !== "string") s.acpCommand = "";
  const kb: Record<string, string> = {};
  if (s.keybindings && typeof s.keybindings === "object") for (const [k, v] of Object.entries(s.keybindings)) if (typeof v === "string" && /^[\w:.-]{1,64}$/.test(k) && v.length < 40) kb[k] = v;
  s.keybindings = kb;
  if (s.claudeInlineModel !== "default") s.claudeInlineModel = "fast";
  return s;
}

let restoreDone: Promise<void> = Promise.resolve();
export const whenRestored = () => restoreDone;

/** Dipanggil sekali saat aplikasi mulai. */
export function restoreAll(): Promise<void> {
  restoreDone = (async () => {
    const [settingsRaw, sessionRaw, recentsRaw] = await Promise.all([
      api.storeLoad("settings").catch(() => null),
      api.storeLoad("session").catch(() => null),
      api.storeLoad("recents").catch(() => null),
    ]);
    const settings = sanitizeSettings(parse<Partial<Settings>>(settingsRaw), true);
    const session = parse<SessionFile>(sessionRaw);
    const recents = parse<string[]>(recentsRaw)?.filter((r) => typeof r === "string") ?? [];
    const layouts = { ...DEFAULT_LAYOUTS };
    if (session?.layouts) {
      for (const k of Object.keys(DEFAULT_LAYOUTS) as (keyof typeof DEFAULT_LAYOUTS)[]) {
        if (session.layouts[k]) layouts[k] = { ...DEFAULT_LAYOUTS[k], ...session.layouts[k] };
      }
    }
    setState({ settings, layouts, recents });
    // Bahasa disimpan di pengaturan; bila berbeda dari yang sedang dipakai, muat ulang sekali.
    const { langPref, setLanguage } = await import("../i18n");
    if (settings.language !== langPref()) {
      setLanguage(settings.language);
      return;
    }
    applyKeybindings(settings.keybindings);
    applyDesign(settings.design, settings.accent);
    A.syncTrafficLights();

    if (session?.root && !bridge?.noRestore) {
      try {
        // session.json bisa rusak/diedit tangan: tab yang bukan string dibuang supaya pemulihan tidak berhenti di tengah.
        const groups: Group[] = (Array.isArray(session.groups) ? session.groups : []).map((g) => ({
          tabs: Array.isArray(g?.tabs) ? g.tabs.filter((t): t is string => typeof t === "string") : [],
          active: typeof g?.active === "string" ? g.active : null,
        }));
        await A.openProject(session.root, { restoreTabs: { groups, focused: Number.isInteger(session.focused) ? session.focused : 0, pinned: Array.isArray(session.pinned) ? session.pinned.filter((x): x is string => typeof x === "string") : [] }, extraRoots: Array.isArray(session.extraRoots) ? session.extraRoots.filter((x): x is string => typeof x === "string") : [], workspaceFile: typeof session.workspaceFile === "string" ? session.workspaceFile : null });
      } catch {
        /* folder sudah tidak ada */
      }
    }
    restoring = false;
    setState({ ready: true });
  })();
  return restoreDone;
}

let settingsFile: string | null = null;
void api
  .settingsPath?.()
  ?.then((p) => (settingsFile = p))
  .catch(() => {});

/** settings.json disimpan dari editor: terapkan isinya (nilai tidak valid diganti bawaan). */
export async function settingsFileSaved(path: string) {
  if (!settingsFile || path !== settingsFile) return;
  const raw = parse<Partial<Settings>>((await api.readText(path).catch(() => null))?.content ?? null);
  if (!raw) {
    toast(tl("settings.json bukan JSON yang valid; pengaturan tidak diubah."), "error");
    return;
  }
  const next = sanitizeSettings({ ...raw, claudeConsent: raw.claudeConsent ?? getState().settings.claudeConsent, language: raw.language ?? getState().settings.language });
  A.updateSettings(next);
  toast(tl("Pengaturan dari settings.json diterapkan."), "success");
}
