// Tur singkat 4 langkah: muncul sekali setelah project pertama dibuka, bisa diulang dari
// palette perintah ("Tur singkat") atau Pengaturan. Menyorot elemen asli di layar.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";
import { prettyKeys } from "../app/commands";
import { activeTab, useStore } from "../state/store";
import { useFocusTrap } from "./Overlays";
import { PenguinMascot, usePenguinVariant } from "./PenguinMascot";
import { ActiveAgentIcon } from "./AgentIcon";
import { tl } from "../i18n";

const DONE_KEY = "alexel.tourDone";
const LEGACY_DONE_KEY = "nozel.tourDone";

interface Step {
  target: string;
  title: string;
  body: () => string;
}

const STEPS: Step[] = [
  { target: ".sidebar, .zen-nav", title: tl("Seret berkas ke editor"), body: () => tl("Tarik berkas dari Explorer ke editor untuk membukanya. Lepas di tepi kanan editor untuk membuka berdampingan.") },
  { target: ".tabstrip, .main", title: tl("Tab bisa digeser"), body: () => tl("Seret tab untuk mengurutkan, atau ke tepi kanan editor untuk membelah. Tab yang tertutup bisa dibuka lagi dengan {keys}.", { keys: prettyKeys("Mod+Shift+T") }) },
  { target: ".cm-editor", title: tl("Seleksi kode, lalu {keys}", { keys: prettyKeys("Mod+K") }), body: () => tl("AI mengubah kode langsung di tempat. Setiap perubahan tampil hijau/merah dan bisa diterima atau ditolak satu per satu. Klik kanan untuk aksi lainnya.") },
  { target: ".nozi-status, .sb-claude, .statusbar", title: tl("Nozi & Agen AI ikut bereaksi"), body: () => tl("Nozi senang saat simpan, run, dan commit berhasil, dan ikut panik saat ada error. Ikon agen AI di kanan bawah mengikuti agen yang aktif.") },
];

const useTour = create<{ step: number }>(() => ({ step: -1 }));

export function startTour() {
  useTour.setState({ step: 0 });
}

function markDone() {
  try {
    localStorage.setItem(DONE_KEY, "1");
  } catch {
    /* abaikan */
  }
}

function seen(): boolean {
  try {
    return (localStorage.getItem(DONE_KEY) ?? localStorage.getItem(LEGACY_DONE_KEY)) === "1";
  } catch {
    return true;
  }
}

function rectOf(sel: string): DOMRect | null {
  for (const s of sel.split(",")) {
    const el = document.querySelector(s.trim());
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) return r;
    }
  }
  return null;
}

