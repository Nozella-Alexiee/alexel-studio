# 01 — Arsitektur & Backend Deep-Dive (`electron/`)

- **Versi Baseline**: `v3.1.0` (commit `6e06f2d`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Analisis arsitektur mendalam pada direktori `electron/` (**157 file**, **47.606 baris** `.ts`), 7 bundle produksi `dist-electron/*.cjs`, *build/packaging fuses* (`scripts/electron/build.mjs`, `scripts/electron/afterPack.mjs`), seluruh 6 domain subsistem backend, matriks batas keamanan & *Workspace Trust*, analisis monolit/*coupling*, serta rekomendasi arsitektural `v4.0.0` yang menjaga kecepatan *local-first* tanpa *over-engineering*.
- **Indeks Arsip**: [README.md](./README.md) | **Dokumen Terkait**: [03-dependensi-build-dan-tes.md](./03-dependensi-build-dan-tes.md) · [04-audit-bug-dan-regresi.md](./04-audit-bug-dan-regresi.md) · [06-roadmap-dan-rekomendasi-v4.md](./06-roadmap-dan-rekomendasi-v4.md)

---

## 1. Ringkasan Arsitektur & Profil Kuantitatif Backend

Backend desktop Alexel Studio berjalan di atas **Electron `44.12.1`** dengan arsitektur *multi-process* yang memisahkan *main process* (`dist-electron/main.cjs`, `684.1kb`), *isolated preload* (`preload.cjs` `744b` & `browserPreload.cjs` `640b`), serta 4 *worker* / *child process* khusus (`exthost.cjs` `116.4kb`, `codebaseWorker.cjs` `48.9kb`, `extractor.cjs` `10.4kb`, `stdioWorker.cjs` `2.0kb`) sesuai definisi `entries` di `scripts/electron/build.mjs:L22-L34`.

Hasil pengukuran langsung pada commit `6e06f2d` menunjukkan:
- **Total ukuran kode backend**: `157` file `.ts` / `47.606` baris di bawah `electron/` (mencakup kode produksi dan unit test `electron/**/*.test.ts`).
- **Baseline kualitas saat ini**: `npm run typecheck` (`0` error), `npm run lint` (`0` error), `npm test` (`105 passed | 1 skipped | 0 failed` dari `106` file test; `662 passed | 10 skipped` dari `672` kasus uji), dan `npm run build` (`exit 0`, menghasilkan `dist-electron/` berukuran `884K`).
- **Status verifikasi 85 temuan backend `v3.0.0`/`v3.1.0`**: `76` `verified`, `5` `partial`, dan `4` `regressed` — termasuk **1 regresi arsitektural *Critical*** (`V4-BE-001`: `scopedSessionKey` di `electron/agents/index.ts:L243-L244`) yang memblokir seluruh agen AI dan *checkpoints* pada jendela aplikasi nyata (`windowId >= 1`).

### 1.1 Inventarisasi Modul Terbesar, Risiko Monolit & Coupling

Pengukuran `wc -l` pada seluruh `electron/` mengungkap bahwa sebagian besar kompleksitas dan risiko *tight coupling* terkonsentrasi pada segelintir modul monolit (11 file produksi teratas menyumbang **12.374 baris** atau **~26,0%** dari total baris `electron/`):

| Modul | Baris | Peran Utama | Analisis Risiko Monolit & Coupling |
|---|---:|---|---|
| `electron/agents/byok.ts` | 3.008 | Provider BYOK (OpenAI, Anthropic, Gemini, Ollama), *tool runner*, kebijakan izin, sesi JSONL, `/compact`, sub-agen | **Monolit ekstrem (~6,3% total `electron/`)**. Menggabungkan *HTTP SSE streaming client*, *shell guard* (`DANGEROUS_CMD_RE`), tool FS (`Read`/`Edit`/`Write`/`Glob`/`Grep`/`Bash`), *permission store*, *diagnostics cache*, dan *session persistence* dalam satu berkas. |
| `electron/agents/mcp.ts` | 1.145 | Klien & manajer MCP (`stdio`, `http`, `sse`), *gallery install*, *project rules*, ACP bridge, *client pool* | Menggabungkan resolusi rahasia keychain, penggabungan konfigurasi global/proyek, *connection pool lifecycle*, dan 3 protokol transport. |
| `electron/exthost/host.ts` | 1.094 | Proses anak Extension Host, *sandbox hook* CJS/ESM, *provider router*, lifecycle aktivasi ekstensi | Menyatukan proteksi keamanan level V8/Node (`Module._load`, `Module.registerHooks`, `Error.prepareStackTrace`/`getCallSites`), graf aktivasi, dan 20+ handler RPC UI/LSP/DAP. |
| `electron/codebaseDb.ts` | 1.074 | Penyimpanan SQLite (`node:sqlite`) FTS5 + AST + *vector cosine scan* | Menyatukan migrasi skema, tokenizer kode, pemulihan WAL korup, *batch indexing*, dan pemindaian *embedding* dalam satu kelas `CodebaseStore`. |
| `electron/exthost/types.ts` | 951 | Implementasi tipe `vscode.*` (`Position`, `Range`, `Uri`, `Diagnostic`, `CancellationToken`, dll.) | Besar namun kohesif sebagai lapisan model domain (*data types*). |
| `electron/git.ts` | 826 | Operasi Git CLI, parser `status`/`log`/`diff`/`blame`, *interactive rebase* | Menggabungkan wrapper CLI *hardened*, manajemen skrip sementara rebase, serta belasan parser teks output Git. |
| `electron/commands.ts` | 757 | Registry IPC tunggal `buildCommands` untuk seluruh `nozel:invoke` | **Single choke point** seluruh *trust boundary* (`requireTrusted`, `ctxOf(w)`, `winIdOf(w)`). Kelalaian satu handler (seperti `remote_server_*` pada `L517-L525`) langsung membuka celah lintas-jendela. |
| `electron/checkpoints.ts` | 739 | Shadow Git repository per *turn* agen AI, `observe()`, `checkpointRestore()` | Terikat erat pada format `run_id` agen (`ID_RE`) dan parser stream JSON milik Claude/BYOK. |
| `electron/extensions.ts` | 730 | Katalog Open VSX, *VSIX zip-bomb guard*, `extractor` worker, server aset `nozelext://` | Menggabungkan klien HTTP Open VSX, ekstraksi ZIP, cache NLS i18n, dan penyaji aset lokal (`extAsset`/`extReadFile`). |
| `electron/main.ts` | 713 | Bootstrap Electron, registry `WindowCtx`, router `nozel:invoke`, 4 *custom protocol*, teardown proses | Mengatur seluruh lifecycle jendela dan pembersihan global (`stopWindowProcesses`, `stopAllProcesses`), serta hook uji `runSmoke`. |
| `electron/browser.ts` | 707 | `WebContentsView` tab browser terisolasi, telemetri console/network, DOM inspect, *dialog flood guard* | Terikat langsung ke `BrowserWindow`, partisi sesi `persist:browser`, dan injeksi overlay inspeksi. |

*(Modul berukuran sedang–besar lainnya: `search.ts` `692`, `remote.ts` `684`, `liveShare.ts` `672`, `github.ts` `651`, `agents/codex.ts` `644`, `claude.ts` `642`, `agents/acp.ts` `628`, `codebaseIndex.ts` `611`, `db/index.ts` `604`, `util.ts` `572`, `exthost/api-parity.ts` `546`, `agents/antigravity.ts` `545`, `exthost/sandbox.ts` `527`, `exthost/manager.ts` `515`, `codebaseAst.ts` `513`, `testRunner.ts` `506`, `managedServers.ts` `499`.)*

---

## 2. Deep-Dive 6 Domain Subsistem Backend

### 2.1 Main Process Core, IPC Bridge & Protokol Kustom

Lapisan inti *main process* dirancang di atas prinsip *zero nodeIntegration* di renderer dan satu pintu IPC tervalidasi:

1. **Bootstrap & Multi-Window (`electron/main.ts`)**:
   - **Single-instance & isolasi uji**: `gotSingleInstanceLock` (`main.ts:L69-L72`) mengunci instance tunggal dan menangani `open-file` (`L596-L610`) serta `second-instance` (`L612-L628`). Di build non-packaged (`TEST = !app.isPackaged`), `NOZEL_USER_DATA` mengarahkan `app.setPath("userData", ...)` (`L58-L60`) dan melewati `migrateOldData` (`L696`).
   - **`WindowCtx` & WebPreferences**: `createWindow` (`main.ts:L430-L572`) mengalokasikan `winId = ++nextWinId` (dimulai dari `1` di `L432`) dan menyimpan state per jendela pada `windows: Map<number, WindowCtx>` dan `byWindow: WeakMap<BrowserWindow, WindowCtx>` (`L84-L85`). Setiap `BrowserWindow` mewajibkan `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webviewTag: false`, serta menginjeksi `--nozel-win-id=${winId}` (`L451-L460`).
   - **Navigasi & Cleanup Lifecycle**: `will-navigate`, `will-redirect`, `setWindowOpenHandler`, dan `will-attach-webview` (`L492-L517`) memblokir navigasi keluar origin tepercaya (`isTrustedSender`, `L225-L240`) dan meneruskan tautan `http(s):` ke `shell.openExternal`. Reload main-frame (`did-start-navigation`, `L489-L491`) atau penutupan jendela (`closed`, `L550-L562`) memicu `stopWindowProcesses(wCtx)` (`L636-L652`), sedangkan `will-quit` memicu `stopAllProcesses()` (`L654-L676`).
   - **Normalisasi Path Windows**: `toUiPaths` (`main.ts:L99-L109`) menyeragamkan separator `\` menjadi `/` dan huruf drive kapital untuk UI, sambil mengecualikan kunci konten (`CONTENT_KEYS`), perintah baca isi (`CONTENT_CMDS`), dan event mentah (`RAW_EVENTS`) di `L95-L97`.

2. **Preload Bridge (`electron/preload.ts`) & IPC Whitelist (`electron/commands.ts`)**:
   - `preload.ts:L14-L36` hanya memaparkan objek `window.nozel` (`platform`, `windowId`, `noRestore`, `invoke`, `on`, `pathForFile`) via `contextBridge.exposeInMainWorld`, tanpa membocorkan `ipcRenderer` mentah atau API Node.
   - `ipcMain.handle("nozel:invoke", ...)` (`main.ts:L242-L260`) memvalidasi 4 lapisan sebelum eksekusi: (a) `e.senderFrame === e.sender.mainFrame`, (b) `isTrustedSender(e.senderFrame.url)` (memastikan `app://nozel` atau `DEV_URL` dev), (c) `byWindow.has(win)`, dan (d) `Object.hasOwn(commands, cmd)` untuk mencegah *prototype pollution* (`constructor`/`toString`).
   - `buildCommands` (`commands.ts:L59-L756`) menjadi katalog perintah tunggal dengan helper `ctxOf(w)`, `winIdOf(w)`, dan `requireTrusted(w, dir, action)` (`L60-L67`).

3. **Empat Protokol Kustom (`electron/main.ts:L62-L67, L262-L352`)**:
   - `app://nozel` (`serveApp`, `L263-L282`): menyajikan aset `dist/` dengan cek traversal leksikal terhadap `RENDERER_DIR`, header `X-Content-Type-Options: nosniff`, dan CSP ketat (`L41-L54`, termasuk `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self' ws: wss:`, `frame-src nozelpreview: nozelweb:`).
   - `nozelext://icons` (`L284-L311`): menyajikan aset tema ikon ekstensi lewat `extAsset` (`extensions.ts:L716-L730`) dengan CSP `sandbox` khusus SVG (`L305-L307`). **Temuan `V4-SEC-002`**: `extAsset` dan `extReadFile` (`extensions.ts:L705-L730`) masih memakai `path.normalize` tanpa `realpathSync`/`isRealPathWithin`.
   - `nozelweb://` (`L313-L325`): menyajikan sumber daya *webview* ekstensi terisolasi melalui `resolveWebview` (`exthost/webviews.ts`) dengan origin per ekstensi+jendela (`w<sha256>-<winId>`) dan CSP injeksi *nonce*.
   - `nozelpreview://` (`L326-L351`, `electron/preview.ts:L82-L120`): menyajikan pratinjau HTML/PDF yang dibatasi ke `s.root` dan `s.extraRoots` per `winId`, mendukung *live unsaved overrides* (`setOverride`), serta validasi magic header `%PDF-` (`preview.ts:L114`). **Temuan `V4-SEC-006`**: `resolvePreview` (`preview.ts:L91-L95`) memanggil `fs.statSync(p)` sebelum menolak prefix UNC (`//` atau `\\`) dan sebelum cek batas folder (`isPathWithin` di `L100`). **Temuan `V4-PERF-006`**: `preview.ts:L112` dan `exthost/webviews.ts:L201` membaca berkas secara sinkron via `fs.readFileSync` tanpa batas ukuran.

4. **Security Center, Secrets, Store, FS, Watcher, History, Checkpoints, IDE Bridge, Sync & Projects**:
   - **Security & Trust (`electron/security.ts`)**: `getSecurityStatus` (`L124-L155`) mengagregasi `trustedFolders`, `trustedExts`, kapabilitas ekstensi ber-kode, cakupan MCP global/proyek, status updater (SHA-512 + fingerprint Ed25519), status OS keychain, dan log audit persisten (`security-audit.json`, maks `MAX_AUDIT_ENTRIES = 200` dengan penulisan atomik `0o600` di `L84-L96`).
   - **Secrets (`electron/secrets.ts`)**: `setSecret`/`getSecret` (`L45-L69`) mengenkripsi kredensial via Electron `safeStorage` (Keychain macOS / DPAPI Windows / `libsecret` Linux) ke `userData/secrets.json` (`mode: 0o600`), atau jatuh ke `memory` Map in-process jika enkripsi OS tidak tersedia.
   - **Store (`electron/store.ts`)**: `storeLoad`/`storeSave` (`L13-L26`) membatasi kunci ke `ALLOWED_STORE_KEYS` (`settings`, `session`, `recents`, `profiles`) dan menjaga migrasi satu kali dari folder lama (`Nozel Code` / Tauri `com.nozel.code` via `migrateOldData`, `L57-L61`).
   - **File Operations & Time-Travel (`electron/fsOps.ts`, `electron/history.ts`)**: `fsOps.ts` membatasi baca teks ke `MAX_TEXT_BYTES = 8 MiB` dengan deteksi biner dan dekoder UTF-8 `fatal: true` (`L9, L61-L82`), penulisan atomik, antrean serial `restoreQueues` pada `restoreDeleted`, serta *snapshot* sebelum tulis/hapus ke `history.ts` (`MAX_SNAPSHOTS_PER_FILE = 80`, `MAX_BYTES_PER_FILE = 24 MiB`, dengan filter `isSensitiveFilePath` di `history.ts:L67-L70`).
   - **Watcher (`electron/watcher.ts`)**: menggunakan `@parcel/watcher` (FSEvents native di macOS) dengan slot per jendela (`slots`, `L26`), token generasi anti-race (`watchProject`/`unwatch`, `L35-L95`), debounce `100–5000ms`, pengabaian direktori berisik (`NOISY`, `L8`), dan memicu pembaruan inkremental `updateCodebaseFiles(root, changed)` (`L54`).
   - **Checkpoints (`electron/checkpoints.ts`)**: memelihara *shadow Git repo* per turn agen AI, menyalin berkas sebelum modifikasi (`observe`), melakukan validasi symlink per komponen via `isRealPathWithin` (`L26-L140, L420-L690`), serta mendukung `checkpointRestore`.
   - **IDE Bridge (`electron/ide.ts`)**: menjalankan server WebSocket JSON-RPC lokal di `127.0.0.1` dengan *lockfile* di `~/.claude/ide/*.lock` (`L16, L69-L90`), token otentikasi `timingSafeEqual`, pembersihan lockfile mati (`cleanStaleLocks`, `L19-L47`), pembatasan path ke workspace, dan timeout `OPEN_DIFF_TIMEOUT_MS = 10 * 60_000` (`L67`).
   - **Encrypted Sync (`electron/sync.ts`)**: mengekspor/impor `settings.json`, `profiles.json`, serta global *skills/commands* dengan redaksi rekursif field rahasia (`SENSITIVE_KEY_RE`, `L33-L46`), enkripsi opsional AES-256-GCM + `scryptSync` (`L48-L82`), dan transport file / GitHub Gist / private Git repo. *(Temuan `V4-BE-005`: `syncPushGit`/`syncPullGit` di `L315-L340` belum memakai argumen Git hardened `-c core.hooksPath=/dev/null -c core.fsmonitor=false`.)*
   - **Project Discovery (`electron/projects.ts`)**: `discoverProjects` (`L60-L85`) memindai folder kerja umum (`BASES`, `L18`) dan sengaja menghindari `Desktop`/`Documents`/`Downloads` agar macOS tidak memicu dialog izin TCC saat startup.

---

### 2.2 Workers & Codebase Intelligence

Untuk menjaga *main process* tetap responsif dan tidak membeku pada repositori besar, Alexel Studio memindahkan operasi berat ke proses terisolasi melalui abstraksi `electron/worker.ts`:

- **Worker Abstraction (`electron/worker.ts` & `electron/stdioWorker.ts`)**:
  - `forkIpcWorker` (`worker.ts:L85-L155`) dan `spawnNodeStdioWorker` (`L161-L245`) memilih `Electron.utilityProcess.fork()` saat berjalan di Electron (menghindari ketergantungan pada `ELECTRON_RUN_AS_NODE=1` yang dinonaktifkan oleh Electron Fuses produksi!) dan melakukan *fallback* ke `child_process.fork`/`spawn` di lingkungan Node/Vitest.
  - `stdioWorker.ts:L1-L91` menjembatani server `--stdio` (seperti TypeScript LSP dan Gemini ACP) di dalam `utilityProcess` (yang tidak memiliki `stdin` pipe bawaan) dengan memetakan `postMessage({ t: "stdin", data })` ke *virtual* `PassThrough` stream pada `process.stdin` (`L19-L57`).
  - **Celah `V4-BE-002`**: pada cabang `utilityProcess`, `worker.ts:L116-L123` dan `L228-L232` hanya memanggil `child.kill()`, tanpa memakai `killTree(child.pid)` sehingga sub-proses cucu berisiko menjadi *orphan process*.
- **VSIX Extractor (`electron/extractor.ts`)**:
  - Dijalankan sebagai proses anak (`dist-electron/extractor.cjs`) untuk mengekstrak VSIX berukuran besar (`extractCode`, `L22`) dan menjadwalkan `setTimeout(() => process.exit(0), 20)` setelah `parentPort.postMessage` (`L11-L20`) agar pesan IPC selesai terkirim sebelum proses berakhir.
- **Codebase Intelligence (`codebaseIndex.ts`, `codebaseWorker.ts`, `codebaseDb.ts`, `codebaseAst.ts`, `codebaseEmbeddings.ts`)**:
  - `codebaseIndex.ts:L1-L110` bertindak sebagai *facade* di *main process* yang mendelegasikan pengindeksan penuh, pembaruan file inkremental dari `watcher.ts`, pencarian FTS5/hybrid, simbol workspace, dan *call-hierarchy* ke `codebaseWorker.cjs` (`codebaseWorker.ts`), dengan *fallback* in-process `CodebaseStore` jika worker belum tersedia (mis. saat unit test). **Temuan `V4-SEC-009`**: `cacheDir()` (`codebaseIndex.ts:L97-L100`) saat `customUserDataDir` kosong memakai `path.join(os.tmpdir(), "alexel-codebase-index")` tanpa sufiks `-${uid}` dan `mode: 0o700`.
  - `codebaseWorker.ts:L30-L76` mengelola cache LRU `MAX_OPEN_STORES = 8` dan menyerialisasikan tugas *background embedding* melalui `embedQueue`.
  - `codebaseDb.ts` memanfaatkan `node:sqlite` bawaan Node 22+ dengan `PRAGMA busy_timeout = 5000`, *batching* `INDEX_BATCH_SIZE = 100`, batas term FTS5 (`MAX_FTS_TERMS = 32`), pemulihan error korup WAL yang terisolasi, serta pencocokan vektor L2-normalized (*dot product*).
  - `codebaseAst.ts` menggunakan `bundled-typescript` untuk mengekstrak simbol dan *call-graph* TS/JS (dibatasi `MAX_SYMBOLS_PER_FILE = 250`, `MAX_CALLS_PER_FILE = 600`, `L33-L34`), ditambah *structural fallback* untuk Python, Go, Rust, PHP, Java/C++, dan Markdown.
  - `codebaseEmbeddings.ts` menyediakan klien *hybrid embeddings* offline (`ollama`, `onnx`) maupun cloud BYOK (`openai`, `voyage`, `gemini`) dengan proteksi `redirect: "error"`, penyisipan kunci Gemini di header `x-goog-api-key`, `sanitizeEmbeddingError`, dan *fallback* otomatis ke SQLite FTS5 BM25 + AST bila layanan embedding tidak aktif.

---

### 2.3 Subsistem AI Agents & MCP

Subsistem agen dirancang sebagai modul opsional yang menstandarkan 5 *driver* ke dalam satu format stream JSON (`agent-event` / `agent-done`) di `electron/agents/index.ts`:

- **Router & 5 Driver (`agents/index.ts`, `claude.ts`, `byok.ts`, `codex.ts`, `acp.ts`, `antigravity.ts`)**:
  - `agents/index.ts` mendaftarkan driver `claude`, `codex`, `antigravity`, `acp`, dan `byok`, membungkus `Ctx` lewat `withCheckpoints` (`L222-L241`) untuk memantau setiap baris event bagi *checkpoint* otomatis.
  - **`claude.ts`**: integrasi Claude Code CLI (`claudeDetect`, `claudeSessionSend`, `claudeSessionWarm`, `claudeOnce`, `findExtensionBundledClaude` yang wajib melewati cek `isTrustedExtension`).
  - **`agents/byok.ts` (`3.008` baris)**: provider LLM *Bring Your Own Key* & lokal (OpenAI-compatible, Anthropic, Gemini, Ollama), dilengkapi *SSE stream parser*, proteksi SSRF (`isSafeByokUrl`, `redirect: "error"`), *tool runner* (`Bash`, `Read`, `Edit`, `Write`, `Glob`, `Grep`), `DANGEROUS_CMD_RE` (`L94-L130`), `checkPermissionPolicy`, penyimpanan histori `.jsonl`, `/compact` (`byokCompact`), dan *read-only sub-agent*.
  - **`agents/codex.ts`, `agents/acp.ts`, `agents/antigravity.ts`**: integrasi OpenAI Codex (`app-server`), Gemini/ACP CLI (`tokenizeAcpCommand` tanpa `shell: true`), dan Antigravity (`agyOnce`, `agyInput`, `agySend`).
- **Critical Architecture Flaw (`V4-BE-001`) — `scopedSessionKey` Mismatch**:
  - Untuk mengisolasi sesi antar jendela (`[BE-B2a-007]`), `agents/index.ts:L243-L244` mendefinisikan `scopedSessionKey(winId, key)` yang menghasilkan string `"w1:<key>"` saat `winId >= 1` (`main.ts:L432`), lalu meneruskannya ke `d.send()` (`L268`) dan fungsi `*Warm()` (`L249-L260`).
  - Namun seluruh 5 driver memvalidasi `key` dengan regex `/^[A-Za-z0-9-]{1,80}$/` (tanpa karakter `:`): `claude.ts:L229,347,380`, `byok.ts:L87,2432,2478,2558`, `codex.ts:L113,411,449`, `acp.ts:L340,401`, `antigravity.ts:L367,398`. Akibatnya, pada jendela Electron nyata (`windowId >= 1`), **seluruh panggilan `agentSend` melempar `"Sesi tidak valid."` dan `agentWarm` gagal**.
  - Selain itu, `beginTurn(w, key, ...)` (`agents/index.ts:L267`) mengirim `key` mentah, sedangkan `withCheckpoints` (`L228-L234`) mengirim `run_id = "w1:<key>"` yang ditolak oleh `ID_RE` di `checkpoints.ts:L26`; serta `byokCompact` (`byok.ts:L2478-L2479`) memakai kunci sesi `"1:<key>"` alih-alih `"1:w1:<key>"`. (Unit test tidak menangkap ini karena mock `Ctx` memakai `windowId: 0`/`undefined`).
- **Orchestrator, Arena & Worktree (`orchestrator.ts`, `arena.ts`, `worktree.ts`)**:
  - Menjalankan multi-agen secara paralel pada Git worktree terisolasi di `userData/worktrees` dengan kunci mutex `withRepoMergeLock` (`worktree.ts:L150-L261`), pewarisan trust `isTrustedWorkspaceOrWorktree`, integrasi *Test-Gate* sebelum merge (`runWorktreeTestGate`, `runArenaTestGate`), serta batas retensi `MAX_RETAINED_COMPLETED_RUNS = 50`.
- **FIM Ghost Complete (`agents/fim.ts`)**:
  - Mendukung native FIM (Ollama `/api/generate`, Codestral `/fim/completions`) dan *instruction FIM*, dengan `AbortController` per jendela/request, timeout default `3500ms` (`L39`), batas konteks (`MAX_PREFIX_CHARS = 4000`, `MAX_SUFFIX_CHARS = 1500`), serta pengecekan `isSensitiveFimFile` (`realpathSync` terhadap `isSensitiveFilePath`).
- **MCP Client, Built-in MCP, Queue, Memory, Skills & Installer**:
  - `agents/mcp.ts`: mengelola transport `stdio`, `http`, dan `sse`, instalasi dari galeri (`installMcpFromGallery`), `resolveServerEnv` untuk pointer `"secret:mcp:..."`, serta aturan proyek (`.alexel/rules`). **Temuan `V4-SEC-007`**: `mcpServersForAcp`, `connectHttpMcp`, dan `connectSseMcp` (`mcp.ts:L319,522,611`) belum menerapkan `resolveServerEnv` ke `server.headers`.
  - `agents/builtinMcp.ts`: server MCP internal + HTTP loopback `127.0.0.1` ber-token `timingSafeEqual`, blokir header `Origin`, dan 6 tool inti (`ide_diagnostics`, `ide_symbol_search`, `ide_call_hierarchy`, `ide_codebase_search`, `ide_test_results`, `ide_run_tests`) di `L30-L95`.
  - `agents/queue.ts`, `memory.ts`, `skills.ts`, `skillPacks.ts`, `install.ts`: mengelola antrean tugas, memori proyek persisten, *custom skills*, verifikasi *skill packs* (`isRealPathWithin` + anti-symlink), serta instalasi paket agen npm.

---

### 2.4 LSP, DAP, Runner, Test Runner, Managed Servers, Git/GitHub, Search & PTY

Lapisan fondasi IDE lokal Alexel Studio berdiri pada 9 modul berikut:

- **LSP (`electron/lsp.ts`) & Managed Servers (`electron/managedServers.ts`)**:
  - `lsp.ts` menjalankan `typescript-language-server` terbundel (`SERVERS`, `L24-L27`), `clangd` sistem, serta `TOOL_SERVERS` dan `MANAGED` dari `managedServers.ts` (Pyright, Ruff, Intelephense, `gopls`, `rust-analyzer`, dll. dengan verifikasi SHA-256 dan ekstraksi `unzipSync` berbatas).
  - Server berbasis Node `--stdio` dijalankan lewat `spawnNodeStdioWorker` (`lsp.ts:L10`), memvalidasi kepemilikan `winId`, dan membatasi frame `MAX_LSP_FRAME_BYTES = 32 MiB` serta `MAX_LSP_HEADER_BYTES = 64 KiB` (`L94-L95`).
- **DAP (`electron/dap.ts`)**:
  - Mendukung 4 adapter (`lldb`, `node` via unduhan `js-debug` v1.140.0 ber-SHA-256 di `L23-L27`, `python` dengan filter stub WindowsApps di `L58-L70`, dan `go` Delve), wajib *Workspace Trust*, dan menyisipkan pemisah `--` di `buildForDebug` (`L325-L341`). **Temuan `V4-SEC-009`**: `buildForDebug` (`dap.ts:L337`) menulis biner debug ke nama file deterministik di `os.tmpdir()` bersama tanpa subdirektori `0o700`.
- **Smart Run (`electron/runner.ts`) & Built-in Test Runner (`electron/testRunner.ts`)**:
  - `runner.ts` mendeteksi target dari `package.json`, `Cargo.toml`, `Makefile`, `composer.json`, `go.mod`, `deno.json`, `docker-compose`, serta menangani perbedaan *quoting* PowerShell (`psQuote`) vs POSIX (`shellQuote`) dan venv Python lokal (`pythonFor`, `L48-L65`). **Temuan `V4-SEC-009`**: `tempBin` (`L89`) juga menaruh biner sementara `nozel-run-*` langsung di root `os.tmpdir()`.
  - `testRunner.ts` mendukung Vitest, Jest, Pytest, Go, dan Cargo dengan pemisah `--` dan parser JSON hardened (`L415-L466`). **Temuan `V4-BE-005`**: akumulasi `stdout`/`stderr` (`L441-L446`) belum memiliki batas ukuran maksimum (risiko OOM jika suite sangat berisik), dan `activeRuns` menggunakan `root` mentah tanpa `path.resolve(root)`.
- **Git & GitHub (`electron/git.ts`, `electron/github.ts`)**:
  - `git.ts` menjalankan CLI `git` dengan argumen pengaman `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, validasi ref (`validRef`), `interactive rebase`, serta `requireTrusted` pada seluruh command mutatif/remote (`commands.ts:L144-L189`). **Temuan `V4-PERF-005`**: `gitDiffBranch` (`git.ts:L674-L697`) men-spawn hingga 100 proses `git diff` berurutan per berkas alih-alih satu panggilan batch.
  - `github.ts` mengelola OAuth device/web flow, token di `secrets.ts`, `askpass.cmd` Windows, dan REST API. **Temuan `V4-SEC-008`**: 6 fungsi fallback `gh` CLI (`ghPrList`, `ghPrView`, `ghPrDiff`, `ghIssueList`, `ghIssueView`, `ghPrComment` di `github.ts:L415-L650`) mengeksekusi `gh` di `cwd: dir` tanpa mengecek `isTrustedWorkspace`.
- **Search (`electron/search.ts`)**:
  - Memanfaatkan biner `ripgrep` ter-bundle (`vendor/ripgrep`) dengan *fallback* walker Node (`walkFiles` maks `MAX_FILES = 60_000`, `MAX_SEARCH_FILE_BYTES = 2 MiB`, `MAX_MATCHES = 3000`, menghormati `.gitignore`/`.ignore` dan `HEAVY_DIRS`, `L13-L72`), serta fungsi `replaceInFiles` dengan *snapshot* ke `history.ts`.
- **PTY Terminal (`electron/pty.ts`)**:
  - Membungkus `node-pty` (dengan perbaikan izin `chmod 0o755` untuk `spawn-helper` macOS di `L40-L46` dan pemuatan unpacked `app.asar.unpacked` untuk ConPTY Windows di `L28-L35`), *batching* output ~8ms agar IPC tidak banjir, pengawasan ConPTY hang 6 detik di Windows (`L116-L119`), injeksi `applyExtensionEnvCollections(ctx.windowId, ...)` (`L106`), serta target WSL/Container (`PtyTarget`, `L75-L100`).

---

### 2.5 Built-in DevTools & Kolaborasi (`db/*`, `http.ts`, `docker.ts`, `containers.ts`, `browser.ts`, `jupyter.ts`, `remote*`, `liveShare.ts`)

- **Database Client (`electron/db/*`)**:
  - Mendukung 5 engine: SQLite (berbasis worker), PostgreSQL (`pg` + `pg-cursor`), MySQL (`mysql2`), MongoDB (`mongodb`), dan Redis (`ioredis`), dilengkapi `risk.ts` (analisis risiko query mutatif/destruktif multi-dialek), `loose.ts` (normalisasi JSON longgar), `detect.ts` (auto-deteksi `.env`/compose), proteksi injeksi formula CSV (`csvCell`), serta transaksi rollback otomatis pada `editRow`.
  - **Celah yang ditemukan di `HEAD`**:
    1. `V4-SEC-004` (`[BE-B4-004]` *regressed*): `splitUrlPassword` (`db/index.ts:L38-L48`) gagal memisahkan password pada URI multi-host atau karakter khusus karena hanya mengandalkan `new URL()`, dan `saveConnection` (`L61-L81`) tidak membersihkan secret lama ketika `host`/`port`/`url` berubah tanpa input password baru.
    2. `V4-BE-004` (`[BE-B4-010]` *partial/regressed*): `mysql.ts:L68` membocorkan seluruh skema server saat memakai URI (karena `config.database` bernilai `undefined`), dan `postgres.ts:L43-L47` tidak membungkus `cursor.close()` di dalam `try ... finally` serta tidak memiliki mutex serialisasi query per koneksi.
    3. `V4-BE-003` (`[BE-B4-007]` *partial*): ketiga driver SQL (`postgres.ts:L42,81`, `mysql.ts:L78`, `sqlite.ts:L141`) memanggil `splitStatements`/`isReadQuery` tanpa meneruskan argumen `dialect`.
    4. `V4-PERF-005`: `exportQuery` (`db/index.ts:L526`) mengalokasikan hingga `1_000_000` baris ke heap sekaligus via `driver.query()` sebelum streaming ke file.
- **HTTP Client (`electron/http.ts`)**:
  - Memblokir redirect ke alamat privat/loopback/link-local/metadata (`isPrivateRedirectTarget`, `L152-L199`), melucuti header sensitif saat redirect lintas-origin, menyensor secret (termasuk varian `encodeURIComponent`) pada respons/error (`redact`), dan menghitung ulang status `trusted` di main process (`commands.ts:L573-L582`) sebelum mengizinkan akses secret atau `bodyFile`.
- **Docker & Containers (`electron/docker.ts`, `electron/containers.ts`)**:
  - `docker.ts` berinteraksi melalui CLI `docker` (tanpa mengakses `/var/run/docker.sock` secara langsung), mengenali container DB (`DB_IMAGES`, `L58-L63`), dan dapat menyambungkan container ke panel Database dengan menyimpan password langsung ke `secrets.ts` di main process.
  - `containers.ts` menyediakan dukungan WSL (`wsl.exe -l -q` UTF-16LE parser, `resolveWslUncPath`, `L33-L71`) dan Devcontainer Lite (`.devcontainer/devcontainer.json` via `isRealPathWithin` + *trust-gated* `startDevcontainer`).
- **Embedded Browser (`electron/browser.ts`, `electron/browserPreload.ts`)**:
  - Menggunakan `WebContentsView` terisolasi (`persist:browser`), *dialog flood protection* (`DIALOG_FLOOD_MAX`, `AbortController`), validasi token untuk *Inspect Element for AI* (`browserPreload.ts:L12-L17`), dan penangkapan telemetri console/network yang dihubungkan ke *AI Browser Bridge* (`commands.ts:L69-L95`).
- **Jupyter (`electron/jupyter.ts`)**:
  - Mengelola server & kernel Jupyter lokal dengan cek *Workspace Trust* (`assertTrustedRoot`), pelacakan `winIds`, timeout `fetch`, serta `DELETE` kernel saat WS error atau jendela ditutup (`stopWindowJupyter`).
- **Remote SSH & True Remote Server v4 (`remote.ts`, `remoteServer.ts`, `remoteDaemonSource.ts`)**:
  - `remote.ts` menyediakan SSH lite via `ControlMaster` OpenSSH sistem, deteksi konflik *mtime* (`RemoteConflictError`, `L39-L49`), dan SSH port forwarding (`-L`).
  - `remoteServer.ts` + `remoteDaemonSource.ts` mem-bootstrap daemon Node v4 di atas `ssh`, `wsl.exe`, `docker exec`, atau `local` via `-e` base64 (`buildRemoteDaemonTransport`, `remoteServer.ts:L43-L80`) dengan RPC `fs.*`, `watch.*`, `proc.*`, dan `exec`.
  - **Celah `V4-SEC-005` (High)**: seluruh handler `remote_server_*` di `commands.ts:L517-L525` tidak memvalidasi kepemilikan `winIdOf(w)` terhadap `session.windowId` maupun *Workspace Trust* / pembatasan root di `remoteDaemonSource.ts`.
- **Live Share (`electron/liveShare.ts`)**:
  - Mengimplementasikan `LiveShareRelayServer` berbasis WebSocket (`ws`) dengan batas payload `2 MiB`, `ws.on("error")`, verifikasi `safeTokenEqual(room.hostSecret, hostSecret)`, otorisasi `sender.role === "host"` pada `doc.snapshot`, pencocokan versi `baseVersion === doc.version` di `applyDocChanges`, serta pembatasan jumlah peer/dokumen/terminal/review/komentar.

---

### 2.6 Extension Host, Node Sandbox, Compatibility & Auto-Updater

- **Extension Host & Node Sandbox (`electron/exthost/*`, `extensions.ts`, `extCompat.ts`)**:
  - `ExtHostManager` (`exthost/manager.ts`) menjalankan `dist-electron/exthost.cjs` via `forkIpcWorker`, mendukung 7 kanal *API parity* (`exthost/api-parity.ts`: SCM, Comments, Debug dengan rollback `startDebugging`, Terminal `EnvironmentVariableCollection`, Authentication GitHub dengan cek `runningExtIds` + `network` capability + dialog persetujuan di `manager.ts:L68-L174`).
  - `exthost/host.ts` (`L212-L533`) dan `exthost/sandbox.ts` (`L17-L527`) menutup 8 vektor bypass Node yang diaudit sebelumnya (CJS `Module._load`/`createRequire`, ESM `Module.registerHooks`, `process.getBuiltinModule`/`binding`/`dlopen`, `worker_threads`, `__alexelVscode`, `openAsBlob`), serta mengotorisasi `workspace.fs`/`executeTask`/`open*` dengan `requireCapability(hc, ext, ...)`.
  - **Temuan Kritis/High Sandbox & Lifecycle pada `HEAD`**:
    1. `V4-SEC-001` (`[BE-B5-006]` *regressed*): `manager.ts:L289` masih menyuntikkan `NOZEL_WEBVIEW_SECRET: webviewSessionSecret()` ke `env` proses Extension Host, sehingga ekstensi manapun dapat menghitung `ownerHost()` ekstensi lain.
    2. `V4-SEC-003`: `process.env` belum dibungkus `Proxy` berizin `"env"` di `host.ts`, dan `process.kill`/`process.exit`/`process.abort` masih terbuka bagi ekstensi nol-kapabilitas.
    3. `V4-BE-002`: `host.ts:L1087-L1093` belum memasang `parentPort.on("close", () => process.exit(0))` untuk mode `utilityProcess`, dan `manager.ts:L401-L426` tidak melakukan eskalasi `killTree`/`SIGKILL` saat timeout `1500ms`.
    4. `V4-BE-006` (Low): `apisByHost` (`exthost/api.ts:L261-L271`) meng-cache closure ke `LoadedExt` lama bila `init` dipanggil ulang in-process.
  - `extensions.ts` + `extCompat.ts` menangani pencarian Open VSX, klasifikasi kompatibilitas (`classifyManifest` `full`/`partial`/`host`/`none`, `extCompat.ts:L82-L91`), *zip-bomb guard* (`boundedFilter`), instalasi atomik per kunci `(extRoot, id)` dengan rollback backup (`installLocks`, `extensions.ts:L360-L418`), serta pembersihan cache NLS.
- **Auto-Updater & Packaging Fuses (`update.ts`, `updateFeed.ts`, `updater.ts`, `scripts/electron/afterPack.mjs`)**:
  - `update.ts` mengecek rilis terbaru GitHub via `api.github.com` dengan komparator semver `compareSemver`/`newerThan` (`L32-L59`).
  - `updateFeed.ts` mem-parsing `latest*.yml` (`parseFeed`), memilih installer OS/arch (`pickInstaller`: NSIS `.exe`, macOS `.zip`, Linux `AppImage`), dan memverifikasi tanda tangan Ed25519 atas isi mentah feed melalui kunci publik tersemat `__ALEXEL_UPDATE_PUBKEY__` (`verifyFeedSignature`, `L93-L108`).
  - `updater.ts` memverifikasi SHA-512 installer, memvalidasi hash manifest `.app` hasil ekstrak (`hashBundleAsync`/`hashBundleSync`), menjaga `scheduled.stageDir`, dan menerapkan pembaruan saat `app.on("quit")` (`main.ts:L630`).
  - `scripts/electron/afterPack.mjs:L13-L28` mengunci Electron Fuses pada binary produksi: `RunAsNode: false`, `EnableCookieEncryption: true`, `EnableNodeOptionsEnvironmentVariable: false`, `EnableNodeCliInspectArguments: false`, `OnlyLoadAppFromAsar: true`, dan `EnableEmbeddedAsarIntegrityValidation` saat signed.

---

## 3. Matriks Batas Keamanan & Workspace Trust

| Batas Kepercayaan / Permukaan Serangan | Mekanisme Pengaman yang Ada (`HEAD`) | Celah / Temuan Aktif (`v4.0.0`) |
|---|---|---|
| **Renderer ↔ Main Process (`nozel:invoke`)** | `contextIsolation`, `sandbox`, `nodeIntegration: false`, cek `senderFrame === mainFrame`, `isTrustedSender`, `Object.hasOwn(commands, cmd)` (`main.ts:L242-L260`) | Tidak ada pada router inti; **namun** `commands.ts:L517-L525` (`remote_server_*`) gagal memvalidasi `winId` pemilik sesi (`V4-SEC-005`). |
| **Workspace Trust (Untrusted Folder)** | `requireTrusted` pada Git mutatif & worktree (`commands.ts:L144-L189, L384-L405`), LSP/DAP/Runner, Jupyter (`jupyter.ts`), HTTP secrets/bodyFile (`commands.ts:L573-L582`), DB/MCP/Built-in MCP | `github.ts:L415-L650` menjalankan fallback `gh` CLI di `cwd: dir` tanpa `isTrustedWorkspace` (`V4-SEC-008`); `remote_server_connect` tanpa trust/root scoping (`V4-SEC-005`). |
| **Protokol Kustom & Path/Symlink Containment** | `app://` cek `RENDERER_DIR`; `nozelext://` CSP SVG sandbox; `nozelweb://` origin terpisah per ekstensi; `checkpoints.ts` & `skills.ts` pakai `isRealPathWithin` | `extensions.ts:L705-L730` (`extReadFile`/`extAsset`) tanpa `realpathSync` (`V4-SEC-002`); `preview.ts:L91-L95` panggil `statSync` sebelum blokir UNC & containment (`V4-SEC-006`). |
| **Extension Host Node Sandbox** | `exthost/sandbox.ts` + `host.ts` (CJS/ESM hooks, blokir `dlopen`/`binding`/`worker_threads`, capability check di `api-workspace.ts` & `authenticationApi`) | `NOZEL_WEBVIEW_SECRET` bocor ke `env` child process (`V4-SEC-001`); `process.env` & `process.kill`/`exit`/`abort` belum diblokir untuk ekstensi nol-kapabilitas (`V4-SEC-003`). |
| **Credential Storage & Redaction** | `secrets.ts` (`safeStorage` `0o600`), `http.ts` (`redact` termasuk `encodeURIComponent`), `sync.ts` (`SENSITIVE_KEY_RE` + AES-256-GCM) | `db/index.ts:L38-L81` bocor password URI multi-host & gagal hapus secret saat ganti host (`V4-SEC-004`); `mcp.ts:L319,522,611` tidak mendekripsi `server.headers` (`V4-SEC-007`). |
| **Temp Files & Child Process Lifecycle** | `util.ts` (`killTree`, `childEnv` hapus `ELECTRON_RUN_AS_NODE`/`LD_PRELOAD`/`DYLD_INSERT_LIBRARIES`), `codebaseDb.ts` pakai `-${uid}` | `codebaseIndex.ts:L99`, `dap.ts:L337`, `runner.ts:L89` masih menulis di `/tmp` bersama tanpa folder `0o700` (`V4-SEC-009`); `utilityProcess` tidak pakai `killTree` & `parentPort.on("close")` (`V4-BE-002`). |

---

## 4. Rekomendasi Arsitektural Konkret untuk `v4.0.0`

Seluruh rekomendasi disusun untuk menjaga Alexel Studio tetap **minimalis, cepat, dan *local-first*** — memecah monolit hanya di titik yang menurunkan risiko regresi dan beban kognitif, tanpa membuat hierarki abstraksi berlebihan:

1. **Perbaikan Blokir Rilis (`P0`) — Kontrak `scopedSessionKey` (`V4-BE-001`)**:
   - Pisahkan `windowId` dari validasi `rawKey` pengguna atau gunakan skema `w<winId>-<rawKey>` yang valid di `VALID_KEY`/`ID_RE` di seluruh 5 driver (`claude`, `byok`, `codex`, `acp`, `antigravity`), `checkpoints.ts` (`beginTurn`/`observe`/`endTurn`), dan `byokCompact` — diikuti uji integrasi end-to-end yang memakai `Ctx` dengan `windowId: 1` (bukan `0`/`undefined`).
2. **Modularisasi Bedah pada 3 Monolit Teratas (Tanpa Over-Engineering)**:
   - **Pecah `electron/agents/byok.ts` (`3.008` baris → 4 modul kohesif)**:
     1. `byokTools.ts`: tool runner (`Bash`/`Read`/`Edit`/`Write`/`Glob`/`Grep`) + `DANGEROUS_CMD_RE` + `checkPermissionPolicy` + *read-only sub-agent*.
     2. `byokProviders.ts`: adapter HTTP/SSE untuk OpenAI, Anthropic, Gemini, Ollama + SSRF guard `isSafeByokUrl`.
     3. `byokSessions.ts`: persistensi `.jsonl`, `byokCompact`, dan migrasi histori.
     4. `byok.ts`: orkestrator *turn loop* ramping (~400–600 baris).
   - **Pecah `electron/agents/mcp.ts` (`1.145` baris → 3 modul)**: `mcpConfig.ts` (load/merge, `resolveServerEnv` untuk `env` **dan** `headers`, gallery), `mcpTransports.ts` (`stdio`, `http`, `sse`), dan `mcp.ts` (pool & public API).
   - **Pecah `electron/exthost/host.ts` (`1.094` baris)** dengan memisahkan *runtime capability shim* (`process.env` Proxy, `process.kill`/`exit`/`abort` guard, `parentPort.on("close")`) ke `exthost/sandbox.ts` agar seluruh batasan Node terkonsentrasi di satu tempat.
3. **Hardening Keamanan & Isolasi Multi-Window (`P1`)**:
   - Cabut `NOZEL_WEBVIEW_SECRET` dari `env` Extension Host (`exthost/manager.ts:L289`); resolusi `ownerHost` cukup dilakukan di main process dan dikirim lewat pesan `init`.
   - Wajibkan `winIdOf(w)` pada semua API `remoteServer.ts` dan *Workspace Trust* + root scoping di `remoteDaemonSource.ts` (`V4-SEC-005`).
   - Seragamkan penggunaan `isRealPathWithin` (`extensions.ts`), blokir UNC sebelum `statSync` (`preview.ts`), `isTrustedWorkspace` pada `gh` CLI (`github.ts`), dan direktori temp `0o700` per user (`codebaseIndex.ts`, `dap.ts`, `runner.ts`).
   - Perbaiki `splitUrlPassword` fallback multi-host serta hapus `secretKey` saat host koneksi DB berubah (`db/index.ts`).
4. **Optimasi Performa *Local-First* & Stabilitas Resource (`P2`)**:
   - **DB & Git Throughput**: tambahkan cursor/batch streaming pada `Driver` agar `db/index.ts:exportQuery` tidak mematerialisasi 1 juta baris di RAM, perbaiki `mysql.ts` URI schema scope + `try...finally` cursor `postgres.ts` + argumen `dialect` ke `risk.ts`, dan gabungkan `gitDiffBranch` (`git.ts:L674-L697`) menjadi satu spawn `git diff` tunggal.
   - **Protokol & Child Process**: ganti `fs.readFileSync` di `preview.ts` dan `exthost/webviews.ts` dengan pembacaan asinkron / streaming berbatas ukuran agar main thread tetap instan; pasang `killTree` untuk seluruh cabang `Electron.utilityProcess` di `worker.ts` dan timeout `exthost/manager.ts`; batasi buffer output `testRunner.ts` dan gunakan `gitHardenedArgs` pada `sync.ts`.
