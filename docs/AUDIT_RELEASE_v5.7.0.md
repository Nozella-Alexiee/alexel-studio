# Total Security, Regression & Release Audit — Alexel Studio `v5.7.0`

**Date**: 2026-12-30  
**Branch**: `main` (graduated from `pro` via `--no-ff` merge; CM6 baseline archived at tag **`v5.6.2-legacy`** `b8e4463`)  
**Engine**: **Monaco Editor `0.58.0`** + **Electron `45.8.2`** + **DOMPurify `3.5.2`** (dual-layer override)  
**Identity**: `dev.alexel.studio` · `Alexel Studio` · `alexel://` · `releaseChannel: "stable"` · `version: "5.7.0"`

---

## 1. Automated Verification Gates

| # | Gate | Result |
|---|---|---|
| 1 | `grep -rn "@codemirror\|@lezer" src electron vite.config.ts package.json` | **PASS — 0 matches (`ZERO_CM6_REFS: OK`)** |
| 2 | Pro identity leftover scan (`Alexel Studio Pro`, `alexel-pro`, `0.3.0-beta`, `dev.alexel.studio.pro`, `alexel-studio-pro`) | **PASS — 0 runtime leaks** (only intentional `stripChannelTag` unit test strings & comments in `electron/update.ts`) |
| 3 | `npm run typecheck` (`tsc --noEmit -p . && tsc --noEmit -p tsconfig.electron.json`) | **PASS — exit 0** |
| 4 | `npm run lint` (`eslint .`) | **PASS — exit 0** (0 errors, 0 warnings) |
| 5 | `npm run build` (`tsc && tsc -p tsconfig.electron.json && vite build && node scripts/electron/build.mjs`) | **PASS — exit 0** (`3691` modules, `dist/` `12 MB`, `dist-electron/` `840 KB`) |
| 6 | Single Monaco worker invariant (`dist/assets/*.worker*.js`) | **PASS — Only `editor.worker-9yALF1G_.js` (`333K`)** |
| 7 | Bundled MIT TextMate grammars & Seti icons | **PASS — 7 lazy grammar chunks + `onig.wasm` (`462K`) + `seti-BYvugthT.woff` (`36K`)** |
| 8 | DOMPurify patch (`dist/assets/`) | **PASS — `3.4.17` absent; `3.5.2` active (`vendor-markdown-BvwNzzc5.js`)** |
| 9 | `!important` invariant (`components.css`, `shells.css`, `settings-overlays.css`) | **PASS — 0 occurrences (`ZERO_IMPORTANT: OK`)** |
| 10 | `npm test` (full 102-file Vitest suite) | **PASS — 101 passed \| 1 skipped (102 files), 634 passed \| 10 skipped (644 tests)** |
| 11 | `npm audit --omit=dev` | **PASS — 0 production vulnerabilities** |
| 12 | `alexel-studio-regression-auditor` (MCP) | **PASS — 0 issues across all 7 checks** (`missingWatchClasses`, `undefinedCssVars`, `brokenMenuCmds`, `brokenTerminalSafe`, `missingIpcHandlers`, `jsxHtml5Entities`, `staleCopy`) |
| 13 | `ui-surface-auditor` (MCP) | **PASS** (`transparentOverlays: 0`, `unportaledSidebarModals: 0`, `hasSelectOptionRule: true`, `webviewBodyTransparent: false`, `dropMenuHidden: true`, `drawerHidden: true`; 1 known `backdropContainers`: `.shell-aurora .sidebar`) |

---

## 2. Extension Host Compatibility Prober (Static + Live Probe)

Executed via `exthost-compat-prober` (`runLiveProbe: true`, `6287 ms`) against rebuilt `dist-electron/exthost.cjs` (`183 KB`):

