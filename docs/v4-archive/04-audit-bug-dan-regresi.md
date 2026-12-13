# 04 — Audit Bug, Verifikasi Baseline v3 & Regresi `v4.0.0`

- **Versi Baseline**: `alexel-studio@3.1.0` (commit `6e06f2d` pada branch `main`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Verifikasi sistematis terhadap seluruh `207` temuan unik + `17` temuan live UI/UX (`UX-001..UX-017`) pada baseline `RINGKASAN_BUG_DAN_PERBAIKAN_v3.md`, serta katalog lengkap temuan baru, regresi, celah keamanan, bottleneck performa, isu dependensi/packaging, dan *tech debt* untuk perencanaan rilis `v4.0.0`.
- **Dokumen Indeks**: [Kembali ke Manifest & Ringkasan Eksekutif](./README.md) | **Dokumen Terkait**: [01-arsitektur-dan-backend.md](./01-arsitektur-dan-backend.md) · [02-frontend-ui-dan-performa.md](./02-frontend-ui-dan-performa.md) · [03-dependensi-build-dan-tes.md](./03-dependensi-build-dan-tes.md) · [05-audit-runtime-live-dan-electron.md](./05-audit-runtime-live-dan-electron.md) · [06-roadmap-dan-rekomendasi-v4.md](./06-roadmap-dan-rekomendasi-v4.md)

---

## Bagian 1 — Verifikasi Sistematis Baseline `v3.0.0` / `v3.1.0` (`RINGKASAN_BUG_DAN_PERBAIKAN_v3.md`)

Baseline `RINGKASAN_BUG_DAN_PERBAIKAN_v3.md` mencatat **`207` temuan kode/audit unik** (`85` Backend, `109` Frontend Code, `13` Live UI/UX unik) serta **`17` isu live UI/UX** (`UX-001..UX-017`, termasuk `4` item yang digabung ke Frontend Code). Seluruh item tersebut diverifikasi ulang langsung terhadap source code dan runtime `HEAD` (`6e06f2d`).

### 1.1 Tabel Rekonsiliasi Status Baseline (`207` Item Unik + `17` Live UI/UX)

| Domain / Tingkat Keparahan | Total Unik | `verified` | `partial` | `regressed` | Catatan Verifikasi di `HEAD` (`6e06f2d`) |
|---|---:|---:|---:|---:|---|
| **Backend — Critical** | 17 | 17 | 0 | 0 | Seluruh 17 item inti terverifikasi utuh. |
| **Backend — High** | 34 | 26 | 4 | 4 | **Partial**: `[BE-B2b-012]`, `[BE-B4-007]`, `[BE-B5-008]`, `[BE-B5-009]`. **Regressed**: `[BE-B2a-007]`, `[BE-B4-004]`, `[BE-B4-010]` *(sebagian)*, `[BE-B5-006]`. |
| **Backend — Medium** | 23 | 23 | 0 | 0 | Seluruh 23 item terverifikasi *(celah lintas-jendela baru pada `remoteServer` dicatat sebagai `V4-SEC-005`)*. |
| **Backend — Low** | 11 | 10 | 1 | 0 | **Partial**: `[BE-B2b-018]` (`utilityProcess.kill()` tanpa `killTree`). |
| **Subtotal Backend** | **85** | **76** | **5** | **4** | **9 item butuh tindak lanjut** (`76 + 5 + 4 = 85`). |
| **Frontend Code — Critical** | 8 | 8 | 0 | 0 | Seluruh 8 item inti terverifikasi utuh. |
| **Frontend Code — High** | 39 | 36 | 1 | 2 | **Partial**: `[FE-F3-004]`. **Regressed**: `[FE-F5b-003]`, `[FE-F5b-005]`. |
| **Frontend Code — Medium** | 50 | 50 | 0 | 0 | Seluruh 50 item terverifikasi utuh. |
| **Frontend Code — Low** | 12 | 12 | 0 | 0 | Seluruh 12 item terverifikasi utuh. |
| **Subtotal Frontend Code** | **109** | **106** | **1** | **2** | **3 item butuh tindak lanjut** (`106 + 1 + 2 = 109`). |
| **Live UI/UX — High** | 4 | 4 | 0 | 0 | `UX-001`, `UX-002`, `UX-004`, `UX-005` terverifikasi live (`localhost:1420`). |
| **Live UI/UX — Medium** | 7 | 7 | 0 | 0 | `UX-006`, `UX-007`, `UX-009`, `UX-010`, `UX-011`, `UX-012`, `UX-014` terverifikasi live. |
| **Live UI/UX — Low** | 2 | 2 | 0 | 0 | `UX-015`, `UX-017` terverifikasi live *(catatan minor padding Zen `.settings` vs `.zen-column` di `UX-015`)*. |
| **Subtotal Live UI/UX (Unik)** | **13** | **13** | **0** | **0** | Plus `4` item merged (`UX-003`, `UX-008`, `UX-013`, `UX-016`) terverifikasi live di Track A4 (`17/17` `UX-001..UX-017`). |
| **TOTAL UNIK BASELINE v3** | **207** | **195** | **6** | **6** | **12 item (`6 partial`, `6 regressed`)** menjadi input langsung katalog `v4.0.0`. |

---

### 1.2 Rincian Lengkap Item `partial` (`6`) dan `regressed` (`6`) pada `v3.1.0` (`6e06f2d`)

Seluruh 12 temuan baseline yang belum sepenuhnya bertahan atau mengalami regresi di `HEAD` (`6e06f2d`) dijelaskan berikut ini dengan bukti `path:line` dan simbol:

#### A. Backend `regressed` (`4`) & `partial` (`5`)

1. **`[BE-B2a-007]` — `regressed` (High → Regresi `Critical` `V4-BE-001`)**
   - **Lokasi & Simbol**: `electron/agents/index.ts:L243-L244,L249-L271` (`scopedSessionKey`, `agentWarm`, `agentSend`), `electron/claude.ts:L229,L347,L380`, `electron/agents/byok.ts:L87,L2432,L2478-L2480,L2558`, `electron/agents/codex.ts:L113,L411,L449`, `electron/agents/acp.ts:L340,L401`, `electron/agents/antigravity.ts:L367,L398`, `electron/checkpoints.ts:L26` (`ID_RE`), `electron/main.ts:L432` (`nextWinId`).
   - **Mengapa Gagal / Drift**: Untuk mengisolasi sesi antar jendela, `scopedSessionKey(winId, key)` menyisipkan prefiks `"w1:"` ketika `winId >= 1`. Namun seluruh 5 driver agen dan `checkpoints.ts` memvalidasi `key`/`run_id` dengan regex ketat tanpa karakter `:` (`/^[A-Za-z0-9-]{1,80}$/`). Akibatnya di jendela Electron nyata (`windowId >= 1`), setiap `agentSend` melempar `"Sesi tidak valid."`, seluruh `agentWarm` gagal, `withCheckpoints` gagal mencocokkan `beginTurn(key)` vs `observe("w1:"+key)`, dan `byokCompact` tidak menemukan sesi aktif.

2. **`[BE-B4-004]` — `regressed` (High → `V4-SEC-004`)**
   - **Lokasi & Simbol**: `electron/db/index.ts:L38-L48` (`splitUrlPassword`), `electron/db/index.ts:L61-L81` (`saveConnection`), `electron/db/index.ts:L215-L220` (`testConnection`).
   - **Mengapa Gagal / Drift**: `splitUrlPassword` hanya memanggil `new URL(url)` dan langsung mengembalikan `{ url }` pada blok `catch` (`L46`) tanpa regex fallback untuk URI multi-host (mis. `mongodb://user:pass@h1:27017,h2:27017/db` atau karakter password khusus). Selain itu, `saveConnection` (`L61-L81`) tidak memeriksa perubahan `host`/`port`/`url` seperti `testConnection` (`L215-L220`) dan tidak menghapus `secretKey(id)` lama saat host diubah tanpa password baru.

3. **`[BE-B4-010]` — `regressed` *(sebagian)* (High → `V4-BE-004` & `V4-PERF-005`)**
   - **Lokasi & Simbol**: `electron/db/drivers/mysql.ts:L66-L75` (`schema`), `electron/db/drivers/postgres.ts:L43-L47,L85` (`runOne`, `query`), `electron/db/index.ts:L147,L526` (`makeDriver`, `exportQuery`).
   - **Mengapa Gagal / Drift**: Meskipun perbaikan `sqlite.ts` (`L101-L116,L157-L162`) bertahan, tiga komponen lain gagal/tertinggal: (a) `makeDriver` (`db/index.ts:L147`) meneruskan `{ uri }` tanpa `database`, sehingga `mysql.ts:L68` (`config.database ? ... : skip`) selalu mengeksekusi cabang `skip` dan membocorkan seluruh skema server; (b) `postgres.ts:L43-L47` tidak membungkus `cursor.close()` dalam `try ... finally` dan `query()` (`L85`) tanpa mutex serialisasi koneksi; (c) `exportQuery` (`db/index.ts:L526`) tetap memanggil `driver.query(text, { limit: 1_000_000 })` yang mematerialisasi hingga 1 juta baris ke heap RAM sebelum streaming ke disk.

4. **`[BE-B5-006]` — `regressed` (High → `V4-SEC-001`)**
   - **Lokasi & Simbol**: `electron/exthost/manager.ts:L289` (`ExtHostManager.doStart`), `electron/exthost/webviews.ts:L10-L21,L185` (`ownerHost`), `electron/main.ts:L313-L324` (`nozelweb://`).
   - **Mengapa Gagal / Drift**: Header `ACAO: *` pada `nozelweb://`, `localResourceRoots: []`, dan blokir UNC di `webviews.ts:L185` sudah terverifikasi, **tetapi** `manager.ts:L289` masih menyuntikkan `NOZEL_WEBVIEW_SECRET: webviewSessionSecret()` ke environment child process Extension Host sehingga ekstensi mana pun dapat menghitung `ownerHost()` milik ekstensi lain.

5. **`[BE-B2b-012]` — `partial` (High → `V4-SEC-009`)**
   - **Lokasi & Simbol**: `electron/codebaseDb.ts:L95-L101`, `electron/codebaseIndex.ts:L97-L100` (`cacheDir`).
   - **Mengapa Drift**: Batching `INDEX_BATCH_SIZE = 100` dan batas FTS5 (`MAX_FTS_TERMS = 32`) di `codebaseDb.ts` bertahan, **tetapi** `codebaseIndex.ts:L99` masih menggunakan fallback `path.join(os.tmpdir(), "alexel-codebase-index")` tanpa sufiks `-${uid}` dan izin `0o700`.

6. **`[BE-B4-007]` — `partial` (High → `V4-BE-003`)**
   - **Lokasi & Simbol**: `electron/db/risk.ts`, `electron/db/drivers/postgres.ts:L42,L81`, `electron/db/drivers/mysql.ts:L78`, `electron/db/drivers/sqlite.ts:L141`.
   - **Mengapa Drift**: `risk.ts` sudah menerima parameter `dialect` untuk membatasi dollar-quoting (`$$`) ke Postgres dan backslash escape ke MySQL, **tetapi** ketiga driver SQL memanggil `splitStatements(text)` dan `isReadQuery(sql)` tanpa meneruskan argumen `"postgres"`, `"mysql"`, atau `"sqlite"`.

7. **`[BE-B5-008]` — `partial` (High → `V4-BE-002`)**
   - **Lokasi & Simbol**: `electron/exthost/manager.ts:L401-L426` (`stop`), `electron/exthost/host.ts:L1087-L1093`, `electron/worker.ts:L116-L123,L228-L232`.
   - **Mengapa Drift**: Cabang `child_process` di `worker.ts:L153` memakai `killTree`, **tetapi** pada mode produksi `Electron.utilityProcess` (`worker.ts:L116-L123,L228-L232`) dan `manager.ts:L403,L424` hanya memanggil `child.kill()` tanpa `killTree`/eskalasi `SIGKILL`, dan `host.ts:L1087-L1093` tidak memasang `parentPort.on("close", () => process.exit(0))`.

8. **`[BE-B5-009]` — `partial` (High → `V4-SEC-002`)**
   - **Lokasi & Simbol**: `electron/exthost/host.ts:L569-L576` (`resolveExtMainFile`), `electron/main.ts:L305-L307`, `electron/extensions.ts:L705-L730` (`extReadFile`, `extAsset`).
   - **Mengapa Drift**: `resolveExtMainFile` sudah memakai containment check dan `nozelext://` menyertakan CSP SVG sandbox, **tetapi** `extReadFile` (`extensions.ts:L708-L709`) dan `extAsset` (`extensions.ts:L723-L724`) masih melakukan pengecekan leksikal `path.normalize` tanpa `fs.realpathSync` / `isRealPathWithin`.

9. **`[BE-B2b-018]` — `partial` (Low → `V4-BE-002`)**
   - **Lokasi & Simbol**: `electron/codebaseIndex.ts`, `electron/worker.ts:L116-L123,L153,L228-L232` (`forkIpcWorker`, `spawnNodeStdioWorker`).
   - **Mengapa Drift**: Timer pada throw sinkron sudah dibersihkan, **tetapi** `utilityProcess.kill()` di `worker.ts:L119,L231` belum memakai `killTree(child.pid)` sehingga sub-proses cucu tetap berisiko tertinggal saat shutdown.

#### B. Frontend Code `regressed` (`2`) & `partial` (`1`)

10. **`[FE-F5b-003]` — `regressed` (High → `V4-FE-001`)**
    - **Lokasi & Simbol**: `src/env/EnvTab.tsx:L232-L236` (`EnvTab`).
    - **Mengapa Gagal / Drift**: Untuk nilai multiline (`p.value.includes("\n")`, mis. `PRIVATE_KEY`), `EnvTab.tsx:L232-L236` merender `<textarea className="input textarea mono" value={p.value} ... />` secara *plaintext* tanpa mengecek kondisi `masked` (`looksSecret(p.key) && !shown.has(p.key)`) maupun toggle Eye/EyeOff.

11. **`[FE-F5b-005]` — `regressed` (High → `V4-FE-002`)**
    - **Lokasi & Simbol**: `src/browser/BrowserTab.tsx:L23,L43-L47,L51-L74` (`BrowserTab`, `OVERLAY`).
    - **Mengapa Gagal / Drift**: Keempat bagian perbaikan v3.0.0 mengalami drift/hilang: (a) selector `OVERLAY` (`L23`) tidak menyertakan `.toasts` dan mengandung typo `.cz-suggest` (seharusnya `.ch-suggest` seperti di `src/styles/components/codebase-intelligence.css:L87`); (b) `MutationObserver` (`L47`) hanya memakai `{ childList: true, subtree: true }` tanpa `attributes: true`; (c) tidak ada pengecekan kepemilikan pane aktif (`focusedGroup`) saat dua `BrowserTab` identik dibuka di split editor; (d) `useEffect` sinkronisasi bounds (`L74`) hanya bergantung pada `[view, blocked]`, mengabaikan `b.device`/`b.inspectMode`/`b.inspected`/`b.error` sehingga memicu lag hingga 400ms.

12. **`[FE-F3-004]` — `partial` (High → `V4-FE-003`)**
    - **Lokasi & Simbol**: `src/panels/AgentArena.tsx:L71-L94,L231-L259,L581` (`mergeWinner`).
    - **Mengapa Drift**: Rehidrasi `api.arenaList()`, lock `merging`, refresh Git, dan penanganan error `!r.ok && !r.conflicts` sudah ada. **Celah tersisa**: ketika `arenaPickWinner` mengembalikan `r.conflicts === true` (`L243-L244`), `runId` dan `contenders` tetap dipertahankan sementara tombol pada kontender lain (`disabled={c.status !== "done" || merging}` di `L581`) tetap aktif dan bisa diklik saat repositori berada dalam keadaan konflik merge Git.

---

### 1.3 Verifikasi Live UI/UX (`UX-001..UX-017`) pada Runtime `http://localhost:1420` (Track A4)

Seluruh `17` item live UI/UX dari `RINGKASAN_BUG_DAN_PERBAIKAN_v3.md` (`13` unik + `4` merged) diverifikasi secara langsung menggunakan Chrome Headless CDP pada viewport `1440x900`, `860x720`, dan `390x844`:

| ID | Pemetaan Baseline | Status Live | Bukti Runtime & Catatan Track A4 (`http://localhost:1420`) |
|---|---|---|---|
| `UX-001` | `[UX-001]+[FE-F1b-005]` (High) | **Verified** | `1440x900` (`side: true, right: true`) → `390x844` (`side: false, right: false, overflow: false`) → buka panel AI di `390x844` (`rightOpen: true, scrollW: 390`) → kembali ke `1440x900` (`side: true, right: true`). |
| `UX-002` | `[UX-002]` (High) | **Verified** | `hasSideToggle: true` dan `settingsCloseVisible: true` terkonfirmasi pada `shell-aurora`, `shell-zen` (`zen`, `kawanan`), dan `shell-control` di `860x720` dan `390x844`. |
| `UX-003` | `[FE-F1b-004]+[UX-003]` (Merged) | **Verified** | `SecurityCenter` & `LiveShareModal` memfokuskan elemen internal saat dibuka (`activeInsideModal: true`) dan menutup via `Escape`. *(Catatan: saat pertama kali membuka workspace, `Tour` `<div class="tour" role="dialog">` ikut ter-mount jika belum ditutup).* |
| `UX-004` | `[UX-004]` (High) | **Verified** | Split editor `package.json` pada `860x720` menghasilkan 2 pane (`222px` dan `218px`), keduanya `hasMinimap: false`, `minimapWidth: 0`. |
| `UX-005` | `[UX-005]` (High) | **Verified** | `.btn-claude` Dashboard memakai `backgroundColor: rgb(217, 119, 87)` (`#d97757`), `color: rgb(31, 15, 8)`, dan SVG `fill="currentColor"` (`rgb(31, 15, 8)`). |
| `UX-006` | `[UX-006]` (Medium) | **Verified** | `demoInStatusBar: true` (`demoParent: "statusbar sb-studio"`) di seluruh 4 shell dan 3 viewport. |
| `UX-007` | `[UX-007]` (Medium) | **Verified** | `ReviewMode` pada `390x844`: `overflow: false` (`scrollW: 390`), `barPresent: true`, `clippedBtns: []`. |
| `UX-008` | `[FE-F1c-004]+[UX-008]` (Merged) | **Verified** | Locale EN menampilkan `"Clone Git repository…"`, `"Open file ⌘P"`, `"Search"`, `"Ask the AI agent"`, dan footer Command Palette bersih; `python3 scripts/i18n/missing.py` mencatat `0` missing keys. |
| `UX-009` | `[UX-009]` (Medium) | **Verified** | Dari `80` item Command Palette, `dupPrefixes: []` (`"API: new HTTP request"`, `"Browser: open browser tab"`). |
| `UX-010` | `[UX-010]` (Medium) | **Verified** | Klik `Start Host Session` & `Join` dengan `"not-a-valid-url"` di browser preview hanya memancarkan `toast-info` (`"Live Share requires the Alexel Studio desktop app."`), tanpa toast hijau palsu maupun `TypeError` mentah. |
| `UX-011` | `[UX-011]` (Medium) | **Verified** | `.cz-pick-btn` membuka `.cz-pop` (`popBeforeEsc: true`) dan tertutup oleh `Escape` (`popAfterEsc: false`); mengetik `@/` di Composer menutup menu file (`suggestOnAtSlash.open: false`). |
| `UX-012` | `[UX-012]` (Medium) | **Verified** | `.right-panel` selebar `368px`; `.claude-title` `"Claude Code"` `scrollW: 81 === clientW: 81` (`truncated: false`) di keempat shell pada `1440x900`. |
| `UX-013` | `[FE-F1b-010]+[UX-013]` (Merged) | **Verified** *(catatan ellipsis)* | `scrollW: 390 === innerW: 390` (`overflow: false`) di `ZenShell` dan `ControlShell`. *(Catatan minor: pada `tuxedo` di `390x844`, badge project+branch di `.titlebar` terpotong rapi dengan CSS ellipsis `"nozel-project· main"` tanpa page overflow).* |
| `UX-014` | `[UX-014]` (Medium) | **Verified** | Sidebar Extensions menampilkan input cari Open VSX, filter kategori, dan `7` item katalog pratinjau terkurasi di browser preview. |
| `UX-015` | `[UX-015]` (Low) | **Verified** *(catatan minor)* | Di `390x844`, `.settings-top` memakai `zIndex: "6"`, latar solid `rgb(31, 31, 31)`, tombol tutup terlihat, dan `overflow: false`. *(Catatan: di `ZenShell`, `.settings` tetap memakai `paddingBottom: "60px"` sementara `.zen-column` memakai `"24px"`).* |
| `UX-016` | `[FE-F1a-004]+[FE-F3-008]+[FE-F4-003]+[UX-016]` (Merged) | **Verified** | `AgentArena` menampilkan tab `["Arena", "Orchestrator v2"]`; `RemotePanel` menampilkan `"Remote Server v4"` (`hasRemoteLite: false`); `mcpBuiltinStatus` terverifikasi live di Electron (`tools: 6, resources: 4, prompts: 3`). |
| `UX-017` | `[UX-017]` (Low) | **Verified** | API `+` tanpa clipping (`clippedBtns: []`), petunjuk Vitest pada `TestsPanel`, `.ag-picker-pop` `320px`, dan Antartika `.nozi-peek-x` kontras terbaca (`rgb(214, 226, 245)`). |

---

## Bagian 2 — Katalog Temuan Baru, Regresi & Tech Debt untuk `v4.0.0`

Total ditemukan **`37` temuan aktif** (`2` **Critical**, `14` **High**, `15` **Medium**, `6` **Low**) dari hasil inspeksi kode backend (`electron/`), frontend (`src/`, `site/`), dependensi/build/CI/tes, dan runtime langsung Electron (`scripts/electron/smoke.mjs`).

> [!NOTE]
> **Disambiguasi ID Performa**: Pada laporan domain terpisah, `01-arsitektur-dan-backend.md` menamai dua temuan performa backend secara lokal sebagai `V4-PERF-001` (`exportQuery` / `gitDiffBranch`) dan `V4-PERF-002` (`readFileSync` sinkron di `preview.ts`/`webviews.ts`), sedangkan `02-frontend-ui-dan-performa.md` menggunakan `V4-PERF-001..004` untuk hotspot performa frontend. Dalam registri induk ini (dan untuk `06-roadmap` serta `README.md`), temuan performa frontend memegang ID kanonik `V4-PERF-001..004`, sementara kedua temuan performa backend didaftarkan sebagai **`V4-PERF-005`** dan **`V4-PERF-006`** dengan rujukan silang eksplisit agar seluruh ID bersifat unik 100%.

### 2.1 Ringkasan Kuantitatif Berdasarkan Severity & Domain

| Domain / Prefiks | Critical | High | Medium | Low | Total | Status Terkait Baseline v3 |
|---|---:|---:|---:|---:|---:|---|
| **`V4-BE-*`** (Backend Logic, Lifecycle & DB) | 1 | 2 | 2 | 1 | **6** | Termasuk regresi `[BE-B2a-007]`, `[BE-B4-010]` & parsial `[BE-B4-007]`, `[BE-B5-008]`, `[BE-B2b-018]`. |
| **`V4-SEC-*`** (Security, Sandbox & Trust Boundary) | 0 | 6 | 3 | 0 | **9** | Termasuk regresi `[BE-B5-006]`, `[BE-B4-004]` & parsial `[BE-B5-009]`, `[BE-B2b-012]`. |
| **`V4-FE-*`** (Frontend Bugs, State & Races) | 0 | 2 | 4 | 0 | **6** | Termasuk regresi `[FE-F5b-003]`, `[FE-F5b-005]` & parsial `[FE-F3-004]`. |
| **`V4-PERF-*`** (Startup, Bundle, Runtime & I/O Perf) | 0 | 2 | 3 | 1 | **6** | `V4-PERF-001..004` (Frontend) + `V4-PERF-005..006` (Backend). |
| **`V4-UX-*`** (Brand Craft, CSS & Website CSP) | 0 | 0 | 1 | 2 | **3** | Selaras dengan positioning minimalist, fast, local-first IDE. |
| **`V4-DEP-*`** (Dependencies, Packaging, CI/CD & Tests) | 1 | 2 | 2 | 1 | **6** | Mencakup CVE `mongodb@6.21.0`, `tar@7.5.24`, `asarUnpack`, `release.yml`, `notices`. |
| **`V4-RT-*`** (Live Electron Runtime & Preload) | 0 | 0 | 0 | 1 | **1** | Ditemukan langsung dari `SMOKE_CONSOLE` (`MaxListenersExceededWarning`). |
| **Total Temuan `v4.0.0`** | **2** | **14** | **15** | **6** | **37** | **100% terverifikasi dengan `path:line` / CLI / runtime evidence.** |

#### Distribusi Berdasarkan Kategori

| Kategori | Critical | High | Medium | Low | Total |
|---|---:|---:|---:|---:|---:|
| **Security/Trust** *(termasuk Dependency CVE & Sandbox)* | 1 | 8 | 4 | 1 | **14** |
| **Concurrency / Race & Regression** | 1 | 1 | 1 | 0 | **3** |
| **Memory/Resource Leak** | 0 | 1 | 1 | 1 | **3** |
| **Data Integrity & State Consistency** | 0 | 1 | 3 | 0 | **4** |
| **Performance Bottleneck** | 0 | 2 | 3 | 1 | **6** |
| **UI/UX, Brand Craft & Build/CI/Test Debt** | 0 | 1 | 3 | 3 | **7** |
| **Total** | **2** | **14** | **15** | **6** | **37** |

---

### 2.2 Temuan Critical (`2`)

#### `V4-BE-001` — Regresi Total Semua 5 Agen AI, Arena, Orchestrator & Checkpoints di Jendela Electron Nyata
- **ID**: `V4-BE-001`
- **Severity**: **Critical**
- **Kategori**: Concurrency / Race & Regression (Cross-Module Contract Mismatch)
- **Lokasi & Simbol**:
  - `electron/main.ts:L432` (`nextWinId` dimulai dari `1`)
  - `electron/agents/index.ts:L228-L234,L243-L244,L249-L271` (`scopedSessionKey`, `withCheckpoints`, `agentWarm`, `agentSend`)
  - `electron/claude.ts:L229,L347,L380` (`validId`, `claudeSessionSend`, `claudeSessionWarm`)
  - `electron/agents/byok.ts:L87,L2432,L2478-L2480,L2558` (`VALID_KEY`, `byokWarm`, `byokCompact`, `byokSend`)
  - `electron/agents/codex.ts:L113,L411,L449` (`validId`, `codexSend`, `codexWarm`)
  - `electron/agents/acp.ts:L340,L401` (`acpSend`, `acpWarm`)
  - `electron/agents/antigravity.ts:L367,L398` (`agySend`, `agyWarm`)
  - `electron/checkpoints.ts:L26` (`ID_RE`)
- **Bukti & Akar Masalah**:
  - Sebagai perbaikan `[BE-B2a-007]`, `electron/agents/index.ts:L243-L244` memproduksi kunci sesi terisolasi jendela melalui `scopedSessionKey(winId, key)` berformat `"w1:<key>"` saat `winId >= 1` (`main.ts:L432`), lalu mengirimkannya ke `d.send()` dan fungsi `*Warm()`.
  - Seluruh 5 driver agen (`claude`, `byok`, `codex`, `acp`, `antigravity`) memvalidasi `key` dengan regex `/^[A-Za-z0-9-]{1,80}$/` tanpa karakter `:`, sehingga langsung melempar `"Sesi tidak valid."` pada setiap jendela desktop nyata (`windowId >= 1`).
  - Selain itu, `beginTurn(w, key, ...)` (`agents/index.ts:L267`) mengirim `key` mentah sedangkan `withCheckpoints` mengirim `run_id = "w1:<key>"` yang ditolak `ID_RE` di `checkpoints.ts:L26`; dan `byokCompact` (`byok.ts:L2478-L2479`) mencari `"1:<key>"` sementara `byokWarm` mendaftarkan `"1:w1:<key>"`. Unit test lolos karena mock `Ctx` menggunakan `windowId: 0` atau `undefined`.
- **Dampak**: *Total outage* bagi seluruh sesi chat AI (`claude`, `byok`, `codex`, `acp`, `antigravity`), `Arena`, `Orchestrator`, `/compact`, dan `Checkpoints` pada aplikasi desktop Electron nyata.
- **Rekomendasi Perbaikan**: Pisahkan parameter `windowId` dari validasi `rawKey` pengguna atau gunakan skema delimiter valid (`w<winId>-<rawKey>`) yang konsisten dan lolos batas panjang `VALID_KEY`/`ID_RE` di seluruh 5 driver, `checkpoints.ts`, `byokCompact`, dan payload `run_id` renderer; tambahkan test integrasi dengan `Ctx.windowId = 1`.

#### `V4-DEP-001` — Kerentanan Critical pada Direct Production Dependency `mongodb@6.21.0`
- **ID**: `V4-DEP-001`
- **Severity**: **Critical**
- **Kategori**: Security/Trust (Dependency CVE)
- **Lokasi & Simbol**: `package.json:L29` (`"mongodb": "^6.21.0"`), `electron/db/drivers/mongo.ts:L5,L154-L254` (`mongoDriver`)
- **Bukti & Akar Masalah**:
  - Output `npm audit --json` melaporkan `mongodb` (`6.21.0`, rentan `3.3.3 - 7.9.0-dev.20261119.sha.37e6a04c`) terkena 3 advisory:
    1. `GHSA-qmhq-mh7j-xr7c` (**Critical**): Bypass validasi SRV (`mongodb+srv://`) dapat mengarahkan trafik koneksi DB ke host di luar domain yang diharapkan.
    2. `GHSA-77w5-j825-v4qm` (**High**): Penanganan timeout dapat mengekspos balasan database milik pengguna/sesi lain.
    3. `GHSA-c5cf-gf4q-92vj` (**Moderate**): Kerancuan OIDC `ENVIRONMENT` mem-bypass `ALLOWED_HOSTS` dan membocorkan bearer token.
  - `electron/db/drivers/mongo.ts:L154` mengimpor `{ MongoClient, BSON } = await import("mongodb")` pada runtime produksi.
- **Dampak**: Pengguna built-in Database Client yang terhubung via `mongodb+srv://` atau lingkungan OIDC rentan terhadap pengalihan trafik DB dan kebocoran data/token.
- **Rekomendasi Perbaikan**: Upgrade `mongodb` ke `7.10.0` (`npm install` terkontrol pada fase implementasi `v4.0.0`), verifikasi kompatibilitas `BSON.EJSON` dan tipe `Sort` di `electron/db/drivers/mongo.ts:L180`, dan jalankan `electron/db/integration.test.ts` terhadap instance MongoDB nyata.

---

### 2.3 Temuan High (`14`)

#### `V4-SEC-001` — Kebocoran `NOZEL_WEBVIEW_SECRET` ke Environment Extension Host (`[BE-B5-006]` Regressed)
- **ID**: `V4-SEC-001`
- **Severity**: **High**
- **Kategori**: Security/Trust (Sandbox / Origin Isolation Bypass)
- **Lokasi & Simbol**: `electron/exthost/manager.ts:L289` (`ExtHostManager.doStart`), `electron/exthost/webviews.ts:L10-L21` (`ownerHost`), `electron/exthost/api-window.ts:L271` (`asWebviewUri`)
- **Bukti & Akar Masalah**: `electron/exthost/manager.ts:L289` tetap menyuntikkan `NOZEL_WEBVIEW_SECRET: webviewSessionSecret()` ke dalam `env` child process Extension Host. Karena `process.env` tidak disaring di host (`V4-SEC-003`), setiap ekstensi dapat membaca rahasia tersebut dan menghitung `ownerHost(targetExtId, winId)` milik ekstensi lain untuk mengakses `nozelweb://w<hash>-<winId>/`.
- **Dampak**: Ekstensi berbahaya di host yang sama dapat memalsukan origin webview ekstensi lain dan mencuri aset lokal yang terisolasi.
- **Rekomendasi Perbaikan**: Hapus `NOZEL_WEBVIEW_SECRET` dari `env` di `ExtHostManager.doStart`; hitung `ownerHost` hanya di main process (`manager.ts:L313` sudah mengirimnya ke renderer) dan kirim hasil `host` per ekstensi lewat pesan `init` / RPC ke `api-window.ts`.

#### `V4-SEC-002` — Symlink Escape pada `extReadFile` & `extAsset` (`[BE-B5-009]` Partial/Regressed)
- **ID**: `V4-SEC-002`
- **Severity**: **High**
- **Kategori**: Security/Trust (Path / Symlink Traversal)
- **Lokasi & Simbol**: `electron/extensions.ts:L705-L711` (`extReadFile`), `electron/extensions.ts:L716-L730` (`extAsset`), `electron/main.ts:L284-L311` (`nozelext://`)
- **Bukti & Akar Masalah**: `extReadFile` (`extensions.ts:L708-L709`) dan `extAsset` (`extensions.ts:L723-L724`) hanya melakukan cek leksikal `path.normalize(path.join(dir, rel))` dan `!p.startsWith(dir + path.sep)` **tanpa `fs.realpathSync` / `isRealPathWithin`**.
- **Dampak**: Symlink di dalam folder ekstensi yang mengarah keluar `dir` (mis. `~/.ssh/id_rsa`) dapat dibaca melalui `nozelext://icons/<id>/<symlink>.svg` atau pemanggil `extReadFile`.
- **Rekomendasi Perbaikan**: Terapkan `isRealPathWithin(dir, p, false)` (berbasis `fs.realpathSync`) pada `extReadFile` dan `extAsset`, serta tolak symlink yang keluar dari `dir` dengan respons `403`.

#### `V4-SEC-003` — Extension Host: `process.env` & `process.kill`/`process.exit` Terbuka bagi Ekstensi Nol-Kapabilitas
- **ID**: `V4-SEC-003`
- **Severity**: **High**
- **Kategori**: Security/Trust (Sandbox Escape / DoS & Secret Exfiltration)
- **Lokasi & Simbol**: `electron/exthost/host.ts:L398-L533`, `electron/exthost/sandbox.ts:L154,L515-L516`, `electron/exthost/manager.ts:L288`
- **Bukti & Akar Masalah**:
  - Kapabilitas `"env"` hanya menjaga `vscode.env.clipboard`, `os.userInfo`, dan `os.networkInterfaces` (`sandbox.ts:L154,L516`); tidak ada `Proxy` pada `process.env` di `host.ts` sehingga ekstensi tanpa izin dapat langsung membaca `process.env` (termasuk token API atau `NOZEL_WEBVIEW_SECRET`).
  - `host.ts:L398-L492` memblokir `process.getBuiltinModule`, `binding`, `dlopen`, `send`, dan `parentPort.postMessage`, namun membiarkan `process.kill`, `process.exit`, dan `process.abort` tanpa atribusi `resolveCallerExt()`.
- **Dampak**: Ekstensi tanpa izin dapat mengekstrak variabel rahasia lingkungan sistem dan mematikan host bersama (`process.exit`) atau mengirim sinyal ke proses induk Electron (`process.kill(process.ppid)`).
- **Rekomendasi Perbaikan**: Terapkan allowlist `env` minimal di `manager.ts:L288`, bungkus `process.env` dengan `Proxy` yang menegakkan `requireCapability(hc, ext, "env")`, dan blokir `process.kill`/`exit`/`abort`/`chdir` bila dipanggil dari frame ekstensi.

#### `V4-SEC-004` — Password DB Multi-Host URI Plaintext & Sisa Kredensial Lintas Host (`[BE-B4-004]` Regressed)
- **ID**: `V4-SEC-004`
- **Severity**: **High**
- **Kategori**: Security/Trust (Credential Leak / Auth Confusion)
- **Lokasi & Simbol**: `electron/db/index.ts:L38-L48` (`splitUrlPassword`), `electron/db/index.ts:L61-L81` (`saveConnection`), `electron/db/index.ts:L215-L220` (`testConnection`)
- **Bukti & Akar Masalah**:
  - `splitUrlPassword` (`L38-L48`) hanya mengandalkan `new URL(url)` dan mengembalikan `{ url }` mentah di `catch` (`L46`), sehingga URI multi-host (`mongodb://user:pass@h1:27017,h2:27017/db`, `postgres://user:pass@h1,h2/db`) atau password berkarakter khusus gagal diekstrak ke keychain dan tersimpan plaintext di `db-connections.json`.
  - `saveConnection` (`L61-L81`) tidak memeriksa perubahan `host`/`port`/`url` seperti `testConnection` (`L215-L220`) dan tidak membersihkan `secretKey(id)` saat `pw === undefined`.
- **Dampak**: Password DB tersimpan plaintext di disk dan kredensial server lama dapat terkirim ke host baru saat profil koneksi disunting.
- **Rekomendasi Perbaikan**: Tambahkan fallback regex `^([a-z+]+:\/\/[^/:@#?]+:)([^@]+)(@.+)$` pada `splitUrlPassword` dan terapkan cek `hostChanged` di `saveConnection` untuk memanggil `setSecret(ctx, secretKey(id), null)` saat host berubah tanpa password baru.

#### `V4-SEC-005` — Remote Server v4 Tanpa Isolasi `windowId` & Tanpa Scoping Path/Exec di Daemon
- **ID**: `V4-SEC-005`
- **Severity**: **High**
- **Kategori**: Security/Trust (Cross-Window Privilege Escalation / Untrusted Bypass)
- **Lokasi & Simbol**: `electron/commands.ts:L517-L525` (`remote_server_*`), `electron/remoteServer.ts:L267-L338` (`listRemoteServers`, `remoteDaemonCall`, `disconnectRemoteServer`), `electron/remoteDaemonSource.ts:L203-L310`
- **Bukti & Akar Masalah**:
  - Seluruh 8 handler IPC `remote_server_*` di `commands.ts:L518-L525` tidak meneruskan `winIdOf(w)`, dan `remoteServer.ts:L267-L338` tidak memeriksa `session.windowId === winId` (meskipun `windowId` disimpan untuk cleanup).
  - `remote_server_connect` tidak memeriksa `isTrustedWorkspace` maupun membatasi operasi RPC `fs.read`/`fs.write`/`fs.rm`/`proc.spawn`/`exec` di `remoteDaemonSource.ts` terhadap root atau `isSensitiveFilePath`.
- **Dampak**: Satu jendela IDE dapat mendaftar `sessionId` SSH/Docker milik jendela lain serta membaca/menghapus berkas atau mengeksekusi perintah pada target remote jendela lain.
- **Rekomendasi Perbaikan**: Wajibkan `winId` pada seluruh fungsi `remoteServer.ts` (`s.windowId === winId`), serta tambahkan root scoping / Workspace Trust / audit log pada perintah mutatif dan eksekusi di `remoteDaemonSource.ts`.

#### `V4-SEC-006` — `preview.ts`: `fs.statSync` Dieksekusi Sebelum Penolakan UNC & Containment Check
- **ID**: `V4-SEC-006`
- **Severity**: **High**
- **Kategori**: Security/Trust (UNC / SMB NTLM Credential Leak)
- **Lokasi & Simbol**: `electron/preview.ts:L82-L103` (`resolvePreview`)
- **Bukti & Akar Masalah**: `resolvePreview` memanggil `fs.statSync(p)` (`L91-L95`) sebelum memeriksa batas folder (`isPathWithin(canon, root)` di `L100`) dan tanpa menolak prefiks UNC (`/^(?:\/\/|\\\\)/`) seperti yang sudah dilakukan di `electron/exthost/webviews.ts:L185`.
- **Dampak**: Pada Windows, URL `nozelpreview://w1//attacker.tld/share/x.png` memicu koneksi SMB keluar dari `statSync` sebelum ditolak di `L100`, berpotensi membocorkan hash NTLMv2.
- **Rekomendasi Perbaikan**: Tolak prefiks UNC (`/^(?:\/\/|\\\\)/`) dan validasi keberadaan `s?.root` serta `isPathWithin(resolveRealPath(p), ...)` sebelum memanggil `fs.statSync(p)`.

#### `V4-BE-002` — `utilityProcess` Extension Host & Worker Tidak Mematikan Child Tree / Putus `parentPort` (`[BE-B5-008]` & `[BE-B2b-018]` Partial)
- **ID**: `V4-BE-002`
- **Severity**: **High**
- **Kategori**: Memory/Resource Leak (Orphan Process Leak)
- **Lokasi & Simbol**: `electron/exthost/host.ts:L1087-L1093`, `electron/exthost/manager.ts:L401-L426` (`ExtHostManager.stop`), `electron/worker.ts:L116-L123,L228-L232` (`forkIpcWorker`, `spawnNodeStdioWorker`)
- **Bukti & Akar Masalah**:
  - `host.ts:L1087-L1093` pada cabang `if (parentPort)` tidak memasang `parentPort.on("close", () => process.exit(0))` (hanya ada di cabang fallback `child_process`).
  - `worker.ts:L116-L123,L228-L232` untuk `Electron.utilityProcess` hanya memanggil `child.kill()` tanpa `killTree`, dan `exthost/manager.ts:L401-L426` tidak melakukan eskalasi `SIGKILL`/`killTree` berbasis `child.pid` setelah timeout `1500ms`.
- **Dampak**: Language server, daemon MCP, subshell ekstensi, dan sub-proses `stdioWorker` dapat tertinggal sebagai *orphan process* saat jendela ditutup/reload atau Extension Host crash.
- **Rekomendasi Perbaikan**: Tambahkan `parentPort.on("close", () => process.exit(0))` di `host.ts:L1089`, terapkan `killTree(child.pid)` pada `worker.ts` cabang `utilityProcess`, dan panggil `killTree` saat timeout `waitExit` di `exthost/manager.ts`.

#### `V4-BE-004` — MySQL URI Schema Leak & PostgreSQL Cursor Leak (`[BE-B4-010]` Partial/Regressed)
- **ID**: `V4-BE-004`
- **Severity**: **High**
- **Kategori**: Data Integrity & Resource Leak
- **Lokasi & Simbol**: `electron/db/drivers/mysql.ts:L66-L75` (`schema`), `electron/db/index.ts:L147` (`makeDriver`), `electron/db/drivers/postgres.ts:L43-L47,L85` (`runOne`, `query`)
- **Bukti & Akar Masalah**:
  - `db/index.ts:L147` hanya mengirim `{ uri: fullUrl(c, pw) }` tanpa `database` saat koneksi menggunakan URI, sehingga `config.database` di `mysql.ts:L68` `undefined` dan memicu cabang `skip` (mengembalikan seluruh skema/tabel di server MySQL).
  - `postgres.ts:L43-L47` memanggil `cursor.read(...)` dan `cursor.close(...)` tanpa `try ... finally`, sehingga error atau timeout meninggalkan portal cursor terbuka di koneksi `pg`; selain itu `postgres.ts:L85` tidak memiliki mutex serialisasi antar query pada satu instance `Client`.
- **Dampak**: Kebocoran daftar skema lintas database pada MySQL URI serta kebocoran cursor / state korup pada sesi PostgreSQL setelah timeout/error.
- **Rekomendasi Perbaikan**: Ekstrak nama database dari URI di `mysql.ts` (atau teruskan dari `makeDriver`), bungkus `cursor.close()` dalam `try ... finally`, dan tambahkan mutex serialisasi query per koneksi di `postgres.ts`.

#### `V4-FE-001` — Nilai Multiline `.env` Tampil Plaintext Mengabaikan Masking (`[FE-F5b-003]` Regressed)
- **ID**: `V4-FE-001`
- **Severity**: **High**
- **Kategori**: Security/Trust & UI Regression
- **Lokasi & Simbol**: `src/env/EnvTab.tsx:L232-L236` (`EnvTab`)
- **Bukti & Akar Masalah**: Untuk nilai yang mengandung baris baru (`p.value.includes("\n")`, seperti `PRIVATE_KEY` PEM), `EnvTab.tsx:L232-L236` merender `<textarea className="input textarea mono" value={p.value} ... />` secara terbuka dan mengabaikan variabel `masked` (`looksSecret(p.key) && !shown.has(p.key)`) serta tombol Eye/EyeOff.
- **Dampak**: Kunci privat / sertifikat multiline di `.env` terekspos plaintext di layar meskipun mode masking rahasia aktif.
- **Rekomendasi Perbaikan**: Saat `masked` bernilai `true` pada entri multiline, tampilkan pratinjau tersamar (`•••• (N lines hidden)`) dan baru buka `<textarea>` asli ketika pengguna menekan toggle Eye/EyeOff.

#### `V4-FE-002` — Regresi `BrowserTab`: Typo `.cz-suggest`, Missing `.toasts`, Konflik Split Pane & Lag Bounds (`[FE-F5b-005]` Regressed)
- **ID**: `V4-FE-002`
- **Severity**: **High**
- **Kategori**: UI/UX & State Regression
- **Lokasi & Simbol**: `src/browser/BrowserTab.tsx:L23,L43-L47,L51-L74` (`BrowserTab`, `OVERLAY`), `src/styles/components/codebase-intelligence.css:L87`
- **Bukti & Akar Masalah**:
  1. `OVERLAY` (`L23`) tidak menyertakan `.toasts` dan mengandung typo `.cz-suggest` (kelas CSS sebenarnya `.ch-suggest` di `codebase-intelligence.css:L87`).
  2. `MutationObserver` (`L47`) tidak mengamati `{ attributes: true }`, melewatkan perubahan visibilitas overlay berbasis class/atribut.
  3. Tidak ada pengecekan kepemilikan pane aktif (`focusedGroup`) sehingga dua tab browser yang sama di split editor saling menimpa `browserBounds`.
  4. `useEffect` sinkronisasi bounds (`L74`) hanya mencantumkan `[view, blocked]` tanpa `b.device`/`b.inspectMode`/`b.inspected`/`b.error`, menyebabkan lag hingga 400ms.
- **Dampak**: `WebContentsView` native menutupi toast & popup call-hierarchy, berkonflik di split editor, dan telat menyesuaikan ukuran saat toggle mode perangkat.
- **Rekomendasi Perbaikan**: Perbaiki `.ch-suggest` + tambah `.toasts` di `OVERLAY`, tambahkan `attributes: true` dengan `attributeFilter`, batasi sync bounds ke pane aktif/terfokus, dan lengkapi dependency array `useEffect`.

#### `V4-PERF-001` — Cascade `useStore` Per Ketikan (7 Subscriber Global + 3× `JSON.stringify`)
- **ID**: `V4-PERF-001`
- **Severity**: **High**
- **Kategori**: Performance Bottleneck
- **Lokasi & Simbol**: `src/editor/documents.ts:L411` (`onUpdate`), `src/exthost/client.ts:L133,L146`, `src/exthost/commands.ts:L135`, `src/exthost/webview.ts:L185`, `src/app/menus.ts:L309`, `src/App.tsx:L146`, `src/editor/EditorGroup.tsx:L457`, `src/claude/Composer.tsx:L295`, `src/shells/common.tsx:L309,L312-L324` (`StatusBar`)
- **Bukti & Akar Masalah**: Setiap pergerakan kursor/ketikan di CodeMirror memanggil `setState({ cursor })` (`documents.ts:L411`). Mutasi ini membangunkan **7 subscriber global `useStore.subscribe(...)`**, 3 di antaranya memanggil `JSON.stringify(...)` secara sinkron (`exthost/client.ts:L133,L146`, `exthost/commands.ts:L135` yang juga memetakan `useExtensions`, `exthost/webview.ts:L185`), serta memicu re-render `Composer` (`1.000` baris via `s.cursor`) dan evaluasi `Object.values(s.problems)` / `s.terminals.filter(...)` di `StatusBar`.
- **Dampak**: Pemborosan CPU pada hot-path pengetikan yang memperburuk latensi input saat Extension Host dan banyak tab/panel aktif.
- **Rekomendasi Perbaikan**: Pindahkan `cursor` ke *micro-store* `useSyncExternalStore` terpisah (mengikuti pola `subscribeDocMeta`) dan ubah subscriber global ke `subscribeWithSelector` agar `JSON.stringify` tidak pernah berjalan saat kursor bergerak.

#### `V4-PERF-002` — Preload Chunk `actions` (`421.34 kB`) pada Welcome Screen & `[INEFFECTIVE_DYNAMIC_IMPORT]`
- **ID**: `V4-PERF-002`
- **Severity**: **High**
- **Kategori**: Performance Bottleneck
- **Lokasi & Simbol**: `src/App.tsx:L2-L7`, `src/app/actions.ts:L4,L530,L633`, `src/exthost/client.ts:L7`, `src/exthost/handlers.ts:L16`, `src/editor/EditorGroup.tsx:L15`, `src/panels/ExtViews.tsx:L11`, `src/panels/WebviewFrame.tsx:L13`, `src/panels/WebviewTab.tsx:L3`
- **Bukti & Akar Masalah**: `src/App.tsx` mengimpor statis `actions.ts`, `commands.ts`, `documents.ts`, dan `claude.ts`, sehingga Vite membundelnya menjadi `dist/assets/actions-QeVF_H6f.js` (`421.34 kB` / `140.63 kB` gzip) yang di-preload di `dist/index.html` bahkan pada Welcome screen. Selain itu, karena `exthost/client.ts` -> `exthost/handlers.ts` -> `exthost/webview.ts` berada di graf impor statis, `await import("../exthost/webview")` di `actions.ts:L530,L633` gagal dipecah dan memicu warning Rolldown `[INEFFECTIVE_DYNAMIC_IMPORT]`.
- **Dampak**: Beban parse/evaluasi JS awal yang tidak perlu saat startup dan peringatan build Vite yang menetap.
- **Rekomendasi Perbaikan**: Pisahkan state ringan webview dari `exthost/webview.ts`, serta letakkan `exthost/handlers.ts`, `claude/claude.ts`, dan `collab/liveShareClient.ts` di balik batas *async dynamic import*.

#### `V4-DEP-002` — 22 Advisory High pada `tar@7.5.24` & 11 Advisory Moderate Rantai Packaging `electron-builder`
- **ID**: `V4-DEP-002`
- **Severity**: **High**
- **Kategori**: Security/Trust (Build Tooling Dependencies)
- **Lokasi & Simbol**: `package-lock.json` (`electron-builder@26.18.1` → `app-builder-lib@26.18.1` → `tar@7.5.24` & `@electron/rebuild@4.2.1` → `node-gyp@12.4.0` → `tar@^7.5.4`; serta `glob <=14.0.5`, `minimatch 7.0.0 - 11.0.7`)
- **Bukti & Akar Masalah**: `npm audit --json` melaporkan `tar <= 8.0.1` terkena 22 advisory (`21` High, `1` Moderate — symlink escape, PAX header injection, DoS/OOM) dan 11 advisory Moderate pada `electron-builder` / `glob` / `minimatch`. Seluruhnya hanya berada di `devDependencies` (tidak masuk ke `app.asar` runtime), namun berisiko jika lingkungan CI/build mengekstrak arsip pihak ketiga yang tidak tepercaya.
- **Dampak**: Eksposur keamanan *build-time* pada proses packaging/rebuild native module; `npm audit fix --force` juga berisiko menurunkan `electron-builder` ke `25.1.0`.
- **Rekomendasi Perbaikan**: Pantau dan perbarui `electron-builder` / `app-builder-lib` setelah upstream merilis versi berbasis `tar > 8.0.1` dan `glob`/`minimatch` terbaru; jangan jalankan `npm audit fix --force`.

#### `V4-DEP-003` — Risiko `ERR_MODULE_NOT_FOUND` pada `asarUnpack` `typescript-language-server` via System `node`
- **ID**: `V4-DEP-003`
- **Severity**: **High**
- **Kategori**: Build/Packaging Compatibility
- **Lokasi & Simbol**: `package.json:L127-L136` (`asarUnpack`), `electron/lsp.ts:L181-L188` (`lspStart`)
- **Bukti & Akar Masalah**: `package.json:L129` hanya mengekstrak `node_modules/typescript-language-server/**` dan `node_modules/bundled-typescript/**` dari `app.asar`. Namun `electron/lsp.ts:L181-L185` memprioritaskan eksekusi `bundledPath("typescript-language-server/lib/cli.mjs")` menggunakan **system `node`** (`whichBin("node")`) sebelum fallback ke `spawnNodeStdioWorker`. Karena system `node` tidak dapat membaca di dalam `app.asar`, dependency transitif `typescript-language-server` yang ter-hoist di `node_modules/` (seperti `vscode-languageserver`, `vscode-jsonrpc`, `commander`, `deepmerge`) akan terkunci di `app.asar`.
- **Dampak**: Pada build aplikasi terpaket (`.dmg`/`.exe`/`.AppImage`) di mesin pengguna yang memiliki system `node`, TypeScript LSP berisiko gagal start dengan `ERR_MODULE_NOT_FOUND`.
- **Rekomendasi Perbaikan**: Jalankan `typescript-language-server` selalu melalui `spawnNodeStdioWorker` (`utilityProcess` Electron yang memahami `app.asar`) atau pastikan seluruh dependency transitifnya ikut masuk ke `asarUnpack` / dibundel.

---

### 2.4 Temuan Medium (`15`)

#### `V4-BE-003` — Driver SQL Tidak Meneruskan Parameter `dialect` ke `risk.ts` (`[BE-B4-007]` Partial)
- **ID**: `V4-BE-003`
- **Severity**: **Medium**
- **Kategori**: Data Integrity (Query Parsing / Classification Mismatch)
- **Lokasi & Simbol**: `electron/db/drivers/postgres.ts:L42,L81`, `electron/db/drivers/mysql.ts:L78`, `electron/db/drivers/sqlite.ts:L141`
- **Bukti & Akar Masalah**: Ketiga driver memanggil `splitStatements(text)` dan `isReadQuery(sql)` tanpa menyertakan argumen dialek (`"postgres"`, `"mysql"`, `"sqlite"`) yang sudah disediakan oleh `electron/db/risk.ts`.
- **Dampak**: Literal string SQLite berisi `$$` salah dipecah sebagai dollar-quote Postgres; string Postgres berisi `'foo\'` salah diparsing dengan aturan backslash MySQL.
- **Rekomendasi Perbaikan**: Teruskan argumen dialek eksplisit pada setiap panggilan `splitStatements` dan `isReadQuery` di ketiga driver.

#### `V4-BE-005` — Unbounded Output Buffer di `testRunner.ts` & Unhardened Git Sync di `sync.ts`
- **ID**: `V4-BE-005`
- **Severity**: **Medium**
- **Kategori**: Memory/Resource Leak & Security/Trust
- **Lokasi & Simbol**: `electron/testRunner.ts:L422-L454` (`runBuiltInTests`), `electron/sync.ts:L315-L340` (`syncPushGit`, `syncPullGit`)
- **Bukti & Akar Masalah**:
  1. `testRunner.ts:L441-L446` menggabungkan `stdout += String(d)` dan `stderr += String(d)` tanpa batas ukuran byte, serta memakai `root` mentah sebagai key `activeRuns` alih-alih `path.resolve(root)`.
  2. `sync.ts:L315-L340` memanggil `runCapture("git", ...)` tanpa flag hardening `-c core.hooksPath=/dev/null -c core.fsmonitor=false`.
- **Dampak**: Log test raksasa berpotensi memicu OOM di main process, `root` dengan trailing slash berbeda memintas deduplikasi run, dan sync Git tidak kebal terhadap hooks lokal.
- **Rekomendasi Perbaikan**: Terapkan batas `MAX_TEST_OUTPUT` (mis. `16 MiB`) serta normalisasi `path.resolve(root)` di `testRunner.ts`, dan pakai argumen Git hardened pada `sync.ts`.

#### `V4-SEC-007` — `mcp.ts` Tidak Mendekripsi Pointer `"secret:mcp:..."` di `server.headers`
- **ID**: `V4-SEC-007`
- **Severity**: **Medium**
- **Kategori**: Security/Trust (Credential Resolution Gap)
- **Lokasi & Simbol**: `electron/agents/mcp.ts:L319,L522,L611` (`mcpServersForAcp`, `connectHttpMcp`, `connectSseMcp`)
- **Bukti & Akar Masalah**: `resolveServerEnv(ctx, s.env)` hanya diterapkan ke `env` (`L312`), sementara `s.headers` di `L319`, `L522`, dan `L611` diteruskan mentah (`...(server.headers ?? {})`).
- **Dampak**: Token otentikasi yang disimpan sebagai pointer `"secret:mcp:..."` pada HTTP/SSE header gagal didekripsi dari OS keychain dan terkirim sebagai string pointer literal keluar jaringan.
- **Rekomendasi Perbaikan**: Terapkan `resolveServerEnv(ctx, server.headers)` pada `mcpServersForAcp`, `connectHttpMcp`, dan `connectSseMcp` (termasuk meneruskan `ctx` ke `connectSseMcp`).

#### `V4-SEC-008` — `github.ts` Menjalankan Fallback `gh` CLI di `cwd: dir` Tanpa Cek Workspace Trust
- **ID**: `V4-SEC-008`
- **Severity**: **Medium**
- **Kategori**: Security/Trust (Untrusted Workspace Execution)
- **Lokasi & Simbol**: `electron/github.ts:L415-L433,L467-L485,L497-L501,L567-L582,L613-L629,L646-L650` (`ghPrList`, `ghPrView`, `ghPrDiff`, `ghIssueList`, `ghIssueView`, `ghPrComment`)
- **Bukti & Akar Masalah**: Berbeda dengan `ghPrCreate`, keenam fungsi fallback `gh` CLI mengeksekusi biner `gh` dengan `cwd: dir` tanpa memverifikasi `isTrustedWorkspace(ctx, dir)`.
- **Dampak**: Membuka panel PR/Issue di proyek tidak tepercaya tanpa token GitHub in-app tetap mengeksekusi CLI eksternal di dalam direktori repositori tidak tepercaya.
- **Rekomendasi Perbaikan**: Wajibkan `isTrustedWorkspace(ctx, dir)` sebelum memanggil fallback `gh` CLI atau batasi ke REST API terautentikasi.

#### `V4-SEC-009` — Direktori Temp Terbagi / Predictable di `/tmp` (`[BE-B2b-012]` Partial)
- **ID**: `V4-SEC-009`
- **Severity**: **Medium**
- **Kategori**: Security/Trust (Multi-User Temp Collision / Symlink Pre-creation)
- **Lokasi & Simbol**: `electron/codebaseIndex.ts:L97-L100` (`cacheDir`), `electron/dap.ts:L337` (`buildForDebug`), `electron/runner.ts:L89` (`tempBin`)
- **Bukti & Akar Masalah**: `codebaseIndex.ts:L99` memakai `os.tmpdir()/alexel-codebase-index` tanpa sufiks `-${uid}`/`0o700`; `dap.ts:L337` menulis biner `alexel-debug-<sha1(abs)>.exe` langsung ke `os.tmpdir()` bersama; `runner.ts:L89` menulis `nozel-run-*` ke root `os.tmpdir()`.
- **Dampak**: Pada host POSIX multi-user, nama direktori/berkas deterministik di `/tmp` rentan terhadap pre-creation symlink oleh pengguna lokal lain.
- **Rekomendasi Perbaikan**: Gunakan subdirektori pribadi per pengguna dengan mode `0o700` (atau `userData/tmp`) pada ketiga modul tersebut.

#### `V4-FE-003` — `AgentArena`: Tombol Kontender Lain Tetap Aktif Saat Merge Konflik (`[FE-F3-004]` Partial)
- **ID**: `V4-FE-003`
- **Severity**: **Medium**
- **Kategori**: UI/UX & State Consistency
- **Lokasi & Simbol**: `src/panels/AgentArena.tsx:L241-L258,L581` (`mergeWinner`)
- **Bukti & Akar Masalah**: Saat `arenaPickWinner` mengembalikan `{ conflicts: true }`, `runId` dan `contenders` dipertahankan dan `disabled={c.status !== "done" || merging}` (`L581`) membiarkan tombol `"Pilih Pemenang"` pada kontender kalah tetap aktif.
- **Dampak**: Pengguna bisa memicu percobaan merge kontender kedua di atas working tree Git yang sedang berkonflik.
- **Rekomendasi Perbaikan**: Simpan flag `hasMergeConflict` per `runId` dan nonaktifkan seluruh tombol `"Pilih Pemenang"` disertai petunjuk untuk menyelesaikan konflik di Git Panel.

#### `V4-FE-004` — `SecurityCenter`: Double Parallel Extension Host Restart Race
- **ID**: `V4-FE-004`
- **Severity**: **Medium**
- **Kategori**: Concurrency / Race
- **Lokasi & Simbol**: `src/panels/SecurityCenter.tsx:L63-L96` (`revokeTrustedFolder`, `toggleExtensionTrust`), `src/app/actions.ts:L1114-L1131` (`updateSettings`)
- **Bukti & Akar Masalah**: `revokeTrustedFolder` dan `toggleExtensionTrust` memanggil `A.updateSettings(...)` (yang sudah memicu `stopHost()`/`startHost()`/`refreshRunTargets()` secara internal di `actions.ts:L1114-L1131`) sekaligus memanggil `await stopHost()`/`startHost()`/`refreshRunTargets()` lagi secara langsung.
- **Dampak**: Dua restart Extension Host berjalan paralel secara bersamaan ketika trust diubah dari Security Center.
- **Rekomendasi Perbaikan**: Cukup `await A.updateSettings(...)` dari `SecurityCenter` atau sediakan opsi `{ skipHostSync: true }` agar siklus hidup Extension Host dijalankan tepat satu kali.

#### `V4-FE-005` — `RemotePanel`: Handle `watches` & `channels` Hilang Saat Sidebar Unmount
- **ID**: `V4-FE-005`
- **Severity**: **Medium**
- **Kategori**: UI/UX & State Persistence
- **Lokasi & Simbol**: `src/remote/RemotePanel.tsx:L420-L421` (`RemoteServerV4Section`)
- **Bukti & Akar Masalah**: `watches` (ID `remoteServerWatch`) dan `channels` (channel LSP `remoteServerSpawn`) disimpan dalam `useState` lokal komponen `RemotePanel`.
- **Dampak**: Berpindah ke panel Explorer/Git/Search meng-unmount `RemotePanel` dan menghilangkan daftar handle aktif sehingga pengguna tidak bisa menghentikan watch/channel remote yang masih berjalan.
- **Rekomendasi Perbaikan**: Pindahkan state `watches` dan `channels` ke level modul / Zustand store (`useRemote`) yang diindeks berdasarkan `sessionId`.

#### `V4-FE-006` — `retargetTabs` Tidak Memigrasikan `tabSavers` & `envDrafts` Saat Rename/Move
- **ID**: `V4-FE-006`
- **Severity**: **Medium**
- **Kategori**: Data Integrity & State Consistency
- **Lokasi & Simbol**: `src/app/actions.ts:L679,L866-L890` (`tabSavers`, `retargetTabs`), `src/env/EnvTab.tsx:L18` (`envDrafts`)
- **Bukti & Akar Masalah**: `retargetTabs` memperbarui `s.tabs`, `s.groups`, dan `docs.renameDocument`, namun lupa memindahkan entri pada `tabSavers` (`actions.ts:L679`) dan `envDrafts` (`EnvTab.tsx:L18`) ketika berkas `.env`/`.ipynb` atau folder induknya di-rename.
- **Dampak**: Perubahan `.env` yang belum disimpan atau handler flush `.ipynb` menjadi yatim di bawah ID tab lama dan gagal tersimpan saat `Mod+S`.
- **Rekomendasi Perbaikan**: Tambahkan `renameEnvDraft(oldId, newId)` di `EnvTab.tsx` dan migrasikan entri `tabSavers` di dalam `retargetTabs()`.

#### `V4-PERF-003` — Eager Bundle 6 Keluarga `@fontsource` & Kamus `en.ts` (`144.93 kB`) Saat Boot
- **ID**: `V4-PERF-003`
- **Severity**: **Medium**
- **Kategori**: Performance Bottleneck
- **Lokasi & Simbol**: `src/main.tsx:L9-L15`, `src/i18n/index.ts:L5` (`en.ts`, `2,284` baris)
- **Bukti & Akar Masalah**: `src/main.tsx` mengimpor statis seluruh 6 `@fontsource` CSS (12+ berkas `.woff2`) dan `src/i18n/index.ts:L5` mengimpor statis `en.ts` (`dist/assets/i18n-CcaGbcxo.js`: `144.93 kB`), terlepas dari `design` aktif maupun bahasa pengguna (`lang === "id"`).
- **Dampak**: Menambah ukuran payload awal CSS/JS yang dievaluasi saat startup aplikasi maupun browser preview.
- **Rekomendasi Perbaikan**: Muat font `@fontsource` non-default secara dinamis per `design` aktif dan ubah `en.ts` menjadi *dynamic import* yang hanya dimuat saat `lang === "en"`.

#### `V4-PERF-004` — Polling `setInterval(check, 1000)` pada Terminal Idle
- **ID**: `V4-PERF-004`
- **Severity**: **Medium**
- **Kategori**: Performance Bottleneck
- **Lokasi & Simbol**: `src/panels/TerminalPanel.tsx:L77-L86` (`detectErrorFingerprint`)
- **Bukti & Akar Masalah**: `TerminalPanel.tsx:L77-L86` menjalankan `setInterval(check, 1000)` yang memanggil `T.recentOutput(sessKey, 2500)` (`stripAnsi` + regex atas 2.500 karakter) setiap 1 detik secara terus-menerus meski tidak ada output PTY baru.
- **Dampak**: Pemakaian timer dan CPU latar belakang konstan saat panel terminal terbuka dan idle.
- **Rekomendasi Perbaikan**: Pindahkan pemeriksaan fingerprint error ke pemicu reaktif pada event `pty-data` / `pty-exit` (dengan debounce `400ms`).

#### `V4-PERF-005` — Materialisasi 1 Juta Baris di `exportQuery` (`[BE-B4-010]` Partial) & `gitDiffBranch` Spawn Storm
- **ID**: `V4-PERF-005` *(dirujuk secara lokal sebagai `V4-PERF-001` di [01-arsitektur-dan-backend.md](./01-arsitektur-dan-backend.md))*
- **Severity**: **Medium**
- **Kategori**: Performance Bottleneck & Memory/Resource Leak
- **Lokasi & Simbol**: `electron/db/index.ts:L526` (`exportQuery`), `electron/git.ts:L674-L697` (`gitDiffBranch`)
- **Bukti & Akar Masalah**:
  1. `db/index.ts:L526` menulis ke stream file, tetapi tetap memanggil `driver.query(text, { limit: 1_000_000 })` yang mengalokasikan hingga 1.000.000 objek baris ke RAM sekaligus sebelum penulisan dimulai.
  2. `gitDiffBranch` (`git.ts:L682-L695`) men-spawn hingga 100 proses `git diff` baru secara berurutan (satu proses per file) setelah `git diff --numstat`.
- **Dampak**: Lonjakan memori ratusan MB hingga OOM pada ekspor tabel besar, serta latensi multi-detik (terutama di Windows) saat membuka diff cabang.
- **Rekomendasi Perbaikan**: Tambahkan streaming batch/cursor pada kontrak `Driver` untuk `exportQuery`, dan gabungkan `gitDiffBranch` menjadi 1 panggilan `git diff --no-color -U3` yang dipecah berdasarkan header `diff --git`.

#### `V4-UX-001` — Brand Drift "AI-First" pada Layout Default & Hierarki CTA Dashboard
- **ID**: `V4-UX-001`
- **Severity**: **Medium**
- **Kategori**: UI/UX & Brand Craft
- **Lokasi & Simbol**: `src/state/store.ts:L181-L190` (`DEFAULT_LAYOUTS`), `src/panels/Dashboard.tsx:L226-L228` (`.dash-quick`, `.btn-claude`)
- **Bukti & Akar Masalah**: Seluruh 8 desain di `DEFAULT_LAYOUTS` — termasuk `zen` (*"Satu kolom fokus"*) — membuka panel chat AI selebar `368px` secara default (`right: true, rightW: 368, rightView: "claude"`) saat `panel: false` (terminal tertutup). Di Dashboard, hanya tombol `"Tanya agen AI"` yang mendapat styling primary `.btn-claude` mengalahkan `"Buka berkas"` dan `"Cari"`.
- **Dampak**: Pengalaman awal terasa seperti wrapper chat AI alih-alih *minimalist, fast, local-first Code Editor & IDE craft*.
- **Rekomendasi Perbaikan**: Setel `right: false` sebagai default awal pada `zen`/`kawanan` (serta evaluasi seluruh layout awal agar kanvas editor/terminal menjadi fokus utama), dan buat hierarki tombol Dashboard yang menempatkan aksi editor/file/terminal setara atau lebih menonjol.

#### `V4-DEP-004` — Risiko Tag `main` pada `release.yml` `workflow_dispatch`, Hardcode `@parcel/watcher-*@2.6.0` & Drift Versi Node CI
- **ID**: `V4-DEP-004`
- **Severity**: **Medium**
- **Kategori**: CI/CD & Build Pipeline
- **Lokasi & Simbol**: `.github/workflows/release.yml:L9,L24,L38-L39,L70,L73`, `.github/workflows/ci.yml:L22`
- **Bukti & Akar Masalah**:
  1. Di `release.yml`, `workflow_dispatch` dari branch `main` melewati pengecekan `if: startsWith(github.ref, 'refs/tags/v')` (`L24`) dan mengeksekusi `gh release create "main" --draft` (`L38`).
  2. `release.yml:L70,L73` meng-hardcode `@parcel/watcher-*@2.6.0` secara terpisah dari `package.json`.
  3. `ci.yml:L22` menjalankan Node `22` sedangkan `@types/node` (`package.json:L76`) bertipe `^26.6.5`.
- **Dampak**: Eksekusi manual `release.yml` berisiko membuat draft release bertag `main`; upgrade `@parcel/watcher` mudah memicu mismatch prebuild lintas arsitektur; perbedaan Node 22 vs 26 menyembunyikan masalah runtime API baru.
- **Rekomendasi Perbaikan**: Wajibkan input `tag` bertipe `v*` pada `workflow_dispatch` di `release.yml`, baca versi `@parcel/watcher` secara dinamis dari `package-lock.json`/`package.json`, dan selaraskan Node CI atau matrix Node 22/24+.

#### `V4-DEP-005` — Waste Packaging `prettier`/`ws`, Drift `allowScripts` & `THIRD_PARTY_NOTICES.md` Tertinggal 11 Paket
- **ID**: `V4-DEP-005`
- **Severity**: **Medium**
- **Kategori**: Tech Debt & Build Hygiene
- **Lokasi & Simbol**: `package.json:L34,L36,L93,L95,L109`, `scripts/electron/build.mjs:L19`, `scripts/notices.mjs:L9` (`TOOLING`), `THIRD_PARTY_NOTICES.md:L1-L68`
- **Bukti & Akar Masalah**:
  1. `prettier` (`package.json:L34`) hanya dipakai di renderer (`src/editor/prettierFormat.ts`) dan sudah dibundel Vite, namun berada di `dependencies` sehingga ikut dikemas ke `app.asar`. `ws` (`L36`) dibundel masuk `main.cjs` (tidak ada di `external` `build.mjs:L19`) dan juga dikemas ke `app.asar`. `fflate` dan `ignore` dipakai main process namun diletakkan di `devDependencies` (`L93,L95`).
  2. `allowScripts` (`package.json:L109`) masih tertulis `"electron@44.7.2": true` (lockfile memakai `44.12.1`).
  3. `THIRD_PARTY_NOTICES.md` tertinggal 11 paket (kehilangan seluruh 5 driver DB: `ioredis`, `mongodb`, `mysql2`, `pg`, `pg-cursor`) dan `scripts/notices.mjs:L9` regex `TOOLING` lupa mengecualikan `eslint*`, `globals`, `typescript-eslint`, dan `@electron/fuses`.
- **Dampak**: Pembengkakan ukuran installer `app.asar` dan ketidakpatuhan atribusi lisensi pihak ketiga pada rilis distribusi.
- **Rekomendasi Perbaikan**: Pindahkan `prettier` ke `devDependencies`, tambahkan `ws` ke `external` (atau pindahkan ke `devDependencies` jika sengaja dibundel penuh), pindahkan `fflate`/`ignore` ke `dependencies`, perbarui `allowScripts`, perbaiki regex `TOOLING` di `scripts/notices.mjs`, dan regenerasi `THIRD_PARTY_NOTICES.md`.

---

### 2.5 Temuan Low (`6`)

#### `V4-BE-006` — Cache `apisByHost` Menahan Referensi `LoadedExt` Basi pada Re-`init`
- **ID**: `V4-BE-006`
- **Severity**: **Low**
- **Kategori**: Tech Debt / State Lifecycle Consistency
- **Lokasi & Simbol**: `electron/exthost/api.ts:L261-L271` (`apisByHost`, `buildApi`), `electron/exthost/host.ts:L676-L718` (`init`)
- **Bukti & Akar Masalah**: `apisByHost` menyimpan instance API `vscode` yang mengikat `ext: LoadedExt` melalui closure (`api.ts:L269`). Saat `init` dipanggil ulang in-process (`host.ts:L676`), `hc.extensions` diisi instance baru namun entry lama di `apisByHost` tidak dibersihkan.
- **Dampak**: Dalam skenario re-`init` (mis. hot-reload atau unit test), closure ekstensi dapat merujuk metadata `LoadedExt` lama.
- **Rekomendasi Perbaikan**: Panggil `apisByHost.delete(hc)` pada awal handler `init` di `electron/exthost/host.ts`.

#### `V4-PERF-006` — Synchronous `fs.readFileSync` Tanpa Batas Ukuran di `preview.ts` & `webviews.ts`
- **ID**: `V4-PERF-006` *(dirujuk secara lokal sebagai `V4-PERF-002` di [01-arsitektur-dan-backend.md](./01-arsitektur-dan-backend.md))*
- **Severity**: **Low**
- **Kategori**: Performance Bottleneck
- **Lokasi & Simbol**: `electron/preview.ts:L112` (`resolvePreview`), `electron/exthost/webviews.ts:L201` (`resolveWebview`)
- **Bukti & Akar Masalah**: Kedua handler protokol kustom membaca seluruh berkas ke buffer RAM secara sinkron (`fs.readFileSync`) tanpa pembatasan ukuran maksimal pada `statSync`.
- **Dampak**: Membuka aset media/WASM besar di pratinjau HTML atau webview ekstensi memblokir event loop main process Electron sementara.
- **Rekomendasi Perbaikan**: Gunakan pembacaan asinkron/streaming (`fs.promises` atau `net.fetch(pathToFileURL(canon))`) dengan batas ukuran aman untuk buffer penuh.

#### `V4-UX-002` — Monolit Stylesheet `components.css` (`6,801` Baris) & `27` Deklarasi `!important`
- **ID**: `V4-UX-002`
- **Severity**: **Low**
- **Kategori**: Tech Debt & CSS
- **Lokasi & Simbol**: `src/styles/components.css` (`6,801` baris, `15` `!important`, mis. `L388,L394,L709,L768,L2351-L2372,L4208-L4224`), `src/styles/base.css` (`4`), `src/styles/penguin.css` (`4`), `src/styles/tokens.css` (`3`), `src/styles/shells.css` (`1`)
- **Bukti & Akar Masalah**: Sebanyak `66,4%` baris CSS (`6,801 / 10,238`) menumpuk di satu file `components.css`, disertai `27` deklarasi `!important` lintas stylesheet.
- **Dampak**: Memperbesar risiko konflik spesifisitas saat penyesuaian tema/komponen baru dan menyulitkan pemeliharaan gaya per fitur.
- **Rekomendasi Perbaikan**: Pecah `components.css` secara bertahap per fitur ke `src/styles/components/` (mengikuti pola `github-review.css`) dan bersihkan `!important` non-a11y.

#### `V4-UX-003` — CSP `'unsafe-inline'` di Website Statis & Copy Demo DB `"Ask Your Data"`
- **ID**: `V4-UX-003`
- **Severity**: **Low**
- **Kategori**: Security/Trust & Brand Craft
- **Lokasi & Simbol**: `site/index.html:L16,L337-L1365,L613,L1170,L1197`, `netlify.toml:L15` (`Content-Security-Policy`)
- **Bukti & Akar Masalah**: CSS dan JS di `site/index.html` disematkan secara inline sehingga `netlify.toml:L15` terpaksa menyertakan `'unsafe-inline'` pada `script-src` dan `style-src` (serta memuat Google Fonts eksternal). Di demo interaktif Tools (`site/index.html:L613,L1170,L1197`), tab default `queries.sql` bertajuk `"Ask Your Data"` / `"AI is writing the query…"`.
- **Dampak**: Kebijakan CSP website kurang ketat dibanding standar non-inline, dan demo Database memberi kesan awal ketergantungan pada AI daripada eksekusi SQL lokal langsung.
- **Rekomendasi Perbaikan**: Eksternalkan `site/app.js` dan `site/styles.css` agar `'unsafe-inline'` dapat dihapus dari `netlify.toml`, serta jadikan eksekusi SQL lokal (`▶ Run query`) alur default di tab demo `queries.sql`.

#### `V4-DEP-006` — `35` Warning `ExperimentalWarning: localStorage` di Vitest, `0` Tes React/DOM (`.test.tsx`), & Legacy Script Hygiene
- **ID**: `V4-DEP-006`
- **Severity**: **Low**
- **Kategori**: Tech Debt & Test Hygiene
- **Lokasi & Simbol**: `vite.config.ts:L12,L43-L47`, `scripts/electron/icon.mjs:L25`
- **Bukti & Akar Masalah**:
  1. Menjalankan `npm test` pada Node `v26.13.1` menghasilkan `35` peringatan `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided.` karena seluruh `106` file test berjalan di environment `node` tanpa `--no-experimental-webstorage` atau `--localstorage-file`.
  2. `vite.config.ts:L44` (`include: ["src/**/*.test.ts", "electron/**/*.test.ts"]`) mengecualikan `.test.tsx` (`0` tes render React/DOM untuk `84` file `.tsx`), `electron/db/integration.test.ts` `100%` di-skip di CI, dan `vite.config.ts:L12` masih menyisakan pola ignore `**/src-tauri/**`.
  3. `scripts/electron/icon.mjs:L25` menghapus temp file `build/.render-icon.cjs` tanpa `try/finally`.
- **Dampak**: Noise tinggi pada log test CI/lokal, celah cakupan regresi komponen React & integrasi driver DB, dan potensi residu temp file saat render icon gagal.
- **Rekomendasi Perbaikan**: Tambahkan `execArgv: ["--no-experimental-webstorage"]` (atau workspace project `happy-dom`/`jsdom` untuk uji `.test.tsx`) di `vite.config.ts`, hapus pola `src-tauri/**`, tambahkan job container DB opsional di CI, dan bungkus cleanup `icon.mjs` dalam `try/finally`.

#### `V4-RT-001` — `MaxListenersExceededWarning` pada Kanal `nozel:event` di Electron Preload
- **ID**: `V4-RT-001`
- **Severity**: **Low**
- **Kategori**: Memory/Resource Leak & Runtime Warning
- **Lokasi & Simbol**: `electron/preload.ts:L23-L29` (`window.nozel.on`)
- **Bukti & Akar Masalah**:
  - Selama eksekusi live Electron (`scripts/electron/smoke.mjs` dengan `NOZEL_SMOKE_LOGS=all`), console merekam peringatan:
    ```text
    MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 nozel:event listeners added. Use emitter.setMaxListeners() to increase limit
    ```
  - Di `electron/preload.ts:L23-L29`, setiap pemanggilan `window.nozel.on(event, cb)` mendaftarkan fungsi `listener` baru secara langsung ke `ipcRenderer.on("nozel:event", listener)` alih-alih melakukan multiplexing lewat satu listener pusat atau mengatur batas listener.
- **Dampak**: Ketika >=11 subsistem renderer berlangganan event `nozel:event` secara bersamaan saat runtime (kondisi normal dengan Editor, Terminal, Browser, Git, ExtHost, Debug, AI aktif), Node `EventEmitter` memancarkan warning kebocoran memori dan memanggil seluruh listener secara berulang untuk setiap pesan IPC.
- **Rekomendasi Perbaikan**: Gunakan satu dispatcher `Map<string, Set<Function>>` tunggal di `electron/preload.ts` dengan hanya **1** `ipcRenderer.on("nozel:event", ...)` listener sehingga overhead dispatch berkurang menjadi $O(1)$ per nama event dan warning `MaxListenersExceededWarning` hilang sepenuhnya.
