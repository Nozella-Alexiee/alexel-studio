# 03. Kesehatan Dependensi, Build/Packaging, CI/CD & Suite Tes

- **Versi Baseline**: `alexel-studio@3.1.0` (commit `6e06f2d` pada branch `main`)
- **Tanggal Audit**: `2026-12-13`
- **Lingkup Dokumen**: Verifikasi baseline build/lint/test, audit keamanan (`npm audit --json`) dan keterkinian (`npm outdated --json`) pada `package.json`/`package-lock.json`, analisis pipeline build (`vite.config.ts`, `scripts/electron/build.mjs`, `electron-builder`, `@electron/fuses`, `vendor/ripgrep`, `THIRD_PARTY_NOTICES.md`), audit workflow GitHub Actions (`.github/workflows/*`), serta evaluasi kualitas dan celah cakupan suite tes (`106` file tes).
- **Dokumen Indeks**: [Kembali ke Manifest & Ringkasan Eksekutif](./README.md)

---

## 1. Ringkasan Eksekutif

Secara keseluruhan, kondisi baseline `v3.1.0` (`6e06f2d`) berada pada status **hijau untuk eksekusi build dan quality gate statis**, dengan catatan penting pada aspek keamanan driver database, hygiene packaging ASAR, sinkronisasi workflow CI/CD, serta celah pengujian komponen UI dan integrasi live:

1. **Verifikasi Baseline Hijau**: Seluruh check utama (`npm run typecheck`, `npm run lint`, `python3 scripts/i18n/missing.py`, `node scripts/contrast.mjs`, `npm test`, `npm run build`) selesai dengan **exit code `0`** dan **zero errors** pada environment `node v26.13.1` / `npm 12.2.3` (`darwin-arm64`).
2. **Keamanan Dependensi (`13` Advisory)**: Terdapat `1` kerentanan **Critical** pada dependency produksi langsung (`mongodb@6.21.0`) yang memerlukan upgrade major ke `mongodb@7.10.0`, serta `1` **High** (`tar@7.5.24`) dan `11` **Moderate** yang seluruhnya berada pada rantai build-time `devDependencies` (`electron-builder@26.18.1`).
3. **Keterkinian Paket (`42` Outdated)**: Mayoritas paket yang tertinggal (`37` paket) adalah update patch/minor berisiko rendah (`@codemirror/*`, `vite`, `vitest`, `react`, `eslint`, `lucide-react`, `zustand`), sementara `5` paket memerlukan perencanaan upgrade major berisiko tinggi (`electron` `44.12.1 → 45.7.0`, `typescript` `6.0.3 → 7.0.2`, `bundled-typescript` `5.9.3 → 7.0.2`, `mongodb` `6.21.0 → 7.10.0`, `ioredis` `5.11.1 → 6.1.1`).
4. **Build, Packaging & Notices Hygiene**: Ditemukan duplikasi paket di `app.asar` (`prettier` dan `ws`), pin `allowScripts` yang tertinggal (`electron@44.7.2` vs lockfile `44.12.1`), `1` warning Rolldown `[INEFFECTIVE_DYNAMIC_IMPORT]` pada `src/exthost/webview.ts`, risiko resolusi dependency `typescript-language-server` saat dieksekusi oleh system `node`, serta `THIRD_PARTY_NOTICES.md` yang kedaluwarsa dan kehilangan seluruh `5` driver database produksi.
5. **CI/CD & Cakupan Tes**: `ci.yml` berjalan di Node `22` sementara kode/types menarget `@types/node@^26.6.5`; `release.yml` meng-hardcode `@parcel/watcher-*@2.6.0` dan berisiko membuat draft release bertag `main` via `workflow_dispatch`. Di sisi tes, `105/106` file (`662/672` tes) lulus, namun terdapat **0 tes render React/DOM** (`.test.tsx` dikecualikan), **0 tes live DB/LSP/PTY** di CI, dan **35** `ExperimentalWarning: localStorage` di Node `v26.13.1`.

---

## 2. Hasil Verifikasi Baseline (`v3.1.0` @ `6e06f2d`)

Seluruh perintah dijalankan secara read-only pada `/Users/mac/Project-Alex/nozel-code` (`2026-12-13T13:01Z`) tanpa mengubah kode sumber, manifest, maupun lockfile.

### 2.1 Status Git & Riwayat Commit

- **`git status -s`** (exit code `0`): hanya menampilkan dua direktori untracked pre-existing:
  ```text
  ?? docs/alexel-studio-flashback.mp4
  ?? docs/ig-v3.0.0/
  ```
- **`git log -n 5 --oneline`** (exit code `0`):
  ```text
  6e06f2d (HEAD -> main, origin/main, origin/HEAD) feat(site): replace Hero stage with minimalist pure code-editor vector motion
  32c7c66 (tag: v3.1.0) release(v3.1.0): complete post-audit fixes, full v3 UI wiring, and What's New site update
  6a62adf (tag: v3.0.0) feat(site): remake v3.0.0 download page with 6-pillar showcase, About Founder (nozel.my.id), and mobile polish
  476e9a5 fix(v3.0.0): comprehensive backend & frontend audit fixes (IPC origin, CSP WS, LSP/remote RunAsNode, session keys, rebase reword, Windows tests)
  4e0dafb Merge branch 'feat/v3.0.0' into main (Alexel Studio v3.0.0)
  ```

### 2.2 Tabel Hasil Perintah Baseline

