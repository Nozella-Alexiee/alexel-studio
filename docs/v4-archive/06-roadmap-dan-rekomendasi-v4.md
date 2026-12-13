# 06 — Roadmap Prioritas & Rekomendasi Strategis Alexel Studio `v4.0.0`

- **Versi Baseline**: `alexel-studio@3.1.0` (commit `6e06f2d` pada branch `main`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Sintesis prioritas perbaikan bug, penguatan keamanan, optimasi performa, modularisasi *tech debt*, penyelarasan brand *minimalist, fast, local-first Code Editor & IDE craft*, rencana upgrade dependensi/CI/packaging, serta *Explicit Non-Goals* menuju rilis mayor `v4.0.0`.
- **Dokumen Indeks**: [Kembali ke Manifest & Ringkasan Eksekutif](./README.md) | **Dokumen Sumber**: [01-arsitektur-dan-backend.md](./01-arsitektur-dan-backend.md) · [02-frontend-ui-dan-performa.md](./02-frontend-ui-dan-performa.md) · [03-dependensi-build-dan-tes.md](./03-dependensi-build-dan-tes.md) · [04-audit-bug-dan-regresi.md](./04-audit-bug-dan-regresi.md) · [05-audit-runtime-live-dan-electron.md](./05-audit-runtime-live-dan-electron.md)

---

## 1. Ringkasan Eksekutif & Rekapitulasi Kanonik Baseline

### 1.1 Posisi Awal `v3.1.0` (`6e06f2d`)
Secara fungsional dan statis, baseline `v3.1.0` berada dalam kondisi solid: `npm run typecheck` (`0` error), `npm run lint` (`0` error), `python3 scripts/i18n/missing.py` (`0` key hilang), `node scripts/contrast.mjs` (`0 gagal dari 168 pasangan`), `npm test` (`105 passed | 1 skipped | 0 failed` dari `106` file; `662 passed | 10 skipped` dari `672` tes), dan `npm run build` (`dist/` `7.6M`, `dist-electron/` `884K`) seluruhnya lulus. Audit live pada `http://localhost:1420`, `https://alexel-studio.netlify.app/`, dan Electron desktop (`scripts/electron/smoke.mjs` + `npm run app`) juga mengonfirmasi `0` console error dan `0` page error.

Namun, verifikasi mendalam di [04-audit-bug-dan-regresi.md](./04-audit-bug-dan-regresi.md) membuktikan bahwa unit test dengan mock `Ctx` telah menutupi cacat lintas-modul fatal pada runtime desktop nyata (`V4-BE-001`), ditambah kerentanan `Critical` pada dependency produksi `mongodb@6.21.0` (`V4-DEP-001`) serta celah keamanan/performa/brand yang perlu dituntaskan secara bertahap untuk `v4.0.0`.

### 1.2 Rekapitulasi Kanonik Temuan (`207` Baseline v3 & `37` Temuan `v4.0.0`)

| Sumber / Metrik | Total | Rincian Status / Severity | Catatan Kunci |
|---|---:|---|---|
| **Baseline `RINGKASAN_BUG_DAN_PERBAIKAN_v3.md`** | **207** | `195` `verified` · `6` `partial` · `6` `regressed` | Terdiri dari `85` Backend (`76/5/4`), `109` Frontend (`106/1/2`), `13` Live UI/UX unik (`13/0/0`), plus `4` item merged (`17/17` `UX-001..UX-017` terverifikasi live). |
| **Katalog Aktif `v4.0.0`** | **37** | **`2` Critical · `14` High · `15` Medium · `6` Low** | `V4-BE-*` (`6`), `V4-SEC-*` (`9`), `V4-FE-*` (`6`), `V4-PERF-*` (`6`: `001–004` FE + `005–006` BE), `V4-UX-*` (`3`), `V4-DEP-*` (`6`), `V4-RT-*` (`1`). |

### 1.3 Peta Alokasi `37` Temuan ke 4 Fase Roadmap `v4.0.0`

| Fase | Fokus Utama | ID Temuan Tercakup (`37/37`) | Jumlah Item |
|---|---|---|---:|
| **Fase 0 — P0 Blocker & Critical Security/Runtime** | Pemulihan outage agen/checkpoints, patch CVE Critical DB, penutupan celah sandbox/symlink/UNC/remote, regresi UI security/z-order | `V4-BE-001`, `V4-DEP-001`, `V4-SEC-001..006`, `V4-FE-001`, `V4-FE-002` | **10** (`2` Critical, `8` High) |
| **Fase 1 — Core IDE Craft, Stability & Performance** | Kecepatan mengetik & cold boot, streaming DB/Git/I/O, child process cleanup, stabilitas state & modularisasi bedah | `V4-PERF-001..006`, `V4-BE-002..006`, `V4-SEC-007..009`, `V4-FE-003..006`, `V4-RT-001` | **19** (`4` High, `12` Medium, `3` Low) |
| **Fase 2 — Brand Alignment & Minimalist Ergonomics** | Mengembalikan kanvas kode sebagai fokus utama (anti-"AI-first" drift), CSP website ketat, cleanup CSS, polish live UX & telemetri `smoke.mjs` | `V4-UX-001`, `V4-UX-002`, `V4-UX-003` + polish `UX-013/015/016` & copy `README.md`/`package.json`/`site/` | **3** (`1` Medium, `2` Low) |
| **Fase 3 — Ecosystem Dependencies, Build & CI/CD** | Upgrade major/minor terukur (`electron`, `ioredis`, `typescript`), higiene `asar`/`asarUnpack`, `THIRD_PARTY_NOTICES.md`, penguatan CI/Release & test gates | `V4-DEP-002`, `V4-DEP-003`, `V4-DEP-004`, `V4-DEP-005`, `V4-DEP-006` | **5** (`2` High, `2` Medium, `1` Low) |

---

## 2. Fase 0 — P0 Blocker & Critical Security/Runtime Fixes

- **Tujuan Fase**: Menutup seluruh kegagalan total fungsionalitas pada jendela Electron nyata, kerentanan produksi *Critical*, dan celah isolasi keamanan *High* sebelum perubahan arsitektur atau fitur `v4.0.0` lainnya dikerjakan.
- **Estimasi Effort & Risiko**: **3–5 hari kerja** · **Risiko regresi rendah–sedang** (perubahan terfokus pada kontrak ID sesi, batas path/trust, dan 2 komponen UI terisolasi; upgrade `mongodb` memerlukan uji integrasi).

### 2.1 Rencana Eksekusi Fase 0

| Prioritas | ID & Severity | Target File & Simbol Konkret | Aksi Perbaikan Teknis |
|---|---|---|---|
| **P0-1** | **`V4-BE-001`** *(Critical)* | `electron/agents/index.ts` (`scopedSessionKey`, `withCheckpoints`, `agentWarm`, `agentSend`), `electron/claude.ts:L229,L347,L380`, `electron/agents/byok.ts:L87,L2432,L2478-L2480,L2558`, `electron/agents/codex.ts:L113,L411,L449`, `electron/agents/acp.ts:L340,L401`, `electron/agents/antigravity.ts:L367,L398`, `electron/checkpoints.ts:L26` (`ID_RE`) | Ubah skema `scopedSessionKey` atau pisahkan `winId` dari validasi `rawKey` pengguna (atau gunakan delimiter valid `w<winId>-<rawKey>` yang lolos `VALID_KEY` & `ID_RE` pada 5 driver dan `checkpoints.ts`). Selaraskan kunci lookup `byokCompact` (`1:w1:...` atau kunci terstruktur) dan `beginTurn` (`run_id`) dengan `withCheckpoints`. Wajib tambah test integrasi dengan `Ctx.windowId = 1` (bukan `0`/`undefined`). |
| **P0-2** | **`V4-DEP-001`** *(Critical)* | `package.json:L29` (`mongodb`), `package-lock.json`, `electron/db/drivers/mongo.ts:L5,L154-L254` | Upgrade `mongodb` dari `6.21.0` ke **`7.10.0`** untuk menutup `GHSA-qmhq-mh7j-xr7c` (Critical), `GHSA-77w5-j825-v4qm` (High), dan `GHSA-c5cf-gf4q-92vj` (Moderate). Verifikasi kompatibilitas `BSON.EJSON.parse/serialize` dan tipe `Sort` (`mongo.ts:L180`). |
| **P0-3** | **`V4-SEC-001`** *(High)* | `electron/exthost/manager.ts:L289` (`doStart`), `electron/exthost/api-window.ts:L271` (`asWebviewUri`), `electron/exthost/host.ts` | Hapus `NOZEL_WEBVIEW_SECRET` dari `env` child process Extension Host. Hitung `ownerHost(extId, winId)` hanya di main process dan kirimkan host spesifik milik ekstensi lewat payload `init` / RPC ke `api-window.ts`. |
| **P0-4** | **`V4-SEC-003`** *(High)* | `electron/exthost/manager.ts:L288`, `electron/exthost/host.ts:L398-L533`, `electron/exthost/sandbox.ts:L154,L515-L516` | Terapkan allowlist `env` minimal di `manager.ts:L288`, bungkus `process.env` di `host.ts` dengan `Proxy` berizin `requireCapability(hc, ext, "env")`, dan blokir `process.kill`, `process.exit`, `process.abort`, serta `process.chdir` saat dipanggil dari frame ekstensi (`resolveCallerExt()`). |
| **P0-5** | **`V4-SEC-002`** *(High)* | `electron/extensions.ts:L705-L730` (`extReadFile`, `extAsset`) | Ganti pengecekan leksikal `path.normalize` dengan `isRealPathWithin(dir, p, false)` (berbasis `fs.realpathSync`), dan kembalikan `403` untuk symlink yang mengarah ke luar direktori ekstensi. |
| **P0-6** | **`V4-SEC-006`** *(High)* | `electron/preview.ts:L82-L103` (`resolvePreview`) | Tolak prefiks UNC (`/^(?:\/\/|\\\\)/`) serta validasi `s?.root` dan `isPathWithin(resolveRealPath(p), ...)` **sebelum** memanggil `fs.statSync(p)`. |
| **P0-7** | **`V4-SEC-005`** *(High)* | `electron/commands.ts:L517-L525` (`remote_server_*`), `electron/remoteServer.ts:L267-L338`, `electron/remoteDaemonSource.ts:L203-L310` | Teruskan `winIdOf(w)` ke semua handler `remoteServer.ts` dan wajibkan `session.windowId === winId`. Tambahkan cek `requireTrusted` pada `remote_server_connect` serta root scoping dan blokir `isSensitiveFilePath` pada operasi `fs.*`/`proc.*`/`exec` di `remoteDaemonSource.ts`. |
| **P0-8** | **`V4-SEC-004`** *(High)* | `electron/db/index.ts:L38-L48` (`splitUrlPassword`), `L61-L81` (`saveConnection`) | Tambahkan fallback regex `^([a-z+]+:\/\/[^/:@#?]+:)([^@]+)(@.+)$` pada `splitUrlPassword` untuk URI multi-host / karakter khusus. Di `saveConnection`, deteksi perubahan `host`/`port`/`url` dan hapus `secretKey(id)` via `setSecret(ctx, ..., null)` bila tidak ada password baru. |
| **P0-9** | **`V4-FE-001`** *(High)* | `src/env/EnvTab.tsx:L232-L236` (`EnvTab`) | Ketika `masked === true` (`looksSecret(p.key) && !shown.has(p.key)`), sembunyikan isi `<textarea>` multiline di balik pratinjau tersamar (`•••• (N lines hidden)`) dan baru tampilkan teks asli saat pengguna mengklik toggle Eye/EyeOff. |
| **P0-10** | **`V4-FE-002`** *(High)* | `src/browser/BrowserTab.tsx:L23,L43-L47,L51-L74` (`OVERLAY`, `BrowserTab`) | Perbaiki `.cz-suggest` menjadi `.ch-suggest`, tambahkan `.toasts` ke `OVERLAY`, aktifkan `{ attributes: true, attributeFilter: ["class", "style", "hidden", "open"] }` pada `MutationObserver`, batasi sinkronisasi `browserBounds` hanya untuk tab di `focusedGroup` / pane aktif, dan lengkapi dependency `useEffect` dengan `b.device`, `b.inspectMode`, `b.inspected`, dan `b.error`. |

### 2.2 Acceptance Criteria Fase 0
- [ ] `agentSend`, `agentWarm`, `Arena`, `Orchestrator`, `/compact`, dan `Checkpoints` berjalan sukses di jendela Electron nyata (`windowId = 1` dan `windowId = 2`), diverifikasi melalui unit test dengan `Ctx.windowId >= 1` dan `scripts/electron/smoke.mjs`.
- [ ] `npm audit --json` melaporkan **`0` Critical vulnerabilities** pada production dependencies (`mongodb@7.10.0`), dan `electron/db/integration.test.ts` lulus terhadap instance MongoDB nyata.
- [ ] Extension Host test membuktikan ekstensi nol-kapabilitas gagal membaca `NOZEL_WEBVIEW_SECRET` atau `process.env` dan gagal memanggil `process.kill`/`process.exit`; `nozelext://` dan `nozelpreview://` menolak symlink escape & path UNC sebelum `statSync` (`403`).
- [ ] Seluruh 8 handler `remote_server_*` menolak akses lintas-jendela (`winId` berbeda) dan URI DB multi-host tidak pernah menulis password plaintext ke `db-connections.json`.
- [ ] Uji manual & test unit memastikan entri multiline `PRIVATE_KEY` di `EnvTab` tetap tersamar saat mode mask aktif, dan `BrowserTab` tidak menutupi `.toasts` / `.ch-suggest` maupun berkonflik saat split editor.

---

## 3. Fase 1 — Core IDE Craft, Stability & Performance (`v4.0.0` Speed & Local-First Pillars)

- **Tujuan Fase**: Memulihkan kelincahan editor native (nol lag per ketikan, startup lebih ringan, dan memori idle di bawah `<400 MB`), menghilangkan kebocoran resource/proses di backend, memperbaiki bug state/race tersisa, serta memecah monolit teratas secara bedah tanpa *over-engineering*.
- **Estimasi Effort & Risiko**: **7–10 hari kerja** · **Risiko sedang** (perubahan pada `useStore` subscriber, graf impor `actions.ts`, dan pemecahan `byok.ts`/`mcp.ts` menyentuh jalur inti namun terlindungi oleh `npm run typecheck` dan `106` file test).

### 3.1 Performa Editor, Startup & Fondasi React Test (`.test.tsx`)

| Item | Lokasi & Simbol | Rencana Teknis |
|---|---|---|
| **`V4-PERF-001`** *(High)* | `src/editor/documents.ts:L411`, `src/exthost/client.ts:L133,L146`, `src/exthost/commands.ts:L135`, `src/exthost/webview.ts:L185`, `src/app/menus.ts:L309`, `src/App.tsx:L146`, `src/editor/EditorGroup.tsx:L457`, `src/claude/Composer.tsx:L295`, `src/shells/common.tsx:L309-L324` | Keluarkan `cursor` dari Zustand `useStore` ke *micro-store* eksternal (`useSyncExternalStore`, mengikuti pola `subscribeDocMeta` di `documents.ts:L143-L155`) sehingga mengetik tidak membangunkan `useStore`. Ubah seluruh subscriber global ke `subscribeWithSelector` agar `JSON.stringify` tidak berjalan di hot-path pengetikan. |
| **`V4-PERF-002`** *(High)* | `src/App.tsx:L2-L7`, `src/app/actions.ts:L4,L530,L633`, `src/exthost/webview.ts`, `src/exthost/handlers.ts`, `src/claude/claude.ts`, `src/collab/liveShareClient.ts` | Ekstrak state ringan `useWebviews` dari `src/exthost/webview.ts` agar `actions.ts` (`closeTab`, `closeAllTabs`) dan `EditorGroup.tsx` tidak menarik implementasi DOM/iframe webview secara statis — menghilangkan `421.34 kB` preload `actions` di Welcome screen dan membasmi warning `[INEFFECTIVE_DYNAMIC_IMPORT]`. Pindahkan `exthost/handlers.ts`, `claude.ts`, dan `liveShareClient.ts` ke belakang batas *async dynamic import*. |
| **`V4-PERF-003`** *(Medium)* | `src/main.tsx:L9-L15`, `src/i18n/index.ts:L5` (`en.ts`) | Muat `@fontsource` non-default secara dinamis sesuai `design` aktif, dan ubah `src/i18n/en.ts` (`144.93 kB`) menjadi *dynamic import* saat `lang === "en"`. |
| **`V4-PERF-004`** *(Medium)* | `src/panels/TerminalPanel.tsx:L77-L86` | Hapus polling `setInterval(check, 1000)` dan ganti dengan listener reaktif berbasis event `pty-data` / `pty-exit` (debounced `400ms`) agar CPU `0%` saat terminal idle. |
| **React `.test.tsx` Foundation** | `vite.config.ts:L43-L47`, `package.json`, `src/test/` | Tambahkan proyek/environment `happy-dom` (atau `jsdom`) + `@testing-library/react` untuk `.test.tsx` tanpa mengganggu kecepatan test `node` backend; mulai cakupan komponen kritis (`EnvTab`, `BrowserTab`, `AgentArena`, `Overlays`/`useFocusTrap`, `Dashboard`). |

### 3.2 Stabilitas Backend, Streaming I/O, IPC & Keamanan Lanjutan

| Item | Lokasi & Simbol | Rencana Teknis |
|---|---|---|
| **`V4-RT-001`** *(Low → Quick Win)* | `electron/preload.ts:L23-L29` (`window.nozel.on`) | Ganti pendaftaran `ipcRenderer.on("nozel:event", ...)` per pemanggil dengan **1** dispatcher `Map<string, Set<Function>>` tunggal di `preload.ts`, menghilangkan `MaxListenersExceededWarning` secara permanen dan mengubah overhead dispatch menjadi $O(1)$. |
| **`V4-BE-002`** *(High)* | `electron/exthost/host.ts:L1087-L1093`, `electron/exthost/manager.ts:L401-L426`, `electron/worker.ts:L116-L123,L228-L232` | Pasang `parentPort.on("close", () => process.exit(0))` di `host.ts:L1089`, panggil `killTree(child.pid)` pada cabang `utilityProcess` di `worker.ts`, dan eskalasikan `killTree` saat timeout `1500ms` di `exthost/manager.ts`. |
| **`V4-BE-004`** *(High)* & **`V4-BE-003`** *(Medium)* | `electron/db/drivers/mysql.ts:L66-L78`, `electron/db/drivers/postgres.ts:L42-L47,L81-L85`, `electron/db/drivers/sqlite.ts:L141`, `electron/db/index.ts:L147` | Teruskan `database` hasil parse URI ke `mysql.ts:schema`, bungkus `cursor.close()` dalam `try ... finally` serta tambahkan mutex serialisasi per koneksi di `postgres.ts`, dan teruskan argumen `dialect` eksplisit ke `splitStatements`/`isReadQuery` di ketiga driver SQL. |
| **`V4-PERF-005`** *(Medium)* | `electron/db/index.ts:L526` (`exportQuery`), `electron/git.ts:L674-L697` (`gitDiffBranch`) | Tambahkan metode streaming/batch cursor di `Driver` untuk `exportQuery` (mencegah alokasi `1_000_000` baris ke heap RAM), dan ubah `gitDiffBranch` menjadi 1 panggilan `git diff --no-color -U3` tunggal yang dipecah per header `diff --git` (menggantikan hingga 100 spawn berurutan). |
| **`V4-PERF-006`** *(Low)* | `electron/preview.ts:L112`, `electron/exthost/webviews.ts:L201` | Ganti `fs.readFileSync` dengan pembacaan asinkron/streaming (`fs.promises.readFile` / `Readable` berbatas ukuran) agar berkas media/WASM besar tidak memblokir event loop main process. |
| **`V4-BE-005`** *(Medium)* & **`V4-BE-006`** *(Low)* | `electron/testRunner.ts:L422-L454`, `electron/sync.ts:L315-L340`, `electron/exthost/host.ts:L676`, `electron/exthost/api.ts:L261-L271` | Batasi buffer output `testRunner.ts` (`MAX_TEST_OUTPUT = 16 MiB`) + normalisasi `path.resolve(root)`, pakai `-c core.hooksPath=/dev/null -c core.fsmonitor=false` di `sync.ts`, dan panggil `apisByHost.delete(hc)` di awal `init` `exthost/host.ts`. |
| **`V4-SEC-007`..`009`** *(Medium)* | `electron/agents/mcp.ts:L319,L522,L611`, `electron/github.ts:L415-L650`, `electron/codebaseIndex.ts:L97-L100`, `electron/dap.ts:L337`, `electron/runner.ts:L89` | Terapkan `resolveServerEnv(ctx, server.headers)` di `mcp.ts` (`V4-SEC-007`); wajibkan `isTrustedWorkspace` sebelum fallback `gh` CLI di `github.ts` (`V4-SEC-008`); dan gunakan subdirektori temp `0o700` per-user (`-${uid}` atau `userData/tmp`) pada `codebaseIndex.ts`, `dap.ts`, dan `runner.ts` (`V4-SEC-009`). |
| **`V4-FE-003`..`006`** *(Medium)* | `src/panels/AgentArena.tsx:L241-L258,L581`, `src/panels/SecurityCenter.tsx:L63-L96`, `src/remote/RemotePanel.tsx:L420-L421`, `src/app/actions.ts:L679,L866-L890`, `src/env/EnvTab.tsx:L18` | Kunci seluruh tombol `"Pilih Pemenang"` dengan `hasMergeConflict` saat konflik merge Git (`V4-FE-003`); hilangkan double restart ExtHost di `SecurityCenter` (`V4-FE-004`); angkat `watches`/`channels` `RemotePanel` ke store tingkat modul (`V4-FE-005`); dan migrasikan `tabSavers` + `envDrafts` di `retargetTabs` (`V4-FE-006`). |
| **Cold Boot Lazy Imports** | `electron/commands.ts:L12-L26` | Terapkan lazy-import pada driver berat (`db/*`, `mcp`, `liveShare`, `remoteServer`) di main process agar memori idle awal turun dari `461.5 MB` menuju target `<400 MB`. |

### 3.3 Dekomposisi Bedah Monolit (Tanpa Abstraksi Spekulatif)
Lakukan pemecahan file berukuran ekstrem **hanya** pada modul yang menggabungkan tanggung jawab orthogonal dan terbukti menyumbang bug/preload bloat:

1. **`electron/agents/byok.ts` (`3.008` baris → 4 berkas kohesif)**:
   - `byokTools.ts`: tool runner (`Bash`/`Read`/`Edit`/`Write`/`Glob`/`Grep`), `DANGEROUS_CMD_RE`, `checkPermissionPolicy`, *read-only sub-agent*.
   - `byokProviders.ts`: klien HTTP/SSE (OpenAI, Anthropic, Gemini, Ollama) + `isSafeByokUrl`.
   - `byokSessions.ts`: persistensi `.jsonl`, `byokCompact`, migrasi histori.
   - `byok.ts` (~400–600 baris): orkestrasi *turn loop* ramping.
2. **`electron/agents/mcp.ts` (`1.145` baris → 3 berkas)**:
   - `mcpConfig.ts` (load/merge, `resolveServerEnv` untuk `env` dan `headers`, gallery), `mcpTransports.ts` (`stdio`/`http`/`sse`), dan `mcp.ts` (connection pool & public API).
3. **`electron/exthost/host.ts` (`1.094` baris)**:
   - Konsentrasikan seluruh *runtime capability shim* (`process.env` `Proxy`, blokir `process.kill`/`exit`/`abort`, `parentPort.on("close")`) ke `electron/exthost/sandbox.ts`.
4. **`src/app/actions.ts` (`1.338` baris)**:
   - Pisahkan orkestrasi berat (AI/Extension sync, Live Share/Remote actions) dari inti *workspace/tab actions* agar jalur boot tetap ramping dan bebas dari `exthost/webview.ts`.
5. **Stylesheet `src/styles/components.css` (`6.801` baris)**:
   - Ekstrak secara bertahap per fitur ke `src/styles/components/*.css` (mengikuti pola `github-review.css` dan `codebase-intelligence.css`).

### 3.4 Acceptance Criteria Fase 1
- [ ] Mengetik 100 karakter cepat di `CodeEditor` menghasilkan **`0` eksekusi `JSON.stringify`** di subscriber `exthost/*` dan **`0` re-render** pada `Composer.tsx` serta `StatusBar`.
- [ ] `npm run build` selesai dengan **`0` warning `[INEFFECTIVE_DYNAMIC_IMPORT]`** dan chunk `actions-*.js` menyusut signifikan serta tidak membebani preloading Welcome screen.
- [ ] `scripts/electron/smoke.mjs` mencatat **`0` `MaxListenersExceededWarning`** di `SMOKE_CONSOLE` dan `0` orphan child processes setelah jendela ditutup.
- [ ] `exportQuery` mengekspor `100.000+` baris DB secara streaming tanpa lonjakan heap, dan `gitDiffBranch` mengeksekusi tepat **1** proses `git diff`.
- [ ] Suite test React `.test.tsx` aktif di Vitest dan mencakup minimal komponen yang diperbaiki (`EnvTab`, `BrowserTab`, `AgentArena`, `Overlays`).

---

## 4. Fase 2 — Brand Alignment, Minimalist Craft & Developer Ergonomics

- **Tujuan Fase**: Menyelaraskan seluruh pengalaman produk, situs web, dan dokumentasi dengan identitas Alexel Studio sebagai **minimalist, fast, local-first Code Editor & IDE craft**, serta menuntaskan temuan UX/CSP/observabilitas minor.
- **Estimasi Effort & Risiko**: **3–4 hari kerja** · **Risiko rendah** (perubahan tata letak default, *copywriting*, CSS, dan skrip smoke/CSP situs statis).

### 4.1 Rencana Eksekusi Fase 2

| Item / Area | Lokasi & Simbol | Aksi Konkret |
|---|---|---|
| **`V4-UX-001` — Tata Letak Default & CTA Dashboard** | `src/state/store.ts:L181-L190` (`DEFAULT_LAYOUTS`), `src/panels/Dashboard.tsx:L226-L228` (`.dash-quick`, `.btn-claude`) | Ubah default `zen` dan `kawanan` (serta evaluasi seluruh 8 desain di `DEFAULT_LAYOUTS`) menjadi `right: false` agar saat pengguna pertama kali membuka proyek, kanvas kode dan sidebar file/terminal yang bersih tampil lebih dulu (panel AI tetap satu pintasan `Mod+Alt+B` / tombol header). Pada `Dashboard.tsx`, jadikan `"Buka berkas"` / `"Buka Terminal"` / `"Buka Folder"` sebagai aksi visual utama, dan posisikan `"Tanya agen AI"` setara secara netral sebagai alat modular. |
| **Brand Copy & Showcase DB (`V4-UX-003` bagian brand)** | `site/index.html:L613,L1170,L1197`, `README.md:L8,L43-L58`, `package.json:L239` (`synopsis`) | Ubah tab showcase Database `queries.sql` di `site/index.html` dari `"Ask Your Data"` / `"AI is writing the query…"` menjadi eksekusi SQL lokal langsung (`▶ Run query` / `Mod+Enter`) sebagai alur utama dengan opsi asisten query sekunder. Di `README.md` dan `package.json:L239`, dahulukan fitur inti editor lokal, terminal PTY, LSP/DAP, Git, dan built-in devtools sebelum bagian integrasi agen AI opsional. |
| **`V4-UX-003` — CSP Ketat Netlify** | `site/index.html:L16,L337-L1365`, `netlify.toml:L15` | Ekstrak `<style>` dan `<script>` inline di `site/index.html` ke berkas statis lokal (`site/styles.css`, `site/app.js`), dan pertimbangkan self-hosting font agar `'unsafe-inline'` dan domain eksternal dapat dihapus dari `Content-Security-Policy` di `netlify.toml`. |
| **`V4-UX-002` — Cleanup `!important` & Modularisasi CSS** | `src/styles/components.css` (`15` `!important`), `base.css` (`4`), `penguin.css` (`4`), `tokens.css` (`3`), `shells.css` (`1`) | Hilangkan 27 deklarasi `!important` lewat spesifisitas selektor yang rapi dan lanjutkan pemecahan `components.css` (`6.801` baris) per subsistem ke `src/styles/components/`. |
| **Polish Live UX (`UX-013`, `UX-015`, `UX-016`)** | `src/shells/ControlShell.tsx:L97-L100`, `src/styles/shells.css`, `src/app/commands.ts` | Padatkan `.ctl-project`/`.ctl-branch` di `ControlShell` (`<420px`) agar badge proyek tidak terpotong terlalu dini (`UX-013`); selaraskan `paddingBottom` `.zen-column` vs `.settings` untuk clearance `.omnibar` (`UX-015`); dan tambahkan kata kunci/bobot Command Palette agar pencarian `"MCP"` memunculkan `McpManager` di urutan teratas (`UX-016`). |
| **Observabilitas `smoke.mjs` & CDP Opt-In** | `scripts/electron/smoke.mjs`, `electron/main.ts:L58-L60` | Perluas `smoke.mjs` untuk menguji siklus `McpManager`, `BrowserTab` (`browser_create` → `capture` → `close`), multi-window close/cancel, dan ambang batas memori RSS (`system_footprint`); tambahkan flag opt-in `NOZEL_CDP_PORT` khusus `!app.isPackaged` untuk audit CDP desktop. |

### 4.2 Acceptance Criteria Fase 2
- [ ] Membuka workspace baru pada `zen` dan `studio` menampilkan kanvas editor tanpa sidebar chat AI yang terbuka paksa (`right: false`), dan tombol AI tidak lagi mendominasi CTA Dashboard.
- [ ] `https://alexel-studio.netlify.app/` (dan preview lokal `site/`) lulus pemeriksaan CSP tanpa `'unsafe-inline'` di `script-src` maupun `style-src`, dan demo tab `queries.sql` menampilkan eksekusi SQL lokal langsung.
- [ ] `grep -rn '!important' src/styles/` turun menjadi `0` (atau tersisa hanya pada aturan aksesibilitas/reduced-motion yang terjustifikasi).
- [ ] Pencarian `"MCP"` di Command Palette langsung menyorot aksi pembuka `McpManager`, dan `smoke.mjs` memverifikasi RSS idle serta zero-leak `WebContentsView`.

---

## 5. Fase 3 — Ecosystem Dependencies, Build/Packaging & CI/CD Release Hardening

- **Tujuan Fase**: Menjaga kesehatan jangka panjang ekosistem dependensi, memperbaiki celah packaging ASAR pada binary distribusi, memastikan kepatuhan atribusi lisensi (`THIRD_PARTY_NOTICES.md`), dan mengeraskan pipeline CI/Release.
- **Estimasi Effort & Risiko**: **4–6 hari kerja** · **Risiko sedang–tinggi** pada pengujian upgrade major (`electron` 44→45, `typescript` 6→7, `bundled-typescript`, `ioredis` 5→6); wajib diisolasi dalam PR terpisah per paket major.

### 5.1 Rencana Upgrade Dependensi (`42` Paket Outdated & Packaging Hygiene)

1. **Batch 1 — `V4-DEP-005` Hygiene Packaging & Notices (Risiko Rendah, Segera)**:
   - Pindahkan `prettier` (`package.json:L34`) ke `devDependencies` (sudah dibundel Vite ke `dist/assets/`).
   - Tambahkan `ws` ke `external` di `scripts/electron/build.mjs:L19` (atau pindahkan ke `devDependencies` jika tetap dibundel ke `main.cjs` agar tidak terduplikasi di `app.asar`).
   - Pindahkan `fflate` dan `ignore` (`package.json:L93,L95`) dari `devDependencies` ke `dependencies` agar selaras dengan penggunaannya di main process.
   - Sinkronkan `allowScripts` (`package.json:L109`: `"electron@44.7.2"` → sesuai versi lockfile aktif).
   - Perbarui regex `TOOLING` di `scripts/notices.mjs:L9` untuk mengecualikan `@electron/fuses`, `eslint`, `@eslint/js`, `eslint-plugin-react-hooks`, `globals`, dan `typescript-eslint`, lalu jalankan ulang generator agar `THIRD_PARTY_NOTICES.md` mencakup seluruh **5 driver database produksi** dan versi terbaru.
2. **Batch 2 — `V4-DEP-003` Perbaikan `asarUnpack` TypeScript LSP (Risiko Rendah–Sedang)**:
   - Pastikan `electron/lsp.ts:L181-L188` menjalankan `typescript-language-server` secara konsisten melalui `spawnNodeStdioWorker` (`Electron.utilityProcess` yang dapat membaca `app.asar`), atau bundel/unpack seluruh dependency transitifnya agar tidak melempar `ERR_MODULE_NOT_FOUND` pada mesin pengguna dengan system `node`.
3. **Batch 3 — Update `36` Paket Minor & Patch (Risiko Rendah)**:
   - Terapkan batch minor/patch (`@codemirror/*`, `@lezer/common`, `typescript-language-server` `6.1.0`, `vscode-textmate` `9.4.1`, `react`/`react-dom` `19.3.1`, `zustand` `5.1.0`, `lucide-react` `1.91.0`, `marked` `18.4.1`, `@fontsource*`, `vite` `8.4.2`, `@vitejs/plugin-react` `6.3.1`, `vitest` `5.1.2`, `eslint` `10.17.0`, `typescript-eslint` `8.75.0`, `@types/node` `26.6.12`, `mysql2` `3.26.6`, `ws` `8.23.2`, `fflate` `0.8.4`, `ignore` `7.0.17`).
4. **Batch 4 — Evaluasi Terkontrol 4 Paket Major Tersisa & `V4-DEP-002`**:
   - **`ioredis` (`5.11.1 → 6.1.1`)**: Audit perubahan API export/return type pada `electron/db/drivers/redis.ts:L5,L66-L166` dan verifikasi via `integration.test.ts` Redis container.
   - **`electron` (`44.12.1 → 45.7.0`)**: Verifikasi ABI prebuilds `node-pty@1.1.0` & `@parcel/watcher@2.6.0`, `@electron/fuses`, `WebContentsView`, dan 4 custom protocol lintas macOS/Win/Linux; sinkronkan `allowScripts` dan `vite.config.ts` `build.target`.
   - **`typescript` (`6.0.3 → 7.0.2`) vs `bundled-typescript` (`5.9.3 → 7.0.2`)**: **Wajib uji terpisah!** `typescript@7` (Go native / Corsa) berpotensi mengubah struktur `lib/tsserver.js` dan API JS AST (`ts.createSourceFile`) yang dipakai langsung oleh `electron/lsp.ts:L145`, `electron/codebaseIndex.ts:L117`, dan `electron/codebaseAst.ts:L119`. Pertahankan `bundled-typescript` pada cabang `5.9.x`/`6.x` jika TS 7 menghapus JS AST/LSP API yang diperlukan.
   - **`V4-DEP-002` (`tar@7.5.24` & `electron-builder@26.18.1`)**: Pantau rilis `electron-builder`/`app-builder-lib` yang bermigrasi ke `tar > 8.0.1` dan `glob`/`minimatch` terbaru; **dilarang** menjalankan `npm audit fix --force` (berisiko downgrade ke `electron-builder@25.1.0`).

### 5.2 Penguatan CI/CD & Test Gates (`V4-DEP-004` & `V4-DEP-006`)

| Target | Perbaikan Konkret |
|---|---|
| **`.github/workflows/ci.yml`** | Tambahkan `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }`; selaraskan `node-version` ke `24`/`26` (atau matrix `22` & `26`) agar cocok dengan `@types/node@^26.6.5`; tambahkan gate verifikasi sinkronisasi `THIRD_PARTY_NOTICES.md`; dan tambahkan job terpisah (atau service container Postgres/MySQL/Mongo/Redis) untuk menjalankan `electron/db/integration.test.ts` serta suite `.test.tsx` React. |
| **`.github/workflows/release.yml`** | Perketat kondisi `workflow_dispatch`: wajibkan input `tag` bertipe `v*` yang cocok dengan `package.json.version` sehingga `gh release create "main" --draft` tidak pernah terjadi (`L9,L24,L38`); baca versi `@parcel/watcher` secara dinamis dari `package-lock.json` alih-alih hardcode `@2.6.0` (`L70,L73`). |
| **`vite.config.ts` & `scripts/electron/icon.mjs`** | Tambahkan `execArgv: ["--no-experimental-webstorage"]` (atau workspace `happy-dom`/`node`) untuk menghilangkan `35` warning `ExperimentalWarning: localStorage` (`V4-DEP-006`), hapus pola ignore legacy `**/src-tauri/**` (`vite.config.ts:L12`), dan bungkus cleanup `build/.render-icon.cjs` di `scripts/electron/icon.mjs:L25` dalam `try/finally`. |

### 5.3 Acceptance Criteria Fase 3
- [ ] `npm run notices` (atau gate CI notices) menghasilkan diff kosong terhadap `THIRD_PARTY_NOTICES.md`, dan `app.asar` bebas dari duplikasi `prettier`/`ws`.
- [ ] `npm test` berjalan dengan **`0` `ExperimentalWarning: localStorage`** dan mengeksekusi `.test.tsx` React serta `electron/db/integration.test.ts` di CI.
- [ ] Build terpaket (`.dmg` / `.exe` / `.AppImage`) sukses menjalankan TypeScript LSP di mesin dengan maupun tanpa system `node` terpasang (`V4-DEP-003`).
- [ ] `release.yml` menolak `workflow_dispatch` tanpa tag semver `v*` yang valid dan `electron-builder --dir` lulus sebagai dry-run packaging gate.

---

## 6. Explicit Non-Goals (Anti-Bloat Guardrails `v4.0.0`)

Untuk melindungi identitas Alexel Studio sebagai code editor dan IDE lokal yang ringan, cepat, dan terpercaya, `v4.0.0` **secara eksplisit DILARANG** mengambil arah berikut:

1. **Bukan "AI-First" Wrapper atau Dominasi Chrome Chat**: Tidak boleh membuka panel AI secara paksa saat startup pada layout minimalis, tidak boleh menempatkan prompt LLM di atas aksi fundamental editor/terminal/Git, dan tidak boleh mengganti alur langsung SQL/Editor/Debugger dengan generator AI sebagai langkah wajib.
2. **Tanpa Telemetri, Analytics, atau Cloud Account Lock-In**: Pertahankan janji `"Zero Telemetry"` — tidak ada SDK pelacakan penggunaan, crash telemetry otomatis ke server pihak ketiga, ataupun kewajiban login akun cloud untuk memakai editor, LSP, DAP, DB client, maupun ekstensi lokal.
3. **Tanpa Rewrite Framework Berat**: Jangan mengganti arsitektur ramping CodeMirror 6 + `xterm.js` + Zustand + `esbuild` + `utilityProcess` dengan kerangka kerja editor/desktop yang lebih berat, maupun menambahkan state container sekunder yang memperlambat cold start dan latensi pengetikan.
4. **Tanpa Over-Engineering / Abstraksi Spekulatif**: Pemecahan monolit (`byok.ts`, `mcp.ts`, `exthost/host.ts`, `actions.ts`, `components.css`) harus tetap konkret dan berbatas fitur — dilarang membuat hierarki *dependency injection*, factory generik berlapis, atau *plugin microkernel* internal yang tidak diminta.
5. **Tanpa Upgrade Membabi-Buta atau Jalan Pintas Audit**: Dilarang menjalankan `npm audit fix --force` (yang me-downgrade `electron-builder` ke v25), dan dilarang menaikkan `bundled-typescript` ke `7.0.2` sebelum kompatibilitas `tsserver.js` dan JS AST API di `lsp.ts`/`codebaseAst.ts` terverifikasi penuh.
6. **Tanpa Penurunan Kecepatan Startup & Responsivitas**: Tidak ada fitur baru atau migrasi di `v4.0.0` yang boleh menaikkan memori idle di atas baseline `461.5 MB` (target turun ke `<400 MB`), memuat ulang bundle font/locale yang tidak dipakai saat boot, atau mengembalikan `setState` sinkron di hot-path ketikan editor.

---

[← Kembali ke Indeks Arsip (`./README.md`)](./README.md) · [Lihat Katalog Lengkap `37` Temuan (`./04-audit-bug-dan-regresi.md`)](./04-audit-bug-dan-regresi.md)
