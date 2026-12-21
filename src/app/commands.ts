// Registry perintah: satu sumber untuk command palette dan shortcut keyboard.

import { DESIGNS, designById } from "../design/designs";
import * as docs from "../editor/documents";
import { api, errMsg, isMac } from "../lib/ipc";
import { normalizeKeys, prettyKeys } from "../lib/keys";

export { normalizeKeys, prettyKeys };
import { getState, setState, activeTab, setLayout, toast } from "../state/store";
import * as A from "./actions";
import * as E from "./editorCommands";
import * as claudeMod from "../claude/claude";
import { fixAtCursor } from "../editor/fixWithAi";
import { openInline } from "../editor/inlineClaude";
import { isDebugging } from "../debug/state";
import { openAgentInteractive, openShell, runActiveFile, toggleTerminal } from "./run";
import { tl } from "../i18n";

export interface Command {
  id: string;
  label: string;
  group: string;
  /** Kata kunci alias opsional untuk pencarian lintas bahasa. */
  keywords?: string[];
  /** Kombinasi tombol, format "Mod+Shift+P". Mod = ⌘. */
  keys?: string;
  /** Boleh mengembalikan promise; galatnya ditangkap runCommandSafely. */
  run: () => unknown;
  when?: () => boolean;
  /** Alias shortcut: tidak tampil di palette. */
  hidden?: boolean;
  /** Shortcut yang ditangani editor sendiri (CodeMirror); hanya ditampilkan di menu & palette. */
  shownKeys?: string;
}

/** Shortcut yang ditampilkan untuk sebuah perintah (setelah penggantian pengguna). */
export const keysOf = (c: Command) => c.keys ?? c.shownKeys;

const hasTab = () => !!activeTab();
const hasText = () => activeTab()?.kind === "text";
const hasRoot = () => !!getState().root;

export function openPalette(initial = "") {
  setState({ palette: { open: true, initial } });
}

/** Open the Call Hierarchy tree in the Outline sidebar for the symbol under cursor (or given symbol). */
export function openCallHierarchyAtCursor(explicitSymbol?: string, explicitFilePath?: string | null) {
  const s = getState();
  const tab = activeTab(s);
  const filePath = explicitFilePath !== undefined ? explicitFilePath : tab?.kind === "text" ? tab.id : null;
  let sym = explicitSymbol?.trim() ?? "";

  if (!sym && tab?.kind === "text") {
    const view = docs.viewOf(s.focusedGroup);
    if (view) {
      const sel = view.state.selection.main;
      if (!sel.empty && sel.to - sel.from <= 100) {
        const picked = view.state.sliceDoc(sel.from, sel.to).trim();
        if (/^[A-Za-z_]\w*$/.test(picked)) sym = picked;
      }
      if (!sym) {
        const line = view.state.doc.lineAt(sel.head);
        const col = sel.head - line.from;
        const text = line.text;
        let start = col;
        let end = col;
        while (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1])) start--;
        while (end < text.length && /[A-Za-z0-9_]/.test(text[end])) end++;
        const word = text.slice(start, end);
        if (/^[A-Za-z_]\w*$/.test(word)) sym = word;
      }
    }
  }

  setState({
    callHierarchy: {
      symbol: sym,
      filePath,
      direction: s.callHierarchy?.direction ?? "incoming",
    },
    ...(typeof window !== "undefined" && window.innerWidth < 960 ? { narrowPanel: "side" as const } : {}),
  });
  setLayout({ sidebar: true, sideView: "outline" });
}

const dbgm = () => import("../debug/debug");
const debugging = () => isDebugging();

/** Buka panel Claude dan fokus ke kotak pesan (⌘⎋ / Ctrl+Esc, seperti ekstensi VS Code). */
function focusClaude() {
  const narrow = typeof window !== "undefined" && window.innerWidth < 960;
  if (narrow) {
    setLayout({ rightView: "claude" });
    setState({ narrowPanel: "right" });
  } else {
    setLayout({ right: true, rightView: "claude" });
  }
  requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("claude-input")?.focus()));
}

let mcpOpenTimer = 0;

/** Buka panel Agen AI langsung pada tampilan MCP Servers Manager. */
function openMcpManager() {
  const narrow = typeof window !== "undefined" && window.innerWidth < 960;
  if (narrow) {
    setLayout({ rightView: "claude" });
    setState({ narrowPanel: "right" });
  } else {
    setLayout({ right: true, rightView: "claude" });
  }
  if (mcpOpenTimer) {
    clearTimeout(mcpOpenTimer);
    mcpOpenTimer = 0;
  }
  const label = tl("MCP Servers");
  const deadline = Date.now() + 2000;
  const openInPanel = () => {
    mcpOpenTimer = 0;
    if (typeof document === "undefined") return;
    const activeSubhead = document.querySelector(".ag-subhead strong");
    if (activeSubhead?.textContent === label) return;
    const direct = document.querySelector<HTMLButtonElement>(`.claude-head button[aria-label="${CSS.escape(label)}"]`);
    if (direct) {
      direct.click();
      return;
    }
    const more = document.querySelector<HTMLButtonElement>(".claude-head .ag-head-more-btn");
    if (more) {
      if (more.getAttribute("aria-expanded") !== "true") more.click();
      requestAnimationFrame(() => {
        const items = document.querySelectorAll<HTMLButtonElement>('.ag-head-pop [role="menuitem"]');
        for (const it of items) {
          if (it.textContent?.includes(label)) {
            it.click();
            return;
          }
        }
      });
      return;
    }
    if (Date.now() < deadline) {
      mcpOpenTimer = window.setTimeout(openInPanel, 50);
    }
  };
  requestAnimationFrame(() => requestAnimationFrame(openInPanel));
}