| Pemeriksaan | Perintah | Durasi | Exit Code | Ringkasan Output / Metrik |
|---|---|---:|---:|---|
| **TypeScript Check** | `npm run typecheck` (`tsc --noEmit -p . && tsc --noEmit -p tsconfig.electron.json`) | `26.19s` | `0` | `0` error, `0` warning (stdout kosong) |
| **ESLint Check** | `npm run lint` (`eslint .`) | `44.30s` | `0` | `0` error, `0` warning (stdout kosong) |
| **i18n Parity Check** | `python3 scripts/i18n/missing.py` | `<1s` | `0` | Stdout kosong (`0` key `tl("...")` yang hilang dari `src/i18n/en.ts`) |
| **WCAG AA Contrast** | `node scripts/contrast.mjs` | `<1s` | `0` | `0 gagal dari 168 pasangan` (`21` pasangan × `8` desain) |
| **Test Suite** | `npm test` (`vitest run` `v5.0.3`) | `49.36s` | `0` | Files: `105 passed \| 1 skipped \| 0 failed (106 total)`<br>Tests: `662 passed \| 10 skipped \| 0 failed (672 total)`<br>Internal Vitest: `47.55s` (`106` workers, ~`779ms` startup/worker) |
| **Production Build** | `npm run build` (`tsc && tsc -p tsconfig.electron.json && vite build && node scripts/electron/build.mjs`) | `46.05s` | `0` | Vite client: `1.66s`, `2287 modules transformed`, `304` output entries di `dist/` (`7.6M`)<br>Electron: `7` bundle `.cjs` di `dist-electron/` (`884K`)<br>`1` warning Rolldown `[INEFFECTIVE_DYNAMIC_IMPORT]` |

### 2.3 Metrik Artefak & Codebase

Berdasarkan pengukuran langsung terhadap direktori proyek:
- **Ukuran Disk (`du -sh`)**: `dist` = `7.6M`, `dist-electron` = `884K`, `node_modules` = `750M`.
- **Komposisi File (`src/`, `electron/`, `site/`)**: total `429` file (`116,143` baris):
  - `src/`: `258` file, `67,172` baris (`.ts`: `165` file / `32,405` baris; `.tsx`: `84` file / `23,618` baris; `.css`: `8` file / `11,148` baris; `.svg`: `1` file / `1` baris).
  - `electron/`: `157` file `.ts`, `47,606` baris.
  - `site/`: `14` file (`1` `.html` = `1,365` baris; `12` `.jpg`; `1` `.png`).
  - `scripts/`: `12` file utilitas build, packaging, notices, signing, contrast, dan i18n.

---

## 3. Audit Keamanan & Kesehatan Dependensi (`npm audit` & `npm outdated`)

### 3.1 Manifest & Batas `dependencies` vs `devDependencies`

`package.json` (`version: "3.1.0"`, `"type": "module"`, `license: "MIT"`) dan `package-lock.json` (`lockfileVersion: 3`) mencatat total `642` paket dalam dependency graph (`59` prod, `571` dev, `89` optional, `13` peer).

Pada `package.json:L25-L37`, terdapat `11` production `dependencies`: `@parcel/watcher` (`^2.6.0`), `bundled-typescript` (`npm:typescript@^5.9.3`), `ioredis` (`^5.11.1`), `mongodb` (`^6.21.0`), `mysql2` (`^3.24.6`), `node-pty` (`^1.1.0`), `pg` (`^8.23.1`), `pg-cursor` (`^2.22.1`), `prettier` (`^3.9.10`), `typescript-language-server` (`^6.0.2`), dan `ws` (`^8.22.0`).

Ditemukan tiga inkonsistensi batas dependency:
1. **`prettier` di `dependencies` (`package.json:L34`)**: `prettier` hanya diimpor oleh renderer (`src/editor/prettierFormat.ts`) dan sudah dibundel oleh Vite ke `dist/assets/` (chunk `typescript`, `babel`, `postcss`, `html`, `yaml`, `markdown`, `estree`, `standalone`). Tidak ada satu pun file di `electron/` yang mengimpor `prettier`, sehingga menempatkannya di `dependencies` membuat `electron-builder` ikut mengemas `node_modules/prettier` ke dalam `app.asar` tanpa pernah dipakai di main process.
2. **`ws` dibundel ganda (`package.json:L36` vs `scripts/electron/build.mjs:L19`)**: `ws` diimpor di `electron/ide.ts:L13`, `electron/jupyter.ts:L10`, dan `electron/liveShare.ts:L12`. Karena `ws` **tidak** dimasukkan ke array `external` pada `scripts/electron/build.mjs:L19`, `esbuild` membundel `ws` langsung ke dalam `dist-electron/main.cjs`, sementara `electron-builder` tetap menyalin `node_modules/ws` ke `app.asar` karena berada di `dependencies`.
3. **`fflate` dan `ignore` di `devDependencies` (`package.json:L93,L95`)**: Kedua paket ini dipakai oleh main process (`electron/extensions.ts:L9`, `electron/managedServers.ts:L10`, `electron/updater.ts`, `electron/search.ts:L8`). Hal ini berjalan normal hanya karena `esbuild` membundelnya ke `dist-electron/*.cjs` (keduanya tidak berada di `external`), namun secara semantik menyesatkan bila kelak ada audit lisensi atau perubahan opsi `external`.

### 3.2 Analisis `npm audit --json` (`13` Vulnerabilities)

Perintah `npm audit --json` selesai dengan exit code `1` dan melaporkan **`13` total vulnerabilities** (`1 critical`, `1 high`, `11 moderate`, `0 low`, `0 info`):

#### A. `mongodb` — **CRITICAL** (Direct Production Dependency)
- **Versi terpasang**: `6.21.0` (`package.json:L29`, rentan pada rentang `3.3.3 - 7.9.0-dev.20261119.sha.37e6a04c`). Perbaikan resmi membutuhkan upgrade semver-major ke **`mongodb@7.10.0`**.
- **Rincian Advisory**:
  - `GHSA-qmhq-mh7j-xr7c` (**Critical**): Validasi SRV (`mongodb+srv://`) pada MongoDB Node.js driver dapat di-bypass untuk mengarahkan trafik database ke luar domain yang diharapkan.
  - `GHSA-77w5-j825-v4qm` (**High**): Penanganan timeout dapat mengekspos balasan database milik pengguna/sesi lain.
  - `GHSA-c5cf-gf4q-92vj` (**Moderate**): Kerancuan `OIDC ENVIRONMENT` mem-bypass `ALLOWED_HOSTS` dan berisiko membocorkan bearer token.