export function TourHost() {
  const step = useTour((s) => s.step);
  const root = useStore((s) => s.root);
  const activeTabId = useStore((s) => s.groups[0]?.active ?? null);
  const activeTabKind = useStore((s) => (activeTabId ? s.tabs[activeTabId]?.kind : null));
  const sidebarOpen = useStore((s) => s.layouts[s.settings.design]?.sidebar ?? true);
  const penguin = usePenguinVariant();
  const [rect, setRect] = useState<DOMRect | null>(null);

  // Pertama kali: tunggu sampai ada project & berkas terbuka (bukan saat user sedang di Arena/Review/Settings atau Explorer tertutup).
  // Tunggu sampai pengguna berhenti berinteraksi, dan jangan pernah merebut fokus saat dia mengetik di editor/kolom teks.
  useEffect(() => {
    if (!root || activeTabKind !== "text" || !sidebarOpen || seen() || useTour.getState().step >= 0) return;
    let timer = 0;
    const canShow = () => {
      const el = document.activeElement as HTMLElement | null;
      return !(el && el.closest && el.closest(".cm-editor, input, textarea, select, [contenteditable='true']"));
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (seen() || useTour.getState().step >= 0 || !canShow()) return;
        const s = useStore.getState();
        const tab = activeTab(s);
        if (!s.root || !s.layouts[s.settings.design]?.sidebar || tab?.kind !== "text") return;
        useTour.setState({ step: 0 });
      }, 1200);
    };
    schedule();
    window.addEventListener("keydown", schedule, true);
    window.addEventListener("pointerdown", schedule, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", schedule, true);
      window.removeEventListener("pointerdown", schedule, true);
    };
  }, [root, activeTabKind, sidebarOpen]);

  useLayoutEffect(() => {
    if (step < 0) return;
    const update = () => setRect(rectOf(STEPS[step].target));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [step]);

  const boxRef = useRef<HTMLDivElement>(null);
  const end = () => {
    markDone();
    useTour.setState({ step: -1 });
  };
  useFocusTrap(boxRef, end, step >= 0);

  const next = () => {
    if (step >= STEPS.length - 1) {
      end();
      void import("./PenguinMascot").then((m) => m.flashPenguin("jempol", 2600));
    } else useTour.setState({ step: step + 1 });
  };

  useEffect(() => {
    if (step < 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        if (step >= STEPS.length - 1) {
          markDone();
          useTour.setState({ step: -1 });
          void import("./PenguinMascot").then((m) => m.flashPenguin("jempol", 2600));
        } else {
          useTour.setState({ step: step + 1 });
        }
      } else if (e.key === "Enter") {
        const activeEl = document.activeElement;
        if (activeEl instanceof HTMLButtonElement && boxRef.current?.contains(activeEl)) return;
        e.preventDefault();
        if (step >= STEPS.length - 1) {
          markDone();
          useTour.setState({ step: -1 });
          void import("./PenguinMascot").then((m) => m.flashPenguin("jempol", 2600));
        } else {
          useTour.setState({ step: step + 1 });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step]);

  if (step < 0) return null;
  const s = STEPS[step];
  // Letak gelembung: di samping sorotan, tetap di dalam jendela.
  const pad = 14;
  const W = Math.min(320, window.innerWidth - pad * 2);
  let left = Math.max(pad, window.innerWidth / 2 - W / 2);
  let top = Math.max(pad, window.innerHeight / 2 - 90);
  if (rect) {
    const roomRight = window.innerWidth - rect.right;
    if (roomRight > W + pad * 2) left = rect.right + pad;
    else if (rect.left > W + pad * 2) left = rect.left - W - pad;
    else left = Math.min(Math.max(pad, rect.left), window.innerWidth - W - pad);
    top = roomRight > W + pad * 2 || rect.left > W + pad * 2 ? Math.min(Math.max(pad, rect.top + 20), window.innerHeight - 220) : Math.min(Math.max(pad, rect.bottom + pad), window.innerHeight - 220);
  }
  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      {rect ? <div className="tour-spot" style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }} /> : <div className="tour-dim" />}
      <div className="tour-card" ref={boxRef} style={{ left, top, width: W }}>
        <div className="tour-head">
          {step === 2 ? <ActiveAgentIcon size={32} badge /> : penguin ? <PenguinMascot variant={penguin} mood="sukses" size={34} /> : <ActiveAgentIcon size={32} badge />}
          <div>
            <div className="tour-step">
              {tl("Langkah {i} dari {n}", { i: step + 1, n: STEPS.length })}
            </div>
            <div className="tour-title" id="tour-title">
              {s.title}
            </div>
          </div>
        </div>
        <p className="tour-body">{s.body()}</p>
        <div className="tour-foot">
          {STEPS.map((_, i) => (
            <span key={i} className={`tour-dot ${i === step ? "is-on" : ""}`} />
          ))}
          <span className="spacer" />
          <button className="btn btn-sm" onClick={end}>
            {tl("Lewati")}
          </button>
          <button className="btn btn-sm btn-primary" onClick={next} autoFocus>
            {step >= STEPS.length - 1 ? tl("Selesai") : tl("Berikutnya")}
          </button>
        </div>
      </div>
    </div>
  );
}
