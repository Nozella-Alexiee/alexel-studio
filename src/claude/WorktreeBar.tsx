import { ArrowLeftRight, Check, Eye, FileDiff, GitBranch, GitMerge, Trash2, X } from "lucide-react";
import { useState } from "react";
import { openFile } from "../app/actions";
import { IconButton } from "../components/ui";
import { tl } from "../i18n";
import { api, errMsg } from "../lib/ipc";
import { basename, join } from "../lib/paths";
import { openCompare } from "../panels/compare";
import { confirmDialog, toast } from "../state/store";
import { worktreeDiff, worktreeMerge, worktreeRemove, type WorktreeDiff, type WorktreeInfo } from "./agentIpc";
import { closeAgentTab, updateTabWorktree } from "./claude";

export function WorktreeBar({ tabKey, worktree, running }: { tabKey: string; worktree: WorktreeInfo; running: boolean }) {
  const [busy, setBusy] = useState<"diff" | "merge" | "remove" | null>(null);
  const [diff, setDiff] = useState<WorktreeDiff | null>(null);
  const [merged, setMerged] = useState(false);

  const openFileDiff = async (rel: string, label?: string) => {
    try {
      const wtAbs = join(worktree.path, rel);
      const [baseContent, wtContent] = await Promise.all([
        api.gitHead(worktree.repoRoot, rel).then((v) => v ?? "").catch(() => ""),
        api.readText(wtAbs).then((r) => r.content).catch(() => ""),
      ]);
      openCompare({
        title: `${label ?? rel} (${worktree.branch})`,
        filename: basename(rel),
        leftLabel: worktree.baseBranch,
        rightLabel: worktree.branch,
        left: baseContent.replace(/\r\n/g, "\n"),
        right: wtContent.replace(/\r\n/g, "\n"),
      });
    } catch (e) {
      toast(errMsg(e), "error");
    }
  };

  const inspect = async () => {
    if (diff) {
      setDiff(null);
      return;
    }
    setBusy("diff");
    try {
      setDiff(await worktreeDiff(worktree.path, worktree.baseBranch));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const merge = async () => {
    if (running) return toast(tl("Tunggu agen selesai dulu."));
    const ok = await confirmDialog(
      tl("Gabungkan worktree ke {branch}?", { branch: worktree.baseBranch }),
      tl("Perubahan yang belum di-commit di worktree {wt} akan di-commit lalu di-merge ke {branch}.", { wt: worktree.branch, branch: worktree.baseBranch }),
      tl("Gabungkan")
    );
    if (!ok) return;
    setBusy("merge");
    try {
      const r = await worktreeMerge(worktree.repoRoot, worktree.path, worktree.branch);
      if (r.ok) {
        setMerged(true);
        setDiff(null);
        toast(tl("Worktree {branch} berhasil digabungkan.", { branch: worktree.branch }), "success");
        void import("../app/actions").then((m) => (m as { refreshGit?: () => Promise<void> }).refreshGit?.()).catch(() => {});
      } else if (r.conflicts) {
        toast(tl("Merge memiliki konflik. Selesaikan konflik di editor atau panel Git."), "error");
        void import("../app/actions").then((m) => (m as { refreshGit?: () => Promise<void> }).refreshGit?.()).catch(() => {});
      }
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (running) return toast(tl("Tunggu agen selesai dulu."));
    let force = false;
    try {
      const d = await worktreeDiff(worktree.path, worktree.baseBranch);
      if (d.hasChanges && !merged) {
        const ok = await confirmDialog(
          tl("Hapus worktree dengan perubahan belum digabung?"),
          tl("Worktree {branch} masih memiliki perubahan yang belum digabung ke {base}. Tetap hapus permanen?", { branch: worktree.branch, base: worktree.baseBranch }),
          tl("Hapus paksa"),
          true
        );
        if (!ok) return;
        force = true;
      } else {
        const ok = await confirmDialog(tl("Hapus worktree {branch}?", { branch: worktree.branch }), tl("Folder worktree dan branch sementara akan dibersihkan."), tl("Hapus"), true);
        if (!ok) return;
      }
    } catch {
      const ok = await confirmDialog(tl("Hapus worktree {branch}?", { branch: worktree.branch }), tl("Folder worktree akan dihapus."), tl("Hapus"), true);
      if (!ok) return;
      force = true;
    }
    setBusy("remove");
    try {
      await worktreeRemove(worktree.repoRoot, worktree.path, worktree.branch, force);
      updateTabWorktree(tabKey, null);
      closeAgentTab(tabKey);
      toast(tl("Worktree dihapus."), "info");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ag-wt-wrap">
      <div className="ag-wt-bar">
        <GitBranch size={12} aria-hidden />
        <span className="ag-wt-branch" title={`${worktree.path} (${worktree.baseBranch})`}>
          {worktree.branch}
        </span>
        <span className="ag-wt-base" title={tl("Branch dasar")}>
          <ArrowLeftRight size={10} aria-hidden /> {worktree.baseBranch}
        </span>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => void inspect()} disabled={busy !== null} title={tl("Tinjau diff worktree")}>
          <Eye size={12} aria-hidden /> {tl("Diff")}
        </button>
        <button className="btn btn-sm btn-primary" onClick={() => void merge()} disabled={busy !== null || running} title={tl("Merge worktree ke branch utama")}>
          {merged ? <Check size={12} aria-hidden /> : <GitMerge size={12} aria-hidden />} {tl("Merge")}
        </button>
        <IconButton label={tl("Hapus worktree")} onClick={() => void remove()} disabled={busy !== null || running}>
          <Trash2 size={12} />
        </IconButton>
      </div>
      {diff && (
        <div className="ag-wt-diff">
          <div className="ag-wt-diff-head">
            <strong>{diff.hasChanges ? tl("Perubahan di worktree") : tl("Belum ada perubahan di worktree.")}</strong>
            <IconButton label={tl("Tutup")} onClick={() => setDiff(null)}>
              <X size={12} />
            </IconButton>
          </div>
          {diff.dirty.length > 0 && (
            <div className="ag-wt-files">
              <span className="hint">{tl("Belum di-commit")}:</span>
              {diff.dirty.map((line, i) => {
                const rawRel = line.replace(/^[A-Z?]{1,2}\s+/, "");
                const rel = rawRel.includes(" -> ") ? rawRel.split(" -> ").pop()! : rawRel;
                return (
                  <div key={i} className="ag-wt-file-row">
                    <button className="link-btn" onClick={() => void openFileDiff(rel, line)} title={tl("Bandingkan diff berkas ini")}>
                      <FileDiff size={11} aria-hidden /> {line}
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => void openFile(join(worktree.path, rel))} title={tl("Buka di editor")}>
                      {tl("Buka")}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {diff.committed.length > 0 && (
            <div className="ag-wt-files">
              <span className="hint">{tl("Sudah di-commit")}:</span>
              {diff.committed.map((rel) => (
                <div key={rel} className="ag-wt-file-row">
                  <button className="link-btn" onClick={() => void openFileDiff(rel)} title={tl("Bandingkan diff berkas ini")}>
                    <FileDiff size={11} aria-hidden /> {rel}
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => void openFile(join(worktree.path, rel))} title={tl("Buka di editor")}>
                    {tl("Buka")}
                  </button>
                </div>
              ))}
            </div>
          )}
          {diff.stat && <pre className="ag-wt-stat">{diff.stat}</pre>}
        </div>
      )}
    </div>
  );
}
