import { tl } from "../i18n";
// Desain Alexel Studio. Masing-masing mengubah warna, font, kepadatan,
// DAN tata letak. Warna & ukuran ada di src/styles/tokens.css per [data-design].

export type DesignId = "studio" | "studio-light" | "aurora" | "zen" | "control" | "antartika" | "tuxedo" | "kawanan";
export type ShellId = "studio" | "aurora" | "zen" | "control";

export interface DesignInfo {
  id: DesignId;
  name: string;
  tagline: string;
  scheme: "dark" | "light";
  /** Tata letak yang dipakai desain ini. */
  shell: ShellId;
  /** Gaya maskot Nozi (khusus desain pinguin). */
  penguin?: "antartika" | "tuxedo" | "kawanan";
  group: "Klasik" | "Pinguin";
  /** Warna contoh untuk kartu pratinjau di Pengaturan. */
  swatch: { bg: string; panel: string; accent: string; text: string; alt: string };
}

export const DESIGNS: DesignInfo[] = [
  {
    id: "studio",
    get name() {
      return tl("Studio Gelap");
    },
    get tagline() {
      return tl("Tata letak IDE klasik: activity bar, sidebar, panel bawah, dan panel ekstensi di kanan.");
    },
    scheme: "dark",
    shell: "studio",
    group: "Klasik",
    swatch: { bg: "#1f1f1f", panel: "#181818", accent: "#0078d4", text: "#cccccc", alt: "#d97757" },
  },
  {
    id: "studio-light",
    get name() {
      return tl("Studio Terang");
    },
    get tagline() {
      return tl("Tata letak IDE klasik dengan warna terang yang bersih.");
    },
    scheme: "light",
    shell: "studio",
    group: "Klasik",
    swatch: { bg: "#ffffff", panel: "#f8f8f8", accent: "#005fb8", text: "#3b3b3b", alt: "#c4613f" },
  },
  {
    id: "aurora",
    name: "Aurora Glass",
    get tagline() {
      return tl("Gelap ala macOS. Sidebar kaca, palette di title bar, panel kanan fleksibel, terminal melayang.");
    },
    scheme: "dark",
    shell: "aurora",
    group: "Klasik",
    swatch: { bg: "#0e1016", panel: "#13151d", accent: "#7aa2f7", text: "#c9d1e0", alt: "#d97757" },
  },
  {
    id: "zen",
    name: "Zen Paper",
    get tagline() {
      return tl("Terang dan hangat. Satu kolom fokus tanpa activity bar dengan omnibar di bawah.");
    },
    scheme: "light",
    shell: "zen",
    group: "Klasik",
    swatch: { bg: "#faf9f5", panel: "#f3f0e6", accent: "#d97757", text: "#3d3d3a", alt: "#2f6fb5" },
  },
  {
    id: "control",
    name: "Control Room",
    get tagline() {
      return tl("Padat ala IDE. Toolbar run, split editor, panel Git dengan staging, terminal multi-tab.");
    },
    scheme: "dark",
    shell: "control",
    group: "Klasik",
    swatch: { bg: "#07090d", panel: "#0d121a", accent: "#8be9fd", text: "#b8c2d4", alt: "#ff79c6" },
  },
  {
    id: "antartika",
    name: "Antartika",
    get tagline() {
      return tl("Gelap biru es dengan aksen oranye hangat dan monogram AX di sidebar serta beranda.");
    },
    scheme: "dark",
    shell: "aurora",
    penguin: "antartika",
    group: "Pinguin",
    swatch: { bg: "#0b1220", panel: "#0f1a2e", accent: "#6cc4ff", text: "#d6e2f5", alt: "#ff9a3c" },
  },
  {
    id: "tuxedo",
    name: "Tuxedo",
    get tagline() {
      return tl("Hitam-putih kontras tinggi dengan aksen kuning tajam. Rapi dan profesional.");
    },
    scheme: "dark",
    shell: "control",
    penguin: "tuxedo",
    group: "Pinguin",
    swatch: { bg: "#0a0a0a", panel: "#151515", accent: "#ffd23f", text: "#ededed", alt: "#ffffff" },
  },
  {
    id: "kawanan",
    name: "Kawanan",
    get tagline() {
      return tl("Terang seperti salju dengan aksen biru & oranye lembut. Ceria dan bulat.");
    },
    scheme: "light",
    shell: "zen",
    penguin: "kawanan",
    group: "Pinguin",
    swatch: { bg: "#f3f8fc", panel: "#ffffff", accent: "#ff8a3d", text: "#2b3a55", alt: "#3a7bd5" },
  },
];