export const COMMANDS: Command[] = [
  { id: "quickOpen", label: tl("Buka berkas…"), group: tl("Berkas"), keys: "Mod+P", run: () => openPalette("") },
  { id: "palette", label: tl("Palette perintah"), group: tl("Umum"), keys: "Mod+Shift+P", run: () => openPalette(">") },
  { id: "palette2", label: tl("Palette perintah"), group: tl("Umum"), keys: "F1", run: () => openPalette(">"), hidden: true },
  { id: "http.new", label: tl("API: request HTTP baru"), group: "API", run: () => import("../http/state").then((m) => m.openBuilder()) },
  { id: "http.curl", label: tl("API: impor dari cURL…"), group: "API", run: () => import("../http/ApiPanel").then((m) => m.importCurlToBuilder()) },
  { id: "http.fromCode", label: tl("API: buat request dari kode ini (AI)"), group: "API", run: () => import("../http/ai").then((m) => m.requestsFromCode()), when: () => activeTab()?.kind === "text" },
  { id: "http.focus", label: tl("API: tampilkan panel"), group: "API", run: () => A.toggleSidebar("api") },
  { id: "browser.open", label: tl("Browser: buka tab browser"), group: "Browser", run: () => import("../browser/state").then((m) => m.openBrowser("")) },
  { id: "browser.clear", label: tl("Browser: hapus cookie & cache tab browser"), group: "Browser", run: () => import("../lib/ipc").then((m) => m.api.browserClearData()) },
  { id: "remote.focus", label: tl("Remote SSH: tampilkan panel"), group: "Remote", run: () => A.toggleSidebar("remote") },
  { id: "docker.focus", label: tl("Docker: tampilkan panel"), group: "Docker", run: () => A.toggleSidebar("docker") },
  { id: "env.table", label: tl(".env: edit sebagai tabel"), group: ".env", run: () => import("../env/EnvTab").then((m) => m.openEnvTab(activeTab()!.id)), when: () => !!activeTab() && /(^|[\\/])\.env(\.[\w.-]+)?$/.test(activeTab()!.id) },
  { id: "db.focus", label: tl("Database: tampilkan panel"), group: "Database", run: () => A.toggleSidebar("db") },
  { id: "db.newConnection", label: tl("Database: koneksi baru…"), group: "Database", run: () => import("../db/state").then((m) => (A.toggleSidebar("db"), m.useDb.setState({ editing: {} }))) },
  { id: "db.results", label: tl("Database: hasil query"), group: "Database", run: () => A.togglePanel("db") },
  { id: "tour", label: tl("Tur singkat Alexel Studio"), group: tl("Bantuan"), run: () => import("../components/Tour").then((m) => m.startTour()) },
  { id: "reopenTab", label: tl("Buka lagi tab yang ditutup"), group: tl("Berkas"), keys: "Mod+Shift+T", run: () => void A.reopenClosedTab() },
  { id: "inlineClaude", label: tl("AI: ubah seleksi di tempat"), group: tl("Agen AI"), run: () => void openInlineClaude(), when: () => !!activeTab() && activeTab()!.kind === "text" },
  { id: "mcp.open", label: tl("MCP Servers"), group: "MCP", run: openMcpManager },
  {
    id: "mcp.liveRegistry",
    label: tl("MCP: Jelajahi Registry Live"),
    group: "MCP",
    run: () => {
      setState({ ecosystemTab: "mcp", ecosystemAction: "mcp-live-registry" });
      setLayout({ sidebar: true, sideView: "ext" });
    },
  },
  {
    id: "ecosystem.hub",
    label: tl("Ekosistem: Buka Hub"),
    group: tl("Ekosistem"),
    keywords: ["ekosistem", "ecosystem"],
    run: () => {
      setState({ ecosystemTab: "extensions" });
      setLayout({ sidebar: true, sideView: "ext" });
    },
  },
  {
    id: "ext.installVsix",
    label: tl("Ekstensi: Pasang dari .vsix…"),
    group: tl("Ekstensi"),
    run: () => {
      setState({ ecosystemTab: "extensions", ecosystemAction: "install-vsix" });
      setLayout({ sidebar: true, sideView: "ext" });
    },
  },
  {
    id: "ext.manageRegistries",
    label: tl("Ekstensi: Kelola Registry…"),
    group: tl("Ekstensi"),
    run: () => {
      setState({ ecosystemTab: "extensions", ecosystemAction: "manage-registries" });
      setLayout({ sidebar: true, sideView: "ext" });
    },
  },
  { id: "orchestrator.open", label: tl("Orchestrator v2: tugas agen paralel & test-gate"), group: tl("Agen AI"), run: () => import("../panels/AgentArena").then((m) => m.openOrchestratorView()) },
  { id: "gotoLine", label: tl("Pergi ke baris…"), group: "Editor", keys: "Ctrl+G", run: () => openPalette(":"), when: hasText },
  { id: "gotoSymbol", label: tl("Pergi ke simbol di berkas…"), group: "Editor", keys: "Mod+Shift+O", run: () => openPalette("@"), when: hasText },
  { id: "workspaceSymbol", label: tl("Pergi ke simbol di project…"), group: "Editor", keys: "Mod+T", run: () => openPalette("#"), when: hasRoot },
  {
    id: "callHierarchy",
    label: tl("Call Hierarchy: tampilkan pemanggil & dipanggil"),
    group: tl("Pergi"),
    keys: "Shift+Alt+H",
    run: () => openCallHierarchyAtCursor(),
    when: hasRoot,
  },
  {
    id: "typeHierarchy",
    label: tl("Type Hierarchy: tampilkan supertypes & subtypes"),
    group: tl("Pergi"),
    keywords: ["type hierarchy", "extends", "implements"],
    run: () => {
      const v = docs.viewOf(getState().focusedGroup);
      if (v) void import("../editor/typeHierarchy").then((m) => m.showTypeHierarchy(v));
    },
    when: hasText,
  },
  {
    id: "editor.expandSelection",
    label: tl("Perluas seleksi AST"),
    group: tl("Seleksi"),
    shownKeys: "Shift+Alt+Right",
    run: () => {
      const v = docs.viewOf(getState().focusedGroup);
      if (v) void import("../editor/smartSelection").then((m) => m.expandSelection(v));
    },
    when: hasText,
  },
  {
    id: "editor.shrinkSelection",
    label: tl("Perkecil seleksi AST"),
    group: tl("Seleksi"),
    shownKeys: "Shift+Alt+Left",
    run: () => {
      const v = docs.viewOf(getState().focusedGroup);
      if (v) void import("../editor/smartSelection").then((m) => m.shrinkSelection(v));
    },
    when: hasText,
  },
  {
    id: "editor.manageSnippets",
    label: tl("Kelola Snippet Pengguna"),
    group: "Editor",
    keywords: ["snippet", "snippets", "template"],
    run: () => import("../panels/SnippetManagerModal").then((m) => m.openSnippetManager()),
  },
  {
    id: "editor.toggleScreenReader",
    label: tl("Mode pembaca layar (toggle)"),
    group: "Editor",
    keywords: ["accessibility", "screen reader", "aria"],
    run: () => A.updateSettings({ screenReaderMode: !getState().settings.screenReaderMode }),
  },
  { id: "undo", label: tl("Urungkan"), group: "Edit", shownKeys: "Mod+Z", run: () => E.editAction("undo") },
  { id: "redo", label: tl("Ulangi"), group: "Edit", shownKeys: "Mod+Shift+Z", run: () => E.editAction("redo") },
  { id: "cut", label: tl("Potong"), group: "Edit", shownKeys: "Mod+X", run: () => E.editAction("cut"), hidden: true },
  { id: "copy", label: tl("Salin"), group: "Edit", shownKeys: "Mod+C", run: () => E.editAction("copy"), hidden: true },
  { id: "paste", label: tl("Tempel"), group: "Edit", shownKeys: "Mod+V", run: () => E.editAction("paste"), hidden: true },
  { id: "selectAll", label: tl("Pilih semua"), group: tl("Seleksi"), shownKeys: "Mod+A", run: () => E.editAction("selectAll") },
  { id: "find", label: tl("Cari di berkas"), group: "Edit", shownKeys: "Mod+F", run: E.find, when: hasText },
  { id: "replace", label: tl("Ganti di berkas"), group: "Edit", keys: "Mod+Alt+F", run: E.replace, when: hasText },
  { id: "comment", label: tl("Komentar / batal komentar baris"), group: "Edit", shownKeys: "Mod+/", run: E.comment, when: hasText },
  { id: "format", label: tl("Rapikan dokumen"), group: "Edit", shownKeys: "Shift+Alt+F", run: E.format, when: hasText },
  { id: "definition", label: tl("Pergi ke definisi"), group: tl("Pergi"), shownKeys: "F12", run: E.definition, when: hasText },
  { id: "peekDefinition", label: tl("Intip definisi"), group: tl("Pergi"), keywords: ["peek", "definition"], shownKeys: "Alt+F12", run: E.peekDefinition, when: hasText },
  { id: "references", label: tl("Cari semua referensi"), group: tl("Pergi"), shownKeys: "Shift+F12", run: E.references, when: hasText },
  { id: "rename", label: tl("Ganti nama simbol"), group: "Edit", shownKeys: "F2", run: E.rename, when: hasText },
  { id: "quickFix", label: tl("Aksi cepat / perbaikan"), group: "Edit", keywords: ["quick fix", "code action", "perbaiki"], keys: "Mod+.", run: E.quickFix, when: hasText },
  { id: "organizeImports", label: tl("Rapikan impor"), group: "Edit", keywords: ["organize imports", "import"], run: E.organizeImports, when: hasText },
  { id: "signatureHelp", label: tl("Tampilkan bantuan parameter"), group: "Edit", keywords: ["signature", "parameter"], shownKeys: "Mod+Shift+Space", run: E.signatureHelp, when: hasText },
  { id: "foldAll", label: tl("Lipat semua blok"), group: "Editor", run: E.foldAllCode, when: hasText },
  { id: "unfoldAll", label: tl("Buka semua lipatan"), group: "Editor", run: E.unfoldAllCode, when: hasText },
  { id: "toggleOccurrences", label: tl("Sorot kemunculan simbol"), group: "Editor", run: () => A.updateSettings({ occurrencesHighlight: getState().settings.occurrencesHighlight === false }) },
  { id: "toggleInlayHints", label: tl("Inlay hints"), group: "Editor", run: () => A.updateSettings({ inlayHints: getState().settings.inlayHints === false }) },
  { id: "toggleWhitespace", label: tl("Tampilkan spasi"), group: "Editor", run: () => A.updateSettings({ showWhitespace: !getState().settings.showWhitespace }) },
  { id: "toggleSemanticHighlighting", label: tl("Semantic highlighting"), group: "Editor", run: () => A.updateSettings({ semanticHighlighting: getState().settings.semanticHighlighting === false }) },
  { id: "toggleCodeLens", label: "CodeLens", group: "Editor", run: () => A.updateSettings({ codeLens: getState().settings.codeLens === false }) },
  { id: "copyLineDown", label: tl("Salin baris ke bawah"), group: tl("Seleksi"), shownKeys: "Shift+Alt+Down", run: E.lineDown, when: hasText },
  { id: "copyLineUp", label: tl("Salin baris ke atas"), group: tl("Seleksi"), shownKeys: "Shift+Alt+Up", run: E.lineUp, when: hasText },
  { id: "moveLineDown", label: tl("Pindahkan baris ke bawah"), group: tl("Seleksi"), shownKeys: "Alt+Down", run: E.moveDown, when: hasText },
  { id: "moveLineUp", label: tl("Pindahkan baris ke atas"), group: tl("Seleksi"), shownKeys: "Alt+Up", run: E.moveUp, when: hasText },
  { id: "cursorAbove", label: tl("Tambah kursor di atas"), group: tl("Seleksi"), shownKeys: "Mod+Alt+Up", run: E.cursorAbove, when: hasText },
  { id: "cursorBelow", label: tl("Tambah kursor di bawah"), group: tl("Seleksi"), shownKeys: "Mod+Alt+Down", run: E.cursorBelow, when: hasText },
  { id: "nextOccurrence", label: tl("Tambah kemunculan berikutnya ke seleksi"), group: tl("Seleksi"), shownKeys: "Mod+D", run: E.nextOccurrence, when: hasText },
  { id: "allOccurrences", label: tl("Pilih semua kemunculan"), group: tl("Seleksi"), shownKeys: "Mod+Shift+L", run: E.allOccurrences, when: hasText },
  { id: "expandSelection", label: tl("Perluas seleksi"), group: tl("Seleksi"), shownKeys: "Ctrl+Shift+Right", run: E.expandSelection, when: hasText },
  { id: "selectLine", label: tl("Pilih baris"), group: tl("Seleksi"), run: E.selectCurrentLine, when: hasText },
  { id: "openFolder", label: tl("Buka folder…"), group: tl("Berkas"), keys: "Mod+O", run: A.openProjectDialog },
  { id: "openFolderNewWindow", label: tl("Buka folder di jendela baru…"), group: tl("Berkas"), run: A.openFolderInNewWindow },
  { id: "newWindow", label: tl("Jendela baru"), group: tl("Berkas"), keys: "Mod+Shift+N", run: () => void api.windowNew() },
  { id: "openWorkspace", label: tl("Buka workspace (.code-workspace)…"), group: tl("Berkas"), run: () => void A.openWorkspaceFile() },
  { id: "addWorkspaceFolder", label: tl("Tambah folder ke workspace…"), group: tl("Berkas"), run: () => void A.addWorkspaceFolder(), when: () => !!getState().root },
  { id: "saveWorkspaceAs", label: tl("Simpan workspace sebagai…"), group: tl("Berkas"), run: () => void A.saveWorkspaceAs(), when: () => !!getState().root },
  { id: "closeFolder", label: tl("Tutup folder"), group: tl("Berkas"), run: A.closeProject, when: hasRoot },
  { id: "cloneRepo", label: tl("Clone repositori Git…"), group: tl("Berkas"), run: () => void A.cloneRepo() },
  { id: "autoSave", label: tl("Simpan otomatis"), group: tl("Berkas"), run: () => A.updateSettings({ autoSave: getState().settings.autoSave === "off" ? "delay" : "off" }) },
  { id: "quit", label: tl("Keluar"), group: tl("Berkas"), keys: isMac ? undefined : "Ctrl+Q", run: () => void api.windowAction("quit") },
  { id: "fullscreen", label: tl("Layar penuh"), group: tl("Tampilan"), keys: isMac ? "Ctrl+Mod+F" : "F11", run: () => void api.windowAction("fullscreen") },
  { id: "welcome", label: tl("Selamat datang"), group: tl("Bantuan"), run: () => A.showWelcome() },
  { id: "about", label: tl("Tentang Alexel Studio"), group: tl("Bantuan"), run: () => void A.showAbout() },
  { id: "checkUpdate", label: tl("Periksa pembaruan"), group: tl("Bantuan"), run: () => void A.checkForUpdates(true) },
  { id: "reportIssue", label: tl("Laporkan masalah"), group: tl("Bantuan"), run: () => void A.reportIssue() },
  { id: "keyboardShortcuts", label: tl("Shortcut keyboard"), group: tl("Bantuan"), run: () => A.openSettings(undefined, "keys") },
  { id: "newFile", label: tl("Berkas baru"), group: tl("Berkas"), keys: "Mod+N", run: () => A.newFile() },
  { id: "newFolder", label: tl("Folder baru"), group: tl("Berkas"), run: () => A.newFolder() },
  { id: "save", label: tl("Simpan"), group: tl("Berkas"), keys: "Mod+S", run: A.saveActive, when: () => { const k = activeTab()?.kind; return k === "text" || k === "env"; } },
  { id: "saveAll", label: tl("Simpan semua"), group: tl("Berkas"), keys: "Mod+Alt+S", run: A.saveAll },
  { id: "closeTab", label: tl("Tutup tab"), group: tl("Berkas"), keys: "Mod+W", run: () => void A.closeTab(getState().groups[getState().focusedGroup]?.active ?? ""), when: hasTab },
  { id: "closeAll", label: tl("Tutup semua tab"), group: tl("Berkas"), run: () => void A.closeUnpinnedTabs() },
  { id: "pinTab", label: tl("Sematkan / lepas tab"), group: tl("Berkas"), run: () => { const id = activeTab()?.id; if (id) A.togglePinTab(id); }, when: () => !!activeTab() },
  { id: "revealFile", label: tl("Tampilkan berkas aktif di Explorer"), group: tl("Berkas"), run: () => A.revealInTree(activeTab()!.id), when: hasText },
  { id: "nextTab", label: tl("Tab berikutnya"), group: "Editor", keys: "Ctrl+Tab", run: () => A.cycleTab(1) },
  { id: "prevTab", label: tl("Tab sebelumnya"), group: "Editor", keys: "Ctrl+Shift+Tab", run: () => A.cycleTab(-1) },
  { id: "nextTab2", label: tl("Tab berikutnya"), group: "Editor", keys: "Mod+Shift+]", run: () => A.cycleTab(1), hidden: true },
  { id: "prevTab2", label: tl("Tab sebelumnya"), group: "Editor", keys: "Mod+Shift+[", run: () => A.cycleTab(-1), hidden: true },
  { id: "split", label: tl("Belah / gabung editor"), group: "Editor", keys: "Mod+\\", run: A.splitEditor },
  { id: "focusLeft", label: tl("Fokus editor kiri"), group: "Editor", keys: "Mod+1", run: () => { A.focusGroup(0); docs.focusEditor(0); } },
  { id: "focusRight", label: tl("Fokus editor kanan"), group: "Editor", keys: "Mod+2", run: () => { A.focusGroup(1); docs.focusEditor(1); } },
  { id: "fontUp", label: tl("Perbesar huruf editor"), group: "Editor", keys: "Mod+=", run: () => A.updateSettings({ fontSize: Math.min(28, getState().settings.fontSize + 1) }) },
  { id: "fontDown", label: tl("Perkecil huruf editor"), group: "Editor", keys: "Mod+-", run: () => A.updateSettings({ fontSize: Math.max(9, getState().settings.fontSize - 1) }) },
  { id: "wrap", label: tl("Bungkus baris panjang (word wrap)"), group: "Editor", keys: "Alt+Z", run: () => A.updateSettings({ wordWrap: !getState().settings.wordWrap }) },
  { id: "minimap", label: tl("Tampilkan/sembunyikan minimap"), group: "Editor", run: () => A.updateSettings({ minimap: !getState().settings.minimap }) },
  { id: "snapshot", label: tl("Snapshot kode jadi gambar"), group: "Editor", keys: "Mod+Shift+2", run: () => setState({ snapshotOpen: true }), when: hasText },

  { id: "sidebar", label: tl("Tampilkan/sembunyikan sidebar"), group: tl("Tampilan"), keys: "Mod+B", run: () => A.toggleSidebar() },
  { id: "explorer", label: "Explorer", group: tl("Tampilan"), keys: "Mod+Shift+E", run: () => A.toggleSidebar("files") },
  { id: "search", label: tl("Cari di seluruh project"), group: tl("Tampilan"), keys: "Mod+Shift+F", run: () => { setLayout({ sidebar: true, sideView: "search" }); requestAnimationFrame(() => document.getElementById("search-input")?.focus()); } },
  { id: "git", label: tl("Source control (Git)"), group: tl("Tampilan"), keys: "Ctrl+Shift+G", run: () => (designById(getState().settings.design).shell === "control" ? A.toggleRight("git") : A.toggleSidebar("git")) },
  { id: "todo", label: tl("Papan TODO"), group: tl("Tampilan"), run: () => A.togglePanel("todo") },
  { id: "extensions", label: tl("Ekstensi (tema, snippet, bahasa dari Open VSX)"), group: tl("Tampilan"), keys: "Mod+Shift+X", run: () => A.toggleSidebar("ext") },
  { id: "extThemeOff", label: tl("Lepas tema ekstensi"), group: tl("Desain"), run: () => A.updateSettings({ extTheme: null }), when: () => !!getState().settings.extTheme },
  { id: "iconThemeOff", label: tl("Lepas tema ikon berkas"), group: tl("Desain"), run: () => A.updateSettings({ iconTheme: null }), when: () => !!getState().settings.iconTheme },
  { id: "panel", label: tl("Tampilkan/sembunyikan panel bawah"), group: tl("Tampilan"), keys: "Mod+J", run: () => A.togglePanel() },
  { id: "terminal", label: "Terminal", group: "Terminal", keys: "Ctrl+`", run: toggleTerminal },
  { id: "splitTerminal", label: tl("Belah / gabung terminal"), group: "Terminal", keys: "Mod+Shift+5", run: () => import("../terminal/terminals").then((T) => T.toggleSplitTerminal()) },
  { id: "newTerminal", label: tl("Terminal baru"), group: "Terminal", keys: "Ctrl+Shift+`", run: openShell },
  { id: "problems", label: tl("Masalah (error & peringatan)"), group: tl("Tampilan"), keys: "Mod+Shift+M", run: () => A.togglePanel("problems") },
  { id: "output", label: "Output", group: tl("Tampilan"), keys: "Mod+Shift+U", run: () => A.togglePanel("output") },
  { id: "outline", label: tl("Outline (struktur berkas)"), group: tl("Tampilan"), run: () => A.toggleSidebar("outline") },
  { id: "runView", label: "Run & Debug", group: tl("Tampilan"), keys: "Mod+Shift+D", run: () => A.toggleSidebar("run") },
  { id: "ports", label: tl("Port & proses yang berjalan"), group: tl("Tampilan"), run: () => A.togglePanel("ports") },
  { id: "history", label: tl("Time-travel berkas ini"), group: "Editor", keys: "Mod+Shift+H", run: () => { setState({ historyFor: activeTab()?.id ?? null }); A.togglePanel("history"); }, when: hasText },
  { id: "dashboard", label: tl("Dashboard project"), group: tl("Tampilan"), run: () => { const g = getState().groups[getState().focusedGroup]; if (g) setState({ groups: getState().groups.map((x, i) => (i === getState().focusedGroup ? { ...x, active: null } : x)) }); } },

  { id: "run", label: tl("Jalankan berkas aktif"), group: "Run", keys: "Mod+R", run: runActiveFile },
  { id: "debugStart", label: tl("Mulai debug / lanjutkan"), group: tl("Debug"), keys: "F5", run: () => void dbgm().then((m) => m.startDebug()) },
  { id: "runNoDebug", label: tl("Jalankan tanpa debug"), group: "Run", keys: "Ctrl+F5", run: runActiveFile, hidden: true },
  { id: "debugStop", label: tl("Hentikan debug"), group: tl("Debug"), keys: "Shift+F5", run: () => void dbgm().then((m) => m.stopDebug()), when: debugging },
  { id: "debugRestart", label: tl("Mulai ulang debug"), group: tl("Debug"), keys: "Mod+Shift+F5", run: () => void dbgm().then((m) => m.restartDebug()), when: debugging },
  { id: "debugPause", label: tl("Jeda"), group: tl("Debug"), keys: "F6", run: () => void dbgm().then((m) => m.pauseRun()), when: debugging },
  { id: "debugStepOver", label: "Step over", group: tl("Debug"), keys: "F10", run: () => void dbgm().then((m) => m.stepOver()), when: debugging },
  { id: "debugStepInto", label: "Step into", group: tl("Debug"), keys: "F11", run: () => void dbgm().then((m) => m.stepInto()), when: debugging },
  { id: "debugStepOut", label: "Step out", group: tl("Debug"), keys: "Shift+F11", run: () => void dbgm().then((m) => m.stepOut()), when: debugging },
  { id: "debugToggleBreakpoint", label: tl("Pasang/lepas breakpoint"), group: tl("Debug"), keys: "F9", run: () => void dbgm().then((m) => m.toggleBreakpointAtCursor()), when: hasText },
  { id: "launchJson", label: tl("Buka konfigurasi debug (launch.json)"), group: tl("Debug"), run: () => void A.openLaunchJson(), when: hasRoot },
  { id: "runTarget", label: tl("Smart Run: pilih target…"), group: "Run", run: () => openPalette("!"), when: hasRoot },
  { id: "stopRun", label: tl("Hentikan semua yang berjalan"), group: "Run", run: () => import("../terminal/terminals").then(async (T) => { for (const t of getState().terminals) if (t.kind === "run" && t.status === "running") await T.stopTerminal(t.key); }), when: () => getState().terminals.some((t) => t.kind === "run" && t.status === "running") },

  { id: "atMention", label: tl("Kirim berkas/seleksi ke Agen AI di terminal (@)"), group: tl("Agen AI"), keys: "Mod+Alt+K", run: () => import("../ide/ide").then((m) => m.sendAtMention()), when: hasText },
  { id: "claude", label: tl("Panel Agen AI"), group: tl("Agen AI"), keys: "Mod+Alt+B", run: () => A.toggleRight("claude") },
  { id: "askClaude", label: tl("Agen AI: buka & fokus"), group: tl("Agen AI"), keys: isMac ? "Mod+Escape" : "Ctrl+Alt+I", run: focusClaude }, // Ctrl+Esc membuka menu Start di Windows
  { id: "askClaude2", label: tl("Tanya agen AI"), group: tl("Agen AI"), keys: "Mod+L", run: focusClaude, hidden: true },
  { id: "claudeHistory", label: tl("Agen AI: riwayat percakapan"), group: tl("Agen AI"), run: () => { focusClaude(); setState({ chatHistoryOpen: true }); } },
  { id: "claudeMode", label: tl("Agen AI: ganti mode izin"), group: tl("Agen AI"), run: () => claudeMod.cycleClaudeMode() },
  { id: "fixWithAi", label: tl("Agen AI: perbaiki masalah di baris ini"), group: tl("Agen AI"), keys: "Mod+Alt+.", run: () => fixAtCursor(), when: hasText },
  { id: "explainSel", label: tl("Agen AI: jelaskan seleksi"), group: tl("Agen AI"), run: () => claudeMod.explainSelection(), when: hasText },
  { id: "claudeTerm", label: tl("Agen AI di terminal"), group: tl("Agen AI"), run: () => openAgentInteractive() },
  { id: "newChat", label: tl("Agen AI: percakapan baru"), group: tl("Agen AI"), run: () => claudeMod.newConversation() },

  { id: "settings", label: tl("Pengaturan"), group: tl("Umum"), keys: "Mod+,", run: () => A.openSettings() },
  { id: "agentArena", label: tl("Agen AI: Buka Agent Arena"), group: tl("Agen AI"), run: () => A.openAgentArena() },
  { id: "reviewMode", label: tl("Git: Buka Review Mode (Diff Branch)"), group: tl("Git"), run: () => A.openReviewMode() },
  {
    id: "devcontainerStart",
    label: tl("Devcontainer: Buka di Container (.devcontainer)"),
    group: tl("Terminal"),
    run: () => {
      const root = getState().root;
      if (!root) return toast(tl("Buka folder project terlebih dahulu."), "info");
      void api
        .devcontainerStart(root)
        .then(async (r) => {
          toast(tl("Devcontainer aktif: {name} ({id})", { name: r.name, id: r.containerId.slice(0, 12) }), "success");
          const T = await import("../terminal/terminals");
          await T.newTerminal({
            cwd: root,
            title: `Devcontainer: ${r.name}`,
            target: { kind: "devcontainer", containerId: r.containerId, workdir: r.workspaceFolder },
          });
        })
        .catch((e) => toast(errMsg(e), "error"));
    },
  },
  {
    id: "devcontainerStop",
    label: tl("Devcontainer: Hentikan Container"),
    group: tl("Terminal"),
    run: () => {
      const root = getState().root;
      if (!root) return toast(tl("Buka folder project terlebih dahulu."), "info");
      void api
        .devcontainerDetect(root)
        .then(async (d) => {
          if (!d.runningContainerId) return toast(tl("Tidak ada Devcontainer yang sedang berjalan."), "info");
          await api.devcontainerStop(d.runningContainerId);
          toast(tl("Devcontainer dihentikan."), "success");
        })
        .catch((e) => toast(errMsg(e), "error"));
    },
  },
  {
    id: "wslTerminal",
    label: tl("WSL: Buka Terminal Distro"),
    group: tl("Terminal"),
    run: () => {
      void api
        .wslListDistros()
        .then(async (distros) => {
          if (!distros.length) return toast(tl("Tidak ada distro WSL yang terdeteksi."), "info");
          let distro = distros[0];
          if (distros.length > 1) {
            getState().quickPick?.resolve(null);
            const picked = await new Promise<number[] | null>((resolve) =>
              setState({
                quickPick: {
                  items: distros.map((d) => ({ label: d })),
                  canPickMany: false,
                  title: tl("Pilih Distro WSL"),
                  placeHolder: tl("Pilih Distro WSL"),
                  resolve,
                },
              })
            );
            if (!picked?.length) return;
            distro = distros[picked[0]];
          }
          const T = await import("../terminal/terminals");
          await T.newTerminal({
            cwd: getState().root ?? "",
            title: `WSL: ${distro}`,
            target: { kind: "wsl", distro },
          });
        })
        .catch((e) => toast(errMsg(e), "error"));
    },
  },
  { id: "securityCenter", label: tl("Pusat Keamanan & Kepercayaan"), group: tl("Umum"), run: () => A.openSecurityCenter() },
  { id: "liveShare", label: tl("Live Share: mulai / gabung sesi kolaborasi"), group: tl("Umum"), run: () => setState({ liveShareOpen: true }) },
  { id: "cycleDesign", label: tl("Ganti ke desain berikutnya"), group: tl("Desain"), keys: isMac ? "Ctrl+Mod+T" : undefined, run: A.cycleDesign }, // Ctrl+Alt+T membuka terminal di GNOME
  ...DESIGNS.map((d) => ({
    id: `design:${d.id}`,
    get label() {
      return `${tl("Desain")}: ${d.name}`;
    },
    get group() {
      return tl("Desain");
    },
    run: () => A.setDesign(d.id),
  })),
  { id: "resetLayout", label: tl("Kembalikan tata letak desain ini"), group: tl("Desain"), run: A.resetLayout },
  { id: "power", label: tl("Mode hemat daya: ganti (otomatis / nyala / mati)"), group: tl("Umum"), run: () => { const m = getState().settings.powerMode; A.updateSettings({ powerMode: m === "auto" ? "on" : m === "on" ? "off" : "auto" }); } },
  { id: "gitFetch", label: tl("Git: fetch semua remote"), group: "Git", run: () => import("./gitOps").then((G) => G.fetchAll()), when: () => !!getState().git?.is_repo },
  { id: "gitStash", label: tl("Git: stash perubahan…"), group: "Git", run: () => import("./gitOps").then((G) => G.stashChanges()), when: () => !!getState().git?.files.length },
  { id: "gitStashPop", label: tl("Git: terapkan stash terakhir (pop)"), group: "Git", run: () => import("./gitOps").then((G) => G.popLatestStash()), when: () => !!getState().git?.is_repo },
  { id: "gitMerge", label: tl("Git: merge branch…"), group: "Git", run: () => import("./gitOps").then((G) => G.mergeBranch()), when: () => !!getState().git?.is_repo },
  { id: "gitRebase", label: tl("Git: rebase ke…"), group: "Git", run: () => import("./gitOps").then((G) => G.rebaseBranch()), when: () => !!getState().git?.is_repo },
  { id: "gitAbort", label: tl("Git: batalkan merge/rebase/cherry-pick"), group: "Git", run: () => import("./gitOps").then((G) => G.abortOp()), when: () => !!getState().git?.is_repo },
  { id: "gitContinue", label: tl("Git: lanjutkan merge/rebase/cherry-pick"), group: "Git", run: () => import("./gitOps").then((G) => G.continueOp()), when: () => !!getState().git?.is_repo },
  { id: "gitBranchNew", label: tl("Git: branch baru…"), group: "Git", run: () => import("./gitOps").then((G) => G.createBranch()), when: () => !!getState().git?.is_repo },
  { id: "gitBranchDelete", label: tl("Git: hapus branch…"), group: "Git", run: () => import("./gitOps").then((G) => G.deleteBranch()), when: () => !!getState().git?.is_repo },
  { id: "gitTag", label: tl("Git: buat tag…"), group: "Git", run: () => import("./gitOps").then((G) => G.createTag()), when: () => !!getState().git?.is_repo },
  { id: "gitBlame", label: tl("Git: blame baris aktif (nyala/mati)"), group: "Git", run: () => A.updateSettings({ gitBlame: !getState().settings.gitBlame }) },
  { id: "refresh", label: tl("Muat ulang tree & status git"), group: tl("Umum"), run: () => { void A.refreshTree(); void A.refreshGit(); } },
];

