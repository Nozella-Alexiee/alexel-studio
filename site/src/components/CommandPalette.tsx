import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../lib/appContext";
import { useRouter } from "../lib/router";
import { RELEASE_TAG_URL, RELEASE_VERSION } from "../data/releases";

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
  const { cmdOpen, setCmdOpen, platform, copyText, t, setWorkbenchTab } = useApp();
  const { navigate } = useRouter();
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<PaletteCommand[]>(
    () => [
      {
        id: "go-home",
        label: "Overview",
        badge: "Page",
        keywords: "home overview start",
        run: () => navigate("/"),
      },
      {
        id: "go-download",
        label: `Download ${RELEASE_VERSION}`,
        badge: "Page",
        keywords: "download macos windows linux dmg exe deb appimage rpm sha256",
        run: () => navigate("/download"),
      },
      {
        id: "go-ecosystem",
        label: "Ecosystem (Open VSX, .vsix & MCP)",
        badge: "Page",
        keywords: "ecosystem extensions openvsx vsix mcp bridge claude ide",
        run: () => navigate("/ecosystem"),
      },
      {
        id: "go-docs",
        label: "Documentation",
        badge: "Page",
        keywords: "docs guide quickstart shortcuts security",
        run: () => navigate("/docs"),
      },
      {
        id: "go-changelog",
        label: "Changelog",
        badge: "Page",
        keywords: "changelog updates releases v5.7.2",
        run: () => navigate("/changelog"),
      },
      {
        id: "go-help",
        label: "Help Center",
        badge: "Page",
        keywords: "help guides support troubleshoot bug report",
        run: () => navigate("/help"),
      },
      {
        id: "wb-editor",
        label: "Try Editor & Peek demo",
        badge: "Workbench",
        keywords: "editor peek linked rename monaco",
        run: () => {
          setWorkbenchTab("editor");
          navigate("/", "#sec-wb");
        },
      },
      {
        id: "wb-merge",
        label: "Try 3-Way Git Merge demo",
        badge: "Workbench",
        keywords: "git merge conflict accept current incoming both",
        run: () => {
          setWorkbenchTab("merge");
          navigate("/", "#sec-wb");
        },
      },
      {
        id: "wb-term",
        label: "Try Local Terminal",
        badge: "Workbench",
        keywords: "terminal zsh pty shell",
        run: () => {
          setWorkbenchTab("term");
          navigate("/", "#sec-wb");
        },
      },
      {
        id: "wb-db",
        label: "Try SQLite & Keychain HTTP",
        badge: "Workbench",
        keywords: "sql sqlite http api keychain secret",
        run: () => {
          setWorkbenchTab("db");
          navigate("/", "#sec-wb");
        },
      },
      {
        id: "wb-ext",
        label: "Inspect Open VSX, MCP & 8 Shells",
        badge: "Workbench",
        keywords: "openvsx vsix mcp probe shells themes",
        run: () => {
          setWorkbenchTab("ext");
          navigate("/", "#sec-wb");
        },
      },
      {
        id: "sec-guard",
        label: "Pre-push secret guard",
        badge: "Section",
        keywords: "security secret guard remote ssh wsl docker",
        run: () => navigate("/", "#sec-security"),
      },
      {
        id: "copy-sha",
        label: platform.asset.sha256
          ? `Copy SHA-256 (${platform.asset.filename})`
          : `Open checksums on GitHub (${RELEASE_VERSION})`,
        badge: "Action",
        keywords: "sha256 hash checksum verify",
        run: () =>
          platform.asset.sha256
            ? copyText(platform.asset.sha256, "SHA-256 copied")
            : window.open(`${RELEASE_TAG_URL}`, "_blank", "noreferrer"),
      },
      {
        id: "copy-xattr",
        label: "Copy macOS xattr fix",
        badge: "Action",
        keywords: "macos gatekeeper xattr unsigned",
        run: () => copyText('xattr -cr "/Applications/Alexel Studio.app"', "Copied command"),
      },
    ],
    [copyText, navigate, platform, setWorkbenchTab]
  );

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);

  useEffect(() => {
    if (cmdOpen) {
      setQuery("");
      setSelectedIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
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
        setSelectedIdx((i) => (filtered.length ? Math.min(filtered.length - 1, i + 1) : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (filtered.length ? Math.max(0, i - 1) : 0));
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
      className="ov"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) setCmdOpen(false);
      }}
    >
      <div className="pal">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIdx(0);
          }}
          placeholder={t("cmd.placeholder")}
          autoComplete="off"
        />
        <div className="pal-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="pal-empty">{t("cmd.empty")}</div>
          ) : (
            filtered.map((cmd, i) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={i === selectedIdx}
                className={i === selectedIdx ? "pal-row on" : "pal-row"}
                onMouseEnter={() => setSelectedIdx(i)}
                onClick={() => {
                  cmd.run();
                  setCmdOpen(false);
                }}
              >
                {cmd.label}
                <span>{cmd.badge}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
