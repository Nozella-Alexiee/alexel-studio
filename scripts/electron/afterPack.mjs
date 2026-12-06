// Hook afterPack untuk electron-builder: mengunci Electron Fuses pada binary produksi
// (menonaktifkan RunAsNode, NODE_OPTIONS, dan CLI --inspect; mengaktifkan OnlyLoadAppFromAsar).

import fs from "node:fs";
import path from "node:path";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";

/**
 * Susun opsi Electron Fuses.
 * Pada macOS unsigned (`identity: null`), `EnableEmbeddedAsarIntegrityValidation` hanya
 * dinyalakan jika Info.plist memiliki `ElectronAsarIntegrity`, agar build ad-hoc tetap berjalan.
 */
export function buildFuseOptions({
  platform = process.platform,
  hasAsarIntegrity = false,
} = {}) {
  const enableAsarIntegrity = platform === "darwin" ? hasAsarIntegrity : true;
  return {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: platform === "darwin",
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: enableAsarIntegrity,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  };
}

function resolveElectronBinary(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  const appName = packager.appInfo.productFilename;
  if (electronPlatformName === "darwin") {
    return path.join(appOutDir, `${appName}.app`, "Contents", "MacOS", appName);
  }
  const exe = electronPlatformName === "win32" ? `${appName}.exe` : packager.executableName || appName;
  return path.join(appOutDir, exe);
}

function hasMacAsarIntegrity(context) {
  const appName = context.packager.appInfo.productFilename;
  const plistPath = path.join(context.appOutDir, `${appName}.app`, "Contents", "Info.plist");
  try {
    return fs.readFileSync(plistPath, "utf8").includes("ElectronAsarIntegrity");
  } catch {
    return false;
  }
}

export default async function afterPack(context) {
  const platform = context.electronPlatformName === "darwin" ? "darwin" : context.electronPlatformName === "win32" ? "win32" : "linux";
  const binaryPath = resolveElectronBinary(context);
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`afterPack: Electron binary not found at ${binaryPath}`);
  }
  const hasAsarIntegrity = platform === "darwin" ? hasMacAsarIntegrity(context) : true;
  const opts = buildFuseOptions({ platform, hasAsarIntegrity });
  await flipFuses(binaryPath, opts);
}
