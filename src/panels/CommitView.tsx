// Tinjau satu commit dari riwayat Git: ringkasan, berkas yang berubah, dan diff-nya,
// plus aksi cherry-pick / revert / branch / tag dari commit itu.

import { GitBranch, GitCommitHorizontal, Copy, RotateCcw, Tag, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import * as G from "../app/gitOps";
import { IconButton, Spinner } from "../components/ui";
import { useFocusTrap } from "../components/Overlays";
import { api, errMsg } from "../lib/ipc";
import { unifiedRows } from "../lib/diff";
import { toast } from "../state/store";
import { tl } from "../i18n";

export const useCommitView = create<{ sha: string; subject: string } | null>(() => null);
export const openCommit = (sha: string, subject: string) => useCommitView.setState({ sha, subject }, true);
const close = () => useCommitView.setState(null, true);

interface FilePatch {
  path: string;
  patch: string;
}

function unquoteGitPath(p: string): string {
  if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) {
    return p.slice(1, -1).replace(/\\(["\\tnr])/g, (_, ch: string) => (ch === "t" ? "\t" : ch === "n" ? "\n" : ch === "r" ? "\r" : ch));
  }
  return p;
}

function parseDiffPath(chunk: string): string {
  const plus = /^\+\+\+ (?:b\/(.+)|"b\/((?:\\.|[^"\\])+)")$/m.exec(chunk);
  if (plus) return plus[2] ? unquoteGitPath(`"${plus[2]}"`) : plus[1];
  const minus = /^--- (?:a\/(.+)|"a\/((?:\\.|[^"\\])+)")$/m.exec(chunk);
  if (minus) return minus[2] ? unquoteGitPath(`"${minus[2]}"`) : minus[1];
  const renamed = /^(?:rename|copy) to (?:"((?:\\.|[^"\\])+)"|(.+))$/m.exec(chunk);
  if (renamed) return renamed[1] ? unquoteGitPath(`"${renamed[1]}"`) : renamed[2];
  const firstLine = chunk.split(/\r?\n/, 1)[0] ?? "";
  const quoted = /^diff --git "(?:a\/)?(?:\\.|[^"\\])*" "(?:b\/)?((?:\\.|[^"\\])*)"$/.exec(firstLine);
  if (quoted) return unquoteGitPath(`"${quoted[1]}"`);
  if (firstLine.startsWith("diff --git ")) {
    const rest = firstLine.slice("diff --git ".length);
    const mid = (rest.length - 1) / 2;
    if (Number.isInteger(mid) && rest[mid] === " " && rest.startsWith("a/") && rest.slice(mid + 1).startsWith("b/")) {
      const left = rest.slice(2, mid);
      const right = rest.slice(mid + 3);
      if (left === right) return right;
    }
    const lastB = rest.lastIndexOf(" b/");
    if (lastB >= 0) return rest.slice(lastB + 3);
  }
  return "?";
}

/** Pisah keluaran `git show` jadi kepala commit + patch per berkas. */
export function splitShow(text: string): { header: string; files: FilePatch[] } {
  const i = text.indexOf("\ndiff --git ");
  const header = i < 0 ? text : text.slice(0, i);
  const files: FilePatch[] = [];
  if (i >= 0) {
    for (const chunk of text.slice(i + 1).split(/\n(?=diff --git )/)) {
      files.push({ path: parseDiffPath(chunk), patch: chunk });
    }
  }
  return { header: header.trimEnd(), files };
}

function FileDiff({ f }: { f: FilePatch }) {
  const [open, setOpen] = useState(true);
  const d = useMemo(() => unifiedRows(f.patch, 600), [f.patch]);
  return (
    <section className="commit-file">
      <button className="commit-file-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="commit-file-name">{f.path}</span>
        <span className="tone-success-fg">+{d.added}</span>
        <span className="tone-danger-fg">−{d.removed}</span>
      </button>
      {open && (
        <div className="chat-diff">
          {d.rows.map((r, i) => (
            <div key={i} className={`chat-diff-row k-${r.k === "+" ? "add" : r.k === "-" ? "del" : r.k === "…" ? "gap" : "ctx"}`}>
              <span className="chat-diff-sign" aria-hidden>
                {r.k === "…" ? "⋯" : r.k}
              </span>
              <span className="chat-diff-text">{r.t}</span>
            </div>
          ))}
          {d.more > 0 && <div className="chat-diff-more">{tl("+{n} baris lagi", { n: d.more })}</div>}
        </div>
      )}
    </section>
  );
}

export function CommitViewHost() {
  const req = useCommitView();
  const box = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<{ header: string; files: FilePatch[]; truncated: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useFocusTrap(box, close, req);
  const sha = req?.sha;
  useEffect(() => {
    setData(null);
    setErr(null);
    if (!sha) return;
    let alive = true;
    api
      .gitShowCommit(G.repoDir(), sha)
      .then((r) => alive && setData({ ...splitShow(r.text), truncated: r.truncated }))
      .catch((e) => alive && setErr(errMsg(e)));
    return () => {
      alive = false;
    };
  }, [sha]);
  if (!req) return null;
  const act = (fn: () => Promise<void>) => () => {
    close();
    void fn();
  };
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog commit-view" role="dialog" aria-modal="true" aria-label={tl("Commit {sha}", { sha: req.sha.slice(0, 8) })} ref={box}>
        <div className="commit-view-head">
          <GitCommitHorizontal size={16} aria-hidden />
          <h2 className="dialog-title">{req.subject}</h2>
          <IconButton label={tl("Tutup")} onClick={close}>
            <X size={14} />
          </IconButton>
        </div>
        <div className="commit-view-actions">
          <button className="btn btn-ghost" onClick={act(() => G.cherryPick(req.sha, req.subject))}>
            {tl("Cherry-pick")}
          </button>
          <button className="btn btn-ghost" onClick={act(() => G.revertCommit(req.sha, req.subject))}>
            <RotateCcw size={13} /> {tl("Revert")}
          </button>
          <button className="btn btn-ghost" onClick={act(() => G.createBranch(req.sha))}>
            <GitBranch size={13} /> {tl("Branch dari sini")}
          </button>
          <button className="btn btn-ghost" onClick={act(() => G.createTag(req.sha))}>
            <Tag size={13} /> {tl("Tag")}
          </button>
          <button
            className="btn btn-ghost"
            onClick={() =>
              void navigator.clipboard
                .writeText(req.sha)
                .then(() => toast(tl("Disalin"), "success"))
                .catch(() => toast(tl("Tidak bisa menyalin ke clipboard."), "error"))
            }
          >
            <Copy size={13} /> {tl("Salin sha")}
          </button>
        </div>
        <div className="commit-view-body">
          {err && <div className="hint tone-danger-fg">{err}</div>}
          {!data && !err && <Spinner />}
          {data && (
            <>
              <pre className="commit-view-header">{data.header}</pre>
              {data.files.map((f, idx) => (
                <FileDiff key={`${f.path}-${idx}`} f={f} />
              ))}
              {data.truncated && <div className="hint">{tl("Diff dipotong karena terlalu besar.")}</div>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
