import { useEffect, useRef, useState } from "react";
import { KEYCAP_SLIDES } from "../data/ecosystem";
import { useApp } from "../lib/appContext";
import { handleNavClick, useRouter } from "../lib/router";

const HERO_CHARS = "Alexel Studio".split("");

export function HeroSection() {
  const { lang, t, platform, openLightbox, cmdOpen, lightbox } = useApp();
  const { navigate, hash } = useRouter();
  const [curShot, setCurShot] = useState(0);

  const splashRef = useRef<HTMLElement>(null);
  const lockRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const wordRef = useRef<HTMLSpanElement>(null);
  const cueRef = useRef<HTMLButtonElement>(null);
  const introRef = useRef<HTMLElement>(null);
  const forceIntroRef = useRef(typeof window !== "undefined" && Boolean(window.location.hash));

  useEffect(() => {
    if (!hash) return;
    forceIntroRef.current = true;
    if (introRef.current) introRef.current.style.opacity = "1";
  }, [hash]);

  useEffect(() => {
    const splash = splashRef.current;
    const lock = lockRef.current;
    const row = rowRef.current;
    const word = wordRef.current;
    const cue = cueRef.current;
    const intro = introRef.current;
    if (!splash || !lock || !row || !word || !intro) return;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rowGap = parseFloat(window.getComputedStyle(row).columnGap) || 18;
    lock.style.setProperty("--shift", `${(word.offsetWidth + rowGap) / 2}px`);
    if (!still) {
      splash.classList.remove("play");
      void splash.offsetWidth;
      splash.classList.add("play");
    }

    const onScroll = () => {
      const h = window.innerHeight || 1;
      const v = window.scrollY / h;
      const lockOp = still ? (v > 0.4 ? 0 : 1) : Math.max(0, 1 - v / 0.45);
      lock.style.opacity = String(lockOp);
      lock.style.transform = still ? "none" : `translate3d(0, ${(-Math.min(v, 0.6) * 36).toFixed(1)}px, 0)`;
      if (cue) cue.style.opacity = String(Math.max(0, 1 - v / 0.18));
      const iOp =
        still || forceIntroRef.current || v > 0.4
          ? 1
          : Math.min(1, Math.max(0.08, (v - 0.06) / 0.3));
      intro.style.opacity = String(iOp);
    };

    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (cmdOpen || lightbox) return;
      const tag = document.activeElement?.tagName ?? "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[1-5]$/.test(e.key)) {
        setCurShot(Number(e.key) - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cmdOpen, lightbox]);

  const jumpTo = (id: string) => {
    forceIntroRef.current = true;
    if (introRef.current) introRef.current.style.opacity = "1";
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  };

  const slide = KEYCAP_SLIDES[curShot] ?? KEYCAP_SLIDES[0];
  const slideTitle = lang === "en" ? slide.titleEn : slide.titleId;
  const slideDesc = lang === "en" ? slide.descEn : slide.descId;

  return (
    <>
      <section ref={splashRef} className="hero-splash" id="heroSplash" aria-label="Alexel Studio">
        <div ref={lockRef} className="hero-lock">
          <div ref={rowRef} className="hero-lock-row">
            <svg viewBox="0 0 106 96" fill="none" aria-hidden="true">
              <polygon points="38,16 51,16 23,80 10,80" fill="currentColor" />
              <polygon points="32.6,58 47.2,58 41.3,67 28.7,67" fill="currentColor" />
              <polygon points="38,16 51,16 93,80 80,80" fill="currentColor" />
              <polygon points="80,16 93,16 74.25,44.57 67.75,34.67" fill="currentColor" />
              <polygon points="56.75,51.43 63.25,61.33 51,80 38,80" fill="currentColor" />
            </svg>
            <span ref={wordRef} className="hero-word">
              {HERO_CHARS.map((ch, idx) => (
                <i key={idx}>{ch === " " ? "\u00A0" : ch}</i>
              ))}
            </span>
          </div>
        </div>
        <button
          ref={cueRef}
          type="button"
          className="hero-scroll"
          onClick={() => jumpTo("sec-intro")}
          aria-label="Scroll to overview"
        >
          <span className="hero-scroll-track" aria-hidden="true" />
          <span>{t("hero.scrollCue")}</span>
        </button>
      </section>

      <section ref={introRef} className="intro-stage" id="sec-intro">
        <div className="hero-head">
          <h1 className="hero-h1">{t("hero.h1")}</h1>
          <p className="hero-sub">{t("hero.sub")}</p>
          <div className="hero-ctas">
            <a
              href="/download"
              className="btn-white lg"
              onClick={(e) => handleNavClick(e, navigate, "/download")}
            >
              {t("hero.downloadFor")} {platform.osName}
            </a>
            <a
              href="#sec-wb"
              className="btn-ghost"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                jumpTo("sec-wb");
              }}
            >
              {t("hero.tryLink")} &darr;
            </a>
          </div>
          <p className="hero-meta">{t("hero.meta")}</p>
        </div>

        <div className="hero-stage">
          <div className="dock-wrap">
            <div className="dock" role="tablist" aria-label="Switch live workspace captures">
              {KEYCAP_SLIDES.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === curShot}
                  className={idx === curShot ? "on" : undefined}
                  onClick={() => setCurShot(idx)}
                >
                  <kbd>{item.keycap}</kbd>
                  <span>{lang === "en" ? item.labelEn : item.labelId}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="stage-frame">
            <div className="stage-bar">
              <div className="stage-dots">
                <i />
                <i />
                <i />
              </div>
              <span>{slideTitle}</span>
              <button
                type="button"
                className="stage-zoom-btn"
                onClick={() => openLightbox(slide.src, slideTitle)}
              >
                Expand
              </button>
            </div>
            <div
              className="stage-shot"
              role="button"
              tabIndex={0}
              aria-label="Expand screenshot"
              onClick={() => openLightbox(slide.src, slideTitle)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  openLightbox(slide.src, slideTitle);
                }
              }}
            >
              <img src={slide.src} alt={slide.alt} decoding="async" />
            </div>
            <div className="stage-foot">
              <span>{slideDesc}</span>
              <span className="mono stage-key-hint">Press 1–5</span>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
