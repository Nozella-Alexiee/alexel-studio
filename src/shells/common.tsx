import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Bell, Braces, ChevronsLeftRight, Cpu, GitBranch, Leaf, Palette, Play, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { trustCurrentWorkspace } from "../app/workspaceTrust";
import { useDebug } from "../debug/state";
import React, { Suspense, lazy, useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as A from "../app/actions";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { NoziStatus } from "../components/PenguinMascot";
import { openMenu } from "../components/Overlays";
import { Resizer, Spinner } from "../components/ui";
import { DESIGNS, designById } from "../design/designs";
import { EditorActions, EditorBody, TabStrip } from "../editor/EditorGroup";
import { useCursor } from "../editor/cursorStore";
import * as docs from "../editor/documents";
import { api, isDemo } from "../lib/ipc";
import { basename, dirname, shortenHome } from "../lib/paths";
import type { Footprint } from "../lib/types";
import { ExplorerHeader, ExplorerSidebar, FileTree } from "../panels/Explorer";
import { activeTab, clearNotifications, getState, isSaver, markNotificationsRead, setLayout, setState, useLayout, useSaver, useStore, type Layout } from "../state/store";
import { tl } from "../i18n";
import { ExtStatusItems } from "../exthost/StatusItems";

const SearchPanel = lazy(() => import("../panels/SearchPanel"));
const GitPanel = lazy(() => import("../panels/GitPanel"));
const ExtensionsPanel = lazy(() => import("../panels/ExtensionsPanel"));
const ExtViewsPanel = lazy(() => import("../panels/ExtViews"));
const TestsPanel = lazy(() => import("../panels/TestsPanel"));
const DatabasePanel = lazy(() => import("../db/DatabasePanel"));
const ApiPanel = lazy(() => import("../http/ApiPanel"));
const DockerPanel = lazy(() => import("../docker/DockerPanel"));
const RemotePanel = lazy(() => import("../remote/RemotePanel"));
const OutlinePanel = lazy(() => import("../panels/OutlinePanel"));
const RunView = lazy(() => import("../panels/RunView"));
const TodoSide = lazy(() => import("../panels/BottomPanels").then((m) => ({ default: m.TodoPanel })));
const DebugToolbar = lazy(() => import("../components/DebugToolbar").then((m) => ({ default: m.DebugToolbar })));

function LazyDebugToolbar() {
  const active = useDebug((s) => s.status !== "idle" && s.status !== "stopped");
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <DebugToolbar />
    </Suspense>
  );
}

export const Loading = () => (
  <div className="pad">
    <Spinner />
  </div>
);

/** Satu atau dua grup editor berdampingan. */
export function EditorGroups({ tabs = true, breadcrumb = true }: { tabs?: boolean; breadcrumb?: boolean }) {
  const count = useStore((s) => s.groups.length);
  const focused = useStore((s) => s.focusedGroup);
  const [split, setSplit] = useState(50);
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className="editor-groups" style={{ gridTemplateColumns: count > 1 ? `${split}% 4px minmax(0,1fr)` : "minmax(0,1fr)" }}>
      <LazyDebugToolbar />
      {Array.from({ length: count }, (_, g) => (
        <React.Fragment key={g}>
          {g === 1 && (
            <Resizer
              axis="x"
              value={split}
              min={20}
              max={80}
              scale={() => (ref.current?.clientWidth || window.innerWidth || 1000) / 100}
              onChange={(v) => setSplit(v)}
              className="group-resizer"
            />
          )}
          <div className={`editor-group ${count > 1 && focused === g ? "is-focused" : ""}`} onMouseDown={() => focused !== g && setState({ focusedGroup: g })}>
            {tabs && <TabStrip group={g} extra={<EditorActions group={g} />} />}
            <ErrorBoundary label={tl("Editor mengalami error")}>
              <EditorBody group={g} breadcrumb={breadcrumb} />
            </ErrorBoundary>
          </div>
        </React.Fragment>
      ))}
    </div>
  );
}

