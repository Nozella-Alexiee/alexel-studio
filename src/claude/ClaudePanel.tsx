import {
  ArrowLeft,
  BookText,
  ChevronDown,
  Download,
  GitBranch,
  History,
  KeyRound,
  Loader2,
  LogIn,
  MessageSquarePlus,
  Plus,
  Puzzle,
  RefreshCw,
  Server,
  TerminalSquare,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { openClaudeInteractive } from "../app/run";
import { AGENTS } from "../agents/registry";
import { CrabMascot, flashKepi, Kepi } from "../components/CrabMascot";
import { openMenu } from "../components/Overlays";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { timeAgo } from "../lib/format";
import { api, errMsg, openExternal } from "../lib/ipc";
import type { ClaudeSessionInfo } from "../lib/types";
import { promptDialog, setState, useStore } from "../state/store";
import type { ActiveAgentId } from "./agentIpc";
import "./agentPanels.css";
import { ByokSettings } from "./ByokSettings";
import { Message } from "./ChatItems";
import {
  agentMeta,
  closeAgentTab,
  createAgentTab,
  createWorktreeTab,
  detectAgent,
  effectiveCwd,
  installClaude,
  installCommand,
  loginClaude,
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
import { RulesEditor } from "./RulesEditor";
import { WorktreeBar } from "./WorktreeBar";

type SubView = "chat" | "history" | "mcp" | "byok" | "rules";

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

function Setup({ agent, onOpenByok }: { agent: ActiveAgentId; onOpenByok: () => void }) {
  const info = useStore((s) => s.agentStatus[agent]);
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const a = agentMeta(agent, byokName);
  if (!info) return <p className="hint pad-x">{tl("Memeriksa {name}…", { name: a.name })}</p>;
  if (agent === "byok") {
    return (
      <div className="claude-setup">
        <CrabMascot mood="melambai" size={54} />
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
      </div>
    );
  }
  if (!info.installed)
    return (
      <div className="claude-setup">
        <CrabMascot mood="mikir" size={54} />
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
          <button className="btn btn-claude btn-sm" onClick={() => void import("../app/actions").then((m) => m.toggleSidebar("ext"))}>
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
      </div>
    );
  return (
    <div className="claude-setup">
      <CrabMascot mood="melambai" size={54} />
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
    </div>
  );
}

/** Pemilih agen di header panel (Claude Code, Codex, Gemini, Antigravity, ACP, BYOK / Local LLM). */
function AgentPicker({ agent, running }: { agent: ActiveAgentId; running: boolean }) {
  const status = useStore((s) => s.agentStatus);
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const byokMeta = agentMeta("byok", byokName);
  return (
    <button
      className="agent-pick"
      disabled={running}
      title={running ? tl("Tunggu jawaban selesai untuk ganti agen") : tl("Ganti agen AI")}
      aria-haspopup="menu"
      onClick={(e) =>
        openMenu(e, [
          ...AGENTS.map((a) => ({
            label: `${a.id === agent ? "✓ " : ""}${a.name}`,
            keys: status[a.id]?.installed ? a.vendor : status[a.id] ? tl("belum dipasang") : a.vendor,
            run: () => void selectAgent(a.id),
          })),
          { separator: true, label: "" },
          {
            label: `${agent === "byok" ? "✓ " : ""}${byokMeta.name}`,
            keys: byokMeta.vendor,
            run: () => void selectAgent("byok"),
          },
        ])
      }
    >
      <span className="claude-title">{agentMeta(agent, byokName).short}</span>
      <ChevronDown size={12} aria-hidden />
    </button>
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
                    closeAgentTab(t.key);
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

export default function ClaudePanel() {
  const chat = useStore((s) => s.chat);
  const running = useStore((s) => s.chatRunning);
  const storeAgent = useStore((s) => s.settings.agent);
  const activeTabSession = useAgentSessions((s) => s.tabs.find((t) => t.key === s.activeTabKey));
  const byokName = useAgentSessions((s) => s.byokProfileName);
  const agent: ActiveAgentId = activeTabSession?.agent ?? (storeAgent as ActiveAgentId);
  const info = useStore((s) => s.agentStatus[agent]);
  const hasText = useStore((s) => {
    const g = s.groups[s.focusedGroup];
    const t = g?.active ? s.tabs[g.active] : null;
    return t?.kind === "text";
  });
  const showHistory = useStore((s) => s.chatHistoryOpen);
  const [subView, setSubView] = useState<SubView>("chat");
  const stick = useRef(true);
  const list = useRef<HTMLDivElement>(null);

  const view: SubView = showHistory ? "history" : subView;
  const setView = (next: SubView) => {
    setState({ chatHistoryOpen: next === "history" });
    setSubView(next);
  };

  useEffect(() => {
    void refreshByokMeta();
  }, []);
  useEffect(() => {
    if (!info) void detectAgent(agent);
  }, [info, agent]);
  const chatKey = useStore((s) => s.chatKey);
  const agentReadyForWarm = (agent === "claude" || agent === "byok") && !!info?.installed && info.loggedIn !== false;
  useEffect(() => {
    if (agentReadyForWarm) void warmClaude();
  }, [agentReadyForWarm, chatKey]);

  const needsSetup = !info || !info.installed || info.loggedIn === false;
  useEffect(() => {
    if (!needsSetup) return;
    const onFocus = () => void detectAgent(agent);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [needsSetup, agent]);

  const meta = agentMeta(agent, byokName);
  useEffect(() => {
    if (!meta.caps.history && showHistory) setState({ chatHistoryOpen: false });
  }, [meta.caps.history, showHistory]);

  useEffect(() => {
    if (stick.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [chat, running]);

  const ready = !!info?.installed && info.loggedIn !== false;
  const lastIsStreaming = running && chat.length > 0 && chat[chat.length - 1].role === "assistant" && !!chat[chat.length - 1].text;
  const curTab = activeTabSession;
  const curCwd = effectiveCwd(curTab?.key);

  return (
    <section className="claude-panel" aria-label={`${tl("Agen AI")}: ${meta.name}`}>
      <header className="claude-head">
        <button className="claude-kepi" onClick={() => flashKepi("melambai", 2400)} aria-label={tl("Sapa Kepi")} title={tl("Kepi, teman agen AI")}>
          <Kepi size={22} />
        </button>
        <AgentPicker agent={agent} running={!!running} />
        <span className={`claude-status ${ready ? "ok" : "bad"}`} title={info?.version ?? info?.error ?? ""}>
          {!info ? tl("memeriksa…") : !info.installed ? tl("belum terpasang") : info.loggedIn === false ? tl("belum masuk") : info.plan ? info.plan.toUpperCase() : tl("siap")}
        </span>
        <span className="spacer" />
        <IconButton label={tl("MCP Servers")} onClick={() => setView(view === "mcp" ? "chat" : "mcp")} active={view === "mcp"}>
          <Server size={14} />
        </IconButton>
        <IconButton label={tl("BYOK / Local LLM")} onClick={() => setView(view === "byok" ? "chat" : "byok")} active={view === "byok"}>
          <KeyRound size={14} />
        </IconButton>
        <IconButton label={tl("Project Rules")} onClick={() => setView(view === "rules" ? "chat" : "rules")} active={view === "rules"}>
          <BookText size={14} />
        </IconButton>
        {meta.caps.history && (
          <IconButton label={tl("Riwayat percakapan")} onClick={() => setView(view === "history" ? "chat" : "history")} active={view === "history"}>
            <History size={14} />
          </IconButton>
        )}
        {agent === "claude" && (
          <IconButton label={tl("Buka Claude Code di terminal")} onClick={() => void openClaudeInteractive()}>
            <TerminalSquare size={14} />
          </IconButton>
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
        <McpManager onClose={() => setView("chat")} />
      ) : view === "byok" ? (
        <ByokSettings onClose={() => setView("chat")} />
      ) : view === "rules" ? (
        <RulesEditor onClose={() => setView("chat")} />
      ) : view === "history" ? (
        <SessionHistory onClose={() => setView("chat")} />
      ) : (
        <>
          {curTab?.worktree && <WorktreeBar key={curTab.key} tabKey={curTab.key} worktree={curTab.worktree} running={!!running} />}
          {!ready ? (
            <Setup agent={agent} onOpenByok={() => setView("byok")} />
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
                  <CrabMascot mood="melambai" size={54} />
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
                </div>
              ) : (
                chat.map((m) => <Message key={m.id} m={m} />)
              )}
              {running && !lastIsStreaming && (
                <div className="chat-typing">
                  <CrabMascot mood="mikir" size={20} /> {tl("{name} sedang bekerja…", { name: meta.short })}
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
