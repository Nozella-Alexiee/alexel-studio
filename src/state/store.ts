// State global aplikasi (zustand). Isi dokumen TIDAK disimpan di sini —
// itu ada di editor/documents.ts sebagai EditorState CodeMirror — supaya
// mengetik tidak memicu render ulang seluruh aplikasi.

import type { PenguinMood } from "../components/PenguinMascot";
import { create } from "zustand";
import type { DesignId } from "../design/designs";
import type { AgentId } from "../agents/registry";
import type { ExtRegistryConfig } from "../extensions/market";
import type { AgentStatus, ClaudeInfo, ClaudeModel, ClaudePermMode, FileEntry, GitStatus, PowerStatus, RunTarget, TodoItem } from "../lib/types";
import { tl } from "../i18n";

let chatSeq = 0;
/** Kunci proses percakapan baru (huruf, angka, "-"), unik lintas jendela. */
export const newChatKey = () => {
  const winId = (globalThis as unknown as { alexel?: { windowId?: number } }).alexel?.windowId ?? 0;
  const rand = Math.random().toString(36).slice(2, 6);
  return `c-w${winId}-${Date.now().toString(36)}-${++chatSeq}-${rand}`;
};

export type PanelId = "terminal" | "problems" | "output" | "ports" | "todo" | "history" | "debug" | "db";
export type SideView = "files" | "search" | "git" | "todo" | "ext" | "outline" | "run" | "exviews" | "tests" | "db" | "api" | "docker" | "remote" | `ext:${string}`;
export type RightView = "claude" | "git" | "extviews";
export type PreviewMode = "code" | "split" | "preview";
export type EcosystemTabId = "extensions" | "mcp" | "skills" | "plugins";
export type EcosystemAction = "install-vsix" | "manage-registries" | "mcp-live-registry" | null;

export interface McpRegistrySetting {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
}

export interface UserSnippet {
  id: string;
  lang: string;
  prefix: string;
  body: string;
  description?: string;
}

