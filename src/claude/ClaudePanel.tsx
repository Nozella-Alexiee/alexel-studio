import {
  ArrowLeft,
  BookText,
  Brain,
  Check,
  ChevronDown,
  Download,
  GitBranch,
  History,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Plus,
  Puzzle,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Swords,
  TerminalSquare,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as A from "../app/actions";
import { openAgentInteractive } from "../app/run";
import { agentAccent, agentAccentRgb, agentInfo, AGENTS, resolveByokBrand, visibleAgents, type ByokBrand } from "../agents/registry";
import { AgentIcon } from "../components/AgentIcon";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { timeAgo } from "../lib/format";
import { api, errMsg, openExternal } from "../lib/ipc";
import type { ClaudeSessionInfo } from "../lib/types";
import { ContainerIcon, useHiddenNativeExtContainers } from "../panels/ExtContainerTabs";
import { getState, promptDialog, setLayout, setState, useStore } from "../state/store";
import type { ActiveAgentId } from "./agentIpc";
import "./agentPanels.css";
import { ByokSettings } from "./ByokSettings";
import { Message } from "./ChatItems";
import {
  agentMeta,
  closeAgentTabWithPrompt,
  createAgentTab,
  createWorktreeTab,
  detectAgent,
  effectiveCwd,
  installClaude,
  installCommand,
  loginClaude,
  logoutAgent,
  newConversation,
  refreshByokMeta,
  renameAgentTab,
  resumeSession,
  selectAgent,
  sendToClaude,
  switchAgentTab,
  useAgentSessions,
  warmClaude,
} from "./claude";
import { Composer } from "./Composer";
import { McpManager } from "./McpManager";
import { MemoryEditor } from "./MemoryEditor";
import { RulesEditor } from "./RulesEditor";
import { WorktreeBar } from "./WorktreeBar";

type SubView = "chat" | "history" | "mcp" | "byok" | "rules" | "memory";

const QUICK = [
  { label: tl("Jelaskan berkas ini"), prompt: tl("Jelaskan apa yang dilakukan berkas ini secara singkat.") },
  { label: tl("Cari bug"), prompt: tl("Periksa berkas ini dan sebutkan bug atau risiko yang nyata. Beri perbaikannya.") },
  { label: tl("Tulis test"), prompt: tl("Tulis unit test untuk berkas ini memakai framework test yang dipakai project.") },
];

function SessionHistory({ onClose }: { onClose: () => void }) {
  const storeRoot = useStore((s) => s.root);
  const current = useStore((s) => s.chatSession);
  const storeAgent = useStore((s) => s.settings.agent);
  const activeTabSession = useAgentSessions((s) => s.tabs.find((t) => t.key === s.activeTabKey));
  const agent = activeTabSession?.agent ?? storeAgent;
  const cwd = activeTabSession?.worktree?.path ?? storeRoot;
  const [list, setList] = useState<ClaudeSessionInfo[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    setList(null);
    setErr(null);
    if (!cwd) return setList([]);
    let alive = true;
    api
      .agentSessions(agent, cwd)
      .then((l) => alive && setList(l))
      .catch((e: unknown) => alive && setErr(errMsg(e)));
    return () => {
      alive = false;
    };
  }, [cwd, agent]);
  const shown = (list ?? []).filter((s) => !q.trim() || s.title.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="claude-history">
      <div className="claude-history-head">
        <IconButton label={tl("Kembali ke percakapan")} onClick={onClose}>
          <ArrowLeft size={14} />
        </IconButton>
        <strong>{tl("Riwayat percakapan")}</strong>
      </div>
      <input className="input" placeholder={tl("Cari percakapan…")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={tl("Cari percakapan")} autoFocus />
      {err && <p className="tone-danger-fg">{err}</p>}
      {!cwd && <p className="hint">{tl("Buka folder project untuk melihat percakapan di folder itu.")}</p>}
      {list && cwd && !shown.length && <p className="hint">{tl("Belum ada percakapan di folder ini.")}</p>}
      {!list && cwd && !err && <p className="hint">{tl("Memuat…")}</p>}
      <ul className="claude-history-list">
        {shown.map((s) => (
          <li key={s.id}>
            <button
              className={`claude-history-item ${s.id === current ? "is-current" : ""}`}
              onClick={() => {
                onClose();
                void resumeSession(s.id);
              }}
            >
              <span className="claude-history-title">{s.title}</span>
              <span className="claude-history-meta">
                {timeAgo(s.time_ms)}
                {s.messages ? ` · ${tl("{n} pesan", { n: s.messages })}` : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function accentForeground(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.52 ? "#111318" : "#ffffff";
}

function Setup({
  agent,
  byokBrand,
  onOpenByok,
}: {
  agent: ActiveAgentId;
  byokBrand: ByokBrand;
  onOpenByok: () => void;
}) {
  const info = useStore((s) => s.agentStatus[agent]);
  const allStatus = useStore((s) => s.agentStatus);
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const a = agentMeta(agent, byokName, byokBrand);

  const acpCommand = useStore((s) => s.settings.acpCommand);
  const shownAgents = useMemo(() => visibleAgents(acpCommand, agent), [acpCommand, agent]);

  useEffect(() => {
    const st = getState().agentStatus;
    for (const item of shownAgents) {
      if (item.id !== agent && st[item.id] === undefined) void detectAgent(item.id);
    }
  }, [agent, shownAgents]);

  if (!info) return <p className="hint pad-x">{tl("Memeriksa {name}…", { name: a.name })}</p>;

  const readyOthers = shownAgents.filter((x) => x.id !== agent && allStatus[x.id]?.installed && allStatus[x.id]?.loggedIn !== false);
  const altList = [...readyOthers];
  if (agent !== "byok" && !altList.some((x) => x.id === "byok")) {
    altList.push(agentInfo("byok"));
  }
  if (altList.length < 3) {
    for (const x of shownAgents) {
      if (x.id === agent || x.id === "acp" || altList.some((y) => y.id === x.id)) continue;
      altList.push(x);
      if (altList.length >= 3) break;
    }
  }

  const altSwitcher = altList.length > 0 && (
    <div className="ag-alt-agents">
      <span className="ag-alt-label">{tl("Atau beralih ke agen lain")}</span>
      <div className="ag-alt-list">
        {altList.map((x) => {
          const st = allStatus[x.id];
          const isReady = !!st?.installed && st.loggedIn !== false;
          const label = x.id === "byok" && byokName ? byokName : x.short;
          return (
            <button
              key={x.id}
              type="button"
              className={`ag-alt-chip ${isReady ? "is-ready" : ""}`}
              title={`${x.name}${isReady ? ` · ${tl("Siap")}` : ""}`}
              onClick={() => void selectAgent(x.id)}
            >
              <AgentIcon agent={x.id} byokBrand={x.id === "byok" ? byokBrand : undefined} size={14} />
              <span>{label}</span>
              {isReady && <span className="ag-alt-dot" aria-hidden />}
            </button>
          );
        })}
      </div>
    </div>
  );

  if (agent === "byok") {
    return (
      <div className="claude-setup">
        <AgentIcon agent={agent} byokBrand={byokBrand} size={52} badge className="ag-hero-icon" />
        <h3>{tl("Atur {name}", { name: a.name })}</h3>
        <p>{info.error || tl("Masukkan API key atau pilih model lokal (Ollama / LM Studio) di pengaturan BYOK.")}</p>
        <div className="perm-actions">
          <button className="btn btn-claude btn-sm" onClick={onOpenByok}>
            <KeyRound size={13} /> {tl("Pengaturan BYOK")}
          </button>
          <button className="btn btn-sm" onClick={() => void detectAgent("byok")}>
            <RefreshCw size={13} /> {tl("Periksa ulang")}
          </button>
        </div>
        {altSwitcher}
      </div>
    );
  }
  if (!info.installed)
    return (
      <div className="claude-setup">
        <AgentIcon agent={agent} byokBrand={byokBrand} size={52} badge className="ag-hero-icon" />
        <h3>{tl("Pasang {name}", { name: a.name })}</h3>
        <p>{a.description}</p>
        {agent === "acp" ? (
          <p className="hint">{tl("Isi perintah agen ACP di Pengaturan → Agen AI.")}</p>
        ) : agent === "antigravity" ? (
          <>
            <p className="hint">{tl("Antigravity (agy) datang bersama aplikasi Antigravity. Pasang aplikasinya dulu, lalu klik Periksa ulang.")}</p>
            <button className="btn btn-claude btn-sm" onClick={() => void openExternal("https://antigravity.google/download")}>
              <Download size={13} /> {tl("Unduh Antigravity")}
            </button>
          </>
        ) : (
          <button className="btn btn-claude btn-sm" onClick={() => A.toggleSidebar("ext")}>
            <Puzzle size={13} /> {tl("Pasang dari Ekstensi")}
          </button>
        )}
        {agent === "claude" && (
          <>
            <p className="hint small">{tl("Atau pasang lewat terminal:")}</p>
            <pre className="claude-setup-cmd">{installCommand()}</pre>
            <button className="btn btn-sm" onClick={() => void installClaude()}>
              <TerminalSquare size={13} /> {tl("Pasang di terminal")}
            </button>
          </>
        )}
        <button className="btn btn-sm" onClick={() => void detectAgent(agent)}>
          <RefreshCw size={13} /> {tl("Periksa ulang")}
        </button>
        {info.error && <p className="hint small">{info.error}</p>}
        {altSwitcher}
      </div>
    );
  return (
    <div className="claude-setup">
      <AgentIcon agent={agent} byokBrand={byokBrand} size={52} badge className="ag-hero-icon" />
      <h3>{tl("Masuk ke {name}", { name: a.name })}</h3>
      <p>{tl("Masuk sekali dengan akun {vendor} kamu. Setelah itu panel ini langsung bisa dipakai.", { vendor: a.vendor })}</p>
      {agent === "antigravity" && <p className="hint small">{tl("Akan membuka terminal: pilih \"Continue with Google\", selesaikan di browser, lalu tekan Ctrl+D dua kali.")}</p>}
      <div className="perm-actions">
        <button className="btn btn-claude btn-sm" onClick={() => void loginClaude()}>
          <LogIn size={13} /> {tl("Masuk")}
        </button>
        <button className="btn btn-sm" onClick={() => void detectAgent(agent)}>
          <RefreshCw size={13} /> {tl("Periksa ulang")}
        </button>
      </div>
      {altSwitcher}
    </div>
  );
}

/** Pemilih agen visual berbasis portal di header panel (Claude Code, Codex, Gemini, Antigravity, ACP, BYOK / Local LLM). */
function AgentPicker({
  agent,
  byokBrand,
  running,
  compact,
  onOpenByok,
  onPickChat,
}: {
  agent: ActiveAgentId;
  byokBrand: ByokBrand;
  running: boolean;
  compact: boolean;
  onOpenByok: () => void;
  onPickChat: () => void;
}) {
  const status = useStore((s) => s.agentStatus);
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const meta = agentMeta(agent, byokName, byokBrand);
  const [open, setOpen] = useState(false);
  const [popPos, setPopPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const st = getState().agentStatus;
    for (const a of AGENTS) {
      if (st[a.id] === undefined) void detectAgent(a.id);
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setPopPos(null);
      return;
    }
    const update = () => {
      const br = btnRef.current?.getBoundingClientRect();
      if (!br) return;
      const pw = popRef.current?.getBoundingClientRect().width ?? 292;
      const ph = popRef.current?.getBoundingClientRect().height ?? 340;
      const left = Math.max(8, Math.min(br.left, window.innerWidth - pw - 8));
      const below = br.bottom + 6;
      const top = below + ph <= window.innerHeight - 8 ? below : Math.max(8, br.top - ph - 6);
      setPopPos({ left, top });
    };
    update();
    const raf = requestAnimationFrame(update);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeAccent = agentAccent(agent, byokBrand);
  const activeAccentRgb = agentAccentRgb(agent, byokBrand);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`agent-pick ${open ? "is-open" : ""}`}
        disabled={running}
        title={running ? tl("Tunggu jawaban selesai untuk ganti agen") : tl("Ganti agen AI")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <AgentIcon agent={agent} byokBrand={byokBrand} size={20} badge mood={running ? "thinking" : "idle"} />
        <span className="claude-title">{compact ? meta.short : meta.name}</span>
        <ChevronDown size={12} className="agent-pick-caret" aria-hidden />
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="ag-picker-pop"
            role="menu"
            aria-label={tl("Pilih agen AI")}
            style={{
              position: "fixed",
              left: popPos?.left ?? 8,
              top: popPos?.top ?? 8,
              zIndex: 130,
              visibility: popPos ? "visible" : "hidden",
              ["--agent-accent" as string]: activeAccent,
              ["--agent-accent-rgb" as string]: activeAccentRgb,
            }}
          >
            <div className="ag-picker-head">{tl("Pilih agen AI")}</div>
            <div className="ag-picker-list">
              {visibleAgents(useStore.getState().settings.acpCommand, agent).map((a) => {
                const st = status[a.id];
                const isSelected = a.id === agent;
                const rowBrand = a.id === "byok" ? byokBrand : undefined;
                const rowAccent = agentAccent(a.id, rowBrand);
                const rowRgb = agentAccentRgb(a.id, rowBrand);
                const title = a.id === "byok" && byokName ? `BYOK · ${byokName}` : a.name;
                const stateKind = !st ? "checking" : !st.installed ? "missing" : st.loggedIn === false ? "login" : "ready";
                const stateLabel =
                  stateKind === "checking"
                    ? "…"
                    : stateKind === "ready"
                      ? tl("Siap pakai")
                      : stateKind === "login"
                        ? tl("Perlu masuk")
                        : tl("Belum dipasang");
                return (
                  <button
                    key={a.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    className={`ag-picker-row ${isSelected ? "is-active" : ""}`}
                    style={{
                      ["--row-accent" as string]: rowAccent,
                      ["--row-rgb" as string]: rowRgb,
                    }}
                    onClick={() => {
                      setOpen(false);
                      onPickChat();
                      void selectAgent(a.id);
                    }}
                  >
                    <AgentIcon agent={a.id} byokBrand={rowBrand} size={22} badge />
                    <span className="ag-picker-info">
                      <span className="ag-picker-name" title={title}>{title}</span>
                      <span className="ag-picker-vendor" title={a.vendor}>{a.vendor}</span>
                    </span>
                    <span className={`ag-picker-status is-${stateKind}`}>
                      <span className="ag-picker-dot" aria-hidden />
                      <span>{stateLabel}</span>
                    </span>
                    <span className="ag-picker-check" aria-hidden>
                      {isSelected && <Check size={13} />}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="ag-picker-foot">
              <button
                type="button"
                role="menuitem"
                className="ag-picker-foot-btn"
                onClick={() => {
                  setOpen(false);
                  onOpenByok();
                }}
              >
                <KeyRound size={12} aria-hidden />
                <span>{tl("Atur BYOK")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ag-picker-foot-btn"
                onClick={() => {
                  setOpen(false);
                  A.toggleSidebar("ext");
                }}
              >
                <Puzzle size={12} aria-hidden />
                <span>{tl("Ekstensi Agen")}</span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

function SessionTabsBar({ onPickChat }: { onPickChat: () => void }) {
  const tabs = useAgentSessions((s) => s.tabs);
  const activeKey = useAgentSessions((s) => s.activeTabKey);
  const isGitRepo = useStore((s) => !!s.git?.is_repo);
  const [creatingWt, setCreatingWt] = useState(false);

  const onNewWorktree = async () => {
    if (creatingWt) return;
    const label = await promptDialog(tl("Sesi Git Worktree baru"), {
      placeholder: tl("mis. refactor-auth"),
      defaultValue: "task",
      okLabel: tl("Buat Worktree"),
    });
    if (label === null) return;
    setCreatingWt(true);
    try {
      await createWorktreeTab(label);
      onPickChat();
    } finally {
      setCreatingWt(false);
    }
  };

  return (
    <div className="ag-tabs-bar">
      <div className="ag-tabs-scroll" role="tablist" aria-label={tl("Sesi agen paralel")}>
        {tabs.map((t) => {
          const isActive = t.key === activeKey;
          return (
            <div
              key={t.key}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              className={`ag-tab ${isActive ? "is-active" : ""}`}
              title={t.worktree ? `${t.title} · ${t.worktree.branch}` : t.title}
              onClick={() => {
                switchAgentTab(t.key);
                onPickChat();
              }}
              onDoubleClick={() => {
                void promptDialog(tl("Ganti nama sesi"), { defaultValue: t.title }).then((v) => v && renameAgentTab(t.key, v));
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  switchAgentTab(t.key);
                  onPickChat();
                }
              }}
            >
              {t.chatRunning && <Loader2 size={11} className="spin" aria-hidden />}
              {!t.chatRunning && (t.hasPendingPerm || t.unread) && (
                <span className={`ag-tab-dot ${t.hasPendingPerm ? "is-perm" : ""}`} aria-hidden />
              )}
              {t.worktree && <GitBranch size={11} aria-hidden />}
              <span className="ag-tab-title">{t.title}</span>
              {tabs.length > 1 && (
                <button
                  type="button"
                  className="ag-tab-close"
                  aria-label={tl("Tutup sesi {name}", { name: t.title })}
                  title={tl("Tutup sesi")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void closeAgentTabWithPrompt(t.key);
                  }}
                >
                  <X size={10} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <IconButton
        label={tl("Tab sesi baru")}
        onClick={() => {
          createAgentTab();
          onPickChat();
        }}
      >
        <Plus size={13} />
      </IconButton>
      {isGitRepo && (
        <IconButton label={tl("Sesi terisolasi Git Worktree baru")} onClick={() => void onNewWorktree()} disabled={creatingWt}>
          <GitBranch size={13} />
        </IconButton>
      )}
    </div>
  );
}

function ToolsOverflowMenu({
  view,
  setView,
  agent,
  agentShort,
  hasCli,
  canLogout,
  showHistory,
  compactLabel,
  accent,
  accentRgb,
}: {
  view: SubView;
  setView: (next: SubView) => void;
  agent: ActiveAgentId;
  agentShort: string;
  hasCli: boolean;
  canLogout: boolean;
  showHistory: boolean;
  compactLabel: boolean;
  accent: string;
  accentRgb: string;
}) {
  const hiddenNativeExts = useHiddenNativeExtContainers();
  const [open, setOpen] = useState(false);
  const [popPos, setPopPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPopPos(null);
      return;
    }
    const update = () => {
      const br = ref.current?.getBoundingClientRect();
      if (!br) return;
      const pw = popRef.current?.getBoundingClientRect().width ?? 236;
      const ph = popRef.current?.getBoundingClientRect().height ?? 240;
      const left = Math.max(8, Math.min(br.right - pw, window.innerWidth - pw - 8));
      const below = br.bottom + 4;
      const top = below + ph <= window.innerHeight - 8 ? below : Math.max(8, br.top - ph - 4);
      setPopPos({ left, top });
    };
    update();
    const raf = requestAnimationFrame(update);
    return () => cancelAnimationFrame(raf);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const isSubActive = view !== "chat";
  return (
    <div className="ag-head-more" ref={ref}>
      <button
        type="button"
        className={`ag-head-more-btn ${isSubActive || open ? "is-on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={tl("Alat & Konfigurasi")}
        title={tl("Alat & Konfigurasi")}
        onClick={() => setOpen((v) => !v)}
      >
        <SlidersHorizontal size={12} aria-hidden />
        {!compactLabel && <span>{tl("Alat & Konfigurasi")}</span>}
        <ChevronDown size={11} aria-hidden />
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="cz-pop ag-head-pop"
            role="menu"
            aria-label={tl("Alat & Konfigurasi")}
            style={{
              position: "fixed",
              left: popPos?.left ?? 8,
              top: popPos?.top ?? 8,
              right: "auto",
              bottom: "auto",
              zIndex: 120,
              visibility: popPos ? "visible" : "hidden",
              ["--agent-accent" as string]: accent,
              ["--agent-accent-rgb" as string]: accentRgb,
              ["--claude" as string]: accent,
            }}
          >
            <div className="cz-pop-title">{tl("Alat & Konfigurasi")}</div>
            <button
              type="button"
              role="menuitem"
              className="cz-pop-item"
              onClick={() => {
                setOpen(false);
                setState({ ecosystemTab: "extensions" });
                setLayout({ sidebar: true, sideView: "ext" });
              }}
            >
              <Puzzle size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>{tl("Ecosystem Hub")}</strong>
                <span>{tl("Ekstensi, MCP Registry, Skills & Plugins")}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={`cz-pop-item ${view === "mcp" ? "is-on" : ""}`}
              onClick={() => {
                setView(view === "mcp" ? "chat" : "mcp");
                setOpen(false);
              }}
            >
              <Server size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>{tl("MCP Servers")}</strong>
                <span>{tl("Kelola server & uji tool MCP")}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={`cz-pop-item ${view === "byok" ? "is-on" : ""}`}
              onClick={() => {
                setView(view === "byok" ? "chat" : "byok");
                setOpen(false);
              }}
            >
              <KeyRound size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>{tl("BYOK / Local LLM")}</strong>
                <span>{tl("API key & model lokal Ollama/LM Studio")}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={`cz-pop-item ${view === "rules" ? "is-on" : ""}`}
              onClick={() => {
                setView(view === "rules" ? "chat" : "rules");
                setOpen(false);
              }}
            >
              <BookText size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>{tl("Project Rules")}</strong>
                <span>CLAUDE.md, AGENTS.md & .alexel/rules</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={`cz-pop-item ${view === "memory" ? "is-on" : ""}`}
              onClick={() => {
                setView(view === "memory" ? "chat" : "memory");
                setOpen(false);
              }}
            >
              <Brain size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>{tl("Project Memory")}</strong>
                <span>{tl("Memori arsitektur & konvensi (.alexel/memory)")}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="cz-pop-item"
              onClick={() => {
                setOpen(false);
                A.openAgentArena();
              }}
            >
              <Swords size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>{tl("Agent Arena")}</strong>
                <span>{tl("Bandingkan 2–3 agen di worktree paralel")}</span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="cz-pop-item"
              onClick={() => {
                setOpen(false);
                void import("../panels/AgentArena").then((m) => m.openOrchestratorView());
              }}
            >
              <GitBranch size={13} aria-hidden />
              <span className="cz-pop-text">
                <strong>Orchestrator v2</strong>
                <span>{tl("Tugas agen latar di worktree + Test-Gate")}</span>
              </span>
            </button>
            {showHistory && (
              <button
                type="button"
                role="menuitem"
                className={`cz-pop-item ${view === "history" ? "is-on" : ""}`}
                onClick={() => {
                  setView(view === "history" ? "chat" : "history");
                  setOpen(false);
                }}
              >
                <History size={13} aria-hidden />
                <span className="cz-pop-text">
                  <strong>{tl("Riwayat percakapan")}</strong>
                  <span>{tl("Lanjutkan sesi sebelumnya")}</span>
                </span>
              </button>
            )}
            {hasCli && (
              <button
                type="button"
                role="menuitem"
                className="cz-pop-item"
                onClick={() => {
                  setOpen(false);
                  void openAgentInteractive(agent);
                }}
              >
                <TerminalSquare size={13} aria-hidden />
                <span className="cz-pop-text">
                  <strong>{tl("Buka {name} di terminal", { name: agentShort })}</strong>
                </span>
              </button>
            )}
            {canLogout && (
              <button
                type="button"
                role="menuitem"
                className="cz-pop-item"
                onClick={() => {
                  setOpen(false);
                  void logoutAgent(agent);
                }}
              >
                <LogOut size={13} aria-hidden />
                <span className="cz-pop-text">
                  <strong>{tl("Keluar akun ({name})", { name: agentShort })}</strong>
                  <span>{tl("Putuskan sesi & hapus kredensial aktif")}</span>
                </span>
              </button>
            )}
            {hiddenNativeExts.length > 0 && (
              <>
                <div className="ag-pop-divider" role="separator" />
                <div className="cz-pop-title">{tl("UI Ekstensi Asli")}</div>
                {hiddenNativeExts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="menuitem"
                    className="cz-pop-item"
                    onClick={() => {
                      setOpen(false);
                      setLayout({ right: true, rightView: "extviews", extContainer: c.id });
                    }}
                  >
                    <ContainerIcon c={c} size={13} />
                    <span className="cz-pop-text">
                      <strong>{c.title}</strong>
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}

export default function ClaudePanel() {
  const chat = useStore((s) => s.chat);
  const running = useStore((s) => s.chatRunning);
  const storeAgent = useStore((s) => s.settings.agent);
  const activeTabKey = useAgentSessions((s) => s.activeTabKey);
  const activeTabSession = useAgentSessions((s) => s.tabs.find((t) => t.key === s.activeTabKey));
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const byokProvider = useAgentSessions((s) => s.byokProvider);
  const byokBaseUrl = useAgentSessions((s) => s.byokBaseUrl);
  const hiddenNativeExts = useHiddenNativeExtContainers();
  const agent: ActiveAgentId = activeTabSession?.agent ?? (storeAgent as ActiveAgentId);
  const byokBrand = resolveByokBrand(byokProvider, byokName, byokBaseUrl);
  const accent = agentAccent(agent, byokBrand);
  const accentRgb = agentAccentRgb(agent, byokBrand);
  const accentFg = accentForeground(accent);
  const info = useStore((s) => s.agentStatus[agent]);
  const hasText = useStore((s) => {
    const g = s.groups[s.focusedGroup];
    const t = g?.active ? s.tabs[g.active] : null;
    return t?.kind === "text";
  });
  const showHistory = useStore((s) => s.chatHistoryOpen);
  const [subView, setSubView] = useState<SubView>("chat");
  const [panelWidth, setPanelWidth] = useState(360);
  const panelRef = useRef<HTMLElement>(null);
  const stick = useRef(true);
  const list = useRef<HTMLDivElement>(null);

  const view: SubView = showHistory ? "history" : subView;
  const setView = (next: SubView) => {
    setState({ chatHistoryOpen: next === "history" });
    setSubView(next);
  };

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const update = () => setPanelWidth(el.clientWidth || 360);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    void refreshByokMeta();
  }, []);
  useEffect(() => {
    if (!info) void detectAgent(agent);
  }, [info, agent]);
  const chatKey = useStore((s) => s.chatKey);
  const agentReadyForWarm = !!info?.installed && info.loggedIn !== false;
  useEffect(() => {
    if (agentReadyForWarm) void warmClaude();
  }, [agentReadyForWarm, chatKey, agent]);

  const needsSetup = !info || !info.installed || info.loggedIn === false;
  useEffect(() => {
    if (!needsSetup) return;
    const onFocus = () => void detectAgent(agent);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [needsSetup, agent]);

  const meta = agentMeta(agent, byokName, byokBrand);
  const hasCli = Boolean(agentInfo(agent).cliCmd);
  useEffect(() => {
    if (!meta.caps.history && showHistory) setState({ chatHistoryOpen: false });
  }, [meta.caps.history, showHistory]);

  // Reset auto-scroll sticky state saat berpindah tab sesi.
  useEffect(() => {
    stick.current = true;
    requestAnimationFrame(() => {
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
    });
  }, [activeTabKey]);

  useEffect(() => {
    if (stick.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [chat, running]);

  const ready = !!info?.installed && info.loggedIn !== false;
  const lastIsStreaming = running && chat.length > 0 && chat[chat.length - 1].role === "assistant" && !!chat[chat.length - 1].text;
  const curTab = activeTabSession;
  const curCwd = effectiveCwd(curTab?.key);
  const collapseTools = panelWidth < 460;
  const ultraNarrow = panelWidth < 330;

  return (
    <section
      ref={panelRef}
      className="claude-panel"
      aria-label={`${tl("Agen AI")}: ${meta.name}`}
      style={{
        ["--agent-accent" as string]: accent,
        ["--agent-accent-rgb" as string]: accentRgb,
        ["--claude" as string]: accent,
        ["--claude-fg" as string]: accentFg,
      }}
    >
      <header className="claude-head ag-head-responsive">
        <AgentPicker
          agent={agent}
          byokBrand={byokBrand}
          running={!!running}
          compact={ultraNarrow}
          onOpenByok={() => setView("byok")}
          onPickChat={() => setView("chat")}
        />
        {!ultraNarrow && (
          <span className={`claude-status ${ready ? "ok" : "bad"}`} title={info?.version ?? info?.error ?? ""}>
            {!info ? tl("memeriksa…") : !info.installed ? tl("belum terpasang") : info.loggedIn === false ? tl("belum masuk") : info.plan ? info.plan.toUpperCase() : tl("siap")}
          </span>
        )}
        <span className="spacer" />
        {collapseTools ? (
          <>
            <IconButton label={tl("Agent Arena")} onClick={() => A.openAgentArena()}>
              <Swords size={13} />
            </IconButton>
            {panelWidth >= 400 && info?.installed && info.loggedIn !== false && (
              <IconButton label={tl("Keluar akun ({name})", { name: meta.short })} onClick={() => void logoutAgent(agent)}>
                <LogOut size={13} />
              </IconButton>
            )}
            <ToolsOverflowMenu
              view={view}
              setView={setView}
              agent={agent}
              agentShort={meta.short}
              hasCli={hasCli}
              canLogout={!!info?.installed && info.loggedIn !== false}
              showHistory={meta.caps.history}
              compactLabel={panelWidth < 390}
              accent={accent}
              accentRgb={accentRgb}
            />
          </>
        ) : (
          <>
            <IconButton label={tl("MCP Servers")} onClick={() => setView(view === "mcp" ? "chat" : "mcp")} active={view === "mcp"}>
              <Server size={14} />
            </IconButton>
            <IconButton label={tl("BYOK / Local LLM")} onClick={() => setView(view === "byok" ? "chat" : "byok")} active={view === "byok"}>
              <KeyRound size={14} />
            </IconButton>
            <IconButton label={tl("Project Rules")} onClick={() => setView(view === "rules" ? "chat" : "rules")} active={view === "rules"}>
              <BookText size={14} />
            </IconButton>
            <IconButton label={tl("Project Memory")} onClick={() => setView(view === "memory" ? "chat" : "memory")} active={view === "memory"}>
              <Brain size={14} />
            </IconButton>
            <IconButton label={tl("Agent Arena")} onClick={() => A.openAgentArena()}>
              <Swords size={14} />
            </IconButton>
            {meta.caps.history && (
              <IconButton label={tl("Riwayat percakapan")} onClick={() => setView(view === "history" ? "chat" : "history")} active={view === "history"}>
                <History size={14} />
              </IconButton>
            )}
            {hasCli && (
              <IconButton label={tl("Buka {name} di terminal", { name: meta.short })} onClick={() => void openAgentInteractive(agent)}>
                <TerminalSquare size={14} />
              </IconButton>
            )}
            {info?.installed && info.loggedIn !== false && (
              <IconButton label={tl("Keluar akun ({name})", { name: meta.short })} onClick={() => void logoutAgent(agent)}>
                <LogOut size={14} />
              </IconButton>
            )}
            {hiddenNativeExts.map((c) => (
              <IconButton
                key={c.id}
                label={`${tl("UI Ekstensi Asli")}: ${c.title}`}
                onClick={() => setLayout({ right: true, rightView: "extviews", extContainer: c.id })}
              >
                <ContainerIcon c={c} size={14} />
              </IconButton>
            ))}
          </>
        )}
        <IconButton
          label={tl("Percakapan baru")}
          onClick={() => {
            setView("chat");
            newConversation();
          }}
        >
          <MessageSquarePlus size={14} />
        </IconButton>
      </header>

      <SessionTabsBar onPickChat={() => setView("chat")} />

      {view === "mcp" ? (
        <McpManager cwd={curCwd} onClose={() => setView("chat")} />
      ) : view === "byok" ? (
        <ByokSettings onClose={() => setView("chat")} />
      ) : view === "rules" ? (
        <RulesEditor cwd={curCwd} onClose={() => setView("chat")} />
      ) : view === "memory" ? (
        <MemoryEditor onClose={() => setView("chat")} />
      ) : view === "history" ? (
        <SessionHistory onClose={() => setView("chat")} />
      ) : (
        <>
          {curTab?.worktree && <WorktreeBar key={curTab.key} tabKey={curTab.key} worktree={curTab.worktree} running={!!running} />}
          {!ready ? (
            <Setup agent={agent} byokBrand={byokBrand} onOpenByok={() => setView("byok")} />
          ) : (
            <div
              className="claude-list selectable"
              ref={list}
              aria-live="polite"
              onScroll={(e) => {
                const el = e.currentTarget;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
              }}
            >
              {chat.length === 0 ? (
                <div className="claude-empty">
                  <AgentIcon agent={agent} byokBrand={byokBrand} size={48} badge className="ag-hero-icon" />
                  <h4 className="ag-empty-title">{meta.name}</h4>
                  <p>{tl("Tanya apa saja tentang project ini, minta {name} mengubah kode, atau menjalankan perintah. Kamu yang menyetujui setiap perubahan.", { name: meta.short })}</p>
                  {curTab?.worktree && curCwd && (
                    <p className="hint small mono">{tl("Worktree terisolasi aktif di {branch}", { branch: curTab.worktree.branch })}</p>
                  )}
                  <div className="claude-quick">
                    {QUICK.map((q) => (
                      <button key={q.label} className="chip" onClick={() => void sendToClaude(q.prompt, { includeFile: true })} disabled={!hasText || !!running}>
                        {q.label}
                      </button>
                    ))}
                  </div>
                  <div className="ag-empty-tips" aria-hidden>
                    <span>@file</span>
                    <span className="ag-tip-sep">·</span>
                    <span>@browser</span>
                    <span className="ag-tip-sep">·</span>
                    <span>⌘K</span>
                  </div>
                </div>
              ) : (
                chat.map((m) => <Message key={m.id} m={m} tabKey={curTab?.key} />)
              )}
              {running && !lastIsStreaming && (
                <div className="chat-typing">
                  <AgentIcon agent={agent} byokBrand={byokBrand} size={18} mood="thinking" /> {tl("{name} sedang bekerja…", { name: meta.short })}
                </div>
              )}
            </div>
          )}
          {ready && <Composer onShowHistory={() => setView("history")} />}
        </>
      )}
    </section>
  );
}
