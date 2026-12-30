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

export const RELEASE_VERSION = "v5.7.0";
export const RELEASE_DATE_EN = "December 30, 2026";
export const RELEASE_DATE_ID = "30 Desember 2026";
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
        sizeBytes: 131_590_717,
        sizeLabel: "125.5 MB",
        sha256: "bbeb395003e697c79e68d60f4ff879906c86622f99a83bfc02193d9c4748a6bd",
        verifyCmd: "shasum -a 256 ~/Downloads/Alexel-Studio-mac-arm64.dmg",
      },
      {
        id: "mac-x64",
        label: "Intel (x64)",
        arch: "x64",
        filename: "Alexel-Studio-mac-x64.dmg",
        sizeBytes: 138_809_705,
        sizeLabel: "132.4 MB",
        sha256: "c2423911d75b4168cc4aedef486eb7d134b579254846743c97d7250ca1c8b4b9",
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
        sizeBytes: 126_251_170,
        sizeLabel: "120.4 MB",
        sha256: "8ff3b9f33dabd13c58da6ecf6db7b3d564492dc0a49481132446e1b792a0e5ce",
        verifyCmd: "Get-FileHash .\\Alexel-Studio-win-x64.exe -Algorithm SHA256",
      },
      {
        id: "win-arm64",
        label: "Windows ARM64",
        arch: "arm64",
        filename: "Alexel-Studio-win-arm64.exe",
        sizeBytes: 120_121_963,
        sizeLabel: "114.6 MB",
        sha256: "6dac18d3cc4d9f7fe583281d820f7169d20b99124ad90fb6ae66e1b043748186",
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
        sizeBytes: 110_799_516,
        sizeLabel: "105.7 MB",
        sha256: "a543f6e4ca4562da84a5dcc8f3a038c75ba9911bde418c140e503c2cea1364b7",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-amd64.deb",
      },
      {
        id: "linux-appimage",
        label: "Universal (.AppImage)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.AppImage",
        sizeBytes: 137_926_505,
        sizeLabel: "131.5 MB",
        sha256: "7958714220f2538853e23ec2cd2fdde8acd7f2303eec4385d3f198f9268c97ac",
        verifyCmd: "sha256sum ./Alexel-Studio-linux-x86_64.AppImage",
      },
      {
        id: "linux-rpm",
        label: "Fedora / RHEL (.rpm)",
        arch: "x86_64",
        filename: "Alexel-Studio-linux-x86_64.rpm",
        sizeBytes: 97_401_674,
        sizeLabel: "92.9 MB",
        sha256: "3012b4629ac00596e7e2468fe7cdd57e84163e65f1cfb6255d8e85e2098a240b",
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
