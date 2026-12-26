export type PlatformId = "mac" | "win" | "linux";

export interface ReleaseAsset {
  readonly id: string;
  readonly label: string;
  readonly arch: "arm64" | "x64" | "amd64" | "x86_64";
  readonly filename: string;
  readonly sizeBytes: number;
  readonly sizeLabel: string;
  readonly sha256: string;
  readonly verifyCmd: string;
}

export interface PlatformGroup {
  readonly id: PlatformId;
  readonly name: string;
  readonly requirementEn: string;
  readonly requirementId: string;
  readonly assets: readonly ReleaseAsset[];
}

export const RELEASE_VERSION = "v5.6.1";
export const RELEASE_DATE_EN = "December 27, 2026";
export const RELEASE_DATE_ID = "27 Desember 2026";
export const REPO_URL = "https://github.com/Nozella-Alexiee/alexel-studio";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const RELEASE_TAG_URL = `${REPO_URL}/releases/tag/${RELEASE_VERSION}`;
export const BASE_DOWNLOAD_URL = `${REPO_URL}/releases/download/${RELEASE_VERSION}/`;

export const PLATFORM_GROUPS: readonly PlatformGroup[] = [
  {
    id: "mac",
    name: "macOS",
    requirementEn: "macOS 12 Monterey or newer (.dmg)",
    requirementId: "macOS 12 Monterey atau lebih baru (.dmg)",
    assets: [
      {
        id: "mac-arm64",
        label: "Apple Silicon (M1–M4)",
        arch: "arm64",
        filename: "Alexel-Studio-mac-arm64.dmg",
        sizeBytes: 130_029_693,
        sizeLabel: "124.0 MB",
        sha256: "dba78e7b08345374855c1a4c1990caeac2d2cf074eb910e1d66acdce0a15b811",
        verifyCmd: "shasum -a 256 ~/Downloads/Alexel-Studio-mac-arm64.dmg",
      },
      {
        id: "mac-x64",
        label: "Intel (x64)",
        arch: "x64",
        filename: "Alexel-Studio-mac-x64.dmg",
        sizeBytes: 137_346_729,
        sizeLabel: "131.0 MB",
        sha256: "26f7eb07a23e94be866f39470aaaf511f33c9aa902b63314246187373a529187",
        verifyCmd: "shasum -a 256 ~/Downloads/Alexel-Studio-mac-x64.dmg",
      },
    ],
  },
  {
    id: "win",
    name: "Windows",
    requirementEn: "Windows 10 / 11 (NSIS Installer)",
    requirementId: "Windows 10 / 11 (Installer NSIS)",
    assets: [
      {
        id: "win-x64",
        label: "Windows x64",
        arch: "x64",
        filename: "Alexel-Studio-win-x64.exe",
        sizeBytes: 124_633_733,
        sizeLabel: "118.9 MB",
        sha256: "403018f5fcd6b4ee85fa2ded1ce9ebbe9d1ee6a6c20e4ea8ba0b3d009aada36c",
        verifyCmd: "Get-FileHash .\\Alexel-Studio-win-x64.exe -Algorithm SHA256",
      },
      {
        id: "win-arm64",
        label: "Windows ARM64",
        arch: "arm64",
        filename: "Alexel-Studio-win-arm64.exe",
        sizeBytes: 118_814_744,
        sizeLabel: "113.3 MB",
        sha256: "cc2a8b8fda410b29f0c5872e0c9d59e2173ca3fd3bf5ff1fb2094e5e70441fe7",
        verifyCmd: "Get-FileHash .\\Alexel-Studio-win-arm64.exe -Algorithm SHA256",
      },
    ],
  },
  {
    id: "linux",
    name: "Linux",
    requirementEn: "Ubuntu, Debian, Fedora, Arch",
    requirementId: "Ubuntu, Debian, Fedora, Arch",
    assets: [
      {
        id: "linux-deb",
        label: "Debian / Ubuntu (.deb)",
        arch: "amd64",
        filename: "Alexel-Studio-linux-amd64.deb",
        sizeBytes: 108_335_776,
        sizeLabel: "103.3 MB",
        sha256: "8f4d437f51401f3903cc30bdbc880bcc334204a95fdd6a280bf7cd5c7f5c3d16",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-amd64.deb",
      },
      {
        id: "linux-appimage",
        label: "Universal (.AppImage)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.AppImage",
        sizeBytes: 136_167_012,
        sizeLabel: "129.9 MB",
        sha256: "773d2f1bb7a9431e09a083a7d275e0f3206b79be6e8806be5d6b4c3408d1d5df",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-x86_64.AppImage",
      },
      {
        id: "linux-rpm",
        label: "Fedora / RHEL (.rpm)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.rpm",
        sizeBytes: 94_987_574,
        sizeLabel: "90.6 MB",
        sha256: "444a82f8a3b23d827192f7bb4b336e9fb37ee29275c92e66ab0d3e5636887b9b",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-x86_64.rpm",
      },
    ],
  },
] as const;

export interface DetectedPlatform {
  readonly os: PlatformId;
  readonly osName: string;
  readonly asset: ReleaseAsset;
}

export function detectPlatformFromUA(userAgent: string, archHint?: string): DetectedPlatform {
  const isMac = /Mac|Macintosh/i.test(userAgent);
  const isWin = /Win/i.test(userAgent);
  const isArm = archHint
    ? /arm/i.test(archHint)
    : /arm64|aarch64/i.test(userAgent);

  if (isMac) {
    const group = PLATFORM_GROUPS[0];
    const asset = archHint && /x86/i.test(archHint) ? group.assets[1] : group.assets[0];
    return { os: "mac", osName: "macOS", asset };
  }
  if (isWin) {
    const group = PLATFORM_GROUPS[1];
    const asset = isArm ? group.assets[1] : group.assets[0];
    return { os: "win", osName: "Windows", asset };
  }
  const group = PLATFORM_GROUPS[2];
  return { os: "linux", osName: "Linux", asset: group.assets[1] };
}

export async function detectPlatformAsync(): Promise<DetectedPlatform> {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  try {
    const uaData = (navigator as Navigator & {
      userAgentData?: { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }> };
    }).userAgentData;
    if (uaData?.getHighEntropyValues) {
      const vals = await uaData.getHighEntropyValues(["architecture"]);
      return detectPlatformFromUA(ua, vals.architecture);
    }
  } catch {
    // Fallback cleanly to UA detection
  }
  return detectPlatformFromUA(ua);
}

export function downloadUrlFor(asset: ReleaseAsset): string {
  return `${BASE_DOWNLOAD_URL}${asset.filename}`;
}
