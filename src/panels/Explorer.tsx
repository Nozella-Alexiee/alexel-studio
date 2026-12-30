import { ChevronRight, FilePlus2, FolderPlus, GitCommitHorizontal, History, ListCollapse, MoreHorizontal, RefreshCw, X } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as A from "../app/actions";
import { FileIcon, FolderIcon } from "../components/FileIcon";
import { openMenu } from "../components/Overlays";
import { IconButton } from "../components/ui";
import { hostCall } from "../exthost/client";
import { useExtHost } from "../exthost/state";
import { api } from "../lib/ipc";
import { basename, dirname, isInside, relative } from "../lib/paths";
import type { Commit, FileEntry, Snapshot } from "../lib/types";
import { activeTab, activeTabId, getState, isFileTab, setState, useStore } from "../state/store";
import { fileManagerName } from "../lib/keys";
import { isMac } from "../lib/ipc";
import { tl } from "../i18n";
import { Outline } from "./OutlinePanel";

interface Row {
  entry: FileEntry;
  depth: number;
  /** Baris akar folder workspace (multi-root). */
  root?: boolean;
}

function useRows(root: string | null): Row[] {
  const dirs = useStore((s) => s.dirs);
  const expanded = useStore((s) => s.expanded);
  const extra = useStore((s) => s.extraRoots);
  return useMemo(() => {
    if (!root) return [];
    const out: Row[] = [];
    const walk = (dir: string, depth: number) => {
      for (const e of dirs[dir] ?? []) {
        out.push({ entry: e, depth });
        if (e.is_dir && expanded[e.path]) walk(e.path, depth + 1);
      }
    };
    if (!extra.length) {
      walk(root, 0);
      return out;
    }
    // Multi-root: tiap folder workspace jadi baris akar yang bisa dilipat (seperti VS Code).
    for (const r of [root, ...extra]) {
      out.push({ entry: { name: basename(r), path: r, is_dir: true, is_symlink: false }, depth: 0, root: true });
      if (expanded[r]) walk(r, 1);
    }
    return out;
  }, [root, dirs, expanded, extra]);
}

const MARK_LABEL: Record<string, string> = { M: tl("Diubah"), U: tl("Baru (untracked)"), A: tl("Ditambahkan"), D: tl("Dihapus"), "!": tl("Konflik") };

let draggingPath: string | null = null;

function canDropInto(from: string | null, targetDir: string): boolean {
  if (!from) return true;
  if (from === targetDir || dirname(from) === targetDir) return false;
  return !isInside(from, targetDir);
}

function backgroundDropRoot(from: string | null, primaryRoot: string): string {
  if (!from) return primaryRoot;
  const roots = A.workspaceRoots();
  return roots.find((r) => isInside(r, from)) ?? primaryRoot;
}

