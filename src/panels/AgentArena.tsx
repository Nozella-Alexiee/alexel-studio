import { Check, FlaskConical, GitMerge, Layers, Play, RefreshCw, Square, Swords, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { agentInfo, PRIMARY_AGENTS, type AgentId } from "../agents/registry";
import * as A from "../app/actions";
import { AgentIcon } from "../components/AgentIcon";
import { CodeDiffView, parseUnifiedDiff, type DiffFile } from "../components/CodeDiffView";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { api, errMsg, on, type OrchestratorRunView, type TestGateReport } from "../lib/ipc";
import { modKey } from "../lib/keys";
import { confirmDialog, toast, useStore } from "../state/store";

type ArenaMode = "arena" | "orchestrator";
let requestedMode: ArenaMode = "arena";

export function openOrchestratorView() {
  requestedMode = "orchestrator";
  A.openAgentArena();
  window.dispatchEvent(new CustomEvent("alexel:arena-mode", { detail: "orchestrator" }));
}

interface ContenderState {
  agent: AgentId;
  branch: string;
  status: "running" | "done" | "error" | "cancelled";
  output: string;
  error?: string;
  testing?: boolean;
  testGate?: TestGateReport | null;
}

export default function AgentArena() {
  const root = useStore((s) => s.root);
  const [mode, setMode] = useState<ArenaMode>(() => requestedMode);
  const [selected, setSelected] = useState<AgentId[]>(["claude", "codex"]);
  const [prompt, setPrompt] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const runIdRef = useRef<string | null>(null);
  const pendingStartRef = useRef(false);
  const bufferedEventsRef = useRef<{ type: "event" | "done"; payload: any }[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [contenders, setContenders] = useState<Record<string, ContenderState>>({});
  const [diffView, setDiffView] = useState<{ label: string; patch: string; stat: string; files: DiffFile[]; activeFile: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [merging, setMerging] = useState(false);
  const [conflictRunId, setConflictRunId] = useState<string | null>(null);
  const hasMergeConflict = !!runId && conflictRunId === runId;

  // Orchestrator v2 state
  const [orchAgent, setOrchAgent] = useState<AgentId>("claude");
  const [orchPrompt, setOrchPrompt] = useState("");
  const [orchRequireTests, setOrchRequireTests] = useState(true);
  const [orchRuns, setOrchRuns] = useState<OrchestratorRunView[]>([]);
  const [orchBusy, setOrchBusy] = useState(false);

  useEffect(() => {
    const onMode = (e: Event) => {
      const next = (e as CustomEvent<ArenaMode>).detail;
      if (next === "arena" || next === "orchestrator") setMode(next);
    };
    window.addEventListener("alexel:arena-mode", onMode);
    return () => window.removeEventListener("alexel:arena-mode", onMode);
  }, []);

  const loadOrchestratorRuns = useCallback(async () => {
    try {
      setOrchRuns(await api.orchestratorList());
    } catch {
      /* ignore in preview if unsupported */
    }
  }, []);

  // Rehydrate active Arena run + Orchestrator v2 runs on mount so closing/reopening tab preserves state.
  useEffect(() => {
    let alive = true;
    void api
      .arenaList()
      .then((runs) => {
        if (!alive || !runs.length || runIdRef.current) return;
        const latest = runs.find((r) => !root || r.repoDir === root) ?? runs[0];
        if (!latest || latest.winner) return;
        const init: Record<string, ContenderState> = {};
        for (const c of latest.contenders) {
          init[c.agent] = {
            agent: c.agent as AgentId,
            branch: c.branch,
            status: (c.status as ContenderState["status"]) || "done",
            output: c.output ?? "",
            ...(c.error ? { error: c.error } : {}),
          };
        }
        runIdRef.current = latest.id;
        setRunId(latest.id);
        setPrompt(latest.prompt);
        setContenders(init);
      })
      .catch(() => {});
    void loadOrchestratorRuns();
    const uOrch = on<OrchestratorRunView>("orchestrator-event", (run) => {
      setOrchRuns((cur) => {
        const idx = cur.findIndex((r) => r.id === run.id);
        if (idx >= 0) {
          const next = [...cur];
          next[idx] = run;
          return next;
        }
        return [run, ...cur];
      });
    });
    return () => {
      alive = false;
      void uOrch.then((fn) => fn());
    };
  }, [root, loadOrchestratorRuns]);

  const applyArenaEvent = (p: { runId: string; agent: AgentId; output: string; status: ContenderState["status"] }) => {
    setContenders((cur) => ({
      ...cur,
      [p.agent]: {
        ...(cur[p.agent] ?? { agent: p.agent, branch: "", status: p.status, output: "" }),
        output: p.output,
        status: p.status,
      },
    }));
  };

  const applyArenaDone = (p: { runId: string; agent: AgentId; status: ContenderState["status"]; error?: string | null }) => {
    setContenders((cur) => ({
      ...cur,
      [p.agent]: {
        ...(cur[p.agent] ?? { agent: p.agent, branch: "", status: p.status, output: "" }),
        status: p.status,
        ...(p.error ? { error: p.error } : {}),
      },
    }));
  };

  useEffect(() => {
    const u1 = on<{ runId: string; agent: AgentId; output: string; status: ContenderState["status"] }>("arena-event", (p) => {
      if (runIdRef.current) {
        if (p.runId === runIdRef.current) applyArenaEvent(p);
      } else if (pendingStartRef.current) {
        bufferedEventsRef.current.push({ type: "event", payload: p });
      }
    });
    const u2 = on<{ runId: string; agent: AgentId; status: ContenderState["status"]; error?: string | null }>("arena-done", (p) => {
      if (runIdRef.current) {
        if (p.runId === runIdRef.current) applyArenaDone(p);
      } else if (pendingStartRef.current) {
        bufferedEventsRef.current.push({ type: "done", payload: p });
      }
    });
    return () => {
      void u1.then((fn) => fn());
      void u2.then((fn) => fn());
    };
  }, []);

  const toggleAgent = (id: AgentId) => {
    setSelected((cur) => {
      if (cur.includes(id)) return cur.length > 2 ? cur.filter((x) => x !== id) : cur;
      if (cur.length >= 3) return [...cur.slice(1), id];
      return [...cur, id];
    });
  };

  const start = async () => {
    if (!root) return toast(tl("Buka folder Git terlebih dahulu."), "info");
    if (!prompt.trim()) return toast(tl("Masukkan prompt untuk Agent Arena."), "info");
    setBusy(true);
    setDiffView(null);
    setConflictRunId(null);
    pendingStartRef.current = true;
    bufferedEventsRef.current = [];
    try {
      const res = await api.arenaStart({ repoDir: root, prompt: prompt.trim(), agents: selected });
      const init: Record<string, ContenderState> = {};
      for (const c of res.contenders) {
        init[c.agent] = { agent: c.agent as AgentId, branch: c.branch, status: "running", output: "" };
      }
      runIdRef.current = res.runId;
      pendingStartRef.current = false;
      setRunId(res.runId);
      setContenders(init);
      for (const ev of bufferedEventsRef.current) {
        if (ev.payload?.runId !== res.runId) continue;
        if (ev.type === "event") applyArenaEvent(ev.payload);
        else applyArenaDone(ev.payload);
      }
      bufferedEventsRef.current = [];
    } catch (e) {
      pendingStartRef.current = false;
      bufferedEventsRef.current = [];
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const loadDiff = async (agent: AgentId) => {
    if (!runId) return;
    try {
      const d = await api.arenaDiff(runId, agent);
      const patch = d.patch || "";
      const files = parseUnifiedDiff(patch);
      setDiffView({ label: agentInfo(agent).name, patch: patch || tl("(tidak ada perubahan berkas)"), stat: d.stat, files, activeFile: 0 });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const runTestGate = async (agent: AgentId) => {
    const currentRunId = runId;
    if (!currentRunId) return;
    setContenders((cur) => (cur[agent] ? { ...cur, [agent]: { ...cur[agent], testing: true } } : cur));
    try {
      const report = await api.arenaTestGate(currentRunId, agent);
      if (runIdRef.current !== currentRunId) return;
      setContenders((cur) => (cur[agent] ? { ...cur, [agent]: { ...cur[agent], testing: false, testGate: report } } : cur));
      toast(
        report.status === "passed"
          ? tl("Test-Gate lulus: {summary}", { summary: report.summary })
          : report.status === "skipped"
            ? report.summary
            : tl("Test-Gate gagal: {summary}", { summary: report.summary }),
        report.status === "failed" ? "error" : "success"
      );
    } catch (e) {
      if (runIdRef.current !== currentRunId) return;
      setContenders((cur) => (cur[agent] ? { ...cur, [agent]: { ...cur[agent], testing: false } } : cur));
      toast(errMsg(e), "error");
    }
  };

  const mergeWinner = async (agent: AgentId) => {
    if (!runId || merging || hasMergeConflict) return;
    const ok = await confirmDialog(
      tl("Gabungkan hasil {name}?", { name: agentInfo(agent).name }),
      tl("Branch pemenang akan di-merge ke branch utama, dan worktree agen lain akan dibersihkan otomatis."),
      tl("Merge Pemenang")
    );
    if (!ok) return;
    setMerging(true);
    try {
      const r = await api.arenaPickWinner(runId, agent);
      void A.refreshGit();
      if (r.conflicts) {
        setConflictRunId(runId);
        toast(tl("Merge memiliki konflik. Selesaikan konflik di Git Panel."), "info");
      } else if (!r.ok) {
        toast(r.output || tl("Merge gagal."), "error");
      } else {
        toast(tl("Berhasil merge {name} dan membersihkan worktree lain.", { name: agentInfo(agent).name }), "success");
        runIdRef.current = null;
        setRunId(null);
        setConflictRunId(null);
        setContenders({});
        setDiffView(null);
      }
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setMerging(false);
    }
  };

  const startOrchRun = async () => {
    if (!root) return toast(tl("Buka folder Git terlebih dahulu."), "info");
    if (!orchPrompt.trim()) return toast(tl("Masukkan prompt tugas untuk Orchestrator."), "info");
    setOrchBusy(true);
    try {
      const run = await api.orchestratorStart({
        repoDir: root,
        prompt: orchPrompt.trim(),
        agent: orchAgent,
        requireTestGate: orchRequireTests,
      });
      setOrchPrompt("");
      setOrchRuns((cur) => [run, ...cur.filter((r) => r.id !== run.id)]);
      toast(tl("Tugas Orchestrator dimulai di worktree {branch}.", { branch: run.branch }), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setOrchBusy(false);
    }
  };

  const openOrchDiff = async (run: OrchestratorRunView) => {
    try {
      const d = await api.orchestratorDiff(run.id);
      const patch = d.patch || "";
      const files = parseUnifiedDiff(patch);
      setDiffView({
        label: `${agentInfo(run.agent as AgentId).name} · ${run.branch}`,
        patch: patch || tl("(tidak ada perubahan berkas)"),
        stat: d.stat,
        files,
        activeFile: 0,
      });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const mergeOrchRun = async (run: OrchestratorRunView, forceBypass = false) => {
    if (forceBypass) {
      const ok = await confirmDialog(
        tl("Abaikan kegagalan Test-Gate dan merge?"),
        tl("Test-Gate pada {branch} gagal. Tetap gabungkan ke branch utama?", { branch: run.branch }),
        tl("Tetap Merge"),
        true
      );
      if (!ok) return;
    }
    try {
      const r = await api.orchestratorMerge(run.id, forceBypass);
      void A.refreshGit();
      if (r.conflicts) toast(tl("Merge memiliki konflik. Selesaikan konflik di Git Panel."), "info");
      else if (!r.ok) toast(r.output || tl("Merge gagal."), "error");
      else toast(tl("Berhasil merge {branch}.", { branch: run.branch }), "success");
      await loadOrchestratorRuns();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const discardAll = async () => {
    if (!runId) return;
    try {
      await api.arenaCleanup(runId);
      runIdRef.current = null;
      setRunId(null);
      setConflictRunId(null);
      setContenders({});
      setDiffView(null);
      toast(tl("Semua worktree Arena dibersihkan."), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const list = Object.values(contenders);

  return (
    <div style={{ padding: 16, height: "100%", overflow: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {mode === "arena" ? <Swords size={18} aria-hidden /> : <Layers size={18} aria-hidden />}
        <h2 style={{ margin: 0, fontSize: 16 }}>
          {mode === "arena" ? tl("Parallel Agent Arena") : tl("Orchestrator v2 (Worktree + Test-Gate)")}
        </h2>
        <div style={{ display: "inline-flex", gap: 4, marginLeft: "auto" }} role="tablist" aria-label={tl("Mode multi-agen")}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "arena"}
            className={`chip ${mode === "arena" ? "is-on" : ""}`}
            onClick={() => {
              requestedMode = "arena";
              setMode("arena");
            }}
          >
            <Swords size={12} aria-hidden /> Arena
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "orchestrator"}
            className={`chip ${mode === "orchestrator" ? "is-on" : ""}`}
            onClick={() => {
              requestedMode = "orchestrator";
              setMode("orchestrator");
              void loadOrchestratorRuns();
            }}
          >
            <Layers size={12} aria-hidden /> Orchestrator v2{orchRuns.length > 0 ? ` (${orchRuns.length})` : ""}
          </button>
        </div>
      </div>

      {mode === "orchestrator" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {PRIMARY_AGENTS.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`chip ${orchAgent === a.id ? "is-on" : ""}`}
                onClick={() => setOrchAgent(a.id)}
              >
                <AgentIcon agent={a.id} size={13} />
                <span>{a.short}</span>
              </button>
            ))}
            <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, marginLeft: "auto" }}>
              <input type="checkbox" checked={orchRequireTests} onChange={(e) => setOrchRequireTests(e.target.checked)} />
              <span>{tl("Wajib lulus Test-Gate sebelum merge")}</span>
            </label>
            <IconButton label={tl("Muat ulang")} onClick={() => void loadOrchestratorRuns()}>
              <RefreshCw size={13} />
            </IconButton>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <textarea
              className="input"
              rows={2}
              style={{ flex: 1 }}
              aria-label={tl("Prompt Orchestrator v2")}
              placeholder={tl("Jalankan tugas latar di Git Worktree terisolasi dengan verifikasi Test-Gate otomatis…")}
              value={orchPrompt}
              onChange={(e) => setOrchPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && modKey(e) && !orchBusy) {
                  e.preventDefault();
                  void startOrchRun();
                }
              }}
            />
            <button type="button" className="btn btn-claude" disabled={orchBusy} onClick={() => void startOrchRun()}>
              <Play size={14} aria-hidden /> {tl("Jalankan Tugas")}
            </button>
          </div>
          {orchRuns.length === 0 ? (
            <p className="hint">{tl("Belum ada tugas Orchestrator. Mulai tugas baru untuk menjalankan agen di worktree latar dengan Test-Gate.")}</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {orchRuns.map((run) => (
                <div
                  key={run.id}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    background: "var(--surface-2)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <AgentIcon agent={run.agent} size={14} badge />
                    <strong>{agentInfo(run.agent as AgentId).name}</strong>
                    <code style={{ fontSize: 11 }}>{run.branch}</code>
                    <span className="ci-badge">{run.status}</span>
                    <span className="spacer" />
                    {(run.status === "running" || run.status === "queued" || run.status === "testing") && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => void api.orchestratorCancel(run.id).then(loadOrchestratorRuns).catch((e) => toast(errMsg(e), "error"))}
                      >
                        <Square size={11} aria-hidden /> {tl("Batalkan")}
                      </button>
                    )}
                    {run.status !== "merged" && (
                      <>
                        <button type="button" className="btn btn-xs" onClick={() => void openOrchDiff(run)}>
                          {tl("Lihat Diff")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={run.status === "running" || run.status === "testing"}
                          onClick={() => void api.orchestratorRetest(run.id).then(loadOrchestratorRuns).catch((e) => toast(errMsg(e), "error"))}
                        >
                          <FlaskConical size={11} aria-hidden /> {tl("Uji Ulang")}
                        </button>
                        {(run.status === "ready_to_merge" || run.status === "test_failed") && (
                          <button
                            type="button"
                            className="btn btn-xs btn-claude"
                            onClick={() => void mergeOrchRun(run, run.status === "test_failed")}
                          >
                            <GitMerge size={11} aria-hidden /> {run.status === "test_failed" ? tl("Merge (Bypass)") : tl("Merge")}
                          </button>
                        )}
                      </>
                    )}
                    <IconButton
                      label={tl("Bersihkan worktree")}
                      onClick={() => void api.orchestratorCleanup(run.id).then(loadOrchestratorRuns).catch((e) => toast(errMsg(e), "error"))}
                    >
                      <Trash2 size={12} />
                    </IconButton>
                  </div>
                  <div style={{ fontSize: 12 }}>{run.prompt}</div>
                  {run.testGate && (
                    <div className={run.testGate.status === "failed" ? "tone-danger-fg" : "tone-success-fg"} style={{ fontSize: 11.5 }}>
                      Test-Gate ({run.testGate.status}): {run.testGate.summary}
                    </div>
                  )}
                  {run.error && <div className="tone-danger-fg" style={{ fontSize: 12 }}>{run.error}</div>}
                  {run.output && (
                    <pre style={{ margin: 0, maxHeight: 160, overflow: "auto", fontSize: 11.5, whiteSpace: "pre-wrap" }}>
                      {run.output}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        {PRIMARY_AGENTS.map((a) => {
          const on = selected.includes(a.id);
          return (
            <button
              key={a.id}
              type="button"
              className={`chip ${on ? "is-on" : ""}`}
              disabled={!!runId}
              onClick={() => toggleAgent(a.id)}
            >
              <AgentIcon agent={a.id} size={13} />
              <span>{a.short}</span>
              {on && <Check size={11} />}
            </button>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <textarea
          className="input"
          rows={2}
          style={{ flex: 1 }}
          aria-label={tl("Prompt Agent Arena")}
          placeholder={tl("Tulis prompt tugas yang akan dikerjakan paralel oleh agen terpilih…")}
          value={prompt}
          disabled={!!runId}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && modKey(e) && !runId && !busy) {
              e.preventDefault();
              void start();
            }
          }}
        />
        {!runId ? (
          <button type="button" className="btn btn-claude" disabled={busy} onClick={() => void start()}>
            <Play size={14} aria-hidden /> {tl("Mulai Arena")}
          </button>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => void api.arenaCancel(runId).catch((e) => toast(errMsg(e), "error"))}>
              <Square size={12} aria-hidden /> {tl("Hentikan")}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void discardAll()}>
              <Trash2 size={12} aria-hidden /> {tl("Buang Semua")}
            </button>
          </div>
        )}
      </div>

      {hasMergeConflict && (
        <div className="env-warn" role="alert">
          <GitMerge size={13} aria-hidden />
          <span>{tl("Merge memiliki konflik. Selesaikan konflik di Git Panel.")}</span>
        </div>
      )}

      {list.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12, flex: 1, minHeight: 240 }}>
          {list.map((c) => {
            const info = agentInfo(c.agent);
            return (
              <div
                key={c.agent}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  background: "var(--surface-2)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <AgentIcon agent={c.agent} size={15} badge />
                  <strong>{info.name}</strong>
                  <span className="hint" style={{ fontSize: 11 }}>{c.status}</span>
                  <span className="spacer" />
                  <button type="button" className="btn btn-xs" disabled={c.testing} onClick={() => void runTestGate(c.agent)}>
                    <FlaskConical size={11} aria-hidden /> {c.testing ? tl("Menguji…") : tl("Uji Test-Gate")}
                  </button>
                  <button type="button" className="btn btn-xs" onClick={() => void loadDiff(c.agent)}>
                    {tl("Lihat Diff")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-claude"
                    disabled={c.status !== "done" || merging || hasMergeConflict}
                    onClick={() => void mergeWinner(c.agent)}
                  >
                    <GitMerge size={11} aria-hidden /> {tl("Pilih Pemenang")}
                  </button>
                </div>
                {c.testGate && (
                  <div className={c.testGate.status === "failed" ? "tone-danger-fg" : "tone-success-fg"} style={{ fontSize: 11.5 }}>
                    Test-Gate ({c.testGate.status}): {c.testGate.summary}
                  </div>
                )}
                {c.error && <div className="tone-danger-fg" style={{ fontSize: 12 }}>{c.error}</div>}
                <pre style={{ flex: 1, margin: 0, overflow: "auto", fontSize: 12, whiteSpace: "pre-wrap" }}>
                  {c.output || tl("Menunggu output agen…")}
                </pre>
              </div>
            );
          })}
        </div>
      )}
        </>
      )}

      {diffView && (
        <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong>Diff: {diffView.label}</strong>
            {diffView.stat && <span className="hint" style={{ fontSize: 11 }}>{diffView.stat}</span>}
            <span className="spacer" />
            <IconButton label={tl("Tutup diff")} onClick={() => setDiffView(null)}>
              <X size={13} />
            </IconButton>
          </div>
          {diffView.files.length > 1 && (
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {diffView.files.map((f, idx) => (
                <button
                  key={f.path}
                  type="button"
                  className={`chip ${idx === diffView.activeFile ? "is-on" : ""}`}
                  onClick={() => setDiffView((cur) => (cur ? { ...cur, activeFile: idx } : null))}
                >
                  {f.path} (+{f.additions}/-{f.deletions})
                </button>
              ))}
            </div>
          )}
          {diffView.files.length > 0 ? (
            <CodeDiffView
              filePath={diffView.files[diffView.activeFile]?.path ?? "diff.patch"}
              patch={diffView.files[diffView.activeFile]?.patch ?? diffView.patch}
              maxHeight={320}
            />
          ) : (
            <pre style={{ margin: 0, maxHeight: 260, overflow: "auto", fontSize: 11 }}>{diffView.patch}</pre>
          )}
        </div>
      )}
    </div>
  );
}
