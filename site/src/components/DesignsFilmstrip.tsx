import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DESIGN_THEMES } from "../data/ecosystem";
import { useApp } from "../lib/appContext";

/**
 * Interactive 8 Adaptive Designs Filmstrip with full-resolution Lightbox navigation.
 */
export function DesignsFilmstrip() {
  const { lang, t } = useApp();
  const [idx, setIdx] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [autoCycle, setAutoCycle] = useState(true);
  const [inView, setInView] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);
  const sectionRef = useRef<HTMLElement>(null);

  const active = DESIGN_THEMES[idx] ?? DESIGN_THEMES[0];
  const caption = lang === "en" ? active.captionEn : active.captionId;

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setAutoCycle(false);
      return;
    }
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { threshold: 0.2 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!autoCycle || !inView || lightboxOpen) return;
    const iv = window.setInterval(() => {
      setIdx((prev) => (prev + 1) % DESIGN_THEMES.length);
    }, 5500);
    return () => window.clearInterval(iv);
  }, [autoCycle, inView, lightboxOpen]);

  const step = (delta: number) => {
    setAutoCycle(false);
    setIdx((prev) => (prev + delta + DESIGN_THEMES.length) % DESIGN_THEMES.length);
  };

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxOpen(false);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxOpen]);

  return (
    <section className="sec" id="designs" ref={sectionRef}>
      <div className="sec-beam" aria-hidden="true" />
      <div className="wrap">
        <div className="row-between mb-md reveal">
          <div>
            <div className="label">{t("designs.label")}</div>
            <h2 className="h2">{t("designs.title")}</h2>
          </div>
          <p className="body-copy design-sub">{t("designs.sub")}</p>
        </div>

        <button
          type="button"
          className="design-stage reveal"
          data-theme={active.swatch}
          onClick={() => setLightboxOpen(true)}
          aria-label={`Inspect ${active.label}`}
        >
          <img key={active.id} src={active.src} alt={caption} loading="lazy" />
          <div className="shot-meta">
            <span>
              {idx + 1} / {DESIGN_THEMES.length} · {caption}
            </span>
            <span className="txt-blue">{t("stage.zoom")} ↗</span>
          </div>
        </button>

        {/* Scroll-Velocity Reactive Infinite Marquee Filmstrip */}
        <div className="marquee-wrap">
          <button
            type="button"
            className="film-nav prev"
            onClick={() => step(-1)}
            aria-label="Previous theme"
          >
            <ChevronLeft size={16} />
          </button>

          <div className="marquee-viewport" ref={railRef}>
            <div className="marquee-track" role="tablist" aria-label="Choose adaptive theme">
              {[...DESIGN_THEMES, ...DESIGN_THEMES].map((item, copyIdx) => {
                const realIdx = copyIdx % DESIGN_THEMES.length;
                const isDup = copyIdx >= DESIGN_THEMES.length;
                return (
                  <button
                    key={`${item.id}-${copyIdx}`}
                    type="button"
                    role={isDup ? undefined : "tab"}
                    tabIndex={isDup ? -1 : 0}
                    aria-hidden={isDup ? "true" : undefined}
                    aria-selected={isDup ? undefined : realIdx === idx}
                    className={realIdx === idx ? "film-thumb on" : "film-thumb"}
                    onClick={() => {
                      setAutoCycle(false);
                      setIdx(realIdx);
                    }}
                  >
                    <img src={item.src} alt={isDup ? "" : item.label} loading="lazy" />
                    <span className="film-meta">
                      <span className="film-swatch" data-swatch={item.swatch} />
                      <span>{item.label}</span>
                    </span>
                    {!isDup && realIdx === idx && autoCycle && inView && !lightboxOpen && (
                      <span key={idx} className="idle-bar" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            className="film-nav next"
            onClick={() => step(1)}
            aria-label="Next theme"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {lightboxOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={caption}
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxOpen(false);
          }}
        >
          <div className="lightbox-inner">
            <div className="row-between mb-sm">
              <span className="small-copy">
                {idx + 1} / {DESIGN_THEMES.length} · {caption}
              </span>
              <div className="row-wrap-tight">
                <button
                  type="button"
                  className="icon-ctrl"
                  onClick={() => step(-1)}
                  aria-label="Previous design"
                >
                  <ChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  className="icon-ctrl"
                  onClick={() => step(1)}
                  aria-label="Next design"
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
            <img src={active.src} alt={caption} />
          </div>
        </div>
      )}
    </section>
  );
}
