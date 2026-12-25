import { useEffect, useState } from "react";
import {
  downloadUrlFor,
  PLATFORM_GROUPS,
  RELEASE_DATE_EN,
  RELEASE_DATE_ID,
  RELEASE_VERSION,
  RELEASES_URL,
  type PlatformId,
} from "../data/releases";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";

export function DownloadPage() {
  const { lang, t, platform, copyText } = useApp();
  const { navigate } = useRouter();
  const [guideTab, setGuideTab] = useState<PlatformId>(platform.os);

  useEffect(() => {
    setGuideTab(platform.os);
  }, [platform.os]);

  const releaseDate = lang === "en" ? RELEASE_DATE_EN : RELEASE_DATE_ID;

  return (
    <main className="page-shell">
      <section className="sub-page">
        <div className="wrap">
          <div className="label">
            {t("dl.label")} · {RELEASE_VERSION} · {releaseDate}
          </div>
          <h1 className="h2">{t("dl.title")}</h1>
          <p className="body-copy mt-sm">{t("dl.sub")}</p>

          {/* Prominent Latest Recommendation Strip */}
          <div className="dl-rec-strip">
            <div>
              <div className="xs-copy mb-sm">
                {t("dl.detected")} · {RELEASE_VERSION}
              </div>
              <div className="h3 h3-sm">
                {platform.osName} · {platform.asset.label}
              </div>
              <div className="dl-filename mt-xs">
                {platform.asset.filename} · {platform.asset.sizeLabel}
              </div>
            </div>

            <div className="row-wrap">
              <a className="btn-blue lg" href={downloadUrlFor(platform.asset)}>
                {t("dl.btn")} ({platform.asset.arch})
              </a>
              <button
                type="button"
                className="btn-subtle lg"
                onClick={() => copyText(platform.asset.sha256, "SHA-256 copied")}
              >
                {t("dl.copySha")}
              </button>
            </div>
          </div>

          {/* Compact OS Cards with Collapsible SHA-256 Disclosures */}
          <div className="dl-grid">
            {PLATFORM_GROUPS.map((group) => {
              const isCurrent = group.id === platform.os;
              return (
                <div className={isCurrent ? "dl-card current" : "dl-card"} key={group.id}>
                  <div className="row-between">
                    <h2 className="h3 h3-sm">{group.name}</h2>
                    {isCurrent && <span className="ver-tag blue">{t("dl.yourOs")}</span>}
                  </div>
                  <p className="xs-copy">
                    {lang === "en" ? group.requirementEn : group.requirementId}
                  </p>

                  {group.assets.map((asset) => (
                    <div className="dl-item" key={asset.id}>
                      <div className="dl-item-head">
                        <div className="dl-item-info">
                          <div className="cap-title">{asset.label}</div>
                          <div className="xs-copy">{asset.sizeLabel}</div>
                        </div>
                        <a className="btn-subtle sm" href={downloadUrlFor(asset)}>
                          {t("dl.btn")}
                        </a>
                      </div>

                      <details className="sha-disclosure">
                        <summary>{t("dl.verifySha")}</summary>
                        <div className="sha-body">
                          <div className="dl-filename" title={asset.filename}>
                            {asset.filename}
                          </div>
                          <div className="sha-hash mono">{asset.sha256}</div>
                          <div className="row-wrap-tight mt-xs">
                            <button
                              type="button"
                              className="copy-inline"
                              onClick={() =>
                                copyText(asset.sha256, `SHA-256 copied (${asset.arch})`)
                              }
                            >
                              {t("dl.copySha")}
                            </button>
                            <button
                              type="button"
                              className="copy-inline"
                              onClick={() => copyText(asset.verifyCmd, "Verify command copied")}
                            >
                              Copy command
                            </button>
                          </div>
                        </div>
                      </details>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>

          <div className="flat-card mt-lg">
            <div className="row-between mb-sm">
              <div className="flat-card-title">{t("dl.guideTitle")}</div>
              <button type="button" className="text-link" onClick={() => navigate("/docs")}>
                {t("nav.docs")}
              </button>
            </div>

            <div className="shot-nav" role="tablist" aria-label="OS verification guides">
              <button
                type="button"
                role="tab"
                aria-selected={guideTab === "mac"}
                className={guideTab === "mac" ? "shot-tab on" : "shot-tab"}
                onClick={() => setGuideTab("mac")}
              >
                macOS Gatekeeper
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={guideTab === "win"}
                className={guideTab === "win" ? "shot-tab on" : "shot-tab"}
                onClick={() => setGuideTab("win")}
              >
                Windows SmartScreen
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={guideTab === "linux"}
                className={guideTab === "linux" ? "shot-tab on" : "shot-tab"}
                onClick={() => setGuideTab("linux")}
              >
                Linux APT / AppImage
              </button>
            </div>

            {guideTab === "mac" && (
              <div className="col-gap-sm">
                <p className="small-copy">
                  {lang === "en"
                    ? "Community macOS builds are currently unsigned. After moving Alexel Studio to Applications, clear the quarantine attribute once:"
                    : "Build komunitas macOS saat ini belum ditandatangani Apple Developer. Setelah memindahkan Alexel Studio ke Applications, jalankan perintah ini sekali:"}
                </p>
                <div className="code-cmd">
                  <code>xattr -cr &quot;/Applications/Alexel Studio.app&quot;</code>
                  <button
                    type="button"
                    className="copy-inline"
                    onClick={() =>
                      copyText('xattr -cr "/Applications/Alexel Studio.app"', "Command copied")
                    }
                  >
                    Copy
                  </button>
                </div>
                <div className="code-cmd">
                  <code>{PLATFORM_GROUPS[0].assets[0].verifyCmd}</code>
                  <button
                    type="button"
                    className="copy-inline"
                    onClick={() => copyText(PLATFORM_GROUPS[0].assets[0].verifyCmd, "shasum copied")}
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            {guideTab === "win" && (
              <div className="col-gap-sm">
                <p className="small-copy">
                  {lang === "en"
                    ? "Verify the installer digest in PowerShell, then choose More info → Run anyway on SmartScreen:"
                    : "Verifikasi digest installer di PowerShell, lalu pilih More info → Run anyway pada SmartScreen:"}
                </p>
                <div className="code-cmd">
                  <code>{PLATFORM_GROUPS[1].assets[0].verifyCmd}</code>
                  <button
                    type="button"
                    className="copy-inline"
                    onClick={() =>
                      copyText(PLATFORM_GROUPS[1].assets[0].verifyCmd, "PowerShell command copied")
                    }
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            {guideTab === "linux" && (
              <div className="col-gap-sm">
                <p className="small-copy">
                  {lang === "en"
                    ? "Install on Debian/Ubuntu with automatic dependency resolution, or verify via sha256sum:"
                    : "Pasang di Debian/Ubuntu dengan resolusi dependensi otomatis, atau verifikasi lewat sha256sum:"}
                </p>
                <div className="code-cmd">
                  <code>sudo apt install ./Alexel-Studio-linux-amd64.deb</code>
                  <button
                    type="button"
                    className="copy-inline"
                    onClick={() =>
                      copyText("sudo apt install ./Alexel-Studio-linux-amd64.deb", "apt command copied")
                    }
                  >
                    Copy
                  </button>
                </div>
                <div className="code-cmd">
                  <code>{PLATFORM_GROUPS[2].assets[0].verifyCmd}</code>
                  <button
                    type="button"
                    className="copy-inline"
                    onClick={() => copyText(PLATFORM_GROUPS[2].assets[0].verifyCmd, "sha256sum copied")}
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            <div className="row-between mt-md">
              <span className="xs-copy">
                {RELEASE_VERSION} · In-app updater verifies SHA-512 feeds (latest*.yml)
              </span>
              <a
                className="text-link"
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("dl.allReleases")}
              </a>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
