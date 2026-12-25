import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";
import { downloadUrlFor, RELEASE_VERSION } from "../data/releases";

export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  readonly badge: string;
  readonly keywords: string;
  readonly run: () => void;
}

export function filterCommands(commands: readonly PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...commands];
  return commands.filter(
    (c) =>
      c.label.toLowerCase().includes(q) ||
      c.badge.toLowerCase().includes(q) ||
      c.keywords.toLowerCase().includes(q)
  );
}

export function CommandPalette() {
  const { cmdOpen, setCmdOpen, platform, copyText, toggleLang, lang, t, setWorkbenchTab, showToast } =
    useApp();
  const { navigate } = useRouter();
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "go-home",
        label: lang === "en" ? "Overview" : "Ikhtisar",
        badge: "Page",
        keywords: "home overview start",
        run: () => navigate("/"),
      },
      {
        id: "go-download",
        label:
          lang === "en"
            ? `Download (${RELEASE_VERSION}) & SHA-256 checksums`
            : `Unduh (${RELEASE_VERSION}) & checksum SHA-256`,
        badge: "Page",
        keywords: "download macos windows linux dmg exe deb appimage rpm",
        run: () => navigate("/download"),
      },
      {
        id: "go-ecosystem",
        label:
          lang === "en"
            ? "Ecosystem (Open VSX, MCP, Antigravity & Agents)"
            : "Ekosistem (Open VSX, MCP, Antigravity & Agen)",
        badge: "Page",
        keywords: "ecosystem extensions mcp antigravity claude codex acp ollama",
        run: () => navigate("/ecosystem"),
      },
      {
        id: "go-docs-quickstart",
        label: lang === "en" ? "Docs: Quickstart & Install" : "Dok: Mulai cepat & Instalasi",
        badge: "Docs",
        keywords: "docs documentation guide quickstart install",
        run: () => navigate("/docs", "#quickstart"),
      },
      {
        id: "go-docs-shortcuts",
        label: lang === "en" ? "Docs: Keyboard shortcuts" : "Dok: Pintasan papan ketik",
        badge: "Docs",
        keywords: "docs shortcuts keys cmd ctrl multi-cursor",
        run: () => navigate("/docs", "#shortcuts"),
      },
      {
        id: "go-docs-mcp",
        label: lang === "en" ? "Docs: MCP & active AI agents" : "Dok: MCP & agen AI aktif",
        badge: "Docs",
        keywords: "docs mcp json agents antigravity ollama claude codex",
        run: () => navigate("/docs", "#mcp-agents"),
      },
      {
        id: "go-help",
        label: lang === "en" ? "Help Center: Guides & How-To" : "Bantuan: Panduan & Cara Pakai",
        badge: "Page",
        keywords: "help bantuan guide panduan support faq",
        run: () => navigate("/help"),
      },
      {
        id: "go-bug-report",
        label:
          lang === "en"
            ? "Report a Bug / Issue (nongzel52@gmail.com)"
            : "Lapor Bug / Kendala (nongzel52@gmail.com)",
        badge: "Support",
        keywords: "bug report lapor kendala email support nongzel52",
        run: () => navigate("/help", "#report-bug"),
      },
      {
        id: "go-changelog",
        label: "Changelog (v5.5.1 → v1.2.0)",
        badge: "Page",
        keywords: "changelog updates release notes",
        run: () => navigate("/changelog"),
      },
      {
        id: "dl-direct",
        label: `${t("hero.downloadFor")} ${platform.osName} (${platform.asset.arch}) · ${platform.asset.sizeLabel}`,
        badge: "Direct",
        keywords: "install download binary direct",
        run: () => {
          window.open(downloadUrlFor(platform.asset), "_blank", "noopener,noreferrer");
        },
      },
      {
        id: "copy-sha",
        label: `Copy SHA-256 (${platform.asset.filename})`,
        badge: "Verify",
        keywords: "sha256 hash checksum verify integrity",
        run: () => copyText(platform.asset.sha256, "SHA-256 copied"),
      },
      {
        id: "stage-ai",
        label: "Stage: Antigravity & Multi-Agent AI",
        badge: "Stage",
        keywords: "keycap stage antigravity ai claude codex",
        run: () => {
          setWorkbenchTab("ai");
          navigate("/", "#stage");
        },
      },
      {
        id: "stage-db",
        label: "Stage: Database & SQL Client",
        badge: "Stage",
        keywords: "keycap stage database sql postgres mysql sqlite",
        run: () => {
          setWorkbenchTab("db");
          navigate("/", "#stage");
        },
      },
      {
        id: "toggle-lang",
        label: lang === "en" ? "Switch language → Bahasa Indonesia" : "Ganti bahasa → English",
        badge: "i18n",
        keywords: "language bahasa english indonesia en id",
        run: () => {
          toggleLang();
          showToast(lang === "en" ? "Bahasa Indonesia" : "English");
        },
      },
    ],
    [copyText, lang, navigate, platform, setWorkbenchTab, showToast, t, toggleLang]
  );

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);

  useEffect(() => {
    if (cmdOpen) {
      setQuery("");
      setSelectedIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [cmdOpen]);

  useEffect(() => {
    if (!cmdOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setCmdOpen(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === "Enter" && filtered[selectedIdx]) {
        e.preventDefault();
        filtered[selectedIdx].run();
        setCmdOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cmdOpen, filtered, selectedIdx, setCmdOpen]);

  if (!cmdOpen) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) setCmdOpen(false);
      }}
    >
      <div className="cmd-dialog">
        <div className="cmd-input-wrap">
          <span className="txt-blue">⌘K</span>
          <input
            ref={inputRef}
            className="cmd-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            placeholder={t("cmd.placeholder")}
            autoComplete="off"
          />
          <button type="button" className="copy-inline" onClick={() => setCmdOpen(false)}>
            ESC
          </button>
        </div>

        <div className="cmd-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="small-copy mt-xs">{t("cmd.empty")}</div>
          ) : (
            filtered.map((cmd, i) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={i === selectedIdx}
                className={i === selectedIdx ? "cmd-item selected" : "cmd-item"}
                onMouseEnter={() => setSelectedIdx(i)}
                onClick={() => {
                  cmd.run();
                  setCmdOpen(false);
                }}
              >
                <span>{cmd.label}</span>
                <span className="cmd-badge">{cmd.badge}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
