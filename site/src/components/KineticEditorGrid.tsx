import { useState, type MouseEvent } from "react";
import { useApp } from "../lib/appContext";

export interface KineticFeature {
  readonly id:
    | "sticky"
    | "tags"
    | "peek"
    | "debug"
    | "db"
    | "http"
    | "mcp"
    | "remote"
    | "lock";
  readonly titleEn: string;
  readonly titleId: string;
  readonly descEn: string;
  readonly descId: string;
}

export const KINETIC_FEATURES: readonly KineticFeature[] = [
  {
    id: "sticky",
    titleEn: "AST sticky scroll",
    titleId: "AST sticky scroll",
    descEn: "Enclosing functions and classes stay pinned smoothly as you read deep files.",
    descId: "Fungsi dan class induk tetap menempel halus saat membaca berkas panjang.",
  },
  {
    id: "tags",
    titleEn: "Linked JSX tags",
    titleId: "Tag JSX tertaut",
    descEn: "Rename opening and closing HTML, JSX, XML, or Vue tags atomically together.",
    descId: "Ubah nama tag buka dan tutup HTML, JSX, XML, atau Vue secara serentak.",
  },
  {
    id: "peek",
    titleEn: "Multi-location peek",
    titleId: "Peek multi-lokasi",
    descEn: "Inspect and edit definitions inline across files with Alt+F12 without jumping tabs.",
    descId: "Lihat dan edit definisi lintas berkas inline lewat Alt+F12 tanpa pindah tab.",
  },
  {
    id: "debug",
    titleEn: "DAP debugger",
    titleId: "Debugger DAP",
    descEn: "Set breakpoints, step through execution frames, and watch live expressions.",
    descId: "Pasang breakpoint, telusuri frame eksekusi, dan pantau ekspresi langsung.",
  },
  {
    id: "db",
    titleEn: "Native database client",
    titleId: "Klien database native",
    descEn: "Query PostgreSQL, MySQL, SQLite, Redis, and MongoDB with Keychain secrets.",
    descId: "Query PostgreSQL, MySQL, SQLite, Redis, dan MongoDB memakai OS Keychain.",
  },
  {
    id: "http",
    titleEn: "Built-in HTTP client",
    titleId: "Klien HTTP bawaan",
    descEn: "Send .http requests with environment variables, cURL export, and fast JSON diffs.",
    descId: "Kirim request .http dengan variabel environment, ekspor cURL, dan diff JSON cepat.",
  },
  {
    id: "mcp",
    titleEn: "MCP tool bridge",
    titleId: "Jembatan tool MCP",
    descEn: "Snap stdio or Streamable HTTP servers into Antigravity, Claude Code, and Codex.",
    descId: "Sambungkan server MCP stdio atau Streamable HTTP ke Antigravity, Claude, dan Codex.",
  },
  {
    id: "remote",
    titleEn: "Remote v4 tunnel",
    titleId: "Terowongan Remote v4",
    descEn: "Multiplexed SSH, WSL2, and Docker daemons with port forwarding and file watching.",
    descId: "Daemon multiplexed SSH, WSL2, dan Docker lengkap dengan port forwarding.",
  },
  {
    id: "lock",
    titleEn: "Keychain & sandbox",
    titleId: "Keychain & sandbox",
    descEn: "OS safeStorage encryption, capability-sandboxed ExtHost, and zero telemetry.",
    descId: "Enkripsi OS safeStorage, ExtHost ber-sandbox kapabilitas, dan nol telemetri.",
  },
];