export const designById = (id: DesignId) => DESIGNS.find((d) => d.id === id) ?? DESIGNS[0];

export const ACCENTS: Record<DesignId, string[]> = {
  studio: ["#0078d4", "#d97757", "#2ea043", "#a371f7"],
  "studio-light": ["#005fb8", "#c4613f", "#1a7f37", "#8250df"],
  aurora: ["#7aa2f7", "#5ee0a0", "#c792ea", "#d97757"],
  zen: ["#d97757", "#2f6fb5", "#5b7d3a", "#7a5fc0"],
  control: ["#8be9fd", "#ff79c6", "#50fa7b", "#bd93f9"],
  antartika: ["#6cc4ff", "#ff9a3c", "#7ee0a5", "#c3a6ff"],
  tuxedo: ["#ffd23f", "#ffffff", "#7ee0a5", "#ff8a8a"],
  kawanan: ["#ff8a3d", "#3a7bd5", "#2f855a", "#7c3aed"],
};

const CACHE_KEY = "alexel:design";
const LEGACY_CACHE_KEY = "nozel:design";

/** Hitung luminansi relatif WCAG (0..1) dari warna hex #rgb atau #rrggbb. */
export function hexLuminance(hex: string): number | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

const DARK_ACCENT_FG = "#05070c";
const DARK_ACCENT_FG_LUM = hexLuminance(DARK_ACCENT_FG) ?? 0;

/** Hitung warna teks di atas tombol aksen (--accent-fg) dan warna teks aksen terbaca (--accent-text). */
export function computeAccentTokens(hex: string, scheme: "dark" | "light"): { fg: string; text: string } {
  const lum = hexLuminance(hex);
  if (lum === null) return { fg: scheme === "light" ? "#ffffff" : "#0b0e16", text: hex };
  const darkContrast = (lum + 0.05) / (DARK_ACCENT_FG_LUM + 0.05);
  const whiteContrast = 1.05 / (lum + 0.05);
  const fg = darkContrast > whiteContrast ? DARK_ACCENT_FG : "#ffffff";
  const text =
    scheme === "light"
      ? lum > 0.3
        ? `color-mix(in srgb, ${hex} 72%, #18181b)`
        : hex
      : lum < 0.14
        ? `color-mix(in srgb, ${hex} 78%, #ffffff)`
        : hex;
  return { fg, text };
}

/** Terapkan desain ke <html> segera (dipanggil sebelum React render supaya tidak berkedip). */
export function applyDesign(id: DesignId, accent?: string | null) {
  const root = document.documentElement;
  const info = designById(id);
  root.dataset.design = id;
  root.dataset.scheme = info.scheme;
  root.dataset.shell = info.shell;
  if (info.penguin) root.dataset.penguin = info.penguin;
  else delete root.dataset.penguin;
  if (accent) {
    root.style.setProperty("--accent", accent);
    const { fg, text } = computeAccentTokens(accent, info.scheme);
    root.style.setProperty("--accent-fg", fg);
    root.style.setProperty("--accent-text", text);
  } else {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-fg");
    root.style.removeProperty("--accent-text");
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ id, accent: accent ?? null }));
  } catch {
    /* localStorage bisa tidak tersedia */
  }
}

export function cachedDesign(): { id: DesignId; accent: string | null } {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) || localStorage.getItem(LEGACY_CACHE_KEY) || "null");
    if (v && DESIGNS.some((d) => d.id === v.id)) return v;
  } catch {
    /* abaikan */
  }
  return { id: "studio", accent: null };
}