- **Static check**: **0 `hardBlocked`** across all 10 installed extensions.
- **Live activation**: **9 / 10 activated cleanly** (`0` sandbox / Proxy invariant crashes):
  - `dbaeumer.vscode-eslint` `3.0.34` — **OK (`367 ms`)**
  - `Anthropic.claude-code` `2.1.358` — **OK (`367 ms`)** *(uses `createRequire`, `vm` exemption)*
  - `PKief.material-icon-theme` `5.40.0` — **OK (`27 ms`)**
  - `openai.chatgpt` `26.51218.51550` — **OK (`195 ms`)** *(uses `worker_threads` exemption)*
  - `saoudrizwan.claude-dev` `4.1.26` — **OK (`1520 ms`)** *(uses `createRequire`, `worker_threads`/`v8`/`diagnostics_channel`/`sqlite` exemptions)*
  - `GitHub.vscode-github-actions` `0.32.3` — **OK (`207 ms`)**
  - `ms-vscode.powershell` `2025.4.0` — **OK (`46 ms`)**
  - `sst-dev.opencode` `1.0.0` — **OK (`2 ms`)**
  - `ms-python.python` `2026.4.0` — **OK (`109 ms`)**
  - `ZiShuo.opencode` `0.1.0` — *Expected duplicate command collision* (`command 'opencode.openTerminal' already exists` because `sst-dev.opencode` registered it first; not a host regression).
- **Live Webview resolution**: **6 / 6 resolved (`failedViews: []`)**, all `hasCsp: true`:
  - `claude-dev.SidebarProvider` (`1140 B`, `hasCsp: true`, `hasUnsafeEval: true` — third-party extension CSP meta)
  - `claudeVSCodeSidebar`, `claudeVSCodeSidebarSecondary`, `claudeVSCodeSessionsList` (`11364–11365 B`, `hasCsp: true`, `hasUnsafeEval: false`)
  - `chatgpt.sidebarView`, `chatgpt.sidebarSecondaryView` (`12973 B`, `hasCsp: true`, `hasUnsafeEval: false`)

---

## 3. Zero-Trust Security Audit & Independent Diff Verification

### Trust Boundaries Audited
| # | Boundary | Status |
|---|---|---|
| 1 | Electron 45 Fuses (`afterPack.mjs`), `app://` (`corsEnabled`, `stream`, strict `404 nosniff`, path traversal), `alexel://` deep-link + OAuth (`timingSafeEqual`, PKCE `S256`, loopback CSP) | **PASS** |
| 2 | Auto-updater cross-channel isolation (`stable` rejects `pro-v*`), SHA-512 + URL prefix + `safeName` + macOS bundle SHA-256 manifest | **PASS** *(Ed25519 optional when `ALEXEL_UPDATE_PUBKEY` unset in CI)* |
| 3 | Monaco `0.58.0` link opener (`http`/`https` only), `isTrusted: false` markdown (0 `isTrusted: true` matches in `src/`), dual-layer DOMPurify `3.5.2`, local TextMate/Oniguruma WASM with `>5000` char / `50 ms` guard | **PASS** |
| 4 | Extension Host sandbox, CSS sanitization (`sanitizeCssValue`), `electron/store.ts` (`ALLOWED_STORE_KEYS`, Pro carry-over removed) | **PASS** *(3 pre-existing baseline hardening items logged below)* |
| 5 | `site/` CSP (`vercel.json`), zero-eval `safeSandbox.ts`, HTML5 entity hygiene (0 `dangerouslySetInnerHTML`, 0 `&nearr;`) | **PASS** |

### Release Findings Fixed in `v5.7.0`
1. **Light-theme `--syn-escape` contrast (`src/styles/tokens.css`)**: Added explicit `--syn-escape` overrides for `[data-design="zen"]` (`#8b4513`) and `[data-design="kawanan"]` (`#a31515`) so light themes never inherit dark pale gold `#d7ba7d`.
2. **Empty `LanguageConfiguration` guard (`src/extensions/textmate.ts`)**: Checked `Object.keys(mc).length > 0` before calling `setLanguageConfiguration` so unsupported extension configs cannot wipe Monaco built-in rules.
3. **Document lifecycle safety (`src/editor/documents.ts`)**: Added `if (oldPath === newPath) return;` self-rename guard (prevents undo stack reset & breakpoint deletion), chained `detachLspForPath(oldPath)` → `attachLspForDoc(d)`, forwarded `langInfo` in `showInView`, and called `bumpDocMeta()` in `redetectLanguages`. Added regression test in `src/test/monacoPhase3.test.ts`.

