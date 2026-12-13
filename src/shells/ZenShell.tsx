// Desain B — Zen Paper: terang hangat, tanpa activity bar & tab bar. Navigator di kiri
// (berkas terbuka, ringkasan simbol, tree), satu kolom fokus, omnibar di bawah.

import { Boxes, Bug, ChevronDown, Database, FlaskConical, ListTree, PanelLeft, Send, Server, ChevronRight, Columns2, Files, Layers, GitBranch, Play, Puzzle, Search, Settings, TerminalSquare, X, Focus, ListTodo } from "lucide-react";
import { ActiveAgentIcon } from "../components/AgentIcon";
import { Suspense, lazy, useState, type ReactNode } from "react";
import * as A from "../app/actions";
import { openPalette } from "../app/commands";
import { runActiveFile } from "../app/run";
import { FileIcon } from "../components/FileIcon";
import { NoziBrand, NoziProcesses, usePenguinVariant } from "../components/PenguinMascot";
import { MenuHamburger } from "../components/MenuBar";
import { OverflowTabs, type OverflowTabItem } from "../components/OverflowTabs";
import { PreviewToggle } from "../editor/EditorGroup";
import { IconButton, Kbd } from "../components/ui";
import { basename, relative } from "../lib/paths";
import { PanelContent, PanelTabs } from "../panels/BottomPanel";
const Outline = lazy(() => import("../panels/OutlinePanel").then((m) => ({ default: m.Outline })));
import { FileTree } from "../panels/Explorer";
import { activeTab, isFileTab, setLayout, setState, useStore, type SideView } from "../state/store";
import { EditorGroups, RightContent, SideContent, SideResizer, StatusBar, openProjectMenu, useFitLayout, useIsCompactViewport } from "./common";
import { prettyKeys } from "../lib/keys";
import { tl } from "../i18n";
import { ContainerIcon, ExtContainerTabs, useHasVisibleRightExtContainers, useSidebarContainers } from "../panels/ExtContainerTabs";
import { useTests } from "../exthost/tests";

function Section({ title, children, defaultOpen = true, action }: { title: string; children: ReactNode; defaultOpen?: boolean; action?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="zen-sec">
      <div className="zen-sec-head">
        <button className="zen-sec-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {title}
        </button>
        {action}
      </div>
      {open && children}
    </section>
  );
}

