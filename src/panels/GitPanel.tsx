import { Archive, ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, GitBranch, Minus, MoreHorizontal, Plus, RefreshCw, Sparkles, Undo2 } from "lucide-react";
import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import * as A from "../app/actions";
import * as G from "../app/gitOps";
import { activeSessionTab, agentNow, ensureConsent, useAgentSessions } from "../claude/claude";
import { layoutGraph, type GraphRow } from "../lib/gitGraph";
import { openCommit } from "./CommitView";
import { refreshHeads } from "../editor/documents";
import { FileIcon, FolderIcon } from "../components/FileIcon";
import { openMenu } from "../components/Overlays";
import { InteractiveRebaseModal } from "../components/InteractiveRebaseModal";
import { Empty, IconButton, Spinner } from "../components/ui";
import { useRemote } from "../remote/RemotePanel";
import { api, call, errMsg } from "../lib/ipc";
import { basename, join } from "../lib/paths";
import { timeAgo } from "../lib/format";
import type { Commit, GitFile, GitOp, GitStatus, StashEntry } from "../lib/types";
import { ask, confirmDialog, getState, promptDialog, toast, toastOnError, useLayout, useStore } from "../state/store";
import { prettyKeys, modKey } from "../lib/keys";
import { tl } from "../i18n";

const STATUS: Record<string, string> = { M: tl("Diubah"), A: tl("Ditambahkan"), D: tl("Dihapus"), R: tl("Diganti nama"), C: tl("Disalin"), U: tl("Baru (untracked)"), "!": tl("Konflik"), "?": tl("Baru") };

const CONFLICT_XY = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"]);

function letter(f: GitFile, staged: boolean): string {
  if (f.conflicted || CONFLICT_XY.has(f.xy)) return "!";
  if (f.untracked) return "U";
  const c = staged ? f.xy[0] : f.xy[1];
  return c === "?" ? "U" : c === "U" ? "!" : c;
}

/** Rekonstruksi isi berkas dari diff unified bila IPC `git_show_index` belum tersambung. */
export function applyUnifiedDiff(base: string, diff: string): string | null {
  if (!diff.trim()) return base;
  if (/^(?:Binary files .* differ|GIT binary patch)$/m.test(diff)) return null;
  if (/^deleted file mode /m.test(diff)) return "";
  const isNewFile = /^new file mode /m.test(diff) || /^--- \/dev\/null$/m.test(diff);
  const baseText = isNewFile ? "" : base;
  const hadBaseTrail = baseText.endsWith("\n") || baseText.endsWith("\r\n");
  const lines = diff.split(/\r?\n/);
  const src = baseText ? baseText.split(/\r?\n/) : [];
  if (hadBaseTrail) src.pop();
  const out: string[] = [];
  let cursor = 0;
  let i = 0;
  let hasHunk = false;
  let lastNewNoEol = false;
  let lastOldNoEol = false;
  while (i < lines.length && !lines[i].startsWith("@@ ")) i++;
  while (i < lines.length) {
    const hdr = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
    if (!hdr) {
      i++;
      continue;
    }
    hasHunk = true;
    const oldStart = Number(hdr[1]);
    const copyTo = oldStart === 0 ? 0 : oldStart - 1;
    while (cursor < copyTo && cursor < src.length) out.push(src[cursor++]);
    i++;
    let prevTag = "";
    lastNewNoEol = false;
    lastOldNoEol = false;
    while (i < lines.length && !lines[i].startsWith("@@ ") && !lines[i].startsWith("diff --git ")) {
      const l = lines[i];
      if (l.startsWith(" ")) {
        out.push(l.slice(1));
        cursor++;
        prevTag = " ";
        lastNewNoEol = false;
        lastOldNoEol = false;
      } else if (l.startsWith("-")) {
        cursor++;
        prevTag = "-";
        lastOldNoEol = false;
      } else if (l.startsWith("+")) {
        out.push(l.slice(1));
        prevTag = "+";
        lastNewNoEol = false;
      } else if (l.startsWith("\\ No newline")) {
        if (prevTag === "-") lastOldNoEol = true;
        else if (prevTag === "+" || prevTag === " ") lastNewNoEol = true;
      }
      i++;
    }
  }
  if (!hasHunk) return isNewFile ? "" : null;
  const touchedEnd = cursor >= src.length;
  while (cursor < src.length) out.push(src[cursor++]);
  if (!out.length) return "";
  const wantTrail = touchedEnd ? !lastNewNoEol && (isNewFile || hadBaseTrail || lastOldNoEol) : hadBaseTrail;
  return out.join("\n") + (wantTrail ? "\n" : "");
}

const GitHubPanel = lazy(() => import("./GitHubPanel"));

const MAX_RENDER = 300;
let savedHistoryOpen = true;

