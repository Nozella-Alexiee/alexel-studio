// Desain Studio: tata letak seperti VS Code. Title bar dengan menu (Windows/Linux) dan command
// center, activity bar, sidebar, editor + panel bawah, sidebar sekunder untuk Claude, status bar.

import { ArrowLeft, ArrowRight, Boxes, Bug, Database, Files, FlaskConical, GitBranch, Layers, ListTodo, ListTree, MoreHorizontal, PanelBottom, PanelLeft, PanelRight, Puzzle, Search, Send, Server, Settings } from "lucide-react";
import type { ReactNode } from "react";
import * as A from "../app/actions";
import { openPalette } from "../app/commands";
import { goBack, goForward, useNavHistory } from "../app/navHistory";
import { useDebug } from "../debug/state";
import { MenuBar, MenuHamburger } from "../components/MenuBar";
import { openMenu } from "../components/Overlays";
import { IconButton } from "../components/ui";
import { prettyKeys } from "../lib/keys";
import { basename } from "../lib/paths";
import { BottomPanel } from "../panels/BottomPanel";
import { setLayout, useStore } from "../state/store";
import { EditorGroups, RightContent, SideContent, SideResizer, StatusBar, useFitLayout, useIsCompactViewport } from "./common";
import { tl } from "../i18n";
import { ContainerIcon, ExtContainerTabs, useHasVisibleRightExtContainers, useSidebarContainers } from "../panels/ExtContainerTabs";
import { useTests } from "../exthost/tests";

