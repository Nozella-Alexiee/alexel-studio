import { useState } from "react";
import { CHANGELOG_RELEASES, type ReleaseTag } from "../data/changelog";
import { RELEASES_URL } from "../data/releases";
import { useApp } from "../lib/appContext";

const FILTERS: ReadonlyArray<{ id: "all" | ReleaseTag; label: string }> = [
  { id: "all", label: "All releases" },
  { id: "editor", label: "CodeMirror 6" },
  { id: "security", label: "Security" },
  { id: "ai", label: "AI & MCP" },
  { id: "remote", label: "Remote & Live Share" },
];

export function ChangelogPage() {
  const { lang, t } = useApp();
  const [filter, setFilter] = useState<"all" | ReleaseTag>("all");

  const releases = CHANGELOG_RELEASES.filter(
    (rel) => filter === "all" || rel.tags.includes(filter)
  );

  return (
    <main className="page-shell">
      <section className="sub-page">
        <div className="wrap">
          <div className="label">{t("cl.label")}</div>
          <div className="row-between">
            <div>
              <h1 className="h2">{t("cl.title")}</h1>
              <p className="body-copy mt-sm">{t("cl.sub")}</p>
            </div>
            <a
              className="text-link"
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("dl.allReleases")}
            </a>
          </div>

          <div className="shot-nav mt-lg" role="tablist" aria-label="Filter changelog releases">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={filter === f.id}
                className={filter === f.id ? "shot-tab on" : "shot-tab"}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="mt-sm">
            {releases.map((rel) => (
              <article className="release-row" key={rel.version}>
                <div>
                  <div className="row-wrap">
                    <span className="cap-title">{rel.version}</span>
                    {rel.latest && <span className="ver-tag blue">Latest</span>}
                  </div>
                  <div className="xs-copy mt-xs">
                    {lang === "en" ? rel.dateEn : rel.dateId}
                  </div>
                </div>

                <div>
                  <h2 className="h3 h3-sm mb-sm">
                    {lang === "en" ? rel.titleEn : rel.titleId}
                  </h2>
                  <ul className="clean-list flush">
                    {(lang === "en" ? rel.itemsEn : rel.itemsId).map((item) => (
                      <li key={item}>
                        <span className="mark-wip">›</span>
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