export function SideContent({ studio = false }: { studio?: boolean } = {}) {
  const layout = useLayout();
  return (
    <ErrorBoundary>
    <Suspense fallback={<Loading />}>
      {layout.sideView === "files" &&
        (studio ? (
          <ExplorerSidebar />
        ) : (
          <>
            <ExplorerHeader />
            <FileTree />
          </>
        ))}
      {layout.sideView === "search" && <SearchPanel />}
      {layout.sideView === "git" && <GitPanel />}
      {layout.sideView === "todo" && <TodoSide />}
      {layout.sideView === "ext" && <ExtensionsPanel />}
      {layout.sideView === "exviews" && <ExtViewsPanel />}
      {layout.sideView === "outline" && <OutlinePanel />}
      {layout.sideView === "run" && <RunView />}
      {layout.sideView === "tests" && <TestsPanel />}
      {layout.sideView === "db" && <DatabasePanel />}
      {layout.sideView === "api" && <ApiPanel />}
      {layout.sideView === "docker" && <DockerPanel />}
      {layout.sideView === "remote" && <RemotePanel />}
      {layout.sideView.startsWith("ext:") && <ExtViewsPanel containerId={layout.sideView.slice(4)} />}
    </Suspense>
    </ErrorBoundary>
  );
}

/** `allExt`: semua wadah tampilan ekstensi di kanan (desain tanpa rail ikon per ekstensi). */
export function RightContent({ allExt = false }: { allExt?: boolean }) {
  const layout = useLayout();
  return (
    <ErrorBoundary>
      <Suspense fallback={<Loading />}>{layout.rightView === "git" ? <GitPanel /> : <ExtViewsPanel all={allExt} />}</Suspense>
    </ErrorBoundary>
  );
}

/** Lebar jendela, diperbarui saat di-resize. */
function useWindowWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    let prev = window.innerWidth;
    const on = () => {
      const next = window.innerWidth;
      // Clear stale mobile/narrow panel overrides whenever crossing the desktop breakpoint
      // so resizing 1440 -> 390 never unexpectedly pops open an old narrow panel.
      if ((next >= 960 || (prev >= 960 && next < 960)) && getState().narrowPanel !== null) {
        setState({ narrowPanel: null });
      }
      prev = next;
      setW(next);
    };
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

/** True on mobile/compact widths where side/right panels overlay `<main>` as drawers. */
export function useIsCompactViewport(maxWidth = 640) {
  return useWindowWidth() <= maxWidth;
}

/** Editor minimal selebar ini; sisanya dibagi ke sidebar & panel kanan. */
const MIN_EDITOR = 340;

