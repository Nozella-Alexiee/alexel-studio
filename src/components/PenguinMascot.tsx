// Brand monogram mark for Alexel Studio (replaces the legacy Nozi penguin mascot).
// Uses the official AX Shared-Spine Monogram geometry from build/icon.svg.

import { memo, useEffect, useState } from "react";
import { DESIGNS, designById } from "../design/designs";
import { ActiveAgentIcon } from "./AgentIcon";
import { getState, setState, toast, useStore } from "../state/store";
import { prettyKeys, fileManagerName } from "../lib/keys";
import { lang, tl } from "../i18n";

export type PenguinVariant = "antartika" | "tuxedo" | "kawanan";
export type PenguinMood = "idle" | "sibuk" | "error" | "sukses" | "jempol" | "hati" | "semangat";

interface Palette {
  body: string;
  belly: string;
  face: string;
  beak: string;
  beakLine: string;
  eye: string;
  cheek: string;
  extra: string;
  extra2: string;
  accent: string;
  outline?: string;
  shadow: string;
}

const PALETTES: Record<PenguinVariant, Palette> = {
  antartika: { body: "#22345c", belly: "#f4f8ff", face: "#f4f8ff", beak: "#ff9a3c", beakLine: "#c96a1c", eye: "#0d1526", cheek: "#ff8fa3", extra: "#6cc4ff", extra2: "#e9f6ff", accent: "#6cc4ff", shadow: "rgba(0,0,0,.22)" },
  tuxedo: { body: "#0f0f0f", belly: "#fafafa", face: "#0f0f0f", beak: "#ffd23f", beakLine: "#b58f12", eye: "#fafafa", cheek: "#ffd23f", extra: "#ffd23f", extra2: "#b58f12", accent: "#ffd23f", outline: "#3a3a3a", shadow: "rgba(0,0,0,.35)" },
  kawanan: { body: "#2b3a55", belly: "#ffffff", face: "#ffffff", beak: "#ff8a3d", beakLine: "#c85d17", eye: "#1c2433", cheek: "#ff9fb2", extra: "#ff8a3d", extra2: "#ffd166", accent: "#ff8a3d", shadow: "rgba(43,58,85,.18)" },
};

export const MOOD_LABEL: Record<PenguinMood, string> = { idle: tl("santai"), sibuk: tl("lagi kerja"), error: tl("nemu error"), sukses: tl("senang!"), jempol: tl("kasih jempol"), hati: tl("dielus"), semangat: tl("semangat!") };

export const PenguinMascot = memo(function PenguinMascot({
  variant,
  mood = "idle",
  size = 48,
  title,
  className = "",
}: {
  variant: PenguinVariant;
  mood?: PenguinMood;
  size?: number;
  title?: string;
  className?: string;
}) {
  const c = PALETTES[variant];
  const fill =
    mood === "error"
      ? "#ff5d5d"
      : variant === "tuxedo"
        ? "#fafafa"
        : variant === "kawanan"
          ? "#111827"
          : "#529EFF";
  const h = Math.round((size * 96) / 103);
  const label = title ?? `Alexel Studio, ${MOOD_LABEL[mood]}`;
  return (
    <svg
      viewBox="0 0 103 96"
      width={size}
      height={h}
      role="img"
      aria-label={label}
      className={`ax-mark mood-${mood} ${className}`}
    >
      <polygon points="38,16 51,16 23,80 10,80" fill={fill} />
      <polygon points="32.6,58 47.2,58 41.3,67 28.7,67" fill={fill} />
      <polygon points="38,16 51,16 93,80 80,80" fill={fill} />
      <polygon points="80,16 93,16 74.25,44.57 67.75,34.67" fill={fill} />
      <polygon points="56.75,51.43 63.25,61.33 51,80 38,80" fill={fill} />
      {mood === "sibuk" && (
        <circle cx="94" cy="18" r="5" fill={c.accent} opacity="0.9" />
      )}
    </svg>
  );
});

// ---------------- Ekspresi mengikuti keadaan aplikasi ----------------

