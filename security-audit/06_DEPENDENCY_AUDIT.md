# 06 — Dependency & Supply Chain Audit

## 1. Lockfile & Registry Integrity (`package-lock.json`)
- **Format**: `lockfileVersion: 3`, **636** locked packages (`637` total entries including root).
- **Integrity Hashes**: `0` entries missing `integrity` (`sha512`).
- **Registry Sources**: `100%` resolved from `https://registry.npmjs.org/`.
- **Packages with `hasInstallScript: true` (5)**:
  - `node-pty@1.1.0` (dependency — native PTY prebuilds + `postinstall` chmod)
  - `@parcel/watcher@2.6.0` (dependency — native file watcher)
  - `esbuild@0.28.2` (devDependency — build bundler)
  - `electron-winstaller@5.4.0` (devDependency, transitive under `electron-builder`)
  - `fsevents@2.3.3` (optional macOS watcher)
- **Unenforced `allowScripts` (`package.json:107-112`)**: Lists `electron@44.7.2`, `node-pty@1.1.0`, `@parcel/watcher@2.6.0`, `esbuild@0.28.2`, but standard `npm ci` / `npm install` ignores this field (a LavaMoat key) unless `.npmrc` sets `ignore-scripts=true` or `@lavamoat/allow-scripts` is executed.

## 2. Key Direct & Transitive Package Inventory

| Package | Locked Version | Scope | Security & Supply Chain Notes |
|---|---|---|---|
| `electron` | `44.7.2` | devDep (runtime shell) | Unconfigured Electron Fuses (`ALEXEL-19`); check live Electron/Chromium advisories. |
| `node-pty` | `1.1.0` | runtime dep | `asarUnpack` native `.node`/`.dll`/`.exe`; `hasInstallScript: true`. |
| `@parcel/watcher` | `2.6.0` | runtime dep | `asarUnpack`; `release.yml:66,69` runs `npm install --no-save --force` for cross-arch. |
| `ws` | `8.22.0` | runtime dep | Used by `ide.ts` / `jupyter.ts` / `dap.ts`. |
| `pg` / `pg-cursor` | `8.23.1` / `2.22.1` | runtime dep | Externalized in `build.mjs`; Postgres SSL default fixed in `ALEXEL-17`. |
| `mysql2` | `3.24.6` | runtime dep | Externalized in `build.mjs`; `multipleStatements: false` enforced. |
| `mongodb` (`bson`) | `6.21.0` (`6.10.4`) | runtime dep | Externalized in `build.mjs`; `\u0024out` bypass addressed in `ALEXEL-17`. |
| `ioredis` | `5.11.1` | runtime dep | Externalized in `build.mjs`; strict `READ` command allowlist for RO connections. |
| `dompurify` | `3.4.17` | renderer bundle | Sound sanitizer; bypassed only by custom post-sanitize regex in `markdown.ts` (`ALEXEL-03`). |
| `marked` | `18.1.1` | renderer bundle | Paired with `DOMPurify`. |
| `fflate` | `0.8.3` | main bundle | Synchronous ZIP extraction; `boundedFilter` gaps fixed in `ALEXEL-20`. |
| `typescript-language-server` | `6.0.2` | runtime dep | `tsserver.fallbackPath` untrusted workspace issue addressed in `ALEXEL-01`. |
| `electron-builder` | `26.15.3` | devDep (build) | Pulls transitive `got@11.8.6`, `unzipper@0.12.5`, `tar@7.5.22`, `semver@5.7.2`/`6.3.1`, `minimatch@3.1.5`/`5.1.9`, `undici@6.29.0`. Build-time only. |

## 3. Binary & Runtime Downloaders

| Downloader | Pinning / Checksum Status | Findings |
|---|---|---|
| `scripts/ripgrep/fetch.mjs` | Pinned version (`15.2.0`) & hardcoded SHA-256 in `targets.mjs` | Cache hit skips re-hashing (`ALEXEL-26`). |
| `electron/dap.ts` (`js-debug`) | Pinned `v1.140.0` + hardcoded SHA-256 | Missing `gunzipSync` `maxOutputLength` (`ALEXEL-20`). |
| `electron/managedServers.ts` (`MANAGED`) | Pinned Open VSX versions + hardcoded SHA-256 | `TOOL_SERVERS` unpinned; `unzipSync`/`gunzipSync`/`sha256` URL gaps (`ALEXEL-20`). |
| `electron/extensions.ts` | Checks SHA-256 when published; proceeds when `null` (`unavailable`) | `pkg.icon` unbounded `unzipSync`; `0o755` set before trust (`ALEXEL-05`, `ALEXEL-20`). |
| `electron/agents/install.ts` | Floating `/latest`; checks Open VSX `sha256` & npm `shasum` | Unchecked `sha256` URL origin; unbounded inflate/gunzip; extension hijack regex (`ALEXEL-05`, `ALEXEL-20`). |
| `electron/updater.ts` | Same-origin `latest*.yml` SHA-512 only | Missing cryptographic signature (`ALEXEL-11`) & quit-time TOCTOU (`ALEXEL-19`). |

## 4. Live Advisory Verification & Post-Fix Results
Executed `npm audit` and applied non-breaking `npm audit fix`:
- **Pre-fix confirmed advisories**: `cross-spawn` (Critical: `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f`), `dompurify` (High: `GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`), `electron` (High: `GHSA-jr5w-w6x2-84p9`), `ws` (High: `GHSA-37g9-w4hg-h9qr`), `fast-uri` (Moderate).
- **Post-fix (`npm audit --omit=dev`)**: **`found 0 vulnerabilities`** across all production runtime dependencies.
- **Remaining dev-only transitive advisories**: `glob` / `minimatch` (Moderate) and `tar` (High) under `electron-builder` (build-time devDependency only; `--force` avoided to prevent breaking downgrade to `electron-builder@25.1.0`).
