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
import { handleNavClick, useRouter } from "../lib/router";

export function DownloadPage() {
  const { lang, t, platform, copyText } = useApp();
  const { navigate } = useRouter();
  const [selectedOs, setSelectedOs] = useState<PlatformId>(platform.os);
  const [openShaId, setOpenShaId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedOs(platform.os);
  }, [platform.os]);

  const releaseDate = lang === "en" ? RELEASE_DATE_EN : RELEASE_DATE_ID;
  const group = PLATFORM_GROUPS.find((g) => g.id === selectedOs) ?? PLATFORM_GROUPS[0];
  const rec = platform.asset;

  return (
    <main className="view">
      <div className="sub-hero">
        <div className="container">
          <span className="eyebrow">
            {t("dl.eyebrow")} &middot; {RELEASE_VERSION}
          </span>
          <h1>{t("dl.title")}</h1>
          <p className="lead">
            {t("dl.sub")} Released {releaseDate}.
          </p>
        </div>
      </div>

      <div className="sub-body">
        <div className="container">
          <div className="dl-rec">
            <div>
              <span className="eyebrow muted">{t("dl.rec")}</span>
              <h3>{rec.filename}</h3>
              <p>
                {rec.label} &middot; {rec.sizeLabel}
              </p>
            </div>
            <div className="dl-rec-actions">
              <a
                href={downloadUrlFor(rec)}
                target="_blank"
                rel="noreferrer"
                className="btn-white lg"
              >
                {t("dl.btn")} ({rec.sizeLabel})
              </a>
              {rec.sha256 ? (
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => copyText(rec.sha256, "SHA-256 copied")}
                >
                  {t("dl.copySha")}
                </button>
              ) : (
                <a
                  href={`${RELEASES_URL}/tag/${RELEASE_VERSION}`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-ghost"
                >
                  {RELEASE_VERSION} Release
                </a>
              )}
            </div>
          </div>

          <div className="seg" role="tablist" aria-label="Operating system">
            {PLATFORM_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={selectedOs === g.id}
                className={selectedOs === g.id ? "on" : undefined}
                onClick={() => {
                  setSelectedOs(g.id);
                  setOpenShaId(null);
                }}
              >
                {g.name}
              </button>
            ))}
          </div>

          <div>
            {group.assets.map((asset) => {
              const isOpen = openShaId === asset.id;
              return (
                <div className="dl-card" key={asset.id}>
                  <div className="dl-top">
                    <div>
                      <strong>{asset.label}</strong>
                      <div className="mono dl-file">
                        {asset.filename} &middot; {asset.sizeLabel}
                      </div>
                    </div>
                    <div className="dl-actions">
                      <button
                        type="button"
                        className="btn-ghost sm"
                        onClick={() => setOpenShaId(isOpen ? null : asset.id)}
                      >
                        {t("dl.verifySha")}
                      </button>
                      <a
                        href={downloadUrlFor(asset)}
                        target="_blank"
                        rel="noreferrer"
                        className="btn-white"
                      >
                        {t("dl.btn")}
                      </a>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="sha-panel">
                      <div className="sha-label">SHA-256</div>
                      <div className="sha-val">{asset.sha256 || "Pending CI build — check GitHub Release page for digest"}</div>
                      <div className="sha-label gap">Command</div>
                      <div className="sha-cmd">{asset.verifyCmd}</div>
                      <div className="dl-actions g-btn-gap">
                        {asset.sha256 && (
                          <button
                            type="button"
                            className="btn-ghost sm"
                            onClick={() => copyText(asset.sha256, "SHA-256 copied")}
                          >
                            {t("dl.copySha")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-ghost sm"
                          onClick={() => copyText(asset.verifyCmd, "Command copied")}
                        >
                          Copy command
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="dl-guide-wrap">
            {selectedOs === "mac" && (
              <>
                <span className="eyebrow muted">First launch on macOS</span>
                <p className="dl-guide-copy">
                  Community builds are currently unsigned. Clear quarantine once after moving to
                  Applications:
                </p>
                <div className="code-pre">
                  xattr -cr &quot;/Applications/Alexel Studio.app&quot;
                  <button
                    type="button"
                    className="copy-pill"
                    onClick={() =>
                      copyText('xattr -cr "/Applications/Alexel Studio.app"', "Command copied")
                    }
                  >
                    Copy
                  </button>
                </div>
              </>
            )}
            <div className="dl-note-row">
              <span>
                {RELEASE_VERSION} &middot; {lang === "en" ? group.requirementEn : group.requirementId}
              </span>
              <div className="dl-actions">
                <a
                  href="/docs#quickstart"
                  className="text-link"
                  onClick={(e) => handleNavClick(e, navigate, "/docs", "#quickstart")}
                >
                  Quickstart docs
                </a>
                <a className="text-link" href={RELEASES_URL} target="_blank" rel="noreferrer">
                  {t("dl.allReleases")} ↗
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