export interface Settings {
  design: DesignId;
  accent: string | null;
  fontSize: number;
  tabSize: number;
  /** Rapikan dengan Prettier setiap menyimpan (JS/TS/JSON/CSS/HTML/Markdown/YAML). */
  formatOnSave: boolean;
  wordWrap: boolean;
  minimap: boolean;
  powerMode: "auto" | "on" | "off";
  gitBot: "off" | "commit" | "push";
  /** Tampilkan isi lengkap yang akan dikirim sebelum setiap pesan. */
  claudeConfirm: boolean;
  /** Batas baris hasil query database yang ditampilkan. */
  dbRowLimit: number;
  /** Batas waktu request HTTP (detik). */
  httpTimeout: number;
  /** Pengguna sudah menyetujui (sekali) bahwa pesan & konteks dikirim lewat Claude Code. */
  claudeConsent: boolean;
  claudeIncludeFile: boolean;
  /** Perubahan agen pada berkas yang terbuka ditinjau di editor (terima/tolak per bagian). */
  agentReview: boolean;
  /** Mode izin: tanya dulu, terima edit otomatis, atau hanya merencanakan. */
  claudeMode: ClaudePermMode;
  /** "default" = model bawaan akun, atau alias seperti "opus" / "sonnet". */
  claudeModel: string;
  /** "auto" = bawaan model, atau "low" … "max". */
  claudeEffort: string;
  /** Ultracode (saklar sesi Claude di bawah Effort); hanya berlaku bila CLI melaporkan tersedia. */
  claudeUltracode: boolean;
  /** Mode cepat Claude (butuh dukungan akun/model; lihat claudeFast di state). */
  claudeFast: boolean;
  /** Thinking Claude; false = dimatikan. */
  claudeThinking: boolean;
  /** Izinkan mode berbahaya (Bypass permissions) di pemilih mode. Default mati. */
  allowDangerousModes: boolean;
  /** Agen AI yang dipakai di panel (Claude Code, Codex, Gemini, atau agen ACP). */
  agent: AgentId;
  /** Pilihan model / effort / mode per agen selain Claude (Claude memakai claudeModel dsb.). */
  agentPrefs: Record<string, { model?: string; effort?: string; mode?: string }>;
  /** Perintah untuk "Agen ACP" kustom, mis. "my-agent --acp". */
  acpCommand: string;
  /** Peta izin kapabilitas per ekstensi (filesystem, network, terminal, env). */
  extCapabilities?: Record<string, ("filesystem" | "network" | "terminal" | "env")[]>;
  /** Daftar registry ekstensi (Open VSX publik + self-hosted). */
  extRegistries?: ExtRegistryConfig[];
  /** Daftar domain jaringan yang diizinkan per ekstensi (kunci = extId lowercase). */
  extNetworkAllowlist?: Record<string, string[]>;
  /** Mode offline: cegah permintaan jaringan otomatis pada katalog ekstensi & MCP. */
  extOfflineMode?: boolean;
  /** Periksa pembaruan ekstensi secara otomatis (bawaan: false — manual on-demand). */
  extAutoCheckUpdates?: boolean;
  /** Daftar MCP Registry (Official MCP Registry + self-hosted). */
  mcpRegistries?: McpRegistrySetting[];
  /** Toggle auto-inject Project Memory per workspace root (bawaan: aktif bila workspace dipercaya). */
  memoryAutoInject?: Record<string, boolean>;
  /** Shortcut buatan pengguna: id perintah → kombinasi ("" = dilepas). */
  keybindings: Record<string, string>;
  /** Tampilkan RAM & CPU aplikasi di status bar. */
  showResources: boolean;
  /** Cek versi baru di GitHub sekali sehari. */
  updateCheck: boolean;
  /** Bahasa antarmuka ("auto" = ikuti sistem). */
  language: "auto" | "id" | "en";
  /** Model untuk ⌘K inline: "fast" (Sonnet, effort rendah) atau model bawaan Claude Code. */
  claudeInlineModel: "fast" | "default";
  terminalFontSize: number;
  /** off, setelah jeda mengetik, atau saat pindah tab / jendela kehilangan fokus. */
  autoSave: "off" | "delay" | "focus";
  confirmDelete: boolean;
  /** Tema warna dari ekstensi Open VSX, diterapkan di atas desain aktif. */
  extTheme: { ext: string; path: string; label: string; uiTheme: string } | null;
  /** Tema ikon berkas dari ekstensi Open VSX (mis. Material Icon Theme). */
  iconTheme: { ext: string; path: string; label: string } | null;
  /** Ekstensi yang dimatikan (tetap terpasang, kontribusinya tidak dipakai). */
  disabledExts: string[];
  /** Ekstensi bersertifikat "percaya" untuk menjalankan kodenya di extension host. */
  trustedExts: string[];
  /** Hubungkan agen Claude Code & CLI di terminal ke editor (seleksi, diagnostik, diff). */
  ideIntegration: boolean;
  /** Pengaturan ekstensi (kunci datar "ekstensi.kunci"), dipakai vscode.workspace.getConfiguration. */
  extSettings: Record<string, unknown>;
  /** Tampilkan penulis & commit terakhir di akhir baris kursor (git blame). */
  gitBlame: boolean;
  /** Folder yang dipercaya (Workspace Trust); sub-folder ikut dipercaya. */
  trustedFolders: string[];
  /** Garis bantu indentasi di editor. */
  indentGuides: boolean;
  /** Warnai pasangan kurung per kedalaman. */
  bracketColors: boolean;
  /** Kotak warna + pemilih warna di depan literal warna. */
  colorSwatches: boolean;
  /** Singkatan Emmet + Tab di HTML/CSS/JSX. */
  emmet: boolean;
  /** Baris pembuka blok tetap terlihat di atas saat menggulir. */
  stickyScroll: boolean;
  /** AI Ghost-Text Tab Autocomplete di editor. */
  ghostComplete: boolean;
  /** Tampilkan inlay hints (tipe & nama parameter) dari server bahasa. */
  inlayHints: boolean;
  /** Sorot semua kemunculan simbol di posisi kursor. */
  occurrencesHighlight: boolean;
  /** Tampilkan spasi dan tab sebagai karakter samar di editor. */
  showWhitespace: boolean;
  /** Warna token semantik dari server bahasa (semantic highlighting). */
  semanticHighlighting: boolean;
  /** CodeLens dari server bahasa (tautan aksi di atas simbol). */
  codeLens: boolean;
  /** Modifier klik untuk multi-cursor ("alt" atau "ctrlCmd"); klik-definisi memakai kebalikannya. */
  multiCursorModifier: "alt" | "ctrlCmd";
  /** Ubah tag pembuka/penutup HTML/JSX/XML/Vue secara sinkron. */
  linkedEditing: boolean;
  /** Tampilkan ikon lampu Aksi Cepat di baris kursor saat ada diagnostik/code action. */
  quickFixLightbulb: boolean;
  /** Mode pembaca layar (aria-live mengumumkan baris, diagnostik, seleksi, lipatan). */
  screenReaderMode: boolean;
  /** Garis kolom vertikal (mis. [80, 120]). */
  rulers: number[];
  /** Snippet kustom pengguna lintas bahasa. */
  userSnippets: UserSnippet[];
}

