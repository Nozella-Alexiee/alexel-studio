# 02 — Arsitektur Frontend, UI/UX, Brand Craft & Performa

- **Versi Baseline**: `v3.1.0` (commit `6e06f2d`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Analisis mendalam arsitektur renderer (`src/`), 4 *lazy-loaded shells* & 8 desain WCAG AA, *editor engine* CodeMirror 6 & terminal `xterm.js`, panel dan *built-in developer tools*, sistem desain/CSS/i18n/aksesibilitas, analisis performa *startup/bundle/runtime*, serta evaluasi website (`site/index.html`, `netlify.toml`) dan keselarasan brand *minimalist, fast, local-first Code Editor & IDE craft*.
- **Dokumen Indeks**: [Kembali ke Manifest & Ringkasan Eksekutif](./README.md)

---

## 1. Ringkasan Kuantitatif Subsistem Frontend (`src/`)

Direktori `src/` mencakup **`258` file** (`.ts`, `.tsx`, `.css`, `.svg`; total `67,172` baris menurut `BASELINE_CHECKS.md`). Arsitektur renderer memisahkan *state* UI global (Zustand) dari buffer teks dokumen (*CodeMirror 6 `EditorState`*) dan instance PTY terminal (`xterm.js`) agar operasi pengetikan dan *streaming output* tidak membebani siklus rekonsiliasi React.

| Direktori | Jumlah File | Baris | Tanggung Jawab Utama |
|---|---:|---:|---|
| `src/styles/` | 7 | 10,238 | `components.css` (`6,801`), `shells.css` (`1,225`), `tokens.css` (`746`), `base.css` (`543`), `penguin.css` (`462`), `components/codebase-intelligence.css` (`273`), `components/github-review.css` (`188`) |
| `src/panels/` | 36 | 9,870 | 34+ panel workspace & modal (`SettingsView`, `GitPanel`, `AgentArena`, `ExtensionsPanel`, `SecurityCenter`, `LiveShareModal`, `GitHubPanel`, `SearchPanel`, `CommandPalette`, `CallHierarchyView`, `ReviewMode`, `Dashboard`, dll.) |
| `src/claude/` | 15 | 8,152 | UI multi-agent & state sesi (`claude.ts` `1,757`, `ClaudePanel.tsx` `1,096`, `Composer.tsx` `1,000`, `McpManager.tsx` `938`, `ChatItems.tsx` `517`, `agentIpc.ts` `396`, `mentions.ts` `377`) |
| `src/editor/` | 33 | 6,671 | Engine CodeMirror 6 (`documents.ts` `1,366`, `EditorGroup.tsx` `651`, `mergeConflict.ts` `531`, `ghostComplete.ts` `424`, `inlineClaude.ts` `422`, `lsp.ts` `351`, `prettierFormat.ts` `105`) |
| `src/test/` | 40 | 4,517 | Suite Vitest frontend (ditambah 10 file `*.test.ts` kolokasi = `50` file test di `src/`) |
| `src/lib/` | 15 | 3,690 | `mock.ts` (`1,835`), `ipc.ts` (`755`), `diff.ts`, `keys.ts` (`3,088` B), `paths.ts`, `projectFiles.ts`, `markdown.ts`, `idle.ts`, `fuzzy.ts`, `glob.ts` |
| `src/app/` | 12 | 3,193 | `actions.ts` (`1,338`), `commands.ts` (`480`), `menus.ts` (`312`), `persist.ts` (`260`), `editorCommands.ts`, `gitOps.ts`, `profiles.ts`, `run.ts`, `workspaceTrust.ts` (`84`) |
| `src/components/` | 14 | 2,677 | `PenguinMascot.tsx` (`365`), `Overlays.tsx` (`306`), `MenuBar.tsx` (`294`), `OverflowTabs.tsx` (`231`), `Tour.tsx` (`174`), `CodeDiffView.tsx` (`232`), `AgentIcon.tsx`, `ui.tsx` |
| `src/i18n/` | 3 | 2,383 | `en.ts` (`2,284`), `index.ts` (`52`), `i18n.test.ts` (`47`) |
| `src/exthost/` | 15 | 2,361 | `handlers.ts` (`448`), `editorExtras.ts` (`362`), `features.ts` (`340`), `webview.ts` (`194`), `client.ts` (`152`), `commands.ts` (`138`), `sync.ts`, `tests.ts`, `views.ts`, `StatusItems.tsx` |
| `src/db/` | 12 | 1,995 | `DbTab.tsx` (`576`), `DatabasePanel.tsx`, `ConnectionDialog.tsx`, `MiniEditor.tsx`, `SqlBar.tsx`, `ResultGrid.tsx` |
| `src/http/` | 10 | 1,564 | `HttpTab.tsx`, `parse.ts` (`329`), `state.ts`, `ApiPanel.tsx`, `HttpBar.tsx` |
| `src/extensions/` | 9 | 1,301 | Open VSX registry, `install.ts` (`99`), `theme.ts`, `icons.ts`, `servers.ts`, `recommend.ts` |
| `src/shells/` | 5 | 1,251 | `common.tsx` (`479`), `ZenShell.tsx` (`276`), `ControlShell.tsx` (`182`), `AuroraShell.tsx` (`161`), `StudioShell.tsx` (`153`) |
| `src/terminal/` | 3 | 1,067 | `terminals.ts` (`577`), `problemMatcher.ts` (`379`), `links.ts` |
| `src/debug/` | 4 | 942 | `debug.ts` (`591`), `client.ts`, `editor.ts`, `state.ts` |
| `src/notebook/` | 4 | 799 | `NotebookView.tsx` (`491`), `kernel.ts` (`177`), `model.ts` |
| `src/collab/` | 1 | 798 | `liveShareClient.ts` (`798`) |
| `src/state/` | 1 | 667 | `store.ts` (`667`) |
| `src/remote/` | 1 | 619 | `RemotePanel.tsx` (`619`) |
| `src/env/` | 4 | 480 | `EnvTab.tsx` (`260`), `EnvBar.tsx`, `parse.ts` |
| `src/browser/` | 2 | 469 | `BrowserTab.tsx` (`234`), `state.ts` (`235`) |
| `src/agents/` | 3 | 397 | `registry.ts`, `mcpGallery.ts` |
| `src/docker/` | 1 | 334 | `DockerPanel.tsx` (`334`) |
| `src/ide/` | 2 | 238 | `ide.ts`, `env.ts` |
| `src/design/` | 1 | 182 | `designs.ts` (`182`) |

---

## 2. Arsitektur Inti Renderer (`Renderer Core`)

### 2.1 Bootstrap & Siklus Hidup (`src/main.tsx` & `src/App.tsx`)
- **`src/main.tsx:L1-L57`**:
  - Menyetel `document.documentElement.dataset.platform` (`src/main.tsx:L41`) dan memasang listener `syncFullscreen` untuk menyesuaikan ruang *traffic lights* macOS saat mode fullscreen (`src/main.tsx:L43-L48`).
  - Memanggil `cachedDesign()` dan `applyDesign(d.id, d.accent)` **sebelum** `ReactDOM.createRoot(...).render(...)` (`src/main.tsx:L50-L56`) sehingga mencegah *theme flash* (FOUC).
  - Mendaftarkan handler global `unhandledrejection` yang meneruskan error ke panel Output (`src/main.tsx:L34-L38`).
  - **Catatan Performa**: Mengimpor secara *eager* seluruh 6 keluarga font `@fontsource` (`nunito`, `jetbrains-mono`, `space-grotesk`, `fredoka`, `fira-code`, `ibm-plex-mono` di `src/main.tsx:L9-L15`) dan seluruh 7 file CSS utama (`src/main.tsx:L16-L22`).
- **`src/App.tsx:L1-L246`**:
  - Menggunakan `React.lazy` untuk 4 shell (`AuroraShell`, `ZenShell`, `ControlShell`, `StudioShell` di `src/App.tsx:L19-L22`) dan 6 modal berat (`CommitViewHost`, `CompareModal`, `SnapshotDialog`, `SecurityCenter`, `LiveShareModal`, `IdeDiffHost` di `src/App.tsx:L23-L28`).
  - `useBackgroundTasks()` (`src/App.tsx:L61-L206`) menjalankan `restoreAll()` sekali (guarded dengan flag `booted` terhadap `React.StrictMode` di dev), lalu menunda tugas sekunder lewat `afterFirstPaint(..., 1200)` (`src/App.tsx:L76-L81`): `loadExtensions().then(() => bootExtHost())`, `bootIde()`, `detectAgent()`, dan pengecekan update harian (`localStorage` key `"as.updateChecked"` di `src/App.tsx:L83-L91`).
  - Mengelola polling baterai/mode hemat daya (`pollPower` di `src/App.tsx:L120-L138`) yang menyesuaikan interval *file watcher* (`1500ms` saat mode hemat daya vs `300ms` normal), fitur `autoSave === "focus"` (`src/App.tsx:L140-L153`), menu konteks kustom untuk `.cm-editor` dan `.selectable` (`src/App.tsx:L97-L112`), *Finder drag-and-drop* (`src/App.tsx:L169-L190`), `open-path` (`src/App.tsx:L160-L166`), serta protokol aman penutupan jendela `handleWindowCloseRequested()` (`src/App.tsx:L33-L59`) yang menahan penutupan lewat `window-close-requested` sampai proses berjalan dikonfirmasi, tab *dirty* ditangani, dan `flushPersist()` selesai sebelum memanggil `confirmWindowClose()`.

### 2.2 State Management, Persistensi & Aksi (`store.ts`, `persist.ts`, `actions.ts`)
- **`src/state/store.ts:L1-L667`**:
  - Store Zustand tunggal (`useStore`, `getState`, `setState`). Komentar eksplisit di `src/state/store.ts:L1-L3` menegaskan isi dokumen **tidak** disimpan di Zustand, melainkan di `src/editor/documents.ts`.
  - Mendefinisikan `DEFAULT_SETTINGS` (`src/state/store.ts:L115-L165`) dan `DEFAULT_LAYOUTS` per `DesignId` (`src/state/store.ts:L181-L190`).
  - Menyediakan antrean dialog serial `askQueue` (`ask()` di `src/state/store.ts:L563-L569`) sehingga dialog baru menunggu dialog aktif alih-alih membatalkannya diam-diam.
  - Menyediakan agregator diagnostik multi-sumber `problemSources` (`lint`, `lsp`, `host:<owner>`, `terminal:<key>`) melalui `setProblemsFrom`, `clearProblemsOf`, `clearProblemsFrom`, `clearProblemsByPrefix`, dan `clearAllProblems` (`src/state/store.ts:L583-L667`).
- **`src/app/persist.ts:L1-L260`**:
  - Debounced `persistSession` (`500ms`, `src/app/persist.ts:L25-L47`) dan `persistSettings` (`300ms`, `src/app/persist.ts:L51-L60`), serta `flushPersist()` (`src/app/persist.ts:L63-L65`) sebelum penutupan jendela.
  - `sanitizeSettings()` (`src/app/persist.ts:L76-L167`) memvalidasi tipe dan rentang nilai (`fontSize` 9–28, `tabSize` 2/4/8, `terminalFontSize` 9–24, sanitasi `claudeMode` agar `bypassPermissions` tidak pernah menjadi nilai awal persisten, validasi `gitBot` agar typo tidak memicu auto-commit).
  - `restoreAll()` (`src/app/persist.ts:L173-L240`) membungkus pemulihan sesi dengan `try/catch/finally`, memvalidasi struktur array `recents`, `groups`, dan `tabs`, serta menjamin `setState({ ready: true })` tetap tereksekusi di blok `finally` meski terjadi error korup.
- **`src/app/actions.ts:L1-L1338`**:
  - Mengkoordinasikan `openProject` / `addWorkspaceFolder` (dikunci dengan `openingProject` agar tidak terjadi balapan), `pruneDirTree`, `retargetTabs` (`src/app/actions.ts:L866-L890`), siklus hidup tab (`openFile`, `closeTab` dengan `Set` lock `closingTabs` di `src/app/actions.ts:L493-L545`, `closeTabEverywhere` iterasi mundur grup di `src/app/actions.ts:L496-L500`, `closeAllTabs` di `src/app/actions.ts:L615-L646`, `splitEditor`, `reopenClosedTab`).
  - Mengelola routing penyimpanan tab non-teks melalui `tabSavers` (`saveTabById`), antrean auto-commit Git (`enqueueGitAutoCommit`), coalescing refresh Git (`gitBusy`/`gitAgain`), sinkronisasi `updateSettings` ke Extension Host & `refreshRunTargets` (`src/app/actions.ts:L1110-L1131`), dan penguncian pembaruan aplikasi (`updating`).

### 2.3 Commands, Keybindings, Menus, Workspace Trust & IPC/Mock
- **`src/app/commands.ts:L1-L480` & `src/lib/keys.ts`**:
  - Catatan struktur berkas: tidak terdapat `src/app/keys.ts` di repositori; normalisasi dan format shortcut berada di `src/lib/keys.ts` (`3,088` B) dan di-re-export dari `src/app/commands.ts:L6-L8`.
  - Registry `COMMANDS` mencakup perintah palette, navigasi berkas, editor/LSP, debug, AI agent/orchestrator (`orchestrator.open` di `src/app/commands.ts:L119`), Git, Remote/WSL/Devcontainer, dan Live Share.
  - `handleGlobalKey()` (`src/app/commands.ts:L406-L444`) berjalan pada fase *capture*, dilengkapi guard `TERMINAL_SAFE` (mencegah pembajakan kombinasi Ctrl terminal standar), guard `AltGraph`, serta `runCommandSafely()`.
- **`src/app/menus.ts:L1-L312`**:
  - Definisi tunggal `MENUS` yang disinkronkan ke menu native macOS lewat IPC `menu_set` (debounced `250ms` via subscriber `useStore` dan `useDebug`, `src/app/menus.ts:L309`) serta dirender sebagai in-window `MenuBar` / `MenuHamburger` (`src/components/MenuBar.tsx:L117-L175`, menggunakan `createPortal(..., document.body)` dengan `position: fixed`).
- **`src/app/workspaceTrust.ts:L1-L84`**:
  - `isFolderTrusted()` (`src/app/workspaceTrust.ts:L13`) memverifikasi kecocokan persis atau sub-folder (`isInside`).
  - `RISKY` (`src/app/workspaceTrust.ts:L15-L25`) memindai 9 indikator berisiko: `.vscode/tasks.json`, `.vscode/launch.json`, `.alexel/run.json`, `.alexel/mcp.json`, `.alexel/rules`, `.venv`, `venv`, `node_modules/typescript/lib/tsserver.js`, `.git/config`.
  - `checkFolderTrust()` dan `trustFolders()` (`src/app/workspaceTrust.ts:L33-L79`) mengaktifkan *Restricted Mode* (`restricted: true`), memicu audit log `securityAuditRecord`, dan menyegarkan target run saat dipercaya.
- **`src/lib/ipc.ts:L1-L755` & `src/lib/mock.ts:L1-L1835`**:
  - `bridge` membaca `window.nozel` (`isNative = !!bridge` di `src/lib/ipc.ts:L43-L45`).
  - `isDemo = !isNative && import.meta.env.DEV` (`src/lib/ipc.ts:L48`): pada mode browser dev, `loadMock()` (`src/lib/ipc.ts:L76-L82`) melakukan *dynamic import* `src/lib/mock.ts` (`1,835` baris) berisi simulasi proyek, filesystem, Git, terminal, dan Open VSX (`DEMO_EXTENSIONS` di `src/lib/mock.ts:L1-L135`). Di build produksi (`import.meta.env.DEV === false`), backend tiruan tidak pernah aktif dan `call()` melempar galat `"Backend Alexel Studio tidak tersedia."` (`src/lib/ipc.ts:L86`).
  - Menyediakan wrapper `api` bertipe penuh (~150 metode IPC).

---

## 3. Empat Lazy-Loaded Shells & Delapan Desain WCAG AA

`src/App.tsx:L217-L224` memuat secara *lazy* salah satu dari 4 shell berdasarkan `designById(design).shell` (`src/design/designs.ts:L100`):

| Shell | File & Ukuran | Desain Terkait | Karakteristik Tata Letak & Fitur UI |
|---|---|---|---|
| **StudioShell** | `src/shells/StudioShell.tsx` (`153` baris) | `studio`, `studio-light` | Tata letak IDE klasik: titlebar dengan *command center* (`st-command`), `MenuBar`/`MenuHamburger`, *activity bar* 48px di kiri (`files`, `search`, `git`, `run`, `todo`, `outline`, `db`, `api`, `docker`, `remote`, `ext`, `tests`, ekstensi dinamis), panel bawah ter-dock, dan sidebar kanan. |
| **AuroraShell** | `src/shells/AuroraShell.tsx` (`161` baris) | `aurora`, `antartika` | Nuansa macOS: sidebar kaca dengan `OverflowTabs`, tombol *palette-pill* di titlebar, tombol cepat `Play` (`runActiveFile`), split editor, *NoziBrand* / *NoziPeek*, dan dock terminal. |
| **ZenShell** | `src/shells/ZenShell.tsx` (`276` baris) | `zen`, `kawanan` | Fokus minimal tanpa activity bar & tab bar tradisional: navigator kiri (`OpenFiles`, `Outline`, `FileTree`), `PreviewToggle` di editor, dan omnibar di bagian bawah. |
| **ControlShell** | `src/shells/ControlShell.tsx` (`182` baris) | `control`, `tuxedo` | Padat ala IDE: toolbar `RunConfig` (pemilih target Smart Run + tombol `Play`/`Square`), rail ikon 46px, split editor, panel Git di kanan, dan tab multi-panel di bawah. |

- **`src/shells/common.tsx` (`479` baris)**: Menyediakan `useFitLayout` (penyesuaian responsif lebar sidebar/panel), `SideResizer`, `SideContent`, `RightContent`, `EditorGroups`, dan `StatusBar` (`src/shells/common.tsx:L306-L345`).
- **`src/design/designs.ts` (`182` baris)**: Mengelola 8 desain — 5 **Klasik** (`studio`, `studio-light`, `aurora`, `zen`, `control`) dan 3 **Pinguin** dengan maskot Nozi (`antartika` -> `aurora`, `tuxedo` -> `control`, `kawanan` -> `zen`). `applyDesign()` (`src/design/designs.ts:L153-L172`) menyetel atribut `data-design`, `data-scheme`, `data-shell`, `data-penguin`, serta menghitung token kontras dinamis `--accent-fg` dan `--accent-text` lewat `computeAccentTokens()` (`src/design/designs.ts:L135-L150`) dengan membandingkan rasio luminansi WCAG terhadap `#05070c` dan `#ffffff`.

---

## 4. Editor Engine (CodeMirror 6) & Terminal (`xterm.js`)

### 4.1 Arsitektur Editor (`src/editor/*`)
- **Satu `EditorView` per grup (`src/editor/CodeEditor.tsx:L7-L45`)**: Mempertahankan maksimal dua instance `EditorView` (`views[0]`, `views[1]` di `src/editor/documents.ts:L117`). Pergantian tab memanggil `docs.showInView(group, path)` yang menukar `EditorState` melalui `view.setState()`, sehingga instance DOM editor dan riwayat undo per berkas tetap terjaga tanpa re-mounting berat.
- **Manajemen Compartment & Dokumen (`src/editor/documents.ts:L1-L1366`)**:
  - Memanfaatkan **10 `Compartment` CodeMirror 6** (`src/editor/documents.ts:L120-L137`): `langComp`, `settingsComp`, `lintComp`, `lspComp`, `reviewComp`, `auxComp`, `debugComp`, `editAidComp`, `hostComp`, dan `blameComp` untuk rekonfigurasi parsial tanpa menghilangkan posisi kursor atau riwayat undo.
  - Sinkronisasi split editor (`src/editor/documents.ts:L421-L435`): perubahan di satu grup disebarkan ke grup lain menggunakan `syncAnno` dan `Transaction.addToHistory.of(false)` agar undo grup A tidak membatalkan ketikan grup B.
  - Mutex penyimpanan per berkas (`saveQueues` `WeakMap` di `src/editor/documents.ts:L762-L886`): mencegah balapan tulis-disk dan melakukan re-check path jika berkas di-rename saat `formatBeforeSave` masih berjalan (`doc.path !== writePath`).
  - Pemantauan metadata non-Zustand (`subscribeDocMeta`, `getDocMetaVersion` di `src/editor/documents.ts:L143-L155`) untuk *encoding*/indentasi tanpa membebani store global.
- **Ekstensi CodeMirror 6 & Fitur Editor**:
  - **LSP Client (`src/editor/lsp.ts`, `351` baris)**: Menggunakan `@codemirror/lsp-client` untuk diagnostik, *hover*, *completion*, dan *go-to-definition*; `stopAllLsp()` membuat snapshot `[...clients.entries()]` sebelum `await` (`src/editor/lsp.ts:L328-L350`).
  - **Diff & Merge (`src/components/CodeDiffView.tsx`, `232` baris; `src/editor/mergeConflict.ts`, `531` baris)**: Menggunakan `@codemirror/merge` (`MergeView` dan `unifiedMergeView` di `CodeDiffView.tsx:L1`) dengan parser unified diff (`parseUnifiedDiff` di `CodeDiffView.tsx:L25-L60`), serta resolusi konflik inline di `mergeConflict.ts`.
  - **Ghost Complete (`src/editor/ghostComplete.ts`, `424` baris)**: Menggunakan `queueMicrotask` dengan verifikasi `this.destroyed`, `this.cacheSeq === seq`, dan `now.doc === expectedDoc` (`src/editor/ghostComplete.ts:L353-L363`), cache LRU 64 entri, debounce `180ms`, dan `AbortController`.
  - **Inline AI (`src/editor/inlineClaude.ts`, `422` baris)**: Widget inline `⌘K` (`PanelWidget.eq` membandingkan `prompt`, `locateTarget()`/`applyToTarget()` mendukung dokumen di grup latar belakang, `src/editor/inlineClaude.ts:L76-L78,L230-L279,L311-L338`).
  - **Git Gutter, Hunks, Blame, Test Gutter, Minimap & Prettier**: `gitHunks.ts` (gutter diff & stage/revert hunk), `gitBlame` inline annotation, `testGutter.ts:L58` (memindai `visibleRanges` saja), `minimap.ts:L9` (otomatis tersembunyi di lebar `<420px`), `prettierFormat.ts:L1-L105` (lazy import plugin Prettier on-demand saat format).

### 4.2 Engine Terminal (`src/terminal/*` & `src/panels/TerminalPanel.tsx`)
- **`src/terminal/terminals.ts` (`577` baris)**:
  - Menyimpan instance `@xterm/xterm` (`6.0.0`), `FitAddon`, `WebLinksAddon`, dan `TerminalProblemMatcher` di map `runtimes` di luar DOM React (`src/terminal/terminals.ts:L29-L44`).
  - `attachTerminal(key, container)` memindahkan node `rt.host` antar container saat panel disembunyikan/dipindah atau desain diganti sehingga riwayat scrollback tidak hilang.
  - Terintegrasi dengan *Live Share* (`sharedLocalTerminals`, `remoteTerminals`, `src/terminal/terminals.ts:L47-L51`) dan `TerminalProblemMatcher` (`src/terminal/problemMatcher.ts`, `379` baris) yang menerbitkan masalah ke `setProblemsFrom("terminal:...")`.
- **Hotspot Performa (`V4-PERF-004`)**: `src/panels/TerminalPanel.tsx:L77-L86` memasang `setInterval(check, 1000)` yang memanggil `detectErrorFingerprint` -> `T.recentOutput(sessKey, 2500)` (`stripAnsi` + regex) terus-menerus setiap detik walaupun terminal dalam kondisi idle.

---

## 5. Panel & Built-in Developer Tools

| Subsistem | Lokasi & Ukuran | Kemampuan Utama & Catatan Audit |
|---|---|---|
| **Workspace Panels** | `src/panels/` (`36` file, `9,870` baris) | 34+ panel termasuk `Explorer.tsx` (proteksi root folder pada rename/delete/drag), `SearchPanel.tsx` (`replacingRef` lock + disable replace di remote-only), `GitPanel.tsx`, `GitHubPanel.tsx`, `ReviewMode.tsx`, `CommandPalette.tsx` (multi-root `wsSyms`), `CallHierarchyView.tsx`, `HistoryPanel.tsx`, `TestsPanel.tsx` (store `useNativeTests`), `SettingsView.tsx`, `ExtensionsPanel.tsx`, `SecurityCenter.tsx`, `LiveShareModal.tsx`, `AgentArena.tsx` (lihat gap `V4-FE-003`), `Dashboard.tsx`. |
| **AI Agents & MCP UI** | `src/claude/` (`15` file, `8,152` baris) & `src/agents/` (`3` file) | Mendukung multi-tab sesi agen (`claude.ts`), `ClaudePanel.tsx`, `Composer.tsx` (`1,000` baris, `@` mentions, slash commands, skill preview), `McpManager.tsx` (`938` baris, Builtin MCP, Resources/Prompts), `agentIpc.ts`. |
| **Database Client** | `src/db/` (`12` file, `1,995` baris) | Koneksi PostgreSQL, MySQL, SQLite, MongoDB, Redis (`ConnectionDialog.tsx`), editor SQL (`MiniEditor.tsx`, `SqlBar.tsx`), `ResultGrid.tsx`, dan `DbTab.tsx` (`576` baris). |
| **HTTP Client** | `src/http/` (`10` file, `1,564` baris) | Parser `.http` & importer `cURL` (`parse.ts`, mendukung `curl.exe`, `--flag=value`, `encodeBasicAuth`), variabel environment/secret, `HttpTab.tsx`, `ApiPanel.tsx`. |
| **Docker & `.env` Editor** | `src/docker/` (`334` baris), `src/env/` (`480` baris) | Manajemen container/compose (`DockerPanel.tsx`) dan editor `.env` terstruktur (`EnvTab.tsx`). **Regresi High (`V4-FE-001`)**: `src/env/EnvTab.tsx:L232-L236` merender nilai multiline di `<textarea>` secara *plaintext* dan mengabaikan status `masked` / toggle *Eye/EyeOff*. |
| **In-App Browser Tab** | `src/browser/` (`2` file, `469` baris) | Integrasi `WebContentsView` (`BrowserTab.tsx`, `state.ts`) dengan sinkronisasi bounds. **Regresi High (`V4-FE-002`)**: `OVERLAY` kehilangan `.toasts` dan typo `.cz-suggest` (seharusnya `.ch-suggest`), `MutationObserver` tanpa `attributes: true`, tidak ada *pane ownership* saat split, dan lag 400ms karena dependency `useEffect`. |
| **Jupyter Notebook** | `src/notebook/` (`4` file, `799` baris) | Eksekusi kernel lokal (`kernel.ts`), `flushPendingWrite()` saat simpan/blur/unmount, dan sanitasi DOMPurify (`ensurePurifyHook`, `stripRestrictedMediaFallback` di `NotebookView.tsx:L23-L97`) untuk memblokir media eksternal pada mode terbatas. |
| **Remote Server v4** | `src/remote/` (`RemotePanel.tsx`, `619` baris) | Eksplorasi file remote, SSH/WSL/Docker daemon (`RemoteServerV4Section`), penanganan error per direktori (`dirErrors`). **Bug Medium (`V4-FE-005`)**: `watches` dan `channels` disimpan di `useState` lokal (`RemotePanel.tsx:L420-L421`) sehingga hilang saat panel di-unmount. |
| **Extension Host Client** | `src/exthost/` (`15` file, `2,361` baris) | Sinkronisasi workspace/dokumen (`sync.ts`), dekorasi/snippet (`features.ts`, `handlers.ts`), webview (`webview.ts` dengan validasi ketat `e.source === f.contentWindow && e.origin === expectedOrigin` ke `nozelweb://` di `webview.ts:L11-L14,L110-L132`), command palette (`commands.ts`), dan status items. |
| **Live Share Client** | `src/collab/` (`liveShareClient.ts`, `798` baris) | Sinkronisasi dokumen/kursor real-time, terminal bersama, antrean ICE awal (`earlyIceByPeer`, `flushPendingIce`), dan cleanup sesi host (`teardownIfDead`, `activeHostSession`). |

---

## 6. Sistem Desain, CSS, Kontras WCAG AA, Aksesibilitas & i18n

### 6.1 Audit CSS & Utang Gaya (`src/styles/`)
- Total stylesheet di `src/styles/` adalah **`10,238` baris** across 7 file, dengan **`src/styles/components.css` mendominasi sebesar `6,801` baris** (baru 2 modul fitur yang diekstrak ke `src/styles/components/`: `codebase-intelligence.css` dan `github-review.css`).
- Ditemukan **`27` deklarasi `!important`** lintas stylesheet (`components.css`: `15`, `base.css`: `4`, `penguin.css`: `4`, `tokens.css`: `3`, `shells.css`: `1` — misalnya di `src/styles/components.css:L388,L394,L709,L768,L2351-L2372,L4208-L4224`), yang berisiko memicu konflik spesifisitas saat ekstensi/tema diterapkan (`V4-UX-002`).

### 6.2 Kontras WCAG AA (`node scripts/contrast.mjs`)
- Pemeriksaan terotomasi terhadap 8 desain × 21 pasangan warna inti (`--fg`, `--fg-muted`, `--fg-subtle`, `--accent-fg`, `--accent-text`, `--claude-fg`, `--ed-fg`, `--ed-gutter-fg`, `--syn-comment`, `--term-fg`, warna ANSI, `--warning`, `--danger`) di `src/styles/tokens.css` menghasilkan **kelulusan penuh**:
  - **Perintah**: `cd /Users/mac/Project-Alex/nozel-code && node scripts/contrast.mjs` (exit code `0`)
  - **Output Aktual**: `0 gagal dari 168 pasangan`

### 6.3 i18n EN/ID (`python3 scripts/i18n/missing.py`)
- String sumber UI ditulis dalam **Bahasa Indonesia** lewat `tl(...)` (`src/i18n/index.ts`, `52` baris) dengan kamus pemetaan Inggris di `src/i18n/en.ts` (`2,284` baris) dan interpolasi regex single-pass (`src/i18n/index.ts:L39`).
- **Verifikasi Paritas**: `python3 scripts/i18n/missing.py` keluar dengan exit code `0` dan output kosong (**`0` kunci hilang** antara seluruh panggilan `tl()` di `src/` dan `src/i18n/en.ts`).
- **Catatan Efisiensi (`V4-PERF-003`)**: `src/i18n/index.ts:L5` mengimpor `en.ts` secara statis sehingga `144.93 kB` (`i18n-CcaGbcxo.js`) tetap dibundel dan dievaluasi meskipun pengguna memakai bahasa Indonesia (`lang === "id"`).

### 6.4 Aksesibilitas & Bug UI/State Aktif
- **Focus Trap & Overlay (`src/components/Overlays.tsx:L10-L84`)**: `useFocusTrap()` mengelola `trapStack` bertingkat serta listener `Escape` dan `Tab` pada `DialogHost`, `TourHost`, `CommandPalette`, `QuickPick`, `CompareModal`, `SnapshotDialog`, `IdeDiffHost`, `SecurityCenter`, dan `LiveShareModal`. Menu bar portal (`MenuBar.tsx:L117-L175`) dan z-index dialog (`.scrim:has(> .dialog[aria-labelledby="dlg-title"]) { z-index: 120; }` di `src/styles/components.css:L2037-L2039`) berfungsi konsisten.
- **Ringkasan Temuan Bug Frontend Baru/Regresi** *(detail lengkap & verifikasi 109 item v3 ada di `04-audit-bug-dan-regresi.md`)*:
  - `V4-FE-001` (**High**, regresi `[FE-F5b-003]`): Multiline `.env` plaintext di `src/env/EnvTab.tsx:L232-L236`.
  - `V4-FE-002` (**High**, regresi `[FE-F5b-005]`): Typo `.cz-suggest`, missing `.toasts`, observer tanpa `attributes: true`, konflik split `BrowserTab`, dan lag 400ms di `src/browser/BrowserTab.tsx:L23,L43-L47,L51-L74`.
  - `V4-FE-003` (**Medium**, parsial `[FE-F3-004]`): Tombol `"Pilih Pemenang"` pada kontender kalah tetap aktif saat state konflik Git di `src/panels/AgentArena.tsx:L241-L258,L581`.
  - `V4-FE-004` (**Medium**): Double parallel restart Extension Host antara `SecurityCenter.tsx:L63-L96` dan `actions.ts:L1114-L1131`.
  - `V4-FE-005` (**Medium**): `watches` & `channels` hilang saat unmount di `src/remote/RemotePanel.tsx:L420-L421`.
  - `V4-FE-006` (**Medium**): `retargetTabs()` (`src/app/actions.ts:L866-L890`) belum memigrasikan `tabSavers` (`actions.ts:L679`) dan `envDrafts` (`EnvTab.tsx:L18`) saat file/folder di-rename.

---

## 7. Analisis Performa Startup, Bundle & Runtime

### 7.1 Metrik Bundle Vite (`npm run build` — `BASELINE_CHECKS.md`)
Build produksi Vite 8 berjalan dalam **`1.66s`** (`2,287` modul ditransformasi menjadi `304` output di `dist/`, total `7.6M`).

| Chunk / Aset | Ukuran Raw | Ukuran Gzip | Status Muat | Akar Penyebab & Dampak |
|---|---:|---:|---|---|
| `dist/assets/typescript-BGRXE7JS.js` | `891.47 kB` | `209.29 kB` | **Lazy** (on-demand) | Diimpor dinamis dari `src/editor/prettierFormat.ts:L50,L60` (`prettier/plugins/typescript`). Tidak di-preload di `dist/index.html`; `vite.config.ts:L16` menaikkan `chunkSizeWarningLimit: 900` untuk membungkam peringatan ukuran. |
| `dist/assets/onig-CwjCXqnP.wasm` | `473.15 kB` | `162.41 kB` | Lazy | Engine regex Oniguruma WASM untuk grammar TextMate (`vscode-oniguruma`). |
| `dist/assets/actions-QeVF_H6f.js` | `421.34 kB` | `140.63 kB` | **Eager / Preloaded** | **`V4-PERF-002`**: Di-preload via `<link rel="modulepreload">` di `dist/index.html` karena graf impor statis dari `src/App.tsx:L2-L7` menarik `actions.ts` -> `exthost/*` -> `claude.ts` -> `liveShareClient.ts` -> `documents.ts` bahkan sebelum proyek dibuka. |
| `dist/assets/vendor-codemirror-yc9ktWwR.js` | `415.03 kB` | `134.24 kB` | Preloaded | Core CodeMirror 6 + `@lezer/*` via `manualChunks` (`vite.config.ts:L23-L35`). |
| `dist/assets/terminals-DiqUiRM8.js` | `356.77 kB` | `92.26 kB` | **Lazy** | Bundel `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`, `terminals.ts`, dan `problemMatcher.ts`. Tidak memblokir boot awal. |
| `dist/assets/vendor-react-BvB9BS1T.js` | `218.76 kB` | `68.27 kB` | Preloaded | `react`, `react-dom`, `scheduler` via `manualChunks`. |
| `dist/assets/index-BKug9GcD.css` | `170.96 kB` | `34.06 kB` | Eager | Seluruh CSS + 6 font `@fontsource` dari `src/main.tsx:L9-L22`. |
| `dist/assets/i18n-CcaGbcxo.js` | `144.93 kB` | `48.87 kB` | Eager | Kamus terjemahan `src/i18n/en.ts` (`2,284` baris) diimpor statis di `src/i18n/index.ts:L5`. |
| `dist/assets/vendor-markdown-CjMufOQW.js` | `113.93 kB` | `37.08 kB` | Preloaded | `marked` + `dompurify` via `manualChunks`. |

- **Peringatan Build Vite/Rolldown (`[INEFFECTIVE_DYNAMIC_IMPORT]`)**:
  ```text
  [INEFFECTIVE_DYNAMIC_IMPORT] src/exthost/webview.ts is dynamically imported by src/app/actions.ts but also statically imported by src/editor/EditorGroup.tsx, src/exthost/handlers.ts, src/panels/ExtViews.tsx, src/panels/WebviewFrame.tsx, src/panels/WebviewTab.tsx, dynamic import will not move module into another chunk.
  ```
  **Akar masalah**: `src/app/actions.ts:L4` mengimpor statis `exthost/client.ts` -> `src/exthost/client.ts:L7` mengimpor statis `exthost/handlers.ts` -> `src/exthost/handlers.ts:L16` mengimpor statis `exthost/webview.ts`. Akibatnya, pemanggilan `await import("../exthost/webview")` di `src/app/actions.ts:L530` (`closeTab`) dan `src/app/actions.ts:L633` (`closeAllTabs`) gagal memecah chunk.

### 7.2 Hotspot Performa Runtime (`V4-PERF-*`)
1. **`V4-PERF-001` (High — Cascade Subscriber pada Setiap Ketikan/Gerak Kursor)**:
   - Setiap pergerakan kursor atau ketikan di editor memanggil `setState({ cursor: { line, col, sel } })` di `src/editor/documents.ts:L411` (`onUpdate`).
   - Hal ini memicu **7 subscriber global `useStore.subscribe(...)`** sekaligus pada setiap ketikan, di mana 3 di antaranya mengeksekusi **`JSON.stringify(...)` secara sinkron**:
     - `src/exthost/client.ts:L133` & `L146` (2× `JSON.stringify` per gerak kursor),
     - `src/exthost/commands.ts:L135` (`JSON.stringify` sambil me-map `useExtensions.getState().list`),
     - `src/exthost/webview.ts:L185` (`JSON.stringify` untuk desain/tema),
     - `src/app/menus.ts:L309`, `src/editor/documents.ts:L1232`, `src/App.tsx:L146`, dan `src/editor/EditorGroup.tsx:L457`.
   - Di sisi komponen React, selector `Composer.tsx:L295` (`const cursor = useStore((s) => s.cursor)`) me-render ulang seluruh komponen `Composer` (`1,000` baris) pada setiap perpindahan kursor; sementara `StatusBar` (`src/shells/common.tsx:L309,L312-L324`), `ControlShell.tsx:L66`, dan `BottomPanel.tsx:L22-L23` mengevaluasi ulang `Object.values(s.problems)` atau `s.terminals.filter(...)`.
   - **Rekomendasi**: Pisahkan `cursor` ke *micro-store* eksternal (`useSyncExternalStore` seperti `subscribeDocMeta`) agar mengetik tidak menyentuh `useStore`, dan gunakan `subscribeWithSelector` pada listener global untuk menghilangkan `JSON.stringify` di hot-path.
2. **`V4-PERF-002` (High — Preload Chunk `actions` 421.34 kB & `[INEFFECTIVE_DYNAMIC_IMPORT]`)**:
   - **Rekomendasi**: Pindahkan `exthost/handlers.ts`, `claude/claude.ts`, dan `collab/liveShareClient.ts` ke belakang batas *async dynamic import*, serta ekstrak state ringan `useWebviews` dari `src/exthost/webview.ts` agar peringatan Vite `[INEFFECTIVE_DYNAMIC_IMPORT]` hilang dan waktu parse awal Welcome screen turun signifikan.
3. **`V4-PERF-003` (Medium — Eager 6 Font & `en.ts`)**:
   - **Rekomendasi**: Muat `@fontsource` secara kondisional sesuai `design` aktif dan ubah `src/i18n/en.ts` menjadi *dynamic import* hanya saat `lang === "en"`.
4. **`V4-PERF-004` (Medium — Polling Terminal 1000ms)**:
   - **Rekomendasi**: Ganti `setInterval(check, 1000)` di `src/panels/TerminalPanel.tsx:L77-L86` dengan pemicu reaktif berbasis event `pty-data` / `pty-exit` (debounced `400ms`) agar nol CPU terbuang saat terminal idle.

---

## 8. Website (`site/index.html`, `netlify.toml`) & Evaluasi Keselarasan Brand Craft

### 8.1 Kelebihan Craft pada Commit `6e06f2d` & Konfigurasi Netlify
- **Hero Vector Motion (`site/index.html`, commit `6e06f2d`)**: Penggantian *Hero stage* di `site/index.html` (`1,365` baris) sangat selaras dengan identitas **minimalist, fast, local-first Code Editor & IDE craft**. Judul utama (`"The code editor that works with you."`), subjudul (`"A fast, lightweight, local-first code editor with a real terminal, language servers, debugger, Git, and built-in dev tools — all in one clean window, with zero telemetry."`), dan animasi SVG interaktif (`main.ts` / `parser.rs` / `index.tsx` -> `TERMINAL` / `PROBLEMS` / `SOURCE CONTROL` -> badge `"Local-First IDE"` / `"Zero Telemetry"`) menonjolkan kecepatan editor inti tanpa gimmick AI-first yang berlebihan.
- **Keamanan HTTP di `netlify.toml:L7-L20`**: Mengatur `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Permissions-Policy`, dan `Content-Security-Policy` (*catatan `V4-UX-003`*: `<style>` dan `<script>` inline di `site/index.html:L16,L337-L1365` masih memaksa `'unsafe-inline'` di `script-src` & `style-src` pada `netlify.toml:L15`, dan halaman memuat Google Fonts eksternal `fonts.googleapis.com` / `fonts.gstatic.com`).

### 8.2 Titik Drift "AI-First" yang Perlu Dibenahi di `v4.0.0`
Walaupun arah Hero di `site/index.html` sudah tepat, audit kode dan *copywriting* menemukan **4 titik drift AI-first** yang bertentangan dengan prinsip *editor-first, local-first craft*:

| Lokasi & Simbol | Bukti Drift Saat Ini | Dampak terhadap Brand Craft | Arah Perbaikan `v4.0.0` |
|---|---|---|---|
| `src/state/store.ts:L181-L190` (`DEFAULT_LAYOUTS`) | Seluruh 8 desain — bahkan **`zen`** (*"Satu kolom fokus"*) — memiliki default `right: true, rightW: 368, rightView: "claude"`, sementara `panel: false` (terminal tertutup). | Saat pertama kali membuka editor, pengguna disambut sidebar chat AI selebar 368px alih-alih kanvas kode yang bersih dan lega. | Setel `right: false` sebagai default pada `zen`/`kawanan` (dan pertimbangkan `right: false` untuk seluruh layout awal sehingga panel AI dibuka sesuai kebutuhan pengguna via `Mod+Alt+B`). |
| `src/panels/Dashboard.tsx:L226-L228` (`.dash-quick`) | Tombol `"Tanya agen AI"` adalah satu-satunya CTA dengan kelas `.btn-claude` berwarna mencolok, mengalahkan tombol `"Buka berkas"` (`Mod+P`) dan `"Cari"`. | Memposisikan AI sebagai pintu masuk utama IDE, seolah editor tidak lengkap tanpa chat AI. | Jadikan `"Buka berkas"` / `"Buka Terminal"` atau hierarki tombol netral sebagai CTA primer, dan posisikan tombol agen AI setara secara visual sebagai alat modular (`V4-UX-001`). |
| `site/index.html:L613,L1170,L1197` (Demo Tools Tab `db`) | Tab default *Database* (`queries.sql`) di showcase Tools menampilkan prompt `"Ask Your Data"` / tombol `"▶ Ask & run"` dengan komentar `"AI is writing the query…"`. | Memberi kesan pertama bahwa klien SQL di Alexel Studio bergantung pada generator query AI, bukan eksekusi SQL lokal langsung. | Tampilkan eksekusi query SQL lokal langsung (`▶ Run query` / `Mod+Enter`) sebagai alur utama tab `queries.sql`, dan tempatkan asisten NL-to-SQL sebagai opsi sekunder. |
| `README.md:L8,L43-L58` & `package.json:L239` | `README.md` menempatkan seksi `"Supported AI Agents"` di atas `"Features"` (Debugger, Extensions, Editor, Built-in Dev Tools), dan `package.json:L239` menulis `synopsis: "Open source code editor with AI agents"`. | Dokumentasi publik dan metadata paket Linux masih membingkai produk sebagai *AI-agent wrapper* terlebih dahulu. | Dahulukan kemampuan inti editor lokal, terminal PTY, LSP/DAP, dan built-in devtools di `README.md` serta perbarui `synopsis` agar mencerminkan *fast, local-first Code Editor & IDE*. |

---

## 9. Referensi Silang
- Indeks utama & ringkasan metrik baseline: [`./README.md`](./README.md)
- Detail verifikasi 109 item frontend v3 dan daftar lengkap ID bug (`V4-PERF-*`, `V4-FE-*`, `V4-UX-*`): [`./04-audit-bug-dan-regresi.md`](./04-audit-bug-dan-regresi.md)
- Observasi live browser (`localhost:1420`, `alexel-studio.netlify.app`) dan desktop Electron: [`./05-audit-runtime-live-dan-electron.md`](./05-audit-runtime-live-dan-electron.md)
- Rencana implementasi bertahap `v4.0.0`: [`./06-roadmap-dan-rekomendasi-v4.md`](./06-roadmap-dan-rekomendasi-v4.md)
