import { Suspense, lazy, useEffect } from "react";
import * as A from "./app/actions";
import { handleGlobalKey } from "./app/commands";
import * as docs from "./editor/documents";
import { openEditorMenu } from "./editor/editorMenu";
import { loadExtensions } from "./extensions/registry";
import { flushPersist, restoreAll, whenRestored } from "./app/persist";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { designById } from "./design/designs";
import { ContextMenuHost, DialogHost, Toasts } from "./components/Overlays";
import { TourHost } from "./components/Tour";
import { api, call, cancelWindowClose, confirmWindowClose, errMsg, on, pathForFile } from "./lib/ipc";
import { afterFirstPaint, markFirstPaint } from "./lib/idle";
import { CommandPalette } from "./panels/CommandPalette";
import { QuickPickHost } from "./panels/QuickPick";
import { ask, getState, isSaver, setState, toast, useStore } from "./state/store";
import { tl } from "./i18n";

const AuroraShell = lazy(() => import("./shells/AuroraShell"));
const ZenShell = lazy(() => import("./shells/ZenShell"));
const ControlShell = lazy(() => import("./shells/ControlShell"));
const StudioShell = lazy(() => import("./shells/StudioShell"));
const CommitViewHost = lazy(() => import("./panels/CommitView").then((m) => ({ default: m.CommitViewHost })));
const CompareModal = lazy(() => import("./panels/compare").then((m) => ({ default: m.CompareModal })));
const SnapshotDialog = lazy(() => import("./panels/SnapshotDialog").then((m) => ({ default: m.SnapshotDialog })));
const SecurityCenter = lazy(() => import("./panels/SecurityCenter").then((m) => ({ default: m.SecurityCenter })));
const LiveShareModal = lazy(() => import("./panels/LiveShareModal"));
const IdeDiffHost = lazy(() => import("./panels/IdeDiff").then((m) => ({ default: m.IdeDiffHost })));
const SnippetManagerModal = lazy(() => import("./panels/SnippetManagerModal").then((m) => ({ default: m.SnippetManagerModal })));
const TypeHierarchyView = lazy(() => import("./panels/TypeHierarchyView").then((m) => ({ default: m.TypeHierarchyView })));

let booted = false;
let closingWindow = false;
const loadedDesignFonts = new Set<string>();

/** Lazily load non-default @fontsource bundles only when a design referencing them is active. */
export function loadDesignFonts(design: string): void {
  if (loadedDesignFonts.has(design)) return;
  loadedDesignFonts.add(design);
  if (design === "antartika") {
    void import("@fontsource-variable/nunito");
  } else if (design === "tuxedo") {
    void import("@fontsource-variable/space-grotesk");
    void import("@fontsource/ibm-plex-mono/latin-400.css");
    void import("@fontsource/ibm-plex-mono/latin-500.css");
  } else if (design === "kawanan") {
    void import("@fontsource-variable/nunito");
    void import("@fontsource-variable/fira-code");
    void import("@fontsource-variable/fredoka");
  }
}

export async function handleWindowCloseRequested(): Promise<boolean> {
  if (closingWindow) return false;
  closingWindow = true;
  let confirmed = false;
  try {
    const running = getState().terminals.filter((t) => t.status === "running" && t.kind !== "shell");
    if (running.length) {
      const r = await ask({
        kind: "confirm",
        title: tl("{n} proses masih berjalan", { n: running.length }),
        message: tl("{list} akan dihentikan.", { list: running.map((t) => t.title).join(", ") }),
        okLabel: tl("Hentikan & keluar"),
        danger: true,
      });
      if (r !== true) return false;
    }
    const dirty = Object.values(getState().tabs).filter((t) => t.dirty);
    if (dirty.length && !(await A.closeAllTabs())) return false;
    await flushPersist();
    confirmed = true;
    await confirmWindowClose();
    return true;
  } finally {
    if (!confirmed) void cancelWindowClose();
    closingWindow = false;
  }
}

