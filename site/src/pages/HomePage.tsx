import { useRef } from "react";
import { AxOpticalHero } from "../components/AxOpticalHero";
import { LivingTour } from "../components/LivingTour";
import { KeycapStage } from "../components/KeycapStage";
import { SpotlightBento } from "../components/SpotlightBento";
import { KineticEditorGrid } from "../components/KineticEditorGrid";
import { DesignsFilmstrip } from "../components/DesignsFilmstrip";
import { TrustAndFounder } from "../components/TrustAndFounder";
import { useScrollReveal } from "../lib/useScrollReveal";
import { useLuxuryMotion } from "../lib/useLuxuryMotion";

/**
 * Original flagship architecture with Katydex-inspired living storytelling:
 * 1. Cinematic [AX] Alexel Studio WebGL Splash + 60fps scroll crossfade
 * 2. Auto-Looping Living Guided Tour (virtual cursor, auto-typing, Quick-Fix, Run wave, AI stream, Remote v4)
 * 3. Raycast × Interactive Mechanical Keycap & 3D Scroll-Tilt Stage (live v5.5.1 captures)
 * 4. Asymmetric Mouse-Spotlight Bento (auto-playing Antigravity terminal, sandbox, Remote v4, Git Guard)
 * 5. 8 Adaptive Designs Horizontal Filmstrip
 * 6. Privacy, Honest Status, Author, FAQ & Closing CTA
 */
export function HomePage() {
  const mainRef = useRef<HTMLElement>(null);
  useScrollReveal(mainRef);
  useLuxuryMotion(mainRef);

  return (
    <main className="page-shell" ref={mainRef}>
      <AxOpticalHero />
      <LivingTour />
      <KeycapStage />
      <SpotlightBento />
      <KineticEditorGrid />
      <DesignsFilmstrip />
      <TrustAndFounder />
    </main>
  );
}
