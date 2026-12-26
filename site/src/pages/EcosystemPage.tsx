import { useEffect, useMemo, useState } from "react";
import { ECOSYSTEM_ITEMS, type EcoCategory, type EcosystemItem } from "../data/ecosystem";
import { useApp } from "../lib/appContext";

const CATEGORIES: ReadonlyArray<{ id: "all" | EcoCategory; labelEn: string; labelId: string }> = [
  { id: "all", labelEn: "All", labelId: "Semua" },
  { id: "ext", labelEn: "Open VSX / .vsix", labelId: "Open VSX / .vsix" },
  { id: "mcp", labelEn: "MCP Hub", labelId: "MCP Hub" },
  { id: "bridge", labelEn: "Bridges & Remote", labelId: "Jembatan & Remote" },
  { id: "design", labelEn: "Shells", labelId: "Shell" },
];

export function EcosystemPage() {
  const { lang, t, copyText } = useApp();
  const [cat, setCat] = useState<"all" | EcoCategory>("all");
  const [query, setQuery] = useState("");
  const [activeItem, setActiveItem] = useState<EcosystemItem | null>(null);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ECOSYSTEM_ITEMS.filter((item) => {
      if (cat !== "all" && item.category !== cat) return false;
      if (!q) return true;
      const hay = `${item.name} ${item.badge} ${item.descEn} ${item.descId} ${item.uri}`.toLowerCase();
      return hay.includes(q);
    });
  }, [cat, query]);

  useEffect(() => {
    if (!activeItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setActiveItem(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeItem]);

  return (
    <main className="view">
      <div className="sub-hero">
        <div className="container">
          <span className="eyebrow">{t("eco.eyebrow")}</span>
          <h1>{t("eco.title")}</h1>
          <p className="lead">{t("eco.sub")}</p>
        </div>
      </div>

      <div className="sub-body">
        <div className="container">
          <div className="sub-toolbar">
            <div className="seg" role="tablist" aria-label="Filter ecosystem category">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={cat === c.id}
                  className={cat === c.id ? "on" : undefined}
                  onClick={() => setCat(c.id)}
                >
                  {lang === "en" ? c.labelEn : c.labelId}
                </button>
              ))}
            </div>

            <input
              type="search"
              className="help-in"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("eco.searchPlaceholder")}
              aria-label={t("eco.searchPlaceholder")}
            />
          </div>

          {items.length === 0 ? (
            <p className="lead">{t("eco.empty")}</p>
          ) : (
            <div className="eco-grid">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="eco-card"
                  onClick={() => setActiveItem(item)}
                >
                  <small>{item.badge}</small>
                  <b>{item.name}</b>
                  <p>{lang === "en" ? item.descEn : item.descId}</p>
                  <span className="eco-uri">{item.uri}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {activeItem && (
        <div
          className="ov mid"
          role="dialog"
          aria-modal="true"
          aria-label={activeItem.name}
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveItem(null);
          }}
        >
          <div className="detail-modal">
            <div className="detail-top">
              <span className="eyebrow">{activeItem.badge}</span>
              <button type="button" className="btn-ghost sm" onClick={() => setActiveItem(null)}>
                ESC
              </button>
            </div>
            <h2>{activeItem.name}</h2>
            <p>{lang === "en" ? activeItem.detailsEn : activeItem.detailsId}</p>
            <div className="code-pre">
              {activeItem.uri}
              <button
                type="button"
                className="copy-pill"
                onClick={() => copyText(activeItem.uri, `${activeItem.name} path copied`)}
              >
                {t("eco.copyUri")}
              </button>
            </div>
            {activeItem.cliHint && (
              <div className="code-pre compact">
                {activeItem.cliHint}
                <button
                  type="button"
                  className="copy-pill"
                  onClick={() => copyText(activeItem.cliHint!, "Command copied")}
                >
                  Copy
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
