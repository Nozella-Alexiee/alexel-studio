# Arsip Perencanaan & Audit Alexel Studio `v4.0.0`

- **Versi Baseline**: `alexel-studio@3.1.0` (commit `6e06f2d` pada branch `main`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Manifest dan indeks utama arsip perencanaan serta audit menyeluruh (`docs/v4-archive/`) sebagai fondasi teknis menuju rilis mayor `v4.0.0` — mencakup ringkasan eksekutif, metrik repositori, tabel hasil verifikasi baseline (statis, build, dependensi, tes, live browser, dan desktop Electron), rekonsiliasi audit `v3.1.0`, peta `37` temuan `v4.0.0`, serta arah strategis produk.
- **Sifat Audit**: *Strict Read-Only* terhadap kode sumber, dependensi, lockfile, dan konfigurasi build (`git status -s` bebas modifikasi file terlacak).

---

## 1. Manifest & Indeks Arsip (`docs/v4-archive/`)

Seluruh dokumentasi audit dan perencanaan `v4.0.0` dibagi menjadi 6 dokumen domain yang saling tertaut dan konsisten secara kuantitatif:

| Dokumen | Cakupan Utama | Sorotan & Metrik Kunci |
|---|---|---|
| [`01-arsitektur-dan-backend.md`](./01-arsitektur-dan-backend.md) | **Arsitektur & Backend Deep-Dive (`electron/`)** | Analisis `157` file `.ts` (`47,606` baris), `7` bundle `dist-electron/*.cjs` (`884K`), 6 domain subsistem (`main.ts`, workers/Codebase Intel, AI agents/MCP, LSP/DAP/PTY/Git, built-in devtools/Remote/Live Share, ExtHost/Updater + Electron Fuses), matriks *Workspace Trust*, verifikasi `85` item backend v3 (`76` `verified`, `5` `partial`, `4` `regressed`), outage `V4-BE-001`, celah `V4-SEC-001..009`, serta rencana pemecahan bedah monolit (`byok.ts` `3,008` baris, `mcp.ts` `1,145` baris, `host.ts` `1,094` baris). |
| [`02-frontend-ui-dan-performa.md`](./02-frontend-ui-dan-performa.md) | **Arsitektur Frontend, UI/UX, Brand Craft & Performa** | Analisis `258` file `src/` (`67,172` baris), 4 *lazy-loaded shells* & 8 desain WCAG AA (`0 gagal dari 168 pasangan`), CodeMirror 6 (`10` `Compartment`) + `xterm.js`, verifikasi `109` item frontend v3 (`106` `verified`, `1` `partial`, `2` `regressed`), hotspot `V4-PERF-001..004`, regresi `V4-FE-001..002`, utang CSS (`components.css` `6,801` baris, `27` `!important`), serta audit keselarasan brand *local-first* pada `site/index.html` & 4 titik drift AI-first. |
| [`03-dependensi-build-dan-tes.md`](./03-dependensi-build-dan-tes.md) | **Kesehatan Dependensi, Build/Packaging, CI/CD & Suite Tes** | Audit `642` paket graph, `42` paket outdated (`5` major, `36` minor/patch, `1` anomali dist-tag `electron-builder`), `13` advisory `npm audit` (`1 critical` `mongodb@6.21.0`, `1 high` `tar@7.5.24`, `11 moderate`), pipeline Vite 8 (`304` output entries, `7.6M`) & esbuild, isu `asarUnpack` `typescript-language-server` (`V4-DEP-003`), ketertinggalan `THIRD_PARTY_NOTICES.md` (`11` paket), celah `ci.yml`/`release.yml`, dan evaluasi `106` file test (`672` tes, `0` `.test.tsx`, `35` `ExperimentalWarning: localStorage`). |
| [`04-audit-bug-dan-regresi.md`](./04-audit-bug-dan-regresi.md) | **Audit Bug, Verifikasi Baseline v3 & Regresi `v4.0.0`** | Rekonsiliasi lengkap `207` temuan unik `RINGKASAN_BUG_DAN_PERBAIKAN_v3.md` (`195` `verified`, `6` `partial`, `6` `regressed`) + `17/17` `UX-001..UX-017`, serta katalog kanonik **`37` temuan aktif `v4.0.0`** (`2` Critical, `14` High, `15` Medium, `6` Low) dengan ID unik, lokasi `path:line`, simbol, bukti, dampak, dan rekomendasi perbaikan. |
| [`05-audit-runtime-live-dan-electron.md`](./05-audit-runtime-live-dan-electron.md) | **Audit Runtime Live Browser, Website & Electron Desktop** | Inspeksi runtime nyata pada (A) `http://localhost:1420` (4 shell × 3 viewport, `17/17` `UX-001..UX-017`, `0` console/network error), (B) `https://alexel-studio.netlify.app/` (`HTTP/2 200`, header CSP/HSTS, Hero vector motion `6e06f2d`, toggle EN/ID, 7 link rilis, mobile drawer), dan (C) Electron desktop (`npm run app` port `1420` + `scripts/electron/smoke.mjs` port `1421`, `SMOKE_EXIT=0`, `window.nozel`, PTY, CodebaseWorker FTS5, `system_footprint` `461.5 MB`, serta temuan baru `V4-RT-001`). |
| [`06-roadmap-dan-rekomendasi-v4.md`](./06-roadmap-dan-rekomendasi-v4.md) | **Roadmap Prioritas & Rekomendasi Strategis `v4.0.0`** | Sintesis eksekusi `37/37` temuan ke dalam **4 Fase** terurut (*Fase 0 P0 Blocker & Critical Security* `10` item, *Fase 1 Core IDE Craft, Stability & Performance* `19` item, *Fase 2 Brand Alignment & Minimalist Ergonomics* `3` item, *Fase 3 Ecosystem Dependencies, Build & CI/CD* `5` item), lengkap dengan estimasi effort, *acceptance criteria*, dan **6 Explicit Non-Goals**. |

---

## 2. Ringkasan Eksekutif & Metrik Baseline (`alexel-studio@3.1.0`, `HEAD` `6e06f2d`)

### 2.1 Kondisi Awal & Status Git
- **Repositori**: `/Users/mac/Project-Alex/nozel-code` (`alexel-studio@3.1.0`, `license: "MIT"`).
- **Riwayat Commit Terkini (`git log -n 5 --oneline`)**:
  - `6e06f2d` (`HEAD -> main, origin/main, origin/HEAD`): `feat(site): replace Hero stage with minimalist pure code-editor vector motion`
  - `32c7c66` (`tag: v3.1.0`): `release(v3.1.0): complete post-audit fixes, full v3 UI wiring, and What's New site update`
  - `6a62adf` (`tag: v3.0.0`): `feat(site): remake v3.0.0 download page with 6-pillar showcase, About Founder (nozel.my.id), and mobile polish`
  - `476e9a5`: `fix(v3.0.0): comprehensive backend & frontend audit fixes (...)`
- **`git status -s`**: Bersih dari modifikasi file terlacak (hanya menyisakan dua item untracked pre-existing `docs/alexel-studio-flashback.mp4` dan `docs/ig-v3.0.0/`, ditambah direktori baru `docs/v4-archive/`).

Secara statis dan permukaan build, `v3.1.0` (`6e06f2d`) lulus seluruh gerbang kualitas utama dengan **exit code `0`** (`typecheck`, `lint`, `i18n`, `contrast`, `npm test`, `npm run build`) dan berjalan bersih di browser maupun harness `smoke.mjs`. Namun, audit lintas-modul dan inspeksi mendalam mengungkap **2 cacat *Critical*** yang tidak tertangkap unit test bermock (`V4-BE-001` yang melumpuhkan sesi agen AI/checkpoints pada jendela Electron nyata `windowId >= 1`, serta `V4-DEP-001` pada `mongodb@6.21.0`), beserta **14 temuan *High*** di domain keamanan sandbox/protokol/remote, performa hot-path editor, regresi UI, dan packaging binary.

### 2.2 Metrik Kuantitatif Codebase & Artefak Build

| Direktori / Artefak | Jumlah File | Baris Kode / Teks | Rincian & Ukuran Disk (`du -sh`) |
|---|---:|---:|---|
| `src/` | `258` | `67,172` | `.ts`: `165` (`32,405` baris) · `.tsx`: `84` (`23,618` baris) · `.css`: `8` (`11,148` baris) · `.svg`: `1` (`1` baris) |
| `electron/` | `157` | `47,606` | `.ts`: `157` (`47,606` baris, mencakup kode produksi dan suite test backend) |
| `site/` | `14` | `1,365` | `.html`: `1` (`1,365` baris) + `13` aset gambar biner (`12` `.jpg`, `1` `.png`) |
| **Total (`src/` + `electron/` + `site/`)** | **`429`** | **`116,143`** | `416` file teks/kode + `13` gambar biner *(plus `12` skrip utilitas di `scripts/`)* |
| **Artefak Build & Dependensi** | — | — | `dist/`: `7.6M` (`304` output entries) · `dist-electron/`: `884K` (`7` `.cjs` bundles) · `node_modules/`: `750M` (`642` paket) |

### 2.3 Tabel Hasil Perintah Verifikasi Kanonik

| Pemeriksaan | Perintah Aktual | Durasi | Exit Code | Hasil & Output Terukur |
|---|---|---:|---:|---|
| **TypeScript Check** | `npm run typecheck` | `26.19s` | `0` | `tsc --noEmit -p . && tsc --noEmit -p tsconfig.electron.json` — `0` error, `0` warning |
| **ESLint Check** | `npm run lint` | `44.30s` | `0` | `eslint .` — `0` error, `0` warning |
| **i18n Parity Check** | `python3 scripts/i18n/missing.py` | `<1s` | `0` | Stdout kosong (`0` kunci `tl(...)` yang hilang dari `src/i18n/en.ts`) |
| **WCAG AA Contrast** | `node scripts/contrast.mjs` | `<1s` | `0` | `0 gagal dari 168 pasangan` (`21` pasangan × `8` desain) |
| **Unit & Integration Tests** | `npm test` | `49.36s` | `0` | Files: `105 passed \| 1 skipped \| 0 failed` dari `106` file (`56` `electron/`, `50` `src/`)<br>Tests: `662 passed \| 10 skipped \| 0 failed` dari `672` tes (`35` `ExperimentalWarning: localStorage`) |
| **Production Bundle Build** | `npm run build` | `46.05s` | `0` | Vite `1.66s` (`2287 modules transformed`, `304` entries di `dist/`), esbuild `7` bundle `.cjs` di `dist-electron/`; `1` warning `[INEFFECTIVE_DYNAMIC_IMPORT]` (`src/exthost/webview.ts`) |
| **Outdated Packages** | `npm outdated` | `4.65s` | `1` | `42` paket outdated (`5` major berisiko tinggi, `36` minor/patch, `1` anomali dist-tag `electron-builder`) |
| **Security Advisories** | `npm audit` | — | `1` | `13` advisories (`1 critical`, `1 high`, `11 moderate`, `0 low`, `0 info`) across `642` paket |

*(Rincian `10` tes yang di-skip pada `npm test`: `electron/db/integration.test.ts` `6/6` skipped karena env DB `ALEXEL_IT_*` tidak diset; `electron/runner.test.ts` `3/24` skipped khusus blok PowerShell Windows; `electron/nativePrebuilds.test.ts` `1/5` skipped khusus pengecekan CI.)*

### 2.4 Ringkasan Audit Runtime Live & Electron Desktop

| Target Runtime | Hasil Eksekusi | Bukti & Observasi Utama |
|---|---|---|
| **Vite Dev Preview** (`http://localhost:1420`) | **PASS** (`0` console errors, `0` pageerrors, `0` HTTP `>=400`) | Keempat shell (`StudioShell`, `AuroraShell`, `ZenShell`, `ControlShell`) & 8 desain diuji pada `1440x900`, `860x720`, dan `390x844` dengan `0` horizontal overflow. Seluruh **`17/17` item `UX-001..UX-017`** terverifikasi live *(catatan minor: ellipsis badge `tuxedo` di `390px`, padding `.zen-column` vs `.settings`, serta ranking pencarian `"MCP"` di Command Palette)*. |
| **Website Produksi** (`https://alexel-studio.netlify.app/`) | **PASS** (`HTTP/2 200`, `0` console/network errors) | Header keamanan aktif (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `nosniff`, `Permissions-Policy`); Hero vector motion (`6e06f2d`) interaktif, toggle `EN/ID` berfungsi, seluruh `4` kartu What's New `v3.1.0`, `6` pilar `v3.0.0`, `7` tautan unduhan GitHub Releases, dan drawer mobile `390x844` terverifikasi utuh. |
| **Electron Desktop** (`npm run app` @ `1420` & `scripts/electron/smoke.mjs` @ `1421`) | **PASS** (`SMOKE_EXIT=0`, `0` `SMOKE_ERROR`, `0` orphan processes) | Terisolasi via `NOZEL_USER_DATA`. `window.nozel` IPC bridge aktif (`electron: "44.12.1"`, `chrome: "152.0.7977.169"`, `node: "24.23.0"`, `arm64`). PTY (`pty_spawn` → `SMOKE_PTY_ECHO_OK` → `pty_kill`), `CodebaseWorker` (`workerIsolated: true`, `sqlite-fts5`), FS, LSP (`14` server), Built-in MCP (`tools: 6, resources: 4, prompts: 3`), dan `browser_create` berjalan normal. **`system_footprint` idle awal: `461.5 MB`** (`processes: 4`). Terdeteksi `1` warning baru (`V4-RT-001`: `MaxListenersExceededWarning: 11 nozel:event listeners added`). |

---

## 3. Ringkasan Audit `v3.1.0` & Peta Temuan `v4.0.0`

### 3.1 Rekonsiliasi Baseline `v3.1.0` (`207` Item Unik + `17` Live UI/UX)

| Domain Baseline (`RINGKASAN_BUG_DAN_PERBAIKAN_v3.md`) | Total Unik | `verified` | `partial` | `regressed` | Ringkasan Status di `HEAD` (`6e06f2d`) |
|---|---:|---:|---:|---:|---|
| **Backend (`electron/`)** | `85` | `76` | `5` | `4` | Seluruh `17` Critical & `23` Medium bertahan; `9` item High/Low tertinggal atau regresi (terutama `[BE-B2a-007]`, `[BE-B4-004]`, `[BE-B4-010]`, `[BE-B5-006]`, `[BE-B5-008]`, `[BE-B5-009]`). |
| **Frontend Code (`src/`)** | `109` | `106` | `1` | `2` | Seluruh `8` Critical, `50` Medium, & `12` Low bertahan; `3` item High bermasalah (`[FE-F5b-003]` `EnvTab`, `[FE-F5b-005]` `BrowserTab`, `[FE-F3-004]` `AgentArena`). |
| **Live UI/UX (Unik)** | `13` | `13` | `0` | `0` | Ditambah `4` item *merged* = **`17/17` (`UX-001..UX-017`) terverifikasi live** di `http://localhost:1420`. |
| **TOTAL UNIK BASELINE v3** | **`207`** | **`195`** | **`6`** | **`6`** | `12` item (`6` `partial` + `6` `regressed`) masuk ke katalog perbaikan `v4.0.0`. |

### 3.2 Peta Sebaran `37` Temuan `v4.0.0`

| Prefiks Domain | Critical | High | Medium | Low | Total | Fokus Temuan |
|---|---:|---:|---:|---:|---:|---|
| **`V4-BE-*`** (Backend, Lifecycle & DB) | 1 | 2 | 2 | 1 | **6** | Outage agen `scopedSessionKey`, orphan `utilityProcess`, MySQL URI schema leak & PG cursor leak, SQL `dialect`, buffer `testRunner`/sync, `apisByHost`. |
| **`V4-SEC-*`** (Security, Sandbox & Trust) | 0 | 6 | 3 | 0 | **9** | `NOZEL_WEBVIEW_SECRET`, symlink `extReadFile`/`extAsset`, `process.env`/signals ExtHost, DB multi-host URI, `remote_server_*` `winId`/trust, `preview.ts` UNC sebelum `statSync`, `mcp.ts` headers, `gh` CLI trust, temp `0o700`. |
| **`V4-FE-*`** (Frontend, State & UI) | 0 | 2 | 4 | 0 | **6** | Multiline `.env` plaintext, regresi `BrowserTab`, `AgentArena` conflict lock, `SecurityCenter` double restart, `RemotePanel` unmount state, `retargetTabs` saver/draft migration. |
| **`V4-PERF-*`** (Startup, Bundle & I/O) | 0 | 2 | 3 | 1 | **6** | Cascade `useStore` ketikan (`7` subscriber + `3×` `JSON.stringify`), preload `actions` `421.34 kB` + `[INEFFECTIVE_DYNAMIC_IMPORT]`, eager fonts/`en.ts`, polling terminal `1s`, `exportQuery` 1M rows & `gitDiffBranch`, `readFileSync` protokol. |
| **`V4-UX-*`** (Brand Craft, CSS & Site CSP) | 0 | 0 | 1 | 2 | **3** | Drift AI-first di `DEFAULT_LAYOUTS`/`Dashboard`, `components.css` (`6,801` baris / `27` `!important`), CSP `'unsafe-inline'` `site/` & demo DB `"Ask Your Data"`. |
| **`V4-DEP-*`** (Dependencies, Build & Tests) | 1 | 2 | 2 | 1 | **6** | CVE `mongodb@6.21.0`, `tar@7.5.24` + rantai `electron-builder`, `asarUnpack` `typescript-language-server`, `release.yml`/`ci.yml`, duplikasi `prettier`/`ws` & `THIRD_PARTY_NOTICES.md`, `35` `localStorage` warnings + `0` `.test.tsx`. |
| **`V4-RT-*`** (Live Electron Runtime) | 0 | 0 | 0 | 1 | **1** | `MaxListenersExceededWarning` pada kanal `nozel:event` di `electron/preload.ts:L23-L29`. |
| **TOTAL TEMUAN `v4.0.0`** | **2** | **14** | **15** | **6** | **37** | Seluruh `37` temuan terpetakan ke Fase 0–3 pada [`06-roadmap-dan-rekomendasi-v4.md`](./06-roadmap-dan-rekomendasi-v4.md). |

### 3.3 Sorotan Temuan Prioritas Tertinggi (`Critical` & `High` Utama)

1. **`V4-BE-001` (*Critical*) — Outage Total Agen AI & Checkpoints di Jendela Nyata**:
   `electron/agents/index.ts:L243-L244` (`scopedSessionKey`) menyematkan prefiks `"w1:"` saat `winId >= 1` (`electron/main.ts:L432`), tetapi seluruh 5 driver (`claude.ts`, `byok.ts`, `codex.ts`, `acp.ts`, `antigravity.ts`) serta `checkpoints.ts:L26` (`ID_RE`) menolak karakter `:` dengan galat `"Sesi tidak valid."` *(tersembunyi dari unit test karena mock `Ctx` memakai `windowId: 0`/`undefined`)*.
2. **`V4-DEP-001` (*Critical*) — Kerentanan Produksi `mongodb@6.21.0`**:
   Direct production dependency terkena `GHSA-qmhq-mh7j-xr7c` (*Critical* SRV redirect bypass), `GHSA-77w5-j825-v4qm` (*High*), dan `GHSA-c5cf-gf4q-92vj` (*Moderate*); wajib upgrade ke `mongodb@7.10.0` (`electron/db/drivers/mongo.ts`).
3. **`V4-SEC-001..006` (*High*) — 6 Celah Keamanan Sandbox, Protokol & Isolasi**:
   - `V4-SEC-001`: `electron/exthost/manager.ts:L289` masih membocorkan `NOZEL_WEBVIEW_SECRET` ke `env` child process Extension Host.
   - `V4-SEC-002`: `electron/extensions.ts:L705-L730` (`extReadFile`, `extAsset`) belum memakai `fs.realpathSync` / `isRealPathWithin`.
   - `V4-SEC-003`: `electron/exthost/host.ts:L398-L533` belum membatasi `process.env` maupun `process.kill`/`process.exit`/`process.abort` bagi ekstensi nol-kapabilitas.
   - `V4-SEC-004`: `electron/db/index.ts:L38-L81` gagal menyensor password URI multi-host dan menyisakan kredensial saat host koneksi diubah.
   - `V4-SEC-005`: Handler `remote_server_*` (`electron/commands.ts:L517-L525`, `electron/remoteServer.ts`) tidak memvalidasi kepemilikan `winId` maupun *Workspace Trust*.
   - `V4-SEC-006`: `electron/preview.ts:L91-L95` (`resolvePreview`) memanggil `fs.statSync(p)` sebelum menolak prefiks UNC dan sebelum cek batas folder.
4. **`V4-FE-001..002` (*High*) — 2 Regresi Antarmuka Kritis**:
   - `V4-FE-001`: `src/env/EnvTab.tsx:L232-L236` merender nilai `.env` multiline (`PRIVATE_KEY`) sebagai `<textarea>` *plaintext* tanpa menghormati status `masked`.
   - `V4-FE-002`: `src/browser/BrowserTab.tsx:L23,L43-L74` kehilangan `.toasts`, salah mengetik `.cz-suggest` (seharusnya `.ch-suggest`), mengabaikan `attributes: true` pada `MutationObserver`, berkonflik pada split pane, dan mengalami lag sinkronisasi bounds 400ms.
5. **`V4-PERF-001..002` (*High*) — 2 Bottleneck Hot-Path & Startup**:
   - `V4-PERF-001`: `setState({ cursor })` (`src/editor/documents.ts:L411`) memicu 7 subscriber global Zustand + 3× `JSON.stringify` sinkron dan me-render ulang `Composer.tsx` pada setiap gerakan kursor/ketikan.
   - `V4-PERF-002`: Graf impor statis `src/App.tsx` → `src/app/actions.ts` → `src/exthost/webview.ts` memaksa preload `actions` sebesar `421.34 kB` di Welcome screen dan memicu warning Rolldown `[INEFFECTIVE_DYNAMIC_IMPORT]`.

---

## 4. Arah Strategis `v4.0.0`

Rilis `v4.0.0` berfokus pada penguatan identitas Alexel Studio sebagai **minimalist, fast, local-first Code Editor & IDE craft** — cepat dibuka, bebas lag saat mengetik, aman di tingkat proses/sandbox/IPC, dan bekerja penuh secara lokal tanpa ketergantungan cloud atau framing *"AI-first"* yang klise:

1. **Integritas & Keamanan Fondasi (*Fase 0*)**: Memulihkan kontrak sesi agen multi-jendela (`V4-BE-001`), menutup CVE produksi `mongodb` (`V4-DEP-001`), serta menambal seluruh celah isolasi Extension Host, protokol kustom, Remote Server v4, kredensial DB, `.env` masking, dan `BrowserTab` (`V4-SEC-001..006`, `V4-FE-001..002`).
2. **Kecepatan Native Editor & Stabilitas Resource (*Fase 1*)**: Memisahkan state kursor dari store global (`V4-PERF-001`), memangkas preload startup (`V4-PERF-002`, `V4-PERF-003`), memangkas memori idle dari `461.5 MB` ke `<400 MB`, membasmi `MaxListenersExceededWarning` di `preload.ts` (`V4-RT-001`), menstabilkan `utilityProcess`/DB streaming/Git diff, serta membedah monolit (`byok.ts`, `mcp.ts`, `exthost/host.ts`, `actions.ts`) tanpa abstraksi spekulatif.
3. **Pengalaman *Editor-First* Tanpa Drift AI-First (*Fase 2*)**: Mengembalikan kanvas kode dan terminal sebagai pusat pengalaman awal (`DEFAULT_LAYOUTS` `right: false` untuk tata letak minimalis, penyetaraan CTA Dashboard, showcase SQL lokal di `site/index.html`, dan penempatan agen AI + MCP sebagai alat modular atas persetujuan pengguna), disertai penghapusan `'unsafe-inline'` CSP pada situs statis.
4. **Kebersihan Ekosistem & Pengiriman Rilis (*Fase 3*)**: Membersihkan duplikasi `app.asar` (`prettier`/`ws`), memperbaiki `asarUnpack` TypeScript LSP (`V4-DEP-003`), memperbarui `THIRD_PARTY_NOTICES.md`, mengeraskan `ci.yml`/`release.yml`, mengaktifkan suite `.test.tsx` React, dan mengevaluasi upgrade major (`electron` 45, `ioredis` 6, `typescript` 7) secara terisolasi.
