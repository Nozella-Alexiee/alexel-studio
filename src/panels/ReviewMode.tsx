import { ArrowDown, ArrowLeft, ArrowUp, CheckSquare, FileDiff, Send, Sparkles, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { setTabDraft, useAgentSessions } from "../claude/claude";
import { CodeDiffView, parseUnifiedDiff, type DiffFile } from "../components/CodeDiffView";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { setLayout, setState, toast, useStore } from "../state/store";

export default function ReviewMode() {
  const root = useStore((s) => s.root);
  const prReview = useStore((s) => s.prReview);
  const [baseRef, setBaseRef] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const skipNextBaseFetch = useRef(false);
  const aliveRef = useRef(true);
  const reqSeqRef = useRef(0);
  const prevRootRef = useRef(root);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevRootRef.current !== root) {
      prevRootRef.current = root;
      skipNextBaseFetch.current = false;
      setBaseRef("");
      setBranches([]);
      if (!prReview) {
        setFiles([]);
        setActiveIdx(0);
        setReviewed({});
      }
    }
  }, [root, prReview]);

  const loadDiff = useCallback(async () => {
    if (prReview) {
      skipNextBaseFetch.current = false;
      setFiles(parseUnifiedDiff(prReview.diffText));
      setActiveIdx(0);
      setReviewed({});
      return;
    }
    if (!root) {
      setFiles([]);
      return;
    }
    if (skipNextBaseFetch.current) {
      skipNextBaseFetch.current = false;
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const br = await api.gitBranches(root).catch(() => ({ current: "HEAD", local: [] as string[] }));
      if (!aliveRef.current || reqSeqRef.current !== seq) return;
      setBranches(br.local);
      let targetBase = baseRef;
      if (!targetBase) {
        const preferred = ["main", "master", "develop"].find((b) => br.local.includes(b) && b !== br.current);
        targetBase = preferred ?? br.local.find((b) => b !== br.current) ?? br.local[0] ?? "main";
        skipNextBaseFetch.current = true;
        setBaseRef(targetBase);
      }
      const res = await api.gitDiffBranch(root, targetBase, "HEAD");
      if (!aliveRef.current || reqSeqRef.current !== seq) return;
      setFiles(res.files);
      setActiveIdx(0);
      setReviewed({});
    } catch (e) {
      if (!aliveRef.current || reqSeqRef.current !== seq) return;
      toast(errMsg(e), "error");
    } finally {
      if (aliveRef.current && reqSeqRef.current === seq) setLoading(false);
    }
  }, [root, baseRef, prReview]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        el?.isContentEditable ||
        el?.closest?.(".cm-editor, .xterm")
      ) {
        return;
      }
      if (e.key === "j" && files.length) setActiveIdx((i) => Math.min(files.length - 1, i + 1));
      else if (e.key === "k" && files.length) setActiveIdx((i) => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [files.length]);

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

  const submitPrComment = async () => {
    if (!prReview || !root || !commentText.trim()) return;
    setCommentBusy(true);
    try {
      const body = active ? `**\`${active.path}\`**\n\n${commentText.trim()}` : commentText.trim();
      await api.ghPrComment(root, prReview.number, body);
      setCommentText("");
      toast(tl("Komentar PR berhasil dikirim."), "success");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setCommentBusy(false);
    }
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
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              skipNextBaseFetch.current = false;
              setState({ prReview: null });
            }}
          >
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
                <CodeDiffView filePath={active.path} patch={active.patch} />
                {prReview && root && (
                  <div className="review-pr-comment">
                    <input
                      className="input"
                      aria-label={tl("Komentar PR")}
                      placeholder={tl("Tulis komentar review PR…")}
                      value={commentText}
                      disabled={commentBusy}
                      onChange={(e) => setCommentText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void submitPrComment();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={commentBusy || !commentText.trim()}
                      onClick={() => void submitPrComment()}
                    >
                      <Send size={12} aria-hidden /> {tl("Kirim komentar PR")}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