export default function StudioShell() {
  const l = useFitLayout(48);
  const mobile = useIsCompactViewport(640);
  const root = useStore((s) => s.root);
  const git = useStore((s) => s.git);
  const debugging = useDebug((s) => s.status === "running" || s.status === "paused" || s.status === "starting");
  const navCanBack = useNavHistory((s) => s.index > 0);
  const navCanForward = useNavHistory((s) => s.index >= 0 && s.index < s.stack.length - 1);

  const sideContainers = useSidebarContainers();
  const hasVisibleRightViews = useHasVisibleRightExtContainers(false);
  const hasTests = useTests((s) => s.controllers.length > 0) || Boolean(root);
  const coreItems: [string, ReactNode, string, () => void, boolean, number?][] = [
    ["files", <Files size={20} strokeWidth={1.45} />, `Explorer (${prettyKeys("Mod+Shift+E")})`, () => A.toggleSidebar("files"), l.sidebar && l.sideView === "files"],
    ["search", <Search size={20} strokeWidth={1.45} />, `${tl("Cari")} (${prettyKeys("Mod+Shift+F")})`, () => A.toggleSidebar("search"), l.sidebar && l.sideView === "search"],
    ["git", <GitBranch size={20} strokeWidth={1.45} />, `Source Control (${prettyKeys("Ctrl+Shift+G")})`, () => A.toggleSidebar("git"), l.sidebar && l.sideView === "git", git?.files.length || undefined],
    ["run", <Bug size={20} strokeWidth={1.45} />, `Run & Debug (${prettyKeys("Mod+Shift+D")})`, () => A.toggleSidebar("run"), l.sidebar && l.sideView === "run"],
    ["ext", <Puzzle size={20} strokeWidth={1.45} />, `${tl("Ekstensi")} (${prettyKeys("Mod+Shift+X")})`, () => A.toggleSidebar("ext"), l.sidebar && l.sideView === "ext"],
  ];
  const toolDefs: [string, ReactNode, string, () => void, boolean][] = [
    ["db", <Database size={20} strokeWidth={1.45} />, tl("Database"), () => A.toggleSidebar("db"), l.sidebar && l.sideView === "db"],
    ["api", <Send size={19} strokeWidth={1.45} />, tl("API (klien HTTP)"), () => A.toggleSidebar("api"), l.sidebar && l.sideView === "api"],
    ["docker", <Boxes size={20} strokeWidth={1.45} />, "Docker", () => A.toggleSidebar("docker"), l.sidebar && l.sideView === "docker"],
    ["remote", <Server size={19} strokeWidth={1.45} />, "Remote SSH", () => A.toggleSidebar("remote"), l.sidebar && l.sideView === "remote"],
    ["todo", <ListTodo size={20} strokeWidth={1.45} />, "TODO", () => A.toggleSidebar("todo"), l.sidebar && l.sideView === "todo"],
    ["outline", <ListTree size={20} strokeWidth={1.45} />, tl("Outline (struktur berkas)"), () => A.toggleSidebar("outline"), l.sidebar && l.sideView === "outline"],
    ...(hasTests ? ([["tests", <FlaskConical size={20} strokeWidth={1.45} />, "Tests", () => A.toggleSidebar("tests"), l.sidebar && l.sideView === "tests"]] as [string, ReactNode, string, () => void, boolean][]) : []),
  ];
  const activeTool = toolDefs.find((t) => t[4]);
  const items: [string, ReactNode, string, () => void, boolean, number?][] = [
    ...coreItems,
    ...(activeTool ? ([activeTool] as (typeof coreItems)[number][]) : []),
    ...sideContainers.map((c) => [`ext:${c.id}`, <ContainerIcon c={c} size={20} />, c.title, () => A.toggleSidebar(`ext:${c.id}`), l.sidebar && l.sideView === `ext:${c.id}`] as (typeof coreItems)[number]),
    ...(hasVisibleRightViews ? ([["exviews", <Layers size={20} strokeWidth={1.45} />, tl("Tampilan ekstensi"), () => A.toggleRight("extviews"), l.right && l.rightView === "extviews"]] as (typeof coreItems)[number][]) : []),
  ];

  return (
    <div className={`shell shell-studio ${debugging ? "is-debugging" : ""}`}>
      <header className="titlebar">
        <div className="traffic-space" />
        <MenuBar />
        <MenuHamburger className="mb-compact" />
        <div className="st-center">
          <div className="st-nav">
            <button type="button" className="st-nav-btn" disabled={!navCanBack} onClick={() => void goBack()} title="Go Back (Ctrl+-)" aria-label="Go Back">
              <ArrowLeft size={14} strokeWidth={1.6} aria-hidden />
            </button>
            <button type="button" className="st-nav-btn" disabled={!navCanForward} onClick={() => void goForward()} title="Go Forward (Ctrl+Shift+-)" aria-label="Go Forward">
              <ArrowRight size={14} strokeWidth={1.6} aria-hidden />
            </button>
          </div>
          <button className="st-command" onClick={() => openPalette("")} title={tl("Cari berkas ({a}) · perintah ({b})", { a: prettyKeys("Mod+P"), b: prettyKeys("Mod+Shift+P") })}>
            <Search size={13} aria-hidden />
            <span>{root ? basename(root) : "Alexel Studio"}</span>
          </button>
        </div>
        <div className="titlebar-actions">
          <IconButton label="Sidebar" keys="Mod+B" active={l.sidebar} onClick={() => A.toggleSidebar()}>
            <PanelLeft size={16} strokeWidth={1.5} />
          </IconButton>
          <IconButton label={tl("Panel bawah")} keys="Mod+J" active={l.panel} onClick={() => A.togglePanel()}>
            <PanelBottom size={16} strokeWidth={1.5} />
          </IconButton>
          <IconButton label={tl("Panel kanan")} keys="Mod+Alt+B" active={l.right} onClick={() => A.toggleRight("extviews")}>
            <PanelRight size={16} strokeWidth={1.5} />
          </IconButton>
        </div>
      </header>

      <div className="shell-body" style={{ gridTemplateColumns: `48px ${l.sidebar && !mobile ? `${l.sidebarW}px 1px` : ""} minmax(0,1fr) ${l.right && !mobile ? `1px ${l.rightW}px` : ""}` }}>
        <nav className="activitybar" aria-label="Activity bar">
          {items.map(([id, icon, label, run, on, count]) => (
            <button key={id} className={on ? "is-on" : ""} onClick={run} title={label} aria-label={label} aria-pressed={on}>
              {icon}
              {count ? <span className="ab-count">{count > 99 ? "99+" : count}</span> : null}
            </button>
          ))}
          <button
            className="ab-more"
            onClick={(e) =>
              openMenu(
                e,
                toolDefs.map(([, , label, run, on]) => ({
                  label: `${on ? "✓ " : ""}${label}`,
                  run,
                }))
              )
            }
            title="Tools"
            aria-label="Tools"
            aria-haspopup="menu"
          >
            <MoreHorizontal size={20} strokeWidth={1.45} />
          </button>
          <span className="spacer" />
          <button
            onClick={(e) =>
              openMenu(e, [
                { label: tl("Palette perintah"), keys: "Mod+Shift+P", run: () => openPalette(">") },
                { label: tl("Pengaturan"), keys: "Mod+,", run: () => A.openSettings() },
                { label: tl("Shortcut keyboard"), run: () => A.openSettings(undefined, "keys") },
                { label: tl("Ganti desain"), keys: "Ctrl+Mod+T", run: A.cycleDesign },
                { label: "", separator: true },
                { label: root ? tl("Ganti project…") : tl("Buka folder…"), run: () => void A.openProjectDialog() },
              ])
            }
            title={tl("Kelola")}
            aria-label={tl("Kelola")}
            aria-haspopup="menu"
          >
            <Settings size={20} strokeWidth={1.45} />
          </button>
        </nav>

        {l.sidebar && (
          <>
            <aside className="sidebar" aria-label="Sidebar">
              <SideContent studio />
            </aside>
            {!mobile && <SideResizer side="left" />}
          </>
        )}

        <main className="main st-main">
          <div className="st-editors">
            <EditorGroups />
          </div>
          {l.panel && (
            <>
              <SideResizer side="bottom" />
              <div className="st-panel" style={{ height: l.panelH }}>
                <BottomPanel upper />
              </div>
            </>
          )}
        </main>

        {l.right && (
          <>
            {!mobile && <SideResizer side="right" />}
            <aside className="right-panel st-right" aria-label={tl("Sidebar kanan")}>
              {(hasVisibleRightViews || l.rightView === "git") && (
                <div className="ctl-right-tabs" role="tablist">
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
      <StatusBar variant="studio" />
    </div>
  );
}
