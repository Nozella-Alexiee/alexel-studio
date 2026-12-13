// Aksi per bagian perubahan dari gutter git: stage bagian ini, kembalikan bagian ini, lihat diff.

import type { EditorView } from "@codemirror/view";
import * as A from "../app/actions";
import { openMenu } from "../components/Overlays";
import { hunkAtLine, hunkPatch } from "../lib/diff";
import { api, errMsg } from "../lib/ipc";
import { getState, toast } from "../state/store";
import { tl } from "../i18n";

function relTo(root: string, path: string): string | null {
  const r = root.replace(/[\\/]+$/, "");
  if (!path.startsWith(r + "/") && !path.startsWith(r + "\\")) return null;
  return path.slice(r.length + 1).replace(/\\/g, "/");
}

/** Klik penanda gutter di baris `line`: tampilkan menu aksi untuk bagian itu. */
export function hunkMenu(view: EditorView, path: string, head: string, line: number, ev: MouseEvent) {
  const cur = view.state.doc.toString();
  const h = hunkAtLine(head, cur, line);
  if (!h) return false;
  const repo = getState().git?.root || getState().root || "";
  const rel = relTo(repo, path);
  openMenu(ev, [
    {
      label: tl("Stage bagian ini"),
      disabled: !rel,
      run: async () => {
        if (!view.dom.isConnected) return;
        const liveCur = view.state.doc.toString();
        const fresh = hunkAtLine(head, liveCur, line);
        if (!fresh) return;
        try {
          await api.gitApplyPatch(repo, hunkPatch(rel!, head, liveCur, fresh), true);
          toast(tl("Bagian di-stage"), "success");
          await A.refreshGit();
        } catch (e) {
          toast(errMsg(e), "error");
        }
      },
    },
    {
      label: tl("Kembalikan bagian ini"),
      run: () => {
        if (!view.dom.isConnected) return;
        // Validasi ulang hunk & baris terkini sebelum mengganti isi editor (bisa di-undo), tidak langsung menulis disk.
        const doc = view.state.doc;
        const fresh = hunkAtLine(head, doc.toString(), line);
        if (!fresh) return;
        const eol = "\n";
        if (fresh.newLines.length) {
          const firstNum = fresh.newStart + 1;
          const lastNum = fresh.newStart + fresh.newLines.length;
          if (firstNum < 1 || lastNum > doc.lines) return;
          const from = doc.line(firstNum).from;
          const lastLine = doc.line(lastNum);
          const to = fresh.oldLines.length || lastLine.number === doc.lines ? lastLine.to : Math.min(lastLine.to + 1, doc.length);
          view.dispatch({ changes: { from, to, insert: fresh.oldLines.join(eol) }, userEvent: "revert.hunk" });
        } else {
          // Hapus murni: sisipkan lagi baris lama sebelum baris `newStart + 1`.
          const targetNum = Math.min(Math.max(1, fresh.newStart + 1), doc.lines);
          const at = fresh.newStart < doc.lines ? doc.line(targetNum).from : doc.length;
          const text = fresh.newStart < doc.lines ? fresh.oldLines.join(eol) + eol : (doc.length ? eol : "") + fresh.oldLines.join(eol);
          view.dispatch({ changes: { from: at, insert: text }, userEvent: "revert.hunk" });
        }
      },
    },
    {
      label: tl("Lihat perubahan berkas"),
      run: () => void import("../panels/compare").then((m) => m.openCompare({ title: rel ?? path, filename: path, leftLabel: "HEAD", rightLabel: tl("Sekarang"), left: head, right: view.state.doc.toString() })),
    },
  ]);
  return true;
}
