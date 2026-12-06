import { ArrowDown, ArrowUp, CheckSquare, FileDiff, Sparkles, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { setTabDraft, useAgentSessions } from "../claude/claude";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { setLayout, toast, useStore } from "../state/store";

interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string;
}

export default function ReviewMode() {
  const root = useStore((s) => s.root);
  const [baseRef, setBaseRef] = useState("main");
  const [branches, setBranches] = useState<string[]>([]);
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);

  const loadDiff = useCallback(async () => {
    if (!root) return;
    setLoading(true);
    try {
      const br = await api.gitBranches(root).catch(() => ({ current: "HEAD", local: [] }));
      setBranches(br.local);
      const res = await api.gitDiffBranch(root, baseRef, "HEAD");
      setFiles(res.files);
      setActiveIdx(0);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root, baseRef]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  const active = files[activeIdx] ?? null;
  const doneCount = files.filter((f) => reviewed[f.path]).length;

  const askAiReview = () => {
    if (!active) return;
    const key = useAgentSessions.getState().activeTabKey;
    setTabDraft(key, {
      draftText: tl("Tolong review perubahan di berkas `{file}` terhadap `{base}`:\n```diff\n{patch}\n```", {
        file: active.path,
        base: baseRef,
        patch: active.patch.slice(0, 8000),
      }),
    });
    setLayout({ right: true, rightView: "claude" });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", padding: 14, gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <FileDiff size={16} aria-hidden />
        <strong style={{ fontSize: 15 }}>{tl("Branch / PR Review Mode")}</strong>
        <span className="hint" style={{ fontSize: 12 }}>
          {files.length ? `${doneCount}/${files.length} ${tl("ditinjau")}` : ""}
        </span>
        <span className="spacer" />
        <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
          <span>{tl("Base")}:</span>
          <select className="input select" aria-label={tl("Branch dasar review")} value={baseRef} onChange={(e) => setBaseRef(e.target.value)}>
            {[...new Set([baseRef, "main", "master", ...branches])].map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-sm" onClick={() => void loadDiff()} disabled={loading}>
          {tl("Muat ulang")}
        </button>
      </div>

      {!root ? (
        <p className="hint">{tl("Buka folder Git terlebih dahulu.")}</p>
      ) : loading ? (
        <p className="hint">{tl("Memuat diff branch…")}</p>
      ) : !files.length ? (
        <p className="hint">{tl("Tidak ada perbedaan terhadap `{base}`.", { base: baseRef })}</p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "260px 1fr", gap: 12, flex: 1, minHeight: 0 }}>
          <div style={{ border: "1px solid var(--border)", borderRadius: 6, overflow: "auto", padding: 6 }}>
            {files.map((f, idx) => (
              <div
                key={f.path}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 6px",
                  borderRadius: 4,
                  background: idx === activeIdx ? "var(--bg-sel)" : "transparent",
                }}
              >
                <button
                  type="button"
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: "inherit" }}
                  aria-label={reviewed[f.path] ? tl("Tandai belum ditinjau") : tl("Tandai sudah ditinjau")}
                  onClick={() => setReviewed((cur) => ({ ...cur, [f.path]: !cur[f.path] }))}
                >
                  {reviewed[f.path] ? <CheckSquare size={13} className="tone-success-fg" /> : <Square size={13} />}
                </button>
                <button
                  type="button"
                  style={{ flex: 1, textAlign: "left", background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis" }}
                  onClick={() => setActiveIdx(idx)}
                >
                  {f.path}
                </button>
                <span className="hint" style={{ fontSize: 10 }}>+{f.additions}/-{f.deletions}</span>
              </div>
            ))}
          </div>
          <div style={{ border: "1px solid var(--border)", borderRadius: 6, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {active && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px", borderBottom: "1px solid var(--border)" }}>
                  <strong style={{ fontSize: 12, flex: 1 }}>{active.path}</strong>
                  <button type="button" className="btn btn-xs" disabled={activeIdx <= 0} aria-label={tl("Berkas sebelumnya")} onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}>
                    <ArrowUp size={11} />
                  </button>
                  <button type="button" className="btn btn-xs" disabled={activeIdx >= files.length - 1} aria-label={tl("Berkas berikutnya")} onClick={() => setActiveIdx((i) => Math.min(files.length - 1, i + 1))}>
                    <ArrowDown size={11} />
                  </button>
                  <button type="button" className="btn btn-xs btn-claude" onClick={askAiReview}>
                    <Sparkles size={11} aria-hidden /> {tl("Tinjau dengan AI")}
                  </button>
                </div>
                <pre style={{ flex: 1, margin: 0, padding: 10, overflow: "auto", fontSize: 12 }}>{active.patch || tl("(berkas biner atau kosong)")}</pre>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
