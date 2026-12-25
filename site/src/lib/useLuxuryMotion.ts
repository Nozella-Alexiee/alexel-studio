import { useEffect, type RefObject } from "react";

/**
 * Hardware-grade GPU motion choreographer (zero dependencies, zero inline JSX styles):
 * 1. Draws every .sec-beam outward from center as it enters the viewport.
 * 2. Applies subtle magnetic pull (+/-4px) to primary/glass CTAs on fine-pointer devices.
 * 3. Adds damped 3D tilt (+/-2deg) + glass specular highlight (--gx/--gy) to .luxury-tilt frames.
 * 4. Applies restrained vertical scroll parallax to ambient sapphire halos.
 *
 * Fully bypassed when prefers-reduced-motion is enabled.
 */
export function useLuxuryMotion(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const beams = Array.from(root.querySelectorAll<HTMLElement>(".sec-beam"));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      beams.forEach((b) => b.classList.add("beam-in"));
      return;
    }

    // 1. Center-out hairline beam draw observer (only arms beams when IO is ready so non-observed dividers stay visible)
    let beamObs: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined" && beams.length > 0) {
      beams.forEach((b) => b.classList.add("beam-armed"));
      beamObs = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add("beam-in");
              beamObs?.unobserve(entry.target);
            }
          }
        },
        { threshold: 0.1, rootMargin: "0px 0px -30px 0px" }
      );
      beams.forEach((b) => beamObs?.observe(b));
    }

    // 2. Fine-pointer only: subtle magnetic CTAs & damped glare on hero frames
    const isFinePointer = window.matchMedia("(pointer: fine)").matches;
    const cleanups: Array<() => void> = [];

    if (isFinePointer) {
      const magnets = Array.from(root.querySelectorAll<HTMLElement>(".btn-blue.lg, .btn-glass.lg"));
      for (const btn of magnets) {
        const onMove = (e: MouseEvent) => {
          const r = btn.getBoundingClientRect();
          const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
          const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
          btn.style.transform = `translate3d(${(dx * 4.5).toFixed(2)}px, ${(dy * 3.5).toFixed(2)}px, 0)`;
        };
        const onLeave = () => {
          btn.style.transform = "";
        };
        btn.addEventListener("mousemove", onMove);
        btn.addEventListener("mouseleave", onLeave);
        cleanups.push(() => {
          btn.removeEventListener("mousemove", onMove);
          btn.removeEventListener("mouseleave", onLeave);
        });
      }

      const tiltFrames = Array.from(root.querySelectorAll<HTMLElement>(".tour-window, .closing-cta"));
      for (const frame of tiltFrames) {
        const onMove = (e: MouseEvent) => {
          const r = frame.getBoundingClientRect();
          const px = (e.clientX - r.left) / Math.max(1, r.width);
          const py = (e.clientY - r.top) / Math.max(1, r.height);
          frame.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`);
          frame.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`);
        };
        frame.addEventListener("mousemove", onMove);
        cleanups.push(() => frame.removeEventListener("mousemove", onMove));
      }
    }

    // 3. Scroll-linked subtle parallax on sapphire halos
    const halos = Array.from(root.querySelectorAll<HTMLElement>(".stage-halo, .closing-cta-halo"));
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const vh = Math.max(window.innerHeight, 640);
        for (const h of halos) {
          const r = h.getBoundingClientRect();
          const norm = Math.max(-1, Math.min(1, (r.top + r.height / 2 - vh / 2) / vh));
          h.style.setProperty("--halo-y", `${(norm * -26).toFixed(1)}px`);
        }
      });
    };

    if (halos.length > 0) {
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
      cleanups.push(() => {
        if (rafId) window.cancelAnimationFrame(rafId);
        window.removeEventListener("scroll", onScroll);
      });
    }

    return () => {
      beamObs?.disconnect();
      cleanups.forEach((fn) => fn());
    };
  }, [rootRef]);
}
