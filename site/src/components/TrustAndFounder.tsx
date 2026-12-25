import { Download, EyeOff, FileCode, UserX, WifiOff } from "lucide-react";
import { AxLogo } from "./AxLogo";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";
import { REPO_URL } from "../data/releases";

const FAQS = [
  {
    qEn: "Is Alexel Studio free and open source?",
    qId: "Apakah Alexel Studio gratis dan open source?",
    aEn: "Yes. Alexel Studio is 100% MIT licensed with no paywalled core features, no account requirements, and zero telemetry.",
    aId: "Ya. Alexel Studio berlisensi 100% MIT tanpa fitur inti berbayar, tanpa wajib akun, dan nol telemetri.",
  },
  {
    qEn: "Do I have to use AI features?",
    qId: "Apakah saya harus memakai fitur AI?",
    aEn: "No. AI stays completely optional unless you connect an active agent (Antigravity, Claude Code, Codex, ACP) or a local Ollama endpoint.",
    aId: "Tidak. AI sepenuhnya opsional kecuali Anda menyambungkan agen aktif (Antigravity, Claude Code, Codex, ACP) atau Ollama lokal.",
  },
  {
    qEn: "How are database passwords and API keys stored?",
    qId: "Bagaimana password database dan API key disimpan?",
    aEn: "Credentials are encrypted via your operating system Keychain / Credential Manager (Electron safeStorage) and isolated per extension.",
    aId: "Kredensial dienkripsi memakai Keychain / Credential Manager sistem operasi (Electron safeStorage) dan diisolasi per ekstensi.",
  },
  {
    qEn: "Can I install VS Code extensions offline?",
    qId: "Bisakah memasang ekstensi VS Code secara offline?",
    aEn: "Yes. You can install from Open VSX or load local .vsix packages directly into the capability-sandboxed Extension Host.",
    aId: "Ya. Anda dapat memasang dari Open VSX atau memuat berkas .vsix lokal langsung ke Extension Host ter-sandbox.",
  },
  {
    qEn: "Why do macOS Gatekeeper or Windows SmartScreen warn on first launch?",
    qId: "Mengapa macOS Gatekeeper atau Windows SmartScreen memberi peringatan saat pertama dibuka?",
    aEn: "Community builds are currently unsigned while official Apple Developer and Windows EV certificates are pending funding. Published SHA-256 digests and setup steps are provided on the Download page.",
    aId: "Build komunitas saat ini belum ditandatangani sertifikat Apple Developer dan Windows EV. Digest SHA-256 resmi dan langkah verifikasi tersedia di halaman Unduh.",
  },
] as const;

