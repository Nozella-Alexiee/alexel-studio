import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUp, GitBranch, History, Play, RotateCcw, ShieldCheck, X } from "lucide-react";
import { useApp } from "../lib/appContext";
import { useSpringTabs } from "../lib/useSpringTabs";
import {
  evaluateCartBuffer,
  INITIAL_WORKBENCH_CODE,
  QUICK_FIX_CODE,
  tokenizeTs,
  type SandboxResult,
} from "../lib/safeSandbox";

const ACTIVE_AGENTS = ["Antigravity", "Claude Code", "Codex", "ACP", "Ollama (local)"] as const;
type AgentName = (typeof ACTIVE_AGENTS)[number];
type RemoteMode = "ssh" | "wsl" | "docker" | "webrtc";

const REMOTE_INFO: Record<
  RemoteMode,
  { cmd: string; out: string; detail: string; target: string; rtt: string }
> = {
  ssh: {
    cmd: "$ ssh deploy@prod-sgp --alexel-daemon=v4",
    out: "Multiplexed RPC connected · 17 ms RTT",
    detail: "Remote FS, @parcel/watcher, pyright LSP, and -L 5173 port forwarding active.",
    target: "prod-sgp",
    rtt: "17 ms",
  },
  wsl: {
    cmd: "$ wsl.exe --exec alexel-daemon --distro Ubuntu",
    out: "Local WSL2 bridge active · 2 ms RTT",
    detail: "Native Linux toolchain and language servers inside your Windows workspace.",
    target: "WSL2 Ubuntu",
    rtt: "2 ms",
  },
  docker: {
    cmd: "$ docker exec -i devcontainer alexel-daemon",
    out: "Attached to node:22-bookworm container",
    detail: "Develop directly inside reproducible devcontainers with zero local pollution.",
    target: "node:22",
    rtt: "container",
  },
  webrtc: {
    cmd: "$ alexel share --transport=webrtc-p2p",
    out: "CRDT DataChannel synced · 2 cursors",
    detail: "Follow-mode, shared terminals, and collaborative AI diff review over P2P.",
    target: "2 cursors",
    rtt: "P2P CRDT",
  },
};

const SPINNER = ["·", "✢", "✽", "✻", "✶", "*"];
const RECENT_SESSIONS: ReadonlyArray<{ id: string; title: string; agent: AgentName; meta: string }> = [
  { id: "s1", title: "Fix discount threshold in cart.ts", agent: "Antigravity", meta: "14/14 passed · 4m ago" },
  { id: "s2", title: "Add Postgres index on orders.status", agent: "Claude Code", meta: "Worktree clean · 1h ago" },
  { id: "s3", title: "Audit Remote v4 reconnection", agent: "Ollama (local)", meta: "Offline session · yesterday" },
];