// ---------------- Keybinding ----------------

/**
 * Kombinasi tombol dalam notasi yang sama dengan `keys` di COMMANDS.
 * "Mod" = ⌘ di macOS, Ctrl di Windows/Linux (lihat normalizeKeys).
 */
function comboOf(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (isMac) {
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.metaKey) parts.push("Mod");
  } else if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let k = e.key;
  if (e.code === "Backquote") k = "`";
  else if (e.code === "BracketLeft") k = "[";
  else if (e.code === "BracketRight") k = "]";
  else if (e.code === "Backslash") k = "\\";
  else if (e.code === "Equal") k = "=";
  else if (e.code === "Minus") k = "-";
  else if (e.code === "Comma") k = ",";
  else if (e.code.startsWith("Digit")) k = e.code.slice(5);
  // Huruf: pakai karakter yang diketik (Dvorak/AZERTY benar); dengan Alt/Option karakternya
  // berubah (⌥P → π), jadi saat itu pakai posisi tombol.
  else if (k.length === 1 && /[a-z]/i.test(k) && !e.altKey) k = k.toUpperCase();
  else if (e.code.startsWith("Key")) k = e.code.slice(3);
  else if (k.length === 1) k = k.toUpperCase();
  parts.push(k);
  return parts.join("+");
}

