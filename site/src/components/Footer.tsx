import { AxLogo } from "./AxLogo";
import { useRouter } from "../lib/router";
import { useApp } from "../lib/appContext";
import { RELEASE_VERSION, RELEASES_URL, REPO_URL } from "../data/releases";

export function Footer() {
  const { navigate } = useRouter();
  const { t, setCmdOpen } = useApp();

  return (
    <footer className="site-footer">
      <div className="container">
        <div className="fgrid">
          <div className="fcol">
            <button type="button" className="brand" onClick={() => navigate("/")}>
              <AxLogo className="" />
              <span>Alexel Studio</span>
            </button>
            <p className="fdesc">{t("footer.desc")}</p>
          </div>

          <div className="fcol">
            <h4>{t("footer.product")}</h4>
            <button type="button" onClick={() => navigate("/")}>
              {t("nav.overview")}
            </button>
            <button type="button" onClick={() => navigate("/download")}>
              {t("nav.download")} {RELEASE_VERSION}
            </button>
            <button type="button" onClick={() => navigate("/ecosystem")}>
              {t("nav.ecosystem")}
            </button>
            <button type="button" onClick={() => navigate("/changelog")}>
              {t("nav.changelog")}
            </button>
          </div>

          <div className="fcol">
            <h4>{t("footer.resources")}</h4>
            <button type="button" onClick={() => navigate("/docs")}>
              {t("nav.docs")}
            </button>
            <button type="button" onClick={() => navigate("/help")}>
              {t("nav.help")}
            </button>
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
