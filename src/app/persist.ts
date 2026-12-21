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

export function persistSession(immediate = false): Promise<void> {
  if (restoring || bridge?.noRestore) return Promise.resolve();
  clearTimeout(sessionTimer);
  const save = () => {
    const s = getState();
    const file: SessionFile = {
      v: 1,
      root: s.root,
      groups: s.groups.map((g) => ({ tabs: g.tabs.filter((t) => (s.tabs[t] && isFileTab(s.tabs[t].kind)) || t === "alexel:settings"), active: g.active })),
      focused: s.focusedGroup,
      layouts: s.layouts,
      pinned: Object.values(s.tabs).filter((t) => t.pinned).map((t) => t.id),
      extraRoots: s.extraRoots,
      workspaceFile: s.workspaceFile,
    };
    return api.storeSave("session", JSON.stringify(file)).catch(() => {});
  };
  if (immediate) return save();
  sessionTimer = window.setTimeout(() => {
    void save();
  }, 500);
  return Promise.resolve();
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

/** Segera tulis sesi & pengaturan yang tertunda (dipakai sebelum tutup jendela / buka settings.json). */
export async function flushPersist(): Promise<void> {
  await Promise.all([persistSession(true), persistSettings(true)]);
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
    // Pengguna versi Nozel: pindah sekali ke tata letak Studio (seperti VS Code) bila desain belum disetel eksplisit.
    if (raw.design === undefined) s.design = "studio";
  }
  s.claudeConsent = s.claudeConsent === true;
  // Migrasi v4 -> v5: hentikan auto-dump file terbuka ke chat (default baru opt-in: false).
  if (migrate && raw && !("extAutoCheckUpdates" in raw) && !("extOfflineMode" in raw)) {
    s.claudeIncludeFile = false;
  }
  s.claudeIncludeFile = s.claudeIncludeFile === true;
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
  s.inlayHints = s.inlayHints !== false;
  s.occurrencesHighlight = s.occurrencesHighlight !== false;
  s.showWhitespace = s.showWhitespace === true;
  s.semanticHighlighting = s.semanticHighlighting !== false;
  s.codeLens = s.codeLens !== false;
  s.wordWrap = s.wordWrap === true;
  s.minimap = s.minimap !== false;
  s.multiCursorModifier = s.multiCursorModifier === "ctrlCmd" ? "ctrlCmd" : "alt";
  s.linkedEditing = s.linkedEditing !== false;
  s.quickFixLightbulb = s.quickFixLightbulb !== false;
  s.screenReaderMode = s.screenReaderMode === true;
  s.rulers = Array.isArray(s.rulers)
    ? [...new Set(s.rulers.map((n) => Math.round(Number(n))).filter((n) => Number.isFinite(n) && n >= 20 && n <= 240))].sort((a, b) => a - b).slice(0, 8)
    : [];
  s.userSnippets = Array.isArray(s.userSnippets)
    ? s.userSnippets
        .filter(
          (x): x is NonNullable<Settings["userSnippets"]>[number] =>
            !!x &&
            typeof x === "object" &&
            typeof x.id === "string" &&
            typeof x.lang === "string" &&
            typeof x.prefix === "string" &&
            x.prefix.trim().length > 0 &&
            typeof x.body === "string"
        )
        .slice(0, 200)
        .map((x) => ({
          id: x.id,
          lang: x.lang.trim().toLowerCase() || "*",
          prefix: x.prefix.trim(),
          body: x.body,
          ...(typeof x.description === "string" && x.description.trim() ? { description: x.description.trim() } : {}),
        }))
    : [];
  if (!["auto", "id", "en"].includes(s.language)) s.language = "auto";
  if ((s.agent as string) === "gemini") s.agent = "antigravity";
  if (!["claude", "codex", "antigravity", "acp", "byok"].includes(s.agent)) s.agent = "claude";
  const prefs: Settings["agentPrefs"] = {};
  if (s.agentPrefs && typeof s.agentPrefs === "object" && !Array.isArray(s.agentPrefs)) {
    for (const [k, v] of Object.entries(s.agentPrefs)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const entry: { model?: string; effort?: string; mode?: string } = {};
        if (typeof v.model === "string") entry.model = v.model;
        if (typeof v.effort === "string") entry.effort = v.effort;
        if (typeof v.mode === "string") entry.mode = v.mode;
        prefs[k] = entry;
      }
    }
  }
  s.agentPrefs = prefs;
  const validCaps = new Set(["filesystem", "network", "terminal", "env"] as const);
  const extCaps: NonNullable<Settings["extCapabilities"]> = {};
  if (s.extCapabilities && typeof s.extCapabilities === "object" && !Array.isArray(s.extCapabilities)) {
    for (const [k, v] of Object.entries(s.extCapabilities)) {
      if (Array.isArray(v)) {
        extCaps[k] = v.filter((x): x is "filesystem" | "network" | "terminal" | "env" => typeof x === "string" && validCaps.has(x as never));
      }
    }
  }
  s.extCapabilities = extCaps;
  s.extOfflineMode = s.extOfflineMode === true;
  s.extAutoCheckUpdates = s.extAutoCheckUpdates === true;
  const allowlist: Record<string, string[]> = {};
  if (s.extNetworkAllowlist && typeof s.extNetworkAllowlist === "object" && !Array.isArray(s.extNetworkAllowlist)) {
    for (const [k, v] of Object.entries(s.extNetworkAllowlist)) {
      if (Array.isArray(v)) {
        const cleaned = v
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.trim().toLowerCase())
          .filter((x) => x.length > 0 && x.length <= 253)
          .slice(0, 100);
        if (cleaned.length) allowlist[k.toLowerCase()] = [...new Set(cleaned)];
      }
    }
  }
  s.extNetworkAllowlist = allowlist;
  if (Array.isArray(s.extRegistries)) {
    s.extRegistries = s.extRegistries
      .filter(
        (r): r is NonNullable<Settings["extRegistries"]>[number] =>
          !!r &&
          typeof r === "object" &&
          typeof r.id === "string" &&
          r.id.trim().length > 0 &&
          typeof r.name === "string" &&
          typeof r.apiBaseUrl === "string" &&
          /^https?:\/\//i.test(r.apiBaseUrl.trim())
      )
      .slice(0, 32)
      .map((r) => ({
        id: r.id.trim(),
        name: r.name.trim() || r.id.trim(),
        kind: r.kind === "openvsx-selfhosted" ? "openvsx-selfhosted" : "openvsx",
        apiBaseUrl: r.apiBaseUrl.trim().replace(/\/+$/, ""),
        enabled: r.enabled !== false,
        priority: Number.isFinite(Number(r.priority)) ? Math.max(1, Math.min(1000, Number(r.priority))) : 100,
        trustLevel: r.trustLevel === "private-verified" ? "private-verified" : "public",
        requireSha256: r.requireSha256 !== false,
        ...(typeof r.authSecretKey === "string" && r.authSecretKey.trim() ? { authSecretKey: r.authSecretKey.trim() } : {}),
        ...(typeof r.federateUpstream === "boolean" ? { federateUpstream: r.federateUpstream } : {}),
      }));
  } else {
    delete s.extRegistries;
  }
  if (Array.isArray(s.mcpRegistries)) {
    s.mcpRegistries = s.mcpRegistries
      .filter(
        (r): r is NonNullable<Settings["mcpRegistries"]>[number] =>
          !!r &&
          typeof r === "object" &&
          typeof r.id === "string" &&
          r.id.trim().length > 0 &&
          typeof r.name === "string" &&
          typeof r.baseUrl === "string" &&
          /^https?:\/\//i.test(r.baseUrl.trim())
      )
      .slice(0, 32)
      .map((r) => ({
        id: r.id.trim(),
        name: r.name.trim() || r.id.trim(),
        baseUrl: r.baseUrl.trim().replace(/\/+$/, ""),
        enabled: r.enabled !== false,
      }));
  } else {
    delete s.mcpRegistries;
  }
  const memAuto: NonNullable<Settings["memoryAutoInject"]> = {};
  if (s.memoryAutoInject && typeof s.memoryAutoInject === "object" && !Array.isArray(s.memoryAutoInject)) {
    for (const [k, v] of Object.entries(s.memoryAutoInject)) {
      if (typeof v === "boolean") memAuto[k] = v;
    }
  }
  s.memoryAutoInject = memAuto;
  if (typeof s.acpCommand !== "string") s.acpCommand = "";
  const kb: Record<string, string> = {};
  if (s.keybindings && typeof s.keybindings === "object" && !Array.isArray(s.keybindings)) for (const [k, v] of Object.entries(s.keybindings)) if (typeof v === "string" && /^[\w:.-]{1,64}$/.test(k) && v.length < 40) kb[k] = v;
  s.keybindings = kb;
  if (s.claudeInlineModel !== "default") s.claudeInlineModel = "fast";
  return s;
}

