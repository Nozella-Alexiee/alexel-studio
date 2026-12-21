import { ChevronRight, FilePlus2, FolderPlus, ListCollapse, RefreshCw } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as A from "../app/actions";
import { FileIcon, FolderIcon } from "../components/FileIcon";
import { openMenu } from "../components/Overlays";
import { IconButton } from "../components/ui";
import { hostCall } from "../exthost/client";
import { useExtHost } from "../exthost/state";
import { basename, dirname, isInside } from "../lib/paths";
import type { FileEntry } from "../lib/types";
import { activeTabId, getState, setState, useStore } from "../state/store";
import { fileManagerName } from "../lib/keys";
import { isMac } from "../lib/ipc";
import { tl } from "../i18n";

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
  onFocusRow,
  renaming,
  onStartRename,
  onEndRename,
}: {
  row: Row;
  active: boolean;
  focused: boolean;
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
      style={{ paddingLeft: 8 + depth * 14 }}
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
      {entry.is_dir ? <ChevronRight size={13} className={`tree-chev ${open ? "is-open" : ""}`} aria-hidden /> : <span className="tree-chev-space" />}
      {entry.is_dir ? <FolderIcon name={entry.name} open={open} /> : <FileIcon filename={entry.name} size={15} />}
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

export function FileTree() {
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