function useBackgroundTasks() {
  useEffect(() => {
    const cancelPaint = afterFirstPaint(() => {
      markFirstPaint();
    }, 500);
    let mounted = true;
    let updateTimer = 0;
    // StrictMode menjalankan effect dua kali di dev; pemulihan sesi cukup sekali.
    if (!booted) {
      booted = true;
      void restoreAll()
        .catch(() => {
          setState({ ready: true });
        })
        .then(() => {
          afterFirstPaint(() => {
            void loadExtensions().then(() => import("./exthost/boot")).then((b) => b.bootExtHost());
            void import("./ide/ide").then((m) => m.bootIde());
          }, 1200);
          // Cek pembaruan sekali sehari (bisa dimatikan di Pengaturan atau saat mode offline).
          try {
            const last = Number(localStorage.getItem("as.updateChecked") || 0);
            const s = getState().settings;
            if (mounted && s.updateCheck && !s.extOfflineMode && Date.now() - last > 86_400_000) {
              localStorage.setItem("as.updateChecked", String(Date.now()));
              updateTimer = window.setTimeout(() => {
                if (!getState().settings.extOfflineMode) void A.checkForUpdates(false);
              }, 8000);
            }
          } catch {
            /* localStorage tidak tersedia */
          }
        });
    }

    window.addEventListener("keydown", handleGlobalKey, true);
    // Cegah menu konteks bawaan WebKit (Reload, Inspect) di luar elemen yang punya menu sendiri.
    const onCtx = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement ?? null;
      if (!el) return;
      // Main CodeEditor: custom IDE context menu (sync so currentTarget & live DOM stay valid).
      const editorEl = el.closest(".code-host .monaco-editor, .code-host .cm-editor");
      if (editorEl) {
        if (openEditorMenu(e, editorEl)) {
          e.preventDefault();
          return;
        }
      }
      if (el.closest(".selectable")) {
        void import("./components/textMenu").then((m) => m.openTextMenu(e));
        e.preventDefault();
        return;
      }
      if (!el.closest("input, textarea, .monaco-editor, .cm-content, .xterm, .md-preview, .chat-md")) e.preventDefault();
    };
    window.addEventListener("contextmenu", onCtx);
    void import("./app/menus").then((m) => m.initMenus());

    const offs: Promise<() => void>[] = [];
    offs.push(on<{ root: string; paths: string[]; git: boolean }>("fs-changed", (p) => p.root === getState().root && void A.onFsChanged(p.paths, p.git)));

    // Status baterai untuk mode hemat daya otomatis.
    let powerTimer = 0;
    const pollPower = async () => {
      if (!mounted) return;
      const prevSaver = isSaver();
      try {
        const p = await api.power();
        if (!mounted) return;
        setState({ power: p });
      } catch {
        /* bukan MacBook / pmset tidak tersedia */
      }
      if (!mounted) return;
      const saver = isSaver();
      document.documentElement.dataset.power = saver ? "saver" : "normal";
      if (saver !== prevSaver) {
        docs.applyEditorSettings();
        const root = getState().root;
        if (root) void api.watch(root, saver ? 1500 : 300, getState().extraRoots).catch(() => {});
      }
      powerTimer = window.setTimeout(pollPower, saver ? 120_000 : 60_000);
    };
    const cancelPower = afterFirstPaint(() => {
      void pollPower();
    }, 1000);
    // Simpan otomatis "saat pindah": tab lain dibuka atau jendela kehilangan fokus.
    const saveDirty = (only?: string | null) => {
      if (getState().settings.autoSave !== "focus") return;
      for (const t of Object.values(getState().tabs)) if (t.dirty && t.kind === "text" && (!only || t.id === only)) void docs.saveDocument(t.id, { quiet: true });
    };
    const onBlur = () => saveDirty();
    window.addEventListener("blur", onBlur);
    const unsub = useStore.subscribe((s, p) => {
      if (s.settings === p.settings && s.groups === p.groups && s.focusedGroup === p.focusedGroup) return;
      if (s.settings.powerMode !== p.settings.powerMode) {
        clearTimeout(powerTimer);
        void pollPower();
      }
      const prevActive = p.groups[p.focusedGroup]?.active;
      if (prevActive && prevActive !== s.groups[s.focusedGroup]?.active) saveDirty(prevActive);
    });

    // Jangan kehilangan editan saat jendela ditutup (⌘Q / tombol merah).
    // Main process menahan penutupan dan bertanya ke sini dulu.
    offs.push(on("window-close-requested", () => void handleWindowCloseRequested()));
    // Dibuka dari Finder ("Open With"), dock, atau baris perintah.
    offs.push(
      on<{ path: string }>("open-path", async ({ path }) => {
        await whenRestored();
        if (await call<boolean>("path_is_dir", { path }).catch(() => false)) await A.openProject(path);
        else if (/\.code-workspace$/i.test(path)) await A.openWorkspaceFile(path);
        else await A.openFile(path);
      })
    );
    offs.push(
      on<{ uri: string }>("liveshare-open-uri", ({ uri }) => {
        if (!uri) return;
        setState({ liveShareOpen: true });
        toast(tl("Tautan Live Share diterima."), "info");
      })
    );
    offs.push(
      on<{ sessionId?: string; method?: string; params?: { reason?: string } }>("remote-server-event", (ev) => {
        if (ev?.method === "daemon.disconnected") {
          toast(ev.params?.reason ? tl("Koneksi Remote Server terputus: {reason}", { reason: ev.params.reason }) : tl("Koneksi Remote Server terputus."), "error");
        }
      })
    );
    offs.push(
      on<{ pct?: number }>("update-progress", (p) => {
        if (p?.pct === 100) toast(tl("Pembaruan siap dipasang."), "success");
      })
    );

    // Seret folder/berkas dari Finder ke jendela (tree internal memakai tipe data lain).
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    const onDrop = async (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      for (const f of [...(e.dataTransfer.files ?? [])]) {
        const p = pathForFile(f);
        if (!p) continue;
        if (await call<boolean>("path_is_dir", { path: p }).catch(() => false)) {
          await A.openProject(p);
          break;
        }
        try {
          await A.openFile(p);
        } catch (err) {
          toast(errMsg(err), "error");
        }
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    const offClose = () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };

    return () => {
      mounted = false;
      clearTimeout(updateTimer);
      cancelPaint();
      cancelPower();
      window.removeEventListener("keydown", handleGlobalKey, true);
      window.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("blur", onBlur);
      offs.forEach((o) => void o.then((f) => f()));
      clearTimeout(powerTimer);
      unsub();
      offClose();
    };
  }, []);
}