/** Tampilkan ekspresi sesaat (mis. sukses setelah test lolos). */
export function flashPenguin(mood: PenguinMood, ms = 6000) {
  setState({ penguinFlash: { mood, until: Date.now() + ms } });
}

export function usePenguinMood(): PenguinMood {
  const flash = useStore((s) => s.penguinFlash);
  const busy = useStore((s) => !!s.chatRunning || s.terminals.some((t) => t.kind !== "shell" && t.status === "running"));
  const errors = useStore((s) => {
    const id = s.groups[s.focusedGroup]?.active;
    return id ? s.problems[id]?.some((p) => p.severity === "error") ?? false : false;
  });
  const [, tick] = useState(0);
  useEffect(() => {
    if (!flash) return;
    const left = flash.until - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => tick((x) => x + 1), left + 30);
    return () => clearTimeout(t);
  }, [flash]);
  if (flash && flash.until > Date.now()) return flash.mood;
  if (busy) return "sibuk";
  if (errors) return "error";
  return "idle";
}

const TIPS = [
  tl("Tekan {keys} untuk lompat ke berkas mana saja.", { keys: prettyKeys("Mod+P") }),
  tl("{keys} membuka semua perintah. Ketik ? untuk tanya agen AI.", { keys: prettyKeys("Mod+Shift+P") }),
  tl("Klik kanan berkas untuk rename, duplikat, atau buka terminal di situ."),
  tl("Setiap simpan tercatat. Buka panel Riwayat untuk kembali ke versi lama."),
  tl("{keys} menjalankan berkas aktif. Smart Run membaca package.json dan Cargo.toml.", { keys: prettyKeys("Mod+R") }),
  tl("Seret folder dari {app} ke jendela untuk membukanya.", { app: fileManagerName() }),
  lang === "en"
    ? `There are ${DESIGNS.length} workspace themes available. Switch with the command palette: Switch to next design.`
    : `Ada ${DESIGNS.length} tema workspace. Ganti lewat palette perintah: Ganti ke desain berikutnya.`,
  tl("Error di panel Masalah? Klik Jelaskan dan agen AI yang bantu."),
];

export function nextTip(): string {
  const i = (getState().penguinTip + 1) % TIPS.length;
  setState({ penguinTip: i });
  return TIPS[i];
}

export function useTip(): string {
  return TIPS[useStore((s) => s.penguinTip) % TIPS.length];
}

export function moodLine(mood: PenguinMood): string {
  switch (mood) {
    case "sibuk":
      return tl("Proses sedang berjalan. Kamu tetap bisa mengedit berkas.");
    case "error":
      return tl("Ada error di berkas ini. Buka panel Masalah dan klik Jelaskan biar agen AI bantu.");
    case "sukses":
      return tl("Berhasil! Semua beres.");
    case "jempol":
      return tl("Tersimpan! Versi ini masuk time-travel.");
    case "hati":
      return tl("Tips diperbarui.");
    case "semangat":
      return tl("Alur kerja aktif dan siap.");
    default:
      return tl("Semua tenang. Buka berkas dengan {a} atau cari perintah dengan {b}.", { a: prettyKeys("Mod+P"), b: prettyKeys("Mod+Shift+P") });
  }
}

// ---------------- Potongan UI siap pakai ----------------


export function usePenguinVariant(): PenguinVariant | undefined {
  return useStore((s) => designById(s.settings.design).penguin);
}

/** Logo kecil di title bar: Nozi + nama aplikasi. */
export function NoziBrand() {
  const v = usePenguinVariant();
  const mood = usePenguinMood();
  if (!v) return null;
  return (
    <div className="nozi-brand">
      <PenguinMascot variant={v} mood={mood} size={22} />
      <span>{v === "tuxedo" ? "ALEXEL" : v === "kawanan" ? "alexel" : "Alexel"}</span>
    </div>
  );
}

/** AX monogram in status bar; click for next tip. */
export function NoziStatus() {
  const v = usePenguinVariant();
  const mood = usePenguinMood();
  if (!v) return null;
  return (
    <button
      className="status-item nozi-status"
      onClick={() => {
        toast(`Alexel Studio: ${nextTip()}`);
      }}
      title={tl("Tips berikutnya")}
    >
      <PenguinMascot variant={v} mood={mood} size={14} />
      <span>AX</span>
    </button>
  );
}

