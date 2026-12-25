import { useEffect } from "react";
import Lenis from "lenis";

/**
 * Apple Pro weighted inertial scrolling via Lenis.
 * - Exposes live scroll velocity (--scroll-v) and normalized progress (--scroll-p)
 *   on :root via CSSOM (zero React re-renders, 100% CSP style-src 'self' safe).
 * - Smoothly routes same-page #anchor links through Lenis with fixed-navbar offset.
 * - Cleanly disabled when prefers-reduced-motion: reduce is active.
 */
export function useLenisScroll(route: string) {
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rootEl = document.documentElement;
    if (reduced) {
      rootEl.style.setProperty("--scroll-v", "0");
      rootEl.style.setProperty("--scroll-p", "0");
      return;
    }

    const lenis = new Lenis({
      duration: 1.15,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      orientation: "vertical",
      smoothWheel: true,
      touchMultiplier: 1.15,
    });

    let smoothVel = 0;
    let rafId = 0;

    lenis.on("scroll", (instance: Lenis) => {
      const clampedV = Math.max(-14, Math.min(14, instance.velocity));
      smoothVel += (clampedV - smoothVel) * 0.25;
      rootEl.style.setProperty("--scroll-v", smoothVel.toFixed(3));
      const p = instance.limit > 0 ? instance.scroll / instance.limit : 0;
      rootEl.style.setProperty("--scroll-p", Math.max(0, Math.min(1, p)).toFixed(4));
    });

    const raf = (time: number) => {
      lenis.raf(time);
      smoothVel *= 0.92;
      if (Math.abs(smoothVel) < 0.01) smoothVel = 0;
      rootEl.style.setProperty("--scroll-v", smoothVel.toFixed(3));
      rafId = window.requestAnimationFrame(raf);
    };
    rafId = window.requestAnimationFrame(raf);

    const onAnchorClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href^="#"]');
      if (!target) return;
      const id = target.getAttribute("href");
      if (!id || id === "#") return;
      const dest = document.querySelector<HTMLElement>(id);
      if (!dest) return;
      e.preventDefault();
      lenis.scrollTo(dest, { offset: -84, duration: 1.1 });
    };

    document.addEventListener("click", onAnchorClick);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("click", onAnchorClick);
      lenis.destroy();
    };
  }, []);

  // Re-sync Lenis scroll bounds gently after SPA route swaps
  useEffect(() => {
    window.dispatchEvent(new Event("resize"));
  }, [route]);
}