export default function GitPanel() {
  const root = useStore((s) => s.root);
  const git = useStore((s) => s.git);
  const layout = useLayout();
  const gitBot = useStore((s) => s.settings.gitBot);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<Commit[]>([]);
  const [hasHead, setHasHead] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(savedHistoryOpen);
  const [writing, setWriting] = useState<string | null>(null);
  const [stashes, setStashes] = useState<StashEntry[]>([]);
  const [op, setOp] = useState<{ op: GitOp | null; conflicts: number }>({ op: null, conflicts: 0 });
  const [rev, setRev] = useState(0);
  const [subTab, setSubTab] = useState<"changes" | "github">("changes");
  const [docVisible, setDocVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden));

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setDocVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  /** ✨ Tulis pesan commit dengan agen AI dari diff yang di-stage (atau semua perubahan). */
  const writeMessage = async () => {
    if (writing) {
      void toastOnError(api.agentOnceCancel(writing), (error) => tl("Gagal membatalkan agen: {error}", { error }));
      setWriting(null);
      return;
    }
    if (!(await ensureConsent())) return;
    const C = await import("../app/commitMessage");
    const runId = `commit-${Date.now().toString(36)}`;
    setWriting(runId);
    try {
      const ctx = await api.gitCommitContext(repo);
      if (!ctx.diff.trim()) return toast(C.noChangesMessage());
      const prompt = C.buildCommitPrompt(ctx, msg);
      if (getState().settings.claudeConfirm && !(await ask({ kind: "confirm", title: tl("Kirim diff ke agen AI?"), message: tl("Diff berikut dikirim untuk menulis pesan commit."), detail: prompt, okLabel: tl("Kirim") }))) return;
      const activeAgent = agentNow();
      const s = getState();
      const byokId = activeSessionTab()?.byokProfileId ?? useAgentSessions.getState().byokProfileId;
      const cfg =
        activeAgent === "claude"
          ? { model: s.settings.claudeInlineModel }
          : activeAgent === "acp"
            ? { command: s.settings.acpCommand }
            : activeAgent === "byok" && byokId
              ? { profileId: byokId }
              : undefined;
      const text = C.cleanCommitMessage(await api.agentOnce(activeAgent, runId, repo, prompt, cfg));
      if (text) setMsg(text);
      else toast(tl("Agen tidak memberi pesan commit."), "info");
    } catch (e) {
      if (!/Dibatalkan/.test(errMsg(e))) toast(errMsg(e), "error");
    } finally {
      setWriting((w) => (w === runId ? null : w));
    }
  };

  const repo = git?.root || root || "";
  const isPanelActive = (layout.sidebar && layout.sideView === "git") || (layout.right && layout.rightView === "git");
  const filesSig = git?.files.map((f) => `${f.xy}:${f.path}`).join("\0") ?? "";
  const filesCount = git?.files.length ?? 0;
  const stagedCount = git?.files.filter((f) => f.staged).length ?? 0;
  const conflictCount = git?.files.filter((f) => f.conflicted).length ?? 0;
  const prevCountsRef = useRef({ files: filesCount, staged: stagedCount });
  const [dropEpoch, setDropEpoch] = useState(0);
  useEffect(() => {
    const prev = prevCountsRef.current;
    if (filesCount < prev.files || stagedCount < prev.staged) {
      setDropEpoch((n) => n + 1);
    }
    prevCountsRef.current = { files: filesCount, staged: stagedCount };
  }, [filesCount, stagedCount]);

  // Reset saat repo ditutup/berubah
  useEffect(() => {
    if (!git?.is_repo || !repo) {
      setLog([]);
      setStashes([]);
      setOp({ op: null, conflicts: 0 });
      setHasHead(false);
    }
  }, [git?.is_repo, repo]);

  // Riwayat commit: hanya diambil bila panel Git aktif, jendela terlihat, dan seksi Riwayat dibuka.
  useEffect(() => {
    if (!git?.is_repo || !repo || !isPanelActive || !docVisible) return;
    if (!historyOpen) return;
    let alive = true;
    const t = window.setTimeout(() => {
      api
        .gitLog(repo, 80, true)
        .then((l) => alive && setLog(l))
        .catch(() => {});
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [git?.is_repo, repo, git?.ahead, git?.behind, git?.branch, rev, isPanelActive, historyOpen, docVisible, dropEpoch]);

  // Cek ketersediaan HEAD untuk status menu Amend dan tampilan seksi Riwayat (akurat juga di orphan branch).
  useEffect(() => {
    if (!git?.is_repo || !repo || !isPanelActive || !docVisible) return;
    let alive = true;
    call<boolean>("git_has_head", { projectDir: repo })
      .catch(() => api.gitLog(repo, 1, false).then((l) => l.length > 0))
      .then((ok) => alive && setHasHead(!!ok))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [git?.is_repo, repo, git?.branch, git?.ahead, rev, isPanelActive, docVisible, dropEpoch]);

  // Daftar stash: jangan dipanggil ulang tiap ketikan/simpan berkas; hanya saat repo/branch berubah, aksi Git, atau berkas berkurang.
  useEffect(() => {
    if (!git?.is_repo || !repo || !isPanelActive || !docVisible) return;
    let alive = true;
    const t = window.setTimeout(() => {
      api.gitStashList(repo).then((l) => alive && setStashes(l)).catch(() => alive && setStashes([]));
    }, 200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [git?.is_repo, repo, git?.branch, rev, isPanelActive, docVisible, dropEpoch]);

  // Status operasi merge/rebase/cherry-pick/revert: hanya saat ada konflik, operasi aktif, atau aksi Git/branch berubah.
  const opActive = op.op !== null;
  const activeFilesSig = opActive ? filesSig : "";
  useEffect(() => {
    if (!git?.is_repo || !repo || !isPanelActive || !docVisible) return;
    let alive = true;
    const t = window.setTimeout(() => {
      api.gitOpState(repo).then((o) => alive && setOp(o)).catch(() => {});
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [git?.is_repo, repo, git?.branch, conflictCount, opActive, rev, isPanelActive, docVisible, activeFilesSig]);

  const run = async (label: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(label);
    try {
      const r = await fn();
      if (okMsg) void import("../components/PenguinMascot").then((m) => m.flashPenguin(label === "commit" ? "jempol" : "sukses", 5000));
      if (okMsg) toast(okMsg + (typeof r === "string" && r && label !== "commit" ? `: ${r.split("\n").pop()}` : ""), "success");
      return true;
    } catch (e) {
      toast(errMsg(e), "error");
      void import("../components/PenguinMascot").then((m) => m.flashPenguin("error", 5000));
      return false;
    } finally {
      setBusy(null);
      setRev((n) => n + 1);
      await A.refreshGit();
    }
  };

  const [rebaseOnto, setRebaseOnto] = useState<string | null>(null);
  const remoteConns = useRemote((s) => s.conns);
  const activeRemote = React.useMemo(() => {
    const first = Object.entries(remoteConns).find(([, c]) => c?.root);
    return first ? { target: first[0], root: first[1].root } : null;
  }, [remoteConns]);
  const [remoteGit, setRemoteGit] = useState<GitStatus | null>(null);
  const [remoteDiff, setRemoteDiff] = useState<{ path: string; text: string } | null>(null);

  useEffect(() => {
    if (root || !activeRemote || !isPanelActive) {
      setRemoteGit(null);
      return;
    }
    let alive = true;
    void api
      .remoteGitStatus(activeRemote.target, activeRemote.root)
      .then((st) => alive && setRemoteGit(st))
      .catch(() => alive && setRemoteGit(null));
    return () => {
      alive = false;
    };
  }, [root, activeRemote, isPanelActive, rev]);

  if (!root) {
    if (activeRemote && remoteGit?.is_repo) {
      return (
        <div className="git-panel">
          <div className="git-branch">
            <span className="git-branch-btn">
              <GitBranch size={14} />
              <span>SSH: {remoteGit.branch || "HEAD"}</span>
            </span>
            <IconButton label={tl("Muat ulang")} onClick={() => setRev((n) => n + 1)}>
              <RefreshCw size={14} />
            </IconButton>
          </div>
          <div className="side-scroll">
            <div className="git-section">
              <div className="git-section-head">
                <span>{tl("Perubahan Remote")}</span>
                <span className="count-badge">{remoteGit.files.length}</span>
              </div>
              {remoteGit.files.length === 0 ? (
                <div className="hint pad-x">{tl("Bersih. Tidak ada perubahan.")}</div>
              ) : (
                remoteGit.files.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    className="git-row"
                    onClick={() =>
                      void api
                        .remoteGitDiff(activeRemote.target, activeRemote.root, f.path, f.staged)
                        .then((text) => setRemoteDiff({ path: f.path, text: text || tl("(tidak ada diff)") }))
                        .catch((e) => toast(errMsg(e), "error"))
                    }
                  >
                    <span className="git-name">{f.path}</span>
                    <span className="git-letter">{f.xy.trim() || "M"}</span>
                  </button>
                ))
              )}
              {remoteDiff && (
                <pre className="hint pad-x" style={{ fontSize: 11, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}>
                  {remoteDiff.path}{"\n"}{remoteDiff.text}
                </pre>
              )}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="git-panel">
        <div style={{ display: "flex", gap: 4, padding: "4px 8px 0" }}>
          <button type="button" className={`chip ${subTab === "changes" ? "is-on" : ""}`} onClick={() => setSubTab("changes")}>
            {tl("Git")}
          </button>
          <button type="button" className={`chip ${subTab === "github" ? "is-on" : ""}`} onClick={() => setSubTab("github")}>
            GitHub
          </button>
        </div>
        {subTab === "github" ? (
          <div className="side-scroll">
            <Suspense fallback={<div className="hint pad-x">{tl("Memuat GitHub…")}</div>}>
              <GitHubPanel onOpenPrReview={(num, title, diffText) => A.openReviewMode(undefined, { number: num, title, diffText })} />
            </Suspense>
          </div>
        ) : (
          <Empty title={tl("Buka folder dulu")} />
        )}
      </div>
    );
  }
  if (!git) return <div className="pad"><Spinner /></div>;
  if (!git.is_repo) {
    return (
      <div className="git-panel">
        <div style={{ display: "flex", gap: 4, padding: "4px 8px 0" }}>
          <button type="button" className={`chip ${subTab === "changes" ? "is-on" : ""}`} onClick={() => setSubTab("changes")}>
            {tl("Git")}
          </button>
          <button type="button" className={`chip ${subTab === "github" ? "is-on" : ""}`} onClick={() => setSubTab("github")}>
            GitHub
          </button>
        </div>
        {subTab === "github" ? (
          <div className="side-scroll">
            <Suspense fallback={<div className="hint pad-x">{tl("Memuat GitHub…")}</div>}>
              <GitHubPanel onOpenPrReview={(num, title, diffText) => A.openReviewMode(undefined, { number: num, title, diffText })} />
            </Suspense>
          </div>
        ) : (
          <Empty icon={<GitBranch size={26} />} title={tl("Bukan repository git")} action={<button className="btn btn-primary" onClick={() => void run("init", () => api.gitInit(root), tl("Repo dibuat"))}>{tl("Inisialisasi git")}</button>}>
            {tl("Folder ini belum memakai git.")}
          </Empty>
        )}
      </div>
    );
  }

  const staged = git.files.filter((f) => f.staged);
  const changes = git.files.filter((f) => f.unstaged);

  const commit = async () => {
    if (busy) return;
    // Cek pesan dulu, supaya tidak ada "git add -A" yang tertinggal saat commit dibatalkan.
    if (!msg.trim()) return toast(tl("Tulis pesan commit dulu."), "error");
    if (!staged.length) {
      if (!changes.length) return toast(tl("Tidak ada perubahan untuk di-commit."));
      if (!(await confirmDialog(tl("Belum ada yang di-stage"), tl("Stage semua perubahan lalu commit?"), tl("Stage semua & commit")))) return;
      if (!(await run("stage", () => api.gitStage(repo, [])))) return;
    }
    const ok = await run("commit", () => api.gitCommit(repo, msg.trim()), tl("Commit dibuat"));
    if (ok) {
      setMsg("");
      refreshHeads();
    }
  };

  const readIndexContent = async (f: GitFile, headContent: string | null): Promise<string | null> => {
    if (f.path.endsWith("/")) return null;
    try {
      return await call<string | null>("git_show_index", { projectDir: repo, path: f.path });
    } catch {
      if (f.xy[0] === "D") return "";
      const diff = await api.gitDiff(repo, f.path, true).catch(() => "");
      if (diff) {
        const applied = applyUnifiedDiff(headContent ?? "", diff);
        if (applied !== null) return applied;
      } else if (f.xy[0] !== "A" && headContent !== null) {
        return headContent;
      }
      return await api.readText(join(repo, f.path)).then((t) => t.content).catch(() => null);
    }
  };

  const showDiff = async (f: GitFile, isStaged = false) => {
    if (f.path.endsWith("/")) return;
    const fullPath = join(repo, f.path);
    const headPath = f.orig_path ? join(repo, f.orig_path) : fullPath;
    const needHead = f.xy[0] !== "A" && !f.untracked;
    const head = needHead ? await api.gitHead(repo, headPath).catch(() => null) : null;
    const { openCompare } = await import("./compare");
    const displayTitle = f.orig_path ? `${f.orig_path} → ${f.path}` : f.path;
    if (isStaged) {
      const idx = f.xy[0] === "D" ? "" : (await readIndexContent(f, head)) ?? "";
      openCompare({
        title: displayTitle,
        filename: basename(f.path),
        leftLabel: "HEAD",
        rightLabel: tl("Di-stage"),
        left: head ?? "",
        right: idx,
      });
      return;
    }
    if (f.untracked) {
      const cur = await api.readText(fullPath).then((t) => t.content).catch(() => "");
      openCompare({ title: f.path, filename: basename(f.path), leftLabel: "HEAD", rightLabel: tl("Sekarang"), left: "", right: cur });
      return;
    }
    const left = f.staged ? ((await readIndexContent(f, head)) ?? head ?? "") : (head ?? "");
    const cur = f.xy[1] === "D" ? "" : await api.readText(fullPath).then((t) => t.content).catch(() => "");
    openCompare({
      title: displayTitle,
      filename: basename(f.path),
      leftLabel: f.staged ? tl("Di-stage") : "HEAD",
      rightLabel: tl("Sekarang"),
      left,
      right: cur,
    });
  };

  const discard = async (fs: GitFile[]) => {
    if (!fs.length) return;
    const names = fs.length === 1 ? fs[0].path : tl("{n} berkas", { n: fs.length });
    if (!(await confirmDialog(tl("Buang perubahan di {names}?", { names }), tl("Perubahan yang belum di-commit akan hilang. Berkas baru dipindah ke Trash."), tl("Buang"), true))) return;
    const tracked = fs.filter((f) => !f.untracked).map((f) => f.path);
    const untracked = fs.filter((f) => f.untracked).map((f) => f.path);
    await run("discard", () => api.gitDiscard(repo, tracked, untracked));
  };

  const branchMenu = async (e: React.MouseEvent) => {
    const ev = { clientX: e.clientX, clientY: e.clientY, preventDefault() {}, stopPropagation() {} } as unknown as MouseEvent;
    const b = await api.gitBranches(repo).catch(() => null);
    if (!b) return;
    openMenu(ev, [
      ...b.local.map((name) => ({ label: name === b.current ? `✓ ${name}` : name, disabled: name === b.current, run: () => void run("checkout", () => api.gitCheckout(repo, name), tl("Pindah ke {name}", { name })).then(refreshHeads) })),
      { separator: true, label: "" },
      { label: tl("Branch baru…"), run: () => void G.createBranch() },
      { label: tl("Ganti nama branch ini…"), run: () => void G.renameBranch() },
      { label: tl("Hapus branch…"), danger: true, run: () => void G.deleteBranch() },
    ]);
  };

  const bump = () => setRev((n) => n + 1);

  const moreMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: "Fetch", run: () => void G.fetchAll().finally(bump) },
      { label: tl("Merge branch ke {branch}…", { branch: git.branch || "HEAD" }), run: () => void G.mergeBranch().finally(bump) },
      { label: tl("Rebase ke…"), run: () => void G.rebaseBranch().finally(bump) },
      {
        label: tl("Interactive Rebase…"),
        disabled: !hasHead,
        run: () =>
          void promptDialog(tl("Interactive Rebase"), {
            message: tl("Masukkan branch/ref dasar (mis. main atau HEAD~5):"),
            defaultValue: "HEAD~5",
            okLabel: tl("Lanjut"),
          }).then((onto) => {
            if (onto) setRebaseOnto(onto.trim());
          }),
      },
      { separator: true, label: "" },
      { label: tl("Buka Review Mode (Diff Branch)"), run: () => A.openReviewMode() },
      { separator: true, label: "" },
      { label: tl("Stash perubahan…"), disabled: !git.files.length, run: () => void G.stashChanges().finally(bump) },
      { label: tl("Terapkan stash terakhir (pop)"), disabled: !stashes.length, run: () => void G.popLatestStash().finally(bump) },
      { separator: true, label: "" },
      { label: tl("Buat tag…"), run: () => void G.createTag().finally(bump) },
      { label: tl("Hapus tag…"), run: () => void G.deleteTag().finally(bump) },
      { separator: true, label: "" },
      {
        label: tl("Commit ulang (amend) dengan pesan ini"),
        disabled: !hasHead || !!busy,
        run: () => {
          if (!msg.trim()) return toast(tl("Tulis pesan commit dulu."), "error");
          void run("commit", () => api.gitCommit(repo, msg.trim(), true), tl("Commit diperbarui")).then((ok) => {
            if (ok) {
              setMsg("");
              refreshHeads();
            }
          });
        },
      },
    ]);

  const Item = ({ f, isStaged }: { f: GitFile; isStaged: boolean }) => {
    const l = letter(f, isStaged);
    const isDir = f.path.endsWith("/");
    const cleanPath = isDir ? f.path.slice(0, -1) : f.path;
    const parts = cleanPath.split("/");
    const name = parts.pop() || cleanPath;
    const dir = parts.join("/");
    const fullPath = join(repo, cleanPath);
    const deletedOnDisk = !isDir && (f.xy[1] === "D" || (f.xy[0] === "D" && f.xy[1] === " "));
    return (
      <div
        className={`git-row ${l === "!" ? "git-conflict" : `git-${l}`}`}
        onContextMenu={(e) =>
          openMenu(
            e,
            isDir
              ? [
                  { label: tl("Tampilkan di Explorer"), run: () => void A.revealInTree(fullPath) },
                  ...(!isStaged ? [{ label: tl("Buang perubahan"), danger: true, run: () => void discard([f]) }] : []),
                ]
              : [
                  ...(!deletedOnDisk ? [{ label: tl("Buka berkas"), run: () => void A.openFile(fullPath) }] : []),
                  { label: tl("Lihat perubahan"), run: () => void showDiff(f, isStaged) },
                  ...(!isStaged ? [{ label: tl("Buang perubahan"), danger: true, run: () => void discard([f]) }] : []),
                ]
          )
        }
      >
        <button
          className="git-file"
          onClick={() => (isDir ? void A.revealInTree(fullPath) : void showDiff(f, isStaged))}
          title={isDir ? `${STATUS[l] ?? l} — ${tl("Tampilkan di Explorer")}` : `${STATUS[l] ?? l} — ${tl("klik untuk melihat perubahan")}`}
        >
          {isDir ? <FolderIcon name={name} open={false} size={14} /> : <FileIcon filename={name} size={14} />}
          <span className="git-name">{name}</span>
          <span className="git-dir">{dir}</span>
        </button>
        <div className="git-row-actions">
          {!isStaged && (
            <IconButton label={tl("Buang perubahan")} onClick={() => void discard([f])}>
              <Undo2 size={13} />
            </IconButton>
          )}
          <IconButton label={isStaged ? "Unstage" : "Stage"} onClick={() => void run("stage", () => (isStaged ? api.gitUnstage(repo, [f.path]) : api.gitStage(repo, [f.path])))}>
            {isStaged ? <Minus size={13} /> : <Plus size={13} />}
          </IconButton>
        </div>
        <span className="git-letter" aria-label={STATUS[l]}>{l}</span>
      </div>
    );
  };

  return (
    <div className="git-panel">
      <div style={{ display: "flex", gap: 4, padding: "4px 8px 0" }}>
        <button type="button" className={`chip ${subTab === "changes" ? "is-on" : ""}`} onClick={() => setSubTab("changes")}>
          {tl("Git")}
        </button>
        <button type="button" className={`chip ${subTab === "github" ? "is-on" : ""}`} onClick={() => setSubTab("github")}>
          GitHub
        </button>
        <button type="button" className="chip" onClick={() => A.openReviewMode()}>
          {tl("Review")}
        </button>
      </div>
      {subTab === "github" ? (
        <div className="side-scroll">
          <Suspense fallback={<div className="hint pad-x">{tl("Memuat GitHub…")}</div>}>
            <GitHubPanel onOpenPrReview={(num, title, diffText) => A.openReviewMode(undefined, { number: num, title, diffText })} />
          </Suspense>
        </div>
      ) : (
        <>
      <div className="git-branch">
        <button className="btn btn-ghost git-branch-btn" onClick={(e) => void branchMenu(e)} aria-label={tl("Ganti branch")}>
          <GitBranch size={14} />
          <span>{git.branch || "HEAD"}</span>
          <ChevronDown size={12} />
        </button>
        <div className="side-actions">
          <IconButton label={`Pull${git.behind ? ` (${tl("{n} di belakang", { n: git.behind })})` : ""}`} onClick={() => void run("pull", () => api.gitPull(repo), tl("Pull selesai")).then(refreshHeads)} disabled={!!busy}>
            <ArrowDown size={14} />
            {git.behind > 0 && <span className="mini-count">{git.behind}</span>}
          </IconButton>
          <IconButton label={`Push${git.ahead ? ` (${git.ahead} commit)` : ""}`} onClick={() => void run("push", () => api.gitPush(repo), tl("Push berhasil"))} disabled={!!busy}>
            <ArrowUp size={14} />
            {git.ahead > 0 && <span className="mini-count">{git.ahead}</span>}
          </IconButton>
          <IconButton label={tl("Muat ulang")} onClick={() => { bump(); void A.refreshGit(); }}>
            {busy ? <Spinner size={12} /> : <RefreshCw size={14} />}
          </IconButton>
          <IconButton label={tl("Aksi Git lainnya")} onClick={moreMenu}>
            <MoreHorizontal size={14} />
          </IconButton>
        </div>
      </div>

      {op.op && (
        <div className="git-op-banner" role="status">
          <span>
            {tl("{op} sedang berjalan", { op: op.op })}
            {op.conflicts > 0 ? ` · ${tl("{n} berkas konflik", { n: op.conflicts })}` : ` · ${tl("konflik selesai, stage lalu lanjutkan")}`}
          </span>
          <button className="btn btn-primary btn-sm" onClick={() => void G.continueOp().finally(bump)} disabled={op.conflicts > 0}>
            {tl("Lanjutkan")}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => void G.abortOp().finally(bump)}>
            {tl("Batalkan")}
          </button>
        </div>
      )}

      <div className="git-commit">
        <div className="git-commit-box">
        <textarea
          className="input textarea"
          placeholder={tl("Pesan commit ({keys} untuk commit ke {branch})", { keys: prettyKeys("Mod+Enter"), branch: git.branch })}
          value={msg}
          rows={2}
          onChange={(e) => setMsg(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && modKey(e)) {
              e.preventDefault();
              void commit();
            }
          }}
          aria-label={tl("Pesan commit")}
        />
          <button
            className={`git-ai-btn ${writing ? "is-busy" : ""}`}
            onClick={() => void writeMessage()}
            disabled={!git.files.length && !writing}
            title={writing ? tl("Batalkan") : tl("Tulis pesan commit dengan AI")}
            aria-label={writing ? tl("Batalkan") : tl("Tulis pesan commit dengan AI")}
          >
            {writing ? <Spinner size={12} /> : <Sparkles size={14} />}
          </button>
        </div>
        <button className="btn btn-primary btn-block" onClick={() => void commit()} disabled={!!busy}>
          <Check size={14} /> Commit{staged.length ? ` ${tl("{n} berkas", { n: staged.length })}` : ""}
        </button>
        {gitBot !== "off" && <div className="hint">{tl("Git Bot aktif: tiap simpan → {what} berkas itu.", { what: gitBot === "push" ? "commit & push" : "commit" })}</div>}
      </div>

      {staged.length > 0 && (
        <section className="git-section">
          <div className="git-section-head">
            <span>{tl("Di-stage")}</span>
            <span className="count-badge">{staged.length}</span>
            <IconButton label={tl("Unstage semua")} onClick={() => void run("stage", () => api.gitUnstage(repo, []))}>
              <Minus size={13} />
            </IconButton>
          </div>
          {staged.slice(0, MAX_RENDER).map((f) => (
            <Item key={"s" + f.path} f={f} isStaged />
          ))}
          {staged.length > MAX_RENDER && (
            <div className="hint pad-x">
              {tl("Menampilkan {shown} dari {total} berkas staged.", { shown: MAX_RENDER, total: staged.length })}
            </div>
          )}
        </section>
      )}
      <section className="git-section">
        <div className="git-section-head">
          <span>{tl("Perubahan")}</span>
          <span className="count-badge">{changes.length}</span>
          {changes.length > 0 && (
            <>
              <IconButton label={tl("Buang semua perubahan")} onClick={() => void discard(changes)}>
                <Undo2 size={13} />
              </IconButton>
              <IconButton label={tl("Stage semua")} onClick={() => void run("stage", () => api.gitStage(repo, []))}>
                <Plus size={13} />
              </IconButton>
            </>
          )}
        </div>
        {changes.slice(0, MAX_RENDER).map((f) => (
          <Item key={"c" + f.path} f={f} isStaged={false} />
        ))}
        {changes.length > MAX_RENDER && (
          <div className="hint pad-x">
            {tl("Menampilkan {shown} dari {total} berkas perubahan.", { shown: MAX_RENDER, total: changes.length })}
          </div>
        )}
        {!changes.length && !staged.length && <div className="hint pad-x">{tl("Bersih. Tidak ada perubahan.")}</div>}
      </section>

      {stashes.length > 0 && (
        <section className="git-section">
          <div className="git-section-head">
            <span>Stash</span>
            <span className="count-badge">{stashes.length}</span>
          </div>
          {stashes.map((st) => (
            <div key={st.ref} className="git-row" onContextMenu={(e) => openMenu(e, [{ label: tl("Terapkan"), run: () => void G.applyStash(st.ref, false).finally(bump) }, { label: tl("Terapkan & buang (pop)"), run: () => void G.applyStash(st.ref, true).finally(bump) }, { label: tl("Buang"), danger: true, run: () => void G.dropStash(st.ref).finally(bump) }])}>
              <span className="git-file git-stash" title={st.ref}>
                <Archive size={13} aria-hidden />
                <span className="git-name">{st.message || st.ref}</span>
                <span className="git-dir">{timeAgo(st.time_s * 1000)}</span>
              </span>
              <div className="git-row-actions">
                <IconButton label={tl("Terapkan & buang (pop)")} onClick={() => void G.applyStash(st.ref, true).finally(bump)}>
                  <ArrowUp size={13} />
                </IconButton>
                <IconButton label={tl("Buang")} onClick={() => void G.dropStash(st.ref).finally(bump)}>
                  <Minus size={13} />
                </IconButton>
              </div>
            </div>
          ))}
        </section>
      )}

      {(log.length > 0 || hasHead) && (
        <History
          log={log}
          open={historyOpen}
          onToggle={() =>
            setHistoryOpen((v) => {
              savedHistoryOpen = !v;
              return savedHistoryOpen;
            })
          }
          onRefresh={bump}
        />
      )}
        </>
      )}
      {rebaseOnto && (
        <InteractiveRebaseModal
          repo={repo}
          onto={rebaseOnto}
          onClose={() => setRebaseOnto(null)}
          onDone={() => {
            bump();
            void A.refreshGit();
          }}
        />
      )}
    </div>
  );
}

const ROW_H = 24;
const LANE_W = 12;
const LANE_COLORS = ["var(--accent)", "var(--success)", "var(--warning)", "var(--accent)", "var(--danger)"];
const laneX = (i: number) => LANE_W / 2 + i * LANE_W + 2;
const laneColor = (i: number) => LANE_COLORS[i % LANE_COLORS.length];

const FALLBACK_ROW: GraphRow = { lane: 0, width: 1, through: [], into: [], out: [] };

/** Satu baris graph: garis lewat, garis masuk ke titik, garis keluar ke parent, lalu titik commit. */
function GraphCell({ row, width, head }: { row?: GraphRow; width: number; head: boolean }) {
  const r = row ?? FALLBACK_ROW;
  const mid = ROW_H / 2;
  const x = laneX(r.lane);
  const svgWidth = laneX(Math.max(1, width) - 1) + LANE_W / 2 + 2;
  return (
    <svg className="git-graph-cell" width={svgWidth} height={ROW_H} style={{ minWidth: svgWidth, flexShrink: 0 }} aria-hidden>
      {r.through.map((lane, idx) => (
        <line key={`t-${lane}-${idx}`} x1={laneX(lane)} y1={0} x2={laneX(lane)} y2={ROW_H} stroke={laneColor(lane)} />
      ))}
      {r.into.map((lane, idx) => (
        <line key={`i-${lane}-${idx}`} x1={laneX(lane)} y1={0} x2={x} y2={mid} stroke={laneColor(lane)} />
      ))}
      {r.out.map((lane, idx) => (
        <line key={`o-${lane}-${idx}`} x1={x} y1={mid} x2={laneX(lane)} y2={ROW_H} stroke={laneColor(lane)} />
      ))}
      <circle cx={x} cy={mid} r={head ? 4.5 : 3.5} fill={head ? laneColor(r.lane) : "var(--surface-1)"} stroke={laneColor(r.lane)} strokeWidth={2} />
    </svg>
  );
}

function History({ log, open, onToggle, onRefresh }: { log: Commit[]; open: boolean; onToggle: () => void; onRefresh: () => void }) {
  const [filter, setFilter] = useState("");
  const shown = React.useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? log.filter((c) => c.subject.toLowerCase().includes(q) || c.author.toLowerCase().includes(q) || c.refs.toLowerCase().includes(q)) : log;
  }, [log, filter]);
  const rows = React.useMemo(() => (open ? layoutGraph(shown) : []), [shown, open]);
  const width = Math.max(
    1,
    ...rows.map((r) => Math.max(r.width, r.lane + 1, ...r.through.map((l) => l + 1), ...r.into.map((l) => l + 1), ...r.out.map((l) => l + 1)))
  );
  return (
    <section className="git-section">
      <button type="button" className="git-section-head" style={{ width: "100%" }} aria-expanded={open} onClick={onToggle}>
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        <span>{tl("Riwayat")}</span>
      </button>
      {open && (
        <>
          <div style={{ padding: "4px 8px" }}>
            <input
              className="input"
              aria-label={tl("Filter riwayat commit")}
              placeholder={tl("Filter pesan, author, atau branch…")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <ol className="git-log git-graph">
            {shown.map((c, i) => {
              const refs = [...new Set(c.refs.split(", ").filter(Boolean).map((r) => r.replace(/^HEAD -> /, "").replace(/^tag: /, "🏷 ")))];
              return (
                <li key={`${c.sha}-${i}`}>
                  <button
                    className="git-commit-row"
                    title={`${c.short} · ${c.author}\n${c.subject}`}
                    onClick={() => openCommit(c.sha, c.subject)}
                    onContextMenu={(e) =>
                      openMenu(e, [
                        { label: tl("Lihat commit"), run: () => openCommit(c.sha, c.subject) },
                        { label: tl("Cherry-pick"), run: () => void G.cherryPick(c.sha, c.subject).finally(onRefresh) },
                        { label: tl("Revert"), run: () => void G.revertCommit(c.sha, c.subject).finally(onRefresh) },
                        { label: tl("Branch dari sini…"), run: () => void G.createBranch(c.sha).finally(onRefresh) },
                        { label: tl("Tag di sini…"), run: () => void G.createTag(c.sha).finally(onRefresh) },
                        { label: tl("Salin sha"), run: () => void navigator.clipboard.writeText(c.sha) },
                      ])
                    }
                  >
                    <GraphCell row={rows[i]} width={width} head={/HEAD/.test(c.refs) || (i === 0 && !shown.some((x) => /HEAD/.test(x.refs)))} />
                  {refs.map((r, ri) => (
                    <span key={`${r}-${ri}`} className="git-ref">{r}</span>
                  ))}
                  <span className="git-subject">{c.subject}</span>
                  <span className="git-time">{timeAgo(c.time_s * 1000)}</span>
                </button>
              </li>
            );
          })}
        </ol>
        </>
      )}
    </section>
  );
}