function OpenFiles() {
  const groups = useStore((s) => s.groups);
  const tabs = useStore((s) => s.tabs);
  const focused = useStore((s) => s.focusedGroup);
  const ids = [...new Set(groups.flatMap((g) => g.tabs))];
  const active = groups[focused]?.active;
  if (!ids.length) return <div className="hint pad-x">{tl("Belum ada. Tekan {keys}.", { keys: prettyKeys("Mod+P") })}</div>;
  return (
    <ul className="zen-open">
      {ids.map((id) => {
        const t = tabs[id];
        if (!t) return null;
        const gIdx = groups.findIndex((g) => g.tabs.includes(id));
        const groupIdx = gIdx >= 0 ? gIdx : focused;
        return (
          <li key={id} className={`zen-item ${id === active ? "is-on" : ""} ${t.dirty ? "is-dirty" : ""}`}>
            <button
              type="button"
              className="zen-item-btn"
              onClick={() => A.activateTab(id, groupIdx)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  A.activateTab(id, groupIdx);
                }
              }}
            >
              <FileIcon filename={t.name} size={14} />
              <span className="zen-name">{t.name}</span>
            </button>
            <button
              type="button"
              className="zen-x"
              aria-label={tl("Tutup {name}", { name: t.name })}
              onClick={() => void A.closeTab(id, groupIdx)}
            >
              {t.dirty ? <span className="tab-dot" /> : <X size={12} />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export default function ZenShell() {
  const l = useFitLayout(0);
  const mobile = useIsCompactViewport(640);
  const hasVisibleRightViews = useHasVisibleRightExtContainers(false);
  const sideContainers = useSidebarContainers();
  const root = useStore((s) => s.root);
  const hasTests = useTests((s) => s.controllers.length > 0) || Boolean(root);
  const tab = useStore((s) => activeTab(s));
  const git = useStore((s) => s.git);
  const split = useStore((s) => s.groups.length > 1);
  const penguin = usePenguinVariant();
  const rel = tab && isFileTab(tab.kind) ? relative(root ?? "", tab.id) : tab?.name;
  const navItems: OverflowTabItem<SideView>[] = [
    { id: "files", label: <Files size={14} />, icon: <Files size={14} />, textLabel: "Navigator" },
    { id: "search", label: <Search size={14} />, icon: <Search size={14} />, textLabel: tl("Cari") },
    { id: "git", label: <GitBranch size={14} />, icon: <GitBranch size={14} />, textLabel: "Git", badge: git?.files.length || undefined },
    { id: "todo", label: <ListTodo size={14} />, icon: <ListTodo size={14} />, textLabel: "TODO" },
    { id: "run", label: <Bug size={14} />, icon: <Bug size={14} />, textLabel: "Run & Debug" },
    { id: "db", label: <Database size={14} />, icon: <Database size={14} />, textLabel: tl("Database") },
    { id: "api", label: <Send size={14} />, icon: <Send size={14} />, textLabel: "API" },
    { id: "docker", label: <Boxes size={14} />, icon: <Boxes size={14} />, textLabel: "Docker" },
    { id: "remote", label: <Server size={14} />, icon: <Server size={14} />, textLabel: "Remote SSH" },
    { id: "ext", label: <Puzzle size={14} />, icon: <Puzzle size={14} />, textLabel: tl("Ekstensi") },
    { id: "outline", label: <ListTree size={14} />, icon: <ListTree size={14} />, textLabel: tl("Outline (struktur berkas)") },
    ...(hasTests ? [{ id: "tests" as SideView, label: <FlaskConical size={14} />, icon: <FlaskConical size={14} />, textLabel: "Tests" }] : []),
    ...sideContainers.map((c) => ({
      id: `ext:${c.id}` as SideView,
      label: <ContainerIcon c={c} size={14} />,
      icon: <ContainerIcon c={c} size={14} />,
      textLabel: c.title,
    })),
  ];

  return (
    <div className="shell shell-zen">
      <header className="titlebar">
        <div className="traffic-space" />
        <MenuHamburger />
        <NoziBrand />
        <div className="zen-crumb">
          <button className="zen-root" onClick={openProjectMenu} title={tl("Ganti project")} aria-haspopup="menu">
            {root ? basename(root) : tl("Buka project")}
          </button>
          {rel && (
            <>
              <span className="zen-slash">/</span>
              <b>{rel}</b>
              {tab?.dirty && <span className="zen-live" aria-label={tl("belum disimpan")}>●</span>}
            </>
          )}
        </div>
        <div className="titlebar-actions">
          <IconButton label="Navigator" keys="Mod+B" active={l.sidebar} onClick={() => A.toggleSidebar()}>
            <PanelLeft size={15} />
          </IconButton>
          {/* Zen menyembunyikan tab strip, jadi pratinjau Markdown/HTML dan belah editor dipasang di sini. */}
          {tab && <PreviewToggle tab={tab} />}
          <IconButton label={tl("Belah editor")} keys="Mod+\" active={split} onClick={A.splitEditor}>
            <Columns2 size={15} />
          </IconButton>
          <button className="tbtn tone-run" onClick={() => void runActiveFile()} title={`${tl("Jalankan")} (${prettyKeys("Mod+R")})`} aria-label={tl("Jalankan")}>
            <Play size={14} aria-hidden /> <span className="tbtn-label">{tl("Jalankan")}</span>
          </button>
          <button className={`tbtn ${l.panel ? "is-on" : ""}`} onClick={() => A.togglePanel("terminal")} title={`Terminal (${prettyKeys("Ctrl+`")})`} aria-label="Terminal" aria-pressed={l.panel}>
            <TerminalSquare size={14} aria-hidden /> <span className="tbtn-label">Terminal</span>
          </button>
          <button className={`tbtn ${l.right ? "is-on" : ""}`} onClick={() => A.toggleRight("claude")} title={`${tl("Agen AI")} (${prettyKeys("Mod+Alt+B")})`} aria-label={tl("Agen AI")} aria-pressed={l.right}>
            <ActiveAgentIcon size={16} /> <span className="tbtn-label">{tl("Agen AI")}</span>
          </button>
          {hasVisibleRightViews && (
            <IconButton label={tl("Tampilan ekstensi")} active={l.right && l.rightView === "extviews"} onClick={() => A.toggleRight("extviews")}>
              <Layers size={15} />
            </IconButton>
          )}
          <IconButton label={tl("Pengaturan")} keys="Mod+," onClick={() => A.openSettings()}>
            <Settings size={15} />
          </IconButton>
          <IconButton
            label={tl("Mode fokus")}
            active={!l.sidebar && !l.right}
            onClick={() => {
              const narrow = typeof window !== "undefined" && window.innerWidth < 960;
              if (!l.sidebar && !l.right) {
                if (narrow) setState({ narrowPanel: "side" });
                else setLayout({ sidebar: true });
              } else {
                if (narrow) setState({ narrowPanel: "none" });
                setLayout({ ...(narrow ? {} : { sidebar: false, right: false }), panel: false });
              }
            }}
          >
            <Focus size={15} />
          </IconButton>
        </div>
      </header>

      <div className="shell-body" style={{ gridTemplateColumns: `${l.sidebar && !mobile ? `${l.sidebarW}px 1px` : ""} minmax(0,1fr) ${l.right && !mobile ? `1px ${l.rightW}px` : ""}` }}>
        {l.sidebar && (
          <>
            <aside className="zen-nav" aria-label="Navigator">
              <OverflowTabs<SideView>
                ariaLabel="Navigator"
                value={l.sideView}
                onChange={(v) => setLayout({ sideView: v })}
                items={navItems}
                maxPrimary={5}
                compact
                className="zen-nav-tabs"
              />
              <div className="side-scroll">
                {l.sideView === "files" ? (
                  <>
                    <Section title={tl("Terbuka")}>
                      <OpenFiles />
                    </Section>
                    <Section title={tl("Ringkasan")}>
                      <Suspense fallback={null}>
                        <Outline />
                      </Suspense>
                    </Section>
                    <Section title={tl("Berkas")} defaultOpen={!!root}>
                      <FileTree />
                    </Section>
                    {penguin && (
                      <Section title="Kawanan">
                        <NoziProcesses />
                      </Section>
                    )}
                  </>
                ) : (
                  <SideContent />
                )}
              </div>
            </aside>
            {!mobile && <SideResizer side="left" />}
          </>
        )}

        <main className="main zen-main has-omnibar">
          <div className="zen-column">
            <EditorGroups tabs={split} breadcrumb={false} />
          </div>
          {l.panel && (
            <>
              <SideResizer side="bottom" />
              <div className="zen-drawer" style={{ height: l.panelH }}>
                <div className="panel-head">
                  <PanelTabs />
                  <span className="spacer" />
                  <IconButton label={tl("Tutup")} onClick={() => A.togglePanel()}>
                    <X size={14} />
                  </IconButton>
                </div>
                <PanelContent />
              </div>
            </>
          )}
          <button className="omnibar" onClick={() => openPalette("")}>
            <TerminalSquare size={15} aria-hidden />
            <span>{tl("Tanya agen AI (?), jalankan perintah (>), atau buka berkas…")}</span>
            <Kbd keys="Mod+K" />
          </button>
        </main>

        {l.right && (
          <>
            {!mobile && <SideResizer side="right" />}
            <aside className="right-panel zen-chat" aria-label={tl("Agen AI")}>
              {(hasVisibleRightViews || l.rightView !== "claude") && (
                <div className="ctl-right-tabs" role="tablist">
                  <button role="tab" aria-selected={l.rightView === "claude"} className={l.rightView === "claude" ? "is-on" : ""} onClick={() => setLayout({ rightView: "claude" })}>
                    <ActiveAgentIcon size={13} /> <span>AI</span>
                  </button>
                  <ExtContainerTabs />
                  {l.rightView === "git" && (
                    <button role="tab" aria-selected={true} className="is-on" onClick={() => setLayout({ rightView: "git" })}>
                      GIT
                    </button>
                  )}
                </div>
              )}
              <RightContent />
            </aside>
          </>
        )}
      </div>
      <StatusBar variant="zen" />
    </div>
  );
}