- **Analisis Dampak Kode (`electron/db/drivers/mongo.ts`)**:
  - Driver hanya mengimpor tipe `type { Document, MongoClient }` (`L5`) dan melakukan dynamic import `{ MongoClient, BSON } = await import("mongodb")` (`L154`).
  - Permukaan API yang dipakai (`L155-L254`) bersifat standar dan terbatas: `new MongoClient(url, { serverSelectionTimeoutMS: 10_000, appName: "Alexel Studio" })`, `client.connect()`, `client.db(...)`, `client.close()`, `BSON.EJSON.parse/serialize(..., { relaxed: true })`, `db.command(...)`, `db.admin().serverInfo()`, `db.listCollections({}, { nameOnly: true }).toArray()`, serta operasi CRUD/cursor standar (`find` + `.sort/.skip/.project/.limit/.toArray`, `findOne`, `aggregate`, `countDocuments`, `distinct`, `insertOne`, `insertMany`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, `drop`, `estimatedDocumentCount`).
  - **Rekomendasi**: Upgrade `mongodb` ke `7.10.0` memiliki prioritas tertinggi untuk rilis `v4.0.0`, dengan verifikasi kompatibilitas `BSON.EJSON`, tipe `Sort` (`mongo.ts:L180` saat ini sudah memakai cast `as never`), serta eksekusi penuh `electron/db/integration.test.ts` terhadap MongoDB live container.

#### B. `tar` (`<=8.0.1`) — **HIGH** (`22` Advisories, Transitive Dev-Only)
- **Versi terpasang**: `tar@7.5.24`, tertarik oleh dua rantai di bawah `electron-builder@26.18.1`:
  1. `electron-builder@26.18.1` → `app-builder-lib@26.18.1` → `tar@^7.5.7`
  2. `electron-builder@26.18.1` → `app-builder-lib@26.18.1` → `@electron/rebuild@4.2.1` → `node-gyp@12.4.0` → `tar@^7.5.4`