/** Pure responsive layout computation; never mutates persisted Zustand state. */
export function computeFitLayout(
  l: Layout,
  w: number,
  rail: number,
  narrowPanel: "side" | "right" | "none" | null = null
): Layout {
  const clampSide = (v: number) => Math.max(170, Math.min(520, v));
  const clampRight = (v: number) => Math.max(240, Math.min(640, v));
  const avail = Math.max(0, w - rail - 1);

  if (w < 960) {
    // Narrow/mobile viewport: show at most one panel without overwriting desktop persistence.
    let showSide = false;
    let showRight = false;
    if (narrowPanel === "side") showSide = true;
    else if (narrowPanel === "right") showRight = true;
    else if (narrowPanel === "none") {
      showSide = false;
      showRight = false;
    } else if (w <= 640) {
      // Auto-collapse on mobile width until user explicitly opens a panel.
      showSide = false;
      showRight = false;
    } else if (l.sidebar && l.right) {
      showRight = true;
    } else {
      showSide = l.sidebar;
      showRight = l.right;
    }

    const minEditor = w < 520 ? 0 : Math.min(MIN_EDITOR, Math.floor(avail * 0.42));
    const maxPane = Math.max(0, avail - minEditor);
    const sideW = showSide ? Math.min(clampSide(l.sidebarW), maxPane) : clampSide(l.sidebarW);
    const rightW = showRight ? Math.min(clampRight(l.rightW), maxPane) : clampRight(l.rightW);

    return {
      ...l,
      sidebar: showSide && sideW > 0,
      right: showRight && rightW > 0,
      sidebarW: Math.round(sideW),
      rightW: Math.round(rightW),
    };
  }

  let showSide = l.sidebar;
  let showRight = l.right;
  let side = showSide ? clampSide(l.sidebarW) : 0;
  let right = showRight ? clampRight(l.rightW) : 0;
  const room = Math.max(0, w - rail - MIN_EDITOR);

  if (side + right > room) {
    if (showRight) right = Math.max(240, Math.min(right, room - side));
    if (side + right > room && showSide) side = Math.max(170, Math.min(side, room - right));
    if (side + right > room) {
      if (showSide && showRight) {
        showSide = false;
        side = 0;
        right = Math.min(clampRight(l.rightW), Math.max(0, room));
      }
      if (side + right > room) {
        showRight = false;
        right = 0;
        if (showSide) side = Math.min(side, Math.max(0, room));
      }
    }
  }

  return {
    ...l,
    sidebar: showSide,
    right: showRight,
    sidebarW: showSide ? Math.round(side) : clampSide(l.sidebarW),
    rightW: showRight ? Math.round(right) : clampRight(l.rightW),
  };
}

/**
 * Lebar sidebar/panel kanan yang benar-benar dipakai: ukuran tersimpan dikecilkan seperlunya agar
 * editor tetap terlihat di jendela sempit tanpa pernah merusak state layout tersimpan.
 */
export function useFitLayout(rail: number) {
  const l = useLayout();
  const w = useWindowWidth();
  const narrowPanel = useStore((s) => s.narrowPanel);
  useEffect(() => {
    if (w >= 960 && getState().narrowPanel !== null) {
      setState({ narrowPanel: null });
    }
  }, [w]);
  return computeFitLayout(l, w, rail, w >= 960 ? null : narrowPanel);
}

/** Resizer untuk sidebar kiri / panel kanan / panel bawah yang menyimpan ukuran ke layout desain aktif. */
export function SideResizer({ side }: { side: "left" | "right" | "bottom" }) {
  const l = useLayout();
  const w = useWindowWidth();
  const maxLeft = Math.min(520, Math.max(220, Math.round(w * 0.44)));
  const maxRight = Math.min(640, Math.max(280, Math.round(w * 0.54)));
  if (side === "left") return <Resizer axis="x" value={Math.min(l.sidebarW, maxLeft)} min={170} max={maxLeft} onChange={(v) => setLayout({ sidebarW: Math.max(170, Math.min(maxLeft, v)) })} />;
  if (side === "right") return <Resizer axis="x" value={Math.min(l.rightW, maxRight)} min={240} max={maxRight} invert onChange={(v) => setLayout({ rightW: Math.max(240, Math.min(maxRight, v)) })} />;
  return <Resizer axis="y" value={l.panelH} min={110} max={Math.round(window.innerHeight * 0.75)} invert onChange={(v) => setLayout({ panelH: v })} />;
}

