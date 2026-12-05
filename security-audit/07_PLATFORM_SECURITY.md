# 07 — Platform-Specific Security Assessment

## 1. macOS Assessment
- **Signing & Hardened Runtime**: `package.json:155-156` configures `"identity": null` and `"hardenedRuntime": false`. Verified via `codesign -dvvv` on `release/mac-arm64/Alexel Studio.app`: ad-hoc linker-signed (`flags=0x20002(adhoc,linker-signed)`), `TeamIdentifier=not set`, `Sealed Resources=none`.
- **Risk**: Without Apple Developer ID signing + Hardened Runtime + notarization, `DYLD_INSERT_LIBRARIES` and unsigned dylib injection are permitted, and `README.md:168` / `site/index.html:453` instruct users to run `xattr -cr` (stripping all extended attributes instead of only `com.apple.quarantine`). `electron/updater.ts:29` also strips `com.apple.quarantine` on swap.
- **Temp Isolation**: macOS uses per-user `$TMPDIR` (`/var/folders/...`), mitigating `os.tmpdir()` races, **except** `electron/remote.ts:143` hardcodes `/tmp/alexel-ssh-<uid>` directly.

## 2. Windows Assessment
- **Installer & Signing**: Unsigned NSIS (`x64`, `arm64`) with `perMachine: false` (`package.json:200-206`). User-scoped `%LOCALAPPDATA%` avoids requiring UAC elevation, but unpacked binaries (`node-pty` DLLs/EXEs, `@parcel/watcher`, `rg.exe`) remain user-writable without integrity protection.
- **Confirmed Windows-Only Vulnerabilities (`ALEXEL-10`)**:
  1. `electron/remote.ts:210-214`: `mirrorPath()` uses `path.posix.normalize` and splits on `/`, allowing `..\` in remote POSIX filenames to traverse outside `userData\remote\<target>\` when passed to `path.join` on Windows.
  2. `electron/util.ts:205-220`: `cmdQuote()` passes naive `""`-quoted arguments into `cmd.exe /d /s /c`, failing to neutralize `%VAR%`, `\r`/`\n`, `&`, `|`, `<`, `>`, `^` on `.cmd`/`.bat` shims.

## 3. Linux Assessment
- **Packaging**: Unsigned `AppImage`, `.deb`, and `.rpm` (`x64`). Positively, Chromium sandbox is **enabled** (`sandbox: true`, no `--no-sandbox` usage).
- **Local Shared `/tmp` & `APPIMAGE` Risks (`ALEXEL-19`, `ALEXEL-23`)**:
  - Multi-user Linux systems share `/tmp` (`os.tmpdir()`). Predictable paths in `updater.ts` (`alexel-update-<ver>`, `alexel-update-<pid>.sh`), `dap.ts` (`alexel-debug-<hash>`), `runner.ts` (`nozel-run-...`), and `remote.ts` (`/tmp/alexel-ssh-<uid>`) are exposed to pre-creation/DoS or inspection races.
  - `updater.ts:70,227-236` writes and executes `${process.env.APPIMAGE}` without `lstatSync` ownership/regular-file checks.

## 4. Electron Fuses Posture (Empirically Verified via `@electron/fuses`)

Inspected directly on `release/mac-arm64/Alexel Studio.app`:

| Electron Fuse | Observed State | Security Impact | Target State |
|---|---|---|---|
| `EnableNodeOptionsEnvironmentVariable` | **Enabled** | Allows `NODE_OPTIONS` injection into main process | **Disable** |
| `EnableNodeCliInspectArguments` | **Enabled** | Allows `--inspect` / `--inspect-brk` debugging | **Disable** |
| `EnableEmbeddedAsarIntegrityValidation` | **Disabled** | Allows silent tampering of `app.asar` | **Enable** |
| `OnlyLoadAppFromAsar` | **Disabled** | Allows loading unpacked `Resources/app/` instead of `app.asar` | **Enable** |
| `EnableCookieEncryption` | **Disabled** | Unencrypted cookies in `persist:browser` | **Enable** |
| `GrantFileProtocolExtraPrivileges` | **Enabled** | Unnecessary extra `file://` privileges | **Disable** |
| `RunAsNode` | **Enabled** | Actively required by `ELECTRON_RUN_AS_NODE=1` in `lsp.ts`, `acp.ts`, `dap.ts`, `extensions.ts`, `exthost/manager.ts` | **Disable after migrating callers to `utilityProcess`** |
