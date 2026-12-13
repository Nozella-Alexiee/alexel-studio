// Desain A — Aurora Glass: gelap macOS, sidebar kaca dengan kartu workspace,
// palette di title bar, agen Claude di kanan, dock terminal melayang.

import { Boxes, Database, Files, FlaskConical, ListTodo, PanelLeft, Send, Server, Layers, Bug, Columns2, GitBranch, ListTree, PanelBottom, Play, Puzzle, Search, Settings } from "lucide-react";
import { ActiveAgentIcon } from "../components/AgentIcon";
import * as A from "../app/actions";
import { openPalette } from "../app/commands";
import { runActiveFile } from "../app/run";
import { NoziBrand, NoziPeek } from "../components/PenguinMascot";
import { MenuHamburger } from "../components/MenuBar";
import { OverflowTabs, type OverflowTabItem } from "../components/OverflowTabs";
import { IconButton, Kbd, Segmented } from "../components/ui";
import { basename } from "../lib/paths";
import { BottomPanel } from "../panels/BottomPanel";
import { setLayout, useStore, type SideView } from "../state/store";
import { EditorGroups, RightContent, SideContent, SideResizer, StatusBar, openProjectMenu, useFitLayout, useIsCompactViewport } from "./common";
import { tl } from "../i18n";
import { useTests } from "../exthost/tests";
import { ContainerIcon, useActiveContainer, useSidebarContainers, useVisibleExtContainers } from "../panels/ExtContainerTabs";

