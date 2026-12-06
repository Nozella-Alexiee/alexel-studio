import { ArrowDown, ArrowLeft, ArrowUp, CheckSquare, FileDiff, Sparkles, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { setTabDraft, useAgentSessions } from "../claude/claude";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { setLayout, setState, toast, useStore } from "../state/store";

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string;
}

export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const chunks = diffText.split(/^diff --git /m).filter((c) => c.trim());
  const out: DiffFile[] = [];
  for (const chunk of chunks) {
    const firstLine = chunk.split(/\r?\n/, 1)[0] ?? "";
    const m = /b\/(.+)$/.exec(firstLine);
    const plusM = /^\+\+\+ (?:b\/)?(.+)$/m.exec(chunk);
    const rawPath = (plusM?.[1] && plusM[1] !== "/dev/null" ? plusM[1] : m?.[1]) ?? "unknown";
    let additions = 0;
    let deletions = 0;
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions++;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
    }
    out.push({ path: rawPath.trim(), additions, deletions, patch: `diff --git ${chunk}` });
  }
  return out;
}

export default function ReviewMode() {
  const root = useStore((s) => s.root);
  const prReview = useStore((s) => s.prReview);
  const [baseRef, setBaseRef] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);

  const loadDiff = useCallback(async () => {
    if (prReview) {
      setFiles(parseUnifiedDiff(prReview.diffText));
      setActiveIdx(0);
      setReviewed({});
      return;
    }
    if (!root) return;
    setLoading(true);
    try {
      const br = await api.gitBranches(root).catch(() => ({ current: "HEAD", local: [] as string[] }));
      setBranches(br.local);
      let targetBase = baseRef;
      if (!targetBase) {
        const preferred = ["main", "master", "develop"].find((b) => br.local.includes(b) && b !== br.current);
        targetBase = preferred ?? br.local.find((b) => b !== br.current) ?? br.local[0] ?? "main";
        setBaseRef(targetBase);
      }
      const res = await api.gitDiffBranch(root, targetBase, "HEAD");
      setFiles(res.files);
      setActiveIdx(0);
      setReviewed({});
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setLoading(false);
    }
  }, [root, baseRef, prReview]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  const active = files[activeIdx] ?? null;
  const doneCount = files.filter((f) => reviewed[f.path]).length;
  const effectiveBase = prReview ? `PR #${prReview.number}` : baseRef || "main";

  const askAiReview = () => {
    if (!active) return;
    const key = useAgentSessions.getState().activeTabKey;
    setTabDraft(key, {
      draftText: tl("Tolong review perubahan di berkas `{file}` terhadap `{base}`:\n```diff\n{patch}\n```", {
        file: active.path,
        base: effectiveBase,
        patch: active.patch.slice(0, 8000),
      }),
    });
    setLayout({ right: true, rightView: "claude" });
  };

  return (
    <div className="review-root">
      <div className="review-head">
        <FileDiff size={16} aria-hidden />
        <strong className="review-title">
          {prReview ? `PR #${prReview.number}: ${prReview.title}` : tl("Branch / PR Review Mode")}
        </strong>
        <span className="hint small">
          {files.length ? `${doneCount}/${files.length} ${tl("ditinjau")}` : ""}
        </span>
        <span className="spacer" />
        {prReview ? (
          <button type="button" className="btn btn-sm" onClick={() => setState({ prReview: null })}>
            <ArrowLeft size={12} aria-hidden /> {tl("Kembali ke Diff Branch Lokal")}
          </button>
        ) : (
          <>
            <label className="review-base-label">
              <span>{tl("Base")}:</span>
              <select className="input select" aria-label={tl("Branch dasar review")} value={effectiveBase} onChange={(e) => setBaseRef(e.target.value)}>
                {[...new Set([effectiveBase, ...branches])].filter(Boolean).map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-sm" onClick={() => void loadDiff()} disabled={loading}>
              {tl("Muat ulang")}
            </button>
          </>
        )}
      </div>

      {!root && !prReview ? (
        <p className="hint">{tl("Buka folder Git terlebih dahulu.")}</p>
      ) : loading ? (
        <p className="hint">{tl("Memuat diff branch…")}</p>
      ) : !files.length ? (
        <p className="hint">
          {tl("Tidak ada perbedaan terhadap branch:")} <code>{effectiveBase}</code>
        </p>
      ) : (
        <div className="review-grid">
          <div className="review-files">
            {files.map((f, idx) => (
              <div
                key={f.path}
                className={`review-file-row ${idx === activeIdx ? "is-active" : ""}`}
              >
                <button
                  type="button"
                  className="review-check-btn"
                  aria-label={reviewed[f.path] ? tl("Tandai belum ditinjau") : tl("Tandai sudah ditinjau")}
                  onClick={() => setReviewed((cur) => ({ ...cur, [f.path]: !cur[f.path] }))}
                >
                  {reviewed[f.path] ? <CheckSquare size={13} className="tone-success-fg" /> : <Square size={13} />}
                </button>
                <button
                  type="button"
                  className="review-file-btn"
                  onClick={() => setActiveIdx(idx)}
                >
                  {f.path}
                </button>
                <span className="hint review-stat">+{f.additions}/-{f.deletions}</span>
              </div>
            ))}
          </div>
          <div className="review-diff-pane">
            {active && (
              <>
                <div className="review-diff-head">
                  <strong className="review-diff-path">{active.path}</strong>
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
                <pre className="review-patch-pre">{active.patch || tl("(berkas biner atau kosong)")}</pre>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