const byKeys = new Map<string, Command[]>();
const DEFAULT_KEYS = new Map(COMMANDS.map((c) => [c.id, c.keys] as const));

/** Shortcut bawaan sebuah perintah (sebelum diubah pengguna). */
export const defaultKeysOf = (id: string) => DEFAULT_KEYS.get(id);

/**
 * Terapkan shortcut buatan pengguna (Pengaturan → Shortcut keyboard).
 * Nilai "" = shortcut dilepas; perintah yang tidak disebut memakai bawaan.
 */
export function applyKeybindings(over: Record<string, string> = {}) {
  byKeys.clear();
  for (const c of COMMANDS) {
    c.keys = c.id in over ? over[c.id] || undefined : DEFAULT_KEYS.get(c.id);
    if (c.keys) {
      const k = normalizeKeys(c.keys);
      byKeys.set(k, [...(byKeys.get(k) ?? []), c]);
    }
  }
}
applyKeybindings();

/** Perintah lain yang sudah memakai kombinasi ini (untuk peringatan bentrok). */
export const commandWithKeys = (keys: string) => byKeys.get(normalizeKeys(keys))?.[0];

/** Kombinasi tombol dari sebuah event keyboard, dalam notasi COMMANDS ("Mod+Shift+P"). */
export function recordCombo(e: KeyboardEvent): string | null {
  if (["Meta", "Control", "Shift", "Alt"].includes(e.key)) return null;
  const c = comboOf(e);
  // Kembalikan ke notasi lintas OS: di Windows/Linux Ctrl = Mod.
  return isMac ? c : c.replace(/^Ctrl\+/, "Mod+");
}

