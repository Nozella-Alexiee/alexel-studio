import { useEffect, useRef } from "react";
import { HeroSection } from "../components/HeroSection";
import { ConsolidationSection } from "../components/ConsolidationSection";
import { MiniWorkbench } from "../components/MiniWorkbench";
import { CapabilityBento } from "../components/CapabilityBento";
import { GalleryShowcases } from "../components/GalleryShowcases";
import { TrustFaqClosing } from "../components/TrustFaqClosing";
import { useRouter } from "../lib/router";

export function HomePage() {
  const mainRef = useRef<HTMLElement>(null);
  const { hash } = useRouter();

  useEffect(() => {
    const root = mainRef.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>(".rv"));
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      !("IntersectionObserver" in window)
    ) {
      targets.forEach((el) => el.classList.add("in"));
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          en.target.classList.add("in");
          io.unobserve(en.target);
        }
      },
      { threshold: 0.08 }
    );
    targets.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!hash) return;
    const id = hash.replace(/^#/, "");
    const el = document.getElementById(id);
    if (!el) return;
    el.querySelectorAll(".rv").forEach((node) => node.classList.add("in"));
    const intro = document.getElementById("sec-intro");
    if (intro) intro.style.opacity = "1";
    window.requestAnimationFrame(() => el.scrollIntoView({ behavior: "smooth" }));
  }, [hash]);

  return (
    <main className="view" ref={mainRef}>
      <HeroSection />
      <ConsolidationSection />
      <MiniWorkbench />
      <CapabilityBento />
      <GalleryShowcases />
      <TrustFaqClosing />
    </main>
  );
}