function useFootprint(enabled: boolean) {
  const [fp, setFp] = useState<Footprint | null>(null);
  const saver = useSaver();
  useEffect(() => {
    if (!enabled) {
      setFp(null);
      return;
    }
    let alive = true;
    const tick = () => api.footprint().then((f) => alive && setFp((p) => (p && Math.abs(p.core_mb - f.core_mb) < 0.5 && Math.abs(p.cpu_percent - f.cpu_percent) < 1 ? p : f))).catch(() => {});
    tick();
    const t = setInterval(tick, saver ? 30000 : 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [saver, enabled]);
  return fp;
}

/** Menu ganti project: project terakhir, buka folder lain, tutup folder (kembali ke Welcome). */
export function openProjectMenu(e: React.MouseEvent) {
  const { root, recents } = useStore.getState();
  const others = recents.filter((r) => r !== root).slice(0, 8);
  openMenu(e, [
    ...others.map((r) => ({ label: basename(r) || r, keys: shortenHome(dirname(r)), run: () => void A.openProject(r) })),
    ...(others.length ? [{ label: "", separator: true }] : []),
    { label: tl("Buka folder…"), keys: "Mod+O", run: () => void A.openProjectDialog() },
    ...(root ? [{ label: tl("Tutup folder"), run: () => void A.closeProject() }] : []),
  ]);
}

export function DesignButton({ compact }: { compact?: boolean }) {
  const design = useStore((s) => s.settings.design);
  return (
    <button
      className="status-item sb-design"
      title={tl("Ganti desain")}
      aria-label={tl("Ganti desain")}
      onClick={(e) =>
        openMenu(
          e,
          DESIGNS.map((d) => ({ label: `${d.id === design ? "✓ " : ""}${d.name}`, run: () => A.setDesign(d.id) }))
        )
      }
    >
      <Palette size={12} aria-hidden />
      {!compact && designById(design).name}
    </button>
  );
}

const LANG_CHOICES: [string, string | null][] = [
  ["Otomatis (dari nama berkas)", null],
  ["Teks biasa", "txt"],
  ["JavaScript", "js"],
  ["TypeScript", "ts"],
  ["TypeScript (TSX)", "tsx"],
  ["JSON", "json"],
  ["HTML", "html"],
  ["CSS", "css"],
  ["SCSS", "scss"],
  ["Markdown", "md"],
  ["Python", "py"],
  ["Rust", "rs"],
  ["Go", "go"],
  ["PHP", "php"],
  ["Java", "java"],
  ["C", "c"],
  ["C++", "cpp"],
  ["SQL", "sql"],
  ["YAML", "yaml"],
  ["XML", "xml"],
  ["Shell", "sh"],
  ["Vue", "vue"],
];

function StatusCursor() {
  const cursor = useCursor();
  return (
    <span className="status-item sb-cursor">
      {tl("Ln {line}, Kol {col}", { line: cursor.line, col: cursor.col })}
      {cursor.sel > 0 && ` ${tl("({n} dipilih)", { n: cursor.sel })}`}
    </span>
  );
}

export function StatusBar({ variant }: { variant: "aurora" | "zen" | "control" | "studio" }) {
  const restricted = useStore((st) => st.restricted);
  const git = useStore((s) => s.git);
  const tab = useStore((s) => activeTab(s));
  const tabSize = useStore((s) => s.settings.tabSize);
  const counts = useStore((s) => {
    let e = 0;
    let w = 0;
    for (const l of Object.values(s.problems))
      for (const p of l) {
        if (p.severity === "error") e++;
        else w++;
      }
    return `${e}:${w}`;
  });
  const [errors, warnings] = counts.split(":").map(Number);
  const saver = useSaver();
  const running = useStore((s) => s.terminals.filter((t) => t.kind !== "shell" && t.status === "running").length);
  const showRes = useStore((s) => s.settings.showResources);
  const demoDismissed = useStore((s) => s.demoRibbonDismissed);
  const notifications = useStore((s) => s.notifications);
  const notificationsUnread = useStore((s) => s.notificationsUnread);
  const [notifOpen, setNotifOpen] = useState(false);
  const fp = useFootprint(showRes);
  useSyncExternalStore(docs.subscribeDocMeta, docs.getDocMetaVersion);
  const doc = tab?.kind === "text" ? docs.getDoc(tab.id) : null;
  const zen = variant === "zen";

  return (
    <footer className={`statusbar sb-${variant}`} role="contentinfo">
      {variant === "studio" && (
        <button
          type="button"
          className="status-item sb-remote"
          onClick={() => A.toggleSidebar("remote")}
          title="Remote SSH"
          aria-label="Remote SSH"
        >
          <ChevronsLeftRight size={13} strokeWidth={1.6} aria-hidden />
        </button>
      )}
      <NoziStatus />
      {git?.is_repo && (
        <button
          className="status-item sb-git"
          onClick={() => {
            if (variant === "control") return A.toggleRight("git");
            if (variant === "aurora") {
              const cur = getState().layouts[getState().settings.design];
              if (cur?.right && (cur.rightView === "git" || !cur.sidebar)) return A.toggleRight("git");
            }
            A.toggleSidebar("git");
          }}
          title={tl("Kontrol sumber")}
        >
          <GitBranch size={12} aria-hidden /> {git.branch}
          {git.files.length > 0 && <span className="sb-dirty">•{git.files.length}</span>}
          {git.ahead > 0 && (
            <span className="sb-sync">
              <ArrowUp size={10} aria-hidden />
              {git.ahead}
            </span>
          )}
          {git.behind > 0 && (
            <span className="sb-sync">
              <ArrowDown size={10} aria-hidden />
              {git.behind}
            </span>
          )}
        </button>
      )}
      <button
        className={`status-item ${errors ? "tone-danger-fg" : ""}`}
        onClick={() => A.togglePanel("problems")}
        title={tl("Masalah")}
        aria-label={tl("Masalah: {e} error, {w} peringatan", { e: errors, w: warnings })}
      >
        <AlertCircle size={12} aria-hidden /> {errors}
        {!zen && (
          <>
            <AlertTriangle size={12} aria-hidden className={warnings ? "tone-warning-fg" : ""} /> {warnings}
          </>
        )}
      </button>
      {running > 0 && (
        <button className="status-item tone-run" onClick={() => A.togglePanel("terminal")} title={tl("Proses berjalan")}>
          <Play size={11} aria-hidden /> {tl("{n} berjalan", { n: running })}
        </button>
      )}
      <ExtStatusItems side="left" />
      {restricted ? (
        <button className="status-item tone-warning-fg" onClick={trustCurrentWorkspace} title={tl("Folder belum dipercaya: ekstensi berkode dan task folder tidak dijalankan. Klik untuk mempercayai.")}>
          <ShieldAlert size={12} aria-hidden /> {tl("Mode terbatas")}
        </button>
      ) : (
        <button className="status-item sb-secondary" onClick={A.openSecurityCenter} title={tl("Pusat Keamanan & Kepercayaan")}>
          <ShieldCheck size={12} aria-hidden />
        </button>
      )}
      <span className="spacer" />
      <ExtStatusItems side="right" />
      {saver && (
        <button className="status-item tone-success-fg" onClick={() => A.openSettings()} title={tl("Mode hemat daya aktif")}>
          <Leaf size={12} aria-hidden /> {zen ? "" : tl("Hemat daya")}
        </button>
      )}
      {tab?.kind === "text" && (
        <>
          <StatusCursor />
          <button
            className="status-item sb-secondary"
            title={tl("Ukuran & jenis indentasi")}
            onClick={(e) => {
              const curTab = doc?.indent === "\t";
              const curSize = doc?.tabSize ?? (doc?.indent && doc.indent !== "\t" ? doc.indent.length : tabSize);
              openMenu(e, [
                ...([2, 4, 8] as const).map((n) => ({
                  label: `${!curTab && n === curSize ? "✓ " : ""}${tl("Spasi: {n}", { n })}`,
                  run: () => docs.setDocIndent(tab.id, n, true, false),
                })),
                ...([2, 4, 8] as const).map((n) => ({
                  label: `${curTab && n === curSize ? "✓ " : ""}${tl("Tab: {n}", { n })}`,
                  run: () => docs.setDocIndent(tab.id, n, false, false),
                })),
                { label: "", separator: true },
                { label: tl("Konversi indentasi ke Spasi"), run: () => docs.setDocIndent(tab.id, curSize, true, true) },
                { label: tl("Konversi indentasi ke Tab"), run: () => docs.setDocIndent(tab.id, curSize, false, true) },
              ]);
            }}
          >
            {doc?.indent === "\t" ? tl("Tab: {n}", { n: doc?.tabSize ?? tabSize }) : tl("Spasi: {n}", { n: doc?.tabSize ?? (doc?.indent ? doc.indent.length : tabSize) })}
          </button>
          <span className="status-item sb-secondary" title={tl("Encoding berkas")}>UTF-8</span>
          {doc && (
            <button
              className="status-item sb-secondary"
              title={tl("Akhir baris")}
              onClick={(e) =>
                openMenu(e, [
                  { label: `${doc.eol === "lf" ? "✓ " : ""}LF (macOS, Linux)`, run: () => docs.setDocEol(tab.id, "lf") },
                  { label: `${doc.eol === "crlf" ? "✓ " : ""}CRLF (Windows)`, run: () => docs.setDocEol(tab.id, "crlf") },
                ])
              }
            >
              {doc.eol === "crlf" ? "CRLF" : "LF"}
            </button>
          )}
          <button
            className="status-item sb-lang"
            title={`${tl("Bahasa: {lang}", { lang: tab.lang })}${doc?.lspName ? ` · ${tl("server bahasa {name}", { name: doc.lspName })}` : ""}. ${tl("Klik untuk mengganti.")}`}
            onClick={(e) => openMenu(e, LANG_CHOICES.map(([label, ext]) => ({ label: tl(label), run: () => docs.setDocLanguage(tab.id, ext) })))}
          >
            {variant === "studio" && <Braces size={12} strokeWidth={1.6} aria-hidden />}
            {tab.lang}
            {doc?.lspName && <span className="sb-lsp" aria-label={tl("Server bahasa aktif")} />}
          </button>
        </>
      )}
      {showRes && fp && (
        <span className="status-item sb-mem" title={`${tl("RAM total Alexel Studio {mb} MB", { mb: fp.core_mb })}${fp.processes ? ` ${tl("di {n} proses", { n: fp.processes })}` : ""}, CPU ${fp.cpu_percent}%.${isSaver() ? ` ${tl("(hemat daya)")}` : ""}`}>
          <Cpu size={12} aria-hidden /> {Math.round(fp.core_mb)} MB{!zen && ` · ${fp.cpu_percent}%`}
        </span>
      )}
      {isDemo && !demoDismissed && (
        <span className="demo-ribbon" role="status">
          <span>{tl("Pratinjau browser")}</span>
          <button
            type="button"
            className="demo-ribbon-x"
            aria-label={tl("Tutup")}
            onClick={() => setState({ demoRibbonDismissed: true })}
          >
            <X size={10} aria-hidden />
          </button>
        </span>
      )}
      {variant === "studio" && (
        <>
          <button
            type="button"
            className="status-item sb-notif"
            title="Notifications"
            aria-label="Notifications"
            aria-expanded={notifOpen}
            onClick={() => {
              setNotifOpen((v) => !v);
              markNotificationsRead();
            }}
          >
            <Bell size={12} strokeWidth={1.6} aria-hidden />
            {notificationsUnread > 0 && <span className="sb-notif-dot" aria-hidden />}
          </button>
          {notifOpen && (
            <div className="sb-notif-pop" role="dialog" aria-label="Notifications">
              <div className="sb-notif-head">
                <span>Notifications</span>
                {notifications.length > 0 && (
                  <button type="button" className="sb-notif-clear" onClick={clearNotifications}>
                    Clear
                  </button>
                )}
              </div>
              <div className="sb-notif-list">
                {notifications.length === 0 ? (
                  <div className="sb-notif-empty">No new notifications.</div>
                ) : (
                  notifications.map((n) => (
                    <div key={n.id} className="sb-notif-item">
                      <span>{n.text}</span>
                      <span className="sb-notif-time">{new Date(n.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      )}
      {variant !== "studio" && <DesignButton compact={zen} />}
    </footer>
  );
}