### Pre-Existing Baseline Hardening Backlog (Target `v5.7.1`)
1. **[MEDIUM] `electron/exthost/manager.ts` (`hasDiskSettings`)**: On fresh profiles lacking `settings.json`, `doStart` / `handleExternalUri` / `handleMainAuthGetSession` fall back to renderer-supplied trust/allowlist arrays instead of failing closed.
2. **[MEDIUM] `electron/exthost/host.ts` & `electron/exthost/sandbox.ts` (`Object.assign(wrappedReq, rawReq)`)**: Copies shared `rawReq.cache` / `extensions` / `main` onto `createRequire()` wrappers for restricted extensions. Restrict copy to `resolve` unless full unrestricted caps apply.
3. **[LOW] `electron/exthost/api-workspace.ts`**: `vscode.workspace.isTrusted` is hardcoded `true`; wire authoritative `isTrustedWorkspace` state from main process.
4. **[INFO] Non-blocking notes**: Ed25519 pubkey enforcement in packaged builds once key secret is configured; `sanitizeCssValue` extra `image-set`/`cross-fade`/`src(` blocking; `OAUTH_USER_AGENT` / `ALEXEL_USER_AGENT` string bump alignment (`5.0.0` → `5.7.0`); `src/lib/mock.ts` legacy diff literal `"codemirror-merge"`; optional `devDependencies` `electron-builder` transitive advisories.

---

## 4. VS Code 2026 Visual Fidelity & Feature Upgrades (Pre-Push Preview)
- **Exact sRGB Elevation Hierarchy** (sampled directly from VS Code screenshot):
  - Editor / Gutter / Breadcrumbs / Minimap / Active Tab / Terminal: **deepest `#151a1b`**
  - Titlebar / Activity Bar / Explorer Sidebar / Status Bar: **elevated `#202425`**
  - Inactive Tab Strip: **elevated `#292d2f`** with **rounded recessed `#151a1b` active tab (`6px 6px 0 0`)**
  - Borders `#313537`, selected Explorer row `#393c3e`, active line `rgba(255, 255, 255, 0.045)`, modified Git `#e2c08d`
- **Bundled MIT VS Code Seti File Icons**: `src/assets/seti/{seti.woff,vs-seti-icon-theme.json}` + `src/components/setiIcons.ts` (folders stay chevron-only unless overridden by extension icon theme).
- **Title Case Explorer Headings & Root Dir Fix**: `Explorer`, `Open Editors`, workspace root, `Outline`, `Timeline`; fixed stray `/` on root-level files (`package.json`).
- **New VS Code Features**:
  - Title Bar **`← →` Back / Forward** navigation history (`src/app/navHistory.ts`, `Ctrl+-` / `Ctrl+Shift+-`).
  - Explorer **`Timeline`** collapsible accordion (Git file commits via `api.gitLogFiltered` + local Time-Travel snapshots via `api.historyList`).
  - Status Bar **`><` Remote SSH** quick toggle, **`{}`** language icon, and **Notification Bell** with opaque history popover (max 30 entries).

## 5. macOS `arm64` Packaging & Local Install
- **Old bundles & Dock entries removed**: Deleted old `/Applications/Alexel Studio.app` & `/Applications/Alexel Studio Pro.app`, removed both duplicate Dock icons (24 → 22), preserved `~/Library/Application Support/` userData.
- **Installed app**: `/Applications/Alexel Studio.app` (`v5.7.0`, `dev.alexel.studio`, URL scheme `alexel`, `300M`), pinned to Dock slot **14** right after Visual Studio Code (`23` total Dock items).
- **`codesign --verify --deep --strict`**: **PASS** (build & installed).
- **Electron 45 Fuses**: `RunAsNode: Disabled`, `EnableCookieEncryption: Enabled`, `EnableNodeOptionsEnvironmentVariable: Disabled`, `EnableNodeCliInspectArguments: Disabled`, `EnableEmbeddedAsarIntegrityValidation: Enabled`, `OnlyLoadAppFromAsar: Enabled`.

## 6. Published Cross-Platform Release Matrix (`v5.7.0` — `Latest`)
Release URL: `https://github.com/Nozella-Alexiee/alexel-studio/releases/tag/v5.7.0` (`isDraft: false`, 18 total assets including 7 primary installers, 2 macOS zips, 6 blockmaps, and 3 `latest*.yml` feeds).