export function TrustAndFounder() {
  const { lang, t, platform } = useApp();
  const { navigate } = useRouter();

  return (
    <>
      {/* Privacy (Machined obsidian cards) */}
      <section className="sec">
        <div className="sec-beam" aria-hidden="true" />
        <div className="wrap">
          <div className="reveal">
            <div className="label">{t("priv.label")}</div>
            <div className="row-between mb-md">
              <h2 className="h2">{t("priv.title")}</h2>
              <a
                className="text-link"
                href={`${REPO_URL}/blob/main/SECURITY.md`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("priv.link")}
              </a>
            </div>
          </div>

          <div className="grid-4">
            <div className="flat-card reveal" data-delay="0">
              <div className="priv-icon-box" aria-hidden="true">
                <UserX className="flat-card-icon" strokeWidth={1.6} />
              </div>
              <div className="flat-card-title">{t("priv.c1.t")}</div>
              <p className="small-copy">{t("priv.c1.d")}</p>
            </div>
            <div className="flat-card reveal" data-delay="1">
              <div className="priv-icon-box" aria-hidden="true">
                <EyeOff className="flat-card-icon" strokeWidth={1.6} />
              </div>
              <div className="flat-card-title">{t("priv.c2.t")}</div>
              <p className="small-copy">{t("priv.c2.d")}</p>
            </div>
            <div className="flat-card reveal" data-delay="2">
              <div className="priv-icon-box" aria-hidden="true">
                <WifiOff className="flat-card-icon" strokeWidth={1.6} />
              </div>
              <div className="flat-card-title">{t("priv.c3.t")}</div>
              <p className="small-copy">{t("priv.c3.d")}</p>
            </div>
            <div className="flat-card reveal" data-delay="3">
              <div className="priv-icon-box" aria-hidden="true">
                <FileCode className="flat-card-icon" strokeWidth={1.6} />
              </div>
              <div className="flat-card-title">{t("priv.c4.t")}</div>
              <p className="small-copy">{t("priv.c4.d")}</p>
            </div>
          </div>

          {/* Honest Status */}
          <div className="grid-2 mt-md">
            <div className="flat-card reveal" data-delay="0">
              <div className="flat-card-title">{t("status.now")}</div>
              <ul className="clean-list">
                <li>
                  <span className="mark-ok">✓</span>
                  <span>
                    {lang === "en"
                      ? "Beyond-Monaco CM6 editor: AST sticky scroll, virtual minimap, Peek Definition, Linked Editing & multi-cursor."
                      : "Editor CM6 Beyond-Monaco: AST sticky scroll, minimap virtual, Peek Definition, Linked Editing & multi-cursor."}
                  </span>
                </li>
                <li>
                  <span className="mark-ok">✓</span>
                  <span>
                    {lang === "en"
                      ? "Database (PG/MySQL/SQLite/Redis/Mongo), HTTP Client, Docker, Jupyter, Browser Tab & Remote v4."
                      : "Database (PG/MySQL/SQLite/Redis/Mongo), HTTP Client, Docker, Jupyter, Browser Tab & Remote v4."}
                  </span>
                </li>
                <li>
                  <span className="mark-ok">✓</span>
                  <span>
                    {lang === "en"
                      ? "Open VSX + direct .vsix installer in capability-sandboxed ExtHost + built-in loopback MCP."
                      : "Open VSX + installer .vsix di ExtHost ber-sandbox kapabilitas + server MCP lokal bawaan."}
                  </span>
                </li>
              </ul>
            </div>

            <div className="flat-card reveal" data-delay="1">
              <div className="flat-card-title">{t("status.wip")}</div>
              <ul className="clean-list">
                <li>
                  <span className="mark-wip">→</span>
                  <span>
                    {lang === "en"
                      ? "Proprietary Microsoft Marketplace extensions (e.g. Pylance) cannot be legally bundled; Open VSX and .vsix cover the open ecosystem."
                      : "Ekstensi eksklusif Microsoft Marketplace (seperti Pylance) tidak dapat dibundel; Open VSX dan .vsix mencakup ekosistem terbuka."}
                  </span>
                </li>
                <li>
                  <span className="mark-wip">→</span>
                  <span>
                    {lang === "en"
                      ? "macOS notarization and Windows EV certificates are pending funding; SHA-256 verification steps are published on /download."
                      : "Notarization macOS dan sertifikat EV Windows masih menunggu pendanaan; langkah verifikasi SHA-256 tersedia di /download."}
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* About the Author */}
      <section className="sec-minor">
        <div className="wrap">
          <div className="founder-wrap reveal">
            <div className="founder-mark-box">
              <AxLogo className="founder-mark-svg" />
              <span className="xs-copy">Gresik, ID</span>
            </div>
            <div>
              <div className="label">{t("founder.label")}</div>
              <h3 className="h3">Ahmad Zulfikri Alexander Disyin</h3>
              <p className="xs-copy mt-xs">{t("founder.role")}</p>
              <p className="body-copy mt-sm">{t("founder.bio")}</p>
              <div className="row-wrap mt-md">
                <a
                  className="text-link"
                  href="https://nozel.my.id"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("founder.site")}
                </a>
                <a
                  className="text-link"
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("founder.gh")}
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="sec-minor">
        <div className="wrap faq-grid reveal">
          <div>
            <h2 className="h2">{t("faq.title")}</h2>
          </div>
          <div className="faq-list">
            {FAQS.map((item, idx) => (
              <details className="faq-item" key={item.qEn} open={idx === 0}>
                <summary>{lang === "en" ? item.qEn : item.qId}</summary>
                <p>{lang === "en" ? item.aEn : item.aId}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Closing Conversion Band */}
      <section className="sec-minor">
        <div className="sec-beam" aria-hidden="true" />
        <div className="wrap">
          <div className="closing-cta reveal">
            <div className="closing-cta-halo" aria-hidden="true" />
            <div className="closing-cta-mark" aria-hidden="true">
              <AxLogo className="closing-cta-svg" />
            </div>
            <div className="label">{t("cta.label")}</div>
            <h2 className="h2">{t("cta.title")}</h2>
            <p className="body-copy closing-cta-sub">{t("cta.sub")}</p>
            <div className="hero-intro-actions mt-md">
              <button type="button" className="btn-blue lg" onClick={() => navigate("/download")}>
                <Download size={15} aria-hidden="true" />
                <span>
                  {t("hero.downloadFor")} {platform.osName}
                </span>
              </button>
              <button type="button" className="btn-glass lg" onClick={() => navigate("/help")}>
                <span>{t("cta.helpBtn")}</span>
              </button>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