let restoreDone: Promise<void> = Promise.resolve();
export const whenRestored = () => restoreDone;

/** Dipanggil sekali saat aplikasi mulai. */
export function restoreAll(): Promise<void> {
  restoreDone = (async () => {
    try {
      const [settingsRaw, sessionRaw, recentsRaw] = await Promise.all([
        api.storeLoad("settings").catch(() => null),
        api.storeLoad("session").catch(() => null),
        api.storeLoad("recents").catch(() => null),
      ]);
      const settings = sanitizeSettings(parse<Partial<Settings>>(settingsRaw), true);
      const parsedSession = parse<unknown>(sessionRaw);
      const session = parsedSession && typeof parsedSession === "object" && !Array.isArray(parsedSession) ? (parsedSession as SessionFile) : null;
      const parsedRecents = parse<unknown>(recentsRaw);
      const recents = Array.isArray(parsedRecents) ? parsedRecents.filter((r): r is string => typeof r === "string") : [];
      const layouts = { ...DEFAULT_LAYOUTS };
      const validPanelTabs = new Set(["terminal", "problems", "output", "ports", "todo", "history", "debug", "db"]);
      const validRightViews = new Set(["claude", "git", "extviews"]);
      if (session?.layouts && typeof session.layouts === "object" && !Array.isArray(session.layouts)) {
        for (const k of Object.keys(DEFAULT_LAYOUTS) as (keyof typeof DEFAULT_LAYOUTS)[]) {
          const lay = session.layouts[k] as Partial<Layout> | undefined;
          const def = DEFAULT_LAYOUTS[k];
          if (lay && typeof lay === "object" && !Array.isArray(lay)) {
            layouts[k] = {
              sidebar: typeof lay.sidebar === "boolean" ? lay.sidebar : def.sidebar,
              sidebarW: typeof lay.sidebarW === "number" && Number.isFinite(lay.sidebarW) ? Math.min(600, Math.max(140, lay.sidebarW)) : def.sidebarW,
              sideView: typeof lay.sideView === "string" && lay.sideView ? (lay.sideView as Layout["sideView"]) : def.sideView,
              panel: typeof lay.panel === "boolean" ? lay.panel : def.panel,
              panelH: typeof lay.panelH === "number" && Number.isFinite(lay.panelH) ? Math.min(800, Math.max(80, lay.panelH)) : def.panelH,
              panelTab: typeof lay.panelTab === "string" && validPanelTabs.has(lay.panelTab) ? (lay.panelTab as Layout["panelTab"]) : def.panelTab,
              right: typeof lay.right === "boolean" ? lay.right : def.right,
              rightW: typeof lay.rightW === "number" && Number.isFinite(lay.rightW) ? Math.min(700, Math.max(200, lay.rightW)) : def.rightW,
              rightView: typeof lay.rightView === "string" && validRightViews.has(lay.rightView) ? (lay.rightView as Layout["rightView"]) : def.rightView,
              ...(lay.extContainer === null || typeof lay.extContainer === "string" ? { extContainer: lay.extContainer } : {}),
            };
          }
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

      if (typeof session?.root === "string" && session.root && !bridge?.noRestore) {
        try {
          // session.json bisa rusak/diedit tangan: tab yang bukan string dibuang supaya pemulihan tidak berhenti di tengah.
          const normTab = (t: string) => (t.startsWith("nozel:") ? `alexel:${t.slice("nozel:".length)}` : t);
          const groups: Group[] = (Array.isArray(session.groups) ? session.groups : []).map((g) => ({
            tabs: Array.isArray(g?.tabs) ? g.tabs.filter((t): t is string => typeof t === "string").map(normTab) : [],
            active: typeof g?.active === "string" ? normTab(g.active) : null,
          }));
          await A.openProject(session.root, { restoreTabs: { groups, focused: Number.isInteger(session.focused) ? session.focused : 0, pinned: Array.isArray(session.pinned) ? session.pinned.filter((x): x is string => typeof x === "string").map(normTab) : [] }, extraRoots: Array.isArray(session.extraRoots) ? session.extraRoots.filter((x): x is string => typeof x === "string") : [], workspaceFile: typeof session.workspaceFile === "string" ? session.workspaceFile : null });
        } catch {
          /* folder sudah tidak ada */
        }
      }
    } catch (e) {
      console.warn("restoreAll failed", e);
    } finally {
      restoring = false;
      setState({ ready: true });
    }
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
  const raw = parse<unknown>((await api.readText(path).catch(() => null))?.content ?? null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    toast(tl("settings.json bukan JSON yang valid; pengaturan tidak diubah."), "error");
    return;
  }
  const obj = raw as Partial<Settings>;
  const next = sanitizeSettings({ ...obj, claudeConsent: obj.claudeConsent ?? getState().settings.claudeConsent, language: obj.language ?? getState().settings.language });
  A.updateSettings(next);
  toast(tl("Pengaturan dari settings.json diterapkan."), "success");
}