- **Linux** (`ubuntu-latest` CI run `52707697162`): **PASS**
- **Windows** (`windows-latest` CI rerun `52707697162`): **PASS** *(bumped `beforeAll` timeout in `src/test/documents.test.ts` to `30_000 ms` locally to prevent future cold-import flakes)*
- **macOS** (`arm64` + `x64`): Built locally with exact CI flags (`-c.mac.identity=null`, dual `@parcel/watcher-darwin-*`, pinned `ripgrep mac-*`) after GitHub Actions `macos-latest` timed out in queue (`15m` capacity constraint: *"The job was not acquired by Runner of type hosted even after multiple attempts"*); zero repo signing secrets configured.

| Platform | File | Size | SHA-256 |
|---|---|---|---|
| macOS ARM64 | `Alexel-Studio-mac-arm64.dmg` | `125.5 MB` (`131,590,717 B`) | `bbeb395003e697c79e68d60f4ff879906c86622f99a83bfc02193d9c4748a6bd` |
| macOS Intel | `Alexel-Studio-mac-x64.dmg` | `132.4 MB` (`138,809,705 B`) | `c2423911d75b4168cc4aedef486eb7d134b579254846743c97d7250ca1c8b4b9` |
| Windows x64 | `Alexel-Studio-win-x64.exe` | `120.4 MB` (`126,251,170 B`) | `8ff3b9f33dabd13c58da6ecf6db7b3d564492dc0a49481132446e1b792a0e5ce` |
| Windows ARM64 | `Alexel-Studio-win-arm64.exe` | `114.6 MB` (`120,121,963 B`) | `6dac18d3cc4d9f7fe583281d820f7169d20b99124ad90fb6ae66e1b043748186` |
| Linux `.deb` | `Alexel-Studio-linux-amd64.deb` | `105.7 MB` (`110,799,516 B`) | `a543f6e4ca4562da84a5dcc8f3a038c75ba9911bde418c140e503c2cea1364b7` |
| Linux `.AppImage` | `Alexel-Studio-linux-x86_64.AppImage` | `131.5 MB` (`137,926,505 B`) | `7958714220f2538853e23ec2cd2fdde8acd7f2303eec4385d3f198f9268c97ac` |
| Linux `.rpm` | `Alexel-Studio-linux-x86_64.rpm` | `92.9 MB` (`97,401,674 B`) | `3012b4629ac00596e7e2468fe7cdd57e84163e65f1cfb6255d8e85e2098a240b` |

## 7. Web Downloader (`site/` — `https://alexelstudio.my.id/`) & Portfolio Verification
- **`site/` build & tests**: `tsc --noEmit`, Vite client + SSR prerender (6 routes + `sitemap.xml` synced to `site/public/sitemap.xml`), **19/19 tests passed**.
- **MCP auditors**: `alexel-studio-regression-auditor` **0/0/0/0/0/0/0**, `ui-surface-auditor` **0 transparentOverlays / 0 unportaledSidebarModals**.
- **Live `/browser` audit (`http://localhost:4174/`)**:
  - Zero console errors, zero failed network requests, zero broken images, zero `&nearr;` entities.
  - All 7 `/download` URLs, MB sizes, and 64-char SHA-256 digests verified; `/changelog` (`v5.7.0 Latest`) & `/docs` clean; mobile `390x844` zero overflow & opaque drawer OK.
  - **Caught & fixed**: Navbar Features `.drop-menu a` inherited `height: 32px` from `.nav-primary a`, causing vertical overlap. Fixed in `site/src/styles/global.css` (`height: auto`, `line-height: 1.35`, `width: 276px`), rebuilt, and re-verified via `/browser` (all 4 items `54.47px` tall, zero overlap, `7.25px` bottom clearance, opaque surface).
- **`Portofolio-Alex`**: Updated `src/data/porto.js` & `src/data/en.js` to `v5.7.0` / `https://alexelstudio.my.id/` (commit `c83ed14`, fast-forward pushed on top of `f1011d6`). Left remote branches `origin/seo/person-schema-and-crawlability` & `origin/redesign/neo-alexel-verse` untouched per user instruction.