/**
 * Perintah yang tetap boleh dipakai saat fokus di terminal; sisanya diteruskan ke shell.
 * Di Windows/Linux Mod = Ctrl, jadi Ctrl+R (cari riwayat), Ctrl+L (bersihkan), Ctrl+B dan Ctrl+J milik readline/shell
 * dan tidak boleh dicuri; di macOS Mod = ⌘ sehingga aman.
 */
const TERMINAL_SAFE = new Set(["palette", "splitTerminal", ...(isMac ? ["run", "runNoDebug", "askClaude2", "sidebar", "panel", "newWindow"] : []), "stopRun", "runTarget", "debugRestart", "debugStart", "debugStop", "debugStepOver", "debugStepInto", "debugStepOut", "debugPause", "askClaude", "quickOpen", "palette2", "terminal", "newTerminal", "settings", "cycleDesign", "explorer", "search", "git", "extensions"]);

/** Global key handler (fase capture, supaya didahulukan dari CodeMirror). */
export function handleGlobalKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  // Windows/Linux: AltGr dilaporkan sebagai Ctrl+Alt; itu karakter ([ { ś …), bukan shortcut.
  if (!isMac && e.getModifierState?.("AltGraph")) return;
  // Sedang merekam shortcut baru di Pengaturan.
  if (document.querySelector(".kbd.is-recording")) return;
  if (!(e.metaKey || e.ctrlKey || e.altKey || /^F\d{1,2}$/.test(e.key))) return;
  const s = getState();
  if (s.dialog || s.compare || s.snapshotOpen || s.securityCenterOpen || s.liveShareOpen || document.querySelector(".snippet-modal, .type-hierarchy-modal")) return; // dialog menangani tombolnya sendiri
  const combo = comboOf(e);
  const el = e.target as HTMLElement | null;
  const inTerminal = !!el?.closest?.(".xterm");
  // ⌘K di terminal = bersihkan layar (seperti Terminal.app & VS Code).
  if (inTerminal && combo === normalizeKeys("Mod+K")) {
    e.preventDefault();
    e.stopPropagation();
    void import("../terminal/terminals").then((m) => m.clearTerminal(getState().activeTerminal ?? ""));
    return;
  }
  // ⌘K di editor = Claude inline (ubah seleksi). Di luar editor tetap palette perintah.
  if (combo === normalizeKeys("Mod+K") && el?.closest?.(".cm-editor")) {
    e.preventDefault();
    e.stopPropagation();
    void openInlineClaude();
    return;
  }
  // Satu kombinasi bisa dipakai beberapa perintah (mis. F11: step into saat debug, layar penuh di luar itu).
  const list = byKeys.get(combo);
  const cmd = list?.find((c) => c.when && c.when()) ?? list?.find((c) => !c.when);
  if (!cmd) return;
  // F2 di pohon berkas berarti ganti nama berkas/folder, bukan ganti nama simbol di editor.
  if (cmd.id === "rename" && el?.closest?.(".tree")) return;
  if (inTerminal && !TERMINAL_SAFE.has(cmd.id)) return;
  // Di kolom input, biarkan ⌘A/⌘C dsb. Hanya perintah global yang ditangkap.
  const inField = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && !inTerminal;
  if (inField && ["save", "closeTab", "gotoLine", "wrap", "focusLeft", "focusRight", "fontUp", "fontDown", "snapshot"].includes(cmd.id)) return;
  if (s.palette.open && cmd.id !== "palette" && cmd.id !== "quickOpen") return;
  e.preventDefault();
  e.stopPropagation();
  runCommandSafely(cmd);
}

