import { AxLogo } from "./AxLogo";
import { useRouter } from "../lib/router";
import { useApp } from "../lib/appContext";
import { RELEASE_VERSION, RELEASES_URL, REPO_URL } from "../data/releases";

export function Footer() {
  const { navigate } = useRouter();
  const { lang, t, setCmdOpen } = useApp();

  return (
    <footer className="site-footer">
      <div className="sec-beam footer-beam" aria-hidden="true" />
      <div className="wrap">
        <div className="footer-grid">
          <div>
            <button type="button" className="brand" onClick={() => navigate("/")}>
              <AxLogo />
              <span className="brand-name">Alexel Studio</span>
            </button>
            <p className="small-copy mt-sm">{t("footer.desc")}</p>
          </div>

          <div className="footer-col">
            <h4>{t("footer.platform")}</h4>
            <ul>
              <li>
                <button type="button" onClick={() => navigate("/")}>
                  {t("nav.overview")}
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate("/download")}>
                  {t("nav.download")} ({RELEASE_VERSION})
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate("/ecosystem")}>
                  {t("nav.ecosystem")}
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate("/changelog")}>
                  {t("nav.changelog")}
                </button>
              </li>
            </ul>
          </div>

          <div className="footer-col">
            <h4>{t("footer.engineering")}</h4>
            <ul>
              <li>
                <button type="button" onClick={() => navigate("/docs")}>
                  {t("nav.docs")}
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate("/help")}>
                  {t("nav.help")}
                </button>
              </li>
              <li>
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                  GitHub
                </a>
              </li>
              <li>
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                  {lang === "en" ? "Releases" : "Rilis"}
                </a>
              </li>
              <li>
                <a href={`${REPO_URL}/blob/main/SECURITY.md`} target="_blank" rel="noopener noreferrer">
                  {lang === "en" ? "Security" : "Keamanan"}
                </a>
              </li>
              <li>
                <a href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">
                  {lang === "en" ? "MIT License" : "Lisensi MIT"}
                </a>
              </li>
            </ul>
          </div>

          <div className="footer-col">
            <h4>{t("footer.connect")}</h4>
            <ul>
              <li>
                <a href="https://nozel.my.id" target="_blank" rel="noopener noreferrer">
                  nozel.my.id
                </a>
              </li>
              <li>
                <a href="https://github.com/Nozella-Alexiee" target="_blank" rel="noopener noreferrer">
                  @Nozella-Alexiee
                </a>
              </li>
              <li>
                <button type="button" onClick={() => navigate("/help", "#report-bug")}>
                  {t("help.jumpReport")}
                </button>
              </li>
              <li>
                <button type="button" onClick={() => setCmdOpen(true)}>
                  Command Palette (⌘K)
                </button>
              </li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <span>{t("footer.bottomLeft")}</span>
          <span>{t("footer.bottomRight")}</span>
        </div>
      </div>
    </footer>
  );
}