function TreeRow({
  row,
  active,
  focused,
  indentGuides = false,
  onFocusRow,
  renaming,
  onStartRename,
  onEndRename,
}: {
  row: Row;
  active: boolean;
  focused: boolean;
  indentGuides?: boolean;
  onFocusRow: () => void;
  renaming: boolean;
  onStartRename: () => void;
  onEndRename: () => void;
}) {
  const { entry, depth } = row;
  const isMainRoot = useStore((s) => row.root && s.root === entry.path);
  const open = useStore((s) => !!s.expanded[entry.path]);
  const mark = useStore((s) => s.gitMarks[entry.path] ?? null);
  const dirMark = useStore((s) => (entry.is_dir && !mark ? !!s.gitDirs[entry.path] : false));
  const errors = useStore((s) => (entry.is_dir ? 0 : s.problems[entry.path]?.filter((p) => p.severity === "error").length ?? 0));
  const deco = useExtHost((s) => s.fileDecorations[entry.path]);
  const decoVer = useExtHost((s) => s.fileDecorationsVersion);
  const hasDecoProviders = useExtHost((s) => s.running && Object.values(s.providers).some((p) => p.kind === "fileDecoration"));
  const [dropOver, setDropOver] = useState(false);

  // Inline rename: input langsung di baris pohon, Enter simpan, Escape batal, blur simpan.
  const [renameValue, setRenameValue] = useState(entry.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const renameDone = useRef(false);
  const renameBusy = useRef(false);
  const renameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renaming) return;
    renameDone.current = false;
    renameBusy.current = false;
    setRenameValue(entry.name);
    setRenameError(null);
    requestAnimationFrame(() => {
      const el = renameInput.current;
      if (!el) return;
      el.focus();
      const dot = entry.is_dir ? -1 : entry.name.lastIndexOf(".");
      el.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
    });
  }, [renaming, entry.name, entry.is_dir]);

  const commitRename = async (fromBlur = false) => {
    if (renameDone.current || renameBusy.current) return;
    const next = renameValue.trim();
    if (!next || next === entry.name) {
      renameDone.current = true;
      onEndRename();
      return;
    }
    renameBusy.current = true;
    const err = await A.renamePathTo(entry.path, next);
    renameBusy.current = false;
    if (err) {
      setRenameError(err);
      if (fromBlur) requestAnimationFrame(() => renameInput.current?.focus());
      return;
    }
    renameDone.current = true;
    onEndRename();
  };

  const cancelRename = () => {
    renameDone.current = true;
    onEndRename();
  };

  useEffect(() => {
    if (!hasDecoProviders || deco !== undefined) return;
    let alive = true;
    const uri = `file://${entry.path.startsWith("/") ? "" : "/"}${entry.path}`;
    void hostCall<{ badge?: string; tooltip?: string; color?: string }[]>("decorations/provide", { uri })
      .then((list) => {
        if (!alive) return;
        const first = Array.isArray(list) ? list.find((d) => d?.badge || d?.tooltip || d?.color) : undefined;
        useExtHost.setState((s) => ({
          fileDecorations: { ...s.fileDecorations, [entry.path]: first ?? {} },
        }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [entry.path, hasDecoProviders, decoVer, deco]);

  const activate = () => {
    if (renaming) return;
    onFocusRow();
    setState({ selectedTreePath: entry.path });
    if (entry.is_dir) void A.toggleDir(entry.path);
    else void A.openFile(entry.path);
  };

  const menu = (e: React.MouseEvent) => {
    onFocusRow();
    setState({ selectedTreePath: entry.path });
    if (row.root) {
      return openMenu(e, [
        { label: tl("Berkas baru…"), run: () => void A.newFile(entry.path) },
        { label: tl("Folder baru…"), run: () => void A.newFolder(entry.path) },
        { separator: true, label: "" },
        { label: tl("Tambah folder ke workspace…"), run: () => void A.addWorkspaceFolder() },
        { label: tl("Hapus folder dari workspace"), disabled: !!isMainRoot, run: () => A.removeWorkspaceFolder(entry.path) },
        { label: tl("Simpan workspace sebagai…"), run: () => void A.saveWorkspaceAs() },
        { separator: true, label: "" },
        { label: tl("Salin path"), run: () => void A.copyPath(entry.path) },
        { label: tl("Tampilkan di {app}", { app: fileManagerName() }), run: () => void import("../lib/ipc").then((m) => m.api.reveal(entry.path)) },
        { label: tl("Buka terminal di sini"), run: () => void import("../terminal/terminals").then((m) => m.newTerminal({ cwd: entry.path, title: basename(entry.path) })) },
      ]);
    }
    openMenu(e, [
      ...(entry.is_dir
        ? [
            { label: tl("Berkas baru…"), run: () => void A.newFile(entry.path) },
            { label: tl("Folder baru…"), run: () => void A.newFolder(entry.path) },
            { separator: true, label: "" },
          ]
        : [
            { label: tl("Buka"), run: () => void A.openFile(entry.path) },
            { label: tl("Buka di sisi kanan"), run: () => void A.openFile(entry.path, { group: 1 }) },
            ...(/\.code-workspace$/i.test(entry.name) ? [{ label: tl("Buka sebagai workspace"), run: () => void A.openWorkspaceFile(entry.path) }] : []),
            { separator: true, label: "" },
          ]),
      { label: tl("Ganti nama…"), keys: "F2", run: onStartRename },
      { label: tl("Duplikat"), run: () => void A.duplicatePath(entry.path) },
      { label: tl("Salin path"), run: () => void A.copyPath(entry.path) },
      { label: tl("Salin path relatif"), run: () => void A.copyPath(entry.path, true) },
      { label: tl("Tampilkan di {app}", { app: fileManagerName() }), run: () => void import("../lib/ipc").then((m) => m.api.reveal(entry.path)) },
      ...(entry.is_dir ? [{ label: tl("Buka terminal di sini"), run: () => void import("../terminal/terminals").then((m) => m.newTerminal({ cwd: entry.path, title: basename(entry.path) })) }] : []),
      { separator: true, label: "" },
      { label: tl("Pindahkan ke Trash"), keys: isMac ? "Mod+Backspace" : "Delete", danger: true, run: () => void A.deletePath(entry.path) },
    ]);
  };

  return (
    <div
      role="treeitem"
      aria-level={depth + 1}
      aria-expanded={entry.is_dir ? open : undefined}
      aria-selected={active}
      tabIndex={focused ? 0 : -1}
      data-path={entry.path}
      className={`tree-row ${row.root ? "is-root" : ""} ${active ? "is-active" : ""} ${dropOver ? "is-drop" : ""} ${mark ? `git-${mark}` : ""} ${errors ? "has-errors" : ""} ${renaming ? "is-renaming" : ""}`}
      style={{ paddingLeft: 8 + depth * (indentGuides ? 12 : 14) }}
      onClick={activate}
      onContextMenu={menu}
      draggable={!row.root}
      onDragStart={(e) => {
        if (row.root || renaming) {
          e.preventDefault();
          return;
        }
        draggingPath = entry.path;
        e.dataTransfer.setData("text/x-alexel-path", entry.path);
        // copyMove: bisa dipindah ke folder lain di pohon, atau "disalin" ke editor (= dibuka).
        e.dataTransfer.effectAllowed = "copyMove";
      }}
      onDragEnd={() => {
        draggingPath = null;
        setDropOver(false);
      }}
      onDragOver={(e) => {
        if (!entry.is_dir || !e.dataTransfer.types.includes("text/x-alexel-path") || !canDropInto(draggingPath, entry.path)) {
          if (dropOver) setDropOver(false);
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropOver(true);
      }}
      onDragLeave={() => setDropOver(false)}
      onDrop={(e) => {
        setDropOver(false);
        const from = e.dataTransfer.getData("text/x-alexel-path") || draggingPath;
        draggingPath = null;
        if (from && entry.is_dir && canDropInto(from, entry.path)) {
          e.preventDefault();
          e.stopPropagation();
          void A.movePath(from, entry.path);
        }
      }}
    >
      {indentGuides && depth > 0 && Array.from({ length: depth }, (_, gi) => (
        <span key={gi} className="tree-guide" style={{ left: 14 + gi * 12 }} aria-hidden />
      ))}
      {entry.is_dir ? <ChevronRight size={14} strokeWidth={1.6} className={`tree-chev ${open ? "is-open" : ""}`} aria-hidden /> : <span className="tree-chev-space" />}
      {entry.is_dir ? <FolderIcon name={entry.name} open={open} /> : <FileIcon filename={entry.name} size={16} />}
      {renaming ? (
        <input
          ref={renameInput}
          className={`tree-rename-input ${renameError ? "has-error" : ""}`}
          value={renameValue}
          aria-label={tl("Ganti nama")}
          aria-invalid={!!renameError}
          title={renameError ?? undefined}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            setRenameValue(e.target.value);
            if (renameError) setRenameError(null);
          }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onBlur={() => void commitRename(true)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              void commitRename();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelRename();
            }
          }}
        />
      ) : (
        <span className="tree-name">{entry.name}</span>
      )}
      {errors > 0 && <span className="tree-badge tone-danger-fg">{errors}</span>}
      {deco?.badge && (
        <span className="tree-git" title={deco.tooltip}>
          {deco.badge}
        </span>
      )}
      {mark && (
        <span className="tree-git" title={MARK_LABEL[mark]}>
          {mark}
        </span>
      )}
      {dirMark && <span className="tree-git-dot" aria-label={tl("Berisi perubahan")} />}
    </div>
  );
}

export function FileTree({ indentGuides = false }: { indentGuides?: boolean } = {}) {
  const root = useStore((s) => s.root);
  const rows = useRows(root);
  const active = useStore((s) => activeTabId(s));
  const selectedTreePath = useStore((s) => s.selectedTreePath);
  const [focusIdx, setFocusIdx] = useState(0);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (renamingPath && !rows.some((r) => r.entry.path === renamingPath)) setRenamingPath(null);
  }, [rows, renamingPath]);

  const selectedIdx = selectedTreePath ? rows.findIndex((r) => r.entry.path === selectedTreePath) : -1;
  const effectiveIdx = rows.length ? (selectedIdx >= 0 ? selectedIdx : Math.min(focusIdx, rows.length - 1)) : -1;

  useEffect(() => {
    if (selectedIdx >= 0 && selectedIdx !== focusIdx) setFocusIdx(selectedIdx);
  }, [selectedIdx, focusIdx]);

  const onKey = useCallback(
    (e: React.KeyboardEvent) => {
      const i = effectiveIdx;
      const row = i >= 0 ? rows[i] : undefined;
      const move = (n: number) => {
        e.preventDefault();
        const j = Math.max(0, Math.min(rows.length - 1, n));
        setFocusIdx(j);
        setState({ selectedTreePath: rows[j].entry.path });
        box.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(rows[j].entry.path)}"]`)?.focus();
      };
      if (!row) return;
      if (e.key === "ArrowDown") move(i + 1);
      else if (e.key === "ArrowUp") move(i - 1);
      else if (e.key === "ArrowRight" && row.entry.is_dir) {
        e.preventDefault();
        if (!getState().expanded[row.entry.path]) void A.toggleDir(row.entry.path, true);
        else move(i + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (row.entry.is_dir && getState().expanded[row.entry.path]) void A.toggleDir(row.entry.path, false);
        else {
          const parent = dirname(row.entry.path);
          const pi = rows.findIndex((r) => r.entry.path === parent);
          if (pi >= 0) move(pi);
        }
      } else if (e.key === "F2") {
        e.preventDefault();
        e.stopPropagation();
        if (row.root) return;
        setRenamingPath(row.entry.path);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (row.entry.is_dir) void A.toggleDir(row.entry.path);
        else void A.openFile(row.entry.path);
      } else if ((e.key === "Backspace" && e.metaKey && isMac) || (e.key === "Delete" && !isMac)) {
        e.preventDefault();
        if (row.root) return;
        void A.deletePath(row.entry.path);
      }
    },
    [effectiveIdx, rows]
  );

  if (!root) {
    return (
      // Halaman Welcome sudah menampilkan daftar project; di sini cukup petunjuk singkat.
      <div className="tree-empty-hint">
        {tl("Pilih project di halaman sambutan, atau")}{" "}
        <button className="link" onClick={() => void A.openProjectDialog()}>
          {tl("buka folder")}
        </button>
        .
      </div>
    );
  }
  return (
    <div
      ref={box}
      className="tree"
      role="tree"
      aria-label={tl("Berkas project")}
      onKeyDown={onKey}
      onContextMenu={(e) =>
        e.target === e.currentTarget &&
        openMenu(e, [
          { label: tl("Berkas baru…"), run: () => void A.newFile(root) },
          { label: tl("Folder baru…"), run: () => void A.newFolder(root) },
          { separator: true, label: "" },
          { label: tl("Tambah folder ke workspace…"), run: () => void A.addWorkspaceFolder() },
        ])
      }
      onDragOver={(e) => {
        if (e.target !== e.currentTarget || !e.dataTransfer.types.includes("text/x-alexel-path")) return;
        const target = backgroundDropRoot(draggingPath, root);
        if (!canDropInto(draggingPath, target)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        const from = e.dataTransfer.getData("text/x-alexel-path") || draggingPath;
        draggingPath = null;
        if (from && e.target === e.currentTarget) {
          const target = backgroundDropRoot(from, root);
          if (canDropInto(from, target)) {
            e.preventDefault();
            void A.movePath(from, target);
          }
        }
      }}
    >
      {rows.map((r, i) => (
        <TreeRow
          key={r.entry.path}
          row={r}
          indentGuides={indentGuides}
          active={r.entry.path === (selectedTreePath ?? active)}
          focused={i === effectiveIdx}
          onFocusRow={() => {
            setFocusIdx(i);
            setState({ selectedTreePath: r.entry.path });
          }}
          renaming={renamingPath === r.entry.path}
          onStartRename={() => setRenamingPath(r.entry.path)}
          onEndRename={() => setRenamingPath((p) => (p === r.entry.path ? null : p))}
        />
      ))}
      {rows.length === 0 && <div className="empty-body pad">{tl("Folder ini kosong.")}</div>}
    </div>
  );
}

export function ExplorerHeader({ title = "Explorer" }: { title?: string }) {
  const root = useStore((s) => s.root);
  const selectedTreePath = useStore((s) => s.selectedTreePath);
  return (
    <div className="side-head">
      <span className="side-title">{title}</span>
      {root && (
        <div className="side-actions">
          <IconButton label={tl("Berkas baru")} keys="Mod+N" onClick={() => void A.newFile(selectedTreePath)}>
            <FilePlus2 size={14} />
          </IconButton>
          <IconButton label={tl("Folder baru")} onClick={() => void A.newFolder(selectedTreePath)}>
            <FolderPlus size={14} />
          </IconButton>
          <IconButton label={tl("Muat ulang")} onClick={() => void A.refreshTree()}>
            <RefreshCw size={14} />
          </IconButton>
          <IconButton label={tl("Tutup semua folder")} onClick={() => setState({ expanded: Object.fromEntries(A.workspaceRoots().map((r) => [r, true])), selectedTreePath: null })}>
            <ListCollapse size={14} />
          </IconButton>
        </div>
      )}
    </div>
  );
}

/** Relative parent folder for Open Editors, returning "" for root-level files (never "/"). */
export function openEditorParentDir(root: string | null, tab: { kind: Parameters<typeof isFileTab>[0]; id: string }): string {
  if (!root || !isFileTab(tab.kind) || !isInside(root, tab.id)) return "";
  const rel = relative(root, tab.id);
  return rel.includes("/") || rel.includes("\\") ? dirname(rel) : "";
}

function TimelineBody({ activePath, root, isRepo }: { activePath: string | null; root: string | null; isRepo: boolean }) {
  const [commits, setCommits] = useState<Commit[]>([]);
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!activePath) {
      setCommits([]);
      setSnaps([]);
      return;
    }
    let alive = true;
    setLoading(true);
    const rel = root && isInside(root, activePath) ? relative(root, activePath) : "";
    const pGit = isRepo && root && rel ? api.gitLogFiltered(root, { limit: 12, filePath: rel }).catch(() => [] as Commit[]) : Promise.resolve([] as Commit[]);
    const pHist = api.historyList(activePath).catch(() => [] as Snapshot[]);
    void Promise.all([pGit, pHist]).then(([c, h]) => {
      if (!alive) return;
      setCommits(Array.isArray(c) ? c : []);
      setSnaps(Array.isArray(h) ? h.slice(0, 8) : []);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [activePath, root, isRepo]);

  if (!activePath) return <div className="hint pad-x">{tl("Buka berkas untuk melihat strukturnya.")}</div>;
  if (loading) return <div className="hint pad-x">Loading…</div>;
  if (!commits.length && !snaps.length) return <div className="hint pad-x">No timeline entries.</div>;

  return (
    <div className="exp-timeline-body">
      {commits.map((c) => (
        <button
          key={c.sha}
          type="button"
          className="exp-timeline-row"
          title={`${c.subject}\n${c.author} · ${c.short}`}
          onClick={() => A.toggleSidebar("git")}
        >
          <GitCommitHorizontal size={13} aria-hidden />
          <span className="exp-timeline-label">{c.subject}</span>
          <span className="exp-timeline-meta">{c.short}</span>
        </button>
      ))}
      {snaps.map((s) => (
        <button
          key={s.id}
          type="button"
          className="exp-timeline-row"
          title={`Local snapshot · ${new Date(s.time_ms).toLocaleString()}`}
          onClick={() => {
            setState({ historyFor: activePath });
            A.togglePanel("history");
          }}
        >
          <History size={12} aria-hidden />
          <span className="exp-timeline-label">Local snapshot</span>
          <span className="exp-timeline-meta">{new Date(s.time_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
        </button>
      ))}
    </div>
  );
}

/** VS Code-style Explorer sidebar with collapsible Open Editors, Workspace tree (hover actions), Outline, and Timeline. */
export function ExplorerSidebar() {
  const root = useStore((s) => s.root);
  const gitIsRepo = useStore((s) => Boolean(s.git?.is_repo));
  const selectedTreePath = useStore((s) => s.selectedTreePath);
  const groups = useStore((s) => s.groups);
  const tabs = useStore((s) => s.tabs);
  const gitMarks = useStore((s) => s.gitMarks);
  const activeId = useStore((s) => activeTabId(s));
  const curTab = useStore((s) => activeTab(s));
  const [showOpen, setShowOpen] = useState(true);
  const [showOutline, setShowOutline] = useState(true);
  const [showTimeline, setShowTimeline] = useState(true);
  const [openExp, setOpenExp] = useState(true);
  const [wsExp, setWsExp] = useState(true);
  const [outlineExp, setOutlineExp] = useState(false);
  const [timelineExp, setTimelineExp] = useState(false);

  const openItems = useMemo(
    () =>
      groups.flatMap((g, gi) =>
        g.tabs
          .map((id) => tabs[id])
          .filter((t): t is NonNullable<typeof t> => Boolean(t))
          .map((tab) => ({ tab, group: gi, relDir: openEditorParentDir(root, tab) }))
      ),
    [groups, tabs, root]
  );

  return (
    <div className="exp-sidebar">
      <div className="side-head exp-top-head">
        <span className="side-title">Explorer</span>
        <div className="side-actions">
          <IconButton
            label="Explorer"
            onClick={(e) =>
              openMenu(e, [
                { label: `${showOpen ? "✓ " : ""}Open Editors`, run: () => setShowOpen((v) => !v) },
                { label: `${showOutline ? "✓ " : ""}Outline`, run: () => setShowOutline((v) => !v) },
                { label: `${showTimeline ? "✓ " : ""}Timeline`, run: () => setShowTimeline((v) => !v) },
                { label: "", separator: true },
                { label: tl("Buka folder…"), run: () => void A.openProjectDialog() },
              ])
            }
          >
            <MoreHorizontal size={15} strokeWidth={1.5} />
          </IconButton>
        </div>
      </div>

      {showOpen && (
        <section className={`exp-section ${openExp ? "is-open" : ""}`} aria-label="Open Editors">
          <button type="button" className="exp-section-head" aria-expanded={openExp} onClick={() => setOpenExp((v) => !v)}>
            <ChevronRight size={14} strokeWidth={1.7} className={`tree-chev ${openExp ? "is-open" : ""}`} aria-hidden />
            <span className="exp-section-title">Open Editors</span>
          </button>
          {openExp && (
            <div className="exp-open-list">
              {openItems.map(({ tab, group, relDir }) => {
                const mark = gitMarks[tab.id];
                const isAct = tab.id === activeId;
                return (
                  <div
                    key={`${group}:${tab.id}`}
                    className={`tree-row exp-open-row ${isAct ? "is-active" : ""} ${mark ? `git-${mark}` : ""}`}
                    onClick={() => A.activateTab(tab.id, group)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && A.activateTab(tab.id, group)}
                    title={isFileTab(tab.kind) ? tab.id : tab.name}
                  >
                    <button
                      type="button"
                      className="exp-open-close"
                      aria-label={tl("Tutup {name}", { name: tab.name })}
                      onClick={(e) => {
                        e.stopPropagation();
                        void A.closeTab(tab.id, group);
                      }}
                    >
                      <X size={13} aria-hidden />
                    </button>
                    <FileIcon filename={tab.name} size={15} />
                    <span className="tree-name exp-open-name">{tab.name}</span>
                    {relDir && <span className="exp-open-dir">{relDir}</span>}
                    {mark && <span className="tree-git">{mark}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <section className={`exp-section exp-section-ws ${wsExp ? "is-open" : ""}`} aria-label={root ? basename(root) : "Workspace"}>
        <div className="exp-section-head">
          <button type="button" className="exp-section-toggle" aria-expanded={wsExp} onClick={() => setWsExp((v) => !v)}>
            <ChevronRight size={14} strokeWidth={1.7} className={`tree-chev ${wsExp ? "is-open" : ""}`} aria-hidden />
            <span className="exp-section-title">{root ? basename(root) : "No Folder"}</span>
          </button>
          {root && (
            <div className="exp-section-actions">
              <IconButton label={tl("Berkas baru")} keys="Mod+N" onClick={() => void A.newFile(selectedTreePath)}>
                <FilePlus2 size={14} strokeWidth={1.5} />
              </IconButton>
              <IconButton label={tl("Folder baru")} onClick={() => void A.newFolder(selectedTreePath)}>
                <FolderPlus size={14} strokeWidth={1.5} />
              </IconButton>
              <IconButton label={tl("Muat ulang")} onClick={() => void A.refreshTree()}>
                <RefreshCw size={13} strokeWidth={1.5} />
              </IconButton>
              <IconButton label={tl("Tutup semua folder")} onClick={() => setState({ expanded: Object.fromEntries(A.workspaceRoots().map((r) => [r, true])), selectedTreePath: null })}>
                <ListCollapse size={14} strokeWidth={1.5} />
              </IconButton>
            </div>
          )}
        </div>
        {wsExp && <FileTree indentGuides />}
      </section>

      {showOutline && (
        <section className={`exp-section exp-section-outline ${outlineExp ? "is-open" : ""}`} aria-label="Outline">
          <button type="button" className="exp-section-head" aria-expanded={outlineExp} onClick={() => setOutlineExp((v) => !v)}>
            <ChevronRight size={14} strokeWidth={1.7} className={`tree-chev ${outlineExp ? "is-open" : ""}`} aria-hidden />
            <span className="exp-section-title">Outline</span>
          </button>
          {outlineExp && (
            <div className="exp-outline-body">
              <Outline />
            </div>
          )}
        </section>
      )}

      {showTimeline && (
        <section className={`exp-section exp-section-timeline ${timelineExp ? "is-open" : ""}`} aria-label="Timeline">
          <button type="button" className="exp-section-head" aria-expanded={timelineExp} onClick={() => setTimelineExp((v) => !v)}>
            <ChevronRight size={14} strokeWidth={1.7} className={`tree-chev ${timelineExp ? "is-open" : ""}`} aria-hidden />
            <span className="exp-section-title">Timeline</span>
          </button>
          {timelineExp && (
            <TimelineBody
              activePath={curTab && curTab.kind === "text" ? curTab.id : null}
              root={root}
              isRepo={gitIsRepo}
            />
          )}
        </section>
      )}
    </div>
  );
}
