// Satu kotak untuk semuanya. Awalan: (kosong) berkas · ">" perintah · ":" baris ·
// "@" simbol · "!" Smart Run · "?" tanya Claude.

import { CornerDownLeft, GitBranch, Hash, Play, Sparkles, SquareFunction, Terminal } from "lucide-react";
import { ActiveAgentIcon } from "../components/AgentIcon";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { keysOf, openCallHierarchyAtCursor, prettyKeys, runCommandSafely, visibleCommands } from "../app/commands";
import * as A from "../app/actions";
import { sendToClaude } from "../claude/claude";
import { useExtHost } from "../exthost/state";
import { runTarget } from "../app/run";
import { FileIcon } from "../components/FileIcon";
import { Highlighted } from "../components/ui";
import { useFocusTrap } from "../components/Overlays";
import * as docs from "../editor/documents";
import { extractSymbols } from "../editor/symbols";
import { workspaceSymbols, type WorkspaceSymbol } from "../editor/lsp";
import { api } from "../lib/ipc";
import { fuzzyFilter } from "../lib/fuzzy";
import { basename, isInside, join, relative } from "../lib/paths";
import { activeTab, getState, isFileTab, setState, useStore } from "../state/store";
import { modKey } from "../lib/keys";
import { projectFiles, workspaceExtraFiles } from "../lib/projectFiles";
import { tl } from "../i18n";

interface Item {
  key: string;
  icon: React.ReactNode;
  label: string;
  positions?: number[];
  detail?: string;
  keys?: string;
  action?: { title: string; icon: React.ReactNode; run: () => void };
  run: (side?: boolean) => void;
}

function modeMeta(prefix: string): { placeholder: string; label: string } {
  switch (prefix) {
    case ">":
      return { placeholder: tl("Ketik perintah…"), label: tl("Perintah") };
    case ":":
      return { placeholder: tl("Nomor baris, mis. 42 atau 42:10"), label: tl("Pergi ke baris") };
    case "@":
      return { placeholder: tl("Simbol di berkas ini…"), label: tl("Simbol") };
    case "#":
      return { placeholder: tl("Simbol di seluruh project…"), label: tl("Simbol project") };
    case "!":
      return { placeholder: tl("Target Smart Run…"), label: "Smart Run" };
    case "?":
      return { placeholder: tl("Tanya agen AI tentang project ini…"), label: tl("Agen AI") };
    default:
      return {
        placeholder: tl("Cari berkas…  (ketik > perintah, : baris, @ simbol, # simbol project, ! run, ? agen AI)"),
        label: tl("Berkas"),
      };
  }
}
const PREFIXES = new Set([">", ":", "@", "#", "!", "?"]);

/** Deduplicate workspace symbols by path:line:name across indexed, LSP, and open-doc fallbacks. */
export function mergeWorkspaceSymbols(
  indexed: { name: string; kind: string; container?: string; path: string; line: number; col?: number }[],
  lspFound: WorkspaceSymbol[],
  openFallback: () => WorkspaceSymbol[]
): WorkspaceSymbol[] {
  const seen = new Set<string>();
  const merged: WorkspaceSymbol[] = [];
  const pushUnique = (s: WorkspaceSymbol) => {
    const k = `${s.path}:${s.line}:${s.name}`;
    if (seen.has(k)) return;
    seen.add(k);
    merged.push(s);
  };
  for (const s of indexed) {
    pushUnique({ name: s.name, kind: s.kind, container: s.container, path: s.path, line: s.line, col: s.col || 1 });
  }
  for (const s of lspFound) {
    pushUnique(s);
  }
  if (!merged.length) {
    for (const s of openFallback()) {
      pushUnique(s);
    }
  }
  return merged;
}

