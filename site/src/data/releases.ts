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

export const RELEASE_VERSION = "v5.5.1";
export const RELEASE_DATE_EN = "December 21, 2026";
export const RELEASE_DATE_ID = "21 Desember 2026";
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
        sizeBytes: 129_284_103,
        sizeLabel: "123.3 MB",
        sha256: "ec7f13e4b3b930482392e56544f00525dfce7c912068b6cefa1052b85b10880f",
        verifyCmd: "shasum -a 256 ~/Downloads/Alexel-Studio-mac-arm64.dmg",
      },
      {
        id: "mac-x64",
        label: "Intel (x64)",
        arch: "x64",
        filename: "Alexel-Studio-mac-x64.dmg",
        sizeBytes: 136_391_152,
        sizeLabel: "130.1 MB",
        sha256: "3f693094b3f940192960802bdc7273f0f6c8ca0bc7fa41bb4d39b96d7226bec8",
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
        sizeBytes: 124_687_358,
        sizeLabel: "118.9 MB",
        sha256: "165fd2318a3680c33dae86f04bb438c6282c9632148bfad8a2985667716369a9",
        verifyCmd: "Get-FileHash .\\Alexel-Studio-win-x64.exe -Algorithm SHA256",
      },
      {
        id: "win-arm64",
        label: "Windows ARM64",
        arch: "arm64",
        filename: "Alexel-Studio-win-arm64.exe",
        sizeBytes: 118_868_499,
        sizeLabel: "113.4 MB",
        sha256: "dcfc8f8f0fd9e24a5484595337a39f0ffdec98c97b36fc0e003a9bde292d4ae8",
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
        sizeBytes: 107_631_428,
        sizeLabel: "102.6 MB",
        sha256: "abdedb35aa954bbc8c75927587789d5ad96019fd5ae074cd7d06736831d6e213",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-amd64.deb",
      },
      {
        id: "linux-appimage",
        label: "Universal (.AppImage)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.AppImage",
        sizeBytes: 136_105_468,
        sizeLabel: "129.8 MB",
        sha256: "dd7968d32e2174b0c15931a8210ce2995e2f9d106fd305bfa933e4fea463cf5f",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-x86_64.AppImage",
      },
      {
        id: "linux-rpm",
        label: "Fedora / RHEL (.rpm)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.rpm",
        sizeBytes: 94_875_554,
        sizeLabel: "90.5 MB",
        sha256: "3e565c80c223c0477737beaa5b59b4b730cbaa1e81b6deb1f30c073376634ef2",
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
