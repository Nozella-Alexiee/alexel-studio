import { useEffect, useRef, useState } from "react";
import { ChevronDown, Menu } from "lucide-react";
import { AxLogo } from "./AxLogo";
import { useRouter, type RoutePath } from "../lib/router";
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

  const go = (to: RoutePath, hash?: string) => {
    setDropOpen(false);
    setDrawerOpen(false);
    navigate(to, hash);
  };

  const jump = (id: string) => {
    setDropOpen(false);
    setDrawerOpen(false);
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
        <button type="button" className="brand" onClick={() => go("/")} aria-label="Alexel Studio home">
          <AxLogo className="" />
          <span>Alexel Studio</span>
        </button>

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
              <button type="button" tabIndex={dropOpen ? undefined : -1} onClick={() => jump("sec-consol")}>
                <strong>Six tools in one</strong>
                <span>Consolidation architecture</span>
              </button>
              <button type="button" tabIndex={dropOpen ? undefined : -1} onClick={() => jump("sec-wb")}>
                <strong>Interactive workbench</strong>
                <span>CM6, 3-way merge, terminal, SQL &amp; MCP</span>
              </button>
              <button type="button" tabIndex={dropOpen ? undefined : -1} onClick={() => jump("sec-bento")}>
                <strong>Capability matrix</strong>
                <span>CM6, Merge, Docker, DAP, MCP</span>
              </button>
              <button type="button" tabIndex={dropOpen ? undefined : -1} onClick={() => jump("sec-security")}>
                <strong>Security &amp; Remote v4</strong>
                <span>Secret Guard &amp; SSH/WSL/Docker</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            className={route === "/ecosystem" ? "nav-link-btn active" : "nav-link-btn"}
            onClick={() => go("/ecosystem")}
          >
            {t("nav.ecosystem")}
          </button>
          <button
            type="button"
            className={route === "/docs" ? "nav-link-btn active" : "nav-link-btn"}
            onClick={() => go("/docs")}
          >
            {t("nav.docs")}
          </button>
          <button
            type="button"
            className={route === "/changelog" ? "nav-link-btn active" : "nav-link-btn"}
            onClick={() => go("/changelog")}
          >
            {t("nav.changelog")}
          </button>
          <button
            type="button"
            className={route === "/help" ? "nav-link-btn active" : "nav-link-btn"}
            onClick={() => go("/help")}
          >
            {t("nav.help")}
          </button>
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
          <button type="button" className="btn-white" onClick={() => go("/download")}>
            {t("nav.download")}
          </button>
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
        <button type="button" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={() => go("/")}>
          {t("nav.overview")}
        </button>
        <button type="button" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={() => go("/ecosystem")}>
          {t("nav.ecosystem")}
        </button>
        <button type="button" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={() => go("/docs")}>
          {t("nav.docs")}
        </button>
        <button type="button" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={() => go("/changelog")}>
          {t("nav.changelog")}
        </button>
        <button type="button" className="drawer-link" tabIndex={drawerOpen ? undefined : -1} onClick={() => go("/help")}>
          {t("nav.help")}
        </button>
        <button type="button" className="drawer-link accent" tabIndex={drawerOpen ? undefined : -1} onClick={() => go("/download")}>
          {t("nav.download")} {RELEASE_VERSION}
        </button>
      </div>
    </>
  );
}
