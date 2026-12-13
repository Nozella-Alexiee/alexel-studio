import { Columns2, Loader2, Lock, Play, Plus, Radio, RotateCw, Sparkles, Square, Trash2, X, TerminalSquare } from "lucide-react";
import { ActiveAgentIcon } from "../components/AgentIcon";
import { useEffect, useRef, useState } from "react";
import { openShell } from "../app/run";
import { agentOnceCall } from "../claude/agentIpc";
import { agentNow, ensureConsent, explainTerminal, useAgentSessions } from "../claude/claude";
import { useCollabStore } from "../collab/liveShareClient";
import { Empty, IconButton } from "../components/ui";
import { errMsg, isMac, on, platform } from "../lib/ipc";
import { getState, setState, toast, useStore } from "../state/store";
import * as T from "../terminal/terminals";
import { prettyKeys, shellName } from "../lib/keys";
import { lang, tl } from "../i18n";

const ERROR_TRACE_RE = /(?:^|\b)(?:error:|ERR!|Traceback \(most recent call last\)|SyntaxError:|TypeError:|ReferenceError:|RangeError:|ModuleNotFoundError:|ImportError:|FATAL:|panic:|command not found|exit code [1-9]|exited with code [1-9]|FAILED\b|ENOENT|EACCES|Permission denied|Compilation failed|Build failed)/im;

function stripShellFences(raw: string): string {
  let s = raw.trim();
  const fenced = /```(?:sh|bash|zsh|fish|powershell|ps1|cmd|shell)?\s*\n([\s\S]*?)```/i.exec(s);
  if (fenced) s = fenced[1].trim();
  const lines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const cmd = (lines[0] ?? s).replace(/^\$\s+/, "").replace(/[\r\n]+/g, " ").trim();
  return cmd;
}

function detectErrorFingerprint(key: string, status?: string, exitCode?: number | null): string | null {
  const tail = T.recentOutput(key, 2500);
  if (status === "exited" && exitCode != null && exitCode !== 0 && exitCode !== 130) {
    return `exit:${exitCode}:${tail.slice(-160)}`;
  }
  if (!tail) return null;
  const recentLines = tail.split(/\r?\n/).slice(-25).join("\n");
  if (!ERROR_TRACE_RE.test(recentLines)) return null;
  return `trace:${recentLines.slice(-180)}`;
}

