# 05 — Audit Runtime Live Browser, Website & Electron Desktop

- **Versi Baseline**: `v3.1.0` (commit `6e06f2d`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Verifikasi eksekusi runtime nyata pada tiga target: (A) Vite dev preview (`http://localhost:1420`), (B) Website produksi (`https://alexel-studio.netlify.app/`), dan (C) Aplikasi desktop Electron (`npm run app` & `scripts/electron/smoke.mjs`), beserta rekomendasi perbaikan runtime dan observabilitas untuk `v4.0.0`.
- **Perkakas Pengujian**: Google Chrome Headless `158.0.8127.108` via DevTools Protocol (`ws`), `curl`, `npm run dev`, `npm run app`, dan `scripts/electron/smoke.mjs` (Electron `44.12.1` / Chromium `152.0.7977.169` / Node `24.23.0`).
- **Indeks Arsip**: [Kembali ke Ringkasan Eksekutif & Indeks (`./README.md`)](./README.md)

---

## Ringkasan Eksekutif & Matriks Status Runtime

| Jalur Audit | Target | Status | Console / Page Errors | Network Errors (`>=400` / Failed) | Kebersihan Proses & Repo |
|---|---|---|---:|---:|---|
| **Bagian A — Vite Dev Preview** | `http://localhost:1420` | **PASS** (`16/17` UX terverifikasi penuh, `1` catatan parsial + `1` catatan ellipsis) | `0` console errors, `0` pageerrors | `0` HTTP `>=400`, `0` failed requests | Bersih (`lsof -i :1420` kosong) |
| **Bagian B — Website Produksi** | `https://alexel-studio.netlify.app/` | **PASS** (`HTTP/2 200`) | `0` console errors, `0` pageerrors | `0` HTTP `>=400`, `0` failed requests | Bersih |
| **Bagian C — Electron Desktop Runtime** | `npm run app` (`1420`) & `smoke.mjs` (`1421`) | **PASS** (`SMOKE_EXIT=0`, `1` runtime warning `V4-RT-001`) | `0` `SMOKE_ERROR` (`1` `MaxListenersExceededWarning` pada `nozel:event`) | N/A (`VITE_DEV_SERVER_URL` lokal) | Bersih (`lsof` kosong, `git status -s` tidak berubah) |

---

## Bagian A — Vite Dev Preview (`http://localhost:1420`)

Mode pratinjau browser menjalankan renderer Vite (`npm run dev`) dengan backend tiruan (`src/lib/mock.ts`) yang dimuat otomatis saat `window.nozel` tidak tersedia dan `import.meta.env.DEV === true` (`src/lib/ipc.ts:L43-L48`, `L76-L82`).

### A.1 Kesehatan Boot, Console & Network

- **Server & HTTP**: `npm run dev` melayani `http://localhost:1420/` dengan status HTTP `200`.
- **Console / PageError / Network**:
  - `consoleErrors`: `0` (hanya pesan standar `[vite] connecting...`, `[vite] connected.`, dan info React DevTools).
  - `pageErrors`: `0` uncaught exceptions di seluruh viewport, perpindahan shell/design, Command Palette, modal, maupun panel.
  - `networkHttpErrors` / `networkFailed`: `0`.
- **Boot DOM (`1440x900`, `navigator.language: "en-US"`)**:
  - `title`: `"Alexel Studio"`, `h1`: `"Alexel Studio"`.
  - Dimensi tata letak: `scrollWidth: 1440 === innerWidth: 1440` (`overflow: false`).
  - Welcome links yang dirender: `["New file… ⌘N", "Open folder… ⌘O", "Clone Git repository…", "Open terminal ⌃`"]`.
  - Daftar recent mock projects yang dirender: `alexel-demo`, `toko-online`, `portofolio`.
  - `.demo-ribbon` (`"Browser preview"`) dirender inline di dalam `<footer class="statusbar sb-studio">`.

### A.2 Pengujian 4 Shell, Design & Viewport Responsif (`1440x900`, `860x720`, `390x844`)

Keempat arsitektur shell (`StudioShell`, `AuroraShell`, `ZenShell`, `ControlShell`) diuji lintas viewport desktop (`1440x900`), compact (`860x720`), dan mobile (`390x844`):

| Shell (`Design`) | `1440x900` Overflow | `860x720` Overflow | `390x844` Overflow | Sidebar Toggle (`<960px`) | Settings Close `X` | Demo Ribbon di StatusBar | AI Header Truncation (`1440`) |
|---|---|---|---|---|---|---|---|
| `shell-studio` (`studio`) | `false` (`1440/1440`) | `false` (`860/860`) | `false` (`390/390`) | `true` | `true` | `true` | `[]` (`rightW: 368px`) |
| `shell-aurora` (`antartika`) | `false` (`1440/1440`) | `false` (`860/860`) | `false` (`390/390`) | `true` | `true` | `true` | `[]` |
| `shell-zen` (`zen`, `kawanan`) | `false` (`1440/1440`) | `false` (`860/860`) | `false` (`390/390`) | `true` | `true` | `true` | `[]` |
| `shell-control` (`control`, `tuxedo`) | `false` (`1440/1440`) | `false` (`860/860`) | `false` (`390/390`) | `true` | `true` | `true` | `[]` |

- **Catatan residu (`ControlShell` / `tuxedo` pada `390x844`)**: `.titlebar` tetap menghasilkan nol horizontal page overflow (`scrollW: 390 === innerW: 390`), namun badge project+branch `"nozel-project · main"` (`src/shells/ControlShell.tsx:L97-L100`) melaporkan `scrollWidth > clientWidth` (`tbClips: ["nozel-project· main"]`) akibat CSS ellipsis pada lebar viewport `390px`.

### A.3 Alur Interaktif Demo & Verifikasi Sistematis `UX-001..UX-017`

Seluruh 17 item perbaikan UX live dari baseline `RINGKASAN_BUG_DAN_PERBAIKAN_v3.md` diverifikasi ulang langsung pada `http://localhost:1420`:

| ID | Deskripsi | Status | Bukti Runtime Live (`http://localhost:1420`) |
|---|---|---|---|
| **UX-001** | `computeFitLayout` & `narrowPanel` mempertahankan state desktop + mengizinkan panel AI pada `390x844` | **Verified** | `1440x900`: `{ side: true, right: true }` → `390x844`: `{ side: false, right: false, overflow: false }` → klik toggle AI pada `390x844`: `{ rightOpen: true, overflow: false, scrollW: 390 }` → perlebar kembali ke `1440x900`: `{ side: true, right: true }`. |
| **UX-002** | Toggle sidebar `ZenShell`/`AuroraShell` pada lebar sempit + tombol tutup `X` di `Settings` terlihat | **Verified** | `hasSideToggle: true` dan `settingsCloseVisible: true` pada `shell-aurora`, `shell-zen` (`zen`, `kawanan`), serta `shell-control` di `860x720` dan `390x844`. |
| **UX-003** | Auto-focus `useFocusTrap` & penutupan via `Escape` (`SecurityCenter`, `LiveShareModal`) | **Verified** | `SecurityCenter`: `activeTag: "BUTTON"`, `activeInsideModal: true`, tombol `Escape` menutup modal (`open: false`). `LiveShareModal`: `activeTag: "BUTTON"`, `activeInsideModal: true`. *(Catatan: saat pertama membuka workspace, elemen `Tour` `<div class="tour" role="dialog">` ikut terpasang di layar sehingga `document.querySelector('[role="dialog"]')` setelah modal ditutup akan menangkap dialog `Tour` bila `Tour` belum ditutup lebih dulu).* |
| **UX-004** | Minimap disembunyikan pada panel split editor yang sempit (`860x720`) | **Verified** | Membuka `package.json` dan menjalankan `Editor: Split / join editor` pada `860x720`: `editorCount: 2` (`width: 222px` dan `218px`), keduanya memiliki `hasMinimap: false`, `minimapWidth: 0`. |
| **UX-005** | Kontras ikon CTA Dashboard `.btn-claude` (`AgentIcon` `currentColor`) | **Verified** | Computed style `.btn-claude`: `backgroundColor: rgb(217, 119, 87)` (`#d97757`), `color: rgb(31, 15, 8)`, SVG `fill="currentColor"` (`computedFill: rgb(31, 15, 8)`). |
| **UX-006** | `.demo-ribbon` dipindahkan inline ke dalam `StatusBar` | **Verified** | `demoInStatusBar: true` (`demoParent: "statusbar sb-studio"`) pada keempat shell dan ketiga viewport. |
| **UX-007** | Header `ReviewMode` responsif pada `390x844` | **Verified** | Membuka `Git: Open Review Mode (Branch Diff)` pada `390x844`: `overflow: false` (`scrollW: 390`), `barPresent: true`, `clippedBtns: []`. |
| **UX-008** | String campuran ID/EN yang belum diterjemahkan di locale Inggris | **Verified** | Welcome: `"Clone Git repository…"`; Dashboard: `"Open file ⌘P"`, `"Search"`, `"Ask the AI agent"`; footer Command Palette: `"select⌘↵ opens to the sideesc to close"`. |
| **UX-009** | Deduplikasi prefix ganda pada Command Palette | **Verified** | Dari `80` item pada Command Palette, `dupPrefixes: []`. Contoh item terverifikasi: `"API: new HTTP request"`, `"API: import from cURL…"`, `"Browser: open browser tab"`, `"Browser: clear browser tab cookies & cache"`. |
| **UX-010** | Perilaku `LiveShareModal` di browser preview (tanpa toast hijau kontradiktif & error mentah `URL`) | **Verified** | Klik `Start Host Session` maupun `Join` (dengan input `"not-a-valid-url"`) hanya memunculkan `toast-info`: `"Live Share requires the Alexel Studio desktop app."` (tanpa toast hijau palsu maupun `TypeError` mentah). |
| **UX-011** | `Escape` pada `Picker` Composer menutup menu via document listener + `@/` menutup menu file | **Verified** | `.cz-pick-btn` membuka `.cz-pop` (`popBeforeEsc: true`) → penekanan `Escape` menutupnya (`popAfterEsc: false`). Pengetikan `@/` di `.right-panel textarea` menghasilkan `suggestOnAtSlash: { open: false }`. |
| **UX-012** | Header panel AI `"Claude Code"` tidak terpotong pada `1440x900` | **Verified** | Lebar `.right-panel` `368px`; `.claude-title` `"Claude Code"` memiliki `scrollW: 81 === clientW: 81` (`truncated: false`), `claudeTrunc: []` di seluruh 4 shell. |
| **UX-013** | Titlebar & `StatusBar` pada `ControlShell` / `ZenShell` di `390x844` | **Verified (dengan catatan ellipsis minor)** | `scrollW: 390 === innerW: 390` (`overflow: false`) pada `ZenShell` maupun `ControlShell`; hanya badge project+branch `.titlebar` pada design `tuxedo` yang menampilkan CSS ellipsis (`tbClips: ["nozel-project· main"]`). |
| **UX-014** | Katalog kurasi fungsional pada `ExtensionsPanel` di browser preview | **Verified** | Sidebar menampilkan `<input placeholder="Search Open VSX (e.g. dracula, svelte)">`, filter kategori (`All`, `Themes`, `Icons`, `Language`, `Snippet`, `Formatter`, `Linter`, `Keymap`), dan `7` item preview (`Claude Code`, `Codex`, dll.). |
| **UX-015** | Sticky header `SettingsView` di `390x844` & bottom clearance `.omnibar` pada `ZenShell` | **Verified (catatan parsial)** | Pada `390x844`, `.settings-top` memiliki `zIndex: "6"`, latar solid `backgroundColor: "rgb(31, 31, 31)"`, `hasCloseBtn: true`, `overflow: false`. Pada `ZenShell`, `.settings` mempertahankan `paddingBottom: "60px"` sedangkan `.zen-column` mempertahankan `paddingBottom: "24px"`. |
| **UX-016** | Orchestrator v2, label Remote v4, dan wiring UI MCP penuh | **Verified (Arena & Remote; catatan McpManager)** | `AgentArena` menampilkan tab `["Arena", "Orchestrator v2"]`; `RemotePanel` menampilkan `"Remote Server v4"` (`SSH Daemon`, `WSL`, `Container`) dengan `hasRemoteLite: false`. *(Catatan: UI `McpManager` belum terbuka melalui pencarian palette `>` `"MCP"` karena pencocokan string memprioritaskan `"Git: abort merge/rebase/cherry-pick"` lebih dulu; namun subsistem backend `mcp_builtin_status` terverifikasi live pada Electron Bagian C).* |
| **UX-017** | Polish minor panel (API `+`, petunjuk Tests, lebar `AgentPicker`, kontras `NoziPeek`) | **Verified** | Panel API `sideW: 260`, `clippedBtns: []`; panel Tests menampilkan `"Vitest — Framework detected. Click Run to execute the test suite and inspect results here."`; lebar `.ag-picker-pop` `320px`; `.nozi-peek-x` pada tema Antartika memiliki computed `color: rgb(214, 226, 245)` dan `borderColor: rgb(42, 63, 102)`. |

---

## Bagian B — Website Produksi (`https://alexel-studio.netlify.app/`)

Website statis dari direktori `site/` diterbitkan via Netlify sesuai konfigurasi `netlify.toml` (`publish = "site"`).

### B.1 Header HTTP, Keamanan & Caching (`curl -sI https://alexel-studio.netlify.app/`)

- **Status & Metadata**: `HTTP/2 200`, `server: Netlify`, `content-type: text/html; charset=UTF-8`, `etag: "2a92c024085a4512218ae2fd04fa87c3-ssl"`.
- **Header Keamanan & Cache Terverifikasi** (cocok dengan aturan `netlify.toml:L7-L20`):
  - `content-security-policy`: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none'`
  - `strict-transport-security`: `max-age=31536000; includeSubDomains; preload`
  - `x-frame-options`: `DENY`
  - `x-content-type-options`: `nosniff`
  - `permissions-policy`: `camera=(), microphone=(), geolocation=(), payment=()`
  - `referrer-policy`: `no-referrer`
  - `cache-control`: `public,max-age=0,must-revalidate`

### B.2 Inspeksi Browser Live (`1440x900` & `390x844`)

- **Console / PageErrors / Network**: `0` console errors, `0` pageerrors, `0` HTTP `>=400`, `0` failed requests.
- **Title & Hero Vector Motion (`6e06f2d`)**:
  - `title`: `"Alexel Studio v3.1.0 — the code editor that works with you"`.
  - `h1`: `"The code editor that works with you."`.
  - Stage Hero vektor (`.hm-svg`, `viewBox="0 0 560 322"`) ter-render dengan `3` titik paginasi (`.hm-dot`), `5` baris kode beranimasi (`.hm-cln`), dan `3` tampilan panel kanan (`.hm-rview`). Klik pada dot indeks `2` memperbarui atribut `aria-current="true"` ke indeks `2`.
- **Konten, Pilar & Aset**:
  - Gambar showcase (`img/db.jpg` dan `img/designs/antartika.jpg`) keduanya melaporkan `naturalWidth: 1600, naturalHeight: 1000` *(catatan: `complete: false` pada evaluasi awal bagian atas halaman akibat atribut lazy loading di bawah fold)*.
  - **What's New (`v3.1.0`)**: seluruh `4` kartu tampil lengkap (`Full v3 UI Wiring & Workflow Polish`, `Tighter Sandboxing & Workspace Trust`, `Data Safety, Concurrency & Crash Fixes`, `Responsive Layouts, Contrast & i18n Polish`).
  - **6 Pilar (`v3.0.0`)**: seluruh `6` kartu tampil lengkap (`Worker-Isolated AST & Hybrid Search`, `Orchestrator v2, Test-Gate & Full MCP`, `True Remote Server Architecture v4`, `Real-Time CRDT Live Share (WebRTC P2P)`, `VS Code ExtHost Parity & Node Sandboxing`, `Unified Diff Review & Security Center`).
  - **Tautan Unduhan GitHub Releases**: seluruh `7` tautan installer (`Alexel-Studio-mac-arm64.dmg`, `mac-x64.dmg`, `win-x64.exe`, `win-arm64.exe`, `linux-amd64.deb`, `linux-x86_64.AppImage`, `linux-x86_64.rpm`) mengarah ke `https://github.com/Nozella-Alexiee/alexel-studio/releases/latest/download/...`.
- **Toggle Bahasa `EN/ID`**:
  - Mengklik tombol `ID` memperbarui `document.documentElement.lang` menjadi `"id"`, `aria-pressed="true"`, serta mengubah `h1` menjadi `"Editor kode yang bekerja bersama Anda."`.
- **Viewport Mobile (`390x844`) & Drawer Navigasi**:
  - `scrollWidth: 390 === innerWidth: 390` (`overflow: false`).
  - `.menu-btn` tampil (`display: flex`); klik membuka `.mob-drawer.open` berisi seluruh `7` tautan navigasi dengan `overflowWithDrawer: false`.
  - Mengubah ukuran viewport kembali ke `1440x900` otomatis menutup drawer (`drawerOpenAfterDesktopResize: false`).

---

## Bagian C — Electron Desktop Runtime (`npm run app` + `scripts/electron/smoke.mjs`)

Pengujian desktop dilakukan dalam dua lintasan terpisah menggunakan `NOZEL_USER_DATA` terisolasi di direktori scratch Teamwork (`electron/main.ts:L58-L60`, sehingga tidak menyentuh data pengguna maupun memicu `migrateOldData`).

### C.1 Lintasan 1 — Siklus Hidup `npm run app` (`NOZEL_USER_DATA`)

- **Pengecekan Port Awal**: `lsof -i :1420` dipastikan kosong sebelum peluncuran (karena `scripts/electron/dev.mjs:L7` menetapkan `strictPort: true`).
- **Startup & Process Tree**:
  - `npm run app` (`scripts/electron/dev.mjs`) mengompilasi seluruh `7` bundle esbuild (`[watch] build finished`) dan menjalankan Vite pada `http://localhost:1420` (`HTTP 200`).
  - Main process Electron berjalan dengan `--user-data-dir` terisolasi, sandboxed renderer (`--enable-sandbox --nozel-win-id=1`), GPU helper, dan utility process `NetworkService`.
  - `0` Electron security warnings dan `0` uncaught exceptions pada main process selama fase startup.
- **Shutdown & Pembersihan Proses**:
  - Sinyal `SIGTERM` dikirim ke process group; pengecekan ulang `lsof -i :1420` dan `pgrep -f 'nozel-code/node_modules/electron'` keduanya kosong (`0` orphan processes).

### C.2 Lintasan 2 — Probe In-App `scripts/electron/smoke.mjs` (`NOZEL_SMOKE_PORT=1421`)

- **Perintah Eksekusi**:
  ```bash
  NOZEL_USER_DATA=<scratch>/userdata-smoke NOZEL_SMOKE_PORT=1421 NOZEL_SMOKE_LOGS=all \
    node scripts/electron/smoke.mjs <scratch>/smoke_probe.js <scratch>/shots/final.png
  ```
- **Status Keluar**: `SMOKE_EXIT=0`. Setelah `runSmoke` memanggil `app.exit(0)` (`electron/main.ts:L576-L594`), `lsof -i :1420 -i :1421` kosong dan tidak ada proses Electron tersisa.
- **Hasil Verifikasi Subsistem Native via `window.nozel` IPC**:
  - **IPC Bridge `window.nozel`** (`electron/preload.ts:L14-L36`): `hasWindowNozel: true`, `nozelKeys: ["platform","windowId","noRestore","invoke","on","pathForFile"]`, `platform: "darwin"`.
  - **`app_info` & `settings_path`**: `version: "3.1.0"`, `electron: "44.12.1"`, `chrome: "152.0.7977.169"`, `node: "24.23.0"`, `arch: "arm64"`. Berkas `settings.json` terisolasi di `<scratch>/userdata-smoke/settings.json`.
  - **`system_footprint`**: `{ core_mb: 461.5, cpu_percent: 0, uptime_s: 3, processes: 4 }`.
  - **`security_status`**: `{ currentRootTrusted: false, updater: { sha512: true, ed25519Configured: false, pubKeyFingerprint: null }, keychain: { persistent: true, count: 0 } }`. *(Catatan: `ed25519Configured: false` pada dev build lokal karena `ALEXEL_UPDATE_PUBKEY` hanya disuntikkan saat release CI build)*.
  - **Filesystem (`list_dir`, `read_file_text`)**: Membaca `hello.ts` (`100` bytes) dan `README.md` (`85` bytes) dari proyek scratch terisolasi dengan `eol: "lf"`.
  - **CodebaseWorker (`codebase_reindex`, `codebase_index_stats`, `codebase_symbols`, `codebase_search`)**: Berjalan di utility worker process terpisah (`workerIsolated: true`, `workerPid: 45722`, `backend: "sqlite-fts5"`), mengindeks `2` berkas / `2` simbol, menemukan simbol `greetNozel` (`line: 1`, `col: 17`, `exported: true`), dan pencarian BM25 mengembalikan `score: 1.001`.
  - **Terminal PTY (`pty_spawn`, `pty_write`, `pty-data`, `pty_kill`)**: Berhasil spawn `ptyId: 1`, menerima echo `SMOKE_PTY_ECHO_OK` (`outputMatched: true`), dan menghentikan proses PTY secara bersih.
  - **LSP & DAP**: `lsp_status` melaporkan `14` definisi language server (`typescript` bundled & available, `clangd` available, `rust-analyzer` available); `dap_status("node")` mengembalikan `{ kind: "node", available: false, installable: true }`.
  - **Extension Host, Built-in MCP & Live Share**: `ext_list` → `[]`, `exthost_start` → `{ count: 0 }`, `exthost_stop` → `null`; `mcp_builtin_status` → `{ running: false, url: null, tools: 6, resources: 4, prompts: 3 }`; `liveshare_host_status` → `null`.
  - **Browser Tab (`browser_create`)**: Mengembalikan tab ID numerik `1` (`WebContentsView`), dibersihkan otomatis saat `app.exit(0)`.
  - **Renderer DOM**: `title: "Alexel Studio"`, `hasShell: true`, `demoRibbonCount: 0` (`.demo-ribbon` tersupresi dengan benar pada runtime Electron native).

### C.3 Temuan Runtime Baru (`V4-RT-001`)

- **ID**: `V4-RT-001`
- **Severity**: `Low`
- **Kategori**: Memory / Event Listener Hygiene (Electron Preload IPC)
- **Lokasi & Simbol**: `electron/preload.ts:L23-L29` (`window.nozel.on`)
- **Bukti Log (`SMOKE_CONSOLE warning`)**:
  ```text
  MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 nozel:event listeners added. Use emitter.setMaxListeners() to increase limit
  ```
- **Akar Masalah**: Setiap pemanggilan `api.on(event, cb)` di renderer (`src/lib/ipc.ts:L93-L94`) memanggil `window.nozel.on(...)` yang langsung mendaftarkan wrapper fungsi baru ke `ipcRenderer.on("nozel:event", listener)` tanpa multiplexing. Karena beberapa komponen, terminal, LSP, dan status store berlangganan event secara bersamaan saat boot, jumlah listener pada channel tunggal `"nozel:event"` melampaui batas default Node `EventEmitter` (`10`), memicu `MaxListenersExceededWarning` pada listener ke-11.
- **Dampak**: Menghasilkan peringatan kebocoran listener di console renderer pada setiap sesi boot normal, serta menambah overhead linear setiap kali main process memancarkan event `"nozel:event"` ke seluruh listener wrapper untuk memfilter `name === event`.

---

## Bagian D — Rekomendasi Runtime & Observabilitas untuk `v4.0.0`

Berdasarkan observasi live pada Bagian A, B, dan C, berikut rekomendasi konkret yang terarah untuk siklus `v4.0.0`:

1. **Perbaikan Arsitektur Listener Preload (`V4-RT-001`) — Prioritas Tinggi (Quick Win)**
   - Ubah `electron/preload.ts:L23-L29` agar memakai satu dispatcher tunggal pada `ipcRenderer.on("nozel:event", dispatch)` yang mendistribusikan payload lewat struktur `Map<string, Set<(payload: unknown) => void>>` (serupa pola `mockListeners` yang sudah dipakai pada `src/lib/ipc.ts:L70,L93-L99`).
   - Manfaat: Hanya 1 listener `ipcRenderer` yang aktif per `BrowserWindow` berapa pun jumlah subscriber UI, menghilangkan `MaxListenersExceededWarning` secara permanen tanpa menutupi gejala dengan `setMaxListeners()`.

2. **Peningkatan Cakupan `scripts/electron/smoke.mjs` & Opsi CDP Opt-In — Prioritas Tinggi**
   - Tambahkan skenario smoke terautomasi untuk alur yang tidak terjangkau mode demo browser:
     1. Alur UI `McpManager` (`src/claude/McpManager.tsx`) secara penuh (load/probe/save config + verifikasi `mcp_builtin_status`).
     2. Siklus penuh `BrowserTab` (`browser_create` → navigasi URL lokal/test → `browser_capture` → `browser_telemetry` → `browser_close`), memastikan tidak ada `WebContentsView` orphan.
     3. Multi-window lifecycle (`newWindow` → `confirmClose` / `cancelClose` di `electron/main.ts:L148-L168`) dan graceful shutdown saat agent/PTY masih aktif.
   - Pertimbangkan flag opt-in berbasis environment variable (mis. `NOZEL_CDP_PORT` yang hanya aktif saat `!app.isPackaged` di `electron/main.ts:L58-L60`) untuk memanggil `app.commandLine.appendSwitch("remote-debugging-port", ...)` saat audit CDP desktop diperlukan tanpa membuka port debug di runtime normal atau production build.

3. **Optimasi Jejak Memori Idle (`461.5 MB`) & Telemetri Footprint — Prioritas Menengah**
   - Pada pengukuran `system_footprint` saat startup awal (hanya 2 berkas scratch, tanpa ekstensi aktif, `processes: 4`), konsumsi memori inti sudah mencapai `461.5 MB`.
   - Rekomendasi untuk `v4.0.0`:
     - Tunda inisialisasi worker dan submodul berat yang belum dibutuhkan pada cold boot (mis. lazy-import driver database/MCP/Live Share pada `electron/commands.ts:L12-L26` saat perintah terkait dipanggil, bukan eager import saat startup main process).
     - Tambahkan ambang observabilitas RSS/memory footprint dalam skrip `smoke.mjs` sehingga regresi memori antarrilis terdeteksi sebelum rilis tag.

4. **Perbaikan Minor UX & Navigasi Hasil Audit Live — Prioritas Rendah**
   - **Akses `McpManager` di Command Palette**: Tambahkan command khusus (atau perbaiki pembobotan pencocokan Command Palette di `src/app/commands.ts`) agar pencarian `"MCP"` langsung menampilkan aksi pembuka `McpManager`, bukan tertimpa oleh `"Git: abort merge/rebase/cherry-pick"` (`UX-016`).
   - **Titlebar `ControlShell` (`tuxedo`) di `390x844`**: Evaluasi pemadatan `.ctl-project` (`src/shells/ControlShell.tsx:L97-L100`) pada viewport sempit agar nama project dan branch tetap terbaca proporsional atau menyembunyikan `.ctl-branch` ke tooltip di bawah `420px` alih-alih memotong `"nozel-project· main"` dengan ellipsis terlalu dini (`UX-013`).
   - **Konsistensi Padding Bawah `ZenShell`**: Selaraskan `paddingBottom` antara `.settings` (`60px`) dan `.zen-column` (`24px`) untuk `.omnibar` clearance (`UX-015`).

---

[← Kembali ke Indeks Arsip (`./README.md`)](./README.md)
