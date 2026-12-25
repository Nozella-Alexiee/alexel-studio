import { useEffect, useRef } from "react";
import { RouterProvider, useRouter } from "./lib/router";
import { AppProvider } from "./lib/appContext";
import { AxReliefCanvas } from "./components/AxReliefCanvas";
import { Navbar } from "./components/Navbar";
import { Footer } from "./components/Footer";
import { CommandPalette } from "./components/CommandPalette";
import { HomePage } from "./pages/HomePage";
import { DownloadPage } from "./pages/DownloadPage";
import { EcosystemPage } from "./pages/EcosystemPage";
import { ChangelogPage } from "./pages/ChangelogPage";
import { DocsPage } from "./pages/DocsPage";
import { HelpPage } from "./pages/HelpPage";
import { useLenisScroll } from "./lib/useLenisScroll";

function ScrollProgress() {
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    let rafId = 0;

    const update = () => {
      rafId = 0;
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const p = max > 24 ? Math.max(0, Math.min(1, window.scrollY / max)) : 0;
      bar.style.transform = `scaleX(${p.toFixed(4)})`;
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

  return <div className="scroll-progress" ref={barRef} aria-hidden="true" />;
}

function ActiveView() {
  const { route } = useRouter();
  useLenisScroll(route);
  if (route === "/download") return <DownloadPage />;
  if (route === "/ecosystem") return <EcosystemPage />;
  if (route === "/changelog") return <ChangelogPage />;
  if (route === "/docs") return <DocsPage />;
  if (route === "/help") return <HelpPage />;
  return <HomePage />;
}

export function App() {
  return (
    <RouterProvider>
      <AppProvider>
        <AxReliefCanvas />
        <div className="obsidian-grain" aria-hidden="true" />
        <ScrollProgress />
        <Navbar />
        <ActiveView />
        <Footer />
        <CommandPalette />
      </AppProvider>
    </RouterProvider>
  );
}