export default function TerminalPanel({ showTabs = true }: { showTabs?: boolean }) {
  const terminals = useStore((s) => s.terminals);
  const active = useStore((s) => s.activeTerminal);
  const split = useStore((s) => s.terminalSplit);
  const root = useStore((s) => s.root);
  const collabConnected = useCollabStore((s) => s.connected);
  const collabTerminals = useCollabStore((s) => s.terminals);
  const host = useRef<HTMLDivElement>(null);
  const host2 = useRef<HTMLDivElement>(null);
  const aiInputRef = useRef<HTMLInputElement>(null);
  const runIdRef = useRef<string | null>(null);
  const sess = terminals.find((t) => t.key === active) ?? terminals[terminals.length - 1];
  const right = split && split !== sess?.key ? terminals.find((t) => t.key === split) : undefined;

  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [errorFp, setErrorFp] = useState<string | null>(null);
  const [dismissedFp, setDismissedFp] = useState<Record<string, string>>({});

  const sessKey = sess?.key;
  const sessPtyId = sess?.ptyId ?? null;
  const sessStatus = sess?.status;
  const sessExitCode = sess?.exitCode;
  const rightKey = right?.key;
  // Pasang ulang terminal utama saat layout belah berubah (host-nya ikut berubah ukuran/posisi).
  const hasRight = !!right;
  useEffect(() => {
    if (!sessKey || !host.current) return;
    const detach = T.attachTerminal(sessKey, host.current);
    return detach;
  }, [sessKey, hasRight]);
  useEffect(() => {
    if (!rightKey || !host2.current) return;
    return T.attachTerminal(rightKey, host2.current);
  }, [rightKey]);

  // Deteksi pola error / exit code non-zero secara reaktif (pty-data / pty-exit, debounced 400ms; 0% CPU saat idle).
  useEffect(() => {
    if (!sessKey) {
      setErrorFp(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      if (!alive) return;
      const latest = getState().terminals.find((t) => t.key === sessKey);
      setErrorFp(detectErrorFingerprint(sessKey, latest?.status ?? sessStatus, latest?.exitCode ?? sessExitCode));
    };
    const schedule = (id: number) => {
      if (sessPtyId !== null && id !== sessPtyId) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        check();
      }, 400);
    };
    check();
    const offData = on<{ id: number }>("pty-data", ({ id }) => schedule(id));
    const offExit = on<{ id: number }>("pty-exit", ({ id }) => schedule(id));
    return () => {
      alive = false;
      if (timer !== null) clearTimeout(timer);
      void offData.then((fn) => fn());
      void offExit.then((fn) => fn());
    };
  }, [sessKey, sessPtyId, sessStatus, sessExitCode]);

  useEffect(() => {
    if (aiOpen) requestAnimationFrame(() => aiInputRef.current?.focus());
  }, [aiOpen]);

  const closeAiBar = () => {
    if (runIdRef.current) {
      const id = runIdRef.current;
      runIdRef.current = null;
      void import("../claude/agentIpc").then((m) => m.agentOnceCancelCall(id)).catch(() => {});
    }
    setAiBusy(false);
    setAiOpen(false);
    setAiPrompt("");
    if (sessKey) requestAnimationFrame(() => T.focusTerminal(sessKey));
  };

  const generateShellCmd = async () => {
    const q = aiPrompt.trim();
    if (!q || !sessKey || aiBusy) return;
    setAiBusy(true);
    const runId = `term-ai-${Date.now().toString(36)}`;
    runIdRef.current = runId;
    try {
      if (!(await ensureConsent())) {
        setAiBusy(false);
        runIdRef.current = null;
        return;
      }
      const agent = agentNow();
      const s = getState();
      const cwd = sess?.cwd || root || "";
      const cfg: Record<string, unknown> = {};
      if (agent === "acp") cfg.command = s.settings.acpCommand;
      if (agent === "byok") {
        const activeTab = useAgentSessions.getState().tabs.find((t) => t.key === useAgentSessions.getState().activeTabKey);
        const profileId = activeTab?.byokProfileId ?? useAgentSessions.getState().byokProfileId;
        if (profileId) cfg.profileId = profileId;
      }
      const fullPrompt =
        `Generate a single concise shell command for the user's request.\n` +
        `OS: ${platform}\nShell: ${shellName()}\nWorking directory: ${cwd || "."}\n` +
        `Return ONLY the raw shell command with no explanation, no markdown fences, and no trailing newline.\n\n` +
        `Request: ${q}`;
      const raw = await agentOnceCall(agent, runId, cwd, fullPrompt, Object.keys(cfg).length ? cfg : undefined);
      if (runIdRef.current !== runId) return;
      runIdRef.current = null;
      const cmd = stripShellFences(raw);
      if (!cmd) {
        toast(tl("AI tidak menghasilkan perintah shell."), "info");
        setAiBusy(false);
        return;
      }
      // Sisipkan ke PTY aktif TANPA menekan Enter agar pengguna meninjau dulu.
      T.writeToKey(sessKey, cmd);
      setAiBusy(false);
      setAiOpen(false);
      setAiPrompt("");
      requestAnimationFrame(() => T.focusTerminal(sessKey));
    } catch (e) {
      if (runIdRef.current === runId) {
        runIdRef.current = null;
        toast(errMsg(e), "error");
        setAiBusy(false);
      }
    }
  };

  const activeShared = sess ? T.getSharedTerminalInfo(sess.key) : null;
  const showFixFab = !!sessKey && !!errorFp && dismissedFp[sessKey] !== errorFp;

  if (!terminals.length) {
    return (
      <Empty
        icon={<TerminalSquare size={22} />}
        title={tl("Belum ada terminal")}
        action={
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
            <button className="btn btn-primary" onClick={() => void openShell()}>{tl("Buka terminal")}</button>
            {collabConnected && collabTerminals.map((ct) => (
              <button key={ct.terminalId} type="button" className="btn" onClick={() => void T.openRemoteSharedTerminal(ct)}>
                <Radio size={12} aria-hidden /> {ct.title} ({ct.readOnly ? "RO" : "RW"})
              </button>
            ))}
          </div>
        }
      >
        {tl("Terminal sungguhan ({shell}) di folder project.", { shell: shellName() })} <kbd className="kbd">{prettyKeys("Ctrl+`")}</kbd>
      </Empty>
    );
  }

  return (
    <div
      className="terminal-panel"
      style={{ position: "relative" }}
      onKeyDownCapture={(e) => {
        const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
        if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
          if (activeShared?.mode === "remote" && activeShared.readOnly) return;
          e.preventDefault();
          e.stopPropagation();
          if (aiOpen) closeAiBar();
          else setAiOpen(true);
        }
      }}
    >
      {showTabs && (
        <div className="term-tabs" role="tablist" aria-label={tl("Sesi terminal")}>
          <div className="term-tabs-scroll">
            {terminals.map((t) => {
              const info = T.getSharedTerminalInfo(t.key);
              return (
              <div key={t.key} role="tab" aria-selected={t.key === sess?.key} tabIndex={0} className={`term-tab ${t.key === sess?.key || t.key === right?.key ? "is-active" : ""} st-${t.status}`} onClick={() => setState({ activeTerminal: t.key })} onKeyDown={(e) => e.key === "Enter" && setState({ activeTerminal: t.key })}>
                {t.kind === "run" ? <Play size={11} aria-hidden /> : t.kind === "claude" ? <ActiveAgentIcon size={13} /> : <TerminalSquare size={11} aria-hidden />}
                <span className="term-title">{t.title}</span>
                {info && <span className="ci-badge" style={{ fontSize: 10 }}>{info.readOnly ? "RO" : "RW"}</span>}
                {t.status === "exited" && t.kind !== "shell" && <span className={`term-code ${t.exitCode === 0 ? "ok" : "bad"}`}>{t.exitCode ?? "?"}</span>}
                <button
                  className="term-x"
                  aria-label={tl("Tutup {name}", { name: t.title })}
                  onClick={(e) => {
                    e.stopPropagation();
                    void T.closeTerminal(t.key);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
              );
            })}
            <IconButton label={tl("Terminal baru")} keys="Ctrl+Shift+`" onClick={() => void openShell()}>
              <Plus size={13} />
            </IconButton>
            <IconButton label={right ? tl("Gabung terminal") : tl("Belah terminal")} keys="Mod+Shift+5" onClick={() => void T.toggleSplitTerminal()}>
              <Columns2 size={13} />
            </IconButton>
          </div>
          {sess && (
            <div className="term-tabs-actions">
              {activeShared?.mode === "remote" && activeShared.readOnly && (
                <span className="ci-badge" style={{ fontSize: 10 }}>
                  <Lock size={10} aria-hidden /> {lang === "en" ? "Read-only" : "Hanya-baca"}
                </span>
              )}
              {collabConnected && (!activeShared || activeShared.mode === "host") && (
                <IconButton
                  label={
                    activeShared
                      ? activeShared.readOnly
                        ? lang === "en" ? "Shared (RO) — click for R/W" : "Dibagikan (RO) — klik untuk R/W"
                        : lang === "en" ? "Shared (R/W) — click for RO" : "Dibagikan (R/W) — klik untuk RO"
                      : lang === "en" ? "Share terminal via Live Share" : "Bagikan terminal via Live Share"
                  }
                  active={!!activeShared}
                  onClick={() => T.shareLiveShareTerminal(sess.key, activeShared ? !activeShared.readOnly : true)}
                >
                  <Radio size={13} />
                </IconButton>
              )}
              {!(activeShared?.mode === "remote" && activeShared.readOnly) && (
                <IconButton label={tl("Buat perintah shell dengan AI")} keys="Mod+K" active={aiOpen} onClick={() => (aiOpen ? closeAiBar() : setAiOpen(true))}>
                  <Sparkles size={13} />
                </IconButton>
              )}
              {activeShared?.mode !== "remote" && sess.kind === "run" && (
                <IconButton label={sess.status === "running" ? tl("Jalankan ulang") : tl("Jalankan lagi")} onClick={() => void T.rerun(sess.key)}>
                  <RotateCw size={13} />
                </IconButton>
              )}
              {activeShared?.mode !== "remote" && sess.status === "running" && (
                <IconButton label={tl("Hentikan")} tone="danger" onClick={() => void T.stopTerminal(sess.key)}>
                  <Square size={12} />
                </IconButton>
              )}
              <IconButton label={tl("Minta agen AI menjelaskan output ini")} onClick={() => void explainTerminal(sess.key)}>
                <ActiveAgentIcon size={15} />
              </IconButton>
              <IconButton label={tl("Bersihkan")} onClick={() => T.clearTerminal(sess.key)}>
                <Trash2 size={13} />
              </IconButton>
            </div>
          )}
        </div>
      )}

      {aiOpen && (
        <form
          className="term-ai-bar"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 10px",
            background: "var(--surface-2)",
            borderBottom: "1px solid var(--border)",
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void generateShellCmd();
          }}
        >
          <Sparkles size={13} style={{ color: "var(--accent)", flexShrink: 0 }} aria-hidden />
          <input
            ref={aiInputRef}
            className="input"
            style={{ flex: 1, minWidth: 0 }}
            value={aiPrompt}
            disabled={aiBusy}
            placeholder={tl("Jelaskan perintah shell yang ingin dibuat ({shell}), lalu Enter…", { shell: shellName() })}
            onChange={(e) => setAiPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeAiBar();
              }
            }}
            aria-label={tl("Buat perintah shell dengan AI")}
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={aiBusy || !aiPrompt.trim()}>
            {aiBusy ? <Loader2 size={12} className="spin" aria-hidden /> : <Sparkles size={12} aria-hidden />} {tl("Buat")}
          </button>
          <IconButton label={tl("Tutup")} onClick={closeAiBar}>
            <X size={12} />
          </IconButton>
        </form>
      )}

      {right ? (
        <div className="term-split">
          <div className="term-stage" ref={host} onClick={() => T.focusTerminal(sess?.key ?? null)} />
          <div className="term-stage term-stage-right" ref={host2} onClick={() => T.focusTerminal(right.key)} aria-label={right.title} />
        </div>
      ) : (
        <div className="term-stage" ref={host} onClick={() => T.focusTerminal(sess?.key ?? null)} />
      )}

      {showFixFab && sess && (
        <div
          className="term-fix-fab"
          style={{
            position: "absolute",
            right: 14,
            bottom: 14,
            zIndex: 15,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "4px 6px 4px 10px",
            borderRadius: 999,
            background: "var(--surface-3)",
            border: "1px solid color-mix(in srgb, var(--accent) 55%, var(--border))",
            boxShadow: "0 6px 20px rgba(0, 0, 0, 0.28)",
          }}
        >
          <button
            type="button"
            className="btn btn-sm btn-primary"
            style={{ borderRadius: 999, gap: 5 }}
            onClick={() => {
              setDismissedFp((cur) => ({ ...cur, [sess.key]: errorFp! }));
              void explainTerminal(sess.key);
            }}
          >
            <Sparkles size={12} aria-hidden /> {tl("Perbaiki Error dengan AI")}
          </button>
          <IconButton
            label={tl("Tutup saran")}
            onClick={() => setDismissedFp((cur) => ({ ...cur, [sess.key]: errorFp! }))}
          >
            <X size={12} />
          </IconButton>
        </div>
      )}
    </div>
  );
}