export default function App() {
  useBackgroundTasks();
  const ready = useStore((s) => s.ready);
  const design = useStore((s) => s.settings.design);
  useEffect(() => {
    loadDesignFonts(design);
  }, [design]);
  const compare = useStore((s) => !!s.compare);
  const snapshot = useStore((s) => s.snapshotOpen);
  const securityCenter = useStore((s) => s.securityCenterOpen);
  const liveShareOpen = useStore((s) => s.liveShareOpen);
  const ideDiff = useStore((s) => !!s.ideDiff);
  const shell = designById(design).shell;
  const Shell = shell === "studio" ? StudioShell : shell === "zen" ? ZenShell : shell === "control" ? ControlShell : AuroraShell;
  return (
    <>
      {ready ? (
        <ErrorBoundary label={tl("Tampilan mengalami error")} onReset={() => A.resetLayout()}>
          <Suspense fallback={<div className="boot" />}>
            <Shell />
          </Suspense>
        </ErrorBoundary>
      ) : (
        <div className="boot" aria-busy="true" />
      )}
      <CommandPalette />
      <QuickPickHost />
      <ErrorBoundary label={tl("Dialog mengalami error")}>
        <Suspense fallback={null}>
          {ideDiff && <IdeDiffHost />}
          {compare && <CompareModal />}
          <CommitViewHost />
          {snapshot && <SnapshotDialog />}
          {securityCenter && <SecurityCenter />}
          {liveShareOpen && <LiveShareModal />}
          <SnippetManagerModal />
          <TypeHierarchyView />
        </Suspense>
      </ErrorBoundary>
      <DialogHost />
      <ContextMenuHost />
      <Toasts />
      <TourHost />
    </>
  );
}
