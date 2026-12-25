import { useEffect, useRef } from "react";
import { Download } from "lucide-react";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";

const WORDMARK = "Alexel Studio".split("");

/**
 * Full Cinematic Splash Hero matching Katydex's arrival discipline:
 * - At scrollY = 0: ONLY the centered choreographed [AX] Alexel Studio lockup floats
 *   over the black-on-black WebGL AX relief. Zero cluttered headlines, pills, or boxes.
 * - As the user scrolls (0 -> 0.45 * viewport height): smooth 60fps CSSOM interpolation
 *   crossfades the lockup out and brings the headline + Electric Sapphire Blue CTA up cleanly.
 */
export function AxOpticalHero() {
  const { t, platform } = useApp();
  const { navigate } = useRouter();
  const splashRef = useRef<HTMLDivElement>(null);
  const introRef = useRef<HTMLDivElement>(null);
  const cueRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const splashEl = splashRef.current;
    const introEl = introRef.current;
    const cueEl = cueRef.current;
    if (!splashEl || !introEl) return;

    if (reduced) {
      splashEl.style.opacity = "1";
      introEl.style.opacity = "1";
      introEl.style.transform = "translateY(0px)";
      if (cueEl) cueEl.style.opacity = "0";
      return;
    }

    let rafId = 0;

    const update = () => {
      rafId = 0;
      const vh = Math.max(window.innerHeight, 640);
      const y = window.scrollY;

      // Scroll cue fades gently right as scrolling begins (0 -> 0.08 * vh)
      if (cueEl) {
        const cueAlpha = Math.max(0, Math.min(1, 1 - y / (vh * 0.08)));
        cueEl.style.opacity = cueAlpha.toFixed(4);
      }

      // Lockup fades smoothly out across 0 -> 0.42 * vh
      const lockAlpha = Math.max(0, Math.min(1, 1 - y / (vh * 0.42)));
      const lockShift = Math.min(44, y * 0.14);
      splashEl.style.opacity = lockAlpha.toFixed(4);
      splashEl.style.transform = `translate3d(0, ${-lockShift.toFixed(1)}px, 0)`;

      // Intro headline + blue CTA crossfades cleanly in across 0.08 * vh -> 0.40 * vh
      const introProgress = Math.max(0, Math.min(1, (y - vh * 0.08) / (vh * 0.32)));
      const eased = 1 - Math.pow(1 - introProgress, 3);
      introEl.style.opacity = eased.toFixed(4);
      introEl.style.transform = `translate3d(0, ${((1 - eased) * 28).toFixed(1)}px, 0)`;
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

  return (
    <>
      <section className="hero-splash" aria-label="Alexel Studio">
        <div className="hero-lockup" ref={splashRef}>
          <svg className="lockup-mark" viewBox="0 0 106 96" fill="none" aria-hidden="true">
            <polygon className="ax-p1" points="38,16 51,16 23,80 10,80" fill="currentColor" />
            <polygon className="ax-p2" points="32.6,58 47.2,58 41.3,67 28.7,67" fill="currentColor" />
            <polygon className="ax-p3" points="38,16 51,16 93,80 80,80" fill="currentColor" />
            <polygon className="ax-p4" points="80,16 93,16 74.25,44.57 67.75,34.67" fill="currentColor" />
            <polygon className="ax-p5" points="56.75,51.43 63.25,61.33 51,80 38,80" fill="currentColor" />
          </svg>
          <span className="wordmark" aria-hidden="true">
            {WORDMARK.map((ch, i) =>
              ch === " " ? (
                <span key={i} className="w-space" data-i={i}>
                  &nbsp;
                </span>
              ) : (
                <span key={i} data-i={i}>
                  {ch}
                </span>
              )
            )}
          </span>
        </div>
        <div className="hero-scroll-cue" ref={cueRef} aria-hidden="true">
          <span className="scroll-cue-line" />
          <span>{t("hero.scrollCue")}</span>
        </div>
      </section>

      <section className="hero-intro-band">
        <div className="hero-intro" ref={introRef}>
          <h1 className="hero-intro-h1">{t("hero.h1")}</h1>
          <p className="hero-intro-sub">{t("hero.sub")}</p>
          <div className="hero-intro-actions">
            <button type="button" className="btn-blue lg" onClick={() => navigate("/download")}>
              <Download size={15} aria-hidden="true" />
              <span>
                {t("hero.downloadFor")} {platform.osName}
              </span>
            </button>
            <a className="btn-glass lg" href="#tour">
              <span>{t("hero.tryLink")}</span>
              <span aria-hidden="true">↓</span>
            </a>
          </div>
          <p className="hero-intro-meta">{t("hero.foot")}</p>
          <div className="hero-spec-strip" aria-label="Architecture highlights">
            <span>{t("hero.spec1")}</span>
            <span>{t("hero.spec2")}</span>
            <span>{t("hero.spec3")}</span>
            <span>{t("hero.spec4")}</span>
            <span>{t("hero.spec5")}</span>
          </div>
        </div>
      </section>
    </>
  );
}