export default function AuroraShell() {
  const l = useFitLayout(0);
  const mobile = useIsCompactViewport(640);
  const visibleRightContainers = useVisibleExtContainers(false);
  const sideContainers = useSidebarContainers();
  const root = useStore((s) => s.root);
  const hasTests = useTests((s) => s.controllers.length > 0) || Boolean(root);
  const activeContainer = useActiveContainer(false);
  const rightContainers =
    l.rightView === "extviews" && activeContainer && !visibleRightContainers.some((c) => c.id === activeContainer.id)
      ? [...visibleRightContainers, activeContainer]
      : visibleRightContainers;
  const git = useStore((s) => s.git);
  const split = useStore((s) => s.groups.length > 1);
  const name = root ? basename(root) : undefined;
  const sideItems: OverflowTabItem<SideView>[] = [
    { id: "files", label: tl("Berkas"), textLabel: tl("Berkas"), icon: <Files size={13} /> },
    { id: "git", label: "Git", textLabel: "Git", icon: <GitBranch size={13} />, badge: git?.files.length || undefined },
    { id: "search", label: tl("Cari"), textLabel: tl("Cari"), icon: <Search size={13} /> },
    { id: "todo", label: "TODO", textLabel: "TODO", icon: <ListTodo size={13} /> },
    { id: "ext", label: <Puzzle size={13} />, textLabel: tl("Ekstensi"), icon: <Puzzle size={13} />, title: tl("Ekstensi") },
    { id: "run", label: <Bug size={13} />, textLabel: "Run & Debug", icon: <Bug size={13} />, title: "Run & Debug" },
    { id: "db", label: <Database size={13} />, textLabel: tl("Database"), icon: <Database size={13} />, title: tl("Database") },
    { id: "api", label: <Send size={13} />, textLabel: tl("API (klien HTTP)"), icon: <Send size={13} />, title: tl("API (klien HTTP)") },
    { id: "docker", label: <Boxes size={13} />, textLabel: "Docker", icon: <Boxes size={13} />, title: "Docker" },
    { id: "remote", label: <Server size={13} />, textLabel: "Remote SSH", icon: <Server size={13} />, title: "Remote SSH" },
    { id: "outline", label: <ListTree size={13} />, textLabel: tl("Outline (struktur berkas)"), icon: <ListTree size={13} />, title: tl("Outline (struktur berkas)") },
    ...(hasTests ? [{ id: "tests" as SideView, label: <FlaskConical size={13} />, textLabel: "Tests", icon: <FlaskConical size={13} />, title: "Tests" }] : []),
    ...sideContainers.map((c) => ({
      id: `ext:${c.id}` as SideView,
      label: <ContainerIcon c={c} size={13} />,
      textLabel: c.title,
      icon: <ContainerIcon c={c} size={13} />,
      title: c.title,
    })),
  ];

  return (
    <div className="shell shell-aurora">
      <header className="titlebar">
        <div className="traffic-space" />
        <MenuHamburger />
        <NoziBrand />
        <button className="palette-pill" onClick={() => openPalette("")}>
          <Search size={14} aria-hidden />
          <span>{name ? tl("Cari di {name}…", { name }) : tl("Cari berkas, perintah…")}</span>
          <Kbd keys="Mod+P" />
        </button>
        <div className="titlebar-actions">
          <IconButton label="Sidebar" keys="Mod+B" active={l.sidebar} onClick={() => A.toggleSidebar()}>
            <PanelLeft size={15} />
          </IconButton>
          <IconButton label={tl("Jalankan berkas")} keys="Mod+R" tone="run" onClick={() => void runActiveFile()}>
            <Play size={15} />
          </IconButton>
          <IconButton label={tl("Belah editor")} keys="Mod+\" active={split} onClick={A.splitEditor}>
            <Columns2 size={15} />
          </IconButton>
          <IconButton label={tl("Panel bawah")} keys="Mod+J" active={l.panel} onClick={() => A.togglePanel()}>
            <PanelBottom size={15} />
          </IconButton>
          <IconButton label={tl("Pengaturan")} keys="Mod+," onClick={() => A.openSettings()}>
            <Settings size={15} />
          </IconButton>
          <IconButton label={tl("Panel agen AI")} keys="Mod+Alt+B" active={l.right} onClick={() => A.toggleRight("claude")}>
            <ActiveAgentIcon size={18} />
          </IconButton>
        </div>
      </header>

      <div className="shell-body" style={{ gridTemplateColumns: `${l.sidebar && !mobile ? `${l.sidebarW}px 1px` : ""} minmax(0,1fr) ${l.right && !mobile ? `1px ${l.rightW}px` : ""}` }}>
        {l.sidebar && (
          <>
            <aside className="sidebar" aria-label="Sidebar">
              <div className="workspace-card">
                <div className="ws-icon" aria-hidden>
                  {(name ?? "N")[0].toUpperCase()}
                </div>
                <div className="ws-text">
                  <button className="ws-name" onClick={openProjectMenu} title={tl("Ganti project")} aria-haspopup="menu">
                    {name ?? tl("Belum ada folder")}
                  </button>
                  {git?.is_repo && (
                    <div className="ws-sub">
                      <GitBranch size={11} aria-hidden /> {git.branch} · {tl("{n} perubahan", { n: git.files.length })}
                    </div>
                  )}
                </div>
              </div>
              <OverflowTabs<SideView>
                ariaLabel={tl("Isi sidebar")}
                value={l.sideView}
                onChange={(v) => setLayout({ sideView: v })}
                items={sideItems}
                maxPrimary={4}
              />
              <div className="side-scroll">
                <SideContent />
              </div>
              <NoziPeek />
            </aside>
            {!mobile && <SideResizer side="left" />}
          </>
        )}

        <main className="main">
          <EditorGroups />
          {l.panel && (
            <>
              <SideResizer side="bottom" />
              <div className="dock" style={{ height: l.panelH }}>
                <BottomPanel />
              </div>
            </>
          )}
        </main>

        {l.right && (
          <>
            {!mobile && <SideResizer side="right" />}
            <aside className="right-panel agent" aria-label={tl("Panel kanan")}>
              <div className="agent-tabs">
                <Segmented
                  label={tl("Panel kanan")}
                  value={l.rightView === "extviews" ? `ext:${activeContainer?.id ?? ""}` : l.rightView}
                  onChange={(v) => (v.startsWith("ext:") ? setLayout({ rightView: "extviews", extContainer: v.slice(4) }) : setLayout({ rightView: v as typeof l.rightView }))}
                  options={[
                    { id: "claude", label: <><ActiveAgentIcon size={14} /> <span>AI</span></> },
                    { id: "git", label: <><GitBranch size={12} /> Git</> },
                    ...rightContainers.map((c) => ({ id: `ext:${c.id}`, label: <><Layers size={12} /> {c.title}</> })),
                  ]}
                />
              </div>
              <RightContent />
            </aside>
          </>
        )}
      </div>
      <StatusBar variant="aurora" />
    </div>
  );
}
