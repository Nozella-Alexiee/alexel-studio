import { useEffect, useRef, useState } from "react";
import { ChevronDown, Menu } from "lucide-react";
import { AxLogo } from "./AxLogo";
import { useRouter, handleNavClick, type RoutePath } from "../lib/router";
import { useApp } from "../lib/appContext";
import { RELEASE_VERSION } from "../data/releases";

export function Navbar() {
  const { route, navigate } = useRouter();
  const { t, setCmdOpen } = useApp();
  const [dropOpen, setDropOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const dropRef = useRef<HTMLDivElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    document.body.classList.toggle("drop-open", dropOpen);
    return () => {
      document.body.classList.remove("drop-open");
    };
  }, [dropOpen]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    if (drawerOpen) {
      document.body.style.overflow = "hidden";
      drawerCloseRef.current?.focus();
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [drawerOpen]);

  useEffect(() => {
    const onScroll = () => {
      document.body.classList.toggle("scrolled", window.scrollY > 12);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    document.body.classList.toggle("subview", route !== "/");
  }, [route]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropRef.current && !dropRef.current.contains(e.target as Node)) {
        setDropOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDropOpen(false);
        setDrawerOpen(false);
      }
    };
    document.addEventListener("click", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const closeMenus = () => {
    setDropOpen(false);
    setDrawerOpen(false);
  };

  const navLink = (to: RoutePath, hash?: string) => (e: React.MouseEvent<HTMLAnchorElement>) =>
    handleNavClick(e, navigate, to, hash, closeMenus);

  const jumpLink = (id: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    closeMenus();
    if (route !== "/") {
      navigate("/", `#${id}`);
    } else {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
    }
  };

  return (
    <>
      <div className="navbg" aria-hidden="true" />
      <header className="site-header">
        <a href="/" className="brand" onClick={navLink("/")} aria-label="Alexel Studio home">
          <AxLogo className="" />
          <span>Alexel Studio</span>
        </a>

        <nav className="nav-primary" aria-label="Primary">
          <div className={dropOpen ? "drop open" : "drop"} ref={dropRef}>
            <button
              type="button"
              className="drop-btn"
              aria-expanded={dropOpen}
              onClick={() => setDropOpen((v) => !v)}
            >
              <span>{t("nav.features")}</span>
              <ChevronDown aria-hidden="true" />
            </button>
            <div className="drop-menu" role="menu" aria-hidden={!dropOpen}>
              <a href="/#sec-consol" tabIndex={dropOpen ? undefined : -1} onClick={jumpLink("sec-consol")}>
                <strong>Six tools in one</strong>
                <span>Consolidation architecture</span>
              </a>
              <a href="/#sec-wb" tabIndex={dropOpen ? undefined : -1} onClick={jumpLink("sec-wb")}>
                <strong>Interactive workbench</strong>
                <span>Monaco, 3-way merge, terminal, SQL &amp; MCP</span>
              </a>
              <a href="/#sec-bento" tabIndex={dropOpen ? undefined : -1} onClick={jumpLink("sec-bento")}>
                <strong>Capability matrix</strong>
                <span>Monaco, Merge, Docker, DAP, MCP</span>
              </a>
              <a href="/#sec-security" tabIndex={dropOpen ? undefined : -1} onClick={jumpLink("sec-security")}>
                <strong>Security &amp; Remote v4</strong>
                <span>Secret Guard &amp; SSH/WSL/Docker</span>
              </a>
            </div>
          </div>

          <a
            href="/ecosystem"
            className={route === "/ecosystem" ? "active" : undefined}
            onClick={navLink("/ecosystem")}
          >
            {t("nav.ecosystem")}
          </a>
          <a
            href="/docs"
            className={route === "/docs" ? "active" : undefined}
            onClick={navLink("/docs")}
          >
            {t("nav.docs")}
          </a>
          <a
            href="/changelog"
            className={route === "/changelog" ? "active" : undefined}
            onClick={navLink("/changelog")}
          >
            {t("nav.changelog")}
          </a>
          <a
            href="/help"
            className={route === "/help" ? "active" : undefined}
            onClick={navLink("/help")}
          >
            {t("nav.help")}
          </a>
        </nav>

        <div className="nav-r">
          <button
            type="button"
            className="kbd-trigger"
            onClick={() => setCmdOpen(true)}
            aria-label={t("nav.openPalette")}
          >
            ⌘K
          </button>
          <a href="/download" className="btn-white" onClick={navLink("/download")}>
            {t("nav.download")}
          </a>
          <button
            type="button"
            className="burger"
            onClick={() => setDrawerOpen(true)}
            aria-label="Menu"
            aria-expanded={drawerOpen}
          >
            <Menu size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className={drawerOpen ? "drawer open" : "drawer"} aria-hidden={!drawerOpen}>
        <div className="drawer-top">
          <span className="brand">Alexel Studio</span>
          <button
            ref={drawerCloseRef}
            type="button"
            className="drawer-close"
            tabIndex={drawerOpen ? undefined : -1}
            onClick={() => setDrawerOpen(false)}
            aria-label="Close"
          >
            &times;
          </button>
        </div>
        <a href="/" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={navLink("/")}>
          {t("nav.overview")}
        </a>
        <a href="/ecosystem" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={navLink("/ecosystem")}>
          {t("nav.ecosystem")}
        </a>
        <a href="/docs" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={navLink("/docs")}>
          {t("nav.docs")}
        </a>
        <a href="/changelog" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={navLink("/changelog")}>
          {t("nav.changelog")}
        </a>
        <a href="/help" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={navLink("/help")}>
          {t("nav.help")}
        </a>
        <a href="/download" className="drawer-link accent" tabIndex={drawerOpen ? undefined : -1} onClick={navLink("/download")}>
          {t("nav.download")} {RELEASE_VERSION}
        </a>
      </div>
    </>
  );
}
