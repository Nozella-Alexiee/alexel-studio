import { useEffect, useRef, useState } from "react";
import { ChevronDown, Menu, X } from "lucide-react";
import { AxLogo } from "./AxLogo";
import { useRouter, type RoutePath } from "../lib/router";
import { useApp } from "../lib/appContext";
import { RELEASE_VERSION, RELEASES_URL, REPO_URL } from "../data/releases";

type MenuId = "product" | "resources" | null;

/**
 * Floating Glass Pill Navbar (distinct from full-width sticky headers).
 * Features frosted obsidian glass bevel, hover-safe mega-dropdowns, ⌘K trigger,
 * clean sans EN/ID toggle, single Electric Sapphire Blue Download pill, and
 * compact mobile pill drawer (0px overflow at 390px).
 */
export function Navbar() {
  const { route, navigate } = useRouter();
  const { lang, toggleLang, t, setCmdOpen, setWorkbenchTab } = useApp();
  const [scrolled, setScrolled] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuId>(null);
  const [mobOpen, setMobOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const hoverOpenedAt = useRef<number>(0);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 18);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setMobOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const enterMenu = (id: MenuId) => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    if (openMenu !== id) hoverOpenedAt.current = Date.now();
    setOpenMenu(id);
  };

  const leaveMenu = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpenMenu(null), 130);
  };

  const toggleMenu = (id: Exclude<MenuId, null>, btn: HTMLButtonElement) => {
    if (openMenu === id && Date.now() - hoverOpenedAt.current < 400) {
      btn.blur();
      return;
    }
    setOpenMenu((m) => (m === id ? null : id));
    btn.blur();
  };

  const go = (path: RoutePath, hash?: string) => {
    setOpenMenu(null);
    setMobOpen(false);
    navigate(path, hash);
  };

  return (
    <>
      <header className={scrolled || mobOpen ? "nav-pill scrolled" : "nav-pill"}>
        <button
          type="button"
          className="brand"
          onClick={() => go("/")}
          aria-label="Alexel Studio Home"
        >
          <AxLogo />
          <span className="brand-name">Alexel Studio</span>
        </button>

        <nav className="nav-links" aria-label="Main navigation">
          <div
            className={openMenu === "product" ? "nav-item open" : "nav-item"}
            onMouseEnter={() => enterMenu("product")}
            onMouseLeave={leaveMenu}
          >
            <button
              type="button"
              className="nav-link"
              aria-expanded={openMenu === "product"}
              onClick={(e) => toggleMenu("product", e.currentTarget)}
            >
              <span>{t("nav.product")}</span>
              <ChevronDown className="nav-chev" size={14} aria-hidden="true" />
            </button>

            <div className="mega-menu mega-two" role="menu">
              <div className="mega-col">
                <div className="mega-head">{t("nav.menu.workspace")}</div>
                <button
                  type="button"
                  className="mega-link"
                  onClick={() => {
                    setWorkbenchTab("editor");
                    go("/", "#stage");
                  }}
                >
                  <span className="mega-title">Keycap stage</span>
                  <span className="mega-desc">CM6, Antigravity, Database, Debugger &amp; Open VSX</span>
                </button>
                <button
                  type="button"
                  className="mega-link"
                  onClick={() => {
                    setWorkbenchTab("ai");
                    go("/", "#bento");
                  }}
                >
                  <span className="mega-title">Spotlight bento</span>
                  <span className="mega-desc">Multi-agent panel, live sandbox, Remote v4 &amp; Git</span>
                </button>
                <button type="button" className="mega-link" onClick={() => go("/", "#designs")}>
                  <span className="mega-title">8 adaptive designs</span>
                  <span className="mega-desc">Studio, Antartika, Aurora, Zen Paper &amp; more</span>
                </button>
              </div>

              <div className="mega-col">
                <div className="mega-head">{t("nav.menu.capabilities")}</div>
                <button type="button" className="mega-link" onClick={() => go("/ecosystem")}>
                  <span className="mega-title">Antigravity &amp; active agents</span>
                  <span className="mega-desc">Antigravity, Claude Code, Codex, ACP &amp; Ollama</span>
                </button>
                <button type="button" className="mega-link" onClick={() => go("/docs")}>
                  <span className="mega-title">{t("nav.docs")}</span>
                  <span className="mega-desc">Quickstart, shortcuts, Remote v4 &amp; MCP config</span>
                </button>
                <button type="button" className="mega-link" onClick={() => go("/changelog")}>
                  <span className="mega-title">{t("nav.changelog")}</span>
                  <span className="mega-desc">{RELEASE_VERSION} release history</span>
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            className={route === "/ecosystem" ? "nav-link active" : "nav-link"}
            onClick={() => go("/ecosystem")}
          >
            {t("nav.ecosystem")}
          </button>

          <button
            type="button"
            className={route === "/docs" ? "nav-link active" : "nav-link"}
            onClick={() => go("/docs")}
          >
            {t("nav.docs")}
          </button>

          <button
            type="button"
            className={route === "/help" ? "nav-link active" : "nav-link"}
            onClick={() => go("/help")}
          >
            {t("nav.help")}
          </button>

          <div
            className={openMenu === "resources" ? "nav-item open" : "nav-item"}
            onMouseEnter={() => enterMenu("resources")}
            onMouseLeave={leaveMenu}
          >
            <button
              type="button"
              className="nav-link"
              aria-expanded={openMenu === "resources"}
              onClick={(e) => toggleMenu("resources", e.currentTarget)}
            >
              <span>{t("nav.resources")}</span>
              <ChevronDown className="nav-chev" size={14} aria-hidden="true" />
            </button>

            <div className="mega-menu mega-narrow" role="menu">
              <div className="mega-col">
                <div className="mega-head">{t("nav.menu.release")}</div>
                <button type="button" className="mega-link" onClick={() => go("/changelog")}>
                  <span className="mega-title">{t("nav.changelog")}</span>
                  <span className="mega-desc">{RELEASE_VERSION} notes</span>
                </button>
                <button type="button" className="mega-link" onClick={() => go("/download")}>
                  <span className="mega-title">SHA-256 checksums</span>
                  <span className="mega-desc">Verify &amp; install</span>
                </button>
                <a className="mega-link" href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                  <span className="mega-title">GitHub Releases</span>
                  <span className="mega-desc">Published binaries</span>
                </a>
              </div>

              <div className="mega-col">
                <div className="mega-head">{t("nav.menu.trust")}</div>
                <button type="button" className="mega-link" onClick={() => go("/help")}>
                  <span className="mega-title">{t("nav.help")}</span>
                  <span className="mega-desc">Guides &amp; feature walkthroughs</span>
                </button>
                <button type="button" className="mega-link" onClick={() => go("/help", "#report-bug")}>
                  <span className="mega-title">{t("help.jumpReport")}</span>
                  <span className="mega-desc">Send directly to developer email</span>
                </button>
                <a className="mega-link" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                  <span className="mega-title">Source code</span>
                  <span className="mega-desc">100% MIT licensed</span>
                </a>
                <a
                  className="mega-link"
                  href={`${REPO_URL}/blob/main/SECURITY.md`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span className="mega-title">Security policy</span>
                  <span className="mega-desc">Sandbox &amp; reporting</span>
                </a>
              </div>
            </div>
          </div>
        </nav>

        <div className="nav-right">
          <button
            type="button"
            className="nav-ghost-btn nav-cmd-desktop"
            onClick={() => setCmdOpen(true)}
            aria-label={t("nav.openPalette")}
          >
            <span className="nav-kbd">⌘K</span>
          </button>
          <button
            type="button"
            className="nav-ghost-btn"
            onClick={toggleLang}
            aria-label="Switch language EN/ID"
          >
            <span className={lang === "en" ? "lang-on" : ""}>EN</span>
            <span className="lang-sep">/</span>
            <span className={lang === "id" ? "lang-on" : ""}>ID</span>
          </button>
          <button
            type="button"
            className="btn-blue nav-pill-cta nav-dl-desktop"
            onClick={() => go("/download")}
          >
            {t("nav.getApp")}
          </button>
          <button
            type="button"
            className="mob-burger"
            onClick={() => setMobOpen((prev) => !prev)}
            aria-label={mobOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobOpen}
          >
            {mobOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </header>

      {mobOpen && (
        <div className="mob-drawer" role="dialog" aria-label="Mobile menu">
          <button type="button" className={route === "/" ? "nav-link active" : "nav-link"} onClick={() => go("/")}>
            {t("nav.overview")}
          </button>
          <button type="button" className={route === "/ecosystem" ? "nav-link active" : "nav-link"} onClick={() => go("/ecosystem")}>
            {t("nav.ecosystem")}
          </button>
          <button type="button" className={route === "/docs" ? "nav-link active" : "nav-link"} onClick={() => go("/docs")}>
            {t("nav.docs")}
          </button>
          <button type="button" className={route === "/help" ? "nav-link active" : "nav-link"} onClick={() => go("/help")}>
            {t("nav.help")}
          </button>
          <button type="button" className={route === "/changelog" ? "nav-link active" : "nav-link"} onClick={() => go("/changelog")}>
            {t("nav.changelog")}
          </button>
          <button type="button" className={route === "/download" ? "nav-link active" : "nav-link"} onClick={() => go("/download")}>
            {t("nav.download")}
          </button>
          <button
            type="button"
            className="btn-subtle mt-sm"
            onClick={() => {
              setMobOpen(false);
              setCmdOpen(true);
            }}
          >
            {t("nav.openPalette")} (⌘K)
          </button>
          <button type="button" className="btn-blue mt-xs" onClick={() => go("/download")}>
            {t("nav.getApp")} ({RELEASE_VERSION})
          </button>
        </div>
      )}
    </>
  );
}
