import { Check, FlaskConical, GitMerge, Play, Square, Swords, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agentInfo, PRIMARY_AGENTS, type AgentId } from "../agents/registry";
import { AgentIcon } from "../components/AgentIcon";
import { CodeDiffView, parseUnifiedDiff, type DiffFile } from "../components/CodeDiffView";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { api, errMsg, on, type TestGateReport } from "../lib/ipc";
import { modKey } from "../lib/keys";
import { confirmDialog, toast, useStore } from "../state/store";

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
  const [selected, setSelected] = useState<AgentId[]>(["claude", "codex"]);
  const [prompt, setPrompt] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const runIdRef = useRef<string | null>(null);
  const pendingStartRef = useRef(false);
  const bufferedEventsRef = useRef<{ type: "event" | "done"; payload: any }[]>([]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [contenders, setContenders] = useState<Record<string, ContenderState>>({});
  const [diffView, setDiffView] = useState<{ agent: AgentId; patch: string; stat: string; files: DiffFile[]; activeFile: number } | null>(null);
  const [busy, setBusy] = useState(false);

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
      setDiffView({ agent, patch: patch || tl("(tidak ada perubahan berkas)"), stat: d.stat, files, activeFile: 0 });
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
    if (!runId) return;
    const ok = await confirmDialog(
      tl("Gabungkan hasil {name}?", { name: agentInfo(agent).name }),
      tl("Branch pemenang akan di-merge ke branch utama, dan worktree agen lain akan dibersihkan otomatis."),
      tl("Merge Pemenang")
    );
    if (!ok) return;
    try {
      const r = await api.arenaPickWinner(runId, agent);
      if (r.conflicts) {
        toast(tl("Merge memiliki konflik. Selesaikan konflik di Git Panel."), "info");
      } else {
        toast(tl("Berhasil merge {name} dan membersihkan worktree lain.", { name: agentInfo(agent).name }), "success");
        runIdRef.current = null;
        setRunId(null);
        setContenders({});
        setDiffView(null);
      }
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
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Swords size={18} aria-hidden />
        <h2 style={{ margin: 0, fontSize: 16 }}>{tl("Parallel Agent Arena")}</h2>
        <span className="hint" style={{ fontSize: 12 }}>
          {tl("Bandingkan 2–3 agen secara paralel di Git Worktree terisolasi")}
        </span>
      </div>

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
            <button type="button" className="btn btn-sm" onClick={() => void api.arenaCancel(runId)}>
              <Square size={12} aria-hidden /> {tl("Hentikan")}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void discardAll()}>
              <Trash2 size={12} aria-hidden /> {tl("Buang Semua")}
            </button>
          </div>
        )}
      </div>

      {list.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${list.length}, minmax(0, 1fr))`, gap: 12, flex: 1, minHeight: 240 }}>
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
                    disabled={c.status !== "done"}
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

      {diffView && (
        <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong>Diff: {agentInfo(diffView.agent).name}</strong>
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
