import { useState } from "react";
import { CHANGELOG_RELEASES, type ReleaseTag } from "../data/changelog";
import { RELEASES_URL } from "../data/releases";
import { useApp } from "../lib/appContext";

const FILTERS: ReadonlyArray<{ id: "all" | ReleaseTag; label: string }> = [
  { id: "all", label: "All" },
  { id: "editor", label: "Editor" },
  { id: "security", label: "Security" },
  { id: "mcp", label: "MCP & Ext" },
  { id: "remote", label: "Remote" },
];

export function ChangelogPage() {
  const { lang, t } = useApp();
  const [filter, setFilter] = useState<"all" | ReleaseTag>("all");

  const releases = CHANGELOG_RELEASES.filter(
    (rel) => filter === "all" || rel.tags.includes(filter)
  );

  return (
    <main className="view">
      <div className="sub-hero">
        <div className="container">
          <span className="eyebrow">{t("cl.eyebrow")}</span>
          <h1>{t("cl.title")}</h1>
          <p className="lead">{t("cl.sub")}</p>
        </div>
      </div>

      <div className="sub-body">
        <div className="container">
          <div className="sub-toolbar">
            <div className="seg" role="tablist" aria-label="Filter changelog releases">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  className={filter === f.id ? "on" : undefined}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <a className="text-link" href={RELEASES_URL} target="_blank" rel="noreferrer">
              {t("dl.allReleases")} &nearr;
            </a>
          </div>

          <div>
            {releases.map((rel) => (
              <article className="chg-item" key={rel.version}>
                <div className="mono chg-meta">
                  <span className="chg-ver">{rel.version}</span>
                  <span>&middot; {lang === "en" ? rel.dateEn : rel.dateId}</span>
                  {rel.latest && <span className="chg-badge">Latest</span>}
                </div>
                <h3>{lang === "en" ? rel.titleEn : rel.titleId}</h3>
                <ul>
                  {(lang === "en" ? rel.itemsEn : rel.itemsId).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
