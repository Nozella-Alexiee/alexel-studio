import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize2 } from "lucide-react";
import { KEYCAP_SLIDES } from "../data/ecosystem";
import { useApp } from "../lib/appContext";

/**
 * Raycast × Interactive Mechanical Keycap & 3D Scroll-Tilt Stage.
 * Completely original flagship showcase placed right beneath the cinematic AX splash:
 * - Scroll-driven 3D perspective bezel tilts smoothly from 9deg -> 0deg.
 * - Five beveled obsidian-aluminum mechanical keycaps switch fresh v5.5.1 captures.
 * - Supports full-screen Lightbox inspection with Left/Right/Escape keys.
 */
export function KeycapStage() {
  const { lang, t, workbenchTab } = useApp();
  const [activeId, setActiveId] = useState<string>(KEYCAP_SLIDES[0].id);
  const [pressedId, setPressedId] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [autoCycle, setAutoCycle] = useState(true);
  const [inView, setInView] = useState(false);

  const stageRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const bezelRef = useRef<HTMLDivElement>(null);
  const haloRef = useRef<HTMLDivElement>(null);

  // Sync external Command Palette jumps cleanly
  useEffect(() => {
    if (workbenchTab === "ai") setActiveId("ai");
    else if (workbenchTab === "db") setActiveId("db");
    else if (workbenchTab === "editor") setActiveId("editor");
  }, [workbenchTab]);

  // Respect prefers-reduced-motion & observe visibility for subtle idle auto-cycle
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setAutoCycle(false);
      return;
    }
    const stage = stageRef.current;
    if (!stage || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.18 }
    );
    obs.observe(stage);
    return () => obs.disconnect();
  }, []);

  // Gentle 5.5s idle showcase cycle (stops immediately upon user interaction)
  useEffect(() => {
    if (!autoCycle || !inView || lightboxOpen) return;
    const iv = window.setInterval(() => {
      setActiveId((cur) => {
        const curIdx = KEYCAP_SLIDES.findIndex((s) => s.id === cur);
        const nextIdx = (curIdx + 1) % KEYCAP_SLIDES.length;
        const nextId = KEYCAP_SLIDES[nextIdx].id;
        setPressedId(nextId);
        window.setTimeout(() => setPressedId((p) => (p === nextId ? null : p)), 180);
        return nextId;
      });
    }, 5500);
    return () => window.clearInterval(iv);
  }, [autoCycle, inView, lightboxOpen]);

  // Apple Pro 165vh pinned 3D scroll-scrub: starts recessed/tilted (scale 0.80, rotateX 18deg, rx 28px)
  // and unfolds flat into a full crisp cockpit locked at viewport center as you scroll.
  useEffect(() => {
    const track = trackRef.current;
    const bezel = bezelRef.current;
    const halo = haloRef.current;
    if (!track || !bezel) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    let rafId = 0;
    const update = () => {
      rafId = 0;
      const isDesktop = window.innerWidth >= 1024;
      if (!isDesktop) {
        bezel.style.transform = "";
        bezel.style.borderRadius = "";
        if (halo) {
          halo.style.opacity = "";
          halo.style.transform = "";
        }
        return;
      }

      const rect = track.getBoundingClientRect();
      const vh = Math.max(window.innerHeight, 640);
      const travel = Math.max(1, rect.height - vh);
      // Starts unfolding slightly before track top hits viewport top -> locks flat at 68% travel
      const raw = (vh * 0.45 - rect.top) / (travel + vh * 0.25);
      const p = Math.max(0, Math.min(1, raw / 0.72));
      const eased = 1 - Math.pow(1 - p, 3);

      const rx = (1 - eased) * 18;
      const ty = (1 - eased) * 38;
      const sc = 0.8 + eased * 0.2;
      const br = 28 - eased * 12;

      bezel.style.transform = `perspective(1400px) rotateX(${rx.toFixed(2)}deg) translate3d(0, ${ty.toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
      bezel.style.borderRadius = `${br.toFixed(1)}px`;

      if (halo) {
        halo.style.opacity = (0.28 + eased * 0.72).toFixed(3);
        halo.style.transform = `translate3d(-50%, -50%, 0) scale(${(0.84 + eased * 0.3).toFixed(3)})`;
      }
    };

    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const activeIdx = Math.max(0, KEYCAP_SLIDES.findIndex((s) => s.id === activeId));
  const active = KEYCAP_SLIDES[activeIdx] ?? KEYCAP_SLIDES[0];

  const selectSlide = (id: string, userInitiated = true) => {
    if (userInitiated) setAutoCycle(false);
    setActiveId(id);
    setPressedId(id);
    window.setTimeout(() => setPressedId((cur) => (cur === id ? null : cur)), 180);
  };

  const stepSlide = (delta: number) => {
    setAutoCycle(false);
    const next = (activeIdx + delta + KEYCAP_SLIDES.length) % KEYCAP_SLIDES.length;
    setActiveId(KEYCAP_SLIDES[next].id);
  };

  // Number keys 1-5 press the corresponding physical keycap live
  useEffect(() => {
    if (lightboxOpen) return;
    const onNumberKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const num = Number(e.key);
      if (Number.isInteger(num) && num >= 1 && num <= KEYCAP_SLIDES.length) {
        selectSlide(KEYCAP_SLIDES[num - 1].id);
      }
    };
    window.addEventListener("keydown", onNumberKey);
    return () => window.removeEventListener("keydown", onNumberKey);
  }, [lightboxOpen]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxOpen(false);
      else if (e.key === "ArrowLeft") stepSlide(-1);
      else if (e.key === "ArrowRight") stepSlide(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const label = lang === "en" ? active.labelEn : active.labelId;
  const desc = lang === "en" ? active.descEn : active.descId;

  return (
    <section className="stage-sec" id="stage" ref={stageRef}>
      <div className="sec-beam" aria-hidden="true" />
      <div className="wrap">
        <div className="stage-head reveal">
          <div className="label">{t("stage.label")}</div>
          <h2 className="h2">{t("stage.title")}</h2>
          <p className="body-copy stage-sub">{t("stage.sub")}</p>
        </div>

        {/* 165vh Desktop Pinned Scroll-Scrub Track */}
        <div className="stage-scrub-track" ref={trackRef}>
          <div className="stage-sticky">
            {/* 3D Scroll-Tilting Machined Glass Window Frame */}
            <div className="stage-perspective">
              <div className="stage-halo" ref={haloRef} aria-hidden="true" />
              <div className="stage-bezel" ref={bezelRef}>
                <div className="bezel-topbar">
                  <div className="bezel-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="bezel-pill">
                    <span className="bezel-pill-key">{active.keycap}</span>
                    <span>{label}</span>
                  </div>
                  <button
                    type="button"
                    className="icon-ctrl"
                    onClick={() => setLightboxOpen(true)}
                    aria-label={t("stage.zoom")}
                    title={t("stage.zoom")}
                  >
                    <Maximize2 size={14} />
                  </button>
                </div>

                <button
                  type="button"
                  className="bezel-screen"
                  onClick={() => setLightboxOpen(true)}
                  aria-label={`Inspect ${label}`}
                >
                  <img
                    key={active.id}
                    className="bezel-img"
                    src={active.src}
                    alt={active.alt}
                  />
                </button>

                <div className="bezel-foot">
                  <span className="small-copy">{desc}</span>
                  <span className="xs-copy">
                    {t("stage.keysHint")} · {active.keycap} · Alexel Studio v5.5.1
                  </span>
                </div>
              </div>
            </div>

            {/* Tactile 3D Obsidian-Aluminum Mechanical Keycap Dock */}
            <div className="keycap-dock" role="tablist" aria-label="Interactive feature keycaps">
              {KEYCAP_SLIDES.map((slide, i) => {
                const isActive = slide.id === active.id;
                const isPressed = pressedId === slide.id;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`keycap${isActive ? " on" : ""}${isPressed ? " pressed" : ""}`}
                    onClick={() => selectSlide(slide.id)}
                  >
                    <span className="keycap-num" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span className="keycap-top">
                      <span className="keycap-glyph">{slide.keycap}</span>
                    </span>
                    <span className="keycap-led" aria-hidden="true" />
                    <span className="keycap-label">
                      {lang === "en" ? slide.labelEn : slide.labelId}
                    </span>
                    {isActive && autoCycle && inView && !lightboxOpen && (
                      <span key={active.id} className="idle-bar" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {lightboxOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={label}
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxOpen(false);
          }}
        >
          <div className="lightbox-inner">
            <div className="row-between mb-sm">
              <span className="small-copy">
                {activeIdx + 1} / {KEYCAP_SLIDES.length} · {active.keycap} {label}
              </span>
              <div className="row-wrap-tight">
                <button
                  type="button"
                  className="icon-ctrl"
                  onClick={() => stepSlide(-1)}
                  aria-label="Previous capture"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  className="icon-ctrl"
                  onClick={() => stepSlide(1)}
                  aria-label="Next capture"
                >
                  <ChevronRight size={16} />
                </button>
                <button
                  type="button"
                  className="copy-inline"
                  onClick={() => setLightboxOpen(false)}
                >
                  ESC
                </button>
              </div>
            </div>
            <img src={active.src} alt={active.alt} />
          </div>
        </div>
      )}
    </section>
  );
}