function SpotlightCard({
  className,
  delay,
  children,
}: {
  className: string;
  delay?: "0" | "1" | "2";
  children: ReactNode;
}) {
  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${(e.clientX - rect.left).toFixed(0)}px`);
    el.style.setProperty("--my", `${(e.clientY - rect.top).toFixed(0)}px`);
  };
  return (
    <div className={`sb-card reveal ${className}`} data-delay={delay} onMouseMove={onMove}>
      <div className="sb-inner">{children}</div>
    </div>
  );
}

/**
 * Raycast-inspired Asymmetric 12-Column Mouse-Spotlight Bento.
 * Every card tracks cursor coordinates with a subtle sapphire machined-edge catchlight.
 */
export function SpotlightBento() {
  const { t, showToast } = useApp();

  // Multi-agent streaming replay — auto-starts on scroll into view (ZERO Gemini CLI)
  const [agent, setAgent] = useState<AgentName>("Antigravity");
  const [step, setStep] = useState(0);
  const [spinIdx, setSpinIdx] = useState(0);
  const [tokens, setTokens] = useState(0);
  const [runId, setRunId] = useState(0);
  const [aiInView, setAiInView] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);

  // Live zero-eval code sandbox with syntax-highlighted overlay
  const [code, setCode] = useState(INITIAL_WORKBENCH_CODE);
  const [sandboxRes, setSandboxRes] = useState<SandboxResult>(() =>
    evaluateCartBuffer(INITIAL_WORKBENCH_CODE)
  );
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const tokenLines = useMemo(() => tokenizeTs(code), [code]);

  // Remote v4 & Live Share tabs + spring-sliding pill refs
  const [remoteMode, setRemoteMode] = useState<RemoteMode>("ssh");
  const agentTabsRef = useRef<HTMLDivElement>(null);
  const agentPillRef = useRef<HTMLSpanElement>(null);
  const remoteTabsRef = useRef<HTMLDivElement>(null);
  const remotePillRef = useRef<HTMLSpanElement>(null);
  useSpringTabs(agentTabsRef, agentPillRef, agent);
  useSpringTabs(remoteTabsRef, remotePillRef, remoteMode);

  // Pre-push Secret Guard interactive flow
  const [gitState, setGitState] = useState<"idle" | "composing" | "pushing" | "done">("idle");
  const [commitMsg, setCommitMsg] = useState("Fix member discount threshold");
  const pushTimer = useRef<number | null>(null);

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setAiInView(true);
      setRunId(1);
      return;
    }
    const obs = new IntersectionObserver(
      ([entry]) => {
        setAiInView(entry.isIntersecting);
        if (entry.isIntersecting) setRunId((n) => (n === 0 ? 1 : n));
      },
      { threshold: 0.16 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (step >= 6) return;
    const iv = window.setInterval(() => setSpinIdx((s) => (s + 1) % SPINNER.length), 130);
    const tIv = window.setInterval(
      () => setTokens((cur) => (cur >= 350 ? 350 : Math.min(350, cur + 19))),
      170
    );
    return () => {
      window.clearInterval(iv);
      window.clearInterval(tIv);
    };
  }, [step, runId]);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setStep(6);
      setTokens(350);
      return;
    }
    if (runId === 0) return;
    setStep(0);
    setTokens(0);
    const delays = [320, 880, 1750, 2650, 3550, 4450];
    const ids = delays.map((ms, i) => window.setTimeout(() => setStep(i + 1), ms));
    return () => ids.forEach((id) => window.clearTimeout(id));
  }, [runId, agent]);

  // Relaxed auto-replay every 11s while visible and history sheet is closed
  useEffect(() => {
    if (!aiInView || histOpen || runId === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const loop = window.setInterval(() => setRunId((n) => n + 1), 11000);
    return () => window.clearInterval(loop);
  }, [aiInView, histOpen, runId]);

  useEffect(() => {
    return () => {
      if (pushTimer.current !== null) window.clearTimeout(pushTimer.current);
    };
  }, []);

  const syncCodeScroll = () => {
    const ta = taRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const runSandbox = (src = code) => {
    setSandboxBusy(true);
    window.setTimeout(() => {
      setSandboxRes(evaluateCartBuffer(src));
      setSandboxBusy(false);
    }, 260);
  };

  const triggerPush = () => {
    setGitState("pushing");
    if (pushTimer.current !== null) window.clearTimeout(pushTimer.current);
    pushTimer.current = window.setTimeout(() => setGitState("done"), 1800);
  };

  const remote = REMOTE_INFO[remoteMode];
  const hasHint = sandboxRes.ok && sandboxRes.diagnostics.length > 0;

  return (
    <section className="sec" id="bento" ref={sectionRef}>
      <div className="sec-beam" aria-hidden="true" />
      <div className="wrap">
        <div className="mb-lg reveal">
          <div className="label">{t("bento.label")}</div>
          <h2 className="h2">{t("bento.title")}</h2>
        </div>

        <div className="sb-grid">
          {/* Row 1: Balanced 6 + 6 (Multi-Agent Panel + Live Zero-Eval Sandbox) */}
          <SpotlightCard className="sb-span-6" delay="0">
            <div className="sb-head">
              <div className="sb-head-copy">
                <h3 className="sb-title">{t("bento.ai.title")}</h3>
                <p className="small-copy mt-xs">{t("bento.ai.sub")}</p>
              </div>
              <div className="sb-head-actions">
                <button
                  type="button"
                  className={histOpen ? "icon-ctrl on" : "icon-ctrl"}
                  onClick={() => setHistOpen((v) => !v)}
                  aria-label={t("bento.ai.history")}
                  title={t("bento.ai.history")}
                >
                  <History size={14} />
                </button>
                <button
                  type="button"
                  className="icon-ctrl"
                  onClick={() => {
                    setHistOpen(false);
                    setRunId((n) => n + 1);
                  }}
                  aria-label={t("bento.ai.replay")}
                  title={t("bento.ai.replay")}
                >
                  <RotateCcw size={14} />
                </button>
              </div>
            </div>

            <div className="sb-tabs mt-sm" ref={agentTabsRef} role="tablist" aria-label="Active AI agents">
              <span className="spring-pill" ref={agentPillRef} aria-hidden="true" />
              {ACTIVE_AGENTS.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={agent === name}
                  className={agent === name ? "sb-tab on" : "sb-tab"}
                  onClick={() => {
                    setHistOpen(false);
                    setAgent(name);
                    setRunId((n) => n + 1);
                  }}
                >
                  {agent === name && <span className="agent-live-dot" aria-hidden="true" />}
                  <span>{name}</span>
                </button>
              ))}
            </div>

            <div className="sb-terminal">
              <div className="sb-term-bar">
                <span className="xs-copy">alexel-worktree · cart.ts</span>
                <span className={step < 6 ? "sb-term-state txt-blue" : "sb-term-state txt-green"}>
                  {step < 6 ? `Streaming · ↓ ${tokens} tok` : `Done · ${tokens} tokens`}
                </span>
              </div>
              {step >= 1 && (
                <div className="cli-line txt-ink">
                  <span className="txt-blue">❯ </span>fix the discount threshold in cart.ts
                  {step < 6 && <span className="cli-caret" aria-hidden="true" />}
                </div>
              )}
              {step >= 2 && (
                <div className="cli-line txt-muted">
                  <span className="cli-spin">{step < 6 ? SPINNER[spinIdx] : "●"}</span>
                  {step < 3
                    ? ` ${agent} calling alexel-mcp (GetDiagnostics)…`
                    : " Called alexel-mcp · isolated git worktree ready"}
                </div>
              )}
              {step >= 4 && (
                <div className="cli-line col-gap-xs">
                  <div className="cli-diff-del">- const discount = member ? sub * 0.1 : 0;</div>
                  <div className="cli-diff-add">
                    + const discount = member &amp;&amp; sub &gt; 100_000 ? Math.round(sub * 0.1) : 0;
                  </div>
                </div>
              )}
              {step >= 5 && (
                <div className="cli-line txt-green">
                  $ vitest run cart.test.ts · 14/14 passed (26 ms)
                </div>
              )}
              {step >= 6 && (
                <div className="cli-line txt-blue">
                  Worktree Test-Gate passed · ready for diff approval
                </div>
              )}

              {histOpen && (
                <div className="sb-hist-sheet" role="dialog" aria-label="Recent agent sessions">
                  <div className="row-between mb-sm">
                    <span className="small-copy txt-ink">Recent sessions</span>
                    <button
                      type="button"
                      className="icon-ctrl"
                      onClick={() => setHistOpen(false)}
                      aria-label="Close history"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="col-gap-xs">
                    {RECENT_SESSIONS.map((s) => (
                      <button
                        type="button"
                        className="hist-row"
                        key={s.id}
                        onClick={() => {
                          setAgent(s.agent);
                          setHistOpen(false);
                          setRunId((n) => n + 1);
                        }}
                      >
                        <span className="small-copy txt-ink">{s.title}</span>
                        <span className="xs-copy">
                          {s.agent} · {s.meta}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </SpotlightCard>

          <SpotlightCard className="sb-span-6" delay="1">
            <div className="sb-head">
              <div className="sb-head-copy">
                <h3 className="sb-title">{t("bento.sandbox.title")}</h3>
                <p className="small-copy mt-xs">{t("bento.sandbox.sub")}</p>
              </div>
              <div className="sb-head-actions">
                <span className={hasHint ? "sb-status-pill warn" : "sb-status-pill ok"}>
                  {hasHint ? "ts7006" : t("bento.sandbox.clean")}
                </span>
                <button
                  type="button"
                  className="copy-inline"
                  onClick={() => {
                    setCode(QUICK_FIX_CODE);
                    runSandbox(QUICK_FIX_CODE);
                    showToast("Types applied");
                  }}
                >
                  Quick Fix
                </button>
              </div>
            </div>

            <div className="sb-code-shell">
              <div className="sb-code-gutter" ref={gutterRef} aria-hidden="true">
                {tokenLines.map((_, idx) => (
                  <span key={idx}>{idx + 1}</span>
                ))}
              </div>
              <div className="sb-code-stage">
                <pre className="sb-code-pre" ref={preRef} aria-hidden="true">
                  {tokenLines.map((line, i) => (
                    <span className="sb-code-line" key={i}>
                      {line.map((tok, j) => (
                        <span className={`tok-${tok.kind}`} key={j}>
                          {tok.text}
                        </span>
                      ))}
                      {"\n"}
                    </span>
                  ))}
                </pre>
                <textarea
                  ref={taRef}
                  className="sb-code-input"
                  aria-label="Editable cart.ts snippet"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  wrap="off"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onScroll={syncCodeScroll}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      runSandbox();
                    }
                  }}
                />
              </div>
            </div>

            <div className="sb-run-bar">
              <div className="sb-run-out mono">
                {sandboxBusy ? (
                  <span className="txt-faint">Running…</span>
                ) : sandboxRes.ok ? (
                  <span className="txt-green">
                    total: {sandboxRes.total.toLocaleString()} · exit 0
                  </span>
                ) : (
                  <span className="txt-err">{sandboxRes.message}</span>
                )}
              </div>
              <button
                type="button"
                className="btn-blue sm-pill"
                onClick={() => runSandbox()}
              >
                <Play size={11} />
                <span>{t("bento.sandbox.run")}</span>
              </button>
            </div>
          </SpotlightCard>

          {/* Row 2: Col 5 (Remote v4 & Live Share) + Col 7 (Git Secret Guard) */}
          <SpotlightCard className="sb-span-5" delay="0">
            <h3 className="sb-title">{t("bento.remote.title")}</h3>
            <p className="small-copy mt-xs">{t("bento.remote.sub")}</p>

            <div className="sb-tabs mt-sm" ref={remoteTabsRef} role="tablist" aria-label="Remote connection modes">
              <span className="spring-pill" ref={remotePillRef} aria-hidden="true" />
              {(["ssh", "wsl", "docker", "webrtc"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={remoteMode === m}
                  className={remoteMode === m ? "sb-tab on" : "sb-tab"}
                  onClick={() => setRemoteMode(m)}
                >
                  {m === "webrtc" ? "Live Share" : m.toUpperCase()}
                </button>
              ))}
            </div>

            <div className="sb-remote-out">
              <div className="remote-topo" aria-hidden="true">
                <span className="topo-node">Local IDE</span>
                <span className="remote-wire">
                  <span className="remote-packet" />
                  <span className="topo-rtt">{remote.rtt}</span>
                </span>
                <span className="topo-node active">{remote.target}</span>
              </div>
              <div className="mono xs-copy txt-ink mt-sm">{remote.cmd}</div>
              <div className="mono xs-copy txt-green mt-xs">{remote.out}</div>
              <p className="small-copy mt-sm">{remote.detail}</p>
            </div>
          </SpotlightCard>

          <SpotlightCard className="sb-span-7" delay="1">
            <div className="sb-head">
              <div className="sb-head-copy">
                <h3 className="sb-title">{t("bento.git.title")}</h3>
                <p className="small-copy mt-xs">{t("bento.git.sub")}</p>
              </div>
              <div className="sb-head-actions">
                <button
                  type="button"
                  className="icon-ctrl"
                  onClick={() => {
                    if (pushTimer.current !== null) window.clearTimeout(pushTimer.current);
                    setGitState("idle");
                  }}
                  aria-label={t("bento.git.reset")}
                  title={t("bento.git.reset")}
                >
                  <RotateCcw size={14} />
                </button>
              </div>
            </div>

            <div className="sb-git-grid">
              <div className="gh-files-wrap">
                {gitState === "pushing" && <div className="gh-scan-beam" aria-hidden="true" />}
                <div className="gh-files">
                  <div className="gh-file">
                    <span className="mono">src/pricing/cart.ts</span>
                    <span className="gh-badge gh-badge-safe">Safe</span>
                  </div>
                  <div className="gh-file">
                    <span className="mono">.env</span>
                    <span className={gitState === "done" ? "gh-badge gh-badge-skip" : "gh-badge gh-badge-warn"}>
                      {gitState === "done" ? "Skipped" : "Secret risk"}
                    </span>
                  </div>
                  <div className="gh-file">
                    <span className="mono">deploy.pem</span>
                    <span className={gitState === "done" ? "gh-badge gh-badge-skip" : "gh-badge gh-badge-warn"}>
                      {gitState === "done" ? "Skipped" : "Private key"}
                    </span>
                  </div>
                </div>
              </div>

              <div className="col-gap-sm">
                {gitState === "idle" && (
                  <button
                    type="button"
                    className="btn-subtle gh-open-btn"
                    onClick={() => setGitState("composing")}
                  >
                    <GitBranch size={14} />
                    <span>{t("bento.git.open")}</span>
                  </button>
                )}

                {(gitState === "composing" || gitState === "pushing") && (
                  <div className="col-gap-xs">
                    <div className="gh-composer">
                      <input
                        type="text"
                        className="gh-input"
                        value={commitMsg}
                        onChange={(e) => setCommitMsg(e.target.value)}
                        disabled={gitState === "pushing"}
                        aria-label="Commit message"
                      />
                      <button
                        type="button"
                        className="gh-go"
                        onClick={triggerPush}
                        disabled={gitState === "pushing"}
                        aria-label={t("bento.git.push")}
                      >
                        {gitState === "pushing" ? (
                          <span className="gh-spinner" aria-hidden="true" />
                        ) : (
                          <ArrowUp size={16} />
                        )}
                      </button>
                    </div>
                    {gitState === "pushing" && (
                      <span className="xs-copy txt-blue" role="status" aria-live="polite">
                        {t("bento.git.scanning")}
                      </span>
                    )}
                  </div>
                )}

                {gitState === "done" && (
                  <div className="gh-report" role="status" aria-live="polite">
                    <ShieldCheck size={14} className="txt-blue" aria-hidden="true" /> Pushed 1 file.
                    Skipped <span className="mono">.env</span> &amp;{" "}
                    <span className="mono">deploy.pem</span> before upload.
                  </div>
                )}
              </div>
            </div>
          </SpotlightCard>
        </div>
      </div>
    </section>
  );
}