export const DEFAULT_SETTINGS: Settings = {
  design: "studio",
  accent: null,
  fontSize: 13,
  tabSize: 2,
  formatOnSave: false,
  wordWrap: false,
  minimap: true,
  powerMode: "auto",
  gitBot: "off",
  claudeConfirm: false,
  dbRowLimit: 1000,
  httpTimeout: 60,
  claudeConsent: false,
  claudeIncludeFile: false,
  agentReview: true,
  claudeMode: "default",
  claudeModel: "default",
  claudeEffort: "auto",
  claudeUltracode: false,
  claudeFast: false,
  claudeThinking: true,
  allowDangerousModes: false,
  agent: "claude",
  agentPrefs: {},
  acpCommand: "",
  memoryAutoInject: {},
  extCapabilities: {},
  extNetworkAllowlist: {},
  extOfflineMode: false,
  extAutoCheckUpdates: false,
  keybindings: {},
  showResources: false,
  updateCheck: true,
  language: "auto",
  claudeInlineModel: "fast",
  terminalFontSize: 12,
  autoSave: "off",
  confirmDelete: true,
  extTheme: null,
  iconTheme: null,
  disabledExts: [],
  trustedExts: [],
  ideIntegration: true,
  extSettings: {},
  gitBlame: false,
  trustedFolders: [],
  indentGuides: true,
  bracketColors: true,
  colorSwatches: true,
  emmet: true,
  stickyScroll: true,
  ghostComplete: true,
  inlayHints: true,
  occurrencesHighlight: true,
  showWhitespace: false,
  semanticHighlighting: true,
  codeLens: true,
  multiCursorModifier: "alt",
  linkedEditing: true,
  quickFixLightbulb: true,
  screenReaderMode: false,
  rulers: [],
  userSnippets: [],
};

export interface Layout {
  sidebar: boolean;
  sidebarW: number;
  sideView: SideView;
  panel: boolean;
  panelH: number;
  panelTab: PanelId;
  right: boolean;
  rightW: number;
  rightView: RightView;
  /** Wadah tampilan ekstensi yang dipilih di panel kanan (mis. Claude Code atau Codex). */
  extContainer?: string | null;
}