export function CommandPalette() {
  const palette = useStore((s) => s.palette);
  const root = useStore((s) => s.root);
  const [value, setValue] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const extraRoots = useStore((s) => s.extraRoots);
  const extChatParticipants = useExtHost((s) => s.chatParticipants);
  const [extraFiles, setExtraFiles] = useState<{ label: string; abs: string }[]>([]);
  const [paletteSkills, setPaletteSkills] = useState<{ id: string; name: string; description: string; body: string }[]>([]);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef(true);

  useEffect(() => {
    if (!palette.open) return;
    restoreFocusRef.current = true;
    setValue(palette.initial);
    setSel(0);
    requestAnimationFrame(() => input.current?.focus());
    if (root) void projectFiles(root).then(setFiles);
    if (extraRoots.length) void workspaceExtraFiles(extraRoots).then(setExtraFiles);
    else setExtraFiles([]);
    void api
      .agentSkillsList(root)
      .then((res) => setPaletteSkills((res.items ?? []).map((x) => ({ id: x.id, name: x.name, description: x.description, body: x.body }))))
      .catch(() => setPaletteSkills([]));
  }, [palette.open, palette.initial, root, extraRoots]);

  const prefix = PREFIXES.has(value[0]) ? value[0] : "";
  const query = prefix ? value.slice(1).trimStart() : value;
  const [wsSyms, setWsSyms] = useState<WorkspaceSymbol[]>([]);
  useEffect(() => {
    setWsSyms([]);
  }, [root, extraRoots]);
  useEffect(() => {
    if (!palette.open || prefix !== "#") {
      setWsSyms([]);
      return;
    }
    let live = true;
    const roots = [root, ...extraRoots].filter((r): r is string => Boolean(r));
    const t = setTimeout(async () => {
      // Query worker-isolated SQLite FTS5 + AST index across all workspace roots alongside active LSP servers.
      const [indexedLists, lspFound] = await Promise.all([
        Promise.all(roots.map((r) => api.codebaseSymbols(r, query, 140).catch(() => []))),
        workspaceSymbols(query).catch(() => []),
      ]);
      const merged = mergeWorkspaceSymbols(indexedLists.flat(), lspFound, () => {
        const out: WorkspaceSymbol[] = [];
        for (const d of docs.openDocs()) {
          for (const x of extractSymbols(d.langId, docs.currentText(d.path) ?? "")) {
            out.push({ name: x.name, kind: x.kind, path: d.path, line: x.line, col: 1 });
          }
        }
        return out;
      });
      if (live) setWsSyms(merged);
    }, 90);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [palette.open, prefix, query, root, extraRoots]);
  const close = () => setState({ palette: { open: false, initial: "" } });
  const boxRef = useRef<HTMLDivElement>(null);
  useFocusTrap(boxRef, close, palette.open, () => restoreFocusRef.current);

  const items: Item[] = useMemo(() => {
    if (!palette.open) return [];
    const s = getState();
    if (prefix === ">") {
      const fmt = (c: { group: string; label: string }) => {
        const g = c.group.toLowerCase();
        const l = c.label.toLowerCase();
        return l.startsWith(`${g}:`) || l.startsWith(`${g} `) ? c.label : `${c.group}: ${c.label}`;
      };
      type PaletteCmd = { id: string; group: string; label: string; detail?: string; keys?: string; kind: "cmd" | "skill" | "extchat"; run: () => unknown };
      const allCmds: PaletteCmd[] = [
        ...visibleCommands().map((c) => ({ id: c.id, group: c.group, label: c.label, keys: keysOf(c), kind: "cmd" as const, run: () => runCommandSafely(c) })),
        ...paletteSkills.map((sk) => ({
          id: `skill:${sk.id}`,
          group: "Skill",
          label: `/${sk.name}`,
          detail: sk.description,
          kind: "skill" as const,
          run: () => void sendToClaude(sk.body, { includeFile: false }),
        })),
        ...Object.values(extChatParticipants).map((p) => ({
          id: `extchat:${p.id}`,
          group: "Ext",
          label: `/ext:${p.id}`,
          detail: p.description || p.fullName || p.owner,
          kind: "extchat" as const,
          run: () => void sendToClaude(`/ext:${p.id}`, { includeFile: false }),
        })),
      ];
      return fuzzyFilter(query, allCmds, fmt, 80).map(({ item: c, positions }) => ({
        key: c.id,
        icon: c.kind === "skill" ? <Sparkles size={14} aria-hidden /> : <Terminal size={14} aria-hidden />,
        label: fmt(c),
        positions,
        detail: c.detail,
        keys: c.keys,
        run: () => c.run(),
      }));
    }
    if (prefix === ":") {
      const m = query.match(/^(\d+)(?::(\d+))?/);
      const tab = activeTab();
      if (!m || tab?.kind !== "text") return [];
      return [{ key: "line", icon: <Hash size={14} aria-hidden />, label: m[2] ? tl("Pergi ke baris {line}, kolom {col}", { line: m[1], col: m[2] }) : tl("Pergi ke baris {line}", { line: m[1] }), run: () => docs.revealPosition(s.focusedGroup, Number(m[1]), Number(m[2] ?? 1)) }];
    }
    if (prefix === "@") {
      const tab = activeTab();
      const d = tab?.kind === "text" ? docs.getDoc(tab.id) : null;
      if (!d || !tab) return [];
      const syms = extractSymbols(d.langId, docs.currentText(tab.id) ?? "");
      return fuzzyFilter(query, syms, (x) => x.name, 200).map(({ item: x, positions }) => ({
        key: `${x.name}:${x.line}`,
        icon: <SquareFunction size={14} aria-hidden />,
        label: x.name,
        positions,
        detail: `${x.kind} · ${tl("baris {line}", { line: x.line })}`,
        run: () => docs.revealPosition(s.focusedGroup, x.line),
      }));
    }
    if (prefix === "#") {
      const allRoots = [root, ...extraRoots].filter((r): r is string => Boolean(r));
      return fuzzyFilter(query, wsSyms, (x) => `${x.name} ${x.container ?? ""}`, 120).map(({ item: x, positions }) => {
        let relPath = x.path;
        for (let i = 0; i < allRoots.length; i++) {
          const r = allRoots[i];
          if (isInside(r, x.path)) {
            const rel = relative(r, x.path);
            relPath = i === 0 ? rel : `${basename(r)}/${rel}`;
            break;
          }
        }
        return {
          key: `${x.path}:${x.line}:${x.name}`,
          icon: <SquareFunction size={14} aria-hidden />,
          label: x.name,
          positions: positions.filter((p) => p < x.name.length),
          detail: `${x.kind}${x.container ? ` · ${x.container}` : ""} · ${relPath}:${x.line}`,
          action: {
            title: tl("Tampilkan Call Hierarchy"),
            icon: <GitBranch size={12} aria-hidden />,
            run: () => openCallHierarchyAtCursor(x.name, x.path),
          },
          run: (side?: boolean) => void A.openFile(x.path, { group: side ? 1 : undefined, line: x.line, col: x.col }),
        };
      });
    }
    if (prefix === "!") {
      return fuzzyFilter(query, s.runTargets, (t) => t.label, 50).map(({ item: t, positions }) => ({
        key: t.id,
        icon: <Play size={14} aria-hidden />,
        label: t.label,
        positions,
        detail: t.command,
        run: () => void runTarget(t),
      }));
    }
    if (prefix === "?") {
      if (!query) return [];
      return [
        {
          key: "ask",
          icon: <ActiveAgentIcon size={15} />,
          label: `${tl("Tanya agen AI")}: ${query}`,
          detail: s.settings.claudeIncludeFile ? tl("dengan berkas aktif sebagai konteks") : tl("kirim langsung ke agen AI"),
          run: () => void sendToClaude(query, { includeFile: s.settings.claudeIncludeFile }),
        },
      ];
    }
    // Berkas: tab terbuka dulu (urutan terbaru, tanpa tab virtual alexel:*), lalu seluruh project.
    const openIds = s.groups
      .flatMap((g) => g.tabs)
      .filter((id, i, a) => a.indexOf(id) === i && !id.startsWith("alexel:") && isFileTab(s.tabs[id]?.kind ?? "settings"));
    const rootDir = root ?? "";
    const rels = files.length ? files : openIds.map((p) => (rootDir ? relative(rootDir, p) : p));
    if (!query) {
      const recent = openIds.slice(-12).reverse();
      const seen = new Set(recent);
      const out: Item[] = recent.map((p) => ({
        key: p,
        icon: <FileIcon filename={p} size={14} />,
        label: basename(p),
        detail: rootDir && p.startsWith(rootDir) ? relative(rootDir, p) : p,
        run: (side?: boolean) => void A.openFile(p, { group: side ? 1 : undefined }),
      }));
      // Tetap isi daftar berkas proyek walau belum ada tab terbuka.
      for (const rel of rels) {
        if (out.length >= 30) break;
        const abs = rootDir ? join(rootDir, rel) : rel;
        if (seen.has(abs)) continue;
        seen.add(abs);
        const nameStart = Math.max(rel.lastIndexOf("/"), rel.lastIndexOf("\\")) + 1;
        out.push({
          key: abs,
          icon: <FileIcon filename={rel} size={14} />,
          label: rel.slice(nameStart),
          detail: rel.slice(0, Math.max(0, nameStart - 1)),
          run: (side?: boolean) => void A.openFile(abs, { group: side ? 1 : undefined }),
        });
      }
      return out;
    }
    const lineMatch = query.match(/^(.*?):(\d+)$/);
    const q = lineMatch ? lineMatch[1] : query;
    // Multi-root: berkas folder tambahan berawalan nama foldernya ("api/src/a.ts").
    const absOf = new Map(extraFiles.map((x) => [x.label, x.abs]));
    const all = extraFiles.length ? [...rels, ...extraFiles.map((x) => x.label)] : rels;
    return fuzzyFilter(q, all, (r) => r, 60).map(({ item: rel, positions }) => {
      const nameStart = Math.max(rel.lastIndexOf("/"), rel.lastIndexOf("\\")) + 1;
      return {
        key: rel,
        icon: <FileIcon filename={rel} size={14} />,
        label: rel.slice(nameStart),
        positions: positions.filter((p) => p >= nameStart).map((p) => p - nameStart),
        detail: rel.slice(0, Math.max(0, nameStart - 1)),
        run: (side?: boolean) => void A.openFile(absOf.get(rel) ?? join(rootDir, rel), { group: side ? 1 : undefined, line: lineMatch ? Number(lineMatch[2]) : undefined }),
      };
    });
  }, [palette.open, prefix, query, files, extraFiles, root, extraRoots, wsSyms, paletteSkills, extChatParticipants]);

  useEffect(() => setSel(0), [prefix, query]);
  useEffect(() => {
    list.current?.querySelector(".pal-item.is-sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  if (!palette.open) return null;

  const choose = (i: number, side = false) => {
    const it = items[i];
    if (!it) return;
    restoreFocusRef.current = false;
    setValue("");
    close();
    it.run(side);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setSel((v) => Math.min(items.length - 1, v + 1));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setSel((v) => Math.max(0, v - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      choose(sel, modKey(e));
    } else if (e.key === "Backspace" && value.length === 1 && prefix) {
      e.preventDefault();
      setValue("");
    }
  };

  const mode = modeMeta(prefix);
  return (
    <div className="scrim scrim-top" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" ref={boxRef} role="dialog" aria-modal="true" aria-label={mode.label}>
        <div className="pal-input-row">
          {prefix && <span className="pal-mode">{mode.label}</span>}
          <input
            ref={input}
            autoFocus
            aria-label={mode.label}
            className="pal-input"
            value={value}
            placeholder={mode.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKey}
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-list"
            aria-activedescendant={items[sel] ? `pal-${sel}` : undefined}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div className="pal-list" id="pal-list" role="listbox" ref={list}>
          {items.map((it, i) => (
            <div key={it.key} id={`pal-${i}`} role="option" aria-selected={i === sel} className={`pal-item ${i === sel ? "is-sel" : ""}`} onMouseMove={() => setSel(i)} onMouseDown={(e) => { e.preventDefault(); choose(i, modKey(e)); }}>
              {it.icon}
              <span className="pal-label">{it.positions ? <Highlighted text={it.label} positions={it.positions} /> : it.label}</span>
              {it.detail && <span className="pal-detail">{it.detail}</span>}
              {it.action && (
                <button
                  type="button"
                  className="pal-action"
                  title={it.action.title}
                  aria-label={it.action.title}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    restoreFocusRef.current = false;
                    setValue("");
                    close();
                    it.action!.run();
                  }}
                >
                  {it.action.icon}
                </button>
              )}
              {it.keys && <kbd className="kbd">{prettyKeys(it.keys)}</kbd>}
            </div>
          ))}
          {!items.length && <div className="pal-empty">{prefix === ":" ? tl("Ketik nomor baris.") : prefix === "?" ? tl("Ketik pertanyaanmu.") : !root && !prefix ? tl("Buka folder dulu untuk mencari berkas.") : tl("Tidak ada hasil.")}</div>}
        </div>
        <div className="pal-foot">
          <span>
            <CornerDownLeft size={11} aria-hidden /> {tl("pilih")}
          </span>
          <span>{tl("{keys} buka di kanan", { keys: prettyKeys("Mod+Enter") })}</span>
          <span>{tl("esc tutup")}</span>
        </div>
      </div>
    </div>
  );
}
