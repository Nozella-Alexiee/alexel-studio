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

export const RELEASE_VERSION = "v5.6.0";
export const RELEASE_DATE_EN = "December 27, 2026";
export const RELEASE_DATE_ID = "27 Desember 2026";
export const REPO_URL = "https://github.com/Nozella-Alexiee/alexel-studio";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const RELEASE_TAG_URL = `${REPO_URL}/releases/tag/${RELEASE_VERSION}`;
export const BASE_DOWNLOAD_URL = `${REPO_URL}/releases/download/${RELEASE_VERSION}/`;

// NOTE: Sync SHA-256 digests immediately after CI publishes the v5.6.0 release binaries.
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
        sizeBytes: 130_089_287,
        sizeLabel: "124.1 MB",
        sha256: "9a477e3a053bac311b8655ccfcd1040d92e49e176a4bf80c56b5530388dbeedd",
        verifyCmd: "shasum -a 256 ~/Downloads/Alexel-Studio-mac-arm64.dmg",
      },
      {
        id: "mac-x64",
        label: "Intel (x64)",
        arch: "x64",
        filename: "Alexel-Studio-mac-x64.dmg",
        sizeBytes: 137_189_219,
        sizeLabel: "130.8 MB",
        sha256: "2133a1dc01e8016549f3f39080f83dfa3a60977598c7bee3688db81c12a17407",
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
        sizeBytes: 124_765_426,
        sizeLabel: "119.0 MB",
        sha256: "f3ee1f8e7a8c35e3e309092339c3a88bc9c473b9bc4cc3e34333ecbc291eb8dd",
        verifyCmd: "Get-FileHash .\\Alexel-Studio-win-x64.exe -Algorithm SHA256",
      },
      {
        id: "win-arm64",
        label: "Windows ARM64",
        arch: "arm64",
        filename: "Alexel-Studio-win-arm64.exe",
        sizeBytes: 118_946_386,
        sizeLabel: "113.4 MB",
        sha256: "c32c6d767e2eb26386975ed97df4218dfb84a3e0d620e91c52f708cf6305b2c3",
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
        sizeBytes: 108_256_008,
        sizeLabel: "103.2 MB",
        sha256: "34d87b3a36c80cdc80a5d98fd15f87a48fc0a5dcc3b2142457b963db16458d57",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-amd64.deb",
      },
      {
        id: "linux-appimage",
        label: "Universal (.AppImage)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.AppImage",
        sizeBytes: 136_339_179,
        sizeLabel: "130.0 MB",
        sha256: "a75975a5a9619e734584263599d3f317dc39b8e8107e1c25a678917bac0f65d5",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-x86_64.AppImage",
      },
      {
        id: "linux-rpm",
        label: "Fedora / RHEL (.rpm)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.rpm",
        sizeBytes: 95_110_150,
        sizeLabel: "90.7 MB",
        sha256: "7a4308ecbf6195d117fc4de8436fd5b01aae510ec4a6c6f997d42cbef9d1c74f",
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