export const DEFAULT_LAYOUTS: Record<DesignId, Layout> = {
  studio: { sidebar: true, sidebarW: 260, sideView: "files", panel: false, panelH: 240, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  "studio-light": { sidebar: true, sidebarW: 260, sideView: "files", panel: false, panelH: 240, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  aurora: { sidebar: true, sidebarW: 248, sideView: "files", panel: false, panelH: 220, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  zen: { sidebar: true, sidebarW: 232, sideView: "files", panel: false, panelH: 180, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  control: { sidebar: true, sidebarW: 252, sideView: "files", panel: false, panelH: 220, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  antartika: { sidebar: true, sidebarW: 236, sideView: "files", panel: false, panelH: 220, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  tuxedo: { sidebar: true, sidebarW: 224, sideView: "files", panel: false, panelH: 220, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
  kawanan: { sidebar: true, sidebarW: 240, sideView: "files", panel: false, panelH: 190, panelTab: "terminal", right: false, rightW: 368, rightView: "claude" },
};

export type TabKind = "text" | "image" | "pdf" | "binary" | "settings" | "dashboard" | "welcome" | "extension" | "webview" | "db" | "http" | "env" | "browser" | "arena" | "review";
/** Tab yang mewakili berkas di disk (bukan halaman khusus). */
export const isFileTab = (k: TabKind) => k === "text" || k === "image" || k === "pdf" || k === "binary";

export interface Tab {
  /** Path absolut, atau id khusus "alexel:settings". */
  id: string;
  name: string;
  kind: TabKind;
  dirty: boolean;
  lang: string;
  preview: PreviewMode;
  /** Berkas berubah di disk saat ada editan yang belum disimpan. */
  conflict?: boolean;
  /** Berkas dihapus dari luar. */
  missing?: boolean;
  /** Tab disematkan: selalu di kiri, tidak ikut "tutup tab lain/semua tab". */
  pinned?: boolean;
}

export interface Group {
  tabs: string[];
  active: string | null;
}

export interface Problem {
  line: number;
  col: number;
  message: string;
  severity: "error" | "warning" | "info";
  source?: string;
}

export interface TermSession {
  key: string;
  ptyId: number | null;
  title: string;
  kind: "shell" | "run" | "claude";
  cwd: string;
  command?: string;
  status: "starting" | "running" | "exited";
  exitCode?: number | null;
  elapsedMs?: number;
  startedAt: number;
}

export interface ChatTool {
  /** id tool_use dari Claude. */
  useId?: string;
  name: string;
  input: Record<string, unknown>;
  status: "running" | "ok" | "error" | "denied";
  result?: string;
}

export interface ChatPermission {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  suggestions?: unknown[];
  state: "pending" | "allowed" | "always" | "denied" | "expired";
  reason?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "error" | "permission" | "todo" | "info" | "changes";
  text: string;
  /** Ringkasan konteks yang ikut dikirim (untuk transparansi). */
  context?: string;
  time: number;
  meta?: string;
  tool?: ChatTool;
  perm?: ChatPermission;
  /** Jumlah gambar yang dilampirkan pengguna. */
  images?: number;
  /** Pesan pengguna: giliran agen yang dimulainya (untuk checkpoint/pulihkan). */
  turn?: { id: string; key: string };
  /** Kartu "berkas berubah" di akhir giliran. */
  changes?: { turnId: string; key: string; files: { path: string; created: boolean }[]; restored?: boolean };
}

export interface ChatUsage {
  /** Total biaya setara API (USD) sepanjang percakapan. */
  cost: number;
  /** Token konteks pada giliran terakhir. */
  context: number;
  window: number;
}

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
  action?: { label: string; run: () => void };
}

export interface DialogRequest {
  kind: "confirm" | "prompt" | "choice";
  title: string;
  message?: string;
  /** Teks panjang monospace (mis. payload ke Claude). */
  detail?: string;
  okLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  defaultValue?: string;
  placeholder?: string;
  password?: boolean;
  validate?: (v: string) => string | null;
  choices?: { id: string; label: string; danger?: boolean }[];
  resolve: (v: string | boolean | null) => void;
}

export interface CompareRequest {
  title: string;
  /** Nama berkas untuk menentukan bahasa (warna sintaks). */
  filename?: string;
  leftLabel: string;
  rightLabel: string;
  left: string;
  right: string;
  acceptLabel?: string;
  onAccept?: () => void;
}

export interface QuickPickRequest {
  items: { label: string; description?: string; detail?: string; picked?: boolean; separator?: boolean }[];
  canPickMany: boolean;
  placeHolder?: string;
  title?: string;
  /** Indeks item yang dipilih, atau null bila dibatalkan. */
  resolve: (picked: number[] | null) => void;
}

export interface IdeDiffRequest {
  /** Nama tab dari agen (dipakai close_tab). */
  tab: string;
  /** id permintaan di server IDE (untuk pembatalan dari CLI). */
  reqId?: number;
  path: string;
  /** Path berkas lama bila berbeda dari yang akan ditulis. */
  oldPath?: string;
  /** Berkas yang akan ditulis berada di luar folder project. */
  outside?: boolean;
  oldText: string;
  newText: string;
  resolve: (accepted: boolean | "closed") => void;
}

export interface PaletteState {
  open: boolean;
  /** "" = berkas, ">" = perintah, ":" = baris, "@" = simbol */
  initial: string;
}

interface State {
  ready: boolean;
  settings: Settings;
  layouts: Record<DesignId, Layout>;
  /** Ephemeral responsive panel override on narrow viewports (<960px); never persisted. */
  narrowPanel: "side" | "right" | "none" | null;
  demoRibbonDismissed: boolean;

  root: string | null;
  recents: string[];
  /** Folder workspace tambahan (multi-root) setelah `root`. */
  extraRoots: string[];
  /** Mode terbatas: folder belum dipercaya (ekstensi berkode & task folder tidak dijalankan). */
  restricted: boolean;
  /** Berkas .code-workspace yang sedang dibuka (null = satu folder biasa). */
  workspaceFile: string | null;
  dirs: Record<string, FileEntry[]>;
  expanded: Record<string, true>;
  selectedTreePath: string | null;
  git: GitStatus | null;
  /** path absolut → kode status git (untuk dekorasi tree/tab) */
  gitMarks: Record<string, string>;
  /** folder yang berisi berkas berubah */
  gitDirs: Record<string, true>;
  runTargets: RunTarget[];
  todos: TodoItem[] | null;
  claude: ClaudeInfo | null;
  power: PowerStatus | null;

  tabs: Record<string, Tab>;
  groups: Group[];
  focusedGroup: number;
  problems: Record<string, Problem[]>;

  terminals: TermSession[];
  activeTerminal: string | null;
  /** Terminal kedua yang tampil berdampingan (belah terminal); null = satu terminal. */
  terminalSplit: string | null;

  chat: ChatMessage[];
  /** Kunci proses percakapan yang sedang menjawab (null = diam). */
  chatRunning: string | null;
  /** session_id Claude Code (untuk resume & riwayat). */
  chatSession: string | null;
  /** Daftar riwayat percakapan sedang tampil di panel agen. */
  chatHistoryOpen: boolean;
  /** Berkas yang disalin checkpoint per giliran (turnId → berkas). */
  chatTouched: Record<string, { path: string; created: boolean }[]>;
  /** Kunci proses CLI percakapan aktif; diganti saat percakapan baru. */
  chatKey: string;
  chatUsage: ChatUsage | null;
  /** Model yang dilaporkan CLI (initialize) dan model yang sedang dipakai. */
  claudeModels: ClaudeModel[];
  /** CLI melaporkan Ultracode tersedia (get_settings → applied.ultracodeAvailable). */
  claudeUltracodeAvailable: boolean;
  /** Dari pesan init CLI: fast_mode_state & alasan bila tidak bisa dipakai (undefined = bisa). */
  claudeFastInfo: { state: string; reason?: string } | null;
  claudeActiveModel: string | null;
  claudeCommands: { name: string; description: string }[];
  /** Status tiap agen AI (terpasang, login). */
  agentStatus: Record<string, AgentStatus>;
  /** Mode yang ditawarkan agen ACP sendiri (bila ada). */
  agentModes: { id: string; label: string; hint: string }[];

  palette: PaletteState;
  quickPick: QuickPickRequest | null;
  ideDiff: IdeDiffRequest | null;
  toasts: Toast[];
  dialog: DialogRequest | null;
  snapshotOpen: boolean;
  securityCenterOpen: boolean;
  liveShareOpen: boolean;
  ecosystemTab: EcosystemTabId;
  ecosystemAction: EcosystemAction;
  historyFor: string | null;
  compare: CompareRequest | null;
  penguinFlash: { mood: PenguinMood; until: number } | null;
  /** Claude inline (⌘K) sedang menulis perubahan. */
  inlineClaudeBusy: boolean;
  penguinTip: number;
  prReview: { number: number; title: string; diffText: string; repo?: string } | null;
  callHierarchy: { symbol: string; filePath?: string | null; direction?: "incoming" | "outgoing" } | null;
}

export const useStore = create<State>(() => ({
  ready: false,
  settings: DEFAULT_SETTINGS,
  layouts: DEFAULT_LAYOUTS,

  root: null,
  recents: [],
  extraRoots: [],
  restricted: false,
  workspaceFile: null,
  dirs: {},
  expanded: {},
  selectedTreePath: null,
  git: null,
  gitMarks: {},
  gitDirs: {},
  runTargets: [],
  todos: null,
  claude: null,
  power: null,

  tabs: {},
  groups: [{ tabs: [], active: null }],
  focusedGroup: 0,
  problems: {},

  terminals: [],
  activeTerminal: null,
  terminalSplit: null,

  chat: [],
  chatRunning: null,
  chatSession: null,
  chatHistoryOpen: false,
  chatTouched: {},
  chatKey: newChatKey(),
  chatUsage: null,
  claudeModels: [],
  claudeUltracodeAvailable: false,
  claudeFastInfo: null,
  claudeActiveModel: null,
  claudeCommands: [],
  agentStatus: {},
  agentModes: [],

  palette: { open: false, initial: "" },
  quickPick: null,
  ideDiff: null,
  toasts: [],
  dialog: null,
  snapshotOpen: false,
  securityCenterOpen: false,
  liveShareOpen: false,
  ecosystemTab: "extensions",
  ecosystemAction: null,
  historyFor: null,
  compare: null,
  penguinFlash: null,
  inlineClaudeBusy: false,
  penguinTip: 0,
  prReview: null,
  callHierarchy: null,
  narrowPanel: null,
  demoRibbonDismissed: false,
}));

export const getState = useStore.getState;
export const setState = useStore.setState;

export const useLayout = () => useStore((s) => s.layouts[s.settings.design]);

let layoutPersistHook: (() => void) | null = null;
export function setLayoutPersistHook(fn: () => void) {
  layoutPersistHook = fn;
}

export function setLayout(patch: Partial<Layout>) {
  setState((s) => ({ layouts: { ...s.layouts, [s.settings.design]: { ...s.layouts[s.settings.design], ...patch } } }));
  // Lebar sidebar/panel yang digeser disimpan per desain (persistSession ditunda sendiri).
  layoutPersistHook?.();
}

export function currentLayout(): Layout {
  const s = getState();
  return s.layouts[s.settings.design];
}

export function activeTabId(s: State = getState()): string | null {
  return s.groups[s.focusedGroup]?.active ?? s.groups[0]?.active ?? null;
}

export function activeTab(s: State = getState()): Tab | null {
  const id = activeTabId(s);
  return id ? s.tabs[id] ?? null : null;
}

export const useActiveTab = () => useStore((s) => activeTab(s));

/** Mode hemat daya aktif? (manual, atau otomatis saat pakai baterai / Low Power Mode) */
export function isSaver(s: State = getState()): boolean {
  if (s.settings.powerMode === "on") return true;
  if (s.settings.powerMode === "off") return false;
  return !!(s.power?.on_battery || s.power?.low_power_mode);
}
export const useSaver = () => useStore((s) => isSaver(s));

let toastId = 1;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** Ringkas pesan toast: potong stack trace mentah (tetap tercatat penuh di Output) & rapikan spasi. */
function formatToastText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Buang baris stack trace (`\n    at ...` atau inline ` at fn (/path:line:col)`).
  let cleaned = trimmed.replace(/\r?\n\s+at\s+[\s\S]*$/, "");
  cleaned = cleaned.replace(/\s+at\s+(?:[^\s()]+\s+\([^)]+:\d+:\d+\)|[^\s()]+:\d+:\d+)[\s\S]*$/, "");
  cleaned = cleaned.replace(/\s*\r?\n\s*/g, " — ").trim();
  if (!cleaned) cleaned = trimmed.split(/\r?\n/)[0].trim();
  if (cleaned.length > 240) cleaned = `${cleaned.slice(0, 239).trimEnd()}…`;
  return cleaned;
}

export function toast(text: string, kind: Toast["kind"] = "info", action?: Toast["action"]) {
  if (kind === "error") void import("../app/output").then((m) => m.logOutput("Alexel Studio", text));
  const display = formatToastText(text);
  const id = toastId++;
  setState((s) => {
    const existing = s.toasts.find((t) => t.kind === kind && t.text === display);
    if (existing) {
      const prevTimer = toastTimers.get(existing.id);
      if (prevTimer) {
        clearTimeout(prevTimer);
        toastTimers.delete(existing.id);
      }
    }
    const rest = s.toasts.filter((t) => !(t.kind === kind && t.text === display));
    return { toasts: [...rest.slice(-3), { id, kind, text: display, action }] };
  });
  const timer = setTimeout(() => {
    toastTimers.delete(id);
    setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  }, action ? 9000 : kind === "error" ? 7000 : 4000);
  toastTimers.set(id, timer);
}

/**
 * Galat dari aksi yang dipicu pengguna ditampilkan sebagai toast galat, bukan unhandled rejection.
 * `message` menerima pesan galat dan mengembalikan teks toast.
 */
export function toastOnError<T>(p: Promise<T>, message: (error: string) => string): Promise<T | undefined> {
  return p.catch((e: unknown) => {
    toast(message(e instanceof Error ? e.message : String(e)), "error");
    return undefined;
  });
}

/** Toast yang tetap tampil sampai fungsi yang dikembalikan dipanggil (untuk proses panjang). */
export function stickyToast(text: string): () => void {
  const id = toastId++;
  const display = formatToastText(text);
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind: "info", text: display }] }));
  return () => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

