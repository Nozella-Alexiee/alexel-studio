import { useEffect, useMemo, useState } from "react";
import { DOC_GROUPS, DOCS_ARTICLES } from "../data/docs";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";

export function DocsPage() {
  const { lang, t, copyText } = useApp();
  const { hash, navigate } = useRouter();
  const [activeId, setActiveId] = useState<string>(() => {
    const h = (hash || (typeof window !== "undefined" ? window.location.hash : "")).replace(/^#/, "");
    if (h && DOCS_ARTICLES.some((d) => d.id === h)) return h;
    return DOCS_ARTICLES[0].id;
  });
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const h = hash.replace(/^#/, "");
    if (h && DOCS_ARTICLES.some((d) => d.id === h)) {
      setActiveId(h);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [hash]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return DOCS_ARTICLES;
    return DOCS_ARTICLES.filter((doc) => {
      const hay = `${doc.titleEn} ${doc.titleId} ${doc.summaryEn} ${doc.summaryId} ${doc.sections
        .map((s) => `${s.titleEn} ${s.titleId} ${s.bodyEn} ${s.bodyId}`)
        .join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [filter]);

  const currentIndex = DOCS_ARTICLES.findIndex((d) => d.id === activeId);
  const current = DOCS_ARTICLES[currentIndex >= 0 ? currentIndex : 0];
  const prevDoc = currentIndex > 0 ? DOCS_ARTICLES[currentIndex - 1] : null;
  const nextDoc =
    currentIndex >= 0 && currentIndex < DOCS_ARTICLES.length - 1
      ? DOCS_ARTICLES[currentIndex + 1]
      : null;

  const selectDoc = (id: string) => {
    setActiveId(id);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  };

  return (
    <main className="page-shell">
      <section className="sub-page">
        <div className="wrap">
          <div className="docs-layout">
            {/* Left Sticky Navigation Sidebar */}
            <aside className="docs-side" aria-label="Documentation topics">
              <input
                type="search"
                className="docs-filter"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("docs.filter")}
                aria-label={t("docs.filter")}
              />

              <nav className="docs-nav-groups">
                {DOC_GROUPS.map((group) => {
                  const items = filtered.filter((d) => d.group === group.id);
                  if (items.length === 0) return null;
                  return (
                    <div className="docs-group" key={group.id}>
                      <div className="docs-group-label">
                        {lang === "en" ? group.labelEn : group.labelId}
                      </div>
                      {items.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          className={doc.id === current.id ? "docs-nav-link on" : "docs-nav-link"}
                          onClick={() => selectDoc(doc.id)}
                        >
                          {lang === "en" ? doc.titleEn : doc.titleId}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </nav>
            </aside>

            {/* Center Article */}
            <article className="docs-article">
              <div className="label">{t("docs.label")}</div>
              <h1 className="h2">{lang === "en" ? current.titleEn : current.titleId}</h1>
              <p className="body-copy mt-sm">
                {lang === "en" ? current.summaryEn : current.summaryId}
              </p>

              <div className="docs-sections">
                {current.sections.map((sec) => (
                  <section className="docs-sec" id={`doc-${sec.id}`} key={sec.id}>
                    <h2 className="h3 h3-sm">
                      {lang === "en" ? sec.titleEn : sec.titleId}
                    </h2>
                    <p className="small-copy mt-xs">
                      {lang === "en" ? sec.bodyEn : sec.bodyId}
                    </p>

                    {sec.code && (
                      <div className="code-cmd mt-sm">
                        <pre className="doc-pre">{sec.code}</pre>
                        <button
                          type="button"
                          className="copy-inline"
                          onClick={() => copyText(sec.code!, "Snippet copied")}
                        >
                          Copy
                        </button>
                      </div>
                    )}

                    {(sec.noteEn || sec.noteId) && (
                      <div className="doc-note mt-sm">
                        {lang === "en" ? sec.noteEn : sec.noteId}
                      </div>
                    )}
                  </section>
                ))}
              </div>

              <div className="doc-pager">
                {prevDoc ? (
                  <button
                    type="button"
                    className="doc-pager-btn"
                    onClick={() => selectDoc(prevDoc.id)}
                  >
                    <span className="xs-copy">← {t("docs.prev")}</span>
                    <span className="cap-title">
                      {lang === "en" ? prevDoc.titleEn : prevDoc.titleId}
                    </span>
                  </button>
                ) : (
                  <div />
                )}

                {nextDoc ? (
                  <button
                    type="button"
                    className="doc-pager-btn next"
                    onClick={() => selectDoc(nextDoc.id)}
                  >
                    <span className="xs-copy">{t("docs.next")} →</span>
                    <span className="cap-title">
                      {lang === "en" ? nextDoc.titleEn : nextDoc.titleId}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="doc-pager-btn next"
                    onClick={() => navigate("/download")}
                  >
                    <span className="xs-copy">{t("docs.next")} →</span>
                    <span className="cap-title">{t("nav.download")} v5.5.1</span>
                  </button>
                )}
              </div>
            </article>

            {/* Right Sticky Anchor TOC */}
            <aside className="docs-toc" aria-label={t("docs.onPage")}>
              <div className="docs-group-label">{t("docs.onPage")}</div>
              <div className="col-gap-sm mt-xs">
                {current.sections.map((sec) => (
                  <a className="docs-toc-link" key={sec.id} href={`#doc-${sec.id}`}>
                    {lang === "en" ? sec.titleEn : sec.titleId}
                  </a>
                ))}
              </div>
            </aside>
          </div>
        </div>
      </section>
    </main>
  );
}