function KineticGlyph({ id }: { id: KineticFeature["id"] }) {
  switch (id) {
    case "sticky":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect className="kg-sticky-head" x="5" y="6" width="22" height="7" rx="2" />
          <line className="kg-sticky-l1" x1="7" y1="18" x2="21" y2="18" />
          <line className="kg-sticky-l2" x1="7" y1="22.5" x2="25" y2="22.5" />
          <line className="kg-sticky-l3" x1="7" y1="27" x2="17" y2="27" opacity="0.6" />
        </svg>
      );
    case "tags":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path className="kg-tag-l" d="M11 9.5 4.5 16 11 22.5" />
          <path className="kg-tag-r" d="M21 9.5 27.5 16 21 22.5" />
          <line className="kg-tag-s" x1="18.2" y1="8.5" x2="13.8" y2="23.5" />
        </svg>
      );
    case "peek":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4.5" y="5.5" width="23" height="17" rx="2.5" opacity="0.55" />
          <line x1="8.5" y1="10.5" x2="16.5" y2="10.5" opacity="0.55" />
          <rect className="kg-peek-pop" x="8.5" y="13.5" width="19" height="12.5" rx="2.5" />
          <line className="kg-peek-line" x1="12" y1="18.5" x2="22" y2="18.5" />
          <line className="kg-peek-line" x1="12" y1="22" x2="18.5" y2="22" opacity="0.65" />
        </svg>
      );
    case "debug":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle className="kg-dbg-dot" cx="8.5" cy="11.5" r="2.6" />
          <line x1="14.5" y1="11.5" x2="26" y2="11.5" />
          <line x1="14.5" y1="17.5" x2="24" y2="17.5" opacity="0.7" />
          <line x1="14.5" y1="23.5" x2="20" y2="23.5" opacity="0.45" />
          <path className="kg-dbg-arrow" d="M6.5 17.5h4.2l-1.5-1.5m1.5 1.5-1.5 1.5" />
        </svg>
      );
    case "db":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <g className="kg-db-top">
            <ellipse cx="16" cy="9" rx="9.5" ry="3.6" />
          </g>
          <path className="kg-db-mid" d="M6.5 16c0 2 4.3 3.6 9.5 3.6s9.5-1.6 9.5-3.6" />
          <path className="kg-db-bot" d="M6.5 9v14c0 2 4.3 3.6 9.5 3.6s9.5-1.6 9.5-3.6V9" />
          <circle className="kg-db-pulse" cx="16" cy="16" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "http":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <g className="kg-http-out">
            <line x1="6" y1="12" x2="24.5" y2="12" />
            <polyline points="20,8 25,12 20,16" />
          </g>
          <g className="kg-http-in">
            <line x1="26" y1="20.5" x2="7.5" y2="20.5" />
            <polyline points="12,16.5 7,20.5 12,24.5" />
          </g>
        </svg>
      );
    case "mcp":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <g className="kg-mcp-l">
            <rect x="4" y="11" width="7.5" height="10" rx="2" />
            <line x1="11.5" y1="13.8" x2="14.5" y2="13.8" />
            <line x1="11.5" y1="18.2" x2="14.5" y2="18.2" />
          </g>
          <g className="kg-mcp-r">
            <rect x="20.5" y="11" width="7.5" height="10" rx="2" />
            <line x1="17.5" y1="16" x2="20.5" y2="16" />
          </g>
          <circle className="kg-mcp-spark" cx="16" cy="16" r="2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "remote":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="8" width="12.5" height="9.5" rx="1.8" />
          <line x1="7.5" y1="21" x2="13" y2="21" />
          <rect x="21" y="9" width="7" height="14" rx="1.8" />
          <line x1="23" y1="13" x2="26" y2="13" opacity="0.7" />
          <line x1="23" y1="16.5" x2="26" y2="16.5" opacity="0.7" />
          <circle className="kg-rem-pkt" cx="16.5" cy="13" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "lock":
      return (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path className="kg-lock-shackle" d="M11 14v-3.5a5 5 0 0 1 10 0V14" />
          <rect x="7.5" y="14" width="17" height="12.5" rx="2.8" />
          <circle className="kg-lock-key" cx="16" cy="20" r="1.8" />
        </svg>
      );
  }
}

/**
 * Katydex-inspired 3x3 Monochrome Kinetic Icon Grid.
 * Every icon rests cleanly monochrome (#EDEDED inside #08090C wells) and springs to life
 * automatically on scroll into view, on hover/focus, and replays smoothly on click/tap.
 */
export function KineticEditorGrid() {
  const { lang, t } = useApp();
  const [ticks, setTicks] = useState<Record<string, number>>({});

  const replayCard = (id: string) => {
    setTicks((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
  };

  const trackSheen = (e: MouseEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--kx", `${(e.clientX - r.left).toFixed(0)}px`);
    el.style.setProperty("--ky", `${(e.clientY - r.top).toFixed(0)}px`);
  };

  return (
    <section className="sec" id="more">
      <div className="sec-beam" aria-hidden="true" />
      <div className="wrap">
        <div className="row-between mb-lg reveal">
          <div>
            <div className="label">{t("more.label")}</div>
            <h2 className="h2">{t("more.title")}</h2>
          </div>
          <p className="body-copy tour-intro-copy">{t("more.sub")}</p>
        </div>

        <div className="kg-grid">
          {KINETIC_FEATURES.map((item, idx) => {
            const delay = String(idx % 3) as "0" | "1" | "2";
            const tick = ticks[item.id] ?? 0;
            return (
              <button
                key={item.id}
                type="button"
                className="kg-card reveal"
                data-delay={delay}
                onMouseEnter={() => replayCard(item.id)}
                onMouseMove={trackSheen}
                onClick={() => replayCard(item.id)}
                aria-label={lang === "en" ? item.titleEn : item.titleId}
              >
                <div className="kg-stage" aria-hidden="true">
                  <div className="kg-well" key={tick}>
                    <div className={tick > 0 ? "kg-glyph play" : "kg-glyph"} data-icon={item.id}>
                      <KineticGlyph id={item.id} />
                    </div>
                  </div>
                </div>
                <div className="kg-meta">
                  <h3 className="kg-title">{lang === "en" ? item.titleEn : item.titleId}</h3>
                  <p className="small-copy">{lang === "en" ? item.descEn : item.descId}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