/** Dialog diantrekan: satu tampil sekali; dialog baru menunggu yang sedang terbuka (tidak lagi membatalkannya diam-diam). */
let askQueue: Promise<unknown> = Promise.resolve();
export function ask(req: Omit<DialogRequest, "resolve">): Promise<string | boolean | null> {
  const show = () => new Promise<string | boolean | null>((resolve) => setState({ dialog: { ...req, resolve } }));
  const p = askQueue.then(show, show);
  askQueue = p.catch(() => {});
  return p;
}

export async function confirmDialog(title: string, message: string, okLabel = tl("Lanjut"), danger = false): Promise<boolean> {
  return (await ask({ kind: "confirm", title, message, okLabel, danger })) === true;
}

export async function promptDialog(title: string, opts: { message?: string; defaultValue?: string; placeholder?: string; password?: boolean; okLabel?: string; validate?: (v: string) => string | null } = {}): Promise<string | null> {
  const r = await ask({ kind: "prompt", title, ...opts });
  return typeof r === "string" ? r : null;
}


// ---------- Masalah (diagnostik) dari banyak sumber: linter bawaan, server bahasa, ekstensi ----------

const problemSources = new Map<string, Map<string, Problem[]>>();
const problemListeners = new Set<(source: string, path: string, list: Problem[]) => void>();
/** Dengarkan perubahan masalah per sumber (mis. diteruskan ke extension host). */
export function onProblemsFrom(cb: (source: string, path: string, list: Problem[]) => void) {
  problemListeners.add(cb);
  return () => problemListeners.delete(cb);
}

