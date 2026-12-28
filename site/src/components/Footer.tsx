import { AxLogo } from "./AxLogo";
import { handleNavClick, useRouter, type RoutePath } from "../lib/router";
import { useApp } from "../lib/appContext";
import { RELEASE_VERSION, RELEASES_URL, REPO_URL } from "../data/releases";

export function Footer() {
  const { navigate } = useRouter();
  const { t, setCmdOpen } = useApp();
  const navLink = (to: RoutePath) => (e: React.MouseEvent<HTMLAnchorElement>) =>
    handleNavClick(e, navigate, to);

  return (
    <footer className="site-footer">
      <div className="container">
        <div className="fgrid">
          <div className="fcol">
            <a href="/" className="brand" onClick={navLink("/")}>
              <AxLogo className="" />
              <span>Alexel Studio</span>
            </a>
            <p className="fdesc">{t("footer.desc")}</p>
          </div>

          <div className="fcol">
            <h4>{t("footer.product")}</h4>
            <a href="/" onClick={navLink("/")}>
              {t("nav.overview")}
            </a>
            <a href="/download" onClick={navLink("/download")}>
              {t("nav.download")} {RELEASE_VERSION}
            </a>
            <a href="/ecosystem" onClick={navLink("/ecosystem")}>
              {t("nav.ecosystem")}
            </a>
            <a href="/changelog" onClick={navLink("/changelog")}>
              {t("nav.changelog")}
            </a>
          </div>

          <div className="fcol">
            <h4>{t("footer.resources")}</h4>
            <a href="/docs" onClick={navLink("/docs")}>
              {t("nav.docs")}
            </a>
            <a href="/help" onClick={navLink("/help")}>
              {t("nav.help")}
            </a>
            <button type="button" onClick={() => setCmdOpen(true)}>
              Command palette (⌘K)
            </button>
          </div>

          <div className="fcol">
            <h4>{t("footer.openSource")}</h4>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub repository
            </a>
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">
              All releases
            </a>
            <a href="https://nozel.my.id" target="_blank" rel="noreferrer">
              nozel.my.id
            </a>
          </div>
        </div>

        <div className="fbase">
          <span>{t("footer.bottomLeft")}</span>
          <span className="mono">{t("footer.bottomRight")}</span>
        </div>
      </div>
    </footer>
  );
}