- **Rincian Advisory**: `21` High dan `1` Moderate, mencakup symlink containment/escape (`GHSA-mhqm-9wj8-w7r4`, `GHSA-jmj2-9c5q-vw73`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-6wwr-g865-f46r`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-3wwj-8j6r-q339`), PAX header injection/forgery (`GHSA-rgjp-p5j7-w36x`, `GHSA-qv2w-fc3h-pm27`, `GHSA-p96f-8xj2-g85p`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ffhw-4r4q-5cwv`), DoS/OOM (`GHSA-7c32-79xj-j3jp`, `GHSA-72fp-85cc-g945`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-9239-v992-p74f`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-343g-5v7x-x325`), dan async/sync unpack (`GHSA-25mm-r35j-6hgm`, `GHSA-98v3-7xjr-fg83`, `GHSA-wpwg-r92p-fjjh`).
- **Penilaian**: Hanya digunakan saat packaging build (`devDependencies`), tidak ikut masuk ke `app.asar` runtime. Perbaikan menunggu pembaruan upstream `app-builder-lib`/`node-gyp` ke `tar > 8.0.1` (jangan dipaksakan via `overrides` tanpa uji kompatibilitas karena `tar` v7→v8 adalah semver-major).

#### C. Rantai Packaging `electron-builder` (`11` Paket) — **MODERATE** (Dev-Only)
- **Paket terdampak**: `electron-builder` (direct), serta transitif `glob` (`<=14.0.5`, `GHSA-c6wh-w8c3-cv3g`), `minimatch` (`7.0.0 - 11.0.7`, `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`), `@electron/asar`, `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder-squirrel-windows`, `electron-winstaller`, `rimraf`, `temp`.
- **Anomali Dist-Tag**: `npm view electron-builder dist-tags --json` menunjukkan `latest: "26.18.0"`, `v26: "26.18.1"`, `next: "27.0.0-alpha.17"`. Hal ini menjelaskan mengapa `npm outdated` melaporkan `Current: 26.18.1` vs `Wanted/Latest: 26.18.0`, dan `npm audit` menyarankan downgrade semver-major ke `electron-builder@25.1.0`. **Jangan menjalankan `npm audit fix --force`** karena downgrade ke v25 dapat merusak kompatibilitas packaging Electron 44+.

### 3.3 Analisis `npm outdated --json` (`42` Outdated Packages)

`npm outdated --json` (exit code `1`) mencatat `42` paket yang memiliki versi lebih baru. Berikut pengelompokan berdasarkan profil risiko upgrade menuju `v4.0.0`:

#### A. Kategori Upgrade Major Berisiko Tinggi (`5` Paket)

| Paket | Terpasang | Wanted | Latest | Analisis Dampak & Risiko |
|---|---:|---:|---:|---|
| `electron` | `44.12.1` | `44.12.2` | `45.7.0` | **Major (`44 → 45`)**: Mengubah versi Chromium (saat ini `vite.config.ts:L15` menarget `chrome130`) dan ABI Node.js. Wajib memverifikasi kompatibilitas N-API prebuilds `node-pty@1.1.0` dan `@parcel/watcher@2.6.0`, `@electron/fuses`, perilaku `WebContentsView` (`electron/browser.ts`), custom protocol (`app://nozel`, `nozelpreview://`, `nozelext://`, `nozelweb://`), serta menyelaraskan `allowScripts` di `package.json:L109` (yang masih tertulis `electron@44.7.2`). |
| `typescript` | `6.0.3` | `6.0.3` | `7.0.2` | **Major (`6 → 7`, TypeScript native Go / Corsa)**: Perubahan besar toolchain compiler. Wajib menguji `tsc --noEmit` terhadap `tsconfig.json` dan `tsconfig.electron.json`, dukungan `typescript-eslint@8.75.0` terhadap AST/program API TS 7.0, serta kompatibilitas plugin Vite/esbuild. |
| `bundled-typescript` | `5.9.3` | `5.9.3` | `7.0.2` | **Major (`5.9 → 7.0`, alias `npm:typescript@^5.9.3`)**: **Sangat sensitif di runtime!** Dipakai langsung oleh `electron/lsp.ts:L145` (`bundledPath("bundled-typescript/lib/tsserver.js")`), `electron/codebaseIndex.ts:L117`, dan `electron/codebaseAst.ts:L119` (`ts.createSourceFile` dan traversal AST). Karena TS 7.0 (Go native) mengubah/menghapus struktur `lib/tsserver.js` dan JS-in-process AST API, **jangan melakukan upgrade `bundled-typescript` ke `7.x` secara membuta** tanpa memvalidasi keberadaan API JS AST dan `tsserver.js`. |
| `mongodb` | `6.21.0` | `6.22.0` | `7.10.0` | **Major (`6 → 7`)**: Diperlukan untuk menutup `1` Critical + `1` High + `1` Moderate advisory pada driver database (`electron/db/drivers/mongo.ts`). Permukaan API di `mongo.ts` bersih dan terbatas; perlu verifikasi `BSON.EJSON`, typing `Sort`, serta live test `integration.test.ts`. |
| `ioredis` | `5.11.1` | `5.11.1` | `6.1.1` | **Major (`5 → 6`)**: Hanya digunakan di `electron/db/drivers/redis.ts:L5,L66-L166` (`new IORedis(...)`, `connect`, `type`, `ttl`, `get`, `hgetall`, `lrange`, `llen`, `sscan`, `scard`, `zrange`, `zcard`, `xrange`, `call`, `info`, `scan`, `pipeline`, `disconnect`). Perlu verifikasi breaking change v6 (default vs named export `Redis`, engine Node, dan return type `client.call()`). |

#### B. Kategori Update Minor & Patch Berisiko Rendah (`36` Paket + `1` Anomali Dist-Tag)

Seluruh `36` paket berikut aman dijadwalkan dalam batch pembaruan minor/patch dengan regresi test suite normal (sementara `electron-builder` `26.18.1 → 26.18.0` hanyalah anomali dist-tag `latest` vs `v26`):

- **Editor & Language Ecosystem (`12` paket)**: `@codemirror/autocomplete` (`6.20.3 → 6.20.4`), `@codemirror/commands` (`6.11.1 → 6.11.2`), `@codemirror/lang-java` (`6.0.2 → 6.0.3`), `@codemirror/lang-markdown` (`6.5.2 → 6.5.3`), `@codemirror/lint` (`6.9.7 → 6.9.8`), `@codemirror/lsp-client` (`6.3.0 → 6.3.2`), `@codemirror/merge` (`6.12.2 → 6.13.0`), `@codemirror/search` (`6.7.2 → 6.7.3`), `@codemirror/view` (`6.43.14 → 6.44.3`), `@lezer/common` (`1.5.3 → 1.5.7`), `typescript-language-server` (`6.0.2 → 6.1.0`), `vscode-textmate` (`9.3.2 → 9.4.1`).
- **Framework, State & UI (`11` paket)**: `react` (`19.3.0 → 19.3.1`), `react-dom` (`19.3.0 → 19.3.1`), `@types/react` (`19.3.0 → 19.3.3`), `zustand` (`5.0.15 → 5.1.0`), `lucide-react` (`1.55.0 → 1.91.0`), `marked` (`18.1.1 → 18.4.1`), `@fontsource-variable/{fira-code,fredoka,jetbrains-mono,nunito,space-grotesk}` (`5.3.0 → 5.3.1`), `@fontsource/ibm-plex-mono` (`5.3.0 → 5.3.2`).
- **Build, Lint, Test & Runtime Utilities (`13` paket)**: `vite` (`8.3.4 → 8.4.2`), `@vitejs/plugin-react` (`6.1.2 → 6.3.1`), `vitest` (`5.0.3 → 5.1.2`), `eslint` (`10.16.0 → 10.17.0`), `typescript-eslint` (`8.74.0 → 8.75.0`), `globals` (`17.13.0 → 17.15.0`), `@types/node` (`26.6.5 → 26.6.12`), `prettier` (`3.9.10 → 3.10.2`), `mysql2` (`3.24.6 → 3.26.6`), `ws` (`8.23.1 → 8.23.2`), `fflate` (`0.8.3 → 0.8.4`), `ignore` (`7.0.12 → 7.0.17`).
- **Native Modules (Sudah Mutakhir)**: `node-pty` (`1.1.0`) dan `@parcel/watcher` (`2.6.0`) berada pada versi terbaru dan harus dijaga selaras dengan ABI `electron` dan workflow `release.yml`.

---

## 4. Audit Pipeline Build, Packaging & Notices Hygiene

### 4.1 Konfigurasi TypeScript, ESLint & Vite Renderer (`vite.config.ts`)

1. **Konfigurasi TypeScript (`tsconfig.json`, `tsconfig.electron.json`, `tsconfig.node.json`)**:
   - Renderer (`tsconfig.json:L1-L25`) menarget `target: "ES2020"`, `moduleResolution: "bundler"`, `strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `noFallthroughCasesInSwitch: true`, dan mereferensikan `tsconfig.node.json` (`composite: true` untuk `vite.config.ts`).
   - Electron (`tsconfig.electron.json:L1-L17`) menarget `target: "ES2022"`, `lib: ["ES2022"]`, `types: ["node"]`, `strict: true`, `noEmit: true`.
   - **Catatan**: `esbuild` (`scripts/electron/build.mjs:L12`) menarget `node22` sementara `tsconfig.electron.json:L3` menarget `ES2022`. Penggunaan API Node 22+ (seperti `node:sqlite`) tetap lolos karena `skipLibCheck: true` dan `@types/node@^26.6.5`.
2. **ESLint 10 Flat Config (`eslint.config.mjs:L1-L36`)**:
   - Memadukan `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks` (`rules-of-hooks: "error"`, `exhaustive-deps: "warn"` untuk `src/**/*.{ts,tsx}`), serta `globals.node` untuk `electron/**/*.ts` dan `scripts/**/*.{js,mjs,cjs}`.
   - Mengabaikan `dist/`, `dist-electron/`, `release/`, `release-local/`, `vendor/`, `site/`, `build/`, `public/`, `node_modules/`.
3. **Vite 8 Build & `[INEFFECTIVE_DYNAMIC_IMPORT]` (`vite.config.ts:L6-L47`)**:
   - `vite.config.ts:L12` masih menyisakan pola ignore legacy `**/src-tauri/**` dari era port pra-Electron.
   - `build.target` diset ke `"chrome130"` (`L15`) dengan `chunkSizeWarningLimit: 900` (`L16`) dan `manualChunks` (`L19-L39`) untuk 3 vendor chunk:
     - `vendor-react` (`react`, `react-dom`, `scheduler`): `218.76 kB` (`68.27 kB` gzip).
     - `vendor-codemirror` (9 paket inti `@codemirror/*` dan `@lezer/*`, sengaja mengecualikan `@codemirror/merge` dan `@codemirror/lang-*` agar lazy-load): `415.03 kB` (`134.24 kB` gzip).
     - `vendor-markdown` (`marked`, `dompurify`): `113.93 kB` (`37.08 kB` gzip).
   - **Akar Masalah Warning `[INEFFECTIVE_DYNAMIC_IMPORT]`**: Pada `npm run build`, Vite/Rolldown mencetak 1 warning:
     ```text
     [INEFFECTIVE_DYNAMIC_IMPORT] src/exthost/webview.ts is dynamically imported by src/app/actions.ts but also statically imported by src/editor/EditorGroup.tsx, src/exthost/handlers.ts, src/panels/ExtViews.tsx, src/panels/WebviewFrame.tsx, src/panels/WebviewTab.tsx, dynamic import will not move module into another chunk.
     ```
     Tepatnya, `src/app/actions.ts:L530` (`closeTab`) dan `src/app/actions.ts:L633` (`closeAllTabs`) melakukan `await import("../exthost/webview")`, namun `src/exthost/webview.ts` sudah diimpor secara statis oleh `src/editor/EditorGroup.tsx:L15`, `src/exthost/handlers.ts:L16`, `src/panels/ExtViews.tsx:L11`, `src/panels/WebviewFrame.tsx:L13`, dan `src/panels/WebviewTab.tsx:L3`. Karena `EditorGroup.tsx` dan `exthost/handlers.ts` berada pada static boot graph, code-splitting dinamis di `actions.ts` menjadi tidak efektif.
   - **Chunk Terbesar di `dist/assets/` (dari total `304` output entries)**:
     - `typescript-BGRXE7JS.js`: `891.47 kB` (`209.29 kB` gzip) — parser TypeScript Prettier (lazy-loaded via `src/editor/prettierFormat.ts:L50`), nyaris menyentuh batas `900 kB`.
     - `onig-CwjCXqnP.wasm`: `473.15 kB` (`162.41 kB` gzip) — `vscode-oniguruma` WASM.
     - `actions-QeVF_H6f.js`: `421.34 kB` (`140.63 kB` gzip) — `src/app/actions.ts` (`1,338` baris) mengimpor secara statis LSP, dokumen editor, extension client, language registry, dan Claude panel ke jalur boot awal (`src/App.tsx:L2`).
     - `vendor-codemirror-yc9ktWwR.js`: `415.03 kB` (`134.24 kB` gzip).
     - `terminals-DiqUiRM8.js`: `356.77 kB` (`92.26 kB` gzip) — `@xterm/xterm` + addons.
     - `index-BKug9GcD.css`: `170.96 kB` (`34.06 kB` gzip) — gabungan `11,148` baris CSS dari `8` file.

### 4.2 Bundle Electron (`scripts/electron/build.mjs`) & Packaging `electron-builder`

`scripts/electron/build.mjs:L22-L39` mengompilasi `7` entry point CJS dengan `esbuild` (`platform: "node"`, `target: "node22"`, `minify: true`, `sourcemap: false` pada `buildAll()`, sekaligus membersihkan sisa `*.map` lama dan menyuntikkan `__ALEXEL_UPDATE_PUBKEY__` dari `process.env.ALEXEL_UPDATE_PUBKEY`):

| Bundle Output (`dist-electron/`) | Entry Point (`electron/`) | Ukuran `esbuild` | Filesystem (`ls -lh`) | Waktu Build |
|---|---|---:|---:|---:|
| `dist-electron/main.cjs` | `electron/main.ts` | `684.1kb` | `684K` | `147ms` |
| `dist-electron/exthost.cjs` | `electron/exthost/host.ts` | `116.4kb` | `116K` | `121ms` |
| `dist-electron/codebaseWorker.cjs` | `electron/codebaseWorker.ts` | `48.9kb` | `49K` | `91ms` |
| `dist-electron/extractor.cjs` | `electron/extractor.ts` | `10.4kb` | `10K` | `107ms` |
| `dist-electron/stdioWorker.cjs` | `electron/stdioWorker.ts` | `2.0kb` | `2.0K` | `35ms` |
| `dist-electron/preload.cjs` | `electron/preload.ts` | `744b` | `744B` | `28ms` |
| `dist-electron/browserPreload.cjs` | `electron/browserPreload.ts` | `640b` | `640B` | `28ms` |

Array `external` pada `scripts/electron/build.mjs:L19` berisi `9` paket (`electron`, `node-pty`, `@parcel/watcher`, `bundled-typescript`, `pg`, `pg-cursor`, `mysql2`, `mongodb`, `ioredis`), **tanpa `ws`**.

Temuan penting pada konfigurasi `electron-builder` v26 (`package.json:L114-L260`):
1. **Pin `allowScripts` Tertinggal (`package.json:L108-L113`)**: `allowScripts` masih mengizinkan `"electron@44.7.2": true`, padahal `package-lock.json` telah menyelesaikan `electron` ke `44.12.1`. Package manager atau environment yang menegakkan `allowScripts` secara ketat akan memblokir postinstall binary Electron `44.12.1`. Selain itu, hook `"postinstall"` (`package.json:L18`) menyetel `chmod 0o755` pada `node_modules/node-pty/prebuilds/{darwin-arm64,darwin-x64}/spawn-helper` dengan `catch{}` senyap.
2. **Risiko `asarUnpack` pada `typescript-language-server` (`package.json:L127-L136` & `electron/lsp.ts:L181-L188`)**:
   - `asarUnpack` mengekstrak `node_modules/node-pty/**`, `node_modules/@parcel/**`, `node_modules/typescript-language-server/**`, `node_modules/bundled-typescript/**`, dan 4 bundle worker (`exthost.cjs`, `extractor.cjs`, `stdioWorker.cjs`, `codebaseWorker.cjs`).
   - Pada `electron/lsp.ts:L181-L185`, TypeScript LSP (`bundledPath("typescript-language-server/lib/cli.mjs")`) lebih memilih dijalankan dengan **system `node`** (`whichBin("node")`) apabila tersedia, sebelum fallback ke `spawnNodeStdioWorker`. Karena **system `node` tidak dapat membaca modul di dalam `app.asar`**, setiap dependency transitif `typescript-language-server` yang ter-hoist di `node_modules/` (misalnya `vscode-languageserver`, `vscode-jsonrpc`, `commander`, `deepmerge`) yang tidak berada di bawah `node_modules/typescript-language-server/**` akan tetap terkunci di dalam `app.asar` dan berisiko melempar `ERR_MODULE_NOT_FOUND` pada mesin pengguna yang memiliki system `node`.
3. **Hardening `@electron/fuses` (`scripts/electron/afterPack.mjs:L13-L59`)**:
   - `buildFuseOptions()` mengunci `RunAsNode: false`, `EnableCookieEncryption: true`, `EnableNodeOptionsEnvironmentVariable: false`, `EnableNodeCliInspectArguments: false`, `OnlyLoadAppFromAsar: true`, serta `resetAdHocDarwinSignature: platform === "darwin"`.
   - `hasMacAsarIntegrity()` (`L40-L48`) secara cerdas mematikan `EnableEmbeddedAsarIntegrityValidation` pada macOS hanya jika `Info.plist` tidak memiliki `ElectronAsarIntegrity` sehingga build ad-hoc tanpa Apple Developer certificate tetap dapat berjalan.
4. **Bundling `vendor/ripgrep` (`scripts/ripgrep/targets.mjs` & `fetch.mjs`)**:
   - `targets.mjs:L1-L16` mem-pin `ripgrep` `VERSION = "15.2.0"` beserta checksum SHA-256 untuk 5 target (`mac-arm64`, `mac-x64`, `linux-x64`, `win-x64`, `win-arm64`). Seluruh 5 folder target tersedia lokal di `vendor/ripgrep/` dan disalin via `extraResources` (`package.json:L251-L259`) ke `Resources/ripgrep`.
   - `fetch.mjs:L1-L63` memverifikasi SHA-256 sebelum ekstraksi dan menolak path traversal `..` pada `.zip`.
5. **Skrip Pendukung Lainnya (`scripts/electron/icon.mjs` & `scripts/sign-release.mjs`)**:
   - `scripts/electron/icon.mjs:L25` membuat file sementara `build/.render-icon.cjs` dan menghapusnya secara sinkron setelah `execFileSync` tanpa blok `try/finally` (berisiko meninggalkan file temp jika render icon gagal).
   - `scripts/sign-release.mjs:L1-L38` menggunakan `node:crypto` Ed25519 untuk menandatangani `latest*.yml` menjadi `latest*.yml.sig`.

### 4.3 Ketidaksinkronan `THIRD_PARTY_NOTICES.md` & `scripts/notices.mjs`

- `THIRD_PARTY_NOTICES.md` (`68` baris, `57` baris paket) **tidak sinkron** dengan `package.json` (`68` baris paket yang seharusnya tercatat).
- **Hilang `11` paket**, termasuk **kelima driver database produksi** (`ioredis`, `mongodb`, `mysql2`, `pg`, `pg-cursor`), ditambah `@electron/fuses`, `eslint`, `@eslint/js`, `eslint-plugin-react-hooks`, `globals`, dan `typescript-eslint`.
- Versi `electron` di `THIRD_PARTY_NOTICES.md:L53` juga masih tercatat `44.7.2` (bukan `44.12.1`).
- **Celah Logika di `scripts/notices.mjs:L9`**: Regex `TOOLING`:
  ```js
  const TOOLING = /^(@types\/|typescript$|vite$|vitest$|esbuild$|electron-builder$|@vitejs\/)/;
  ```
  tidak menyertakan `@electron/fuses`, `eslint`, `@eslint/js`, `eslint-plugin-react-hooks`, `globals`, maupun `typescript-eslint`, sehingga jika `npm run notices` dijalankan saat ini, seluruh dev-only linter akan ikut tercatat ke dalam notices produksi.

---

## 5. Audit Workflow CI/CD (`.github/workflows/`)

### 5.1 `.github/workflows/ci.yml` (`L1-L33`)

- **Konfigurasi**: Berjalan pada `push` ke `main` dan semua `pull_request`, permissions minimal `contents: read` (`L8-L9`), matrix 3 OS `[ubuntu-latest, macos-latest, windows-latest]` dengan `fail-fast: false` (`L13-L16`), menggunakan `actions/checkout@v4` dan `actions/setup-node@v4` (`node-version: 22`, `cache: npm`).
- **Langkah**: `npm ci` → `npm run typecheck` → `npm run lint` (Linux only) → `test -z "$(python3 scripts/i18n/missing.py)"` (Linux only) → `npm test` → `npx vite build && node scripts/electron/build.mjs`.
- **Celah yang Ditemukan**:
  1. **Ketidakcocokan Versi Node**: CI berjalan di `node-version: 22`, sedangkan `@types/node` (`package.json:L76`) bertipe `^26.6.5` dan runtime lokal developer memakai `v26.13.1`. Ada risiko penggunaan fitur/API Node 24–26 yang lolos typecheck lokal tetapi gagal saat eksekusi di Node 22 CI.
  2. **Tidak Ada `concurrency` Cancel-in-Progress**: Push beruntun ke PR akan menumpuk beberapa job matrix 3-OS secara paralel tanpa membatalkan run yang usang.
  3. **Tidak Ada Pengecekan Notices / Dry-Run Packaging**: CI belum memverifikasi apakah `THIRD_PARTY_NOTICES.md` masih sinkron dengan `package.json`, dan tidak menjalankan dry-run `electron-builder --dir`.
  4. **Action Tags Mutable**: Menggunakan tag mayor `@v4` alih-alih commit SHA yang di-pin.

### 5.2 `.github/workflows/release.yml` (`L1-L179`)

- **Arsitektur Job**:
  1. `draft` (`L17-L40`): Membuat tepat 1 GitHub draft release terlebih dahulu (mencegah race multi-draft pada job OS paralel) dan memvalidasi `TAG == v$(package.json.version)` bila dipicu oleh tag `refs/tags/v*`.
  2. `build` (`needs: draft`, matrix `--mac`, `--win`, `--linux`, `L42-L149`): Memasang `rpm` di Linux, menjalankan `npm ci`, memasang biner arsitektur kedua `@parcel/watcher`, memperbarui `repository.url` di `package.json` (`L76`), menjalankan `npm test`, menyematkan `ALEXEL_UPDATE_PUBKEY` (atau mengekstrak SPKI dari `ALEXEL_UPDATE_PRIVATE_KEY`) saat `npm run build`, mengunduh ripgrep target OS (`scripts/ripgrep/fetch.mjs`), menjalankan `electron-builder` dengan signing/notarization opsional, serta menandatangani `release/latest*.yml` menjadi `.yml.sig` via `scripts/sign-release.mjs`.
  3. `verify` (`needs: build`, `L151-L179`): Memverifikasi bahwa hanya ada `1` rilis untuk `$TAG`, memastikan semua **`12` artefak wajib** tersedia (`Alexel-Studio-mac-{arm64,x64}.{dmg,zip}`, `Alexel-Studio-win-{x64,arm64}.exe`, `Alexel-Studio-linux-{amd64.deb,x86_64.AppImage,x86_64.rpm}`, `latest-mac.yml`, `latest.yml`, `latest-linux.yml`) plus `3` `.yml.sig` bila key dikonfigurasi, lalu mempromosikan rilis (`--draft=false --latest`).
- **Temuan & Risiko**:
  1. **Risiko `workflow_dispatch` Membuat Draft Rilis `main` (`L9, L24, L38-L39`)**: Validasi tag (`L24`) hanya berjalan `if: startsWith(github.ref, 'refs/tags/v')`. Jika `workflow_dispatch` dijalankan manual pada branch `main`, `github.ref_name` bernilai `main` sehingga job `draft` akan melewati validasi versi dan mengeksekusi `gh release create "main" --draft`.
  2. **Hardcoded `@parcel/watcher-*@2.6.0` (`L70, L73`)**: Langkah instalasi cross-arch (`npm install --no-save --force @parcel/watcher-darwin-x64@2.6.0 @parcel/watcher-darwin-arm64@2.6.0` dan varian `win32`) meng-hardcode versi `2.6.0`. Jika `@parcel/watcher` di-upgrade di `package.json` tanpa memperbarui `release.yml`, prebuild cross-arch akan tidak cocok.
  3. **Mutasi Workspace CI (`L70, L73, L76`)**: Kombinasi `npm install --no-save --force` dan `npm pkg set` memodifikasi `node_modules` dan `package.json` setelah `npm ci`.

### 5.3 `.github/workflows/pages.yml` (`L1-L32`)

- Berjalan hanya sebagai fallback manual (`workflow_dispatch`, karena deploy situs utama berada di Netlify via `netlify.toml`), sudah memiliki `concurrency: { group: pages, cancel-in-progress: true }`, mengganti placeholder `[GITHUB-USER]/alexel-studio` pada `site/index.html`, dan men-deploy ke GitHub Pages.

---

## 6. Evaluasi Kualitas Suite Tes, Skipped Tests & Celah Cakupan

### 6.1 Profil Eksekusi (`vite.config.ts:L43-L47`) & Baseline `npm test`

- **Konfigurasi Vitest**: `include: ["src/**/*.test.ts", "electron/**/*.test.ts"]`, `testTimeout: 30_000` (untuk mengantisipasi tes PowerShell Windows), dan tidak mendefinisikan `environment` (default `node`). Tidak ada dependensi test DOM/React (`jsdom`, `happy-dom`, `@testing-library/react`) di `package.json`.
- **Hasil Eksekusi**:
  - `105 passed | 1 skipped | 0 failed` dari `106` file tes (`56` di `electron/`, `50` di `src/`).
  - `662 passed | 10 skipped | 0 failed` dari `672` tes individual.
  - Durasi wall-clock `49.36s` (internal Vitest `47.55s`: `tests 77%`, `import 15%`, `transform 8%`, `worker 1%`; memunculkan `106` worker dengan rata-rata startup ~`779ms`).

### 6.2 Rincian `10` Tes yang Di-Skip

| File Tes | Status File | Alasan & Mekanisme Skip |
|---|---|---|
| `electron/db/integration.test.ts` | `6 tests \| 6 skipped` (seluruh file) | `describe.skipIf(!env.ALEXEL_IT_PG)` (`L15`, 3 tes), `describe.skipIf(!env.ALEXEL_IT_MYSQL)` (`L52`, 1 tes), `describe.skipIf(!env.ALEXEL_IT_MONGO)` (`L77`, 1 tes), `describe.skipIf(!env.ALEXEL_IT_REDIS)` (`L98`, 1 tes). Variabel env tidak diset baik secara lokal maupun di `ci.yml`. |
| `electron/runner.test.ts` | `21 passed \| 3 skipped` (`24` total) | `const onWin = process.platform === "win32"` (`L126`) menjaga blok `describe.skipIf(!onWin)("Run Windows: eksekusi nyata lewat PowerShell")` (`L127-L151`). Di macOS/Linux, 3 tes eksekusi `powershell.exe` ini otomatis di-skip. |
| `electron/nativePrebuilds.test.ts` | `4 passed \| 1 skipped` (`5` total) | `it.runIf(!!process.env.CI && process.platform !== "linux")` (`L49-L51`) mengecek agar `node-pty/build/Release/{pty,conpty}.node` tidak menimpa folder `prebuilds/` di CI. Di mesin lokal tanpa `process.env.CI`, tes ini di-skip. |

### 6.3 Akar Masalah `35` Warning `ExperimentalWarning: localStorage`

Selama `npm test`, stderr mencatat **`35` kemunculan** peringatan:
```text
ExperimentalWarning: localStorage is not available because --localstorage-file was not provided.
```
- **Penyebab**: Runtime Node `v26.13.1` mengekspos getter Web Storage eksperimental pada `globalThis.localStorage` yang mengeluarkan warning satu kali per proses worker ketika modul atau helper membaca/mengecek keberadaan `localStorage` tanpa flag `--localstorage-file` atau `--no-experimental-webstorage`.
- **Titik Pemicu**: Karena Vitest menjalankan seluruh `106` file di environment `node`, modul/tes yang mengakses `globalThis.localStorage` — seperti `src/i18n/index.ts:L12`, `src/design/designs.ts:L168,L176`, `src/lib/ipc.ts:L54`, `src/App.tsx:L84`, `src/test/actions.test.ts:L31`, `src/test/criticalCoreFixes.test.ts:L44`, dan `src/test/httpState.test.ts:L25` — memicu warning tersebut pada `35` worker terpisah.
- **Opsi Mitigasi untuk `v4.0.0`**: Menambahkan `execArgv: ["--no-experimental-webstorage"]` atau `--localstorage-file` / `setupFiles` pada konfigurasi `test` di `vite.config.ts`, atau memisahkan workspace project Vitest (`node` untuk `electron/`, `jsdom`/`happy-dom` untuk `src/`).

### 6.4 Penilaian Kualitas vs. Celah Cakupan

#### A. Subsistem dengan Pengujian Backend yang Kuat dan Nyata
Suite tes backend di `electron/` tidak sekadar stub dangkal; beberapa subsistem penting diuji dengan proses, socket, dan protokol nyata:
- `electron/liveShare.test.ts` (`L1-L273`): Menjalankan `LiveShareRelayServer` nyata di atas `ws`, memverifikasi penolakan auth (`4001`), WebRTC signaling, sinkronisasi ChangeSet/CRDT + `baseVersion` conflict, proteksi hijack terminal read-only, batas `2 MiB` `maxPayload`, dan `startLiveShareHost` cleanup.
- `electron/remoteServer.test.ts` (`L1-L200`): Menguji penolakan injeksi argumen `buildRemoteDaemonTransport`, men-spawn stdio daemon lokal via `connectRemoteServer`, memverifikasi multiplexing `fs.*`, `watch.event`, channel `lsp` + `agent` paralel, `expectedMtime` conflict, batas baca `20 MiB`, dan `stopWindowRemoteServers`.
- `electron/codebaseIndex.test.ts` (`L1-L508`): Membundel `codebaseWorker.ts` dengan `esbuild` (`L272, L449`), menguji worker IPC nyata, `node:sqlite` FTS5 + `busy_timeout` lock contention lintas `worker_threads`, ekstraksi AST call-graph, serta fallback mock HTTP Ollama `autoEmbed`.
- `electron/jupyter.test.ts` (`L1-L152`): Menjalankan mock server REST + WebSocket Jupyter nyata untuk menguji `kernelSpecs`, cleanup `DELETE` saat WS gagal, `restart()`, `EACCES`, dan blokir workspace untrusted.
- `electron/updater.test.ts` (`L1-L150`): Menjalankan `macSwapScript()` nyata (`ditto` + rollback) di macOS, verifikasi SHA-512 `updatePrepare()`, single-flight dedupe, dan penolakan path traversal.
- `electron/worker.test.ts` (`L1-L113`): Mem-fork `stdioWorker.ts` terbundel, menguji `afterPack.mjs` `buildFuseOptions`, dan menjalankan static scan agar tidak ada file produksi `electron/*.ts` yang menyetel `ELECTRON_RUN_AS_NODE`.

#### B. Celah Cakupan Kritis (Coverage Gaps)
1. **Nol Tes Rendering React/DOM (`.test.tsx`)**: `vite.config.ts:L44` mengecualikan `.test.tsx`, dan tidak ada environment DOM (`jsdom`/`happy-dom`) maupun `@testing-library/react`. Meski 7 file `.tsx` diimpor ke `.test.ts` untuk helper murni, seluruh **`84` file `.tsx`** (`src/App.tsx`, 4 lazy shells, ~34 panel di `src/panels/*`, `CodeEditor.tsx`, `TerminalPanel.tsx`, `ClaudePanel`, `DbPanel`, `ApiPanel`, `DockerPanel`, `BrowserTab`, `NotebookView`, `RemotePanel`) tidak memiliki tes render JSX, fokus modal/dialog, shortcut keyboard, ataupun interaksi UI di Vitest.
2. **Boundary Main Process, Preload & Browser Partition (`0` Tes Langsung)**: `electron/main.ts`, `electron/preload.ts`, dan `electron/browserPreload.ts` tidak memiliki unit test langsung (protokol kustom `app://nozel`, `nozelpreview://`, `nozelext://`, `nozelweb://`, header CSP, siklus hidup multi-window `WindowCtx`, single-instance lock, dan permukaan `contextBridge` `window.nozel`). `electron/browser.test.ts` hanya berjalan di atas mock `BrowserWindow`/`WebContentsView`/`dialog`.
3. **Worker, Agent RPC & Project Store Belum Teruji**: `electron/extractor.ts` (`0` tes), `electron/agents/rpc.ts` (`0` tes langsung), dan `electron/projects.ts` (`0` tes langsung). Selain itu, proses spawn nyata `lspStart` (`electron/lsp.ts`) dan `node-pty` spawn/resize/kill (`electron/pty.ts`) belum dieksekusi dalam Vitest.
4. **Driver Database Produksi Tidak Pernah Teruji di CI**: `electron/db/db.test.ts` memverifikasi parser dan risk guard (`parseMongo`, `mongoRisk`, `splitRedis`, `redisRisk`, `riskOf`), tetapi fungsi driver nyata (`postgresDriver`, `mysqlDriver`, `mongoDriver`, `redisDriver`) hanya dijalankan di `electron/db/integration.test.ts` yang **100% di-skip** di CI maupun run lokal standar (tidak ada service container di `ci.yml`).
5. **Cakupan Tidak Langsung pada Extension Host & Updater Signature**: `18` modul internal di `electron/exthost/` (`api-languages.ts`, `api-parity.ts`, `api-window.ts`, `api-workspace.ts`, `memento.ts`, `sandbox.ts`, `tasks.ts`, `tests.ts`, dll.) hanya teruji secara tidak langsung lewat `host.test.ts`/`paritySandbox.test.ts`, dan integrasi penandatanganan Ed25519 `scripts/sign-release.mjs` vs verifikasi di `electron/updateFeed.ts` belum memiliki cross-check end-to-end penuh di `updateFeed.test.ts`.