/** Setel daftar masalah satu berkas dari satu sumber; `problems` adalah gabungan semua sumber. */
export function setProblemsFrom(source: string, path: string, list: Problem[]) {
  let m = problemSources.get(source);
  if (!m) problemSources.set(source, (m = new Map()));
  if (list.length) m.set(path, list);
  else m.delete(path);
  for (const l of problemListeners) l(source, path, list);
  const merged = [...problemSources.values()].flatMap((x) => x.get(path) ?? []);
  const prev = getState().problems[path];
  if (!prev?.length && !merged.length) return;
  setState((s) => {
    const next = { ...s.problems };
    if (merged.length) next[path] = merged;
    else delete next[path];
    return { problems: next };
  });
}

/** Buang semua masalah suatu berkas (dokumen ditutup). */
export function clearProblemsOf(path: string) {
  for (const m of problemSources.values()) m.delete(path);
  setState((s) => {
    if (!(path in s.problems)) return {};
    const next = { ...s.problems };
    delete next[path];
    return { problems: next };
  });
}

/** Buang semua masalah dari satu sumber tertentu (mis. saat terminal di-clear/rerun/tutup). */
export function clearProblemsFrom(source: string) {
  const m = problemSources.get(source);
  if (!m) return;
  const affected = [...m.keys()];
  problemSources.delete(source);
  if (!affected.length) return;
  for (const p of affected) for (const l of problemListeners) l(source, p, []);
  setState((s) => {
    const next = { ...s.problems };
    let changed = false;
    for (const p of affected) {
      const merged = [...problemSources.values()].flatMap((x) => x.get(p) ?? []);
      if (merged.length) {
        next[p] = merged;
        changed = true;
      } else if (p in next) {
        delete next[p];
        changed = true;
      }
    }
    return changed ? { problems: next } : {};
  });
}

/** Buang semua masalah dari sumber dengan awalan tertentu (mis. "terminal:"). */
export function clearProblemsByPrefix(prefix: string) {
  for (const source of [...problemSources.keys()]) {
    if (source.startsWith(prefix)) clearProblemsFrom(source);
  }
}

/** Apakah ada masalah dari sumber dengan awalan tertentu. */
export function hasProblemsWithPrefix(prefix: string): boolean {
  for (const [source, map] of problemSources) {
    if (source.startsWith(prefix) && map.size > 0) return true;
  }
  return false;
}

/** Kosongkan seluruh sumber masalah (saat ganti/tutup project). */
export function clearAllProblems() {
  for (const [source, map] of problemSources) {
    for (const p of map.keys()) for (const l of problemListeners) l(source, p, []);
  }
  problemSources.clear();
  setState((s) => (Object.keys(s.problems).length ? { problems: {} } : {}));
}
