import { useEffect, useState } from "react";
import { DOC_GROUPS, DOCS_ARTICLES } from "../data/docs";
import { RELEASE_VERSION } from "../data/releases";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";

export function DocsPage() {
  const { lang, t, copyText } = useApp();
  const { hash, navigate } = useRouter();
  const [activeId, setActiveId] = useState<string>(() => {
    const h = (hash || (typeof window !== "undefined" ? window.location.hash : "")).replace(/^#/, "");
    return DOCS_ARTICLES.some((d) => d.id === h) ? h : DOCS_ARTICLES[0].id;
  });

  useEffect(() => {
    const h = hash.replace(/^#/, "");
    if (h && DOCS_ARTICLES.some((d) => d.id === h)) {
      setActiveId(h);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [hash]);

  const currentIndex = DOCS_ARTICLES.findIndex((d) => d.id === activeId);
  const current = DOCS_ARTICLES[currentIndex >= 0 ? currentIndex : 0];
  const prevDoc = currentIndex > 0 ? DOCS_ARTICLES[currentIndex - 1] : null;
  const nextDoc =
    currentIndex >= 0 && currentIndex < DOCS_ARTICLES.length - 1
      ? DOCS_ARTICLES[currentIndex + 1]
      : null;

  const selectDoc = (id: string) => {
    setActiveId(id);
    navigate("/docs", `#${id}`);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  };

  return (
    <main className="view">
      <div className="sub-hero">
        <div className="container">
          <span className="eyebrow">{t("docs.eyebrow")}</span>
          <h1>{t("docs.title")}</h1>
          <p className="lead">{t("docs.sub")}</p>
        </div>
      </div>

      <div className="sub-body">
        <div className="container">
          <div className="docs-grid">
            <aside className="docs-side" aria-label="Documentation topics">
              {DOC_GROUPS.map((group) => {
                const items = DOCS_ARTICLES.filter((d) => d.group === group.id);
                return (
                  <div className="docs-group" key={group.id}>
                    <span className="docs-group-label">
                      {lang === "en" ? group.labelEn : group.labelId}
                    </span>
                    {items.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        className={doc.id === current.id ? "on" : undefined}
                        onClick={() => selectDoc(doc.id)}
                      >
                        {lang === "en" ? doc.titleEn : doc.titleId}
                      </button>
                    ))}
                  </div>
                );
              })}
            </aside>

            <article>
              <h2 className="h2 doc-h2">{lang === "en" ? current.titleEn : current.titleId}</h2>
              <p className="lead">{lang === "en" ? current.summaryEn : current.summaryId}</p>

              {current.sections.map((sec) => (
                <div className="doc-blk" key={sec.id}>
                  <h3>{lang === "en" ? sec.titleEn : sec.titleId}</h3>
                  <p>{lang === "en" ? sec.bodyEn : sec.bodyId}</p>
                  {sec.code && (
                    <div className="code-pre">
                      {sec.code}
                      <button
                        type="button"
                        className="copy-pill"
                        onClick={() => copyText(sec.code!, "Copied to clipboard")}
                      >
                        Copy
                      </button>
                    </div>
                  )}
                  {(sec.noteEn || sec.noteId) && (
                    <div className="doc-note">{lang === "en" ? sec.noteEn : sec.noteId}</div>
                  )}
                </div>
              ))}

              <div className="doc-pager">
                {prevDoc ? (
                  <button
                    type="button"
                    className="doc-pager-btn"
                    onClick={() => selectDoc(prevDoc.id)}
                  >
                    <span>&larr; {t("docs.prev")}</span>
                    <strong>{lang === "en" ? prevDoc.titleEn : prevDoc.titleId}</strong>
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
                    <span>{t("docs.next")} &rarr;</span>
                    <strong>{lang === "en" ? nextDoc.titleEn : nextDoc.titleId}</strong>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="doc-pager-btn next"
                    onClick={() => navigate("/download")}
                  >
                    <span>{t("docs.next")} &rarr;</span>
                    <strong>
                      {t("nav.download")} {RELEASE_VERSION}
                    </strong>
                  </button>
                )}
              </div>
            </article>
          </div>
        </div>
      </div>
    </main>
  );
}