/** Nozi mengintip di bawah sidebar sambil memberi tips (Antartika). */
const PEEK_KEY = "alexel.noziPeekHidden";
const LEGACY_PEEK_KEY = "nozel.noziPeekHidden";
const readHidden = () => {
  try {
    return (localStorage.getItem(PEEK_KEY) ?? localStorage.getItem(LEGACY_PEEK_KEY)) === "1";
  } catch {
    return false;
  }
};

export function NoziPeek() {
  const v = usePenguinVariant();
  const mood = usePenguinMood();
  const tip = useTip();
  const [hidden, setHidden] = useState(readHidden);
  useEffect(() => {
    const show = () => setHidden(false);
    window.addEventListener("alexel:peek-show", show);
    return () => window.removeEventListener("alexel:peek-show", show);
  }, []);
  // Gelembung tampil sebentar saat tips/suasana berganti, lalu mengecil supaya Explorer lega.
  const [bubble, setBubble] = useState(true);
  useEffect(() => {
    setBubble(true);
    const t = setTimeout(() => setBubble(false), 9000);
    return () => clearTimeout(t);
  }, [tip, mood]);
  if (!v || hidden) return null;
  const hide = () => {
    setHidden(true);
    try {
      localStorage.setItem(PEEK_KEY, "1");
    } catch {
      /* abaikan */
    }
  };
  return (
    <div className={`nozi-peek ${bubble ? "has-bubble" : ""}`} onMouseEnter={() => setBubble(true)} onMouseLeave={() => setBubble(false)}>
      {bubble && (
        <>
          <button className="nozi-bubble" onClick={() => nextTip()} title={tl("Tips berikutnya")}>
            {mood === "idle" ? tip : moodLine(mood)}
          </button>
          <button className="nozi-peek-x" aria-label={tl("Sembunyikan Nozi")} title={tl("Sembunyikan Nozi (bisa dimunculkan lagi di Pengaturan)")} onClick={hide}>
            ×
          </button>
        </>
      )}
      <button className="nozi-peek-body" onClick={() => nextTip()} aria-label="Alexel Studio tips" title={tl("Tips berikutnya")}>
        <PenguinMascot variant={v} mood={mood} size={28} />
      </button>
    </div>
  );
}

/** Munculkan lagi Nozi di sidebar (dipanggil dari Pengaturan). */
export function showNoziPeek() {
  try {
    localStorage.removeItem(PEEK_KEY);
  } catch {
    /* abaikan */
  }
  window.dispatchEvent(new Event("alexel:peek-show"));
}

/** AX mark for welcome/dashboard headers. */
export function NoziHero({ size = 200 }: { size?: number }) {
  const v = usePenguinVariant();
  const mood = usePenguinMood();
  if (!v) return null;
  return (
    <div className="nozi-hero">
      <PenguinMascot variant={v} mood={mood} size={Math.min(size, 96)} />
    </div>
  );
}

/** Daftar proses berjalan sebagai kawanan pinguin kecil (Kawanan). */
export function NoziProcesses() {
  const v = usePenguinVariant();
  const terms = useStore((s) => s.terminals);
  const claudeBusy = useStore((s) => !!s.chatRunning);
  if (!v) return null;
  const items = terms.filter((t) => t.kind !== "shell").map((t) => ({ key: t.key, label: `${t.title}${t.status === "running" ? "" : ` · kode ${t.exitCode ?? "?"}`}`, mood: (t.status === "running" ? "sibuk" : t.exitCode === 0 ? "sukses" : "error") as PenguinMood }));
  return (
    <ul className="nozi-procs">
      {items.map((it) => (
        <li key={it.key}>
          <PenguinMascot variant={v} mood={it.mood} size={20} />
          <span>{it.label}</span>
        </li>
      ))}
      <li key="claude">
        <ActiveAgentIcon size={18} />
        <span>{claudeBusy ? tl("Agen AI · bekerja") : tl("Agen AI · siap")}</span>
      </li>
    </ul>
  );
}
