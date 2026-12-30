import React from "react";
import ReactDOM from "react-dom/client";
import { ensureI18n } from "./i18n";
import { platform } from "./lib/ipc";
import "@fontsource-variable/jetbrains-mono";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/components/github-review.css";
import "./styles/components/codebase-intelligence.css";
import "./styles/shells.css";
import "./styles/penguin.css";

// Promise yang gagal tanpa catch (mis. panggilan IPC `void api.x()`) dicatat di Output, bukan hilang di konsol.
window.addEventListener("unhandledrejection", (e) => {
  const r: unknown = e.reason;
  const msg = r instanceof Error ? r.message : typeof r === "string" ? r : (r as { message?: string } | null)?.message ?? String(r);
  void import("./app/output").then((m) => m.logOutput("Alexel Studio", msg)).catch(() => {});
});

// Platform untuk CSS (title bar, ruang tombol jendela).
document.documentElement.dataset.platform = platform;
// Layar penuh macOS menyembunyikan lampu lalu lintas, jadi ruang kosongnya di titlebar ikut dilepas.
const syncFullscreen = () => {
  const full = window.innerWidth >= screen.width && window.innerHeight >= screen.height;
  document.documentElement.toggleAttribute("data-fullscreen", full);
};
window.addEventListener("resize", syncFullscreen);
syncFullscreen();

// Set cached design attribute synchronously before async boot to prevent theme flash (FOUC).
try {
  const cached = JSON.parse(localStorage.getItem("alexel:design") || localStorage.getItem("nozel:design") || "null") as { id?: string } | null;
  if (cached?.id) document.documentElement.dataset.design = cached.id;
} catch {
  /* localStorage tidak tersedia */
}

// Load active locale chunk (skipped when lang === "id"), apply full design tokens + design fonts, then mount.
void ensureI18n()
  .then(() => {
    // Handle debug untuk pengujian di mode dev saja (tidak ikut build produksi).
    // Dimuat setelah ensureI18n() agar tl(...) tingkat modul tidak membeku di bahasa Indonesia.
    if (import.meta.env.DEV) {
      void Promise.all([
        import("./editor/documents"),
        import("./app/actions"),
        import("./state/store"),
        import("./editor/monacoLsp"),
        import("./editor/monacoSetup"),
        import("./terminal/terminals"),
      ]).then(([docs, actions, store, monacoLsp, monacoSetup, terminals]) => {
        (window as unknown as { __alexel: unknown }).__alexel = { docs, actions, store, monacoLsp, monaco: monacoSetup.monaco, terminals };
      });
    }
    return Promise.all([import("./design/designs"), import("./App")]);
  })
  .then(([{ applyDesign, cachedDesign }, { default: App, loadDesignFonts }]) => {
    const d = cachedDesign();
    applyDesign(d.id, d.accent);
    loadDesignFonts(d.id);
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });
