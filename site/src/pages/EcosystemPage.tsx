import { useEffect, useMemo, useState } from "react";
import { ECOSYSTEM_ITEMS, type EcoCategory, type EcosystemItem } from "../data/ecosystem";
import { useApp } from "../lib/appContext";

const CATEGORIES: ReadonlyArray<{ id: "all" | EcoCategory; labelEn: string; labelId: string }> = [
  { id: "all", labelEn: "All", labelId: "Semua" },
  { id: "agent", labelEn: "AI Agents", labelId: "Agen AI" },
  { id: "mcp", labelEn: "MCP Servers", labelId: "Server MCP" },
  { id: "ext", labelEn: "Open VSX / .vsix", labelId: "Open VSX / .vsix" },
  { id: "design", labelEn: "Themes", labelId: "Tema" },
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
    <main className="page-shell">
      <section className="sub-page">
        <div className="wrap">
          <div className="label">{t("eco.label")}</div>
          <h1 className="h2">{t("eco.title")}</h1>
          <p className="body-copy mt-sm">{t("eco.sub")}</p>

          <div className="row-between mt-lg">
            <div className="shot-nav" role="tablist" aria-label="Filter ecosystem category">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={cat === c.id}
                  className={cat === c.id ? "shot-tab on" : "shot-tab"}
                  onClick={() => setCat(c.id)}
                >
                  {lang === "en" ? c.labelEn : c.labelId}
                </button>
              ))}
            </div>

            <input
              type="search"
              className="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("eco.searchPlaceholder")}
              aria-label={t("eco.searchPlaceholder")}
            />
          </div>

          <div className="eco-grid">
            {items.length === 0 ? (
              <p className="small-copy">{t("eco.empty")}</p>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="cap-card"
                  onClick={() => setActiveItem(item)}
                >
                  <span className="xs-copy txt-blue">{item.badge}</span>
                  <div className="cap-title">{item.name}</div>
                  <p className="small-copy">{lang === "en" ? item.descEn : item.descId}</p>
                  <div className="cap-cmd">{item.uri}</div>
                </button>
              ))
            )}
          </div>
        </div>
      </section>

      {activeItem && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={activeItem.name}
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveItem(null);
          }}
        >
          <div className="detail-modal">
            <div className="row-between mb-sm">
              <span className="xs-copy txt-blue">{activeItem.badge}</span>
              <button type="button" className="copy-inline" onClick={() => setActiveItem(null)}>
                ESC
              </button>
            </div>
            <h2 className="h3 h3-sm">{activeItem.name}</h2>
            <p className="small-copy mt-sm">
              {lang === "en" ? activeItem.detailsEn : activeItem.detailsId}
            </p>

            <div className="code-cmd mt-md">
              <code>{activeItem.uri}</code>
              <button
                type="button"
                className="copy-inline"
                onClick={() => copyText(activeItem.uri, `${activeItem.name} URI copied`)}
              >
                {t("eco.copyUri")}
              </button>
            </div>

            {activeItem.cliHint && (
              <div className="code-cmd mt-xs">
                <code>{activeItem.cliHint}</code>
                <button
                  type="button"
                  className="copy-inline"
                  onClick={() => copyText(activeItem.cliHint!, "CLI command copied")}
                >
                  Copy CLI
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