/**
 * Jalankan perintah dari shortcut. Galat sinkron maupun promise yang ditolak dicatat dan ditampilkan
 * sebagai toast galat, supaya tidak menjadi exception/unhandled rejection yang hilang begitu saja.
 */
export function runCommandSafely(cmd: Pick<Command, "id" | "label" | "run">) {
  const fail = (err: unknown) => {
    console.error(`Perintah ${cmd.id} gagal`, err);
    toast(tl("Perintah “{name}” gagal: {error}", { name: cmd.label, error: errMsg(err) }), "error");
  };
  try {
    const r = cmd.run();
    if (r && typeof (r as Promise<void>).then === "function") (r as Promise<void>).then(undefined, fail);
  } catch (err) {
    fail(err);
  }
}

/** Buka Claude inline di editor yang sedang fokus. */
export async function openInlineClaude() {
  const v = docs.viewOf(getState().focusedGroup);
  if (!v) return;
  openInline(v);
}

/** Ganti seluruh perintah dari ekstensi (id berawalan "ext:") dan pasang ulang shortcut-nya. */
export function setExtensionCommands(list: Command[]) {
  for (let i = COMMANDS.length - 1; i >= 0; i--) if (COMMANDS[i].id.startsWith("ext:")) COMMANDS.splice(i, 1);
  for (const id of [...DEFAULT_KEYS.keys()]) if (id.startsWith("ext:")) DEFAULT_KEYS.delete(id);
  const valid = list.filter((c) => c.id.startsWith("ext:"));
  COMMANDS.push(...valid);
  for (const c of valid) DEFAULT_KEYS.set(c.id, c.keys);
  applyKeybindings(getState().settings.keybindings);
}

export const visibleCommands = () => COMMANDS.filter((c) => !c.hidden && (!c.when || c.when()));
